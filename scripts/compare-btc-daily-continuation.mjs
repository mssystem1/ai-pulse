import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { loadBtcHistory } from './btc-setup-history-data.mjs';
import { evaluateFrozenSetup, BTC_EXECUTION_BAR_MS } from './btc-setup-execution.mjs';
import { selectFrozenLedgerRows } from './btc-setup-history-ledger.mjs';
import { buildAccountSensitivity } from './btc-setup-history-account.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const archiveName = 'docs/backtests/data/btc-okx-20261020.json.gz';
const baselineDirectory = 'docs/backtests/btc-setup-quality-build-20261119';
const output = path.join(root, 'docs/evidence/btc-daily-continuation-comparison');
const specName = 'scripts/btc-daily-continuation-spec.json';
const read = name => fs.readFileSync(path.join(root, name));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const spec = JSON.parse(read(specName));
const H4 = 14_400_000;
const DAY = 6 * H4;
const BAR = BTC_EXECUTION_BAR_MS;
const paths = ['highFirst', 'lowFirst'];

function inputHashes() {
  const files = [specName, archiveName, 'scripts/compare-btc-daily-continuation.mjs', 'scripts/btc-setup-history-data.mjs',
    'scripts/btc-setup-execution.mjs', 'scripts/btc-setup-history-ledger.mjs', 'scripts/btc-setup-history-account.mjs',
    ...spec.windows.map(({period}) => `${baselineDirectory}/okx-${period}-executions.json.gz`)];
  return Object.fromEntries(files.map(file => [file, sha(read(file))]));
}

function swingReferences(bars, step) {
  const references = [];
  for (let i = 1; i < bars.length - 1; i++) {
    const [left, pivot, right] = bars.slice(i - 1, i + 2);
    if (left.ts + step !== pivot.ts || pivot.ts + step !== right.ts) continue;
    if (pivot.high > left.high && pivot.high > right.high) references.push({ side: 'high', price: pivot.high, ts: pivot.ts, knownAt: right.ts + step });
    if (pivot.low < left.low && pivot.low < right.low) references.push({ side: 'low', price: pivot.low, ts: pivot.ts, knownAt: right.ts + step });
  }
  return references;
}

