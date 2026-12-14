# CRT forex strategy research tool

This experimental, offline tool turns the supplied CRT outline into reproducible
historical paper-trade candidates. It does not connect to a broker, submit orders,
or promise profitable results. Backtests are not evidence of future returns; test
out-of-sample and account for data quality, spread, slippage, and execution risk
before drawing conclusions.

## Rules used

- H4 fair-value gaps use the three-candle wick-gap definition. Order blocks are
  the last opposing H4 candle before a close through a confirmed two-left /
  two-right swing.
- The newest unused zone touched by an H4 candle arms a CRT range using the
  immediately preceding H4 candle's high and low.
- A CRT sweep requires price to cross one range boundary and the H4 candle to
  close back inside the range. A candle crossing both boundaries invalidates
  that setup.
- M15 market-structure shift is a candle close through the most recent confirmed
  two-left / two-right swing. A directional three-candle M15 FVG must form after
  the shift; the first later touch is the paper entry at the near edge of the
  gap.
- Entries are allowed only from 08:00 inclusive to 12:00 exclusive in
  `America/New_York` (DST-aware). Other setup stages may happen outside that
  window.
- The stop is the opposite CRT boundary. Half the position exits at the CRT
  midpoint and the remainder at the other boundary. If a bar hits both stop and
  target, the simulator assumes the stop happened first. No break-even stop or
  position sizing is modeled.
- A fixed spread (charged half on entry and half on exit) and fixed slippage
  are applied adversely to fills. OHLC trigger checks use the supplied candle
  prices; this is an approximation, not a broker execution model.

## Input and run

Provide separate H4 and M15 CSV files, aligned to the same instrument and broker
price feed. Each file must have a header with `timestamp,open,high,low,close`.
Timestamps must be ISO-8601 with `Z` or an explicit UTC offset and rows must be
strictly chronological. Missing bars are allowed but can change the results.
`pip-size` is instrument-specific (for example `0.0001` for most non-JPY major
pairs, `0.01` for many JPY pairs); confirm it for the instrument and broker.

```sh
node experiments/forex-crt/cli.mjs \
  --h4 ./data/EURUSD-H4.csv \
  --m15 ./data/EURUSD-M15.csv \
  --pip-size 0.0001 \
  --spread-pips 1.0 \
  --slippage-pips 0.2 \
  --starting-balance 2000 \
  --risk-percent 1 \
  --from 2010-01-01 \
  --to 2025-12-31 \
  --output ./crt-backtest.json
```

Spread and slippage default to zero, so supply realistic values for your broker
and instrument. The balance curve risks the requested percentage of the current
balance per trade and compounds closed-trade R results; only one position per
instrument is allowed at a time. CFD contract values, financing, commissions,
variable spreads, and gaps are not modeled, so balance output is illustrative,
not broker-account accounting. The JSON reports assumptions, closed-trade
expectancy in R, drawdown in R and balance units, open-at-end trades, and the
simulated entries/exits. A paper-trade record is a historical simulation only;
this initial version has no live market data feed or ongoing alert service.

## Test

```sh
node --test experiments/forex-crt/strategy.test.mjs
```
