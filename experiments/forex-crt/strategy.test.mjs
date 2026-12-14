import assert from "node:assert/strict";
import test from "node:test";
import { backtest, isNewYorkSession, parseBars } from "./strategy.mjs";

test("parses strict OHLC rows and requires explicit timestamp offsets", () => {
  const bars = parseBars(
    "timestamp,open,high,low,close\n2026-01-05T08:00:00Z,1,1.2,0.9,1.1",
  );
  assert.equal(bars[0].time, Date.parse("2026-01-05T08:00:00Z"));
  assert.throws(
    () => parseBars("timestamp,open,high,low,close\n2026-01-05 08:00,1,1.2,0.9,1.1"),
    /UTC offset/,
  );
  assert.throws(
    () => parseBars("timestamp,open,high,low,close\n2026-01-05T08:00:00Z,1,0.8,0.9,1.1"),
    /inconsistent OHLC/,
  );
});

test("uses the DST-aware New York entry window", () => {
  assert.equal(isNewYorkSession(Date.parse("2026-01-05T14:00:00Z")), true);
  assert.equal(isNewYorkSession(Date.parse("2026-07-06T12:00:00Z")), true);
  assert.equal(isNewYorkSession(Date.parse("2026-07-06T16:00:00Z")), false);
});

test("produces a bearish CRT paper trade with staged exits and friction", () => {
  const h4 = [
    { time: Date.parse("2026-01-05T12:00:00Z"), open: 96, high: 97, low: 95, close: 96.5 },
    { time: Date.parse("2026-01-05T16:00:00Z"), open: 97, high: 100, low: 96, close: 99 },
    { time: Date.parse("2026-01-05T20:00:00Z"), open: 101, high: 102, low: 98, close: 101.5 },
    { time: Date.parse("2026-01-06T00:00:00Z"), open: 100, high: 101, low: 97.5, close: 100 },
    { time: Date.parse("2026-01-06T04:00:00Z"), open: 100, high: 102.5, low: 99, close: 101 },
  ];
  const m15 = [
    { time: Date.parse("2026-01-06T12:00:00Z"), open: 101.5, high: 102, low: 101, close: 101.5 },
    { time: Date.parse("2026-01-06T12:15:00Z"), open: 101.2, high: 101.7, low: 100.8, close: 101.1 },
    { time: Date.parse("2026-01-06T12:30:00Z"), open: 101, high: 101.5, low: 100.5, close: 101 },
    { time: Date.parse("2026-01-06T12:45:00Z"), open: 101, high: 101.6, low: 100.6, close: 101 },
    { time: Date.parse("2026-01-06T13:00:00Z"), open: 101, high: 101.4, low: 100.8, close: 101 },
    { time: Date.parse("2026-01-06T13:15:00Z"), open: 100.3, high: 100.4, low: 100.2, close: 100.3 },
    { time: Date.parse("2026-01-06T13:30:00Z"), open: 100.4, high: 100.7, low: 100.3, close: 100.5 },
    { time: Date.parse("2026-01-06T13:45:00Z"), open: 100.8, high: 101, low: 100.7, close: 100.9 },
    { time: Date.parse("2026-01-06T14:00:00Z"), open: 100, high: 100.1, low: 99.9, close: 100 },
    { time: Date.parse("2026-01-06T14:15:00Z"), open: 99, high: 99.2, low: 97.9, close: 98 },
  ];

  const result = backtest({ h4, m15, pipSize: 0.1, spreadPips: 0.2, slippagePips: 0.1 });
  assert.equal(result.summary.trades, 1);
  assert.equal(result.trades[0].side, "short");
  assert.equal(result.trades[0].stop, 102);
  assert.equal(result.trades[0].partialTarget, 100);
  assert.equal(result.trades[0].target, 98);
  assert.deepEqual(result.trades[0].legs.map((leg) => leg.reason), ["partial", "target"]);
  assert.ok(result.trades[0].r > 0);
  assert.equal(result.assumptions.spreadPips, 0.2);
  assert.equal(result.summary.startBalance, 2000);
  assert.equal(result.summary.endBalance, 2000 * (1 + result.trades[0].r * 0.01));
});

test("does not enter on an out-of-session FVG retest", () => {
  const h4 = [
    { time: Date.parse("2026-01-05T12:00:00Z"), open: 96, high: 97, low: 95, close: 96.5 },
    { time: Date.parse("2026-01-05T16:00:00Z"), open: 97, high: 100, low: 96, close: 99 },
    { time: Date.parse("2026-01-05T20:00:00Z"), open: 101, high: 102, low: 98, close: 101.5 },
    { time: Date.parse("2026-01-06T00:00:00Z"), open: 100, high: 101, low: 97.5, close: 100 },
    { time: Date.parse("2026-01-06T04:00:00Z"), open: 100, high: 102.5, low: 99, close: 101 },
  ];
  const m15 = [
    { time: Date.parse("2026-01-06T12:00:00Z"), open: 101.5, high: 102, low: 101, close: 101.5 },
    { time: Date.parse("2026-01-06T12:15:00Z"), open: 101.2, high: 101.7, low: 100.8, close: 101.1 },
    { time: Date.parse("2026-01-06T12:30:00Z"), open: 101, high: 101.5, low: 100.5, close: 101 },
    { time: Date.parse("2026-01-06T12:45:00Z"), open: 101, high: 101.6, low: 100.6, close: 101 },
    { time: Date.parse("2026-01-06T13:00:00Z"), open: 101, high: 101.4, low: 100.8, close: 101 },
    { time: Date.parse("2026-01-06T13:15:00Z"), open: 100.3, high: 100.4, low: 100.2, close: 100.3 },
    { time: Date.parse("2026-01-06T19:30:00Z"), open: 100.4, high: 100.7, low: 100.3, close: 100.5 },
  ];
  const result = backtest({ h4, m15, pipSize: 0.1 });
  assert.equal(result.summary.trades, 0);
});
