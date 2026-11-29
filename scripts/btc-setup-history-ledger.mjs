/** Pure chronological helpers for the BTC setup-history replay. */
const requireThat = (condition, message) => { if (!condition) throw new Error(message); };
const timestamp = n => Number.isSafeInteger(n) && n >= 0;

/** Return scheduled UTC millisecond cutoffs from start, strictly before end. */
export function scheduledCutoffs(start, end, step) {
  requireThat(timestamp(start) && timestamp(end) && end >= start, 'Invalid cutoff interval');
  requireThat(Number.isSafeInteger(step) && step > 0, 'Cutoff step must be a positive integer');
  const cutoffs = [];
  for (let ts = start; ts < end; ts += step) {
    cutoffs.push(ts);
    if (ts > Number.MAX_SAFE_INTEGER - step) break;
  }
  return cutoffs;
}

function firstConfirmation(contract) {
  return [contract.confirmationAt, ...(contract.confirmationEvents ?? [])].filter(timestamp).sort((a, b) => a - b)[0] ?? null;
}
function entryDeadline(contract) {
  let deadline = contract.expiresAt;
  if (contract.mode === 'confirmed_retest') {
    const confirmation = firstConfirmation(contract);
    if (confirmation !== null && timestamp(contract.fillWindowMs) && contract.fillWindowMs > 0) deadline = Math.min(deadline, confirmation + contract.fillWindowMs);
  }
  return deadline;
}
function pathTerminal(path, contract, evaluation, outcomeEnd) {
  // A path-quality defect makes its safe terminal the known sample boundary;
  // never truncate its occupancy at a possibly misleading early event.
  if (path?.qualityProblems?.length || evaluation.qualityProblems?.length) return outcomeEnd;
  if (path?.state === 'closed') {
    const exits = path.exits ?? [];
    const windows = exits.map(e => e.executionWindow?.[1]).filter(timestamp);
    if (windows.length) return Math.max(...windows);
    const events = path.events ?? [];
    const eventEnds = events.map(e => e.executionWindow?.[1]).filter(timestamp);
    return eventEnds.length ? Math.max(...eventEnds) : outcomeEnd;
  }
  if (path?.state === 'expired') return Math.min(entryDeadline(contract), outcomeEnd);
  if (path?.state === 'cancelled') {
    if (timestamp(path.cancelledAt)) return Math.min(path.cancelledAt, outcomeEnd);
    const invalidations = (contract.invalidationEvents ?? []).filter(timestamp);
    return invalidations.length ? Math.min(...invalidations) : outcomeEnd;
  }
  // Open residuals, unfilled-at-cutoff and unknown/ambiguous path states stay
  // occupied through the sample boundary; marks do not close a contract.
  return outcomeEnd;
}

/**
 * Conservative latest terminal time across the two canonical OHLC paths.
 * `outcomeEnd` is the last available evaluation cutoff for the frozen contract.
 */
export function executionTerminalAt(contract, evaluation) {
  requireThat(contract && evaluation, 'Contract and evaluation are required');
  requireThat(timestamp(contract.publishedAt) && timestamp(contract.expiresAt), 'Invalid contract clocks');
  const outcomeEnd = contract.outcomeEnd ?? evaluation.outcomeEnd ?? evaluation.asOf;
  requireThat(timestamp(outcomeEnd) && outcomeEnd >= contract.publishedAt, 'A valid outcomeEnd cutoff is required');
  const paths = [evaluation.paths?.highFirst, evaluation.paths?.lowFirst].filter(Boolean);
  if (!paths.length) return outcomeEnd;
  return Math.max(contract.publishedAt, ...paths.map(path => pathTerminal(path, contract, evaluation, outcomeEnd)));
}

function groupingKey(contract) {
  requireThat(contract && typeof contract.id === 'string' && contract.id.length > 0, 'Each contract needs an id');
  requireThat(timestamp(contract.publishedAt), `Invalid publication time for ${contract.id}`);
  for (const key of ['period', 'horizon', 'selection']) requireThat(typeof contract[key] === 'string' && contract[key].length > 0, `Missing contract ${key} for ${contract.id}`);
  return [contract.period, contract.horizon, contract.selection].join('|');
}

/**
 * Mark one chronological contract stream per period/horizon/selection.
 * Contracts published while a prior contract is active remain excluded; they
 * are never queued or activated later. Duplicate cost-case rows for the same
 * contract inherit the same inclusion decision.
 */
export function selectFrozenLedgerRows(rows) {
  requireThat(Array.isArray(rows), 'Ledger rows must be an array');
  const streams = new Map();
  for (const row of rows) {
    requireThat(row && row.contract && row.evaluation, 'Each ledger row needs contract and evaluation');
    const key = groupingKey(row.contract);
    if (!streams.has(key)) streams.set(key, []);
    streams.get(key).push(row);
  }
  const decisions = new Map();
  for (const streamRows of streams.values()) {
    streamRows.sort((a, b) => a.contract.publishedAt - b.contract.publishedAt || a.contract.id.localeCompare(b.contract.id));
    const candidates = [];
    const byId = new Map();
    for (const row of streamRows) {
      const id = row.contract.id;
      let candidate = byId.get(id);
      if (!candidate) {
        candidate = { id, contract: row.contract, variants: [] };
        byId.set(id, candidate); candidates.push(candidate);
      } else {
        const identity = c => JSON.stringify({ publishedAt: c.publishedAt, expiresAt: c.expiresAt, side: c.side, mode: c.mode, confirmationAt: c.confirmationAt,
          confirmationEvents: c.confirmationEvents ?? [], fillWindowMs: c.fillWindowMs, invalidationEvents: c.invalidationEvents ?? [], outcomeEnd: c.outcomeEnd });
        requireThat(identity(candidate.contract) === identity(row.contract),
          `Conflicting metadata for duplicate contract ${id}`);
      }
      candidate.variants.push(row);
    }
    let activeUntil = -Infinity;
    for (const candidate of candidates) {
      const { id, contract, variants } = candidate, decisionKey = `${groupingKey(contract)}|${id}`;
      if (decisions.has(decisionKey)) continue;
      if (contract.publishedAt < activeUntil) {
        decisions.set(decisionKey, { ledgerIncluded: false, ledgerReason: 'published_while_prior_contract_active' });
        continue;
      }
      const handoff = Number.isFinite(activeUntil);
      const terminalAt = Math.max(...variants.map(row => executionTerminalAt(row.contract, row.evaluation)));
      decisions.set(decisionKey, { ledgerIncluded: true, ledgerReason: handoff ? 'published_at_or_after_prior_terminal' : 'first_contract_in_stream', terminalAt });
      activeUntil = terminalAt;
    }
  }
  // Preserve original row order and copy the first decision to repeated cost
  // cases, without allowing those duplicates to advance the stream clock.
  const byContractId = new Map();
  for (const row of rows) {
    const group = groupingKey(row.contract), key = `${group}|${row.contract.id}`;
    const decision = decisions.get(key);
    requireThat(decision, `Missing ledger decision for ${row.contract.id}`);
    if (!byContractId.has(key)) byContractId.set(key, decision);
  }
  return rows.map(row => {
    const key = `${groupingKey(row.contract)}|${row.contract.id}`;
    const { terminalAt, ...decision } = byContractId.get(key) ?? decisions.get(key);
    return { ...row, ...decision, ...(terminalAt === undefined ? {} : { ledgerTerminalAt: terminalAt }) };
  });
}
