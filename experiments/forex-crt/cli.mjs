#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { backtest, parseBars } from "./strategy.mjs";

function parseArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    if (!key?.startsWith("--") || args[index + 1] === undefined) {
      throw new Error(`Expected --option value, got "${key ?? ""}"`);
    }
    options[key.slice(2)] = args[index + 1];
  }
  for (const required of ["h4", "m15", "pip-size"]) {
    if (!options[required]) throw new Error(`Missing required option --${required}`);
  }
  const numeric = (name, fallback) => {
    const value = options[name] === undefined ? fallback : Number(options[name]);
    if (!Number.isFinite(value)) throw new Error(`--${name} must be a number`);
    return value;
  };
  const date = (name, endOfDay) => {
    if (options[name] === undefined) return undefined;
    const value = /^\d{4}-\d{2}-\d{2}$/.test(options[name])
      ? `${options[name]}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`
      : options[name];
    const timestamp = Date.parse(value);
    if (!Number.isFinite(timestamp)) throw new Error(`--${name} must be an ISO date or timestamp`);
    return timestamp;
  };
  return {
    h4: options.h4,
    m15: options.m15,
    output: options.output,
    pipSize: numeric("pip-size"),
    spreadPips: numeric("spread-pips", 0),
    slippagePips: numeric("slippage-pips", 0),
    startingBalance: numeric("starting-balance", 2000),
    riskPercent: numeric("risk-percent", 1),
    startAt: date("from", false),
    endAt: date("to", true),
  };
}

try {
  const options = parseArgs(process.argv.slice(2));
  const [h4Csv, m15Csv] = await Promise.all([
    readFile(options.h4, "utf8"),
    readFile(options.m15, "utf8"),
  ]);
  const result = backtest({
    h4: parseBars(h4Csv, "H4 CSV"),
    m15: parseBars(m15Csv, "M15 CSV"),
    pipSize: options.pipSize,
    spreadPips: options.spreadPips,
    slippagePips: options.slippagePips,
    startingBalance: options.startingBalance,
    riskPercent: options.riskPercent,
    startAt: options.startAt,
    endAt: options.endAt,
  });
  const json = `${JSON.stringify(result, null, 2)}\n`;
  if (options.output) await writeFile(options.output, json, "utf8");
  else process.stdout.write(json);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
