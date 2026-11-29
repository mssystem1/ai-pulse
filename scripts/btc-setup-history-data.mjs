import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const MINUTE = 60_000;
const DURATIONS = new Map([
  ['15m', 15 * MINUTE], ['1H', 60 * MINUTE], ['4H', 4 * 60 * MINUTE],
  ['1Dutc', 24 * 60 * MINUTE], ['1Wutc', 7 * 24 * 60 * MINUTE],
]);
const ORDER = ['15m', '1H', '4H', '1Dutc', '1Wutc', '1Mutc'];
const OUTCOME_FRAMES = ['15m', '1H', '4H', '1Dutc', '1Wutc'];
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const rowHash = rows => sha256(Buffer.from(JSON.stringify(rows)));

function validCandle(c, label) {
  if (!Number.isSafeInteger(c.ts) || ![c.open,c.high,c.low,c.close,c.volume].every(Number.isFinite) ||
      Math.min(c.open,c.high,c.low,c.close) <= 0 || c.volume < 0 ||
      c.high < Math.max(c.open,c.close) || c.low > Math.min(c.open,c.close) || c.low > c.high) {
    throw Error(`Malformed BTC OHLC row ${label}/${c.ts}`);
  }
  return c;
}

function parseRows(rows, frame, label) {
  if (!Array.isArray(rows)) throw Error(`Missing BTC dataset ${label}/${frame}`);
  const step = DURATIONS.get(frame);
  let previous = null;
  return rows.map((r, i) => {
    if (!Array.isArray(r) || r.length < 6) throw Error(`Malformed BTC OHLC row ${label}/${frame}/${i}`);
    const [ts,open,high,low,close,volume,...extra] = r;
    const aligned = frame === '1Wutc' ? ts === weekOpen(ts) : frame === '1Mutc' ? ts === monthOpen(ts) : step ? ts % step === 0 : true;
    if (![ts,open,high,low,close,volume].every(Number.isFinite) || !aligned || previous !== null && ts <= previous) {
      throw Error(`Unsorted or malformed BTC timestamp ${label}/${frame}/${ts}`);
    }
    previous = ts;
    const c = validCandle({ts,open,high,low,close,volume,confirmed:true}, `${label}/${frame}`);
    // Preserve Binance spot flow columns when present; the setup runner can ignore them.
    if (extra.length >= 4) {
      if (!extra.slice(0,4).every(Number.isFinite) || extra[0] < 0 || extra[1] < 0 || extra[2] < 0 || extra[3] < 0 || extra[2] > volume + 1e-9) throw Error(`Malformed Binance flow row ${label}/${frame}/${i}`);
      Object.assign(c, {quoteVolume:extra[0],trades:extra[1],takerBuyVolume:extra[2],takerBuyQuoteVolume:extra[3]});
    }
    return c;
  });
}

