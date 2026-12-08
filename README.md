# SIP Compass

Data-driven SIP planning for Indian mutual funds. Enter a monthly budget and horizon. SIP Compass suggests a fund split from today's data, projects what it could grow to as an honest probability range, and reviews an existing SIP portfolio against better alternatives.

**Zero dependencies. Zero backend. Zero cost.** A Python (standard library only) job downloads fresh data once a day, and the site is plain HTML/JS on GitHub Pages.

## Features

| | |
|---|---|
| **Plan a SIP** | Horizon- and risk-based asset mix (equity / hybrid / debt / gold), best-scored fund per sleeve, ₹ split respecting minimum SIPs, step-up SIPs, lump sum, goal tracking |
| **Probabilistic projection** | 4,000-path block bootstrap of the portfolio's *real* monthly returns: median, 50% and 80% ranges, probability of reaching the goal, beating a 7% FD, or ending in loss, plus value in today's money |
| **Historical backtest** | What the same SIP actually returned over every real N-year window in the data |
| **Review my SIPs** | Per-fund verdict (keep / review / replace), category-overlap and over-diversification warnings, "swap laggards" and "rebuild" proposals, paired-scenario win rates at 3-20 years |
| **Explore funds** | Sortable peer tables: CAGR, SIP XIRR, rolling returns, consistency vs category, volatility, max drawdown, Sortino, beta/alpha |
| **Ranking self-check** | Out-of-sample test per category: funds ranked by the score 3 years ago, then their actual returns since. Shows where ranking adds value and where an index fund is the better bet |

## Run locally

```bash
python pipeline/build_data.py          # ~1-1.5k schemes, takes a few minutes the first time (cached after)
python -m http.server 8000 -d web      # open http://localhost:8000
```

Without running the pipeline, the app falls back to `web/data/sample.json`, a **synthetic** demo dataset with fictional fund names, and shows a banner saying so.

Tests: `python -m unittest discover -s pipeline` and `node --test tests/engine.test.mjs`.

## Deploy (GitHub Pages, free)

1. Push to GitHub.
2. Repo → **Settings → Pages → Source: GitHub Actions**.
3. The workflow in `.github/workflows/deploy.yml` runs tests, rebuilds the dataset daily at 07:17 IST, and publishes `web/`.

Any static host works too (Netlify, Vercel, Cloudflare Pages): serve `web/` after running the pipeline.

## Project layout

```
pipeline/mfdata.py         parsing, metrics, peer scoring, out-of-sample validation (pure functions)
pipeline/build_data.py     downloads AMFI NAVAll.txt + mfapi.in history -> web/data/funds.json
pipeline/make_sample_data.py  synthetic demo dataset for offline dev
web/engine.js              allocation, Monte Carlo, backtest, portfolio review (no DOM; tested in Node)
web/app.js, charts.js      UI and dependency-free SVG charts
```

## Data sources

- [AMFI NAVAll.txt](https://portal.amfiindia.com/spages/NAVAll.txt): latest NAV and SEBI category of every scheme
- [mfapi.in](https://www.mfapi.in): free NAV history API (community mirror of AMFI data). Please keep `--workers` modest.

## Honest limits

- Projections are ranges, not promises. No method predicts markets with 90-100% accuracy. The 80% band is the closest thing to a high-confidence figure.
- Rankings use past returns. The out-of-sample check on the Explore tab shows how much that has historically been worth in each category.
- Expense ratio, AUM, holdings and manager data are not in the free feed yet (returns are already net of expenses).
- **Not investment advice.** Publishing personalised recommendations to the public in India may require SEBI Investment Adviser registration.

## License

MIT © Kushagra Pandey
