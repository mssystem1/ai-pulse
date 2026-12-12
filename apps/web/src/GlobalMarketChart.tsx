import {globalChartColor,themeGlobalChartSvg} from "./globalChartTheme";
import {useGlobalChartAppearance} from "./useGlobalChartAppearance";
import { useEffect, useMemo, useRef, useState } from "react";
import { createChart, createSeriesMarkers, CandlestickSeries, HistogramSeries, LineSeries, ColorType, type UTCTimestamp, type AutoscaleInfo, type Time, type IPriceLine } from "lightweight-charts";
import { candleCloseTime, parseCandleTimeframe, globalChartAnnotations, globalChartTradeScaleValues, globalChartWaveSide, globalReportChartSvg, globalFibonacciAnchors, globalLabel, globalPrice, globalTimeframeLabel, globalTradePlan, globalSetupMap, globalSetupWindow, type GlobalReport, type GlobalChartLayers, type GlobalChartOptions } from "@pulse/domain";
import {globalOrderFlowLines,globalOrderFlowStudy,globalOrderFlowCoverageLabel} from "@pulse/domain";
import {GlobalExportButton} from "./GlobalExportButton";
import type {ReportExportAccess} from "./reportDownload";
import {globalLiveCandle,type GlobalLiveCandle} from "./globalLiveCandle";
import { terminalIndicatorSeries, terminalIndicatorPrimaryClock, terminalIndicatorEvents, terminalIndicatorPriceFormat, terminalIndicatorPlotInfo, terminalIndicatorVisible, type TerminalChartIndicator, type TerminalIndicatorPlotInfo } from "./terminalIndicatorChart";
import { TerminalChartStudies } from "./TerminalChartStudies";
import { TerminalWaveOutlook } from "./TerminalWaveOutlook";
import {IndicatorRuntimeBadge} from "./IndicatorRuntimeBadge";
import {TerminalSetupEntryNotice} from "./TerminalSetupEntryNotice";
import {TerminalExecutionStudies} from "./TerminalExecutionStudies";
import {TerminalIndicatorPreview} from "./TerminalIndicatorPreview";
import {GlobalChartClock} from "./GlobalChartClock";
import {globalVisibleTimeCandleExtrema,globalLogicalSetupWindow,resolveGlobalChartQuote,type GlobalChartCurrentQuote,type GlobalChartQuote} from "./globalChartQuote";
import {globalDecision,globalContextLine,globalChannelLines,globalEntryStudySvg,globalDefaultChartLayers,globalStructureChartLayers,globalSetupStudySeries,globalSetupStudyReadings,globalStructuralScaleValues,globalStructuralWindow,globalChannelAvailability,globalFibonacciDescription,globalFrameReference,globalVwapContextLine,globalWaveOutlook,terminalFibonacciRange} from "@pulse/domain";

const terminalPriceForIndicator=(value:number)=>value.toLocaleString(undefined,{maximumFractionDigits:4});
const stamp = (ts: number) => Math.floor(ts / 1000) as UTCTimestamp;
function completedStudyData(points: Array<{ts:number;value:number}>, candles: readonly {ts:number}[], timeframe:string){
  const byTime=new Map(points.map(p=>[p.ts,p.value]));
  return candles.flatMap((c,i)=>{
    const next=i?candleCloseTime(candles[i-1].ts,timeframe):null;
    const value=byTime.get(c.ts);
    const reading=value===undefined?{time:stamp(c.ts)}:{time:stamp(c.ts),value};
    return next!==null&&next<c.ts?[{time:stamp(next)},reading]:[reading];
  });
}
const palette = ["#ffcb76", "#b790ff", "#59c2ee", "#e593c2", "#71969b"];
const noTerminalIndicators:TerminalChartIndicator[]=[];
const chartOptions = { layout: { background: { type: ColorType.Solid, color: "#0d1420" }, textColor: "#8d9cb3", fontSize: 11 }, grid: { vertLines: { visible: false }, horzLines: { color: "#263142", style: 2 } }, rightPriceScale: { borderVisible: false, scaleMargins: { top: .1, bottom: .08 } }, timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false }, autoSize: true };

function ContextChart({ report, setupSide }: { report: GlobalReport; setupSide?:"long"|"short" }) {
  const appearance=useGlobalChartAppearance(),paint=(color:string)=>globalChartColor(color,appearance);
  const options={...chartOptions,layout:{...chartOptions.layout,fontSize:appearance==="light"?13:11,fontFamily:'Inter, "Segoe UI", sans-serif',background:{type:ColorType.Solid,color:appearance==="light"?"#f8fbff":"#0d1420"},textColor:globalChartColor("#8d9cb3",appearance,"text")},grid:{...chartOptions.grid,horzLines:{...chartOptions.grid.horzLines,color:appearance==="light"?"#cbd5e4":"#263142"}}};
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current || report.context.candles.length < 2) return;
    const chart = createChart(ref.current, { ...options, localization:{locale:report.lang==="zh"?"zh-CN":"en-US"}, height: 112, handleScroll: false, handleScale: false, timeScale: { visible: false }, rightPriceScale: { visible: false }, grid: { vertLines: { visible: false }, horzLines: { visible: false } } });
    const candles = report.context.candles.slice(-36), start = candles[0].ts;
    chart.addSeries(CandlestickSeries, { upColor: paint("#35d0aa"), downColor: paint("#ef6b85"), wickUpColor: paint("#35d0aa"), wickDownColor: paint("#ef6b85"), borderVisible: false }).setData(candles.map(c => ({ ...c, time: stamp(c.ts) })));
    chart.addSeries(LineSeries, { color: paint("#b58aff"), lineWidth: 1, priceLineVisible: false, lastValueVisible: false }).setData(completedStudyData(report.context.sma55,candles,report.context.timeframe??report.snapshot.timeframe));
    chart.timeScale().fitContent(); return () => chart.remove();
  }, [report,appearance]);
  const agreement=globalContextLine(report,setupSide??globalTradePlan(report).side);
  return <div className="global-context"><strong>{globalFrameReference(report.context.timeframe??"—")} {globalLabel("context", report.lang)}</strong>{report.context.candles.length>=2 ? <><div ref={ref} style={{ height: 112 }} /><small>{report.context.sma55.length?`SMA55 ${globalPrice(report,report.context.sma55.at(-1)?.value)}`:`${report.context.candles.length} ${report.lang==="zh"?"根完整 K 线":"completed candles"}`} · {agreement}</small></> : <p>{globalLabel("unavailable", report.lang)}</p>}</div>;
}

