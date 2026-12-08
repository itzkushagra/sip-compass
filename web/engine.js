// SIP Compass analysis engine. Pure functions, no DOM: runs in the browser and in Node tests.

export const FD_RATE = 0.07; // pre-tax bank FD benchmark for comparisons
export const MIN_SIP = 500;  // typical minimum SIP per fund (some allow 100)

// ---------------------------------------------------------------- utilities
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function ymAdd(key, n) {
  const y = +key.slice(0, 4), m = +key.slice(5, 7);
  const t = y * 12 + (m - 1) + n;
  return `${String(Math.floor(t / 12)).padStart(4, "0")}-${String((t % 12) + 1).padStart(2, "0")}`;
}
export function ymDiff(a, b) {
  return (+b.slice(0, 4) * 12 + +b.slice(5, 7)) - (+a.slice(0, 4) * 12 + +a.slice(5, 7));
}

export function quantile(sorted, q) {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Annualised IRR of a monthly SIP schedule (amount at the start of each month) worth `fv` at the end. */
export function sipIrr(amounts, fv) {
  if (fv <= 0 || !amounts.length) return null;
  const n = amounts.length;
  const val = (r) => amounts.reduce((s, a, i) => s + a * Math.pow(1 + r, n - i), 0);
  let lo = -0.99, hi = 1;
  for (let k = 0; k < 200; k++) {
    const mid = (lo + hi) / 2;
    if (val(mid) > fv) hi = mid; else lo = mid;
  }
  return Math.pow(1 + (lo + hi) / 2, 12) - 1;
}

export function sipSchedule(monthly, months, stepUp = 0) {
  const out = [];
  let a = monthly;
  for (let i = 0; i < months; i++) {
    if (i > 0 && i % 12 === 0) a *= 1 + stepUp;
    out.push(a);
  }
  return out;
}

export function fdValue(schedule, lumpsum = 0, rate = FD_RATE) {
  const r = Math.pow(1 + rate, 1 / 12) - 1;
  let v = lumpsum;
  for (const a of schedule) v = (v + a) * (1 + r);
  return v;
}

// ---------------------------------------------------------------- dataset helpers
export function indexDataset(ds) {
  const byCode = new Map(ds.funds.map((f) => [f.c, f]));
  const byCat = {};
  for (const f of ds.funds) (byCat[f.k] ||= []).push(f);
  for (const k in byCat) byCat[k].sort((a, b) => (b.s ?? -1) - (a.s ?? -1));
  return { ...ds, byCode, byCat };
}

function fundRet(f, key) {
  if (!f.ms) return undefined;
  const i = ymDiff(f.ms, key);
  return i >= 0 && i < f.rets.length ? f.rets[i] : undefined;
}
function catRet(cat, key) {
  if (!cat?.avg_start) return undefined;
  const i = ymDiff(cat.avg_start, key);
  return i >= 0 && i < cat.avg.length ? cat.avg[i] : undefined;
}

/**
 * Monthly returns of a weighted portfolio (monthly rebalanced) on a calendar window.
 * Missing fund months are filled with the category average (so young funds can be modelled).
 * holdings: [{fund, weight}] ; returns {months: [ym], rets: [r], filled: share of filled cells}
 */
export function portfolioReturns(ds, holdingsList, maxMonths = 120) {
  const end = ds.last_month;
  const all = holdingsList.flat();
  let start = ymAdd(end, -(maxMonths - 1));
  for (const h of all) {
    const cat = ds.categories[h.fund.k];
    const firstFund = h.fund.ms, firstCat = cat?.avg_start;
    const first = [firstFund, firstCat].filter(Boolean).sort()[0];
    if (first && first > start) start = first;
  }
  const months = [];
  for (let k = start; k <= end; k = ymAdd(k, 1)) months.push(k);
  let filled = 0, cells = 0;
  const series = holdingsList.map((holdings) => {
    const tot = holdings.reduce((s, h) => s + h.weight, 0) || 1;
    return months.map((k) => {
      let r = 0;
      for (const h of holdings) {
        let x = fundRet(h.fund, k);
        cells++;
        if (x === undefined) { x = catRet(ds.categories[h.fund.k], k) ?? 0; filled++; }
        r += (h.weight / tot) * x;
      }
      return r;
    });
  });
  return { months, series, filled: cells ? filled / cells : 0 };
}

// ---------------------------------------------------------------- allocation
export const RISK = { conservative: -20, moderate: 0, aggressive: 12 };

/** Strategic asset mix (percent) for a horizon in years and a risk profile. */
export function assetMix(years, risk = "moderate") {
  let eq = years <= 1 ? 0 : years <= 2 ? 10 : years <= 3 ? 30 : years <= 5 ? 50 : years <= 7 ? 65 : years <= 10 ? 75 : 85;
  if (years > 1) eq += RISK[risk] ?? 0;
  eq = Math.max(0, Math.min(95, eq));
  const gold = years >= 3 ? (risk === "aggressive" ? 5 : 10) : 0;
  const hybrid = years >= 3 && years <= 7 && risk === "conservative" ? 15 : 0;
  eq = Math.max(0, eq - hybrid);
  const debt = Math.max(0, 100 - eq - gold - hybrid);
  return { equity: eq, hybrid, debt, gold };
}

/** Category buckets (% of total) implementing the asset mix. */
export function buckets(years, risk, opts = {}) {
  const mix = assetMix(years, risk);
  const b = [];
  const add = (key, pct, why) => { if (pct > 0.01) b.push({ key, pct, why }); };
  const E = mix.equity;
  const longRun = years >= 7;
  let eqSplit;
  if (risk === "conservative") eqSplit = { index_equity: 0.6, flexi_cap: 0.4 };
  else if (risk === "aggressive")
    eqSplit = longRun ? { index_equity: 0.25, flexi_cap: 0.25, mid_cap: 0.25, small_cap: 0.25 }
                      : { index_equity: 0.4, flexi_cap: 0.4, large_mid: 0.2 };
  else eqSplit = longRun ? { index_equity: 0.35, flexi_cap: 0.35, mid_cap: 0.2, small_cap: 0.1 }
                         : { index_equity: 0.45, flexi_cap: 0.35, large_mid: 0.2 };
  if (opts.elss) { eqSplit.elss = eqSplit.flexi_cap; delete eqSplit.flexi_cap; }
  const reasons = {
    index_equity: "Low-cost core that tracks the market",
    flexi_cap: "Active core that can move across market caps",
    elss: "Equity core with Sec 80C deduction (old tax regime, 3-yr lock-in)",
    large_mid: "Adds mid-cap growth with a large-cap anchor",
    mid_cap: "Higher growth, higher swings - for 7+ years",
    small_cap: "Highest growth potential and deepest falls - for 7+ years",
  };
  for (const [k, w] of Object.entries(eqSplit)) add(k, E * w, reasons[k]);
  add("baf", mix.hybrid, "Auto-shifts between equity and debt to soften falls");
  const D = mix.debt;
  if (years <= 2) add("money_market", D, "Capital stability for a short horizon");
  else if (years <= 5) { add("short_duration", D * 0.5, "Stable debt, low rate risk"); add("banking_psu", D * 0.5, "High-quality PSU/bank debt"); }
  else { add("corporate_bond", D * 0.5, "High-quality corporate debt"); add("gilt", D * 0.5, "Government bonds, no credit risk"); }
  add(opts.etf ? "gold_etf" : "gold", mix.gold, "Diversifier that often rises when equity falls");
  if (opts.etf) for (const x of b) if (x.key === "index_equity") x.key = "etf_equity";
  return { mix, buckets: b };
}

function maxFunds(amount) {
  if (amount < 1500) return 1;
  if (amount < 3000) return 2;
  if (amount < 8000) return 3;
  if (amount < 20000) return 4;
  if (amount < 50000) return 5;
  return 6;
}

// categories that can stand in for each other when merging small buckets
const MERGE_INTO = {
  small_cap: "mid_cap", mid_cap: "flexi_cap", large_mid: "flexi_cap", gilt: "corporate_bond",
  banking_psu: "short_duration", baf: "flexi_cap", gold: null, gold_etf: null,
  flexi_cap: "index_equity", elss: "index_equity", corporate_bond: "short_duration",
  short_duration: "money_market", etf_equity: null, index_equity: null, money_market: null,
};

/** Pick the best-scored fund in a category, preferring a fund house not already used. */
export function bestFund(ds, key, usedAmc = new Set(), exclude = new Set()) {
  const list = (ds.byCat[key] || []).filter((f) => f.s != null && !exclude.has(f.c));
  const seasoned = list.filter((f) => f.y >= 5);
  const pool = seasoned.length ? seasoned : list;
  if (!pool.length) return null;
  // prefer a new fund house only if it costs little in quality (within 8 score points)
  return pool.find((f) => !usedAmc.has(f.h) && f.s >= pool[0].s - 8) || pool[0];
}

export function buildPlan(ds, { amount, years, risk = "moderate", elss = false, etf = false }) {
  const { mix, buckets: raw } = buckets(years, risk, { elss, etf });
  let b = raw.filter((x) => (ds.byCat[x.key] || []).some((f) => f.s != null)).map((x) => ({ ...x }));
  // merge until each sleeve gets at least the minimum SIP and the fund count is sensible
  const limit = Math.min(maxFunds(amount), Math.floor(amount / MIN_SIP)) || 1;
  const tooSmall = () => b.find((x) => (amount * x.pct) / 100 < MIN_SIP);
  while (b.length > 1 && (b.length > limit || tooSmall())) {
    b.sort((x, y) => x.pct - y.pct);
    const s = b.shift();
    let target = MERGE_INTO[s.key] && b.find((x) => x.key === MERGE_INTO[s.key]);
    if (!target) {
      const asset = ds.categories[s.key]?.asset;
      target = b.filter((x) => ds.categories[x.key]?.asset === asset).sort((x, y) => y.pct - x.pct)[0]
            || b.sort((x, y) => y.pct - x.pct)[0];
    }
    target.pct += s.pct;
  }
  const total = b.reduce((s, x) => s + x.pct, 0);
  const used = new Set();
  const picks = [];
  for (const x of b.sort((p, q) => q.pct - p.pct)) {
    const f = bestFund(ds, x.key, used);
    if (!f) continue;
    used.add(f.h);
    picks.push({ key: x.key, why: x.why, pct: (x.pct / total) * 100, fund: f,
                 alternates: (ds.byCat[x.key] || []).filter((g) => g.c !== f.c && g.s != null).slice(0, 2) });
  }
  // rupee amounts rounded to 100, remainder to the largest sleeve
  let assigned = 0;
  for (const p of picks) { p.amount = Math.max(MIN_SIP > amount ? amount : 0, Math.floor((amount * p.pct) / 100 / 100) * 100); assigned += p.amount; }
  if (picks.length) picks[0].amount += amount - assigned;
  for (const p of picks) p.pct = (p.amount / amount) * 100;
  return { mix, picks };
}

// ---------------------------------------------------------------- simulation
/**
 * Stationary block bootstrap over historical monthly portfolio returns.
 * Several portfolios can be simulated on the *same* resampled months (paired), so the
 * comparison between them is apples to apples.
 */
export function simulate(seriesList, {
  months, monthly, stepUp = 0, lumpsum = 0, haircut = 0.01, paths = 4000, block = 12, seed = 42,
  monthlyList = null, lumpsumList = null,
}) {
  const T = seriesList[0].length;
  const rnd = mulberry32(seed);
  const hc = Math.pow(1 + haircut, 1 / 12);
  const adj = seriesList.map((s) => s.map((r) => (1 + r) / hc - 1));
  const P = seriesList.length;
  const schedules = (monthlyList || seriesList.map(() => monthly)).map((m) => sipSchedule(m, months, stepUp));
  const years = Math.ceil(months / 12);
  const yearly = Array.from({ length: P }, () => Array.from({ length: years + 1 }, () => new Float64Array(paths)));
  const finals = Array.from({ length: P }, () => new Float64Array(paths));
  const vals = new Float64Array(P);
  for (let p = 0; p < paths; p++) {
    let idx = Math.floor(rnd() * T);
    for (let j = 0; j < P; j++) { vals[j] = lumpsumList ? lumpsumList[j] : lumpsum; yearly[j][0][p] = vals[j]; }
    for (let m = 0; m < months; m++) {
      if (m > 0) idx = rnd() < 1 / block ? Math.floor(rnd() * T) : (idx + 1) % T;
      for (let j = 0; j < P; j++) {
        vals[j] = (vals[j] + schedules[j][m]) * (1 + adj[j][idx]);
        if ((m + 1) % 12 === 0 || m === months - 1) yearly[j][Math.ceil((m + 1) / 12)][p] = vals[j];
      }
    }
    for (let j = 0; j < P; j++) finals[j][p] = vals[j];
  }
  return seriesList.map((_, j) => {
    const sortedFinal = Float64Array.from(finals[j]).sort();
    const invested = schedules[j].reduce((s, a) => s + a, 0) + (lumpsumList ? lumpsumList[j] : lumpsum);
    const band = yearly[j].map((arr) => {
      const s = Float64Array.from(arr).sort();
      return { p10: quantile(s, 0.1), p25: quantile(s, 0.25), p50: quantile(s, 0.5), p75: quantile(s, 0.75), p90: quantile(s, 0.9) };
    });
    const fd = fdValue(schedules[j], lumpsumList ? lumpsumList[j] : lumpsum);
    let loss = 0, beatFd = 0;
    for (const v of sortedFinal) { if (v < invested) loss++; if (v > fd) beatFd++; }
    return {
      invested, fd, band, finals: finals[j], sorted: sortedFinal,
      p5: quantile(sortedFinal, 0.05), p10: quantile(sortedFinal, 0.1), p50: quantile(sortedFinal, 0.5), p90: quantile(sortedFinal, 0.9),
      probLoss: loss / paths, probBeatFd: beatFd / paths,
      irr50: sipIrr(schedules[j], quantile(sortedFinal, 0.5)),
      irr10: sipIrr(schedules[j], quantile(sortedFinal, 0.1)),
      irr90: sipIrr(schedules[j], quantile(sortedFinal, 0.9)),
    };
  });
}

export function probAtLeast(sim, goal) {
  if (!goal) return null;
  let n = 0;
  for (const v of sim.sorted) if (v >= goal) n++;
  return n / sim.sorted.length;
}

export function pairedWinRate(simA, simB) {
  let w = 0;
  for (let i = 0; i < simA.finals.length; i++) if (simB.finals[i] > simA.finals[i]) w++;
  return w / simA.finals.length;
}

/** Every real historical window of the given length: what would this SIP actually have returned? */
export function backtest(rets, months) {
  const out = [];
  for (let s = 0; s + months <= rets.length; s++) {
    let v = 0;
    for (let m = 0; m < months; m++) v = (v + 1) * (1 + rets[s + m]);
    out.push(sipIrr(new Array(months).fill(1), v));
  }
  out.sort((a, b) => a - b);
  return out.length ? { windows: out.length, min: out[0], median: quantile(out, 0.5), max: out[out.length - 1],
                        below0: out.filter((x) => x < 0).length / out.length } : null;
}

// ---------------------------------------------------------------- reviewing an existing plan
const OVERLAP_GROUP = { index_equity: "large", large_cap: "large", etf_equity: "large", focused: "large",
  flexi_cap: "diversified", multi_cap: "diversified", large_mid: "diversified", value: "diversified", elss: "diversified" };

export function reviewHoldings(ds, holdings) {
  const notes = [];
  const rows = holdings.map((h) => {
    const f = h.fund, peers = ds.byCat[f.k] || [];
    let verdict = "keep", reason = "";
    if (f.s == null) { verdict = "watch"; reason = "Less than 3 years of history - too new to rate."; }
    else if (f.q >= 4) { verdict = "replace"; reason = `Bottom quartile in ${ds.categories[f.k].label} (rank ${f.rk}/${f.of}).`; }
    else if (f.q === 3) { verdict = "review"; reason = `Below the category median (rank ${f.rk}/${f.of}).`; }
    else reason = `Top half of ${ds.categories[f.k].label} (rank ${f.rk}/${f.of}).`;
    if (f.beat != null && f.beat < 0.35 && verdict === "keep") { verdict = "review"; reason += " Beat its category in under 35% of rolling 3-yr windows."; }
    const held = new Set(holdings.map((x) => x.fund.c));
    const better = verdict === "replace" || verdict === "review"
      ? peers.find((g) => g.s != null && !held.has(g.c) && g.y >= 3 && g.s > (f.s ?? 0) + 10) : null;
    return { ...h, verdict, reason, better };
  });
  const byCat = {};
  for (const h of holdings) (byCat[h.fund.k] ||= []).push(h);
  for (const [k, list] of Object.entries(byCat))
    if (list.length > 1) notes.push(`${list.length} funds in ${ds.categories[k].label}: they hold largely the same stocks. One good fund usually does the job.`);
  const groups = {};
  for (const h of holdings) { const g = OVERLAP_GROUP[h.fund.k]; if (g) groups[g] = (groups[g] || 0) + 1; }
  if ((groups.large || 0) + (groups.diversified || 0) >= 4) notes.push("4+ large/diversified equity funds: heavy stock overlap - you are paying several fund managers for roughly the index.");
  if (holdings.length > 6) notes.push(`${holdings.length} funds is more than most portfolios need; 3-5 well-chosen funds give the same diversification and are easier to track.`);
  const tot = holdings.reduce((s, h) => s + h.amount, 0);
  const eqShare = holdings.filter((h) => ds.categories[h.fund.k].asset === "equity").reduce((s, h) => s + h.amount, 0) / (tot || 1);
  const sc = holdings.filter((h) => ["small_cap", "mid_cap"].includes(h.fund.k)).reduce((s, h) => s + h.amount, 0) / (tot || 1);
  if (sc > 0.5) notes.push(`${Math.round(sc * 100)}% in mid/small caps - expect falls of 30-50% in bad years.`);
  return { rows, notes, total: tot, equityShare: eqShare };
}

/** Swap-only proposal: same categories & amounts, laggards replaced, duplicate categories merged. */
export function swapProposal(ds, review) {
  const byCat = new Map();
  for (const r of review.rows) {
    const f = r.better || r.fund;
    const key = f.k;
    if (byCat.has(key)) { byCat.get(key).amount += r.amount; continue; }
    byCat.set(key, { fund: f, amount: r.amount, swappedFrom: r.better ? r.fund : null });
  }
  // when duplicates were merged, keep the best-scored fund of that category
  for (const [key, h] of byCat) {
    const cands = review.rows.filter((r) => (r.better || r.fund).k === key).map((r) => r.better || r.fund);
    const best = cands.sort((a, b) => (b.s ?? -1) - (a.s ?? -1))[0];
    if (best.c !== h.fund.c) h.fund = best;
  }
  return [...byCat.values()];
}

export const fmtINR = (v) => {
  if (v == null || !isFinite(v)) return "-";
  const a = Math.abs(v);
  if (a >= 1e7) return `₹${(v / 1e7).toFixed(2)} Cr`;
  if (a >= 1e5) return `₹${(v / 1e5).toFixed(2)} L`;
  return `₹${Math.round(v).toLocaleString("en-IN")}`;
};
export const fmtPct = (v, d = 1) => (v == null || !isFinite(v) ? "-" : `${(v * 100).toFixed(d)}%`);
