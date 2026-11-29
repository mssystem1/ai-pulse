/** Offline price-path diagnostics for an immutable, already published setup.
 * OHLC touches are hypothetical execution conventions, never exchange fills. */
export const BTC_EXECUTION_BAR_MS = 900_000;
const EPS = 1e-9;
const finite = n => typeof n === 'number' && Number.isFinite(n);
const timestamp = n => Number.isSafeInteger(n) && n >= 0;
const price = n => finite(n) && n > 0;
const requireThat = (condition, message) => { if (!condition) throw new Error(message); };

export function validateFrozenSetup(contract) {
  requireThat(contract && typeof contract.id === 'string' && contract.id.length > 0, 'A frozen setup needs an id');
  requireThat(['long', 'short'].includes(contract.side), 'Invalid setup side');
  requireThat(timestamp(contract.publishedAt) && timestamp(contract.expiresAt), 'Invalid setup clocks');
  requireThat(['passive_limit', 'confirmed_retest'].includes(contract.mode), 'Invalid execution mode');
  requireThat(Array.isArray(contract.entryZone) && contract.entryZone.length === 2 && contract.entryZone.every(price) && contract.entryZone[0] <= contract.entryZone[1], 'Invalid entry zone');
  requireThat(price(contract.stop), 'Invalid fixed stop');
  requireThat(timestamp(contract.fillWindowMs) && contract.fillWindowMs > 0, 'Invalid confirmation fill window');
  const sign = contract.side === 'long' ? 1 : -1;
  const entry = contract.entryZone[sign === 1 ? 1 : 0];
  requireThat(sign * (contract.entryZone[sign === 1 ? 0 : 1] - contract.stop) > 0, 'Stop must protect beyond the entire entry zone');
  requireThat(Array.isArray(contract.targets) && contract.targets.length >= 1 && contract.targets.length <= 3, 'One to three sourced targets required');
  requireThat(contract.targets.every((t, i) => price(t.price) && finite(t.allocation) && t.allocation > 0 && t.allocation <= 1 && sign * (t.price - entry) > 0 && (!i || sign * (t.price - contract.targets[i - 1].price) > 0)), 'Invalid ordered targets or allocations');
  requireThat(Math.abs(contract.targets.reduce((sum, t) => sum + t.allocation, 0) - 1) <= EPS, 'Target allocations must sum to one original position');
  requireThat(contract.confirmationAt === undefined || timestamp(contract.confirmationAt), 'Invalid known confirmation');
  for (const key of ['confirmationEvents', 'invalidationEvents']) requireThat(contract[key] === undefined || Array.isArray(contract[key]) && contract[key].every(timestamp), `Invalid ${key}`);
  return structuredClone(contract);
}

function validateBars(bars) {
  requireThat(Array.isArray(bars), 'Execution bars must be an array');
  for (const [i, b] of bars.entries()) {
    requireThat(timestamp(b.ts) && b.ts % BTC_EXECUTION_BAR_MS === 0 && b.confirmed === true, 'Only confirmed aligned 15m bars are supported');
    requireThat([b.open, b.high, b.low, b.close].every(price) && b.high >= Math.max(b.open, b.close) && b.low <= Math.min(b.open, b.close) && b.high >= b.low, 'Invalid execution OHLC');
    requireThat(!i || b.ts > bars[i - 1].ts, 'Execution bars must be unique and chronological');
  }
}

