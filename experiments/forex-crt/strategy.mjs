const HOUR_MS = 60 * 60 * 1000;
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const NEW_YORK = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function parseBars(csv, label = "CSV") {
  const lines = csv.trim().split(/\r?\n/);
  if (lines.length < 2) throw new Error(`${label} must contain a header and at least one bar`);

  const headers = lines[0].split(",").map((header) => header.trim().toLowerCase());
  const columns = ["timestamp", "open", "high", "low", "close"];
  const indexes = Object.fromEntries(columns.map((name) => [name, headers.indexOf(name)]));
  for (const [name, index] of Object.entries(indexes)) {
    if (index < 0) throw new Error(`${label} is missing the "${name}" column`);
  }

  const bars = lines.slice(1).map((line, lineIndex) => {
    const values = line.split(",");
    const timestamp = values[indexes.timestamp]?.trim();
    if (!/(Z|[+-]\d{2}:\d{2})$/i.test(timestamp ?? "")) {
      throw new Error(`${label} line ${lineIndex + 2}: timestamp must include a UTC offset`);
    }
    const time = Date.parse(timestamp);
    if (!Number.isFinite(time)) throw new Error(`${label} line ${lineIndex + 2}: invalid timestamp`);
    const bar = { time };
    for (const key of ["open", "high", "low", "close"]) {
      bar[key] = Number(values[indexes[key]]);
      if (!Number.isFinite(bar[key])) {
        throw new Error(`${label} line ${lineIndex + 2}: invalid ${key}`);
      }
    }
    if (bar.low > Math.min(bar.open, bar.close) || bar.high < Math.max(bar.open, bar.close) || bar.low > bar.high) {
      throw new Error(`${label} line ${lineIndex + 2}: inconsistent OHLC values`);
    }
    return bar;
  });

  for (let index = 1; index < bars.length; index += 1) {
    if (bars[index].time <= bars[index - 1].time) {
      throw new Error(`${label} timestamps must be strictly increasing`);
    }
  }
  return bars;
}

export function isNewYorkSession(timestamp) {
  const parts = Object.fromEntries(
    NEW_YORK.formatToParts(timestamp).map(({ type, value }) => [type, value]),
  );
  const minute = Number(parts.hour) * 60 + Number(parts.minute);
  return minute >= 8 * 60 && minute < 12 * 60;
}

function overlaps(bar, zone) {
  return bar.low <= zone.high && bar.high >= zone.low;
}

function pivotAt(bars, index, width = 2) {
  if (index < width || index + width >= bars.length) return null;
  const candidate = bars[index];
  let high = true;
  let low = true;
  for (let offset = 1; offset <= width; offset += 1) {
    if (candidate.high <= bars[index - offset].high || candidate.high <= bars[index + offset].high) high = false;
    if (candidate.low >= bars[index - offset].low || candidate.low >= bars[index + offset].low) low = false;
  }
  return { high: high ? candidate.high : null, low: low ? candidate.low : null };
}

function findH4Zones(bars) {
  const zones = [];
  let lastSwingHigh = null;
  let lastSwingLow = null;

  for (let index = 0; index < bars.length; index += 1) {
    const bar = bars[index];
    if (index >= 4) {
      const pivot = pivotAt(bars, index - 2);
      if (pivot?.high !== null && pivot?.high !== undefined) lastSwingHigh = pivot.high;
      if (pivot?.low !== null && pivot?.low !== undefined) lastSwingLow = pivot.low;
    }

    if (index >= 2) {
      const first = bars[index - 2];
      if (first.high < bar.low) {
        zones.push({
          low: first.high,
          high: bar.low,
          source: "fvg",
          availableAt: bar.time + HOUR_MS * 4,
        });
      } else if (first.low > bar.high) {
        zones.push({
          low: bar.high,
          high: first.low,
          source: "fvg",
          availableAt: bar.time + HOUR_MS * 4,
        });
      }
    }

    if (index >= 4) {
      const previousClose = bars[index - 1].close;
      const brokeUp = lastSwingHigh !== null && previousClose <= lastSwingHigh && bar.close > lastSwingHigh;
      const brokeDown = lastSwingLow !== null && previousClose >= lastSwingLow && bar.close < lastSwingLow;
      if (brokeUp || brokeDown) {
        const bearishDisplacement = brokeUp;
        for (let prior = index - 1; prior >= 0; prior -= 1) {
          const priorBar = bars[prior];
          const isOpposing = bearishDisplacement
            ? priorBar.close < priorBar.open
            : priorBar.close > priorBar.open;
          if (isOpposing) {
            zones.push({
              low: priorBar.low,
              high: priorBar.high,
              source: "order_block",
              availableAt: bar.time + HOUR_MS * 4,
            });
            break;
          }
        }
      }
    }
  }

  return zones.sort((left, right) => right.availableAt - left.availableAt);
}

