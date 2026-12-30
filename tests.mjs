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
import { compare } from "./settlement.mjs";
import strict from "node:assert/strict";
import check from "node:test";
const sheet = "payment,account,amount\nA,C,10.01\nB,D,9.99";
check("equal totals conceal underpayment and overpayment", () => {
  const r = compare(sheet, "payment,account,amount\nB,D,10.00\nA,C,10.00");
  strict.deepEqual([r.net, r.gross, r.matched], [0, 2, 0]);
});
check("check account, missing and extra records independent of order", () => {
  const r = compare(sheet, "payment,account,amount\nX,D,9.99\nA,Z,10.01");
  strict.deepEqual(
    r.rows.map((x) => x.status),
    ["Wrong account", "Unpaid", "Bank only"],
  );
  strict.equal(compare(sheet, sheet).matched, 2);
});
check("reject ambiguous or malformed sources", () => {
  for (const s of [
    sheet + "\nA,C,10.01",
    sheet + "\nA,C,11",
    sheet.replace("payment", "account"),
    sheet.replace("10.01", "-1"),
  ])
    strict.throws(() => compare(sheet, s));
});
import { check as checkFact, examples, facts } from "./facts.mjs";
test("source rows, unit conversions, period, entity and metric collisions", () => {
  assert.equal(facts.length, 32);
  for (const f of facts)
    for (const [unit, m] of [
      ["crore", 1],
      ["million", 10],
    ])
      assert.equal(
        checkFact([f.company, f.period, f.metric, f.value * m, unit].join("|"))
          .label,
        "Match",
      );
  assert.deepEqual(
    examples.map((x) => checkFact(x).label),
    [
      "Mismatch",
      "Mismatch",
      "Mismatch",
      "Match",
      "Match",
      "Mismatch",
      "Review",
      "Match",
    ],
  );
  assert.equal(checkFact("Infosys|FY26|Revenue|178650|USD").label, "Review");
  assert.equal(checkFact("Infosys|FY26|Revenue|1e4|crore").label, "Review");
});
check("normalise valid grouping and case without guessing malformed amounts", () => {
  for (const value of ["178,650", "1,78,650","178650"])
    strict.equal(checkFact(`infosys | fy26 | REVENUE | ${value} | CRORE`).label,"Match");
  for (const value of ["17,8650","1,,78,650","178650,"])
    strict.equal(checkFact(`Infosys | FY26 | Revenue | ${value} | crore`).label,"Review");
});
check("parse quoted values and reject malformed imports", () => {
  const csv = '"payment",account,amount,notes\r\n"A","C","10.01","one, ""two""\nend"';
  strict.equal(analyze({csv}).totalPaise,1001);
  strict.deepEqual(compare(sheet,sheet.replace("payment",'"payment"')),compare(sheet,sheet));
  for (const bad of ['"a','a"','"a"b']) strict.throws(()=>analyze({csv:"a,b,c\n"+bad+",C,1"}));
});