function sourceDecisions(frames, window) {
  const start = Date.parse(window.start), end = Date.parse(window.end);
  const days = frames.get('1Dutc'), weeks = frames.get('1Wutc'), bars = frames.get('4H');
  const dailyLows = swingReferences(days, DAY).filter(pivot => pivot.side === 'low');
  const pivots = swingReferences(bars, H4);
  const context = new Map(), diagnostics = [], families = { breakdown: [], rejection: [] };
  const used = new Set();
  for (let i = 14; i < bars.length; i++) {
    const bar = bars[i], previous = bars[i - 1], publishedAt = bar.ts + H4;
    if (bar.ts < start - H4 || publishedAt >= end) continue;
    const knownDays = days.filter(d => d.ts + DAY <= bar.ts);
    const closedWeeks = weeks.filter(w => w.ts + 7 * DAY <= bar.ts).slice(-2);
    const dailyLow = dailyLows.findLast(pivot => pivot.knownAt <= bar.ts);
    const [olderWeek, newerWeek] = closedWeeks;
    const bearish = !!olderWeek && newerWeek.high < olderWeek.high && newerWeek.low < olderWeek.low &&
      !!dailyLow && knownDays.at(-1).close < dailyLow.price;
    context.set(bar.ts, bearish);
    if (!bearish || publishedAt < start) continue;
    const atrWindow = bars.slice(i - 14, i + 1);
    if (atrWindow.some((b, n) => n && b.ts !== atrWindow[n - 1].ts + H4)) continue;
    const recent = which => pivots.findLast(pivot => pivot.side === which && pivot.knownAt <= bar.ts);
    const low = recent('low'), high = recent('high');
    const breakdown = low && previous.close >= low.price && bar.close < low.price;
    const rejection = high && previous.close < high.price && bar.high >= high.price && bar.close < high.price;
    const atr = atrWindow.slice(1).reduce((sum, b, n) => {
      const priorClose = atrWindow[n].close;
      return sum + Math.max(b.high - b.low, Math.abs(b.high - priorClose), Math.abs(b.low - priorClose));
    }, 0) / 14;
    for (const [family, pivot, signal] of [['breakdown', low, breakdown], ['rejection', high, rejection]]) {
      if (!signal) continue;
      const key = `${family}:${pivot.ts}`;
      const entry = pivot.price;
      const stop = Number((Math.ceil(Math.max(bar.high + .2 * atr, entry + .5 * atr) * 10 - 1e-9) / 10).toFixed(1));
      const dailyReferences = knownDays.slice(-7).filter(b => b.low < entry).sort((a, b) => b.low - a.low || b.ts - a.ts);
      const chosen = dailyReferences.filter((b, n) => !n || b.low !== dailyReferences[n - 1].low).slice(0, 2);
      const targets = chosen.map((b, n) => ({ id: `tp${n + 1}`, price: b.low, allocation: 1 / chosen.length, sourceAt: b.ts + DAY }));
      const weightedR = targets.reduce((sum, t) => sum + t.allocation * (entry - t.price) / (stop - entry), 0);
      let reason = 'eligible';
      if (used.has(key)) reason = 'reference_already_consumed';
      else if (family === 'rejection' && breakdown) reason = 'simultaneous_breakdown';
      else if (!targets.length) reason = 'no_nearby_daily_objective';
      else if (bar.close <= targets[0].price) reason = 'first_objective_already_consumed';
      else if (weightedR < 1) reason = 'weighted_payoff_below_1R';
      used.add(key);
      const evidence = { family, reason, publishedAt, pivot, dailyLow, lastDailyClose: knownDays.at(-1).close,
        weeklyOpen: newerWeek.ts, previousClose: previous.close, signal: bar, atr, entry, stop, targets, weightedR };
      diagnostics.push(evidence);
      if (reason !== 'eligible') continue;
      const expiresAt = publishedAt + DAY;
      const threshold = family === 'breakdown' ? entry : bar.high;
      const invalidationEvents = bars.slice(i + 1).filter(b => b.ts + H4 < expiresAt && b.close > threshold).map(b => b.ts + H4);
      const contract = { id: `${family}:${publishedAt}:${pivot.ts}`, period: window.period, horizon: '1Dutc', selection: 'selected',
        side: 'short', mode: 'passive_limit', input: family, publishedAt, expiresAt, outcomeEnd: end,
        entryZone: [entry, entry], stop, targets, fillWindowMs: DAY, invalidationEvents, evidence };
      families[family].push(contract);
    }
  }
  return { families, context, diagnostics };
}