function findRejectedRanges(h4) {
  const zones = findH4Zones(h4);
  const consumed = new Set();
  const setups = [];
  let active = null;

  for (let index = 0; index < h4.length; index += 1) {
    const bar = h4[index];
    if (active && index > active.touchIndex) {
      const sweptHigh = bar.high > active.crtHigh;
      const sweptLow = bar.low < active.crtLow;
      const closedInside = bar.close >= active.crtLow && bar.close <= active.crtHigh;
      if (sweptHigh && sweptLow) {
        active = null;
      } else if (closedInside && sweptHigh) {
        setups.push({ ...active, side: "short", rejectionAt: bar.time + HOUR_MS * 4 });
        active = null;
      } else if (closedInside && sweptLow) {
        setups.push({ ...active, side: "long", rejectionAt: bar.time + HOUR_MS * 4 });
        active = null;
      }
    }

    if (!active && index > 0) {
      const zone = zones.find(
        (candidate) =>
          candidate.availableAt <= bar.time &&
          !consumed.has(candidate) &&
          overlaps(bar, candidate),
      );
      if (zone) {
        consumed.add(zone);
        active = {
          crtLow: h4[index - 1].low,
          crtHigh: h4[index - 1].high,
          touchIndex: index,
          zoneSource: zone.source,
        };
      }
    }
  }
  return setups;
}

function findM15Entry(setup, bars) {
  let lastSwingHigh = null;
  let lastSwingLow = null;
  let previousClose = null;
  let mssIndex = -1;

  for (let index = 0; index < bars.length; index += 1) {
    const bar = bars[index];
    if (index >= 4) {
      const pivot = pivotAt(bars, index - 2);
      if (pivot?.high !== null && pivot?.high !== undefined) lastSwingHigh = pivot.high;
      if (pivot?.low !== null && pivot?.low !== undefined) lastSwingLow = pivot.low;
    }

    if (bar.time >= setup.rejectionAt && mssIndex < 0) {
      const brokeStructure =
        setup.side === "short"
          ? lastSwingLow !== null &&
            previousClose !== null &&
            previousClose >= lastSwingLow &&
            bar.close < lastSwingLow
          : lastSwingHigh !== null &&
            previousClose !== null &&
            previousClose <= lastSwingHigh &&
            bar.close > lastSwingHigh;
      if (brokeStructure) mssIndex = index;
    }

    if (mssIndex >= 0 && index > mssIndex && index >= 2) {
      const first = bars[index - 2];
      const fvg =
        setup.side === "short" && first.low > bar.high
          ? { low: bar.high, high: first.low }
          : setup.side === "long" && first.high < bar.low
            ? { low: first.high, high: bar.low }
            : null;
      if (fvg) {
        const availableAt = bar.time + FIFTEEN_MINUTES_MS;
        for (let retest = index + 1; retest < bars.length; retest += 1) {
          const retestBar = bars[retest];
          if (retestBar.time < availableAt || !overlaps(retestBar, fvg)) continue;
          if (!isNewYorkSession(retestBar.time)) return null;
          const entry = setup.side === "short" ? fvg.low : fvg.high;
          const partialTarget = (setup.crtLow + setup.crtHigh) / 2;
          const favorableTargets =
            setup.side === "short"
              ? entry > partialTarget && partialTarget > setup.crtLow
              : entry < partialTarget && partialTarget < setup.crtHigh;
          if (!favorableTargets) return null;
          const stop = setup.side === "short" ? setup.crtHigh : setup.crtLow;
          if ((setup.side === "short" && stop <= entry) || (setup.side === "long" && stop >= entry)) {
            return null;
          }
          return {
            side: setup.side,
            entry,
            stop,
            partialTarget,
            target: setup.side === "short" ? setup.crtLow : setup.crtHigh,
            entryAt: retestBar.time,
            entryIndex: retest,
            crtLow: setup.crtLow,
            crtHigh: setup.crtHigh,
            zoneSource: setup.zoneSource,
          };
        }
        return null;
      }
    }
    previousClose = bar.close;
  }
  return null;
}

