import { candleCloseTime } from "./candleTimeframe.js";

type Candle = { ts: number; open: number; high: number; low: number; close: number; volume: number; confirmed: boolean };
type Low = { id: string; kind: "high" | "low"; ts: number; confirmedAt: number | null; price: number };

/** References that existed before the candle under evaluation opened. */
export function primaryRecoverySupports(frame: string, prior: Candle, pivots: readonly Low[]) {
  const knownAt = candleCloseTime(prior.ts, frame);
  if (knownAt === null || !prior.confirmed) return [];
  return [
    { id: `prior-candle-${prior.ts}-low`, kind: "low" as const, anchorTs: prior.ts, confirmedAt: prior.ts, knownAt, price: prior.low, reference: "previous-candle" as const },
    ...pivots.flatMap(pivot => {
      const confirmed = pivot.confirmedAt === null ? null : candleCloseTime(pivot.confirmedAt, frame);
      return pivot.kind === "low" && confirmed !== null && confirmed <= knownAt
        ? [{ id: pivot.id, kind: "low" as const, anchorTs: pivot.ts, confirmedAt: pivot.confirmedAt!, knownAt: confirmed, price: pivot.price }]
        : [];
    }),
  ];
}

/** A same-frame sweep and recovery on abnormal volume during a selloff. */
export function primaryRecoveryReaction(frame: string, window: readonly Candle[], pivots: readonly Low[], previousRsi: number | undefined, atr: number) {
  if (!["1Dutc", "1Wutc"].includes(frame) || window.length !== 21 || previousRsi === undefined || previousRsi > 40 || !(atr > 0)) return;
  if (window.some((bar, i) => !bar.confirmed || (i > 0 && candleCloseTime(window[i - 1].ts, frame) !== bar.ts))) return;
  const source = window[20], prior = window[19];
  const meanVolume = window.slice(0, 20).reduce((sum, bar) => sum + bar.volume, 0) / 20;
  const range = source.high - source.low;
  if (!(meanVolume > 0 && range > 0)) return;
  const volumeRatio = source.volume / meanVolume;
  const lowerWickFraction = (Math.min(source.open, source.close) - source.low) / range;
  if (volumeRatio < 1.5 || lowerWickFraction < 0.35) return;
  const level = primaryRecoverySupports(frame, prior, pivots).filter(level =>
    source.low < level.price && source.close >= level.price + atr * 0.25 && level.price - source.low <= atr,
  ).sort((a, b) => b.price - a.price)[0];
  return level ? { level, volumeRatio, lowerWickFraction } : undefined;
}
