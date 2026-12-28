import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execute } from "./record.mjs";
test("durable runs, invalid changes and restart", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "fixture-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "test.sqlite");
  const run = (c, i) => execute(file, c, i);
  const f = JSON.parse(readFileSync("fixture.json"));
  assert.equal(run("apply", f).next.length, 2);
  assert.equal(run("apply", f).additions.length, 0);
  assert.throws(() => run("apply", { csv: f.csv + "\nP-401,C12,90" }));
  assert.throws(() => run("apply", { ...f, ledger: [] }));
  assert.equal(run("history").length, 1);
  assert.deepEqual(run("undo").next, []);
  assert.throws(() => run("undo"));

  assert.equal(run("history").length, 2);
  assert.deepEqual(run("show", 1).input, f);
  assert.throws(() => run("show", 999));
});
