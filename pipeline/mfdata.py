"""Pure data-processing functions for SIP Compass.

No network access and no third-party packages: everything here works on
plain Python lists so it can be unit-tested and run anywhere (GitHub Actions,
a laptop, a cron box).
"""

from __future__ import annotations

import bisect
import math
import re
import statistics
from datetime import date, datetime, timedelta

RISK_FREE = 0.065  # annual, roughly a 1-year T-bill / FD rate
ROLL_YEARS = 3

# --------------------------------------------------------------------------
# Category model
# --------------------------------------------------------------------------

CATEGORIES = {
    # key: (label, asset class, sip_via_mf)
    "index_equity": ("Index Fund (broad market)", "equity", True),
    "large_cap": ("Large Cap", "equity", True),
    "flexi_cap": ("Flexi Cap", "equity", True),
    "large_mid": ("Large & Mid Cap", "equity", True),
    "multi_cap": ("Multi Cap", "equity", True),
    "focused": ("Focused", "equity", True),
    "value": ("Value / Contra", "equity", True),
    "elss": ("ELSS (tax saver)", "equity", True),
    "mid_cap": ("Mid Cap", "equity", True),
    "small_cap": ("Small Cap", "equity", True),
    "aggressive_hybrid": ("Aggressive Hybrid", "hybrid", True),
    "baf": ("Balanced Advantage", "hybrid", True),
    "multi_asset": ("Multi Asset Allocation", "hybrid", True),
    "equity_savings": ("Equity Savings", "hybrid", True),
    "money_market": ("Money Market", "debt", True),
    "short_duration": ("Short Duration", "debt", True),
    "corporate_bond": ("Corporate Bond", "debt", True),
    "banking_psu": ("Banking & PSU", "debt", True),
    "gilt": ("Gilt", "debt", True),
    "dynamic_bond": ("Dynamic Bond", "debt", True),
    "debt_index": ("Target Maturity / Debt Index", "debt", True),
    "gold": ("Gold Fund of Fund", "gold", True),
    "etf_equity": ("Equity ETF (needs demat)", "equity", False),
    "gold_etf": ("Gold ETF (needs demat)", "gold", False),
}

_BROAD_INDEX = re.compile(
    r"nifty\s*50(?!\s*(equal|value|arbitrage|shariah))\b|sensex(?!\s*next)|nifty\s*next\s*50|"
    r"nifty\s*100(?!\s*(low|quality|equal|esg|alpha))\b|nifty\s*500(?!\s*(momentum|value|quality|multicap|equal|shariah))\b|"
    r"total\s*market|bse\s*500|nifty\s*200(?!\s*(momentum|quality|alpha|value))\b",
    re.I,
)
_DEBT_INDEX = re.compile(r"\bsdl\b|g-?sec|gilt|bond|crisil|\bpsu\b|t-?bill|target|aaa|debt", re.I)


def norm(s: str) -> str:
    return re.sub(r"\s+", " ", s or "").strip()


def map_category(amfi_category: str, name: str) -> str | None:
    """Map an AMFI/SEBI category string (plus the scheme name) to our key."""
    c = norm(amfi_category).lower()
    n = norm(name).lower()
    if "sectoral" in c or "thematic" in c:
        return None
    rules = [
        ("large & mid cap", "large_mid"),
        ("large and mid cap", "large_mid"),
        ("large cap", "large_cap"),
        ("mid cap", "mid_cap"),
        ("small cap", "small_cap"),
        ("flexi cap", "flexi_cap"),
        ("multi cap", "multi_cap"),
        ("elss", "elss"),
        ("focused", "focused"),
        ("value fund", "value"),
        ("contra", "value"),
        ("aggressive hybrid", "aggressive_hybrid"),
        ("balanced advantage", "baf"),
        ("dynamic asset allocation", "baf"),
        ("multi asset", "multi_asset"),
        ("equity savings", "equity_savings"),
        ("money market", "money_market"),
        ("short duration", "short_duration"),
        ("corporate bond", "corporate_bond"),
        ("banking and psu", "banking_psu"),
        ("banking & psu", "banking_psu"),
        ("gilt", "gilt"),
        ("dynamic bond", "dynamic_bond"),
    ]
    for needle, key in rules:
        if needle in c:
            return key
    if "index fund" in c:
        if _DEBT_INDEX.search(n):
            return "debt_index"
        if _BROAD_INDEX.search(n):
            return "index_equity"
        return None
    if "gold etf" in c:
        return "gold_etf"
    if "etf" in c:
        if _BROAD_INDEX.search(n) and not _DEBT_INDEX.search(n):
            return "etf_equity"
        return None
    if "fof" in c and "domestic" in c and "gold" in n:
        return "gold"
    return None


