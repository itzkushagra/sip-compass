import * as E from "./engine.js";
import { fanChart, mixBar } from "./charts.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const COLORS = { equity: "#0f766e", hybrid: "#7c3aed", debt: "#2563eb", gold: "#ca8a04" };
const PLAN_COLORS = ["#64748b", "#0f766e", "#c2410c"];
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem("sipc:" + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("sipc:" + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};

let ds;

async function loadData() {
  for (const url of ["data/funds.json", "data/sample.json"]) {
    try {
      const r = await fetch(url, { cache: "no-cache" });
      if (r.ok) return E.indexDataset(await r.json());
    } catch { /* try next */ }
  }
  throw new Error("No dataset found. Run: python pipeline/build_data.py");
}

// ------------------------------------------------------------------ tabs
function initTabs() {
  const show = (t) => {
    $$(".tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === t));
    $$(".tab").forEach((s) => s.classList.toggle("active", s.id === "tab-" + t));
    history.replaceState(null, "", "#" + t);
    if (t === "explore") renderExplore();
  };
  $$(".tabs button").forEach((b) => b.addEventListener("click", () => show(b.dataset.tab)));
  const h = location.hash.slice(1);
  if (["plan", "review", "explore", "method"].includes(h)) show(h);
}

const catLabel = (k) => ds.categories[k]?.label ?? k;
const assetOf = (k) => ds.categories[k]?.asset ?? "equity";
const scoreBadge = (f) => f.s == null ? `<span class="badge muted">unrated</span>`
  : `<span class="badge q${f.q}" title="Rank ${f.rk} of ${f.of} in category">${Math.round(f.s)}</span>`;

// ------------------------------------------------------------------ plan
function readPlanForm() {
  const fd = new FormData($("#planForm"));
  return {
    amount: Math.max(100, +fd.get("amount") || 0),
    years: +fd.get("years"),
    risk: fd.get("risk"),
    stepUp: (+fd.get("stepUp") || 0) / 100,
    lumpsum: +fd.get("lumpsum") || 0,
    goal: +fd.get("goal") || 0,
    elss: fd.get("elss") === "on",
    etf: fd.get("etf") === "on",
    haircut: +fd.get("haircut"),
    inflation: (+fd.get("inflation") || 0) / 100,
  };
}

function statCards(sim, o, months) {
  const real = (v) => v / Math.pow(1 + o.inflation, months / 12);
  const goalP = E.probAtLeast(sim, o.goal);
  return `<div class="stats">
    <div class="stat"><span>You invest</span><b>${E.fmtINR(sim.invested)}</b><small>over ${o.years} yr${o.years > 1 ? "s" : ""}</small></div>
    <div class="stat hi"><span>Likely value (median)</span><b>${E.fmtINR(sim.p50)}</b><small>≈ ${E.fmtPct(sim.irr50)} XIRR · ${E.fmtINR(real(sim.p50))} in today's money</small></div>
    <div class="stat"><span>80% confidence range</span><b>${E.fmtINR(sim.p10)} – ${E.fmtINR(sim.p90)}</b><small>${E.fmtPct(sim.irr10)} to ${E.fmtPct(sim.irr90)} XIRR</small></div>
    <div class="stat"><span>Bad-case (1 in 20)</span><b>${E.fmtINR(sim.p5)}</b><small>chance of ending below invested: ${E.fmtPct(sim.probLoss, 0)}</small></div>
    <div class="stat"><span>Beats a 7% FD</span><b>${E.fmtPct(sim.probBeatFd, 0)}</b><small>FD would give ${E.fmtINR(sim.fd)} (pre-tax)</small></div>
    ${goalP != null ? `<div class="stat ${goalP >= 0.75 ? "good" : goalP < 0.5 ? "bad" : ""}"><span>Reaches your goal</span><b>${E.fmtPct(goalP, 0)}</b><small>of ${E.fmtINR(o.goal)}</small></div>` : ""}
  </div>`;
}

function fundCell(f) {
  return `<div class="fname">${esc(f.n)}</div><div class="muted small">${esc(f.h)} · ${esc(catLabel(f.k))}</div>`;
}

function renderPlan() {
  const o = readPlanForm();
  store.set("plan", o);
  $("#yearsOut").textContent = o.years;
  const plan = E.buildPlan(ds, o);
  const out = $("#planOut");
  if (!plan.picks.length) { out.innerHTML = `<div class="card">No rated funds available for this mix.</div>`; return; }
  const months = o.years * 12;
  const pr = E.portfolioReturns(ds, [plan.picks.map((p) => ({ fund: p.fund, weight: p.amount }))]);
  const [sim] = E.simulate(pr.series, { months, monthly: o.amount, stepUp: o.stepUp, lumpsum: o.lumpsum, haircut: o.haircut });
  const bt = E.backtest(pr.series[0], months);
  const mixParts = Object.entries(plan.picks.reduce((a, p) => { const k = assetOf(p.key); a[k] = (a[k] || 0) + p.pct; return a; }, {}))
    .map(([k, pct]) => ({ label: k[0].toUpperCase() + k.slice(1), pct, color: COLORS[k] }));

  out.innerHTML = `
    <div class="card">
      <h2>Suggested SIP split for ${E.fmtINR(o.amount)}/month</h2>
      <div id="mix" class="mixbar"></div>
      <div class="tablewrap"><table class="picks">
        <thead><tr><th>Fund</th><th class="num">SIP</th><th class="num">Score</th><th class="num">3y roll. median</th><th class="num">5y SIP XIRR</th><th class="num">Worst fall</th><th>Why</th></tr></thead>
        <tbody>${plan.picks.map((p) => `<tr>
          <td>${fundCell(p.fund)}${p.alternates.length ? `<details class="alts"><summary>alternatives</summary>${p.alternates.map((a) => `<div>${esc(a.n)} ${scoreBadge(a)}</div>`).join("")}</details>` : ""}</td>
          <td class="num"><b>${E.fmtINR(p.amount)}</b><div class="muted small">${p.pct.toFixed(0)}%</div></td>
          <td class="num">${scoreBadge(p.fund)}<div class="muted small">#${p.fund.rk}/${p.fund.of}</div></td>
          <td class="num">${E.fmtPct(p.fund.rm)}</td>
          <td class="num">${E.fmtPct(p.fund.x5 ?? p.fund.x3)}${p.fund.x5 == null ? '<div class="muted small">3y</div>' : ""}</td>
          <td class="num neg">${E.fmtPct(p.fund.mdd, 0)}</td>
          <td class="small">${esc(p.why)}</td></tr>`).join("")}</tbody>
      </table></div>
    </div>
    <div class="card">
      <h2>What ${E.fmtINR(o.amount)}/month${o.stepUp ? ` (+${Math.round(o.stepUp * 100)}%/yr)` : ""} could become in ${o.years} years</h2>
      ${statCards(sim, o, months)}
      <div id="fan" class="chart"></div>
      <p class="muted small">Based on 4,000 scenarios that resample this portfolio's real monthly returns from ${pr.months[0]} to ${pr.months.at(-1)}        ${pr.filled > 0.02 ? `(${Math.round(pr.filled * 100)}% of months filled with category averages where a fund was younger)` : ""}, with a ${Math.round(o.haircut * 100)}%/yr haircut.</p>
    </div>
    <div class="card">
      <h2>Reality check: historical backtest</h2>
      ${bt && bt.windows >= 6 ? `<p>Over the <b>${bt.windows}</b> real ${o.years}-year windows in the data (one starting each month), this exact SIP returned
         <b>${E.fmtPct(bt.min)}</b> at worst, <b>${E.fmtPct(bt.median)}</b> typically, and <b>${E.fmtPct(bt.max)}</b> at best (XIRR, no haircut).
         ${bt.below0 > 0 ? `In ${E.fmtPct(bt.below0, 0)} of windows the SIP was in loss.` : "It never ended in a loss."}</p>`
       : bt ? `<p>The data holds only ${bt.windows} full ${o.years}-year window${bt.windows > 1 ? "s" : ""}: this SIP returned <b>${E.fmtPct(bt.median)}</b> XIRR there. That is a single sample, not a pattern. Treat the range above as the better guide.</p>`
       : `<p class="muted">The data covers ${pr.months.length} months, which is shorter than your ${o.years}-year horizon, so no full window can be replayed. The projection above stitches together resampled blocks of real history instead.</p>`}
      ${o.years <= 3 && plan.mix.equity > 0 ? `<p class="warn">For goals under 3 years, equity can still be down when you need the money. Keep the equity share small.</p>` : ""}
    </div>`;
  mixBar($("#mix"), mixParts);
  fanChart($("#fan"), {
    series: [{ label: "Portfolio", color: COLORS.equity, band: sim.band, fan: true }],
    lines: [
      { label: "Amount invested", color: "#94a3b8", values: cumInvested(o.amount, o.stepUp, o.years, o.lumpsum) },
      { label: "7% FD", color: "#2563eb", values: fdPath(o.amount, o.stepUp, o.years, o.lumpsum) },
      ...(o.goal ? [{ label: "Goal", color: "#c2410c", values: new Array(o.years + 1).fill(o.goal), dash: "2 3" }] : []),
    ],
  });
}

function cumInvested(m, step, years, lump = 0) {
  const s = E.sipSchedule(m, years * 12, step);
  const out = [lump];
  for (let y = 1; y <= years; y++) out.push(lump + s.slice(0, y * 12).reduce((a, b) => a + b, 0));
  return out;
}
function fdPath(m, step, years, lump = 0) {
  const s = E.sipSchedule(m, years * 12, step);
  const out = [lump];
  for (let y = 1; y <= years; y++) out.push(E.fdValue(s.slice(0, y * 12), lump));
  return out;
}

function initPlan() {
  const f = $("#planForm");
  const saved = store.get("plan", null);
  if (saved) {
    for (const [k, v] of Object.entries(saved)) {
      const inp = f.elements[k];
      if (!inp) continue;
      if (inp instanceof RadioNodeList) inp.value = v;
      else if (inp.type === "checkbox") inp.checked = !!v;
      else if (k === "stepUp" || k === "inflation") inp.value = Math.round(v * 100);
      else inp.value = v || (k === "goal" ? "" : v);
    }
  }
  let t;
  f.addEventListener("input", () => { clearTimeout(t); t = setTimeout(renderPlan, 200); });
  f.addEventListener("submit", (e) => { e.preventDefault(); renderPlan(); });
  renderPlan();
}

// ------------------------------------------------------------------ review
const labelFor = (f) => `${f.n} [${f.c}]`;
function findFund(text) {
  const m = /\[(\d+)\]\s*$/.exec(text || "");
  if (m) return ds.byCode.get(+m[1]) || null;
  const t = (text || "").trim().toLowerCase();
  return t ? ds.funds.find((f) => f.n.toLowerCase() === t) || null : null;
}

function holdingRow(h = {}) {
  const div = document.createElement("div");
  div.className = "holding";
  div.innerHTML = `<input class="hfund" list="fundList" placeholder="Start typing a fund name…" value="${h.code ? esc(labelFor(ds.byCode.get(h.code) || { n: "", c: h.code })) : ""}">
    <input class="hamt" type="number" min="100" step="100" placeholder="₹/month" value="${h.amount || ""}">
    <button type="button" class="ghost del" title="Remove">✕</button>`;
  div.querySelector(".del").onclick = () => div.remove();
  $("#holdings").appendChild(div);
}

function readHoldings() {
  const rows = [], bad = [];
  for (const d of $$(".holding")) {
    const txt = d.querySelector(".hfund").value, amt = +d.querySelector(".hamt").value;
    if (!txt && !amt) continue;
    const f = findFund(txt);
    if (!f || !(amt > 0)) { bad.push(txt || "(empty)"); continue; }
    rows.push({ fund: f, amount: amt });
  }
  return { rows, bad };
}

function renderReview() {
  const { rows, bad } = readHoldings();
  const out = $("#reviewOut");
  store.set("holdings", rows.map((r) => ({ code: r.fund.c, amount: r.amount })));
  if (!rows.length) { out.innerHTML = `<div class="card warn">Add at least one fund from the list with a monthly amount.${bad.length ? ` Not recognised: ${bad.map(esc).join(", ")}` : ""}</div>`; return; }
  const years = Math.max(1, Math.min(30, +$("#rvYears").value || 10));
  const risk = $("#rvRisk").value, stepUp = (+$("#rvStep").value || 0) / 100;
  const rv = E.reviewHoldings(ds, rows);
  const swap = E.swapProposal(ds, rv);
  const rebuild = E.buildPlan(ds, { amount: rv.total, years, risk }).picks.map((p) => ({ fund: p.fund, amount: p.amount }));
  const plans = [
    { label: "Current plan", h: rows },
    { label: "Swap laggards", h: swap },
    { label: `Rebuild for ${years} yrs`, h: rebuild },
  ];
  const pr = E.portfolioReturns(ds, plans.map((p) => p.h.map((x) => ({ fund: x.fund, weight: x.amount }))));
  const horizons = [...new Set([3, 5, 10, 15, 20, years])].filter((h) => h <= 30).sort((a, b) => a - b);
  const table = horizons.map((h) => {
    const sims = E.simulate(pr.series, { months: h * 12, monthly: rv.total, stepUp, paths: 2500, seed: 7 });
    return { h, sims, win1: E.pairedWinRate(sims[0], sims[1]), win2: E.pairedWinRate(sims[0], sims[2]) };
  });
  const main = table.find((t) => t.h === years);
  const verdictTxt = { keep: "Keep", review: "Review", replace: "Replace", watch: "Watch" };

  out.innerHTML = `
    ${bad.length ? `<div class="card warn">Skipped unrecognised rows: ${bad.map(esc).join(", ")}</div>` : ""}
    <div class="card">
      <h2>Fund-by-fund check</h2>
      <div class="tablewrap"><table>
        <thead><tr><th>Fund</th><th class="num">SIP</th><th class="num">Score</th><th class="num">3y roll. median</th><th class="num">Beat category</th><th>Verdict</th><th>Suggested switch</th></tr></thead>
        <tbody>${rv.rows.map((r) => `<tr>
          <td>${fundCell(r.fund)}</td><td class="num">${E.fmtINR(r.amount)}</td>
          <td class="num">${scoreBadge(r.fund)}${r.fund.rk ? `<div class="muted small">#${r.fund.rk}/${r.fund.of}</div>` : ""}</td>
          <td class="num">${E.fmtPct(r.fund.rm)}</td><td class="num">${E.fmtPct(r.fund.beat, 0)}</td>
          <td><span class="verdict ${r.verdict}">${verdictTxt[r.verdict]}</span><div class="small muted">${esc(r.reason)}</div></td>
          <td>${r.better ? `${fundCell(r.better)} ${scoreBadge(r.better)}` : '<span class="muted">-</span>'}</td></tr>`).join("")}</tbody>
      </table></div>
      ${rv.notes.length ? `<ul class="notes">${rv.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}
    </div>
    <div class="card">
      <h2>Current vs alternatives: ${E.fmtINR(rv.total)}/month</h2>
      <div class="tablewrap"><table class="compare">
        <thead><tr><th>Horizon</th>${plans.map((p, i) => `<th class="num"><i class="dot" style="background:${PLAN_COLORS[i]}"></i>${esc(p.label)}<div class="muted small">median (P10–P90)</div></th>`).join("")}<th class="num">Swap wins</th><th class="num">Rebuild wins</th></tr></thead>
        <tbody>${table.map((t) => `<tr${t.h === years ? ' class="sel"' : ""}><td>${t.h} yrs</td>
          ${t.sims.map((s) => `<td class="num"><b>${E.fmtINR(s.p50)}</b><div class="muted small">${E.fmtINR(s.p10)} – ${E.fmtINR(s.p90)}</div></td>`).join("")}
          <td class="num ${t.win1 >= 0.6 ? "pos" : ""}">${E.fmtPct(t.win1, 0)}</td><td class="num ${t.win2 >= 0.6 ? "pos" : ""}">${E.fmtPct(t.win2, 0)}</td></tr>`).join("")}</tbody>
      </table></div>
      <p class="muted small">"Wins" = share of identical simulated market paths in which the alternative ends with more money than your current plan. Under 55% is effectively a coin-flip, so it isn't worth the hassle of switching.
        These scenarios replay the same history the funds were ranked on, so they flatter today's top-ranked funds. Check the out-of-sample record in <a href="#explore">Explore funds</a> to see how well rankings have actually held up.</p>
      <div id="cmpChart" class="chart"></div>
      <div class="grid2">
        ${[1, 2].map((i) => `<div><h3><i class="dot" style="background:${PLAN_COLORS[i]}"></i>${esc(plans[i].label)}</h3>
          <ul class="plain">${plans[i].h.map((x) => `<li>${E.fmtINR(x.amount)} → ${esc(x.fund.n)} ${scoreBadge(x.fund)}</li>`).join("")}</ul></div>`).join("")}
      </div>
      <p class="tip-box"><b>How to switch without losing money:</b> stop (don't redeem) the SIP in a fund you're replacing and start the new SIP. Units you already hold stay invested. Redeeming within a year usually costs a ~1% exit load plus 20% short-term tax on gains. After a year, equity gains up to ₹1.25 lakh a year are tax-free (FY 2025-26 rules).</p>
    </div>`;
  fanChart($("#cmpChart"), {
    series: main.sims.map((s, i) => ({ label: plans[i].label, color: PLAN_COLORS[i], band: s.band, fan: i === 0 })),
    lines: [{ label: "Amount invested", color: "#94a3b8", values: cumInvested(rv.total, stepUp, years) }],
  });
}

function initReview() {
  $("#fundList").innerHTML = ds.funds.filter((f) => ds.categories[f.k].sip).map((f) => `<option value="${esc(labelFor(f))}">${esc(catLabel(f.k))}</option>`).join("");
  const saved = store.get("holdings", []);
  (saved.length ? saved : [{}, {}]).forEach(holdingRow);
  $("#addHolding").onclick = () => holdingRow();
  $("#runReview").onclick = renderReview;
}

// ------------------------------------------------------------------ explore
let sortKey = "s", sortDir = -1;
function initExplore() {
  $("#exCat").innerHTML = Object.entries(ds.categories)
    .map(([k, c]) => `<option value="${k}">${esc(c.label)} (${c.count})</option>`).join("");
  for (const id of ["#exCat", "#exSearch", "#exRated"]) $(id).addEventListener("input", renderExplore);
}
function renderExplore() {
  const k = $("#exCat").value, q = $("#exSearch").value.trim().toLowerCase(), rated = $("#exRated").checked;
  let list = (ds.byCat[k] || []).filter((f) => (!rated || f.s != null) && (!q || (f.n + " " + f.h).toLowerCase().includes(q)));
  list = list.slice().sort((a, b) => ((a[sortKey] ?? -Infinity) - (b[sortKey] ?? -Infinity)) * sortDir);
  const cols = [["s", "Score"], ["r1", "1y"], ["r3", "3y CAGR"], ["r5", "5y CAGR"], ["x5", "5y SIP"], ["rm", "3y roll med"], ["rmin", "3y roll worst"], ["beat", "Beat cat."], ["vol", "Volatility"], ["mdd", "Max fall"], ["so", "Sortino"], ["y", "Yrs"]];
  const pct = new Set(["r1", "r3", "r5", "x5", "rm", "rmin", "beat", "vol", "mdd"]);
  const oos = ds.categories[k]?.oos;
  $("#exploreOut").innerHTML = (oos ? `<p class="oos"><b>Did this ranking work before?</b> Funds ranked by the same score as of ${oos.from} (${oos.n} funds) then returned
    <b>${E.fmtPct(oos.top)}</b>/yr (top quartile) vs <b>${E.fmtPct(oos.bottom)}</b>/yr (bottom quartile) over the next 3 years; the category median was ${E.fmtPct(oos.median)}.
    ${E.fmtPct(oos.hit, 0)} of top-quartile funds beat the median. ${oos.top - oos.bottom < 0.005 ? "<b>In this category the score has had little predictive power. Prefer a low-cost index fund.</b>" : ""}</p>`
    : `<p class="oos muted">Not enough funds with 6+ years of history for an out-of-sample check of the ranking in this category.</p>`) + `<table class="explore"><thead><tr><th>#</th><th>Fund</th>${cols.map(([c, l]) => `<th class="num sortable${c === sortKey ? " sorted" : ""}" data-k="${c}">${l}${c === sortKey ? (sortDir < 0 ? " ▾" : " ▴") : ""}</th>`).join("")}</tr></thead>
    <tbody>${list.map((f, i) => `<tr><td>${i + 1}</td><td>${fundCell(f)}</td>${cols.map(([c]) => `<td class="num">${c === "s" ? scoreBadge(f) : pct.has(c) ? E.fmtPct(f[c], c === "beat" ? 0 : 1) : f[c] ?? "-"}</td>`).join("")}</tr>`).join("") || `<tr><td colspan="14" class="muted">No funds match.</td></tr>`}</tbody></table>`;
  $$("#exploreOut th.sortable").forEach((th) => th.onclick = () => { const c = th.dataset.k; sortDir = c === sortKey ? -sortDir : -1; sortKey = c; renderExplore(); });
}

// ------------------------------------------------------------------ boot
(async function boot() {
  initTabs();
  try {
    ds = await loadData();
  } catch (e) {
    $("#dataInfo").textContent = e.message;
    return;
  }
  $("#sampleBanner").hidden = !ds.sample;
  const info = `${ds.funds.length.toLocaleString("en-IN")} funds · NAV as of ${ds.nav_date}`;
  $("#dataInfo").textContent = info;
  $("#footDate").textContent = `updated ${ds.generated_at.slice(0, 10)}`;
  initPlan();
  initReview();
  initExplore();
})();
