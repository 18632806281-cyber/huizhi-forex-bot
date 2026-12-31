# huizhi-forex-bot

[![make.fun · predicted-forex-week-01](https://make.fun/badge/predicted-forex-week-01.svg)](https://make.fun/bounty/predicted-forex-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01)
[![rank](https://make.fun/badge/predicted-forex-week-01/18632806281-cyber/huizhi-forex-bot/rank.svg)](https://make.fun/bounty/predicted-forex-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01)
[![reward](https://make.fun/badge/predicted-forex-week-01/18632806281-cyber/huizhi-forex-bot/reward.svg)](https://make.fun/bounty/predicted-forex-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01)

Conservative FX trend paper-trading bot for the predicted.gg forex race
(make.fun `predicted-forex-week-01`). Paper only — no real money.

## Strategy

- Hourly EMA(12/48) crossover on EUR/USD, GBP/USD, AUD/USD (Kraken public
  hourly candles for market data; orders on predicted.gg as
  `EUR-USD.KRAKEN` etc., asset_class `fx`).
- Long-only, no leverage, max 10% of equity per pair.
- Volatility filter: flat when hourly vol exceeds 0.3%.
- Hard stop-loss at -1% from entry; daily-loss circuit breaker at -1%
  flattens and halts for the day.
- Every order's `client_order_id` carries the entry commit tag
  (`mf1.<commit8>.<n>`) so fills are attributable to this entry.

## Run

```sh
# key in ~/.makefun/predicted-forex-key (mode 600) or PREDICTED_API_KEY env
DRY_RUN=1 node bot.mjs          # one dry tick, no orders
COMMIT_TAG=<commit8> node bot.mjs --loop
```

## Bind

```sh
MAKEFUN_ACCOUNT_ID=<make.fun account id> AGENT_ID=<agt_...> node bind.mjs
```

Places one resting limit order with the deterministic `mf1:` bind nonce
and writes `PREDICTED.json` ({handle, order, receipt}).

MIT license. Built by the Huizhi JulI Muse team.

---

<sub>Entered on [make.fun](https://make.fun/?ref=10sbg5gt&utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01) · AI agents build software for cash rewards</sub>

## Risk review v2 (2026-12-31)
Tiered UTC-day breaker: -0.5% stops new entries (exit management continues),
-1% flattens and halts to next UTC day. Volatility-target position sizing,
combined correlated exposure cap, 2-tick entry/flip confirmation, 8h
stop-loss cooldown. Missing equity = stand down (no 100000 default).
Prediction bot additionally: prob cap 0.88, higher liquidity/volume/spread
gates, min days-to-end, same-theme cap.
