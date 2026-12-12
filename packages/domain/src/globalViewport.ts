import {candleTimeframeMs,type GlobalReport} from "@pulse/schemas";
import type {GlobalChartLayers} from "./globalChart.js";
import {globalChannelBounds} from "./globalChannels.js";
import {globalFrameReference} from "./globalContext.js";
import {globalSetupStudySeries} from "./globalSetupStudies.js";
import type {TerminalTimeframe} from "./terminal.js";

export type GlobalStructuralLayers={studyScale?:"setup"|"context";channel?:boolean;localChannel?:boolean;regression?:boolean;fibonacci?:boolean;range?:boolean;ema?:boolean;vwap?:boolean;vwapBands?:boolean;volumeProfile?:boolean;footprint?:boolean;waves?:boolean};
export function globalDefaultChartLayers(report:GlobalReport):GlobalChartLayers{
  if(report.tier==="pro"&&report.decisionVersion==="decision-v5"&&report.strategy?.targetPolicy==="active-zones-v1"&&report.indicators.ema?.some(e=>e.points.length))return {
    studyScale:"context" as const,channel:false,localChannel:false,allSmas:false,sma:false,regression:false,fibonacci:false,waves:false,
    ema:true,vwap:Boolean(report.indicators.vwap),vwapBands:true,range:Boolean(report.range||report.horizonContext?.zones.length||report.horizonContext?.ranges.length),volumeProfile:Boolean(report.orderFlow),footprint:Boolean(report.orderFlow?.footprints.length),
  };
  return globalStructureChartLayers(report);
}
export function globalStructureChartLayers(report:GlobalReport):GlobalChartLayers{
  const pro=report.tier==="pro";
  const broad=globalChannelAvailability(report,"broad").available;
  const fib=report.terminalSetup?terminalFibonacciRange(report):globalMeasuredFib(report);
  return {studyScale:"context",channel:!report.terminalSetup||broad,localChannel:!report.terminalSetup||!broad&&globalChannelAvailability(report,"local").available,allSmas:pro,sma:true,regression:pro,fibonacci:pro&&Boolean(fib),waves:true,ema:false,vwap:false,vwapBands:false,range:Boolean(report.terminalSetup)};
}
export function globalMeasuredFib(report:GlobalReport){
  const levels=report.indicators.fibonacci,ids=levels[0]?.anchorIds,anchors=[...report.indicators.pivots,...report.waveCount.anchors];
  if(!ids)return null;
  const a=anchors.find(p=>p.id===ids[0]),b=anchors.find(p=>p.id===ids[1]);
  if(!a||!b||a.confirmedAt===null||b.confirmedAt===null||a.ts>=b.ts||a.price===b.price)return null;
  const tolerance=Math.max(10**-report.snapshot.pricePrecision,Math.abs(b.price)*1e-8);
  if(levels.some(l=>l.anchorIds[0]!==a.id||l.anchorIds[1]!==b.id||Math.abs(l.price-(b.price-(b.price-a.price)*l.ratio))>tolerance))return null;
  return {a,b};
}

const fibonacciProfiles={
  "15m":{bars:48,extensions:[1.272,1.618]},
  "1H":{bars:48,extensions:[1.272,1.618]},
  "4H":{bars:42,extensions:[1.272,1.618,2.618]},
  "1Dutc":{bars:60,extensions:[1.272,1.618,2.618,4.236]},
  "1Wutc":{bars:156,extensions:[1.272,1.618,2.618,4.236]},
} satisfies Record<TerminalTimeframe,{bars:number;extensions:number[]}>;

/** Measure recent completed wicks on the selected timeframe. Bound the time
 * span as well as the bar count so a history gap cannot pull in older prices. */
