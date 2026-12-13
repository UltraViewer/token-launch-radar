# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/UltraViewer/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/UltraViewer/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

**Token Radar v2 — fitted size-curve value × token odds (AUC 0.803, walk-forward miss ×2.43), 758 protocols accounted, 198 ranked, costed farm verdicts.**

It reads a sealed DefiLlama snapshot of 758 protocols and answers: which pre-token protocol is worth farming next, and what exactly do you do about it?

## Model

- **Launch value** — a Huber-robust log-log size curve, `log(mcap) = 9.096 + 0.415·log(TVL) + chains + category`, fitted at run time on 92 comparable protocols whose token already trades. Extra terms (chains, category, age, 7-day growth) are kept only when deterministic 5-fold CV improves: chains (×3.58 → ×3.24) and category (→ ×3.14) survived; age (×3.17) and growth (×3.38) were rejected. Walk-forward validation (train on older listings, test on the next year, n=45) gives a median miss of ×2.43 against ×4.64 for a TVL-only baseline.
- **Token odds** — an L2 logistic model on 525 protocols outside bridge/CEX/liquid-staking categories (size, age bins, growth, chain count, shrunk category rate): 5-fold CV AUC 0.803, Brier 0.177 vs 0.241 base rate.
- **Implied value = launch value × token odds**, with CV-residual value ranges and P10–P90 rank ranges from 60 bootstrap refits of both models.
- **Accounting** — 758 = 198 ranked pre-token (all 40 watchlist covered) + 416 already record a token + 144 set aside as wrapped/staked/bridged/CEX or version-marker products.
- **Farm verdicts** — 54 FARM / 87 MARGINAL / 24 WAIT / 33 SKIP. Each of the 198 rows carries a 9-step costed plan: deposit sized at the net optimum, pro-rata share diluted 8×, 1.04% carry hurdle over 12 weeks, chain-tier gas, minutes per week, and an exit rule.

Every number on the dashboard is computed by the program from the snapshot at run time; nothing is hardcoded per protocol.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=kit/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Node 22+, standard library only, deterministic (two runs are byte-identical). It reads `/input/snapshot.json` (or `--input` / `MAKEFUN_INPUT_DIR`), writes the ranked board to `/output/board.json`, the dashboard data to `/output/data.js`, copies `dashboard/` and `screenshots/` to `/output`, and writes `/output/dossier.json`. The dashboard is a static offline page: evidence-first cover, sortable/filterable board, per-protocol detail with model breakdown and farm economics.

---

<sub>Entered on [make.fun](https://make.fun/?ref=crwhvsxm&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