export function GlobalMarketChart({ report, selectedPathId, researchPlan, access, viewportIdentity, currentQuote, currentCandle, indicatorWallet, terminalIndicators: appliedIndicators = noTerminalIndicators }: { report: GlobalReport; selectedPathId: string | null; researchPlan?:GlobalChartOptions["researchPlan"]; access?:ReportExportAccess; viewportIdentity?:string; currentQuote?:GlobalChartCurrentQuote;currentCandle?:GlobalLiveCandle; indicatorWallet?:string|null; terminalIndicators?: TerminalChartIndicator[] }) {
  const terminal=Boolean(report.terminalSetup);
  const visibilityKey=`pulse-indicator-visibility-v1:${indicatorWallet?.toLowerCase()??"local"}`;
  const [outputVisibility,setOutputVisibility]=useState<Record<string,boolean>>(()=>{
    if(!terminal)return {};
    try{const stored=JSON.parse(localStorage.getItem(visibilityKey)??"{}");return Object.fromEntries(Object.entries(stored).filter((entry):entry is [string,boolean]=>typeof entry[1]==="boolean"));}
    catch{return {};}
  });
  useEffect(()=>{if(terminal)try{localStorage.setItem(visibilityKey,JSON.stringify(outputVisibility));}catch{/* Retain this session's choices. */}},[terminal,visibilityKey,outputVisibility]);
  const enabledIndicators=useMemo(()=>appliedIndicators.filter(study=>terminalIndicatorVisible(study,outputVisibility)),[appliedIndicators,outputVisibility]);
  const terminalIndicators=useMemo(()=>enabledIndicators.filter(item=>item.sourceKind!=="executed-flow"),[enabledIndicators]);
  const executionIndicators=useMemo(()=>enabledIndicators.filter(item=>item.sourceKind==="executed-flow"),[enabledIndicators]);
  const appliedExecution=useMemo(()=>appliedIndicators.filter(item=>item.sourceKind==="executed-flow"),[appliedIndicators]);
  // Price overlays share pane zero. Keep their series attached while hidden
  // so showing one does not rebuild the candle chart or reset pan and zoom.
  const attachedIndicators=appliedIndicators.filter(item=>item.sourceKind!=="executed-flow"&&(item.pane==="price"||terminalIndicatorVisible(item,outputVisibility)));
  const appearance=useGlobalChartAppearance(),paint=(color:string)=>globalChartColor(color,appearance);
  const options={...chartOptions,layout:{...chartOptions.layout,fontSize:appearance==="light"?13:11,fontFamily:'Inter, "Segoe UI", sans-serif',background:{type:ColorType.Solid,color:appearance==="light"?"#f8fbff":"#0d1420"},textColor:globalChartColor("#8d9cb3",appearance,"text")},grid:{...chartOptions.grid,horzLines:{...chartOptions.grid.horzLines,color:appearance==="light"?"#cbd5e4":"#263142"}}};
  // Parsing a saved report can return a fresh object on each parent refresh.
  // Recreate series only when chart evidence changes, not narrative or identity.
  const evidenceKey=useMemo(()=>JSON.stringify([{...report,narrative:undefined},researchPlan]),[report,researchPlan]);
  const chartEvidence=useMemo(()=>({report,researchPlan}),[evidenceKey]);
  const viewport=useRef<{key:string;logical:{from:number;to:number}|null;time:{from:Time;to:Time}|null;price:{from:number;to:number}|null;autoScale:boolean;defaultWindow:boolean}|null>(null);
  const ref = useRef<HTMLDivElement>(null), reset = useRef<() => void>(() => {}),focus = useRef<() => void>(() => {}),history = useRef<() => void>(() => {}),fitFib=useRef<()=>void>(()=>{}),fitWave=useRef<()=>void>(()=>{});
  const [microMode,setMicroMode]=useState(false);
  useEffect(()=>setMicroMode(false),[report.snapshot.instId,report.snapshot.timeframe]);
  const [chartView,setChartView]=useState<"setup"|"structure"|"history"|"fibonacci">("setup");
  const wavePreferenceKey=`pulse-wave-visibility-v1:${indicatorWallet?.toLowerCase()??"local"}`;
  const pro = report.tier === "pro", [layers, setLayers] = useState<GlobalChartLayers>(()=>{
    const defaults=globalDefaultChartLayers(report);
    if(terminal)try{
      const stored=localStorage.getItem(wavePreferenceKey);
      if(stored!==null)return {...defaults,waves:stored==="true"};
    }catch{/* Use the chart defaults for this session. */}
    return defaults;
  });
  useEffect(()=>{if(terminal)try{localStorage.setItem(wavePreferenceKey,String(Boolean(layers.waves)));}catch{/* Use the in-memory selection. */}},[terminal,wavePreferenceKey,layers.waves]);
  const showRsi=pro&&layers.rsi!==false&&(!terminal||Boolean(report.indicators.rsi.points.length));
  const baseChartHeight=pro?490:540;
  const vwap=report.indicators.vwap,latestVwap=vwap?.points.at(-1);
  const layerState=useRef(layers);layerState.current=layers;
  const indicatorState=useRef(terminalIndicators);indicatorState.current=terminalIndicators;
  const attachedState=useRef(attachedIndicators);attachedState.current=attachedIndicators;
  const paneGroups=[...new Set(terminalIndicators.filter(item=>item.pane!=="price").map(item=>item.group??item.id))];
  const indicatorIdentity=attachedIndicators.map(item=>[item.id,item.plot??"line",item.pane??"indicator",item.group??item.id].join(":")).join("|");
  const focusTerminalIndicators=useRef<()=>void>(()=>{});
  const updateTerminalIndicators=useRef<(studies:TerminalChartIndicator[])=>void>(()=>{});
  const [indicatorReadings,setIndicatorReadings]=useState<Record<string,string>>({});
  const [indicatorPlots,setIndicatorPlots]=useState<Record<string,TerminalIndicatorPlotInfo>>({});
  const rsiLabelRef=useRef<HTMLSpanElement>(null);
  const chartHeight=baseChartHeight+(Number(showRsi)+paneGroups.length)*170;
  const paneLabelRefs=useRef<Record<string,HTMLDivElement|null>>({});
  const updateLayers=useRef<(value:GlobalChartLayers)=>void>(()=>{});
  const [quoteClock,setQuoteClock]=useState(()=>performance.now());
  useEffect(()=>{const timer=window.setInterval(()=>setQuoteClock(performance.now()),1000);return()=>window.clearInterval(timer);},[]);
  useEffect(()=>{if(currentCandle)setInspect(true);},[currentCandle?.instId,currentCandle?.timeframe]);
  const quoteAnchor=useRef<{key:string;serverNow:number;monotonic:number}|null>(null);
  const serverObservedAt=currentQuote?.observedAt??currentCandle?.observedAt;
  const quoteKey=`${serverObservedAt??""}/${currentQuote?.ts??""}/${currentQuote?.price??""}/${currentCandle?.candle.ts??""}`;
  if(Number.isFinite(serverObservedAt)&&quoteAnchor.current?.key!==quoteKey)quoteAnchor.current={key:quoteKey,serverNow:serverObservedAt!,monotonic:performance.now()};
  if(!Number.isFinite(serverObservedAt))quoteAnchor.current=null;
  const quoteNow=quoteAnchor.current?quoteAnchor.current.serverNow+Math.max(0,quoteClock-quoteAnchor.current.monotonic):Date.now();
  const quote=resolveGlobalChartQuote(report,currentQuote,quoteNow),quoteState=useRef<GlobalChartQuote|null>(quote);
  quoteState.current=quote;
  const waveQuote=quote?.kind==="current"?quote.price:undefined,waveQuoteState=useRef(waveQuote);
  waveQuoteState.current=waveQuote;
  const forming=globalLiveCandle(report,currentCandle,currentQuote,quoteNow),formingState=useRef(forming);formingState.current=forming;
  const updateForming=useRef<(value:GlobalLiveCandle["candle"]|null)=>void>(()=>{});
  const [candleDetail,setCandleDetail]=useState<{ts:number;open:number;high:number;low:number;close:number;volume:number;live:boolean}|null>(null);
  const updateQuote=useRef<(value:GlobalChartQuote|null)=>void>(()=>{});
  const [overlay, setOverlay] = useState({ svg: "", width: 0, height: 0 }), [readout] = useState(""),[inspect,setInspect]=useState(false);
  useEffect(()=>{if(terminalIndicators.length)setInspect(true);else setMicroMode(false);},[indicatorIdentity,terminalIndicators.length]);
  const selection=useRef(selectedPathId);selection.current=selectedPathId;
  const waveSide=useMemo(()=>terminal?globalChartWaveSide(report,{researchPlan,selectedPathId}):undefined,[terminal,report,researchPlan,selectedPathId]);
  const fibRange = useMemo(()=>terminalFibonacciRange(report),[report]);
  const fibAnchors = report.terminalSetup?fibRange:globalFibonacciAnchors(report);
  const overview=useMemo(()=>{const svg=globalReportChartSvg(report,{layers,selectedPathId,researchPlan,structure:chartView==="structure",fullHistory:chartView==="history",fitFibonacci:chartView==="fibonacci",quoteMarker:quote??undefined,waveQuote}),height=pro?709:530;return themeGlobalChartSvg(svg?.replace(/height="\d+" viewBox="0 0 1300 \d+"/,`height="${height}" viewBox="0 65 1300 ${height}"`)??"",appearance);},[report,layers,selectedPathId,researchPlan,pro,chartView,appearance,quote?.price,quote?.ts,quote?.kind,waveQuote]);
  useEffect(() => {
    const {report,researchPlan}=chartEvidence;
    if (!ref.current || report.candles.length < 2) return;
    const viewportKey=viewportIdentity??JSON.stringify([report.snapshot.source,report.snapshot.instId,report.snapshot.timeframe,report.tier]);
    let defaultWindow=viewport.current?.key===viewportKey?viewport.current.defaultWindow:true;
    const lastTime = stamp(report.candles.at(-1)!.ts), unit = parseCandleTimeframe(report.snapshot.timeframe)?.unit;
    const chart = createChart(ref.current, { ...options, handleScroll:{mouseWheel:true,pressedMouseMove:true,horzTouchDrag:true,vertTouchDrag:true},handleScale:{mouseWheel:true,pinch:true,axisPressedMouseMove:{time:true,price:true},axisDoubleClickReset:{time:true,price:true}}, localization:{locale:report.lang==="zh"?"zh-CN":"en-US",timeFormatter:(time:Time)=>typeof time==="number"?new Date(time*1000).toISOString().slice(0,16).replace("T"," ")+" UTC":String(time)}, height: chartHeight, timeScale: { ...chartOptions.timeScale, shiftVisibleRangeOnNewBar:false, timeVisible: unit === "minute" || unit === "hour" || indicatorState.current.length > 0, tickMarkFormatter: (time: Time) => {
      const latest=indicatorState.current.reduce<number>((end,item)=>item.points.reduce<number>((value,point)=>Math.max(value,Number(stamp(point.ts))),end),Number(stamp(formingState.current?.ts??report.candles.at(-1)!.ts)));
      return typeof time === "number" && time > latest ? "" : null;
    } } });
    const plan=globalTradePlan(report),qualified=report.decisionVersion==="decision-v5"||globalDecision(report).planningValid;
    const tradeValues=researchPlan||report.decisionVersion==="decision-v5"?globalChartTradeScaleValues(report,{researchPlan}):[];
    const values=[...tradeValues,...globalSetupMap(report).view.levelIds.flatMap(id=>report.levels.find(level=>level.id===id)?.price??[]),
      ...(!researchPlan&&qualified?plan.referenceEntry??[]:[]),...(!researchPlan&&qualified&&plan.referenceStop!==null?[plan.referenceStop]:[])];
    const candles = chart.addSeries(CandlestickSeries, { upColor: paint("#35d0aa"), downColor: paint("#ef6b85"), wickUpColor: paint("#35d0aa"), wickDownColor: paint("#ef6b85"), borderVisible: false, priceLineVisible:false,lastValueVisible:false, priceFormat: { type: "price", precision: report.snapshot.pricePrecision, minMove: 10 ** -report.snapshot.pricePrecision }, autoscaleInfoProvider: (base: () => AutoscaleInfo | null) => {
      let info=base();
      const visible=chart.timeScale().getVisibleRange(),extrema=globalVisibleTimeCandleExtrema(formingState.current?[...report.candles,formingState.current]:report.candles,visible);
      if(extrema){if(!info)info={priceRange:{...extrema}};else if(info.priceRange){info.priceRange.minValue=Math.min(info.priceRange.minValue,extrema.minValue);info.priceRange.maxValue=Math.max(info.priceRange.maxValue,extrema.maxValue);}}
      const first=visible&&typeof visible.from==="number"?report.candles.find(c=>c.ts>=Number(visible.from)*1000):report.candles[Math.max(0,report.candles.length-globalSetupWindow(report))];
      const visibleThrough=visible&&typeof visible.to==="number"?visible.to*1000:Infinity;
      const structureValues=first?globalStructuralScaleValues(report,first.ts,layerState.current,visibleThrough):[];
      const latestX=chart.timeScale().timeToCoordinate(lastTime),plotWidth=chart.timeScale().width(),latestStamp=stamp(formingState.current?.ts??report.candles.at(-1)!.ts),latestVisible=visible&&typeof visible.from==="number"&&typeof visible.to==="number"&&visible.from<=latestStamp&&visible.to>=latestStamp;
      // A manual price scale is retained by the library. During autoscale the
      // quote joins the visible latest candles, never replacing their wicks.
      const quoted=latestVisible&&quoteState.current?[quoteState.current.price]:[];
      const mapValues=latestX!==null&&latestX>=8&&latestX+70<plotWidth-145?values:[];
      if(info?.priceRange){info.priceRange.minValue=Math.min(info.priceRange.minValue,...mapValues,...structureValues,...quoted);info.priceRange.maxValue=Math.max(info.priceRange.maxValue,...mapValues,...structureValues,...quoted);}
      return info;
    } });
    const data = report.candles, last = data.at(-1)!, interval = data.length > 1 ? last.ts - data.at(-2)!.ts : 3600000;
    candles.setData([...data.map(c => ({ time: stamp(c.ts), open: c.open, high: c.high, low: c.low, close: c.close })), ...Array.from({ length: 300 }, (_, i) => ({ time: stamp(last.ts + interval * (i + 1)) }))]);
    let quoteLine:IPriceLine|null=null;
    updateQuote.current=value=>{
      if(!value){if(quoteLine)candles.removePriceLine(quoteLine);quoteLine=null;return;}
      const title=value.kind==="current"?(report.lang==="zh"?"当前报价":"Current quote"):(report.lang==="zh"?"快照报价":"Snapshot quote");
      const line={price:value.price,color:paint(value.kind==="current"?"#59c2ee":"#91a1b8"),lineWidth:2 as const,lineStyle:2,axisLabelVisible:true,title};
      if(quoteLine)quoteLine.applyOptions(line);else quoteLine=candles.createPriceLine(line);
    };
    updateQuote.current(quoteState.current);
    const volume = chart.addSeries(HistogramSeries, { priceScaleId: "volume", priceFormat: { type: "volume" }, priceLineVisible: false, lastValueVisible: false,visible:layerState.current.volume!==false });
    volume.priceScale().applyOptions({ scaleMargins: { top: .82, bottom: 0 }, visible: false });
    volume.setData(data.map(c => ({ time: stamp(c.ts), value: c.volume, color: paint(c.close >= c.open ? (appearance==="light"?"#35d0aa99":"#35d0aa40") : (appearance==="light"?"#ef6b8599":"#ef6b8540")) })));
    let previousForming:GlobalLiveCandle["candle"]|null=null;
    updateForming.current=value=>{
      // Future whitespace already reserves these primary-frame timestamps.
      // Update one bar without refitting the time scale: restoring visible time
      // rounds fractional zoom and interrupts a drag when a quote arrives.
      if(previousForming&&previousForming.ts!==value?.ts){
        candles.update({time:stamp(previousForming.ts)},true);
        volume.update({time:stamp(previousForming.ts)},true);
      }
      if(value){
        candles.update({time:stamp(value.ts),open:value.open,high:value.high,low:value.low,close:value.close},true);
        volume.update({time:stamp(value.ts),value:value.volume,color:paint(value.close>=value.open?"#35d0aa80":"#ef6b8580")});
      }
      previousForming=value;
      setCandleDetail(previous=>!previous||previous.live?(value?{...value,live:true}:{...last,live:false}):previous);
    };
    updateForming.current(formingState.current);
    const visibility: Array<(value:GlobalChartLayers)=>void> = [value=>volume.applyOptions({visible:value.volume!==false})];
    const addLine = (points: Array<{ ts: number; value: number }>, color: string, pane = 0, width:1|2=1, guides=false) => { const series=chart.addSeries(LineSeries, { color:paint(color), lineWidth: width, priceLineVisible: false, lastValueVisible: false,...(pane>0?{autoscaleInfoProvider:()=>({priceRange:{minValue:0,maxValue:100}})}:{}) }, pane);series.setData(guides?points.map(p => ({ time: stamp(p.ts), value: p.value })):completedStudyData(points,data,report.snapshot.timeframe));if(pane>0)series.priceScale().applyOptions({scaleMargins:{top:0,bottom:0}}); };
    const study=(points:Array<{ts:number;value:number}>,color:string,enabled:(value:GlobalChartLayers)=>boolean,width:1|2=1)=>{
      const series=chart.addSeries(LineSeries,{color:paint(color),lineWidth:width,priceLineVisible:false,lastValueVisible:false,autoscaleInfoProvider:()=>null,visible:enabled(layerState.current)});
      series.setData(completedStudyData(points,data,report.snapshot.timeframe));visibility.push(value=>series.applyOptions({visible:enabled(value)}));
    };
    report.indicators.sma.forEach((s,i)=>study(s.points,palette[i],value=>value.sma!==false&&(s.period===55||Boolean(pro&&value.allSmas)),s.period===55?2:1));
    if(pro&&report.indicators.regression)for(const points of[report.indicators.regression.upper,report.indicators.regression.mid,report.indicators.regression.lower])study(points,"#31b8da",value=>Boolean(value.regression));
    for(const saved of globalSetupStudySeries(report,{ema:true,vwap:true,vwapBands:true})){
      const key=saved.name.startsWith("EMA")?"ema":saved.dash?"vwapBands":"vwap";
      const series=chart.addSeries(LineSeries,{color:paint(saved.color),lineWidth:saved.dash?1:2,lineStyle:saved.dash?2:0,priceLineVisible:false,lastValueVisible:key==="vwap",title:key==="vwap"?"AVWAP":"",autoscaleInfoProvider:()=>null,visible:Boolean(layerState.current[key]&&(key!=="vwapBands"||layerState.current.vwap))});
      series.setData(completedStudyData(saved.points,data,report.snapshot.timeframe));
      visibility.push(value=>series.applyOptions({visible:Boolean(value[key]&&(key!=="vwapBands"||value.vwap))}));
    }
    if (showRsi) {
      addLine(report.indicators.rsi.points, "#d4b479", 1);
      for (const value of [30, 50, 70]) addLine([{ ts: data[0].ts, value }, { ts: last.ts, value }], value===30?"#355e55":value===70?"#7a4659":"#465265", 1, 1, true);
      chart.panes()[1]?.setHeight(170);
    }
    const displayStudy=(study:TerminalChartIndicator)=>microMode?study:terminalIndicatorPrimaryClock(study,report.candles,report.snapshot.timeframe);
    const indicatorSeries = attachedState.current.map((item, index) => {
      const paneIndex=item.pane==="price"?0:(showRsi?2:1)+paneGroups.indexOf(item.group??item.id);
      const common={color:paint(item.color??palette[index%palette.length]),priceLineVisible:false,lastValueVisible:true,title:"",priceFormat:terminalIndicatorPriceFormat(item.units)};
      const lineSeries=item.plot==="histogram"?null:chart.addSeries(LineSeries,{...common,lineWidth:2,pointMarkersVisible:displayStudy(item).points.filter(point=>Number.isFinite(point.value)).length===1,pointMarkersRadius:3},paneIndex);
      const series=lineSeries??chart.addSeries(HistogramSeries,{...common,base:0},paneIndex);
      if(paneIndex)chart.panes()[paneIndex]?.setHeight(170);
      const markers=createSeriesMarkers(series,[]);
      return {id:item.id,series,lineSeries,markers,paneIndex,group:item.group??item.id,conditionLine:undefined as IPriceLine|undefined};
    });
    const executionPrice=attachedState.current.length?chart.addSeries(LineSeries,{color:paint("#ffcb76"),lineWidth:2,title:"",priceFormat:{type:"price",precision:report.snapshot.pricePrecision,minMove:10**-report.snapshot.pricePrecision},priceLineVisible:false,lastValueVisible:true}):null;
    // Assign all proportions after all panes exist. Sequential pixel sizing
    // while adding panes otherwise compresses the earlier studies on resize.
    chart.panes().forEach((pane,index)=>pane.setStretchFactor((index===0?baseChartHeight:170)/chartHeight));
    focusTerminalIndicators.current=()=>{const studies=indicatorState.current,flow=studies.filter(item=>item.priceContext?.points.length);const points=(flow.length?flow:studies).flatMap(item=>item.points).filter(point=>Number.isFinite(point.value));if(points.length){defaultWindow=false;const start=Math.min(...points.map(point=>point.ts)),end=Math.max(...points.map(point=>point.ts));chart.priceScale("right").applyOptions({autoScale:true});chart.timeScale().setVisibleRange({from:stamp(start-60000),to:stamp(end+60000)});}};
    let renderedStudies: TerminalChartIndicator[] | undefined;
    updateTerminalIndicators.current=studies=>{
      if (renderedStudies === studies) return;
      renderedStudies = studies;
      const logical=chart.timeScale().getVisibleLogicalRange();
      const plots:Record<string,TerminalIndicatorPlotInfo>={};
      const price=studies.find(item=>item.priceContext?.points.length)?.priceContext;
      executionPrice?.setData(price?terminalIndicatorSeries(displayStudy({id:"execution-price",title:"Captured Spot execution price",units:report.snapshot.instId.split("-")[1]??"USDT",status:"partial",source:price.source,windowStart:0,windowEnd:0,bucketMs:price.bucketMs,points:price.points})).map(point=>({...point,time:point.time as UTCTimestamp})):[]);
      if(ref.current)ref.current.dataset.executionPricePoints=String(price?.points.length??0);
      for(const entry of indicatorSeries){
        const item=studies.find(study=>study.id===entry.id);
        entry.series.applyOptions(item?{visible:true,title:"",color:paint(item.color??palette[indicatorSeries.indexOf(entry)%palette.length]),priceFormat:terminalIndicatorPriceFormat(item.units)}:{visible:false});
        entry.series.setData(item?terminalIndicatorSeries(displayStudy(item)).map(point=>({...point,time:point.time as UTCTimestamp})):[]);
        entry.lineSeries?.applyOptions({pointMarkersVisible:Boolean(item&&displayStudy(item).points.filter(point=>Number.isFinite(point.value)).length===1)});
        if(entry.conditionLine){entry.series.removePriceLine(entry.conditionLine);entry.conditionLine=undefined;}
        if(item?.condition)entry.conditionLine=entry.series.createPriceLine({price:item.condition.threshold,title:item.condition.label,color:paint("#ffcb76"),lineStyle:2,lineWidth:1,axisLabelVisible:true});
        entry.markers.setMarkers(item?terminalIndicatorEvents(displayStudy(item)).map(point=>({time:stamp(point.ts),position:"aboveBar" as const,shape:"circle" as const,color:paint(item.color??"#ffcb76"),text:""})):[]);
        if(item)plots[entry.id]=terminalIndicatorPlotInfo(item.units,entry.series.data());
      }
      const nextLogical=chart.timeScale().getVisibleLogicalRange();
      if(logical&&(!nextLogical||Math.abs(nextLogical.from-logical.from)>1e-6||Math.abs(nextLogical.to-logical.to)>1e-6))chart.timeScale().setVisibleLogicalRange(logical);
      setIndicatorPlots(plots);setIndicatorReadings({});
    };
    updateTerminalIndicators.current(indicatorState.current);
    if(microMode)requestAnimationFrame(()=>focusTerminalIndicators.current());
    // fitContent excludes trailing whitespace in Quick. An explicit logical
    // range reserves the same future scenario space in both tiers.
    const showWindow=(count:number,full=false,automatic=false)=>{
      chart.priceScale("right").applyOptions({autoScale:true});
      // Preserve the history count while allowing exact setup prices to fit
      // beside the candles on a narrow inspection chart as well as desktop.
      const scale=chart.timeScale(),logicalAt=(ts:number)=>{const coordinate=scale.timeToCoordinate(stamp(ts));return coordinate===null?null:scale.coordinateToLogical(coordinate);};
      const first=data[Math.max(0,data.length-count)],lastTs=indicatorState.current.reduce((latest,item)=>displayStudy(item).points.reduce((end,point)=>Math.max(end,point.ts),latest),formingState.current?.ts??last.ts);
      const from=logicalAt(first.ts),to=logicalAt(lastTs);
      if(scale.width()<=0||from===null||to===null)return false;
      defaultWindow=automatic;
      scale.setVisibleLogicalRange(globalLogicalSetupWindow(from,to,scale.width(),full,Boolean(researchPlan)||!report.terminalSetup?.rejection||Boolean(layerState.current.waves)));
      return true;
    };
    let fittedFib=false;
    const resetView=()=>{fittedFib=false;return showWindow(globalSetupWindow(report),false,true);};
    let waveVisible=Boolean(layerState.current.waves);
    updateLayers.current=value=>{
      visibility.forEach(update=>update(value));
      if(fittedFib&&!value.fibonacci){chart.priceScale("right").applyOptions({autoScale:true});fittedFib=false;}
      if(report.terminalSetup?.rejection&&defaultWindow&&waveVisible!==Boolean(value.waves))resetView();
      waveVisible=Boolean(value.waves);
    };
    reset.current = ()=>{if(viewport.current?.key===viewportKey)viewport.current.defaultWindow=true;resetView();};
    history.current=()=>{fittedFib=false;return showWindow(data.length,true);};
    fitFib.current=()=>{
      if(!showWindow(globalStructuralWindow(report,true),Boolean(fibRange))||!fibRange)return;
      const prices=fibRange.levels.map(level=>level.price);
      if(quoteState.current)prices.push(quoteState.current.price);
      if(formingState.current)prices.push(formingState.current.low,formingState.current.high);
      const min=Math.min(...prices),max=Math.max(...prices),margin=(max-min)*.08;
      chart.priceScale("right").setVisibleRange({from:Math.max(0,min-margin),to:max+margin});
      fittedFib=true;
    };
    fitWave.current=()=>{
      const wave=globalWaveOutlook(report,waveQuoteState.current,waveSide);
      const pattern=wave?.pattern;
      const first=pattern?Math.min(pattern.upper[0].ts,pattern.lower[0].ts):wave?.reclaim?.testTs??(wave?.supportsCount?wave.anchors[0]?.ts:undefined);
      const start=data.findIndex(candle=>candle.ts===first);
      showWindow(start<0?globalSetupWindow(report):Math.min(data.length,data.length-start+(pattern?12:8)));
    };
    focus.current=()=>showWindow(Math.max(180,globalSetupWindow(report)));
    const chartElement=chart.chartElement(),markUserViewport=()=>{defaultWindow=false;};
    const viewportEvents=["pointerdown","wheel","touchstart"] as const;
    for(const event of viewportEvents)chartElement.addEventListener(event,markUserViewport,{passive:true,capture:true});
    chart.subscribeCrosshairMove(event=>{
      const readings:Record<string,string>={};for(const entry of indicatorSeries){const value=event.seriesData.get(entry.series);const item=indicatorState.current.find(study=>study.id===entry.id);if(value&&"value" in value&&item)readings[entry.id]=Number(value.value).toLocaleString(undefined,{maximumFractionDigits:5})+" "+item.units;}setIndicatorReadings(readings);
      const c=event.seriesData.get(candles);if(c&&"open" in c&&typeof event.time==="number"){
      const ts=event.time*1000,original=formingState.current?.ts===ts?formingState.current:data.find(item=>item.ts===ts);
      if(original)setCandleDetail({ts,open:c.open,high:c.high,low:c.low,close:c.close,volume:original.volume,live:formingState.current?.ts===ts});
    }});
    let frame = 0, prior = "", firstFrame=true, initialRangeRequested=false, hiddenSincePaint=false;
    let previousWidth = chart.chartElement().clientWidth, previousRange = chart.timeScale().getVisibleLogicalRange(),previousTime=chart.timeScale().getVisibleRange();
    const render = () => {
      const width = chart.chartElement().clientWidth, height = chart.panes()[0]?.getHeight() ?? 0;
      // Terminal keeps this pane mounted while another tab is shown. A hidden
      // zero-width ResizeObserver pass must not overwrite the user's viewport.
      if(width<=0||height<=0||chart.timeScale().width()<=0){hiddenSincePaint=true;frame=requestAnimationFrame(render);return;}
      if(hiddenSincePaint&&!firstFrame&&previousRange){
        if(defaultWindow)resetView();else{
          chart.timeScale().setVisibleLogicalRange(previousRange);
          const saved=viewport.current;if(saved?.key===viewportKey&&!saved.autoScale&&saved.price)chart.priceScale("right").setVisibleRange(saved.price);
        }
        previousWidth=width;hiddenSincePaint=false;
        frame=requestAnimationFrame(render);return;
      }
      hiddenSincePaint=false;
      if(firstFrame&&width>0){
        if(!initialRangeRequested){
          const saved=viewport.current;
          if(microMode){
            focusTerminalIndicators.current();
          }else if(saved?.key===viewportKey&&saved.logical&&!saved.defaultWindow){
            chart.timeScale().setVisibleLogicalRange(saved.logical);
            if(!saved.autoScale&&saved.price)chart.priceScale("right").setVisibleRange(saved.price);
          }else if(!resetView()){
            // Container layout can precede the native time scale's readiness.
            frame=requestAnimationFrame(render);return;
          }
          // Native range application is queued. Let it paint before recording
          // a viewport, so its old default cannot overwrite the requested fit.
          initialRangeRequested=true;
          frame=requestAnimationFrame(render);return;
        }
        firstFrame=false;previousWidth=width;previousRange=chart.timeScale().getVisibleLogicalRange();previousTime=chart.timeScale().getVisibleRange();
      }
      // The untouched starting view needs enough plan space at its final
      // container width. Once the user zooms or pans, preserve that exact range.
      if(width !== previousWidth && previousRange){
        if(defaultWindow)resetView();else chart.timeScale().setVisibleLogicalRange(previousRange);
        previousWidth=width;frame=requestAnimationFrame(render);return;
      }
      previousWidth = width; previousRange = chart.timeScale().getVisibleLogicalRange();previousTime=chart.timeScale().getVisibleRange();
      const scale=chart.priceScale("right"),priceRange=scale.getVisibleRange();
      viewport.current={key:viewportKey,logical:previousRange,time:previousTime,price:priceRange,autoScale:scale.options().autoScale,defaultWindow};
      if(ref.current){
        chart.panes().forEach((pane,index)=>{const element=pane.getHTMLElement();if(element){element.dataset.chartPane=index===0?"price":showRsi&&index===1?"rsi":"indicator";element.dataset.paneHeight=String(pane.getHeight());}});
        for(const entry of indicatorSeries){if(!entry.paneIndex)continue;const label=paneLabelRefs.current[entry.group],element=chart.panes()[entry.paneIndex]?.getHTMLElement();if(label&&element)label.style.top=String(element.getBoundingClientRect().top-ref.current.getBoundingClientRect().top+5)+"px";}
        const rsiElement=showRsi?chart.panes()[1]?.getHTMLElement():null;
        if(rsiLabelRef.current&&rsiElement){rsiLabelRef.current.style.top=String(rsiElement.getBoundingClientRect().top-ref.current.getBoundingClientRect().top+6)+"px";rsiLabelRef.current.style.bottom="auto";}
        ref.current.dataset.viewportFrom=String(previousRange?.from??"");ref.current.dataset.viewportTo=String(previousRange?.to??"");
        ref.current.dataset.visibleTimeFrom=String(previousTime?.from??"");ref.current.dataset.visibleTimeTo=String(previousTime?.to??"");
        ref.current.dataset.priceFrom=String(priceRange?.from??"");ref.current.dataset.priceTo=String(priceRange?.to??"");ref.current.dataset.priceAutoscale=String(scale.options().autoScale);
      }
      const historyEnd = chart.timeScale().timeToCoordinate(stamp(formingState.current?.ts??last.ts)), first = chart.timeScale().timeToCoordinate(stamp(data[0].ts));
      const signature = [width, height, historyEnd, first, candles.priceToCoordinate(last.close), candles.priceToCoordinate(data[0].low),selection.current,quoteState.current?.price??"",quoteState.current?.kind,JSON.stringify(layerState.current)].join("/");
      if(signature!==prior&&width>0){prior=signature;
        const plotWidth=chart.timeScale().width(),right=plotWidth-145;
        // A projection cannot be placed beyond the viewport when the user pans
        // into older history. Keep the native candles usable at every zoom.
        const canShowMap=(researchPlan||!report.terminalSetup?.rejection)&&historyEnd!==null&&historyEnd>=8&&historyEnd+70<right;
        const quoteY=quoteState.current?candles.priceToCoordinate(quoteState.current.price):null;
        setOverlay({width,height,svg:themeGlobalChartSvg(globalChartAnnotations(report,{x:ts=>chart.timeScale().timeToCoordinate(stamp(ts)),y:price=>candles.priceToCoordinate(price),left:8,right:canShowMap?right:plotWidth-8,plotRight:plotWidth-8,top:24,bottom:height-12,historyEnd:canShowMap?historyEnd!:Math.max(8,Math.min(plotWidth-8,historyEnd??plotWidth-8))},{layers:layerState.current,selectedPathId:selection.current,researchPlan,showScenarios:canShowMap,showQuoteMarker:false,showCloseLabel:false,waveQuote:waveQuoteState.current,priceBadgeAvoidYs:quoteY===null?[]:[quoteY]}),appearance)});
      }
      frame = requestAnimationFrame(render);
    }; frame = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(frame);
      if(chartElement.clientWidth>0&&chart.timeScale().getVisibleLogicalRange()){
        const scale=chart.priceScale("right");
        viewport.current={key:viewportKey,logical:chart.timeScale().getVisibleLogicalRange(),time:chart.timeScale().getVisibleRange(),price:scale.getVisibleRange(),autoScale:scale.options().autoScale,defaultWindow};
      }
      for(const event of viewportEvents)chartElement.removeEventListener(event,markUserViewport,true);
      chart.remove();reset.current=()=>{};focus.current=()=>{};history.current=()=>{};fitWave.current=()=>{};updateLayers.current=()=>{};updateQuote.current=()=>{};updateForming.current=()=>{};updateTerminalIndicators.current=()=>{};
    };
  }, [chartEvidence, pro,showRsi,appearance,viewportIdentity,indicatorIdentity,microMode,waveSide]);
  useEffect(()=>{updateTerminalIndicators.current(terminalIndicators);},[terminalIndicators,microMode]);
  useEffect(()=>{updateLayers.current(layers);},[layers]);
  useEffect(()=>{updateQuote.current(quote);},[quote?.price,quote?.ts,quote?.kind]);
  useEffect(()=>{updateForming.current(forming);},[forming?.ts,forming?.open,forming?.high,forming?.low,forming?.close,forming?.volume]);
  if (report.candles.length < 2) return <p>{globalLabel("chartUnavailable", report.lang)}</p>;
  const flowStudy=pro&&layers.footprint?globalOrderFlowStudy(report,660):null;
  const channelScopes:("broad"|"local")[]=[];
  if(layers.channel)channelScopes.push("broad");
  if(layers.localChannel)channelScopes.push("local");
  const channelLines=globalChannelLines(report,terminal?channelScopes:undefined);
  // The phone overview uses the identical saved annotation renderer. Keep the
  // complete map visible; the native view remains available for candle inspection.
  const controls: Array<[keyof GlobalChartLayers, string]> = [["ema", "EMA 12 / 25"], ["vwapBands", report.lang==="zh"?"VWAP 偏差带":"VWAP bands"], ["range", report.lang==="zh"?"区间参考":"Range references"], ["waves", report.lang==="zh"?"波浪候选":"Wave hypotheses"], ["channel",report.lang==="zh"?"宽平行通道":"Broad parallel channel"],["localChannel",report.lang==="zh"?"局部平行通道":"Local parallel channel"],["channelMid",report.lang==="zh"?"通道中线":"Channel midlines"],["allSmas", "SMA 21/55/89/144/233"], ["regression", report.lang==="zh"?"120 根回归 ±2σ":"Regression 120 ±2σ"], ["fibonacci", "Fibonacci retracement"], ["vwap", report.lang==="zh"?"锚定 VWAP":"Anchored VWAP"], ["pivots", report.lang==="zh"?"已确认转折点":"Confirmed pivots"], ["atr", "ATR14"]];
  if(report.orderFlow){controls.splice(3,0,["volumeProfile",report.lang==="zh"?"成交量分布":"Volume profile"]);if(report.orderFlow.footprints.length)controls.splice(4,0,["footprint",report.lang==="zh"?"成交足迹":"Trade footprint"]);}
  return <>{!researchPlan&&<TerminalSetupEntryNotice report={report} quote={currentQuote}/>} <div className="global-chart-toolbar"><div><strong>{report.snapshot.instId.split("-")[0]} · {pro?(report.lang==="zh"?"Pro 结构与计划证据":"Pro structure and setup evidence"):(report.lang==="zh"?"Quick 波浪结构与后续走势":"Quick Elliott structure and next move")}</strong><small>{report.candles.length} {report.lang === "zh" ? "根完整 K 线" : "completed candles"} · {globalLabel(pro?"proDepth":"quickDepth",report.lang)}</small></div><button onClick={() => {setMicroMode(false);setChartView("setup");reset.current();}}>{report.lang === "zh" ? "重置视图" : "Reset view"}</button><button onClick={()=>{setLayers(current=>({...current,studyScale:"context"}));setInspect(true);setChartView("history");history.current();}}>{report.lang==="zh"?"全部历史":"Full history"}</button><button onClick={()=>{setLayers(globalStructureChartLayers(report));setInspect(true);setChartView("structure");}}>{report.lang==="zh"?"结构视图":"Structure view"}</button><GlobalExportButton report={report} access={access} format="png" options={{layers,selectedPathId,researchPlan,structure:chartView==="structure",fullHistory:chartView==="history",fitFibonacci:chartView==="fibonacci"}} appearance={appearance}/></div>
    <p className="global-control-hint">{report.lang==="zh"?"拖动平移，滚轮或双指缩放，拖动价格轴调整价格比例。缩放保持不变；“重置视图”恢复默认时间窗口和自动价格比例，并保留所选指标。":"Drag to pan, scroll or pinch to zoom, and drag the price axis to adjust prices. Your zoom stays in place; Reset view restores the starting time window and automatic price scale, keeping selected studies."}</p>
    {terminal&&<TerminalChartStudies report={report} layers={layers} studies={appliedIndicators} visibility={outputVisibility} onLayers={setLayers}
      onToggle={study=>setOutputVisibility(current=>({...current,[study.id]:!terminalIndicatorVisible(study,current)}))}
      onReset={()=>{setLayers(globalDefaultChartLayers(report));setOutputVisibility({});setChartView("setup");}}/>}
    {terminal&&layers.waves&&<TerminalWaveOutlook report={report} quote={waveQuote} setupSide={waveSide} onFit={()=>{setInspect(true);requestAnimationFrame(()=>{fitWave.current();ref.current?.scrollIntoView({block:"start"});});}}/>}
    {!terminal && pro && <><button onClick={()=>{setLayers(globalDefaultChartLayers(report));setChartView("setup");}}>{report.lang==="zh"?"入场视图":"Setup view"}</button><div className="global-chart-presets" role="group" aria-label={report.lang==="zh"?"图表视图":"Chart views"}><button aria-pressed={layers.studyScale==="context"} onClick={()=>setLayers(current=>({...current,studyScale:current.studyScale==="context"?"setup":"context"}))}>{report.lang==="zh"?"价值背景":"Value context"}</button><button onClick={()=>setLayers(globalDefaultChartLayers(report))}>{report.lang==="zh"?"恢复默认指标":"Reset studies"}</button><span>{report.lang==="zh"?"视图切换已保存的研究，保留平移和缩放。“恢复默认指标”只恢复指标选择。":"Views select saved studies while keeping your pan and zoom. Reset studies restores indicator choices."}</span></div><details className="global-study-options" open><summary>{report.lang==="zh"?"指标设置":"Indicator settings"}</summary><p className="global-control-hint">{report.lang==="zh"?"点按指标显示或隐藏；高亮表示已启用，灰色表示本报告不可用。开关只改变显示，已保存的 Entry、SL 和 TP 不变。":"Tap a study to show or hide it. Highlighted means enabled; dimmed means unavailable in this report. These controls change the display, keeping the saved Entry, SL and TP."}</p><div className="global-layer-controls">{controls.map(([key,label])=><button key={key} data-study-key={key} aria-pressed={Boolean(layers[key])} title={key==="channel"?globalChannelAvailability(report,"broad").reason:key==="localChannel"?globalChannelAvailability(report,"local").reason:undefined} disabled={key==="fibonacci"&&!fibAnchors||key==="ema"&&!report.indicators.ema?.some(e=>e.points.length)||key==="vwapBands"&&!report.indicators.vwap?.bands?.length||key==="range"&&!report.range&&!report.horizonContext?.zones.length&&!report.horizonContext?.ranges.length||key==="vwap"&&!report.indicators.vwap||key==="channel"&&!globalChannelAvailability(report,"broad").available||key==="localChannel"&&!globalChannelAvailability(report,"local").available||key==="channelMid"&&!report.indicators.channels?.length} onClick={()=>setLayers(current=>({...current,[key]:!current[key],...(key==="allSmas"?{sma:!current.allSmas}:{}),...(key==="vwapBands"&&!current.vwapBands?{vwap:true}:{})}))}>{label}</button>)}</div></details></>}
    <details className="global-chart-controls-help"><summary>{report.lang==="zh"?"视图控件说明":"View controls explained"}</summary><dl>
      {pro&&<><dt>{report.lang==="zh"?"入场视图":"Setup view"}</dt><dd>{report.lang==="zh"?"恢复本报告默认的趋势、价值与区间研究，选择入场导出视图，并保留实时图表的缩放。":"Restore the report’s default trend, value and range studies and choose the setup export view, keeping the live chart’s zoom."}</dd>
      <dt>{report.lang==="zh"?"价值背景":"Value context"}</dt><dd>{report.lang==="zh"?"自动价格比例纳入已启用价值研究的更完整范围。关闭时聚焦当前 K 线与计划附近；手动价格比例保持不变。":"Include the full extent of enabled saved value studies in automatic scaling. Turn off to focus near visible candles and the setup; a manual price scale stays in place."}</dd></>}
      <dt>{report.lang==="zh"?"结构视图":"Structure view"}</dt><dd>{report.lang==="zh"?"启用可用的通道、均线、回归、斐波那契和波浪研究，保持当前实时视窗。":"Enable available channels, moving averages, regression, Fibonacci and wave studies, keeping the current live viewport."}</dd>
      <dt>{report.lang==="zh"?"全部历史":"Full history"}</dt><dd>{report.lang==="zh"?"显示报告保存的全部 K 线并自动调整价格比例。在手机上同时打开 K 线检查视图。":"Fit every candle saved in this report and its automatic price scale. On phones this also opens candle inspection."}</dd>
    </dl></details>
    {!terminal&&pro&&!report.indicators.channels?.length&&<p className="global-meta">{globalChannelAvailability(report,"broad").reason}</p>}
    {pro&&layers.fibonacci&&fibAnchors&&<div className="global-fib-readings">{globalFibonacciDescription(report).map(line=><p key={line}>{line}</p>)}<button onClick={()=>{setChartView("fibonacci");fitFib.current();}}>{fibRange?(report.lang==="zh"?"适配全部斐波那契价位":"Fit Fibonacci range"):(report.lang==="zh"?"查看斐波那契锚点":"Show measured swing")}</button></div>}
    <div className="global-candle-inspector" data-candle-live={Boolean(candleDetail?.live)} aria-label="Selected candle details">
      <div><strong>{candleDetail?.live?"● LIVE · forming candle":"Selected completed candle"}</strong><time>{candleDetail?new Date(candleDetail.ts).toISOString().slice(0,16).replace("T"," ")+" UTC":"Hover or tap a candle"}</time></div>
      {candleDetail&&<dl>{(["open","high","low","close","volume"] as const).map(key=><div key={key}><dt>{key==="volume"?"Volume":key[0].toUpperCase()+key.slice(1)}</dt><dd>{key==="volume"?candleDetail[key].toLocaleString(undefined,{maximumFractionDigits:4})+" "+report.snapshot.instId.split("-")[0]:globalPrice(report,candleDetail[key])}</dd></div>)}<div><dt>Change</dt><dd>{((candleDetail.close/candleDetail.open-1)*100).toFixed(2)}%</dd></div></dl>}
      <small>Hover or tap to inspect a candle. The live candle updates with the current quote; indicators and confirmation use completed candles.</small>
    </div>
    <div className="global-chart-readout">{readout || `${report.snapshot.venue} · ${report.snapshot.priceCurrency} · ${globalFrameReference(report.snapshot.timeframe)}`} · {researchPlan?(report.lang==="zh"?"反弹做多 · 研究候选":"Recovery long · research candidate"):report.decisionVersion==="decision-v5"?(report.lang==="zh"?"交易计划 · Entry / SL / TP":"Trade plan · Entry / SL / TP"):(report.lang === "zh" ? "条件走势 · 时间仅为示意" : "Conditional moves · timing is schematic")}</div>
    <p className="global-timeframe-label"><strong>{report.lang === "zh" ? "主图" : "Primary chart"}: {globalTimeframeLabel(report.snapshot.timeframe, report.lang)}</strong>{report.terminalSetup?.primaryCloseAt&&!report.terminalSetup.retainedWeekly?<span data-terminal-primary-close={report.terminalSetup.primaryCloseAt}>{report.lang==="zh"?"计划使用已收盘主图 K 线":"Setup uses completed primary candles"}</span>:report.entryStudy&&<span>{report.lang==="zh"?"入场研究":"Entry study"}: {globalTimeframeLabel(report.entryStudy.timeframe,report.lang)} · {report.entryStudy.status==="available"?(report.lang==="zh"?"已完成 K 线":"completed candles"):(report.lang==="zh"?"不可用":"unavailable")}</span>}{pro && <span>{globalLabel("context", report.lang)}: {globalTimeframeLabel(report.context.timeframe ?? "—", report.lang)}</span>}</p>
    <p className="global-control-hint">{report.terminalSetup?.primaryCloseAt&&!report.terminalSetup.retainedWeekly?(report.lang==="zh"?"新计划根据主图收盘后的开高低收、成交量和市场结构计算。实时报价单独更新。":"New setups use price structure and completed open, high, low, close and volume on this timeframe. The live quote updates separately."):(report.lang==="zh"?"主图决定计划周期；入场研究用于检查入场反应；背景图用于对照更高周期。K 线、最新报价和快照时间分别显示在图表时钟中，均按 UTC 标记。":"The primary chart sets the setup horizon; the entry study checks the entry reaction; context compares the higher timeframe. Candle, latest-quote and snapshot times are shown separately in the chart clock, in UTC.")}</p>
    <div className="global-chart-quote-strip" data-chart-quote-kind={quote?.kind??"unavailable"} data-chart-quote-price={quote?.price} data-chart-quote-ts={quote?.ts}>
      <div><strong>{quote?(quote.kind==="current"?(report.lang==="zh"?"当前报价":"Current quote"):(report.lang==="zh"?"快照报价":"Snapshot quote")):(report.lang==="zh"?"当前报价不可用":"Current quote unavailable")}{quote?`: ${globalPrice(report,quote.price)} ${report.snapshot.priceCurrency}`:""}</strong>{quote&&<span>{new Date(quote.ts).toISOString().slice(0,19).replace("T"," ")} UTC{quote.source?` · ${quote.source}`:""}</span>}</div>
      <div data-chart-primary-close={report.candles.at(-1)!.close}><span>{report.lang==="zh"?"最后完整":"Last completed"} {globalFrameReference(report.snapshot.timeframe)} {report.lang==="zh"?"收盘":"close"}</span><strong>{globalPrice(report,report.candles.at(-1)!.close)} {report.snapshot.priceCurrency}</strong></div>
      {pro&&report.terminalSetup&&<div data-chart-vwap={latestVwap&&layers.vwap?latestVwap.value:undefined}><span>{globalFrameReference(report.snapshot.timeframe)} AVWAP</span><strong>{latestVwap?(layers.vwap?`${globalPrice(report,latestVwap.value)} ${report.snapshot.priceCurrency}`:"Hidden"):"Unavailable"}</strong><span>{latestVwap?(layers.vwap?globalVwapContextLine(report):"Enable Anchored VWAP in Indicator settings."):"The anchor or continuous completed candle history is unavailable."}</span></div>}
    </div>
    {pro&&layers.volumeProfile&&report.orderFlow&&<p className="global-chart-profile-coverage">{globalOrderFlowCoverageLabel(report)} · {report.lang==="zh"?"仅该成交窗口，不是主要周期的完整分布。":"These levels describe this execution window, not the full primary timeframe."}</p>}
    <div className={`global-mobile-overview ${inspect?"is-inspecting":""}`} dangerouslySetInnerHTML={{__html:overview}} />
    <div className="global-mobile-inspect"><button aria-pressed={inspect} onClick={()=>setInspect(!inspect)}>{inspect?(report.lang==="zh"?"显示完整走势":"Saved report map"):(report.lang==="zh"?"检查 K 线":"Inspect candles")}</button><small>{report.lang==="zh"?"原图可下载；详细视图支持滑动和缩放。":"Download the original PNG for full detail. Swipe and zoom in the detailed view."}</small></div>
    <div className={`global-chart-scroll ${inspect?"is-inspecting":""}`}><div className="global-chart-stage"><div ref={ref} style={{ height: chartHeight }} /><svg className="global-chart-overlay" style={{zIndex:5,width:overlay.width,height:overlay.height}} width={overlay.width} height={overlay.height} aria-label="Candles, saved setup indicators, range references, Entry, SL and TP" dangerouslySetInnerHTML={{ __html: overlay.svg }} />{terminalIndicators.some(item=>item.pane==="price")&&<div className="terminal-price-overlay-labels">{terminalIndicators.filter(item=>item.pane==="price").map(item=><span key={item.id} style={{color:item.color?paint(item.color):undefined}}>{item.title} / Publisher: {item.publisher??"PULSE"}</span>)}</div>}{paneGroups.map(group=>{const items=terminalIndicators.filter(item=>(item.group??item.id)===group&&item.pane!=="price");return <div key={group} ref={element=>{paneLabelRefs.current[group]=element;}} className="terminal-indicator-pane-label"><b>{items.map(item=>item.title).join(" / ")}</b><span>Publisher: {items[0]?.publisher??"PULSE"}</span></div>;})}{showRsi&&<span ref={rsiLabelRef} className="global-rsi-label">RSI14 · {report.indicators.rsi.points.at(-1)?.value.toFixed(2)??"—"}</span>}</div></div>
    {terminalIndicators.length>0&&<section className="terminal-chart-indicator-key" data-chart-pane-count={paneGroups.length} aria-label="Applied chart indicators"><strong>Price indicators / completed-candle time axis</strong><button type="button" onClick={()=>{setInspect(true);if(microMode)focusTerminalIndicators.current();else setMicroMode(true);ref.current?.scrollIntoView({block:"start"});}}>Fit indicator source window</button>{microMode&&<button type="button" onClick={()=>{setMicroMode(false);setChartView("setup");}}>Return to primary candles</button>}<p role="status">{microMode?"Indicator source inspection: original completed-candle timestamps. Return to primary candles for the full overview.":"Price studies use the selected timeframe’s completed candles. Execution studies appear below on their own labeled source time axis."}</p>{terminalIndicators.map(item=>{const plotted=indicatorPlots[item.id],latest=item.points.filter(point=>point.value!==undefined&&Number.isFinite(point.value)).at(-1);return <div key={item.id} data-chart-indicator={item.id} data-source-timeframe={item.timeframe??""} data-latest-value={latest?.value??""} data-plotted-points={plotted?.points??0} data-plotted-units={plotted?.units??""} data-plotted-from={plotted?.firstTs??""} data-plotted-to={plotted?.lastTs??""} data-condition={item.condition?.label??""}><div className="terminal-indicator-reading"><b>{item.title}</b><IndicatorRuntimeBadge calculation={item.calculation} compact/><small>{item.timeframe?.replace("utc","")} / Publisher: {item.publisher??"PULSE"} / {item.pane==="price"?"Price overlay":"Indicator pane"}</small><span>{indicatorReadings[item.id]??(latest?.value!==undefined?`Latest resolved: ${terminalPriceForIndicator(latest.value)} ${item.units}`:"No resolved values")}</span>{latest?.value===undefined&&<small className="terminal-warning">{item.reason??"This study needs more complete source bars."}</small>}{plotted?.points===1&&<small>One observed value in this view; inspect its source window for detail.</small>}{item.condition&&<small>{item.condition.label} / {item.points.filter(point=>point.signal&&!point.partial).length} complete-bar observations. Markers show newly observed condition episodes; repeated true bars do not add repeated labels.</small>}<small>{plotted?`${plotted.points} plotted values / ${plotted.units}`:"Preparing chart values"} / {item.status} coverage / {new Date(item.windowStart).toISOString().slice(0,16).replace("T"," ")} / {new Date(item.windowEnd).toISOString().slice(0,16).replace("T"," ")} UTC</small>{plotted?.firstTs!==undefined&&plotted.lastTs!==undefined&&<small>Plotted source times {new Date(plotted.firstTs).toISOString().slice(0,16).replace("T"," ")} / {new Date(plotted.lastTs).toISOString().slice(0,16).replace("T"," ")} UTC</small>}</div><TerminalIndicatorPreview study={item} appearance={appearance}/></div>;})}<p>{terminalIndicators.some(item=>item.priceContext?.points.length)&&<>The gold price line uses captured Spot execution-bucket closes on this same time axis. Primary candles keep their own timeframe. </>}These price studies use completed candles. Empty areas have no resolved source values.</p></section>}
    <GlobalChartClock report={report}/>
    <TerminalExecutionStudies studies={executionIndicators} applied={appliedExecution} instId={report.snapshot.instId} timeframe={report.snapshot.timeframe}/>
    <p className="global-sma-readings">{[...report.indicators.sma.filter(s=>layers.sma!==false&&(pro&&layers.allSmas?[21,55,89,144,233]:[55]).includes(s.period)).map(s=>`SMA${s.period} ${globalPrice(report,s.points.at(-1)?.value)}`),...globalSetupStudyReadings(report,layers).map(s=>`${s.name} ${globalPrice(report,s.value)}`)].join(" · ")}</p>{pro&&layers.vwap&&globalVwapContextLine(report)&&<p className="global-meta">{globalVwapContextLine(report)}</p>}{pro&&channelLines.map(line=><p key={line} className="global-meta">{line}</p>)}{pro&&<ContextChart report={report} setupSide={waveSide}/>}{!researchPlan&&report.entryStudy&&(!report.terminalSetup?.primaryCloseAt||report.terminalSetup.retainedWeekly)&&<div className="global-entry-detail" aria-label="Entry study candles" dangerouslySetInnerHTML={{__html:themeGlobalChartSvg(globalEntryStudySvg(report,660,selectedPathId)??"",appearance)}}/>}
    {pro&&(!terminal||layers.volumeProfile||layers.footprint)&&report.orderFlow&&globalOrderFlowLines(report).map(line=><p className="global-meta" key={line}>{line}</p>)}
    {flowStudy&&<div className="global-entry-detail global-footprint-detail" aria-label="Executed trade footprint" dangerouslySetInnerHTML={{__html:themeGlobalChartSvg(flowStudy.svg,appearance)}}/>}
    <details className="global-chart-help"><summary>{report.lang==="zh"?"如何阅读此图":"How to read this chart"}</summary>
      <p>{report.lang==="zh"?"先读买卖方向、证据及入场条件，再对照 Entry、SL、固定 Hard SL 与 TP 区间。绿色和红色用于区分 K 线、支撑阻力及目标风险区域；做空计划的绿色止盈也可位于入场下方。":"Read the side, evidence and entry condition first, then compare Entry, SL, fixed Hard SL and TP zones. Green and red distinguish candles, support/resistance and target/risk areas; a green target can be below entry in a short setup."}</p>
      <p>{report.lang==="zh"?"入场研究展示其标注周期的已完成 K 线。必须按计划要求形成新的反应和确认；过去触及价位、当前报价或确认收盘价，均不自动等于实际成交。":"The entry study shows completed candles on its labeled timeframe. Passive limits do not require another confirmation candle. Retest policies retain their stated price event. A level touch or quote does not establish a venue fill."}</p>
      <p>{report.lang==="zh"?"缩放与指标显示不会重新生成分析。PNG 导出使用所选视图和指标的完整报告图；TXT 保留完整文本。点击下载后，在预览窗口保存或分享。":"Zoom and study controls do not regenerate the analysis. PNG exports the full report map for the selected view and studies; TXT keeps the complete text. Choose Download, then Save or Share from the preview."}</p>
      <a href={terminal?"/docs#docs-trading-terminal":"/docs#docs-global-chart"}>{report.lang==="zh"?"图表控件、指标与计划完整指南":"Full guide: chart controls, indicators and setup reading"}</a>
    </details></>;
}