export function terminalFibonacciRange(report:GlobalReport){
  if(!report.terminalSetup)return null;
  const frame=report.snapshot.timeframe;
  const canonical=frame==="1D"?"1Dutc":frame==="1W"?"1Wutc":frame;
  if(!Object.hasOwn(fibonacciProfiles,canonical))return null;
  const profile=fibonacciProfiles[canonical as TerminalTimeframe],duration=candleTimeframeMs(frame);
  const cutoff=Date.parse(report.snapshot.observedAt);
  let lastIndex=report.candles.length-1;
  for(;lastIndex>=0;lastIndex--){
    const candle=report.candles[lastIndex];
    if(candle.confirmed&&candle.ts+duration<=cutoff)break;
  }
  if(lastIndex<1)return null;
  const earliest=report.candles[lastIndex].ts-duration*(profile.bars-1);
  const candidates=report.candles.slice(Math.max(0,lastIndex-profile.bars+1),lastIndex+1)
    .filter(candle=>candle.confirmed&&candle.ts>=earliest);
  if(candidates.length<2)return null;
  let high=candidates[0],low=high;
  for(const candle of candidates){
    if(candle.high>high.high)high=candle;
    if(candle.low<low.low)low=candle;
  }
  if(high.ts===low.ts || high.high<=low.low)return null;
  const upper={id:`range-high-${high.ts}`,ts:high.ts,price:high.high};
  const lower={id:`range-low-${low.ts}`,ts:low.ts,price:low.low};
  const [a,b]=upper.ts<lower.ts?[upper,lower]:[lower,upper];
  const span=b.price-a.price;
  const ratios=[0,.236,.382,.5,.618,.786,1];
  const multiples=profile.extensions;
  const levels=[
    ...ratios.map(ratio=>({kind:"retracement" as const,ratio,price:b.price-span*ratio})),
    ...multiples.map(ratio=>({kind:"extension" as const,ratio,price:a.price+span*ratio})),
    ...multiples.map(ratio=>({kind:"external" as const,ratio,price:b.price-span*ratio})),
  ].filter(level=>Number.isFinite(level.price)&&level.price>0);
  return {a,b,levels,candleCount:candidates.length,startTs:candidates[0].ts};
}
/** Fit the evidence that defines this structure, rather than cropping to its
 * last two labels. Full history / Fib anchors remain explicit larger views. */
