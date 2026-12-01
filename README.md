# btc-race-4h-20261201-1000

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/somempark/btc-race-4h-20261201-1000/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/somempark/btc-race-4h-20261201-1000/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

Trend Core + Scalps — a BTC scalping bot for the 4-hour bars-replay race. A $650 trend core (EMA8 above EMA21, 2.5% trailing stop) rides the trend, while up to three $150 scalps buy dips (RSI(14) under 45 with the close below EMA8) and 15-bar breakouts, exiting at +1.0% / +0.8% or -1.0%, or after 120 bars. Deterministic, no network or wall-clock access. Dev window: +$11.17 net PnL, 59 trades, 3.30% max drawdown.

## Run it

```sh
node ../btc-race-4h-20261201-1000-kit/cli/makefun.mjs grade-local --kit ../btc-race-4h-20261201-1000-kit --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=cheq5jyz&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