function nextMonth(ts) {
  const d = new Date(ts);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

function monthOpen(ts) {
  const d = new Date(ts);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

function weekOpen(ts) {
  // Epoch-relative 4-day offset makes UTC Monday the weekly open.
  const duration = DURATIONS.get('1Wutc'), mondayOffset = 4 * 24 * 60 * MINUTE;
  return Math.floor((ts - mondayOffset) / duration) * duration + mondayOffset;
}

function aggregateFixed(bars, sourceFrame, targetFrame) {
  const sourceStep = DURATIONS.get(sourceFrame), targetStep = DURATIONS.get(targetFrame), groups = new Map();
  for (const c of bars) {
    const ts = Math.floor(c.ts / targetStep) * targetStep;
    const g = groups.get(ts) ?? [];
    g.push(c); groups.set(ts, g);
  }
  const rejected = [];
  const result = [];
  for (const [ts,g] of groups) {
    if (g.length !== targetStep / sourceStep || g.some((c,i) => c.ts !== ts + i * sourceStep)) {
      rejected.push({frame:targetFrame,ts,observed:g.length,expected:targetStep/sourceStep});
      continue;
    }
    result.push(validCandle({ts,open:g[0].open,high:Math.max(...g.map(c=>c.high)),low:Math.min(...g.map(c=>c.low)),close:g.at(-1).close,volume:g.reduce((s,c)=>s+c.volume,0),confirmed:true}, targetFrame));
  }
  return {bars:result,rejected};
}

function aggregateCalendarDays(days, frame) {
  const groups = new Map();
  for (const c of days) {
    const ts = frame === '1Wutc' ? weekOpen(c.ts) : monthOpen(c.ts);
    const g = groups.get(ts) ?? [];
    g.push(c); groups.set(ts,g);
  }
  const result = [], rejected = [];
  for (const [ts,g] of groups) {
    const end = frame === '1Wutc' ? ts + DURATIONS.get('1Wutc') : nextMonth(ts);
    const expected = (end - ts) / DURATIONS.get('1Dutc');
    if (g.length !== expected || g.some((c,i) => c.ts !== ts + i * DURATIONS.get('1Dutc'))) {
      rejected.push({frame,ts,observed:g.length,expected});
      continue;
    }
    result.push(validCandle({ts,open:g[0].open,high:Math.max(...g.map(c=>c.high)),low:Math.min(...g.map(c=>c.low)),close:g.at(-1).close,volume:g.reduce((s,c)=>s+c.volume,0),confirmed:true},frame));
  }
  return {bars:result,rejected};
}

function gapReport(bars, frame) {
  if (bars.length < 2) return [];
  const step = DURATIONS.get(frame);
  if (!step) return [];
  const gaps = [];
  for (let i=1;i<bars.length;i++) if (bars[i].ts !== bars[i-1].ts + step) {
    gaps.push({after:bars[i-1].ts,before:bars[i].ts,missingBars:(bars[i].ts-bars[i-1].ts)/step-1});
  }
  return gaps;
}

function coverage(bars, frame) {
  if (!bars.length) return {rows:0,first:null,last:null,firstClose:null,lastClose:null,gaps:[]};
  const close = frame === '1Mutc' ? nextMonth : ts => ts + DURATIONS.get(frame);
  return {rows:bars.length,first:bars[0].ts,last:bars.at(-1).ts,firstClose:close(bars[0].ts),lastClose:close(bars.at(-1).ts),gaps:gapReport(bars,frame)};
}

function parseOkx(archive) {
  if (archive?.manifest?.source !== 'https://www.okx.com/api/v5/market/history-candles' || archive.manifest.instrument !== 'BTC-USDT') throw Error('Unexpected OKX BTC source identity');
  const frames = new Map(), files = archive.manifest.files ?? [];
  for (const f of files) {
    const rows = archive.frames?.[f.bar];
    if (!rows || rows.length !== f.rows || rowHash(rows) !== f.sha256 || rows[0]?.[0] !== f.first || rows.at(-1)?.[0] !== f.last) throw Error(`OKX BTC manifest mismatch: ${f.bar}`);
    const frame = f.bar;
    if (!DURATIONS.has(frame) && frame !== '1Mutc') continue;
    const parsed = parseRows(rows, frame, 'OKX');
    frames.set(frame, parsed);
  }
  if (!frames.has('15m') || !frames.has('1Dutc')) throw Error('OKX BTC archive requires 15m and 1Dutc data');
  return frames;
}

function parseBinance(archive, context) {
  if (archive?.schema !== 'binance-spot-taker-volume-v1' || archive.symbol !== 'BTCUSDT' || archive.source !== 'https://data-api.binance.vision/api/v3/klines') throw Error('Unexpected Binance BTC spot source identity');
  const frames = new Map();
  for (const [interval,rows] of Object.entries(archive.datasets ?? {})) {
    if (!['15m','1d'].includes(interval)) continue;
    if (rowHash(rows) !== archive.hashes?.[interval]) throw Error(`Binance BTC row hash mismatch: ${interval}`);
    frames.set(interval === '1d' ? '1Dutc' : '15m', parseRows(rows, interval === '1d' ? '1Dutc' : '15m', 'Binance'));
  }
  if (!frames.has('15m') || !frames.has('1Dutc')) throw Error('Binance BTC archive requires 15m and 1d data');
  if (context?.schema !== 'binance-daily-context-v1' || context.symbol !== 'BTCUSDT' || context.source !== archive.source || !Array.isArray(context.rows) || rowHash(context.rows) !== context.sha256) throw Error('Unexpected or hash-mismatched Binance BTC daily context');
  const dailyContext = parseRows(context.rows, '1Dutc', 'Binance-context');
  const archiveDaily = new Map(frames.get('1Dutc').map(c=>[c.ts,c]));
  let overlap = 0;
  for (const c of dailyContext) {
    const original = archiveDaily.get(c.ts);
    if (original) {
      for (const k of ['open','high','low','close','volume']) if (original[k] !== c[k]) throw Error(`Binance BTC daily context disagrees with archive at ${new Date(c.ts).toISOString()} (${k})`);
      overlap++;
    }
  }
  if (!overlap) throw Error('Binance BTC daily context has no overlapping rows with the OHLC archive');
  frames.set('1Dutc', dailyContext);
  return {frames, context:{schema:context.schema,source:context.source,downloadedAt:context.downloadedAt,through:context.through,rows:context.rows.length,sha256:context.sha256,overlapRows:overlap}};
}

function compareDaily(frames) {
  const daily = new Map((frames.get('1Dutc') ?? []).map(c=>[c.ts,c])), resampled = aggregateFixed(frames.get('15m') ?? [], '15m', '1Dutc');
  let compared = 0;
  for (const c of resampled.bars) {
    const d = daily.get(c.ts); if (!d) continue;
    for (const k of ['open','high','low','close']) if (Math.abs(c[k]-d[k]) > 1e-6 + 1e-9*Math.max(1,d[k])) throw Error(`BTC daily OHLC disagreement at ${new Date(c.ts).toISOString()} (${k})`);
    compared++;
  }
  return {compared,partialBuckets:resampled.rejected};
}

/**
 * Load archived BTC spot OHLC without fetching data or filling gaps.
 * kind is "okx" or "binance"; frames is a Map keyed by the requested UTC frames.
 */
export function loadBtcHistory(file, kind = 'okx') {
  const bytes = fs.readFileSync(file), rawSha256 = sha256(bytes), archive = JSON.parse(zlib.gunzipSync(bytes));
  let frames, source, contextManifest = null, contextRawSha256 = null;
  if (kind === 'okx') { frames = parseOkx(archive); source = {venue:'OKX Spot',instrument:'BTC-USDT',endpoint:archive.manifest.source,downloadedAt:archive.manifest.downloadedAt}; }
  else if (kind === 'binance') {
    const contextPath = path.join(path.dirname(path.resolve(file)), 'BTCUSDT-context.json.gz');
    const contextBytes = fs.readFileSync(contextPath), context = JSON.parse(zlib.gunzipSync(contextBytes));
    contextRawSha256 = sha256(contextBytes);
    const parsed = parseBinance(archive,context); frames = parsed.frames; contextManifest = {...parsed.context,file:path.basename(contextPath),rawSha256:contextRawSha256,rawBytes:contextBytes.length};
    source = {venue:'Binance Spot',instrument:'BTCUSDT',endpoint:archive.source,downloadedAt:archive.downloadedAt};
  }
  else throw Error(`Unknown BTC archive kind: ${kind}`);

  const aggregation = {};
  for (const [frame,size] of [['1H',4],['4H',16]]) {
    const a = aggregateFixed(frames.get('15m'), '15m', frame);
    frames.set(frame,a.bars); aggregation[frame] = {droppedPartialOrGapBuckets:a.rejected};
  }
  // Retain native OKX weekly/monthly history. Binance has no native weekly/monthly
  // archive, so construct only complete UTC weeks/months from native daily bars.
  if (!frames.has('1Wutc')) { const a=aggregateCalendarDays(frames.get('1Dutc'),'1Wutc'); frames.set('1Wutc',a.bars); aggregation['1Wutc']={droppedPartialOrGapBuckets:a.rejected}; }
  if (!frames.has('1Mutc')) { const a=aggregateCalendarDays(frames.get('1Dutc'),'1Mutc'); frames.set('1Mutc',a.bars); aggregation['1Mutc']={droppedPartialOrGapBuckets:a.rejected}; }

  // Keep deterministic requested order and expose empty frames if source coverage is absent.
  const ordered = new Map(ORDER.map(k=>[k,frames.get(k) ?? []]));
  const dailyCheck = compareDaily(ordered);
  const frameCoverage = Object.fromEntries(ORDER.map(k=>[k,coverage(ordered.get(k),k)]));
  const commonOutcomeEnd = Math.min(...OUTCOME_FRAMES.map(k=>frameCoverage[k].lastClose ?? Infinity));
  if (!Number.isFinite(commonOutcomeEnd)) throw Error('BTC archive has no common outcome endpoint');
  const gaps = Object.fromEntries(ORDER.map(k=>[k,frameCoverage[k].gaps]));
  const firstCandleTs = Math.max(...OUTCOME_FRAMES.map(k=>frameCoverage[k].first ?? Infinity));
  return {
    frames:ordered,
    manifest:{kind,source,rawSha256,rawBytes:bytes.length,archiveSchema:archive.schema??null,archiveHashes:kind==='okx'?Object.fromEntries((archive.manifest.files??[]).map(f=>[f.bar,f.sha256])):archive.hashes,context:contextManifest,archiveRequestedStart:archive.requestedStart??null,archiveRequestedEnd:archive.requestedEnd??archive.manifest.requestedEnd??null},
    diagnostics:{frameCoverage,gaps,aggregation,dailyOhlcCompared:dailyCheck.compared,dailyAggregationPartialBuckets:dailyCheck.partialBuckets,firstCommonCandle:firstCandleTs,commonOutcomeEnd},
  };
}

export { aggregateFixed as aggregateBtcFixed, aggregateCalendarDays as aggregateBtcCalendarDays };
