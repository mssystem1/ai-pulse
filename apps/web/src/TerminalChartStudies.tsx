import {globalChannelAvailability, globalFibonacciAnchors, terminalFibonacciRange, type GlobalChartLayers, type GlobalReport} from "@pulse/domain";
import {terminalIndicatorVisible, type TerminalChartIndicator} from "./terminalIndicatorChart";

export function TerminalChartStudies({report,layers,studies,visibility,onLayers,onToggle,onReset}:{
  report:GlobalReport;
  layers:GlobalChartLayers;
  studies:readonly TerminalChartIndicator[];
  visibility:Readonly<Record<string,boolean>>;
  onLayers:(change:(value:GlobalChartLayers)=>GlobalChartLayers)=>void;
  onToggle:(study:TerminalChartIndicator)=>void;
  onReset:()=>void;
}){
  const zh=report.lang==="zh";
  const label=(english:string,chinese:string)=>zh?chinese:english;
  const broad=globalChannelAvailability(report,"broad"),recent=globalChannelAvailability(report,"local");
  const fibonacci=report.terminalSetup?terminalFibonacciRange(report):globalFibonacciAnchors(report);
  const hasChannel=Boolean(layers.channel&&broad.available||layers.localChannel&&recent.available);
  const available=(left:readonly {points:readonly unknown[]}[]|undefined)=>Boolean(left?.some(item=>item.points.length));
  const isEnabled=(value:GlobalChartLayers,key:keyof GlobalChartLayers)=>
    key==="studyScale"?value.studyScale==="context":key==="volume"||key==="rsi"?value[key]!==false:Boolean(value[key]);
  const change=(key:keyof GlobalChartLayers)=>onLayers(live=>{
    const enabled=!isEnabled(live,key);
    switch(key){
      case "channel": return {...live,channel:enabled,localChannel:false};
      case "localChannel": return {...live,localChannel:enabled,channel:false};
      case "vwap": return {...live,vwap:enabled,...(enabled?{}:{vwapBands:false})};
      case "vwapBands": return {...live,vwapBands:enabled,...(enabled?{vwap:true}:{})};
      case "allSmas": return {...live,allSmas:enabled,sma:enabled};
      case "studyScale": return {...live,studyScale:live.studyScale==="context"?"setup":"context"};
      default: return {...live,[key]:enabled};
    }
  });
  const toggle=(key:keyof GlobalChartLayers,name:string,hint:string,ready=true)=><button type="button" key={key} data-study-key={key}
    aria-pressed={ready&&isEnabled(layers,key)} disabled={!ready} onClick={()=>change(key)} title={hint}>{name}</button>;
  const visibilityHint=label("ATR price overlays start hidden. You can show each line independently.","ATR 价格叠加线默认隐藏，可分别开启。");

  return <section className="terminal-chart-studies" aria-label={label("Chart indicators","图表指标")}>
    <div className="global-layer-controls">
      {toggle("ema","EMA 12 / 25",label("Short-term trend on completed candles.","已收盘 K 线的短期趋势。"),available(report.indicators.ema))}
      {toggle("vwap",label("Anchored VWAP","锚定 VWAP"),label("Volume-weighted value since the labeled anchor.","自标注锚点起的成交量加权价格。"),Boolean(report.indicators.vwap?.points.length))}
      {toggle("volume",label("Candle volume","K 线成交量"),label("Traded volume per primary candle.","每根主周期 K 线的成交量。"),report.candles.some(candle=>candle.volume>0))}
      {toggle("rsi","RSI 14",label("Momentum from completed closes.","已收盘 K 线的价格动量。"),Boolean(report.indicators.rsi.points.length))}
      {toggle("waves",label("Wave hypotheses","波浪假设"),label("View the supported conditional path and its price references.","查看有依据的条件路径和参考价位。"))}
      <button type="button" onClick={onReset}>{label("Reset studies","恢复默认指标")}</button>
    </div>
    {studies.length>0&&<details className="global-study-options terminal-applied-studies">
      <summary>{label("Applied indicators","已应用指标")} <span>{studies.filter(study=>terminalIndicatorVisible(study,visibility)).length}/{studies.length} {label("visible","可见")}</span></summary>
      {studies.some(study=>study.atrOffset)&&<p className="global-control-hint">{visibilityHint}</p>}
      <div className="global-layer-controls">
        {studies.map(study=><button key={study.id} type="button" data-indicator-toggle={study.id} aria-pressed={terminalIndicatorVisible(study,visibility)}
          title={`${study.publisher??"PULSE"} · ${study.sourceKind==="executed-flow"?label("Execution pane","成交流面板"):study.pane==="price"?label("Price overlay","价格叠加线"):label("Indicator pane","指标面板")}`}
          onClick={()=>onToggle(study)}><span className="terminal-study-color" style={{backgroundColor:study.color}} aria-hidden="true"/>{study.title}</button>)}
      </div>
    </details>}
    <details className="global-study-options">
      <summary>{label("More chart studies","更多图表指标")}</summary>
      <div className="global-layer-controls">
        {toggle("range",label("Support and resistance","支撑与阻力"),label("Confirmed price structure on this timeframe.","当前周期的已确认价格结构。"),Boolean(report.range||report.horizonContext?.zones.length||report.horizonContext?.ranges.length))}
        {toggle("localChannel",label("Recent swing channel","近期摆动通道"),recent.reason||label("Fit to the last 64 primary candles.","取最近 64 根主周期 K 线。"),recent.available)}
        {toggle("channel",label("Wider trend channel","较宽趋势通道"),broad.reason||label("Fit to the last 180 primary candles.","取最近 180 根主周期 K 线。"),broad.available)}
        {toggle("channelMid",label("Channel midpoint","通道中线"),label("Halfway between the channel rails.","通道上下轨的中点。"),hasChannel)}
        {toggle("pivots",label("Confirmed pivots","已确认转折点"),label("Swing highs and lows confirmed by later candles.","由后续 K 线确认的摆动高点和低点。"),report.indicators.pivots.some(pivot=>pivot.confirmedAt!==null))}
        {toggle("fibonacci",label("Fibonacci levels","斐波那契价位"),label("Retracements and extensions from recent completed candles on this timeframe.","根据此周期近期已收盘K线计算回撤与扩展。"),Boolean(fibonacci))}
        {toggle("vwapBands",label("VWAP bands","VWAP 偏差带"),label("Dispersion around anchored VWAP.","锚定 VWAP 周围的离散度。"),Boolean(report.indicators.vwap?.bands?.length))}
        {toggle("allSmas","SMA 21/55/89/144/233",label("Longer trend averages.","更长周期的均线。"),available(report.indicators.sma))}
        {toggle("regression","Regression 120 ±2σ",label("Statistical fit over the saved candle window.","对已保存 K 线窗口做统计拟合。"),Boolean(report.indicators.regression?.mid.length))}
        {toggle("atr","ATR 14",label("Average true range on this timeframe.","本周期的平均真实波幅。"),Boolean(report.indicators.atr.points.length))}
        {toggle("volumeProfile",label("Volume profile","成交量分布"),label("Executed volume by price in the labeled capture window.","标注采集窗口内按价格分布的成交量。"),Boolean(report.orderFlow))}
        {toggle("footprint",label("Trade footprint","成交足迹"),label("Aggressor buys and sells on captured rows.","已采集价格档位的主动买卖。"),Boolean(report.orderFlow?.footprints.length))}
        {toggle("studyScale",label("Fit extended studies","缩放至全部已启用指标"),label("Include the full visible study range in automatic price scaling.","自动价格缩放包含当前全部可见指标范围。"))}
      </div>
      <p className="global-control-hint">{label("Both channels use this chart’s timeframe. The recent swing channel uses up to 64 candles to show the current swing corridor. The wider trend channel uses up to 180 candles to show the larger corridor. Each needs confirmed touches on both rails.","两个通道都使用当前图表周期。近期摆动通道最多分析 64 根 K 线，显示最近的摆动范围。较宽趋势通道最多分析 180 根 K 线，显示较大的趋势范围。两者均需要上下轨的已确认触及。")}</p>
    </details>
  </section>;
}
