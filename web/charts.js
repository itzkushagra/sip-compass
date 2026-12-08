// Tiny dependency-free SVG charts.
import { fmtINR } from "./engine.js";

const NS = "http://www.w3.org/2000/svg";
const el = (tag, attrs = {}, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
};

function niceMax(v) {
  const p = Math.pow(10, Math.floor(Math.log10(v || 1)));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/**
 * series: [{label, color, band:[{p10,p25,p50,p75,p90}], fan:boolean}]
 * lines:  [{label, color, values:[...], dash}]
 */
export function fanChart(host, { series, lines = [], height = 300 }) {
  host.innerHTML = "";
  const W = Math.max(320, host.clientWidth || 640), H = height;
  const m = { l: 64, r: 16, t: 14, b: 30 };
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, width: "100%", height: H, role: "img" }, host);
  const n = series[0].band.length;
  const ymax = niceMax(Math.max(...series.flatMap((s) => s.band.map((b) => (s.fan ? b.p90 : b.p50))), ...lines.flatMap((l) => l.values)));
  const x = (i) => m.l + (i / Math.max(1, n - 1)) * (W - m.l - m.r);
  const y = (v) => H - m.b - (v / ymax) * (H - m.t - m.b);
  for (let t = 0; t <= 4; t++) {
    const v = (ymax * t) / 4;
    el("line", { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), class: "grid" }, svg);
    el("text", { x: m.l - 8, y: y(v) + 4, "text-anchor": "end", class: "tick" }, svg).textContent = fmtINR(v);
  }
  const step = n > 16 ? 5 : n > 8 ? 2 : 1;
  for (let i = 0; i < n; i += step)
    el("text", { x: x(i), y: H - 10, "text-anchor": "middle", class: "tick" }, svg).textContent = i === 0 ? "Now" : `Y${i}`;
  const area = (lo, hi, b) => b.map((p, i) => `${i ? "L" : "M"}${x(i)},${y(p[hi])}`).join("") +
    b.slice().reverse().map((p, i) => `L${x(n - 1 - i)},${y(p[lo])}`).join("") + "Z";
  for (const s of series) {
    if (s.fan) {
      el("path", { d: area("p10", "p90", s.band), fill: s.color, opacity: 0.13 }, svg);
      el("path", { d: area("p25", "p75", s.band), fill: s.color, opacity: 0.22 }, svg);
    }
    el("path", { d: s.band.map((p, i) => `${i ? "L" : "M"}${x(i)},${y(p.p50)}`).join(""), fill: "none", stroke: s.color, "stroke-width": 2.5 }, svg);
  }
  for (const l of lines)
    el("path", { d: l.values.map((v, i) => `${i ? "L" : "M"}${x(i)},${y(v)}`).join(""), fill: "none", stroke: l.color,
                 "stroke-width": 1.5, "stroke-dasharray": l.dash || "5 4" }, svg);

  // hover readout
  const guide = el("line", { y1: m.t, y2: H - m.b, class: "guide", visibility: "hidden" }, svg);
  const tip = document.createElement("div");
  tip.className = "tip";
  host.style.position = "relative";
  host.appendChild(tip);
  svg.addEventListener("pointermove", (ev) => {
    const r = svg.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    const i = Math.max(0, Math.min(n - 1, Math.round(((px - m.l) / (W - m.l - m.r)) * (n - 1))));
    guide.setAttribute("x1", x(i)); guide.setAttribute("x2", x(i)); guide.setAttribute("visibility", "visible");
    tip.innerHTML = `<b>${i === 0 ? "Today" : `Year ${i}`}</b>` +
      series.map((s) => `<div><i style="background:${s.color}"></i>${s.label}: ${fmtINR(s.band[i].p50)}${s.fan ? ` <span class="muted">(${fmtINR(s.band[i].p10)} – ${fmtINR(s.band[i].p90)})</span>` : ""}</div>`).join("") +
      lines.map((l) => `<div><i style="background:${l.color}"></i>${l.label}: ${fmtINR(l.values[i])}</div>`).join("");
    tip.style.display = "block";
    const left = (x(i) / W) * r.width;
    tip.style.left = `${Math.min(left + 12, r.width - tip.offsetWidth - 4)}px`;
    tip.style.top = "8px";
  });
  svg.addEventListener("pointerleave", () => { tip.style.display = "none"; guide.setAttribute("visibility", "hidden"); });

  const legend = document.createElement("div");
  legend.className = "legend";
  legend.innerHTML = series.map((s) => `<span><i style="background:${s.color}"></i>${s.label}${s.fan ? " (median, 50% & 80% ranges)" : " (median)"}</span>`).join("") +
    lines.map((l) => `<span><i class="dash" style="border-color:${l.color}"></i>${l.label}</span>`).join("");
  host.appendChild(legend);
}

export function mixBar(host, parts) {
  host.innerHTML = parts.filter((p) => p.pct > 0).map((p) =>
    `<div style="flex:${p.pct};background:${p.color}" title="${p.label} ${p.pct.toFixed(0)}%"><span>${p.label} ${p.pct.toFixed(0)}%</span></div>`).join("");
}
