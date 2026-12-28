import test from "node:test";
import assert from "node:assert/strict";
import { analyze } from "./engine.mjs";
const csv = "txn,user,inr\na,u,0.10\nb,u,0.20";
test("exact paise and replay", () => {
  const r = analyze({ csv });
  assert.equal(r.totalPaise, 30);
  assert.equal(analyze({ csv, ledger: r.next }).replays.length, 2);
});
test("atomic failure", () => {
  for (const line of [
    "a,u,2",
    "b,v,0.20",
    "c,v,-1",
    "c,v,0",
    "d,v,1.002",
    "c,v,",
  ])
    assert.deepEqual(analyze({ csv: csv + "\n" + line }).next, []);
});
test("schema mapping", () => {
  assert.equal(
    analyze({ csv: "amt,id,u\n125,p,c", columns: [1, 2, 0] }).totalPaise,
    12500,
  );
  assert.throws(() => analyze({ csv, columns: [0, 0, 2] }));
});
import handler from "./api/databridge.mjs";
import { readFileSync } from "node:fs";
test("HTTP fixture and method handling", () => {
  const body = JSON.parse(readFileSync("fixture.json"));
  const res = {
    setHeader() {},
    status(n) {
      this.code = n;
      return this;
    },
    json(obj) {
      return obj;
    },
  };
  assert.deepEqual(handler({ method: "POST", body }, res), analyze(body));
  assert.equal(res.code, 200);
  handler({ method: "GET" }, res);
  assert.equal(res.code, 405);
  handler({ method: "POST", body: {} }, res);
  assert.equal(res.code, 400);
});
