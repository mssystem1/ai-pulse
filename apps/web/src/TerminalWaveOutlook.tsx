import {useMemo} from "react";
import {globalFrameReference,globalPrice,globalWaveOutlook,type GlobalReport} from "@pulse/domain";

export function TerminalWaveOutlook({report,quote,onFit}:{report:GlobalReport;quote?:number;onFit:()=>void}){
  const outlook=useMemo(()=>globalWaveOutlook(report,quote),[report,quote]);
  if(!outlook)return null;
  const tr=(en:string,zh:string)=>report.lang==="zh"?zh:en;
  const frame=globalFrameReference(report.snapshot.timeframe);
  const price=(value:number)=>globalPrice(report,value);
  const direction=report.waveCount.direction==="up"?tr("Upward","向上"):tr("Downward","向下");
  const {lead,reclaim}=outlook;
  const phase=lead?.basis==="held-reclaim"&&reclaim?tr(`Completed swing reclaim at ${price(reclaim.level)}`,`已收盘确认收复摆动位 ${price(reclaim.level)}`):lead?.basis==="structure"&&!outlook.supportsCount
    ?tr("Completed price structure","已收盘价格结构")
    :{
    "confirmed-swings":tr("Confirmed swings · wave count unclear","已确认摆动 · 数浪未明"),
    "candidate":tr(`Candidate wave ${report.waveCount.activeWave}`,`候选浪 ${report.waveCount.activeWave}`),
    "wave-two":tr(`${direction} impulse · testing for wave 3`,`${direction}推动浪 · 观察第 3 浪`),
    "post-c-recovery":tr("Post-C recovery candidate","C 浪后恢复候选"),
  }[outlook.supportsCount?outlook.phase:"confirmed-swings"];
  const labels={
    "confirmed-swing":tr("Confirmed swing","已确认摆动"),
    "structure-zone":tr("Support or resistance zone","支撑或阻力区间"),
    "observed-extreme":tr("Observed extreme","已观察极值"),
    "wave-extension":tr("1.618 × wave 1","第 1 浪的 1.618 倍"),
    "range-height":tr("Consolidation-height projection","整理区间高度投影"),
    "equal-legs":tr("Equal-leg measured move","等幅测量走势"),
  };
  return <section className="terminal-wave-outlook" aria-label={tr("Wave hypotheses","波浪假设")} data-wave-outlook={report.snapshot.timeframe}>
    <div className="terminal-wave-heading"><div><strong>{tr("Wave hypotheses","波浪假设")} · {frame}</strong><small>{phase}</small></div>
      {lead&&(outlook.pattern||reclaim||outlook.supportsCount||lead.path.objectives.length>0)&&<button type="button" onClick={onFit}>{tr("Show on chart","在图表中查看")}</button>}</div>
    {outlook.pattern&&<small>{tr(`Converging range from four confirmed swings. Breakout candle closed at ${price(outlook.pattern.breakout.close)}.`,`收敛区间由四个已确认的摆动位形成。突破 K 线收于 ${price(outlook.pattern.breakout.close)}。`)}</small>}
    <div className="terminal-wave-paths">
      {lead?[lead.path].map(path=>{
        const up=path.direction==="up",trigger=price(path.trigger.price);
        const condition=path.brokenAtClose?tr(`${frame} closed ${up?"above":"below"} ${trigger}`,`${frame} 已收于 ${trigger} ${up?"上方":"下方"}`):tr(`If ${frame} closes ${up?"above":"below"} ${trigger}`,`若 ${frame} 收于 ${trigger} ${up?"上方":"下方"}`);
        const reference=(objective:typeof path.objectives[number],passed:boolean)=>{
          const source=objective.measure?.anchors.map(a=>price(a.price)).join(" → ")??new Date(objective.ts).toISOString().slice(0,10);
          return <li key={objective.price} data-wave-objective={objective.price} data-wave-past-quote={passed}>
            <strong>{objective.zone?`${price(objective.zone.lower)}–${price(objective.zone.upper)}`:price(objective.price)}</strong> <small>{labels[objective.basis]} · {source}</small>
          </li>;
        };
        return <div key={path.direction} data-wave-path={path.direction} data-wave-trigger={path.trigger.price}>
          <b>{up?tr("Upside","向上"):tr("Downside","向下")}</b><span>{condition}</span>
          {path.crossedByQuote&&!path.brokenAtClose&&<small>{tr(`The live quote crossed the trigger. The last completed ${frame} close was ${price(outlook.close)}.`,`实时报价已越过触发位，最近一根已收盘 ${frame} 收于 ${price(outlook.close)}。`)}</small>}
          {path.objectives.length>0?<ol className="terminal-wave-objectives">{path.objectives.map(objective=>reference(objective,false))}</ol>:<small>{tr("No farther reference supported by the completed candles.","已收盘 K 线未提供更远的参考位。")}</small>}
          {path.passedObjectives.length>0&&<details><summary>{tr("Earlier references passed by the latest quote","最新报价已越过的参考位")}</summary>
            <ul className="terminal-wave-objectives">{path.passedObjectives.map(objective=>reference(objective,true))}</ul>
          </details>}
        </div>;
      }):<small>{tr("Completed candles do not support a directional projection yet.","已收盘 K 线暂不支持单方向投影。")}</small>}
    </div>
    {lead&&lead.path.objectives.length>0&&<small className="global-control-hint">{tr("The dashed line shows the order of price references. Horizontal spacing is illustrative.","虚线表示价格参考位的顺序，水平间距为示意。")}</small>}
    {(lead?.invalidation||outlook.volumeRatio!==null||outlook.rsi!==null)&&<p className="global-control-hint">
      {lead?.invalidation&&<span>{tr("Hypothesis invalidation","波浪假设失效位")} <strong>{price(lead.invalidation.price)}</strong>. </span>}
      {outlook.rsi!==null&&(outlook.rsi<30||outlook.priorRsi!==null&&outlook.priorRsi<30)&&<span>{tr(`Completed-candle RSI14 ${outlook.rsi.toFixed(2)}.`,`已收盘 RSI14 为 ${outlook.rsi.toFixed(2)}。`)} </span>}
      {outlook.volumeRatio!==null&&<span>{tr(`Last completed candle volume ${outlook.volumeRatio.toFixed(2)}× the prior 20-candle average`,`最后已收盘 K 线成交量为前 20 根均量的 ${outlook.volumeRatio.toFixed(2)} 倍`)}{outlook.rangeRatio!==null?tr(` · price range ${outlook.rangeRatio.toFixed(2)}× average`,` · 价格区间为均值的 ${outlook.rangeRatio.toFixed(2)} 倍`):""}{outlook.closePosition!==null?tr(` · closed ${Math.round(outlook.closePosition*100)}% up its high–low range`,` · 收盘位于高低区间自下而上 ${Math.round(outlook.closePosition*100)}%`):""}.</span>}
    </p>}
  </section>;
}