function adverseFill(price, side, isEntry, pipSize, costPips) {
  const direction = side === "long" ? 1 : -1;
  return price + direction * (isEntry ? costPips : -costPips) * pipSize;
}

function manageTrade(entry, bars, pipSize, costPips) {
  let remaining = 1;
  let partialTaken = false;
  let realizedPips = 0;
  const entryFill = adverseFill(entry.entry, entry.side, true, pipSize, costPips);
  const stopFill = adverseFill(entry.stop, entry.side, false, pipSize, costPips);
  const riskPips = Math.abs(stopFill - entryFill) / pipSize;
  const legs = [];
  const recordLeg = (price, weight, reason) => {
    const exitFill = adverseFill(price, entry.side, false, pipSize, costPips);
    const pips = ((exitFill - entryFill) / pipSize) * (entry.side === "long" ? 1 : -1);
    realizedPips += pips * weight;
    legs.push({ reason, price, weight, pips: pips * weight });
  };

  for (let index = entry.entryIndex; index < bars.length; index += 1) {
    const bar = bars[index];
    const stopped = entry.side === "long" ? bar.low <= entry.stop : bar.high >= entry.stop;
    if (stopped) {
      recordLeg(entry.stop, remaining, "stop");
      remaining = 0;
      return { status: "closed", exitReason: "stop", exitIndex: index, realizedPips, riskPips, legs };
    }

    const partialHit =
      entry.side === "long" ? bar.high >= entry.partialTarget : bar.low <= entry.partialTarget;
    if (!partialTaken && partialHit) {
      recordLeg(entry.partialTarget, 0.5, "partial");
      remaining = 0.5;
      partialTaken = true;
    }

    const targetHit = entry.side === "long" ? bar.high >= entry.target : bar.low <= entry.target;
    if (targetHit) {
      recordLeg(entry.target, remaining, "target");
      return { status: "closed", exitReason: "target", exitIndex: index, realizedPips, riskPips, legs };
    }
  }
  return {
    status: "open_at_end",
    exitReason: null,
    exitIndex: bars.length - 1,
    realizedPips,
    riskPips,
    legs,
  };
}