function replay(contract, bars, options, highFirst) {
  const sign = contract.side === 'long' ? 1 : -1;
  const limit = contract.entryZone[sign === 1 ? 1 : 0], initialRisk = Math.abs(limit - contract.stop);
  const strictThrough = options.fillConvention === 'strict_through';
  const entryTrigger = strictThrough ? limit * (1 - sign * options.throughBps / 10_000) : limit;
  const triggerAtOrBeyondStop = strictThrough && sign * (entryTrigger - contract.stop) <= 0;
  const confirmations = [contract.confirmationAt, ...(contract.confirmationEvents ?? [])].filter(timestamp).sort((a, b) => a - b);
  // Repeated confirmation observations do not renew the first fill deadline.
  const confirmation = confirmations[0] ?? null;
  const invalidation = Math.min(...(contract.invalidationEvents ?? []));
  const deadline = Math.min(contract.expiresAt, contract.mode === 'confirmed_retest' && confirmation !== null ? confirmation + contract.fillWindowMs : Infinity);
  const fee = options.feeBps / 10_000, slip = options.slippageBps / 10_000;
  const exits = [], events = [], ambiguityBars = new Set(), timingUnknownBars = new Set(), qualityProblems = [];
  let entry = null, remaining = 0, gross = 0, exitFees = 0, allocatedEntryFees = 0, mae = 0, mfe = 0, lastMark = null, priorBar = null, cancelledAt = null;
  let state = 'unfilled', reason = contract.mode === 'confirmed_retest' && confirmation === null ? 'awaiting_known_confirmation' : 'limit_not_reached';
  const done = new Set();
  const excursion = p => { if (entry) { mae = Math.max(mae, -sign * (p - limit)); mfe = Math.max(mfe, sign * (p - limit)); } };
  const fill = (bar, atOpen) => {
    entry = { at: bar.ts, executionWindow: atOpen ? [bar.ts, bar.ts] : [bar.ts, bar.ts + BTC_EXECUTION_BAR_MS], price: limit, quantity: 1, fee: limit * fee };
    remaining = 1; state = 'open'; reason = 'limit_touch'; events.push({ kind: 'entry', ...entry });
  };
  const reduce = (quantity, rawPrice, kind, bar, targetIndex = null, atOpen = false) => {
    quantity = Math.min(remaining, quantity);
    const executedPrice = kind.startsWith('stop') ? rawPrice * (1 - sign * slip) : rawPrice;
    const allocatedFee = entry.fee * quantity, exitFee = executedPrice * quantity * fee, gain = sign * (executedPrice - limit) * quantity;
    const exit = { kind, targetIndex, quantity, rawPrice, price: executedPrice, executionWindow: atOpen ? [bar.ts, bar.ts] : [bar.ts, bar.ts + BTC_EXECUTION_BAR_MS], gross: gain, entryFee: allocatedFee, exitFee, net: gain - allocatedFee - exitFee };
    exits.push(exit); events.push({ ...exit }); gross += gain; exitFees += exitFee; allocatedEntryFees += allocatedFee;
    remaining = Math.max(0, remaining - quantity);
    if (remaining <= EPS) { remaining = 0; state = 'closed'; reason = kind; }
  };
  const stopHit = p => sign * (p - contract.stop) <= 0;
  const targetHit = (p, t) => sign * (p - t.price) >= 0;
  const touchesLimit = b => sign === 1 ? b.low <= limit : b.high >= limit;
  const fillProven = b => options.fillConvention === 'touch' ? touchesLimit(b)
    : sign === 1 ? b.low < limit * (1 - options.throughBps / 10_000) : b.high > limit * (1 + options.throughBps / 10_000);
  const atPrice = (p, b, atOpen = false) => {
    if (!entry || !remaining) return;
    excursion(p);
    if (stopHit(p)) { reduce(remaining, p, atOpen ? 'stop_gap' : 'stop', b, null, atOpen); return; }
    for (const [i, t] of contract.targets.entries()) if (remaining && !done.has(i) && targetHit(p, t)) {
      // Allocations always refer to the ORIGINAL unit, never remaining units.
      done.add(i); reduce(t.allocation, t.price, 'target', b, i, atOpen);
    }
  };
  for (const b of bars) {
    const end = b.ts + BTC_EXECUTION_BAR_MS;
    if (b.ts < contract.publishedAt || end > options.asOf) continue;
    if (state === 'closed' || state === 'cancelled' || state === 'expired') break;
    const expected = priorBar === null ? Math.ceil(contract.publishedAt / BTC_EXECUTION_BAR_MS) * BTC_EXECUTION_BAR_MS : priorBar + BTC_EXECUTION_BAR_MS;
    if (b.ts !== expected) qualityProblems.push({ kind: 'missing_execution_path', after: priorBar ?? contract.publishedAt, before: b.ts });
    priorBar = b.ts;
    if (!entry) {
      if (invalidation <= b.ts) { state = 'cancelled'; reason = 'source_invalidated_before_entry'; break; }
      if (deadline <= b.ts) { state = 'expired'; reason = 'unfilled_deadline'; break; }
      if (contract.mode === 'confirmed_retest' && (confirmation === null || b.ts < confirmation)) continue;
      const effectiveEnd = Math.min(deadline, invalidation);
      if (end > effectiveEnd) {
        // An OHLC extreme has no timestamp within its bar. It cannot prove a
        // limit was reached before a mid-bar expiry/invalidation deadline.
        if (fillProven(b)) { timingUnknownBars.add(b.ts); ambiguityBars.add(b.ts); events.push({ kind: 'timing_straddle_touch_unknown', executionWindow: [b.ts, end], deadline: effectiveEnd }); }
        state = invalidation <= deadline ? 'cancelled' : 'expired'; reason = 'unfilled_midbar_deadline'; break;
      }
    }
    // A required through level at or beyond the fixed stop cannot establish
    // an entry before that stop invalidates the pending premise. The stop is
    // processed first even when the observed opening price gaps past both.
    if (!entry && triggerAtOrBeyondStop && (sign === 1 ? b.low <= contract.stop : b.high >= contract.stop)) {
      cancelledAt = stopHit(b.open) ? b.ts : end;
      state = 'cancelled'; reason = 'fixed_stop_reached_before_strict_through_entry';
      events.push({kind: 'pending_stop_before_eligible_entry', price: contract.stop, executionWindow: stopHit(b.open) ? [b.ts, b.ts] : [b.ts, end]});
      break;
    }
    const couldFill = !entry && fillProven(b);
    const wasOpen = Boolean(entry && remaining), openingStop = wasOpen && stopHit(b.open);
    const openingEntry = couldFill && (strictThrough ? sign * (b.open - entryTrigger) < 0 : sign * (b.open - limit) <= 0);
    const possibleStop = sign === 1 ? b.low <= contract.stop : b.high >= contract.stop;
    const possibleTargets = contract.targets.filter((t, i) => !done.has(i) && (sign === 1 ? b.high >= t.price : b.low <= t.price));
    const possibleTarget = possibleTargets.length > 0;
    // A known opening fill precedes this bar's later extremes. A stop-only
    // crossing also necessarily follows the passive limit crossing because
    // the fixed stop lies beyond the entire entry zone. With no possible SL,
    // a close beyond every reached target witnesses those target crossings
    // after the adverse extreme established entry. Otherwise matching two
    // canonical paths cannot exclude an unobserved earlier target crossing.
    const closeWitnessesTargets = possibleTarget && possibleTargets.every(t => targetHit(b.close, t));
    const entryOrderUnknown = !openingEntry && possibleTarget && (possibleStop || !closeWitnessesTargets);
    const postOpenOrderUnknown = openingEntry && !stopHit(b.open) && possibleStop && possibleTarget;
    if (couldFill && (entryOrderUnknown || postOpenOrderUnknown)) ambiguityBars.add(b.ts);
    // Existing target limits satisfied by the observed open execute before
    // any later stop. Only targets not already crossed at that open can have
    // unknown ordering against the stop within the remainder of this bar.
    const possibleUnorderedTarget = contract.targets.some((t, i) => !done.has(i) && sign * (t.price - b.open) > 0 && (sign === 1 ? b.high >= t.price : b.low <= t.price));
    if (wasOpen && !openingStop && possibleStop && possibleUnorderedTarget) ambiguityBars.add(b.ts);
    if (openingEntry) fill(b, true);
    atPrice(b.open, b, true);
    const path = highFirst ? [b.open, b.high, b.low, b.close] : [b.open, b.low, b.high, b.close];
    for (let j = 1; j < path.length && state !== 'closed'; j++) {
      let start = path[j - 1]; const finish = path[j];
      while (state !== 'closed') {
        const crossedEntry = strictThrough ? sign * (finish - entryTrigger) < 0 && sign * (start - entryTrigger) >= 0
          : sign * (finish - entryTrigger) <= 0 && sign * (start - entryTrigger) >= 0;
        const levels = !entry ? couldFill && crossedEntry ? [{ price: entryTrigger, kind: 'entry' }] : []
          : [{ price: contract.stop, kind: 'stop' }, ...contract.targets.flatMap((t, i) => done.has(i) ? [] : [{ price: t.price, kind: 'target', index: i }])]
            .filter(t => finish >= start ? t.price > start && t.price <= finish : t.price < start && t.price >= finish);
        levels.sort((a, z) => Math.abs(a.price - start) - Math.abs(z.price - start));
        const next = levels[0];
        if (!next) { excursion(finish); break; }
        excursion(next.price);
        if (next.kind === 'entry') fill(b, false);
        else if (next.kind === 'stop') reduce(remaining, contract.stop, 'stop', b);
        else { done.add(next.index); reduce(contract.targets[next.index].allocation, next.price, 'target', b, next.index); }
        start = next.price;
      }
    }
    if (entry && remaining) lastMark = { at: end, price: b.close };
  }
  const observedUntil = priorBar === null ? Math.ceil(contract.publishedAt / BTC_EXECUTION_BAR_MS) * BTC_EXECUTION_BAR_MS : priorBar + BTC_EXECUTION_BAR_MS;
  if ((state === 'unfilled' || state === 'open') && observedUntil + BTC_EXECUTION_BAR_MS <= Math.min(options.asOf, entry ? Infinity : deadline, entry ? Infinity : invalidation)) qualityProblems.push({ kind: 'missing_execution_path', after: observedUntil, before: options.asOf });
  if (!entry && state === 'unfilled') {
    if (invalidation <= options.asOf) { state = 'cancelled'; reason = 'source_invalidated_before_entry'; }
    else if (deadline <= options.asOf) { state = 'expired'; reason = 'unfilled_deadline'; }
  }
  if (entry && remaining) { state = 'censored'; reason = 'open_residual_at_sample_end'; }
  const realizedNet = gross - exitFees - allocatedEntryFees;
  const residualMark = entry && remaining && lastMark ? { ...lastMark, quantity: remaining, gross: sign * (lastMark.price - limit) * remaining, unallocatedEntryFee: Math.max(0, entry.fee - allocatedEntryFees), hypotheticalExitFee: lastMark.price * remaining * fee } : null;
  if (residualMark) residualMark.unrealizedNet = residualMark.gross - residualMark.unallocatedEntryFee;
  const markedNet = realizedNet + (residualMark?.unrealizedNet ?? 0);
  return { state, reason, entry, exits, events, ...(cancelledAt === null ? {} : {cancelledAt}), remainingQuantity: remaining, initialRisk, realizedGross: gross, realizedNet, realizedNetR: realizedNet / initialRisk,
    paidFees: (entry?.fee ?? 0) + exitFees, allocatedEntryFees, residualMark, markedNet, markedNetR: markedNet / initialRisk,
    mae: mae, mfe: mfe, maeR: mae / initialRisk, mfeR: mfe / initialRisk,
    ambiguityBars: [...ambiguityBars].sort((a, b) => a - b), timingUnknownBars: [...timingUnknownBars], qualityProblems };
}