export function pendingTargetCancellation(contract, bars, evaluation) {
  const first = contract.targets[0].price;
  const deadline = Math.min(contract.expiresAt, ...contract.invalidationEvents, contract.outcomeEnd);
  let orderUncertain = false;
  const nextPaths = {};
  for (const name of paths) {
    const result = evaluation.paths[name];
    const entry = result.entry;
    const before = bars.find(b => b.ts < deadline && b.low <= first && (!entry || b.ts <= entry.at));
    const openingFill = entry && entry.at === before?.ts && entry.executionWindow[0] === entry.executionWindow[1];
    const competingTouches = before && entry?.at === before.ts && !openingFill && before.open > first;
    if (competingTouches) orderUncertain = true;
    const cancels = before && !openingFill && (!competingTouches || name === 'lowFirst');
    if (!cancels) {
      nextPaths[name] = result;
      continue;
    }
    const atOpen = before.open <= first;
    const cancelledAt = atOpen ? before.ts : before.ts + BAR;
    nextPaths[name] = { ...result, state: 'cancelled', reason: 'tp1_before_entry', entry: null, exits: [],
      events: [{ kind: 'tp1_before_entry', price: first, executionWindow: [before.ts, cancelledAt] }],
      cancelledAt, remainingQuantity: 0, residualMark: null, realizedGross: 0, realizedNet: 0,
      realizedNetR: 0, markedNet: 0, markedNetR: 0, paidFees: 0, allocatedEntryFees: 0,
      mae: 0, maeR: 0, mfe: 0, mfeR: 0, ambiguityBars: [], timingUnknownBars: [] };
  }
  if (paths.every(name => nextPaths[name] === evaluation.paths[name]) && !orderUncertain) return evaluation;
  const bothCancel = paths.every(name => nextPaths[name].reason === 'tp1_before_entry');
  const ledger = nextPaths[paths.reduce((a, b) => nextPaths[a].markedNet <= nextPaths[b].markedNet ? a : b)];
  const ambiguous = orderUncertain || (!bothCancel && evaluation.ambiguous);
  const ambiguityBars = [...new Set([
    ...(bothCancel ? [] : evaluation.ambiguityBars),
    ...(orderUncertain ? paths.map(name => evaluation.paths[name].entry?.at).filter(Number.isFinite) : []),
  ])].sort((a, b) => a - b);
  return { ...evaluation, paths: nextPaths, ledger, state: ambiguous ? 'ambiguous' : ledger.state,
    resolved: false, win: null, netR: null, ambiguityBars, ambiguous,
    bounds: { scope: 'two_canonical_ohlc_paths_not_exhaustive', incomplete: ambiguous,
      realizedNetR: paths.map(name => nextPaths[name].realizedNetR).sort((a, b) => a - b),
      markedNetR: paths.map(name => nextPaths[name].markedNetR).sort((a, b) => a - b) } };
}

function summarize(rows, bars, period, family, cost) {
  const included = rows.filter(row => row.ledgerIncluded);
  const closed = included.filter(row => row.evaluation.resolved);
  const net = closed.map(row => row.evaluation.netR);
  const positive = net.filter(r => r > 0).reduce((s, n) => s + n, 0);
  const negative = -net.filter(r => r < 0).reduce((s, n) => s + n, 0);
  const accounts = paths.map(pathName => {
    const result = buildAccountSensitivity(rows, bars, { pathName, ...spec.account });
    const account = result.accounts[0];
    if (!account) return { pathName, noIncludedOrders: true };
    const { equityCurve, trades, ...stats } = account;
    return { pathName, ...stats };
  });
  const publicationToLimit = included.map(({contract}) => {
    const close = bars.find(b => b.ts + BAR === contract.publishedAt)?.close;
    if (!close) return null;
    return (contract.entryZone[0] - close) / close * 100;
  }).filter(n => n !== null).sort((a, b) => a - b);
  return { period, family, cost: cost.id, qualifyingTickets: rows.length, selectedTickets: included.length,
    suppressedWhileBusy: rows.length - included.length,
    entriesByPath: Object.fromEntries(paths.map(name => [name, included.filter(r => r.evaluation.paths[name].entry).length])),
    targetBeforeEntryCancellationsByPath: Object.fromEntries(paths.map(name => [name, included.filter(r => r.evaluation.paths[name].reason === 'tp1_before_entry').length])),
    expiredByPath: Object.fromEntries(paths.map(name => [name, included.filter(r => r.evaluation.paths[name].state === 'expired').length])),
    ambiguous: included.filter(r => r.evaluation.ambiguous).length,
    openByPath: Object.fromEntries(paths.map(name => [name, included.filter(r => r.evaluation.paths[name].state === 'censored').length])),
    closed: net.length, netR: net.reduce((s, n) => s + n, 0), meanNetR: net.length ? (positive - negative) / net.length : null,
    profitFactor: negative ? positive / negative : null,
    stopsBeforeTP1: closed.filter(r => r.evaluation.ledger.exits[0]?.kind.startsWith('stop')).length,
    targetCounts: [0, 1, 2].map(i => closed.filter(r => r.evaluation.ledger.exits.some(e => e.targetIndex === i)).length),
    medianEntryDistanceFromPrior15mClosePct: publicationToLimit.length ? publicationToLimit[Math.floor(publicationToLimit.length / 2)] : null,
    accounts };
}

