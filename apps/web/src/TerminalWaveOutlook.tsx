import {useMemo} from "react";
import {globalFrameReference,globalPrice,globalWaveOutlook,type GlobalReport} from "@pulse/domain";

export function TerminalWaveOutlook({report,quote,onFit}:{report:GlobalReport;quote?:number;onFit:()=>void}){
  const outlook=useMemo(()=>globalWaveOutlook(report),[report]);
  if(!outlook)return null;
  const tr=(en:string,zh:string)=>report.lang==="zh"?zh:en;
  const frame=globalFrameReference(report.snapshot.timeframe);
  const price=(value:number)=>globalPrice(report,value);
  const direction=report.waveCount.direction==="up"?tr("Upward","向上"):tr("Downward","向下");
  const phase={
    "confirmed-swings":tr("Confirmed swings · wave count unclear","已确认摆动 · 数浪未明"),
    "candidate":tr(`Candidate wave ${report.waveCount.activeWave}`,`候选浪 ${report.waveCount.activeWave}`),
    "wave-two":tr(`${direction} impulse · testing for wave 3`,`${direction}推动浪 · 观察第 3 浪`),
    "post-c-recovery":tr("Post-C recovery candidate","C 浪后恢复候选"),
  }[outlook.phase];
  return <section className="terminal-wave-outlook" aria-label={tr("Wave hypotheses","波浪假设")} data-wave-outlook={report.snapshot.timeframe}>
    <div className="terminal-wave-heading"><div><strong>{tr("Wave hypotheses","波浪假设")} · {frame}</strong><small>{phase}</small></div>
      {outlook.anchors.length>0&&<button type="button" onClick={onFit}>{tr("Fit wave swings","查看波浪锚点")}</button>}</div>
    <div className="terminal-wave-paths">
      {outlook.paths.map(path=>{
        const up=path.direction==="up",trigger=price(path.trigger.price),objective=path.objective;
        const passed=objective!==undefined&&quote!==undefined&&(up?quote>=objective.price:quote<=objective.price);
        const condition=path.brokenAtClose?tr(`${frame} closed ${up?"above":"below"} ${trigger}`,`${frame} 已收于 ${trigger} ${up?"上方":"下方"}`):tr(`If ${frame} closes ${up?"above":"below"} ${trigger}`,`若 ${frame} 收于 ${trigger} ${up?"上方":"下方"}`);
        const prices=[outlook.close,path.trigger.price,...(objective?[objective.price]:[])];
        const high=Math.max(...prices),low=Math.min(...prices);
        const y=(value:number)=>high>low?7+34*(high-value)/(high-low):24;
        return <div key={path.direction} data-wave-path={path.direction} data-wave-trigger={path.trigger.price} data-wave-objective={objective?.price} data-wave-past-quote={passed}>
          <b>{up?tr("Upside","向上"):tr("Downside","向下")}</b><span>{condition}</span>
          {objective&&<svg className="terminal-wave-direction" viewBox="0 0 176 48" role="img" aria-label={tr("Conditional path from the completed close through the trigger to the reference","由已收盘价经过触发位到参考位的条件路径")}>
            <path d={path.brokenAtClose?`M 12 ${y(outlook.close)} L 164 ${y(objective.price)}`:`M 12 ${y(outlook.close)} L 83 ${y(path.trigger.price)} L 164 ${y(objective.price)}`} fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray="4 4"/>
            <circle cx="12" cy={y(outlook.close)} r="3" fill="currentColor"/>
            {!path.brokenAtClose&&<circle cx="83" cy={y(path.trigger.price)} r="3" fill="var(--card)" stroke="currentColor"/>}
            <path d={`M 157 ${y(objective.price)-2} L 164 ${y(objective.price)} L 162 ${y(objective.price)+(up?6:-6)}`} fill="none" stroke="currentColor" strokeWidth="1.6"/>
          </svg>}
          {objective?<span className="terminal-wave-conditional">{up?"↗":"↘"} {passed?tr("Reference","参考位"):tr("Next reference","下一参考位")} <strong>{price(objective.price)}</strong> <small>{objective.basis==="wave-extension"?tr("1.618 × wave 1","第 1 浪的 1.618 倍"):tr("Confirmed swing","已确认摆动")}</small></span>:<small>{tr("No farther confirmed reference in the saved history.","已保存历史中无更远的已确认参考位。")}</small>}
          {passed&&<small>{tr("The latest quote is already at or beyond this level.","最新报价已达到或越过此价位。")}</small>}
        </div>;
      })}
    </div>
    {(outlook.invalidation||outlook.volumeRatio!==null)&&<p className="global-control-hint">
      {outlook.invalidation&&<span>{outlook.phase==="post-c-recovery"?tr("Recovery invalidation","恢复失效位"):tr("Count invalidation","数浪失效位")} <strong>{price(outlook.invalidation.price)}</strong>. </span>}
      {outlook.volumeRatio!==null&&<span>{tr(`Last completed candle volume ${outlook.volumeRatio.toFixed(2)}× the prior 20-candle average`,`最后已收盘 K 线成交量为前 20 根均量的 ${outlook.volumeRatio.toFixed(2)} 倍`)}{outlook.rangeRatio!==null?tr(` · price range ${outlook.rangeRatio.toFixed(2)}× average`,` · 价格区间为均值的 ${outlook.rangeRatio.toFixed(2)} 倍`):""}{outlook.closePosition!==null?tr(` · closed ${Math.round(outlook.closePosition*100)}% up its high–low range`,` · 收盘位于高低区间自下而上 ${Math.round(outlook.closePosition*100)}%`):""}.</span>}
    </p>}
  </section>;
}
