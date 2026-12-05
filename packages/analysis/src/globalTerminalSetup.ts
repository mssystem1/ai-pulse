import {candleCloseTime,type GlobalReport} from "@pulse/schemas";
import {globalSetupAdmission,globalWaveOutlook} from "@pulse/domain";

type Side="long"|"short";
type Setup=NonNullable<GlobalReport["terminalSetup"]>;
const contextFrames:Record<string,string[]>={"15m":["1H","4H"],"1H":["4H","1Dutc"],"4H":["1Dutc","1Wutc"],"1Dutc":["1Wutc"]};
const label=(frame:string)=>frame.replace(/utc$/,"");
export const terminalEntryDistanceReason="The available entry is more than 1.5 primary ATR from the latest price.";
export const terminalMissingPrimaryReason="The latest primary candle is missing from the market feed.";

/** Direction is determined before pricing. Mixed structure still has a
 * directional backdrop when price and the higher-frame trend agree. */
export function terminalSetupContext(report:GlobalReport,primaryCloseAt:number|null=null):Setup{
  const tf=report.snapshot.timeframe,frames=contextFrames[tf];
  const setup:Setup={version:"terminal-single-v1",bias:"neutral",reason:primaryCloseAt===null?"The weekly setup uses weekly structure and its daily entry study.":`New setups use the completed ${label(tf)} candle and structure.`,...(primaryCloseAt===null?{}:{primaryCloseAt})};
  if(tf==="1Dutc"&&primaryCloseAt!==null){
    const selection=report.setupSelection;
    const bias=selection?.assessment==="long"||selection?.assessment==="short"?selection.assessment:selection?.side==="long"||selection?.side==="short"?selection.side:"neutral";
    const outlook=globalWaveOutlook(report);
    const volume=outlook?.volumeRatio,range=outlook?.rangeRatio,position=outlook?.closePosition;
    const participation=volume!=null&&range!=null&&position!=null?` The daily candle traded ${volume.toFixed(2)}× average volume, ranged ${range.toFixed(2)}× average, and closed ${Math.round(position*100)}% up its range.`:"";
    return {...setup,bias,contextUse:"advisory",reason:`Daily setup selection uses completed daily structure, momentum and reactions.${participation} Weekly trend is shown for context.`};
  }
  if(!frames)return setup;
  const contexts=frames.flatMap(frame=>{
    const h=report.hierarchy?.find(row=>row.timeframe===frame&&row.status==="available");
    if(!h||h.price===null||h.sma55===null||h.smaChange===null)return [];
    const side:Side|null=h.price<h.sma55&&h.smaChange<0?"short":h.price>h.sma55&&h.smaChange>0?"long":null;
    return [{frame,side,reading:side?(side==="long"?"rising":"falling")+" SMA55 and price on the same side":"mixed trend"}];
  });
  if(!contexts.some(c=>c.frame===frames[0])){
    return {...setup,reason:`${label(frames[0])} context is unavailable.`,rejection:"A fresh completed higher-timeframe reading is required."};
  }
  const backdrop=contexts.map(c=>`${label(c.frame)} ${c.reading}`).join("; ");
  const directional=contexts.filter(c=>c.side!==null);
  const primary=report.setupSelection?.assessment;
  if(primary==="long"||primary==="short"){
    const [previous,last]=report.candles.slice(-2),sign=primary==="long"?1:-1;
    const slow=report.indicators.ema?.find(e=>e.period===25)?.points.at(-1)?.value;
    const rsi=report.indicators.rsi.points.at(-1)?.value;
    const pivots=report.indicators.pivots.filter(a=>a.kind===(primary==="long"?"high":"low")&&a.confirmedAt!==null&&previous&&(candleCloseTime(a.confirmedAt,tf)??Infinity)<=previous.ts).slice(-2);
    const volumeRatio=report.indicators.volumeRatio;
    // A reversal against higher context needs follow-through in the primary
    // candle and at least ordinary participation. Retests have their own rules.
    const followThrough=Boolean(last&&previous&&sign*(last.close-last.open)>0&&sign*(last.close/previous.close-1)>0&&volumeRatio!==null&&volumeRatio>=1);
    if(previous&&last&&pivots.length===2&&slow!==undefined&&rsi!==undefined&&sign*(last.close-slow)>0&&sign*(rsi-50)>0&&pivots.every(p=>sign*(previous.close-p.price)>0&&sign*(last.close-p.price)>0)&&(primaryCloseAt===null||followThrough)){
      const participation=primaryCloseAt===null?"":` Volume was ${volumeRatio!.toFixed(2)}× the previous 20 bars.`;
      return {...setup,bias:primary,reason:`${label(tf)} held beyond two confirmed swing levels and agrees with EMA25 and RSI14.${participation} Higher context: ${backdrop}.`};
    }
  }
  const side=directional[0]?.side;
  if(side&&directional.some(c=>c.side!==side))return {...setup,reason:`${backdrop}.`,rejection:"Higher timeframes disagree and the primary chart has no confirmed structural reversal."};
  return {...setup,bias:side??"neutral",reason:`${backdrop}. ${side?`Only ${side} entries qualify until the primary chart confirms a reversal.`:"An entry needs a completed reaction at a supported level."}`};
}