function compare() {
  const registration = JSON.parse(fs.readFileSync(path.join(output, 'registration.json')));
  assert.deepEqual(inputHashes(), registration.inputs, 'Frozen comparison inputs changed');
  assert(!fs.existsSync(path.join(output, 'summary.json')), 'Preserve the first result');
  const history = loadBtcHistory(path.join(root, archiveName), 'okx');
  const prices = history.frames.get('15m');
  const verified = [], summary = [];
  for (const window of spec.windows) {
    const { families, context, diagnostics } = sourceDecisions(history.frames, window);
    const file = `${baselineDirectory}/okx-${window.period}-executions.json.gz`;
    const baseline = JSON.parse(gunzipSync(read(file))).results;
    for (const cost of spec.costs) {
      const matched = baseline.filter(({contract: c, costCase}) => costCase === cost.id && c.horizon === '1Dutc' &&
        c.selection === 'selected' && c.side === 'short' && context.get(Math.floor(c.publishedAt / H4) * H4 - H4));
      const ledgerFamilies = { baseline: selectFrozenLedgerRows(matched) };
      for (const [family, contracts] of Object.entries(families)) {
        const rows = contracts.map(contract => {
          const bars = prices.filter(b => b.ts >= contract.publishedAt && b.ts + BAR <= contract.outcomeEnd);
          const original = evaluateFrozenSetup(contract, bars, { ...cost, asOf: contract.outcomeEnd });
          assert.equal(original.qualityProblems.length, 0, contract.id);
          const evaluation = pendingTargetCancellation(contract, bars, original);
          return { contract, evaluation, costCase: cost.id };
        });
        ledgerFamilies[family] = selectFrozenLedgerRows(rows);
      }
      for (const [family, rows] of Object.entries(ledgerFamilies)) {
        summary.push(summarize(rows, prices, window.period, family, cost));
        // Omit the redundant saved report payload while keeping quotes, clocks and source IDs.
        verified.push({ period: window.period, family, cost: cost.id, rows: rows.map(row => {
          const { plan, definition, ...contract } = row.contract;
          return { ...row, contract };
        }) });
      }
    }
    fs.writeFileSync(path.join(output, `${window.period}-signals.json`), JSON.stringify({ diagnostics,
      bearish4HOpens: [...context].filter(([, yes]) => yes).map(([clock]) => clock) }, null, 2) + '\n');
  }
  const ledgers = gzipSync(JSON.stringify(verified));
  fs.writeFileSync(path.join(output, 'ledgers.json.gz'), ledgers);
  fs.writeFileSync(path.join(output, 'summary.json'), JSON.stringify({ id: spec.id, spec, archive: history.manifest,
    ledgersSha256: sha(ledgers), summary }, null, 2) + '\n');
  console.log(JSON.stringify(summary.map(({accounts, ...row}) => ({ ...row, accounts: accounts.map(a => ({ path: a.pathName,
    finalEquity: a.endEquity, drawdownFraction: a.maxClosingMarkDrawdownFractionOfPeak })) })), null, 2));
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked && process.argv.includes('--register')) {
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, 'registration.json'), JSON.stringify({ id: spec.id, registeredAt: new Date().toISOString(),
    inputs: inputHashes() }, null, 2) + '\n', { flag: 'wx' });
  console.log('Frozen inputs. No new outcome evaluation performed.');
} else if (invoked && process.argv.includes('--run')) {
  compare();
} else if (invoked) {
  throw Error('Use --register, then --run');
}
