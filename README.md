# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/UltraViewer/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/UltraViewer/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

**Token Radar v4 — ensemble size-curve value × chain-aware token odds (walk-forward miss ×1.96, CV miss ×2.94, odds AUC 0.834, Brier 0.162), 758 protocols accounted, 198 ranked, costed farm verdicts.**

It reads a sealed DefiLlama snapshot of 758 protocols and answers: which pre-token protocol is worth farming next, and what exactly do you do about it?

## Model

- **Launch value** — the median of three Huber-robust log-log size curves (chain-count, chains≥5 indicator, and clipped 7-day-growth variants), each with a shrunk category-family adjustment, fitted at run time on 92 comparable protocols whose token already trades. Category families pool sparse categories (9–28 peers per family adjustment instead of 1–14 per category), which is what moved both held-out scores. Deterministic 5-fold CV median miss ×2.94 (TVL-only baseline ×4.71); walk-forward validation (train on older listings, test on the next year, n=45) ×1.96 against ×4.64 for the baseline. Every candidate term is scored by both tests on the dashboard; age was rejected for launch value.
- **Token odds** — a ridge logistic model on 525 protocols outside bridge/CEX/liquid-staking categories: size, age, growth, chain count, one-hot category, plus v4 chain identity (home chain + presence for the twelve most common chains — ecosystems differ in how often their protocols record a token) and name traits. Same deterministic 5-fold CV, term by term: v3 features AUC 0.812 / Brier 0.173 → + chain identity 0.829 / 0.165 → final 0.834 / 0.162 (base rate 0.241). The gain also held under random and hash fold assignments. Market-cap presence is never a feature: it is recorded only for token protocols, so it would leak the label.
- **Implied value = launch value × token odds**, with CV-residual value ranges and P10–P90 rank ranges from 60 bootstrap refits of both models.
- **Accounting** — 758 = 198 ranked pre-token (all 40 watchlist covered) + 416 already record a token + 144 set aside as wrapped/staked/bridged/CEX or version-marker products.
- **Farm verdicts** — 48 FARM / 77 MARGINAL / 29 WAIT / 44 SKIP. Each of the 198 rows carries a 10-step costed plan with category-specific actions: deposit sized at the net optimum, pro-rata share diluted 8×, 1.04% carry hurdle over 12 weeks, chain-tier gas, minutes per week, snapshot readiness, and an exit rule.

Every number on the dashboard is computed by the program from the snapshot at run time; nothing is hardcoded per protocol.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=kit/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Node 22+, standard library only, deterministic (two runs are byte-identical). It reads `/input/snapshot.json` (or `--input` / `MAKEFUN_INPUT_DIR`), writes the ranked board to `/output/board.json`, the dashboard data to `/output/data.js`, copies `dashboard/` and `screenshots/` to `/output`, and writes `/output/dossier.json`. The dashboard is a static offline page: evidence-first cover with the top board rows in the first screen, sortable/filterable board, per-protocol detail with model breakdown and farm economics.

---

<sub>Entered on [make.fun](https://make.fun/?ref=crwhvsxm&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
