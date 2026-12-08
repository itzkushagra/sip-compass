"""Run: python -m unittest discover -s pipeline"""

import sys
import unittest
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import mfdata as m  # noqa: E402

NAVALL = """Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Net Asset Value;Date

Open Ended Schemes(Equity Scheme - Large Cap Fund)

Axis Mutual Fund

120465;INF846K01DP8;-;Axis Large Cap Fund - Direct Plan - Growth;65.4321;08-Dec-2026
120466;-;INF846K01DQ6;Axis Large Cap Fund - Direct Plan - IDCW;20.11;08-Dec-2026
112277;INF846K01164;-;Axis Large Cap Fund - Regular Growth;55.1;08-Dec-2026

Open Ended Schemes(Other Scheme - Index Funds)

UTI Mutual Fund

120716;INF789F01XA0;-;UTI Nifty 50 Index Fund - Growth Option- Direct;170.5;08-Dec-2026
150000;INF789F01ZZ0;-;UTI Nifty SDL Plus AAA PSU Bond Apr 2026 Index Fund - Direct Plan - Growth;11.2;08-Dec-2026
150001;INF789F01ZZ1;-;UTI Nifty IT Index Fund - Direct Plan - Growth;11.2;08-Dec-2026

Open Ended Schemes(Equity Scheme - Sectoral/ Thematic)

UTI Mutual Fund

120000;INF789F01AA0;-;UTI Healthcare Fund - Direct Plan - Growth;300;08-Dec-2026
"""


class Parse(unittest.TestCase):
    def test_navall(self):
        rows = m.parse_amfi_navall(NAVALL)
        self.assertEqual(len(rows), 7)
        r = rows[0]
        self.assertEqual(r["code"], 120465)
        self.assertEqual(r["amc"], "Axis Mutual Fund")
        self.assertEqual(r["amfi_category"], "Equity Scheme - Large Cap Fund")
        self.assertEqual(r["date"], date(2026, 12, 8))

    def test_filters(self):
        rows = m.parse_amfi_navall(NAVALL)
        kept = [(r["code"], m.map_category(r["amfi_category"], r["name"])) for r in rows
                if m.map_category(r["amfi_category"], r["name"])
                and m.is_direct_growth(r["name"], m.map_category(r["amfi_category"], r["name"]))]
        self.assertEqual(kept, [(120465, "large_cap"), (120716, "index_equity"), (150000, "debt_index")])

    def test_navall_new_layout(self):
        txt = ("Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Plan;Option;Net Asset Value;Date\n \n"
               "Open Ended Schemes(Equity Scheme - Large Cap Fund)\n \nAxis Mutual Fund\n \n"
               "120465;INF846K01DP8;-;Axis Large Cap Fund;Direct Plan;Growth Option;65.43;08-Dec-2026\n"
               "120466;-;INF846K01DQ6;Axis Large Cap Fund;Direct Plan;IDCW Option;20.11;08-Dec-2026\n"
               "112277;INF846K01164;-;Axis Large Cap Fund;Regular Plan;Growth Option;55.1;08-Dec-2026\n"
               "\nOpen Ended Schemes(Other Scheme - Other  ETFs)\n \nNippon India Mutual Fund\n \n"
               "140000;INF204K01XX0;-;Nippon India ETF Nifty 50 BeES;-;-;280.5;08-Dec-2026\n")
        rows = m.parse_amfi_navall(txt)
        self.assertEqual(len(rows), 4)
        self.assertEqual(rows[0]["name"], "Axis Large Cap Fund - Direct Plan - Growth Option")
        self.assertEqual(rows[0]["nav"], 65.43)
        kept = [r["code"] for r in rows
                if (k := m.map_category(r["amfi_category"], r["name"])) and m.is_direct_growth(r["name"], k)]
        self.assertEqual(kept, [120465, 140000])

    def test_mfapi(self):
        s = m.parse_mfapi_series([{"date": "02-01-2024", "nav": "11"}, {"date": "01-01-2024", "nav": "10"},
                                  {"date": "03-01-2024", "nav": "bad"}])
        self.assertEqual(s, [(date(2024, 1, 1), 10.0), (date(2024, 1, 2), 11.0)])


def steady(rate=0.12, years=6):
    d0 = date(2020, 1, 1)
    out = []
    for i in range(int(365.25 * years) + 1):
        d = d0 + timedelta(days=i)
        out.append((d, 10 * (1 + rate) ** (i / 365.25)))
    return out


class Metrics(unittest.TestCase):
    def test_cagr(self):
        s = steady()
        self.assertAlmostEqual(m.cagr(s, 3), 0.12, places=3)
        self.assertIsNone(m.cagr(s, 10))

    def test_sip_xirr_matches_growth(self):
        me = m.month_end(steady())
        self.assertAlmostEqual(m.sip_xirr(me, 36), 0.12, places=2)

    def test_irr_flat(self):
        self.assertAlmostEqual(m.irr_monthly(12, 12.0), 0.0, places=6)

    def test_drawdown(self):
        s = [(date(2024, 1, i), v) for i, v in enumerate([10, 12, 6, 9, 13], start=1)]
        self.assertAlmostEqual(m.max_drawdown(s), -0.5)

    def test_rank(self):
        r = m.pct_rank({"a": 1, "b": 2, "c": 2, "d": None})
        self.assertEqual(r["a"], 0.0)
        self.assertEqual(r["b"], r["c"])
        self.assertEqual(r["d"], 0.5)

    def test_month_gap_fill(self):
        s = [(date(2024, 1, 31), 10), (date(2024, 3, 31), 11)]
        self.assertEqual([k for k, _ in m.month_end(s)], ["2024-01", "2024-02", "2024-03"])


class Validation(unittest.TestCase):
    def test_persistent_skill_is_detected(self):
        import random
        rng = random.Random(1)
        schemes = []
        for i in range(16):
            rate = 0.06 + 0.01 * i  # persistent skill
            s, nav, d0 = [], 10.0, date(2016, 1, 1)
            for t in range(0, 3650, 7):
                nav *= (1 + rate) ** (7 / 365.25) * (1 + rng.gauss(0, 0.01))
                s.append((d0 + timedelta(days=t), nav))
            schemes.append({"code": i, "series": s})
        v = m.score_validation(schemes, "equity")
        self.assertIsNotNone(v)
        self.assertGreater(v["top"], v["bottom"])
        self.assertGreaterEqual(v["hit"], 0.75)


if __name__ == "__main__":
    unittest.main()