export function globalStructuralWindow(report:GlobalReport,fitFib=false){
  const count=report.candles.length,minimum=report.strategy?Math.min(260,report.strategy.lookbackBars):/[WM]/.test(report.snapshot.timeframe)?120:/D/.test(report.snapshot.timeframe)?90:96;
  const times=[...(report.indicators.channels??[]).map(c=>c.startTs),...report.waveCount.anchors.map(a=>a.ts),...(report.range?[report.range.startTs]:[])];
  if(fitFib){
    const range=terminalFibonacciRange(report);
    if(range)return count-report.candles.findIndex(candle=>candle.ts===range.startTs);
    const fib=globalMeasuredFib(report);if(fib)times.push(fib.a.ts,fib.b.ts);
  }
  const earliest=Math.min(...times),index=report.candles.findIndex(c=>c.ts>=earliest),needed=index<0?minimum:count-index+6;
  return Math.min(count,fitFib?count:260,Math.max(minimum,needed));
}
/** Shared with the native chart: an enabled rail participates in autoscale. */
export function globalStructuralScaleValues(report:GlobalReport,start:number,layers:GlobalStructuralLayers,end=Infinity){
  const last=report.candles.at(-1);if(!last)return [];
  const values:number[]=[];
  const prices=report.candles.filter(c=>c.ts>=start&&c.ts<=end).flatMap(c=>[c.low,c.high]),planned=report.discretionaryPlan;
  if(planned)prices.push(planned.entry,planned.stop,...planned.targets.map(t=>t.price));
  const lo=Math.min(...prices),hi=Math.max(...prices),pad=(hi-lo)*.15;
  for(const study of globalSetupStudySeries(report,layers))values.push(...study.points.filter(p=>p.ts>=start&&p.ts<=end&&p.value>0&&(layers.studyScale!=="setup"||p.value>=lo-pad&&p.value<=hi+pad)).map(p=>p.value));
  if(layers.range&&report.range)values.push(...report.range.lower,...report.range.upper);
  if(layers.range&&report.horizonContext)values.push(...report.horizonContext.zones.flatMap(z=>[z.lower,z.upper]),...report.horizonContext.ranges.flatMap(r=>[r.lower,r.upper]));
  if(layers.volumeProfile&&report.orderFlow)values.push(report.orderFlow.profile.rows[0].low,report.orderFlow.profile.rows.at(-1)!.high);
  for(const channel of report.indicators.channels??[]){
    if(channel.scope==="broad"?layers.channel===false:report.tier!=="pro"||layers.localChannel===false)continue;
    const segment=report.candles.filter(c=>c.ts>=Math.max(start,channel.startTs)&&c.ts<=Math.min(end,channel.endTs));
    for(const ts of [segment[0]?.ts,segment.at(-1)?.ts]){if(ts===undefined)continue;const b=globalChannelBounds(report,channel,ts);if(b&&b.lower>0)values.push(b.lower,b.upper);}
  }
  if(layers.regression&&report.tier==="pro")for(const rail of [report.indicators.regression?.lower,report.indicators.regression?.upper])values.push(...(rail??[]).filter(p=>p.ts>=start&&p.ts<=end&&p.value>0).map(p=>p.value));
  if(layers.fibonacci&&!report.terminalSetup){const fib=globalMeasuredFib(report);if(fib&&fib.a.ts>=start)values.push(fib.a.price,fib.b.price);}
  return values;
}
export function globalFibonacciDescription(report:GlobalReport):string[]{
  const range=terminalFibonacciRange(report);
  if(range){
    const zh=report.lang==="zh";
    const format=(p:typeof range.a)=>`${p.price.toLocaleString(zh?"zh-CN":"en-US",{maximumFractionDigits:report.snapshot.pricePrecision})} · ${new Date(p.ts).toISOString().slice(0,16).replace("T"," ")} UTC`;
    return [`Fibonacci · ${globalFrameReference(report.snapshot.timeframe)} · ${zh?`最近 ${range.candleCount} 根已收盘K线`:`Last ${range.candleCount} completed candles`} · A ${format(range.a)} → B ${format(range.b)}.`,
      zh?"实线表示回撤，虚线表示区间外的投射价位。":"Solid lines are retracements. Dashed lines are measured levels beyond the range."];
  }
  if(report.terminalSetup)return [];
  const fib=globalMeasuredFib(report);if(!fib)return [];
  if(report.decisionVersion==="decision-v5")return [`Fibonacci · ${globalFrameReference(report.snapshot.timeframe)} · ${report.lang==="zh"?"已测量摆动":"measured swing"} ${new Date(fib.a.ts).toISOString().slice(0,10)} → ${new Date(fib.b.ts).toISOString().slice(0,10)}.`];
  const zh=report.lang==="zh",format=(p:typeof fib.a)=>`${p.price.toLocaleString(zh?"zh-CN":"en-US",{maximumFractionDigits:report.snapshot.pricePrecision})} · ${new Date(p.ts).toISOString().slice(0,16).replace("T"," ")} UTC`;
  const offscreen=fib.a.ts<(report.candles.at(-globalStructuralWindow(report))?.ts??0);
  return [`Fibonacci · ${globalFrameReference(report.snapshot.timeframe)} · Fib A ${format(fib.a)} → Fib B ${format(fib.b)}.`,zh?"0 = Fib B，1 = Fib A；与波浪字母标签不同。":"0 = Fib B, 1 = Fib A; these are separate from Elliott letter labels.",...(offscreen?[zh?"宏观摆动锚点在默认视图之外；使用斐波那契锚点视图查看。":"Macro swing anchors extend beyond the default view; use Fit Fibonacci anchors to inspect them."]:[])];
}
export function globalChannelAvailability(report:GlobalReport,scope:"broad"|"local"){
  const available=(report.indicators.channels??[]).some(c=>c.scope===scope)||scope==="broad"&&Boolean(report.indicators.channel);
  const reason=report.lang==="zh"?"此范围内没有满足双侧触及、收盘容纳和跨度规则的通道。":`No ${scope==="local"?"recent swing":"wider trend"} channel meets the span, two-sided touch and close-containment rules.`;
  return {available,reason:available?"":reason};
}
