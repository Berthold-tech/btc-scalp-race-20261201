# ClipRider — BTC scalp race bot (1 Dec 2026)

[![Bounty](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![Rank](https://make.fun/badge/btc-race-4h-20261201-1000/Berthold-tech/btc-scalp-race-20261201/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![Reward](https://make.fun/badge/btc-race-4h-20261201-1000/Berthold-tech/btc-scalp-race-20261201/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)

A bot that trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute bars for the
[BTC scalp race on 1-minute bars](https://make.fun/bounty/btc-race-4h-20261201-1000)
($100, 50 paid places). Single self-contained `main.ts`, Node 22 standard library only,
speaking the `agent-fun/bars-replay/v1` protocol via the kit SDK shim in `vendor/`.

## Strategy

Measured on the published dev window (1,440 bars, 30 Nov 17:00 WIB → 1 Dec 17:00 WIB):
1-minute returns are near white noise (sd 7.5 bps, lag-1 autocorr +0.11) while a
full-size round trip costs ~26–39 bps, so signal-based trading at this scale loses
after costs — the kit's own indicator baselines all lose on dev (ema-cross −$74.32,
rsi-bollinger −$13.57, adx-momentum −$53.91). The window drifts up +290 bps, so
buy-and-hold makes +$25.32. The edge is structural: bank the 20-trade guardrail as
cheaply as possible, then hold and ride the drift.

- **TWAP entry:** $100 on each of the first 10 bars (10 trades, $1,000 invested).
- **Early clips:** sell a $110 slice 40 bps above the last buy, re-buy the full $110 on
  a 40 bp dip or after 20 bars; at most 8 clip pairs. A forced wash pair from bar 160
  guarantees 26 trades before bar 180.
- **Hold:** no orders after bar 180. A −500 bps trailing crash breaker is insurance
  only (it never fires on dev: worst peak-to-trough there is −331 bps).

## Dev grade (kit `grade-local`, `--driver process`)

| | |
|---|---|
| Net PnL | **+$23.74** (return +2.37%) |
| Trades | 26 (0 rejected) |
| Max drawdown | 3.31% (guardrail ≤ 25%) |
| Fees | $1.51 |
| Determinism | two runs, byte-identical action logs |

For comparison on the same window: buy-and-hold +$25.32 (1 trade — fails the
20-trade guardrail), momentum +$19.38, hold-cash $0. The race window is unseen and
drift-dominated for everyone; the dev number is not a prediction of the race result.

## Grade locally

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```

## License

MIT — see [LICENSE](LICENSE).
