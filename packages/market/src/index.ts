const OKX_REST = "https://www.okx.com";
import { ProviderCircuitBreaker, retryDelayMs } from "./resilience.js";

export * from "./polymarket.js";
export * from "./resilience.js";
export * from "./orderFlow.js";
export * from "./orderBook.js";
export * from "./okxTradeArchives.js";
export * from "./terminalHistorySource.js";

export type SpotInstrument = {
  instId: string;
  baseCcy: string;
  quoteCcy: string;
  state: string;
  instCategory?: string;
  assetClass: GlobalAssetClass;
};

export type GlobalAssetClass = "crypto" | "tokenized_stock" | "tokenized_etf" | "rwa";

const TOKENIZED_ETF_TICKERS = new Set(["ARKK", "DIA", "EWY", "GLD", "IBIT", "INDA", "IWM", "QQQ", "SGOV", "SHY", "SLV", "SMH", "SOXL", "SOXX", "SPY", "TLT", "TQQQ", "USO", "VOO", "VTI", "XLE"]);
const NON_EQUITY_RWA = new Set(["PAXG", "XAUT"]);
/** Classify a live OKX instrument without implying an on-chain execution route. */
export function classifyGlobalInstrument(baseCcy: string, instCategory?: string): GlobalAssetClass {
  const symbol = baseCcy.trim().toUpperCase();
  if (NON_EQUITY_RWA.has(symbol)) return "rwa";
  if (instCategory === "3") {
    const underlying = symbol.startsWith("X") ? symbol.slice(1) : symbol;
    return TOKENIZED_ETF_TICKERS.has(symbol) || TOKENIZED_ETF_TICKERS.has(underlying) ? "tokenized_etf" : "tokenized_stock";
  }
  return "crypto";
}

type RawSpotInstrument = { instId: string; baseCcy: string; quoteCcy: string; state: string; instCategory?: string };
let instrumentCache: { expiresAt: number; data: RawSpotInstrument[] } | null = null;

async function liveSpotInstruments() {
  if (instrumentCache && instrumentCache.expiresAt > Date.now()) return instrumentCache.data;
  const data = await okxGet<RawSpotInstrument[]>("/api/v5/public/instruments?instType=SPOT");
  const live = data.filter((instrument) => instrument.state === "live");
  instrumentCache = { expiresAt: Date.now() + 60_000, data: live };
  return live;
}

export type SpotTicker = {
  /** Explicit for feeds whose currency differs from the execution settlement token. */
  priceCurrency?: "USD" | "USDT" | "USDG" | "USDC";
  statisticsApproximate?: boolean;
  instId: string;
  last: number;
  open24h: number;
  high24h: number;
  low24h: number;
  vol24h: number;
  volCcy24h: number;
  change24hPct: number;
  ts: string;
};

export type Candle = {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  volumeCcy: number;
  quoteVolume?: number;
  confirmed?: boolean;
};

export type SpotMarketContext = {
  source: "okx-public-spot" | "okx-robinhood-dex" | "arc-indexed-dex";
  instId: string;
  bar: string;
  ticker: SpotTicker;
  candles: Candle[];
  summary: ReturnType<typeof summarizeCandles>;
  fetchedAt: string;
};

const okxCircuit = new ProviderCircuitBreaker("okx-public", 5, 30_000);
async function okxGet<T>(path: string): Promise<T> {
  return okxCircuit.run(async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const res = await fetch(`${OKX_REST}${path}`, {
        headers: { Accept: "application/json" }, signal: AbortSignal.timeout(8_000),
      });
      if (res.ok) {
        const body = (await res.json()) as { code: string; msg: string; data: T };
        if (body.code !== "0") throw new Error(`OKX error ${body.code}: ${body.msg}`);
        return body.data;
      }
      lastError = new Error(`OKX HTTP ${res.status} ${path}`);
      if (attempt >= 2 || (res.status < 500 && res.status !== 429)) throw lastError;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs(res, attempt)));
    }
    throw lastError;
  });
}