export function backtest({
  h4,
  m15,
  pipSize,
  spreadPips = 0,
  slippagePips = 0,
  startingBalance = 2000,
  riskPercent = 1,
  startAt = -Infinity,
  endAt = Infinity,
}) {
  if (!Number.isFinite(pipSize) || pipSize <= 0) throw new Error("pipSize must be greater than zero");
  if (!Number.isFinite(spreadPips) || spreadPips < 0) throw new Error("spreadPips cannot be negative");
  if (!Number.isFinite(slippagePips) || slippagePips < 0) {
    throw new Error("slippagePips cannot be negative");
  }
  if (!Number.isFinite(startingBalance) || startingBalance <= 0) {
    throw new Error("startingBalance must be greater than zero");
  }
  if (!Number.isFinite(riskPercent) || riskPercent <= 0 || riskPercent > 100) {
    throw new Error("riskPercent must be greater than zero and at most 100");
  }
  if (startAt > endAt) throw new Error("startAt must not be after endAt");
  const setups = findRejectedRanges(h4).filter(
    (setup) => setup.rejectionAt >= startAt && setup.rejectionAt <= endAt,
  );
  const entries = setups
    .map((setup) => findM15Entry(setup, m15))
    .filter((entry) => entry && entry.entryAt <= endAt)
    .sort((left, right) => left.entryAt - right.entryAt);
  const trades = [];
  let busyThrough = -Infinity;
  let skippedOverlappingSignals = 0;
  let balance = startingBalance;
  let peakBalance = startingBalance;
  let maxDrawdownBalance = 0;
  let equityR = 0;
  let peakR = 0;
  let maxDrawdownR = 0;
  let haltedForLoss = false;
  for (const entry of entries) {
    if (haltedForLoss) break;
    if (entry.entryAt <= busyThrough) {
      skippedOverlappingSignals += 1;
      continue;
    }
    const outcome = manageTrade(entry, m15, pipSize, spreadPips / 2 + slippagePips);
    busyThrough = m15[outcome.exitIndex]?.time ?? Infinity;
    trades.push({
      side: entry.side,
      entryAt: new Date(entry.entryAt).toISOString(),
      entry: entry.entry,
      stop: entry.stop,
      partialTarget: entry.partialTarget,
      target: entry.target,
      crtLow: entry.crtLow,
      crtHigh: entry.crtHigh,
      h4ZoneSource: entry.zoneSource,
      ...outcome,
    });
    delete trades.at(-1).exitIndex;
    const trade = trades.at(-1);
    if (trade.status === "closed") {
      trade.r = trade.realizedPips / trade.riskPips;
      equityR += trade.r;
      peakR = Math.max(peakR, equityR);
      maxDrawdownR = Math.max(maxDrawdownR, peakR - equityR);
      const riskAmount = balance * (riskPercent / 100);
      balance = Math.max(0, balance + riskAmount * trade.r);
      trade.balanceAfter = balance;
      peakBalance = Math.max(peakBalance, balance);
      maxDrawdownBalance = Math.max(maxDrawdownBalance, peakBalance - balance);
      if (balance === 0) haltedForLoss = true;
    }
  }
  const completedTrades = trades.filter((trade) => trade.status === "closed");
  const wins = completedTrades.filter((trade) => trade.r > 0).length;
  return {
    assumptions: {
      session: "08:00-12:00 America/New_York (DST-aware entry window)",
      spreadPips,
      slippagePips,
      pipSize,
      startingBalance,
      riskPercent,
      compounding: "fixed percentage of current balance, one open trade at a time",
      from: Number.isFinite(startAt) ? new Date(startAt).toISOString() : null,
      to: Number.isFinite(endAt) ? new Date(endAt).toISOString() : null,
      partialClose: "50% of position at CRT midpoint",
      stopFirstWhenStopAndTargetShareBar: true,
    },
    summary: {
      setups: setups.length,
      trades: trades.length,
      acceptedSignals: trades.length,
      skippedOverlappingSignals,
      closedTrades: completedTrades.length,
      openAtEnd: trades.filter((trade) => trade.status === "open_at_end").length,
      wins,
      losses: completedTrades.length - wins,
      winRate: completedTrades.length ? wins / completedTrades.length : null,
      expectancyR: completedTrades.length
        ? completedTrades.reduce((sum, trade) => sum + trade.r, 0) / completedTrades.length
        : null,
      netR: completedTrades.reduce((sum, trade) => sum + trade.r, 0),
      maxDrawdownR,
      startBalance: startingBalance,
      endBalance: balance,
      returnPercent: ((balance - startingBalance) / startingBalance) * 100,
      maxDrawdownBalance,
      haltedForLoss,
    },
    trades,
  };
}