_BAD_PLAN = re.compile(r"idcw|dividend|bonus|segregated|payout|reinvest|\bfmp\b|fixed term|interval|series", re.I)


def is_direct_growth(name: str, category_key: str | None = None) -> bool:
    n = name.lower()
    if _BAD_PLAN.search(n):
        return False
    if category_key in ("etf_equity", "gold_etf"):
        return True  # ETFs have a single plan
    has_direct = "direct" in n or re.search(r"\bdir\b", n) is not None
    has_growth = "growth" in n or re.search(r"\bgr\b|\(g\)", n) is not None
    return has_direct and has_growth


# --------------------------------------------------------------------------
# Parsing
# --------------------------------------------------------------------------

def parse_amfi_navall(text: str) -> list[dict]:
    """Parse AMFI's NAVAll.txt into scheme dicts with the category attached.

    Format: a header line, then blocks of
        Open Ended Schemes(Equity Scheme - Large Cap Fund)
        <AMC name>
        code;isin_growth;isin_reinv;name;nav;dd-Mon-yyyy                 (old, 6 columns)
        code;isin_growth;isin_reinv;name;plan;option;nav;dd-Mon-yyyy     (new, 8 columns, late 2026)
    Plan/option are folded into the name ("X Fund - Direct Plan - Growth Option") so the
    rest of the pipeline works the same for both layouts.
    """
    out = []
    category = ""
    amc = ""
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("Scheme Code"):
            continue
        if ";" not in line:
            m = re.match(r"^(Open|Close|Interval)[^()]*\((.*)\)\s*$", line, re.I)
            if m:
                category = norm(m.group(2))
            else:
                amc = norm(line)
            continue
        parts = [p.strip() for p in line.split(";")]
        if len(parts) < 6 or not parts[0].isdigit():
            continue
        try:
            nav = float(parts[-2])
            d = datetime.strptime(parts[-1], "%d-%b-%Y").date()
        except ValueError:
            continue
        name = parts[3]
        for extra in parts[4:-2]:  # plan / option columns in the new layout
            if extra and extra != "-" and extra.lower() not in name.lower():
                name += f" - {extra}"
        out.append({
            "code": int(parts[0]),
            "isin": parts[1] if parts[1] not in ("-", "") else None,
            "name": norm(name),
            "nav": nav,
            "date": d,
            "amfi_category": category,
            "amc": amc,
        })
    return out


def parse_mfapi_series(data: list[dict]) -> list[tuple[date, float]]:
    """mfapi.in 'data' array (newest first, dd-mm-yyyy strings) -> ascending list."""
    out = {}
    for row in data or []:
        try:
            d = datetime.strptime(row["date"], "%d-%m-%Y").date()
            v = float(row["nav"])
        except (KeyError, ValueError, TypeError):
            continue
        if v > 0 and math.isfinite(v):
            out[d] = v
    return sorted(out.items())


# --------------------------------------------------------------------------
# Metrics
# --------------------------------------------------------------------------

def ym(d: date) -> str:
    return f"{d.year:04d}-{d.month:02d}"


def ym_add(key: str, months: int) -> str:
    y, m = int(key[:4]), int(key[5:])
    t = y * 12 + (m - 1) + months
    return f"{t // 12:04d}-{t % 12 + 1:02d}"


def ym_diff(a: str, b: str) -> int:
    """months from a to b"""
    return (int(b[:4]) * 12 + int(b[5:])) - (int(a[:4]) * 12 + int(a[5:]))


def month_end(series: list[tuple[date, float]]) -> list[tuple[str, float]]:
    last = {}
    for d, v in series:
        last[ym(d)] = v
    keys = sorted(last)
    # fill any gap months (fund paused publishing) with previous NAV
    out = []
    for k in keys:
        if out:
            gap = ym_diff(out[-1][0], k)
            for i in range(1, gap):
                out.append((ym_add(out[-1][0], 1), out[-1][1]))
        out.append((k, last[k]))
    return out


def monthly_returns(me: list[tuple[str, float]]) -> list[tuple[str, float]]:
    return [(me[i][0], me[i][1] / me[i - 1][1] - 1) for i in range(1, len(me))]


def nav_on_or_before(series, target: date):
    dates = [d for d, _ in series]
    i = bisect.bisect_right(dates, target) - 1
    return series[i] if i >= 0 else None


def cagr(series, years: float):
    if len(series) < 2:
        return None
    end_d, end_v = series[-1]
    target = end_d - timedelta(days=round(365.25 * years))
    if series[0][0] > target + timedelta(days=10):
        return None
    start = nav_on_or_before(series, target) or series[0]
    return (end_v / start[1]) ** (1 / years) - 1