/** Options describe execution diagnostics; they never alter the frozen source.
 * No funding or borrow costs are inferred from spot candles. */
export function evaluateFrozenSetup(input, bars, options = {}) {
  const contract = validateFrozenSetup(input); validateBars(bars);
  const settings = { feeBps: 0, slippageBps: 2, fillConvention: 'touch', throughBps: 2, ...options };
  requireThat([settings.feeBps, settings.slippageBps, settings.throughBps].every(n => finite(n) && n >= 0 && n < 10_000), 'Invalid execution costs or through threshold');
  requireThat(['touch', 'strict_through'].includes(settings.fillConvention), 'Invalid fill convention');
  settings.asOf ??= Math.max(contract.publishedAt, (bars.at(-1)?.ts ?? contract.publishedAt - BTC_EXECUTION_BAR_MS) + BTC_EXECUTION_BAR_MS);
  requireThat(timestamp(settings.asOf) && settings.asOf >= contract.publishedAt, 'Invalid execution cutoff');
  const highFirst = replay(contract, bars, settings, true), lowFirst = replay(contract, bars, settings, false);
  const ambiguityBars = [...new Set([...highFirst.ambiguityBars, ...lowFirst.ambiguityBars])].sort((a, b) => a - b);
  const qualityProblems = [...new Map([...highFirst.qualityProblems, ...lowFirst.qualityProblems].map(p => [JSON.stringify(p), p])).values()];
  const conservative = highFirst.markedNet <= lowFirst.markedNet ? highFirst : lowFirst;
  const ambiguous = ambiguityBars.length > 0, resolved = !ambiguous && qualityProblems.length === 0 && highFirst.state === 'closed' && lowFirst.state === 'closed';
  const interval = field => [Math.min(highFirst[field], lowFirst[field]), Math.max(highFirst[field], lowFirst[field])];
  return { id: contract.id, hypothetical: true, state: ambiguous ? 'ambiguous' : conservative.state, resolved, win: resolved ? conservative.realizedNet > 1e-7 : null,
    netR: resolved ? conservative.realizedNetR : null, ambiguous, ambiguityBars, qualityProblems, funding: null, borrowCosts: null,
    costs: { feeBps: settings.feeBps, slippageBps: settings.slippageBps }, fillConvention: settings.fillConvention, throughBps: settings.throughBps,
    ledger: conservative, paths: { highFirst, lowFirst }, bounds: { scope: 'two_canonical_ohlc_paths_not_exhaustive', incomplete: highFirst.timingUnknownBars.length > 0 || lowFirst.timingUnknownBars.length > 0,
      realizedNetR: interval('realizedNetR'), markedNetR: interval('markedNetR') },
    interpretation: 'Two fixed O-H-L-C/O-L-H-C diagnostics are not exhaustive path bounds. Ambiguous trades are unresolved in primary metrics. Open residuals are marked separately without a synthetic closing trade. Funding and borrowing are unmodeled.' };
}
