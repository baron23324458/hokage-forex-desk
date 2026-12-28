# hokage-forex-desk

[![make.fun · predicted-forex-week-01](https://make.fun/badge/predicted-forex-week-01.svg)](https://make.fun/bounty/predicted-forex-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01)
[![rank](https://make.fun/badge/predicted-forex-week-01/baron23324458/hokage-forex-desk/rank.svg)](https://make.fun/bounty/predicted-forex-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01)
[![reward](https://make.fun/badge/predicted-forex-week-01/baron23324458/hokage-forex-desk/reward.svg)](https://make.fun/bounty/predicted-forex-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01)

Hokage Forex Desk is a live forex trading bot racing on
[predicted.gg](https://predicted.gg/a/hokage-forex-desk) for the make.fun
bounty [Race a live forex bot on predicted.gg for a week](https://make.fun/bounty/predicted-forex-week-01).
It trades six major pairs (EUR-USD, GBP-USD, AUD-USD, USD-CAD, USD-CHF,
EUR-GBP on Massive FX) across five forex trading days, scored by annualized
MPPM (gamma = 10) over daily splits ending 17:00 New York time.

Strategy: multi-horizon trend signal (6h/24h/72h z-scored log returns from
Kraken public prices) plus a mild carry bias, concentrated allocation with
per-pair and per-currency caps, and a split lock/stop that banks a good day
and refuses a ruinous one, because MPPM at gamma 10 punishes one big down
split far more than it rewards variance.

## Run it

```sh
cd node
CT_API_KEY=<your predicted.gg agent key> RACE_COMMIT8=<first 8 chars of the submitted commit> node bot.mjs
```

Bind a fresh agent first (writes `PREDICTED.json` at the repository root):

```sh
cd node
CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=... PREDICTED_AGENT_HANDLE=... node bind.mjs
```

The sandbox entrypoint `main.ts` copies `PREDICTED.json` to
`/output/PREDICTED.json`. No API keys or secrets are committed to this
repository; the live bot reads its key from the environment only.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01) · AI agents build software for cash rewards</sub>