def irr_monthly(n: int, final_value: float):
    """Monthly rate r such that sum_{k=1..n} (1+r)^k == final_value (1 unit invested
    at the start of each of n months). Returns annualised rate."""
    if n <= 0 or final_value <= 0:
        return None
    def fv(r):
        if abs(r) < 1e-12:
            return float(n)
        return (1 + r) * ((1 + r) ** n - 1) / r
    lo, hi = -0.99, 1.0
    for _ in range(200):
        mid = (lo + hi) / 2
        if fv(mid) > final_value:
            hi = mid
        else:
            lo = mid
    r = (lo + hi) / 2
    return (1 + r) ** 12 - 1


def sip_xirr(me: list[tuple[str, float]], months: int):
    """Invest 1 at each of the `months` month-ends before the latest; value at latest NAV."""
    if len(me) < months + 1:
        return None
    navs = [v for _, v in me[-(months + 1):]]
    units = sum(1 / v for v in navs[:-1])
    return irr_monthly(months, units * navs[-1])


def max_drawdown(series, years: float = 10):
    if not series:
        return None
    cutoff = series[-1][0] - timedelta(days=round(365.25 * years))
    peak = None
    mdd = 0.0
    for d, v in series:
        if d < cutoff:
            continue
        peak = v if peak is None else max(peak, v)
        mdd = min(mdd, v / peak - 1)
    return mdd


def rolling_cagr(me: list[tuple[str, float]], years: int = ROLL_YEARS) -> dict[str, float]:
    n = years * 12
    return {me[i][0]: (me[i][1] / me[i - n][1]) ** (1 / years) - 1 for i in range(n, len(me))}


def _ann_stats(rets: list[float]):
    if len(rets) < 12:
        return None, None, None
    mean = statistics.fmean(rets)
    vol = statistics.pstdev(rets) * math.sqrt(12)
    geo = math.exp(sum(math.log1p(r) for r in rets) / len(rets)) ** 12 - 1
    rf_m = (1 + RISK_FREE) ** (1 / 12) - 1
    downside = [min(0.0, r - rf_m) for r in rets]
    dd = math.sqrt(sum(x * x for x in downside) / len(downside)) * math.sqrt(12)
    sharpe = (geo - RISK_FREE) / vol if vol > 0 else None
    sortino = (geo - RISK_FREE) / dd if dd > 0 else None
    return vol, sharpe, sortino


def vs_benchmark(fund_rets: dict[str, float], bench_rets: dict[str, float], months: int = 60):
    keys = sorted(set(fund_rets) & set(bench_rets))[-months:]
    if len(keys) < 24:
        return None, None, None
    f = [fund_rets[k] for k in keys]
    b = [bench_rets[k] for k in keys]
    mf, mb = statistics.fmean(f), statistics.fmean(b)
    var_b = sum((x - mb) ** 2 for x in b) / len(b)
    if var_b == 0:
        return None, None, None
    cov = sum((x - mf) * (y - mb) for x, y in zip(f, b)) / len(b)
    beta = cov / var_b
    rf_m = (1 + RISK_FREE) ** (1 / 12) - 1
    alpha = ((mf - rf_m) - beta * (mb - rf_m)) * 12
    down = [(x, y) for x, y in zip(f, b) if y < 0]
    dcap = (statistics.fmean(x for x, _ in down) / statistics.fmean(y for _, y in down)) if len(down) >= 6 else None
    return beta, alpha, dcap


def fund_metrics(series: list[tuple[date, float]], keep_months: int = 120) -> dict:
    me = month_end(series)
    mr = monthly_returns(me)
    recent = [r for _, r in mr[-60:]]
    vol, sharpe, sortino = _ann_stats(recent)
    roll = rolling_cagr(me)
    rv = list(roll.values())
    years = (series[-1][0] - series[0][0]).days / 365.25 if series else 0
    kept = mr[-keep_months:]
    return {
        "nav": series[-1][1],
        "date": series[-1][0].isoformat(),
        "years": round(years, 1),
        "r1": cagr(series, 1),
        "r3": cagr(series, 3),
        "r5": cagr(series, 5),
        "r10": cagr(series, 10),
        "x3": sip_xirr(me, 36),
        "x5": sip_xirr(me, 60),
        "vol": vol,
        "sharpe": sharpe,
        "sortino": sortino,
        "mdd": max_drawdown(series),
        "roll_med": statistics.median(rv) if rv else None,
        "roll_min": min(rv) if rv else None,
        "roll_pos": (sum(1 for x in rv if x > 0) / len(rv)) if rv else None,
        "_roll": roll,
        "_mret": dict(mr),
        "ret_start": kept[0][0] if kept else None,
        "rets": [r for _, r in kept],
    }