/** Map UI timeframe → OKX bar */
export function toOkxBar(tf: string): string {
  const m: Record<string, string> = {
    "1m": "1m",
    "3m": "3m",
    "5m": "5m",
    "15m": "15m",
    "30m": "30m",
    "2H": "2H",
    "6H": "6H",
    "12H": "12H",
    "1Dutc": "1Dutc",
    "1Wutc": "1Wutc",
    "1Mutc": "1Mutc",
    "1M": "1M",
    "1H": "1H",
    "1h": "1H",
    "4H": "4H",
    "4h": "4H",
    "1D": "1D",
    "1d": "1D",
    "1W": "1W",
    "1w": "1W",
  };
  return m[tf] ?? "1H";
}

export async function listSpotInstruments(limit = 200): Promise<SpotInstrument[]> {
  const data = await liveSpotInstruments();
  return data
    .slice(0, limit)
    .map((i) => ({
      instId: i.instId,
      baseCcy: i.baseCcy,
      quoteCcy: i.quoteCcy,
      state: i.state,
      instCategory: i.instCategory,
      assetClass: classifyGlobalInstrument(i.baseCcy, i.instCategory),
    }));
}

export async function searchSpotInstruments(q: string, limit = 30): Promise<SpotInstrument[]> {
  const query = q.trim().toUpperCase();
  const popular = [
    "BTC-USDT", "ETH-USDT", "OKB-USDT", "SOL-USDT", "XRP-USDT",
    "DOGE-USDT", "SUI-USDT", "PEPE-USDT", "ADA-USDT", "LINK-USDT",
  ];
  const data = await liveSpotInstruments();
  return data
    .filter(
      (i) =>
        !query ||
        i.instId.includes(query) ||
        i.baseCcy.includes(query) ||
        i.quoteCcy.includes(query),
    )
    .sort((a, b) => {
      const aPopular = popular.indexOf(a.instId);
      const bPopular = popular.indexOf(b.instId);
      const aRank = aPopular === -1 ? Number.MAX_SAFE_INTEGER : aPopular;
      const bRank = bPopular === -1 ? Number.MAX_SAFE_INTEGER : bPopular;
      if (!query && aRank !== bRank) return aRank - bRank;
      const aExact = a.instId === query ? 1 : 0;
      const bExact = b.instId === query ? 1 : 0;
      const aStarts = a.instId.startsWith(query) ? 1 : 0;
      const bStarts = b.instId.startsWith(query) ? 1 : 0;
      return bExact - aExact || bStarts - aStarts || Number(b.quoteCcy === "USDT") - Number(a.quoteCcy === "USDT") || a.instId.localeCompare(b.instId);
    })
    .slice(0, limit)
    .map((i) => ({
      instId: i.instId,
      baseCcy: i.baseCcy,
      quoteCcy: i.quoteCcy,
      state: i.state,
      instCategory: i.instCategory,
      assetClass: classifyGlobalInstrument(i.baseCcy, i.instCategory),
    }));
}

export async function getTicker(instId: string): Promise<SpotTicker> {
  const data = await okxGet<
    Array<{
      instId: string;
      last: string;
      open24h: string;
      high24h: string;
      low24h: string;
      vol24h: string;
      volCcy24h: string;
      ts: string;
    }>
  >(`/api/v5/market/ticker?instId=${encodeURIComponent(instId)}`);
  const t = data[0];
  if (!t) throw new Error(`No ticker for ${instId}`);
  const last = Number(t.last);
  const open = Number(t.open24h);
  const change24hPct = open ? ((last - open) / open) * 100 : 0;
  return {
    instId: t.instId,
    last,
    open24h: open,
    high24h: Number(t.high24h),
    low24h: Number(t.low24h),
    vol24h: Number(t.vol24h),
    volCcy24h: Number(t.volCcy24h),
    change24hPct: Math.round(change24hPct * 100) / 100,
    ts: t.ts,
  };
}

/** OKX returns newest first: [ts, o, h, l, c, vol, volCcy, volCcyQuote, confirm] */
export async function getCandles(
  instId: string,
  bar = "1H",
  limit = 100,
): Promise<Candle[]> {
  const data = await okxGet<string[][]>(
    `/api/v5/market/candles?instId=${encodeURIComponent(instId)}&bar=${encodeURIComponent(bar)}&limit=${limit}`,
  );
  return decodeCandles(data);
}

