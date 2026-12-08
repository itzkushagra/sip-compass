"""Download the latest Indian mutual-fund data and build web/data/funds.json.

Sources (both free, no API key):
  * AMFI NAVAll.txt  - every scheme's latest NAV with its SEBI category
  * api.mfapi.in     - full NAV history per scheme (community mirror of AMFI)

Usage:
    python pipeline/build_data.py                 # full run (~1-1.5k schemes)
    python pipeline/build_data.py --limit 40      # quick smoke test
    python pipeline/build_data.py --workers 6 --years 11

Standard library only, so it runs on any Python 3.10+ with nothing to install.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import mfdata  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web" / "data" / "funds.json"
CACHE = ROOT / ".cache"

AMFI_URLS = [
    "https://portal.amfiindia.com/spages/NAVAll.txt",
    "https://www.amfiindia.com/spages/NAVAll.txt",
]
MFAPI = "https://api.mfapi.in/mf"
UA = {"User-Agent": "sip-compass/1.0 (+https://github.com/itzkushagra)"}


def get(url: str, retries: int = 4, timeout: int = 45) -> bytes:
    last = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"GET {url} failed: {last}")


def load_universe(max_stale_days: int) -> list[dict]:
    text = None
    for u in AMFI_URLS:
        try:
            text = get(u).decode("utf-8", "replace")
            break
        except RuntimeError as e:
            print("warn:", e, file=sys.stderr)
    if text is None:
        raise SystemExit("Could not download AMFI NAVAll.txt")
    rows = mfdata.parse_amfi_navall(text)
    if not rows:
        raise SystemExit("AMFI file parsed to zero rows - format may have changed")
    newest = max(r["date"] for r in rows)
    keep = []
    for r in rows:
        key = mfdata.map_category(r["amfi_category"], r["name"])
        if not key or not mfdata.is_direct_growth(r["name"], key):
            continue
        if (newest - r["date"]).days > max_stale_days:
            continue  # wound up / merged / suspended schemes
        r["key"] = key
        keep.append(r)
    print(f"AMFI: {len(rows)} schemes, {len(keep)} direct-growth in tracked categories (NAV date {newest})")
    return keep


def fetch_history(code: int, start: date) -> list:
    CACHE.mkdir(exist_ok=True)
    cf = CACHE / f"{code}.json"
    if cf.exists() and time.time() - cf.stat().st_mtime < 20 * 3600:
        payload = json.loads(cf.read_text())
    else:
        payload = json.loads(get(f"{MFAPI}/{code}?startDate={start.isoformat()}"))
        cf.write_text(json.dumps(payload))
    return mfdata.parse_mfapi_series(payload.get("data", []))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--years", type=int, default=11, help="years of history to pull")
    ap.add_argument("--limit", type=int, default=0, help="only first N schemes (testing)")
    ap.add_argument("--stale-days", type=int, default=10)
    ap.add_argument("--out", default=str(OUT))
    args = ap.parse_args()

    universe = load_universe(args.stale_days)
    if args.limit:
        universe = universe[: args.limit]
    start = date.today() - timedelta(days=round(365.25 * args.years))

    schemes, failed = [], 0
    t0 = time.time()
    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(fetch_history, u["code"], start): u for u in universe}
        for i, fut in enumerate(as_completed(futs), 1):
            u = futs[fut]
            try:
                series = fut.result()
            except Exception as e:  # noqa: BLE001
                failed += 1
                print(f"  skip {u['code']} {u['name'][:50]}: {e}", file=sys.stderr)
                continue
            schemes.append({"code": u["code"], "name": u["name"], "amc": u["amc"],
                            "key": u["key"], "series": series})
            if i % 100 == 0:
                print(f"  {i}/{len(universe)} fetched ({time.time() - t0:.0f}s)")

    print(f"history: {len(schemes)} ok, {failed} failed")
    bench = mfdata.pick_benchmark(schemes)
    ds = mfdata.build_dataset(schemes, bench, source="AMFI NAVAll + api.mfapi.in")
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(ds, separators=(",", ":")))
    print(f"wrote {out} - {len(ds['funds'])} funds, {out.stat().st_size / 1e6:.2f} MB, "
          f"benchmark: {ds['benchmark']['name'] if ds['benchmark'] else 'none'}")


if __name__ == "__main__":
    main()
