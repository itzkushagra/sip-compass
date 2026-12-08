"""Generate a clearly-labelled SYNTHETIC dataset (web/data/sample.json).

Used for offline development and tests only. Fund names are fictional
("Demo ... Fund A"); the app shows a banner whenever it is running on this file.
It goes through exactly the same build_dataset() code path as real data.
"""

from __future__ import annotations

import json
import math
import random
import sys
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import mfdata  # noqa: E402

# key: (annual drift, annual idiosyncratic vol, market beta, n funds)
PROFILE = {
    "index_equity": (0.120, 0.01, 1.00, 3),
    "large_cap": (0.125, 0.03, 0.95, 5),
    "flexi_cap": (0.135, 0.04, 0.95, 5),
    "large_mid": (0.140, 0.04, 1.00, 4),
    "multi_cap": (0.145, 0.05, 1.05, 3),
    "focused": (0.130, 0.05, 0.95, 3),
    "value": (0.140, 0.05, 0.95, 3),
    "elss": (0.135, 0.04, 0.98, 4),
    "mid_cap": (0.165, 0.06, 1.15, 5),
    "small_cap": (0.180, 0.08, 1.30, 5),
    "aggressive_hybrid": (0.115, 0.03, 0.70, 4),
    "baf": (0.100, 0.03, 0.45, 4),
    "multi_asset": (0.110, 0.03, 0.50, 3),
    "equity_savings": (0.085, 0.02, 0.30, 3),
    "money_market": (0.068, 0.003, 0.0, 3),
    "short_duration": (0.072, 0.010, 0.0, 3),
    "corporate_bond": (0.074, 0.012, 0.0, 4),
    "banking_psu": (0.072, 0.012, 0.0, 3),
    "gilt": (0.075, 0.035, 0.0, 3),
    "dynamic_bond": (0.074, 0.025, 0.0, 3),
    "debt_index": (0.073, 0.020, 0.0, 2),
    "gold": (0.110, 0.14, -0.05, 3),
    "etf_equity": (0.121, 0.01, 1.00, 2),
    "gold_etf": (0.112, 0.14, -0.05, 2),
}
AMCS = ["Alpha", "Bluefin", "Cedar", "Delta", "Evergreen", "Falcon", "Granite", "Harbor"]


def main(seed: int = 7, years: int = 11) -> None:
    rng = random.Random(seed)
    end = date(2026, 12, 8)
    start = end - timedelta(days=round(365.25 * years))
    days = []
    d = start
    while d <= end:
        if d.weekday() < 5:
            days.append(d)
        d += timedelta(days=1)
    dt = 1 / 250
    # market factor with fat-ish tails and a couple of crashes
    market = []
    for i, d in enumerate(days):
        shock = rng.gauss(0, 0.16 * math.sqrt(dt))
        if rng.random() < 0.004:
            shock -= abs(rng.gauss(0.03, 0.02))
        market.append(shock)
    schemes = []
    code = 900001
    for key, (mu, ivol, beta, n) in PROFILE.items():
        label = mfdata.CATEGORIES[key][0].split(" (")[0]
        for j in range(n):
            skill = rng.gauss(0, 0.015)
            # some younger funds
            launch = 0 if j < n - 1 else rng.randint(0, len(days) // 2)
            nav = 10.0
            series = []
            for i in range(launch, len(days)):
                r = (mu + skill) * dt + beta * market[i] + rng.gauss(0, ivol * math.sqrt(dt)) \
                    - beta * 0.5 * (0.16 ** 2) * dt
                nav *= math.exp(r)
                series.append((days[i], round(nav, 4)))
            plan = "" if key.endswith("etf") or key == "etf_equity" else " - Direct Plan - Growth"
            schemes.append({
                "code": code,
                "name": f"Demo {AMCS[(code + j) % len(AMCS)]} {label} Fund {chr(65 + j)}{plan}"
                        .replace("Index Fund Fund", "Nifty 50 Index Fund"),
                "amc": f"{AMCS[(code + j) % len(AMCS)]} Mutual Fund (demo)",
                "key": key,
                "series": series,
            })
            code += 1
    bench = mfdata.pick_benchmark(schemes)
    ds = mfdata.build_dataset(schemes, bench, source="SYNTHETIC demo data - not real funds", sample=True)
    out = Path(__file__).resolve().parent.parent / "web" / "data" / "sample.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(ds, separators=(",", ":")))
    print(f"wrote {out} ({len(ds['funds'])} demo funds, {out.stat().st_size / 1e3:.0f} KB), "
          f"benchmark={ds['benchmark']}")


if __name__ == "__main__":
    main()
