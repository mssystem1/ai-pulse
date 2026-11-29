import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { loadBtcHistory } from './btc-setup-history-data.mjs';
import { evaluateFrozenSetup } from './btc-setup-execution.mjs';
import { selectFrozenLedgerRows } from './btc-setup-history-ledger.mjs';
import { buildAccountSensitivity } from './btc-setup-history-account.mjs';

const dir = new URL('../docs/evidence/btc-daily-continuation-comparison/', import.meta.url);
const original = fs.readFileSync(new URL('ledgers.json.gz', dir));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const summary = JSON.parse(fs.readFileSync(new URL('summary.json', dir), 'utf8'));
assert.equal(sha(original), summary.ledgersSha256);
const archive = 'docs/backtests/data/btc-okx-20261020.json.gz';
const history = loadBtcHistory(archive, 'okx');
assert.equal(history.manifest.rawSha256, summary.archive.rawSha256);
const candles = history.frames.get('15m');
const groups = JSON.parse(gunzipSync(original)).filter(g => g.family === 'baseline' && g.cost === 'strict-through-2bps');
const options = summary.spec.costs.find(c => c.id === 'strict-through-2bps');
const metrics = [];
for (const group of groups) {
  const recosted = group.rows.map(row => {
    const { contract } = row;
    assert.equal(row.evaluation.costs.feeBps, 0);
    const prices = candles.filter(b => b.ts >= contract.publishedAt && b.ts + 900000 <= contract.outcomeEnd);
    const evaluation = evaluateFrozenSetup(contract, prices, { ...options, asOf: contract.outcomeEnd });
    for (const name of ['highFirst', 'lowFirst']) {
      const old = row.evaluation.paths[name], current = evaluation.paths[name];
      assert.deepEqual(old.entry?.executionWindow, current.entry?.executionWindow);
      assert.deepEqual(old.exits.map(e => [e.kind, e.executionWindow, e.price, e.quantity]),
        current.exits.map(e => [e.kind, e.executionWindow, e.price, e.quantity]));
    }
    return { contract, evaluation, costCase: row.costCase };
  });
  group.rows = selectFrozenLedgerRows(recosted);
  const selected = group.rows.filter(r => r.ledgerIncluded);
  const closed = selected.filter(r => r.evaluation.resolved);
  const accounts = ['highFirst', 'lowFirst'].map(pathName => {
    const { trades, equityCurve, ...marks } = buildAccountSensitivity(group.rows, candles, { pathName, ...summary.spec.account }).accounts[0];
    return marks;
  });
  metrics.push({ period: group.period, orders: selected.length,
    entries: selected.filter(r => r.evaluation.paths.highFirst.entry).length,
    closed: closed.length, meanNetR: closed.reduce((n, r) => n + r.evaluation.netR, 0) / closed.length, accounts });
}
const packed = gzipSync(JSON.stringify(groups));
const correction = { originalLedgerSha256: sha(original), archiveSha256: history.manifest.rawSha256, correctedLedgerSha256: sha(packed),
  scope: 'Common-fee correction to archived strict-fill baseline. Candidate and touch-case outcomes unchanged.', options, metrics };
fs.writeFileSync(new URL('strict-baseline-common-fees.json.gz', dir), packed, { flag: 'wx' });
fs.writeFileSync(new URL('strict-baseline-common-fees.json', dir), JSON.stringify(correction, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify(metrics.map(({ accounts, ...m }) => ({ ...m,
  accountReturn: accounts.map(a => a.netReturn) }))));