/** OKX calls its older-than timestamp cursor `after`. */
export async function getHistoricalCandles(instId: string, bar: string, limit: number, before: number): Promise<Candle[]> {
  if (!Number.isSafeInteger(before) || before <= 0 || !Number.isInteger(limit) || limit < 1 || limit > 300) throw new Error("Invalid historical candle range");
  const data = await okxGet<string[][]>(`/api/v5/market/history-candles?instId=${encodeURIComponent(instId)}&bar=${encodeURIComponent(bar)}&limit=${limit}&after=${before}`);
  const decoded = decodeCandles(data);
  if (decoded.some(c => ![c.ts, c.open, c.high, c.low, c.close].every(Number.isFinite) || c.ts <= 0 || c.low <= 0 || c.high < Math.max(c.open, c.close) || c.low > Math.min(c.open, c.close))) throw new Error("Invalid historical candle data");
  const older = decoded.filter(candle => candle.ts < before).sort((a, b) => a.ts - b.ts);
  if (decoded.length && !older.length) throw new Error("Historical candle provider did not advance its cursor");
  return older;
}

function decodeCandles(data: string[][]): Candle[] {
  return data
    .map((row) => ({
      ts: Number(row[0]),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Number(row[5]),
      volumeCcy: Number(row[6]),
      ...(row[7]?.trim() && Number.isFinite(Number(row[7])) && Number(row[7]) >= 0 ? { quoteVolume: Number(row[7]) } : {}),
      confirmed: row[8] === "1",
    }))
    .reverse(); // chronological
}

export function summarizeCandles(candles: Candle[]) {
  if (!candles.length) return null;
  const first = candles[0];
  const last = candles[candles.length - 1];
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const rangeHigh = Math.max(...highs);
  const rangeLow = Math.min(...lows);
  const changePct =
    first.open !== 0 ? ((last.close - first.open) / first.open) * 100 : 0;
  return {
    count: candles.length,
    fromTs: first.ts,
    toTs: last.ts,
    open: first.open,
    close: last.close,
    rangeHigh,
    rangeLow,
    changePct: Math.round(changePct * 100) / 100,
    lastVolume: last.volume,
  };
}

export async function buildMarketContext(opts: {
  instId: string;
  timeframe?: string;
  candleLimit?: number;
  completedOnly?: boolean;
}): Promise<SpotMarketContext> {
  const bar = toOkxBar(opts.timeframe ?? "1H");
  const limit = Math.min(1500, Math.max(1, Math.floor(opts.candleLimit ?? 100)));
  const [ticker, rawCandles] = await Promise.all([
    getTicker(opts.instId),
    getCandles(opts.instId, bar, Math.min(300, limit)),
  ]);
  // The recent-candle endpoint caps a page at 300. Global charts need enough
  // saved history for SMA233; older callers retain their one-page behavior.
  let history = rawCandles;
  const retained = () => opts.completedOnly ? history.filter(c => c.confirmed === true).length : history.length;
  for (let page = 0; limit > 300 && retained() < limit && history.length && page < 5; page += 1) {
    const older = await getHistoricalCandles(opts.instId, bar, Math.min(300, limit - retained()), history[0].ts);
    if (!older.length) break;
    history = [...older, ...history];
  }
  history = [...new Map(history.map(c => [c.ts, c])).values()].sort((a, b) => a.ts - b.ts);
  const candles = (opts.completedOnly ? history.filter((candle) => candle.confirmed === true) : history).slice(-limit);
  return {
    source: "okx-public-spot",
    instId: opts.instId,
    bar,
    ticker,
    candles,
    summary: summarizeCandles(candles),
    fetchedAt: new Date().toISOString(),
  };
}
export * from "./terminalParticipation.js";
export * from "./terminalTapeout.js";
export * from "./indicatorTapeout.js";
export * from "./indicatorDeployments.js";