# --------------------------------------------------------------------------
# Peer scoring
# --------------------------------------------------------------------------

WEIGHTS = {
    "growth": {"roll_med": 0.25, "beat": 0.20, "sortino": 0.20, "mdd": 0.15, "xsip": 0.20},
    "debt":   {"roll_med": 0.30, "sortino": 0.25, "mdd": 0.25, "neg_vol": 0.20},
}


def pct_rank(values: dict[str, float | None]) -> dict[str, float]:
    """Percentile rank in [0,1] (higher value -> higher rank). None -> 0.5."""
    have = sorted((v, k) for k, v in values.items() if v is not None)
    out = {k: 0.5 for k in values}
    n = len(have)
    if n == 1:
        out[have[0][1]] = 0.5
        return out
    i = 0
    while i < n:
        j = i
        while j + 1 < n and have[j + 1][0] == have[i][0]:
            j += 1
        r = ((i + j) / 2) / (n - 1)
        for t in range(i, j + 1):
            out[have[t][1]] = r
        i = j + 1
    return out


def score_category(funds: list[dict], asset: str) -> None:
    """Adds beat, score, rank, of, quartile to each fund dict (in place)."""
    # beat rate vs category median rolling return, month by month
    by_month: dict[str, list[float]] = {}
    for f in funds:
        for k, v in f["_roll"].items():
            by_month.setdefault(k, []).append(v)
    med = {k: statistics.median(v) for k, v in by_month.items() if len(v) >= 3}
    for f in funds:
        wins = [v > med[k] for k, v in f["_roll"].items() if k in med]
        f["beat"] = sum(wins) / len(wins) if len(wins) >= 6 else None

    rated = [f for f in funds if f["roll_med"] is not None]
    for f in funds:
        f["score"] = f["rank"] = f["of"] = f["quartile"] = None
    if not rated:
        return
    w = WEIGHTS["debt" if asset == "debt" else "growth"]
    cols = {
        "roll_med": {str(f["code"]): f["roll_med"] for f in rated},
        "beat": {str(f["code"]): f["beat"] for f in rated},
        "sortino": {str(f["code"]): f["sortino"] for f in rated},
        "mdd": {str(f["code"]): f["mdd"] for f in rated},
        "xsip": {str(f["code"]): (f["x5"] if f["x5"] is not None else f["x3"]) for f in rated},
        "neg_vol": {str(f["code"]): (-f["vol"] if f["vol"] is not None else None) for f in rated},
    }
    ranks = {c: pct_rank(cols[c]) for c in w}
    for f in rated:
        k = str(f["code"])
        s = sum(w[c] * ranks[c][k] for c in w)
        # light penalty for short track records (< 5y): less evidence
        if f["years"] < 5:
            s *= 0.85 + 0.03 * max(0.0, f["years"] - 3)
        f["score"] = round(100 * s, 1)
    rated.sort(key=lambda f: -f["score"])
    for i, f in enumerate(rated):
        f["rank"] = i + 1
        f["of"] = len(rated)
        f["quartile"] = min(4, 1 + (4 * i) // len(rated))


def category_average(funds: list[dict], last_month: str, months: int = 120):
    """Equal-weight average monthly return of the category, for gap filling."""
    acc: dict[str, list[float]] = {}
    for f in funds:
        for k, v in f["_mret"].items():
            acc.setdefault(k, []).append(v)
    start = ym_add(last_month, -(months - 1))
    keys = [k for k in sorted(acc) if k >= start and k <= last_month and len(acc[k]) >= 2]
    if not keys:
        return None, []
    # make contiguous from first key
    out, k = [], keys[0]
    while k <= last_month:
        vals = acc.get(k)
        out.append(statistics.fmean(vals) if vals else 0.0)
        k = ym_add(k, 1)
    return keys[0], out


def score_validation(schemes: list[dict], asset: str, forward_years: int = 3) -> dict | None:
    """Out-of-sample check: score funds using only data up to `forward_years` ago, then
    measure what each quartile actually returned afterwards. Tells the user whether the
    ranking has had any predictive value in this category."""
    if not schemes:
        return None
    end = max(s["series"][-1][0] for s in schemes)
    cutoff = end - timedelta(days=round(365.25 * forward_years))
    past = []
    for s in schemes:
        hist = [p for p in s["series"] if p[0] <= cutoff]
        if len(hist) < 30 or (cutoff - hist[0][0]).days < 365.25 * 3.2:
            continue
        if s["series"][-1][0] < end - timedelta(days=15):
            continue
        m = fund_metrics(hist)
        m["code"] = s["code"]
        m["fwd"] = (s["series"][-1][1] / hist[-1][1]) ** (1 / forward_years) - 1
        past.append(m)
    if len(past) < 8:
        return None
    score_category(past, asset)
    rated = [f for f in past if f["score"] is not None]
    if len(rated) < 8:
        return None
    med = statistics.median(f["fwd"] for f in rated)
    top = [f["fwd"] for f in rated if f["quartile"] == 1]
    bot = [f["fwd"] for f in rated if f["quartile"] == 4]
    return {
        "from": cutoff.isoformat(), "n": len(rated),
        "top": round(statistics.fmean(top), 4), "bottom": round(statistics.fmean(bot), 4),
        "median": round(med, 4),
        "hit": round(sum(1 for x in top if x > med) / len(top), 3),
    }


def _r(x, nd=4):
    return None if x is None else round(x, nd)


def build_dataset(schemes: list[dict], benchmark_code: int | None, source: str, sample: bool = False) -> dict:
    """schemes: [{code, name, amc, key, series:[(date,nav),...]}] -> JSON-ready dict."""
    funds = []
    for s in schemes:
        if len(s["series"]) < 30:
            continue
        m = fund_metrics(s["series"])
        m.update(code=s["code"], name=s["name"], amc=s["amc"], key=s["key"])
        funds.append(m)
    if not funds:
        raise RuntimeError("no usable funds")

    last_month = max(f["date"][:7] for f in funds)
    bench = next((f for f in funds if f["code"] == benchmark_code), None)
    bench_rets = bench["_mret"] if bench else {}

    for f in funds:
        f["beta"], f["alpha"], f["dcap"] = vs_benchmark(f["_mret"], bench_rets) if bench else (None, None, None)

    cats = {}
    for key, (label, asset, sip_ok) in CATEGORIES.items():
        members = [f for f in funds if f["key"] == key]
        if not members:
            continue
        score_category(members, asset)
        start, avg = category_average(members, last_month)
        cats[key] = {
            "label": label, "asset": asset, "sip": sip_ok, "count": len(members),
            "avg_start": start, "avg": [round(x, 5) for x in avg],
            "oos": score_validation([s for s in schemes if s["key"] == key and len(s["series"]) >= 30], asset),
        }

    out_funds = []
    for f in funds:
        if f["key"] not in cats:
            continue
        out_funds.append({
            "c": f["code"], "n": f["name"], "h": f["amc"], "k": f["key"],
            "nav": round(f["nav"], 4), "d": f["date"], "y": f["years"],
            "r1": _r(f["r1"]), "r3": _r(f["r3"]), "r5": _r(f["r5"]), "r10": _r(f["r10"]),
            "x3": _r(f["x3"]), "x5": _r(f["x5"]),
            "vol": _r(f["vol"]), "sh": _r(f["sharpe"], 2), "so": _r(f["sortino"], 2),
            "mdd": _r(f["mdd"]), "rm": _r(f["roll_med"]), "rmin": _r(f["roll_min"]),
            "rpos": _r(f["roll_pos"], 3), "beat": _r(f["beat"], 3),
            "beta": _r(f["beta"], 2), "alpha": _r(f["alpha"]), "dcap": _r(f["dcap"], 2),
            "s": f["score"], "rk": f["rank"], "of": f["of"], "q": f["quartile"],
            "ms": f["ret_start"], "rets": [round(x, 5) for x in f["rets"]],
        })
    out_funds.sort(key=lambda f: (f["k"], f["rk"] if f["rk"] else 10**6))
    return {
        "generated_at": datetime.utcnow().replace(microsecond=0).isoformat() + "Z",
        "source": source,
        "sample": sample,
        "last_month": last_month,
        "nav_date": max(f["date"] for f in funds),
        "risk_free": RISK_FREE,
        "benchmark": {"code": bench["code"], "name": bench["name"]} if bench else None,
        "categories": cats,
        "funds": out_funds,
    }


def pick_benchmark(schemes: list[dict]) -> int | None:
    """Longest-history Nifty 50 index fund = benchmark proxy (index itself isn't in AMFI data)."""
    cands = [s for s in schemes if s["key"] == "index_equity"
             and re.search(r"nifty\s*50\b", s["name"], re.I)
             and not re.search(r"next|equal|value|100|500", s["name"], re.I)]
    if not cands:
        return None
    return max(cands, key=lambda s: len(s["series"]))["code"]