export function terminalSetupDirection(report:GlobalReport):Side|undefined{
  const bias=report.terminalSetup?.bias;
  return bias==="long"||bias==="short"?bias:undefined;
}

export function terminalSetupBlocker(report:GlobalReport):string|undefined{
  const setup=report.terminalSetup;
  if(!setup)return;
  if(setup.rejection)return setup.rejection;
  const lowerFrame=Boolean(contextFrames[report.snapshot.timeframe]);
  const plan=report.discretionaryPlan,canonical=report.tradePlan,side=terminalSetupDirection(report);
  const confirmed=canonical?.state==="confirmed"&&(!side||canonical.side===side);
  if(!plan&&!confirmed)return "No supported entry and protection were found in the selected direction.";
  if(lowerFrame&&plan){
    const atr=report.indicators.atr.points.at(-1)?.value,cutoff=Date.parse(report.snapshot.observedAt);
    const quote=report.currentMarket?.quote;
    const recent=report.currentMarket?.frames.flatMap(f=>{
      const candle=f.candles.at(-1),at=candle&&candleCloseTime(candle.ts,f.timeframe);
      return candle&&at?[{price:candle.close,at}]:[];
    }).sort((a,b)=>b.at-a.at)[0];
    const completed=recent&&recent.at>=plan.reference.completedAt?recent.price:plan.reference.price;
    const price=quote&&quote.ts<=cutoff&&quote.ts>=cutoff-60_000?quote.price:completed;
    if(atr!==undefined&&Math.abs(plan.entry-price)>1.5*atr)return terminalEntryDistanceReason;
    if(plan.targets.every(t=>t.basis==="measured_projection"))return "No sourced target was available beyond the entry.";
  }
  const admission=globalSetupAdmission(report);
  return admission.geometryEligible?undefined:admission.reasons[0]??"The entry and protection did not qualify.";
}

export function finishTerminalSetup(report:GlobalReport){
  const setup=report.terminalSetup,rejection=terminalSetupBlocker(report);
  if(!setup)return;
  if(report.snapshot.timeframe==="1Wutc"&&report.discretionaryPlan)setup.bias=report.discretionaryPlan.side;
  if(!rejection)return;
  const canonical=report.tradePlan;
  setup.rejection=rejection===terminalEntryDistanceReason&&setup.primaryCloseAt!==undefined
    ?`The candidate entry is more than 1.5 ATR from the completed ${label(report.snapshot.timeframe)} close. No nearer retest passed the entry and payoff checks.`
    :rejection;
  delete report.discretionaryPlan;
  delete report.strategyMix;
  if(canonical&&canonical.side!=="none")report.tradePlan={side:"none",pathId:null,state:"none",condition:"close_retest",triggerLevelId:null,invalidationLevelId:null,targetIds:[],referenceEntry:null,referenceStop:null,grossRewardRisk:null,stopBufferAtr:canonical.stopBufferAtr,confirmationTs:null,retestTs:null,blockers:["levels"],method:canonical.method,entryTimeframe:canonical.entryTimeframe};
}
