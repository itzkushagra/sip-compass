// Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as E from "../web/engine.js";

const ds = E.indexDataset(JSON.parse(readFileSync(new URL("../web/data/sample.json", import.meta.url))));

test("sipIrr recovers a constant rate", () => {
  const r = Math.pow(1.12, 1 / 12) - 1;
  let v = 0;
  for (let i = 0; i < 60; i++) v = (v + 1000) * (1 + r);
  assert.ok(Math.abs(E.sipIrr(new Array(60).fill(1000), v) - 0.12) < 1e-6);
});

test("asset mix sums to 100 and gets riskier with horizon", () => {
  for (const risk of ["conservative", "moderate", "aggressive"])
    for (const y of [1, 2, 3, 5, 7, 10, 20]) {
      const m = E.assetMix(y, risk);
      assert.equal(m.equity + m.hybrid + m.debt + m.gold, 100);
    }
  assert.ok(E.assetMix(15).equity > E.assetMix(3).equity);
  assert.equal(E.assetMix(1, "aggressive").equity, 0);
});

test("plan amounts add up, respect minimum SIP and fund count", () => {
  for (const amount of [500, 1000, 2500, 5000, 12000, 40000, 100000])
    for (const years of [1, 3, 5, 10, 20]) {
      const p = E.buildPlan(ds, { amount, years, risk: "moderate" });
      const sum = p.picks.reduce((s, x) => s + x.amount, 0);
      assert.equal(sum, amount, `sum ${amount}/${years}`);
      for (const x of p.picks) assert.ok(x.amount >= Math.min(500, amount), `min sip ${amount}/${years}`);
      assert.ok(p.picks.length <= 6);
      assert.equal(new Set(p.picks.map((x) => x.fund.c)).size, p.picks.length);
    }
});

test("simulation is deterministic for a seed and percentiles are ordered", () => {
  const p = E.buildPlan(ds, { amount: 10000, years: 10, risk: "moderate" });
  const pr = E.portfolioReturns(ds, [p.picks.map((x) => ({ fund: x.fund, weight: x.amount }))]);
  assert.ok(pr.months.length >= 36);
  const opts = { months: 120, monthly: 10000, stepUp: 0.1, paths: 1500 };
  const [a] = E.simulate(pr.series, opts);
  const [b] = E.simulate(pr.series, opts);
  assert.equal(a.p50, b.p50);
  assert.ok(a.p10 < a.p50 && a.p50 < a.p90);
  assert.ok(a.invested > 120 * 10000);
  assert.ok(a.band.length === 11);
});

test("paired simulation: identical portfolios tie, worse portfolio loses", () => {
  const top = ds.byCat.large_cap[0], bottom = ds.byCat.large_cap.at(-1);
  const pr = E.portfolioReturns(ds, [[{ fund: bottom, weight: 1 }], [{ fund: top, weight: 1 }], [{ fund: top, weight: 1 }]]);
  const [lo, hi, hi2] = E.simulate(pr.series, { months: 120, monthly: 5000, paths: 1000 });
  assert.equal(E.pairedWinRate(hi, hi2), 0);
  assert.ok(E.pairedWinRate(lo, hi) > 0.5);
});

test("review flags duplicates and bottom quartile", () => {
  const lc = ds.byCat.large_cap;
  const r = E.reviewHoldings(ds, [{ fund: lc.at(-1), amount: 3000 }, { fund: lc[1], amount: 2000 }]);
  assert.equal(r.rows[0].verdict, "replace");
  assert.ok(r.rows[0].better);
  assert.ok(r.notes.some((n) => n.includes("Large Cap")));
  const prop = E.swapProposal(ds, r);
  assert.equal(prop.length, 1);
  assert.equal(prop[0].amount, 5000);
});

test("backtest over real windows", () => {
  const bt = E.backtest(ds.byCat.index_equity[0].rets, 36);
  assert.ok(bt.windows > 50 && bt.min <= bt.median && bt.median <= bt.max);
});
