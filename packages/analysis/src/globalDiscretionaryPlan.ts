import {globalContextRelation,globalContextRequired,globalSetupAdmission,globalWaveOutlook,terminalRecoveryEvidence,type TerminalRecoveryCandidate} from "@pulse/domain";
import type {GlobalExecutionSettings} from "./globalExecutionPolicy.js";
import {applyGlobalStrategyMix,globalStrategyMixObjectives} from "./globalStrategyMix.js";
import {candleCloseTime,candleLevelTouchedAfter,globalPrimaryTargetFirstContact,globalCanonicalStructuralTargets,globalPrimaryStructuralObstacles,GlobalReportSchema,heldSwingReclaim,type GlobalReport} from "@pulse/schemas";
import {globalTwoSidedStructureChoices,selectGlobalSetupContext} from "./globalSetupContext.js";
import {applyGlobalPriceZones} from "./globalPriceZones.js";
import {globalEntryStudyObstacles,globalRouteObstacles} from "./globalRouteObstacles.js";
import {globalEntryReactions,type GlobalEntryReaction} from "./globalEntryReaction.js";
import {terminalEntryDistanceReason,terminalMissingPrimaryReason,terminalSetupBlocker,terminalSetupDirection} from "./globalTerminalSetup.js";

type Choice=Pick<NonNullable<GlobalReport["discretionaryPlan"]>,"side"|"family"|"entryBasis"|"evidence"|"entryReaction">;
const reactionChoice=(r:GlobalEntryReaction):Choice=>({side:r.side,family:"level_retest",entryBasis:{kind:"entry_reaction",timeframe:r.timeframe,knownAt:r.knownAt,price:r.entry},entryReaction:{version:"entry-reaction-v1",kind:r.kind,timeframe:r.timeframe,anchorTs:r.anchorTs,previousTs:r.previousTs,knownAt:r.knownAt,atrTs:r.atr.ts,atrKnownAt:r.atr.knownAt,atrValue:r.atr.value,expiresAt:r.expiresAt,...(r.level?{level:r.level}:{})}});

export function applyTerminalDiscretionaryPlan(report:GlobalReport,settings?:Partial<GlobalExecutionSettings>){
  if(applyRecoveryPullback(report,settings))return;
  if(applyHeldReclaimPlan(report,settings))return;
  applyGlobalDiscretionaryPlan(report,settings);
  if(!report.terminalSetup||report.terminalSetup.rejection||(report.snapshot.timeframe==="1Wutc"&&report.terminalSetup.primaryCloseAt===undefined))return;
  const blocker=terminalSetupBlocker(report);
  if(!blocker)return;
  const side=terminalSetupDirection(report)??report.discretionaryPlan?.side;
  if(!side)return;
  const reactions=globalEntryReactions(report,blocker===terminalEntryDistanceReason).filter(reaction=>reaction.side===side);
  const priorDay=reactions.find(reaction=>reaction.level?.reference==="previous-candle");
  const ordered=priorDay?[priorDay,...reactions.filter(reaction=>reaction!==priorDay)]:reactions;
  const evaluated=new Set<GlobalEntryReaction["kind"]>();
  for(const reaction of ordered){
    if(reaction!==priorDay&&evaluated.has(reaction.kind))continue;
    if(reaction!==priorDay)evaluated.add(reaction.kind);
    const candidate=structuredClone(report);
    applyGlobalDiscretionaryPlan(candidate,settings,true,reactionChoice(reaction));
    if(candidate.discretionaryPlan?.executionPolicy?.id!=="entry-reaction-passive-v1"||terminalSetupBlocker(candidate))continue;
    report.discretionaryPlan=candidate.discretionaryPlan;
    report.strategyMix=candidate.strategyMix;
    return;
  }
}

/** A source-validated candidate for research. It does not enter the live setup ledger. */
export function terminalParticipationReclaim(report: GlobalReport): TerminalRecoveryCandidate | undefined {
  const setup = report.terminalSetup;
  if (setup?.primaryCloseAt === undefined || setup.rejection === terminalMissingPrimaryReason ||
    !["1Dutc","1Wutc"].includes(report.snapshot.timeframe)) return;
  const timeframe = report.snapshot.timeframe;
  const observedAt = new Date(setup.primaryCloseAt).toISOString();
  const candidate: GlobalReport = {
    ...report,snapshot:{...report.snapshot,observedAt},currentMarket:undefined,orderFlow:undefined,scenario:undefined,
    hierarchy:report.hierarchy?.filter(row=>row.timeframe===timeframe).map(row=>({...row,observedAt})),
    terminalSetup:{...setup,bias:"long",contextUse:"advisory",rejection:undefined},
    entryStudy:{timeframe,source:report.snapshot.source,observedAt,status:"available",candles:report.candles,pivots:report.indicators.pivots,atr:report.indicators.atr.points},
  };
  const reaction = globalEntryReactions(candidate,false,true).find(event => event.kind === "participation_reclaim" && event.knownAt === setup.primaryCloseAt);
  if (!reaction?.level) return;
  applyGlobalDiscretionaryPlan(candidate,{},true,reactionChoice(reaction));
  const plan = candidate.discretionaryPlan;
  if (!plan?.priceZones || !plan.executionPolicy || terminalSetupBlocker(candidate) || !GlobalReportSchema.safeParse(candidate).success) return;
  const admission = globalSetupAdmission(candidate);
  return {
    plan, support:reaction.level.price, establishedAt:reaction.knownAt, firstTargetR:admission.targetRewardRisk,
    volumeRatio:report.indicators.volumeRatio,
  };
}

/** Produce a short list of independently qualified plans from the primary
 * close for the planner and its advisory review. */
export function terminalSetupCandidates(report:GlobalReport){
  const setup=report.terminalSetup,primaryCloseAt=setup?.primaryCloseAt;
  if(!setup||primaryCloseAt===undefined||report.scenario?.state==="entry_observed")return [];
  const candidates:GlobalReport[]=[];
  const add=(candidate:GlobalReport)=>{
    const plan=candidate.discretionaryPlan;
    if(!plan||!globalSetupAdmission(candidate).geometryEligible||!GlobalReportSchema.safeParse(candidate).success)return false;
    if(!plan.executionPolicy||plan.executionPolicy.expiresAt<=Date.parse(candidate.snapshot.observedAt))return false;
    if(globalContextRequired(candidate)&&["opposing","unavailable"].includes(globalContextRelation(candidate,plan.side)))return false;
    if(candidates.some(c=>c.discretionaryPlan?.side===plan.side&&c.discretionaryPlan.entry===plan.entry))return false;
    candidates.push(candidate);
    return true;
  };
  add(report);
  if(setup.rejection===terminalMissingPrimaryReason)return candidates;
  const close=new Date(primaryCloseAt).toISOString(),frame=report.snapshot.timeframe;
  const primary:GlobalReport={...report,snapshot:{...report.snapshot,observedAt:close},
    entryStudy:{timeframe:frame,source:report.snapshot.source,observedAt:close,status:"available",candles:report.candles,pivots:report.indicators.pivots,atr:report.indicators.atr.points},
    currentMarket:undefined,orderFlow:undefined,scenario:undefined};
  for(const side of ["long","short"] as const){
    if(setup.contextUse!=="advisory"&&terminalSetupDirection(report)&&terminalSetupDirection(report)!==side)continue;
    const reactions = globalEntryReactions(primary).filter(r => r.side === side);
    const latest = reactions[0]?.knownAt;
    for(const reaction of reactions.filter(r=>r.knownAt===latest)){
      const candidate={...primary,terminalSetup:{...setup,bias:side,rejection:undefined,reason:`Completed ${frame.replace("utc","")} price reaction at a sourced level.`}};
      applyGlobalDiscretionaryPlan(candidate,{},true,reactionChoice(reaction));
      if(terminalSetupBlocker(candidate))continue;
      Object.assign(candidate,{snapshot:report.snapshot,entryStudy:report.entryStudy,currentMarket:report.currentMarket,orderFlow:report.orderFlow});
      if(!terminalSetupBlocker(candidate)&&add(candidate))break;
    }
  }
  return candidates;
}

function applyRecoveryPullback(report:GlobalReport,settings?:Partial<GlobalExecutionSettings>){
  const setup=report.terminalSetup;
  if(setup?.primaryCloseAt===undefined||setup.rejection===terminalMissingPrimaryReason)return false;
  const {reclaim}=terminalRecoveryEvidence(report);
  if(!reclaim)return false;
  for(const reaction of globalEntryReactions(report)){
    if(reaction.side!=="long"||reaction.kind!=="completed_rejection"||reaction.knownAt<=reclaim.knownAt||reaction.stop<=reclaim.level)continue;
    const candidate=structuredClone(report);
    candidate.terminalSetup={...setup,bias:"long",contextUse:"advisory",rejection:undefined,reason:`Price held its reclaim of ${reclaim.level} and completed a higher-low pullback. The long uses the newer pullback's entry, wick protection and nearest resistance.`};
    applyGlobalDiscretionaryPlan(candidate,settings,true,reactionChoice(reaction));
    if(!candidate.discretionaryPlan||terminalSetupBlocker(candidate))continue;
    report.terminalSetup=candidate.terminalSetup;
    report.discretionaryPlan=candidate.discretionaryPlan;
    report.strategyMix=candidate.strategyMix;
    report.setupPolicyVersion=candidate.setupPolicyVersion;
    return true;
  }
  return false;
}

function applyHeldReclaimPlan(report:GlobalReport,settings?:Partial<GlobalExecutionSettings>){
  const setup=report.terminalSetup,frame=report.snapshot.timeframe;
  if(setup?.primaryCloseAt===undefined||setup.rejection===terminalMissingPrimaryReason||!["15m","1H","4H","1Dutc","1Wutc"].includes(frame))return false;
  const reclaim=heldSwingReclaim(report.indicators.pivots,report.candles,frame);
  if(!reclaim)return false;
  const before=report.indicators.rsi.points.find(p=>p.ts===reclaim.testTs)?.value;
  const after=report.indicators.rsi.points.find(p=>p.ts===reclaim.confirmationTs)?.value;
  const side=reclaim.direction==="up"?"long":"short";
  if(before===undefined||after===undefined||(side==="long"?before>=30||after<30:before<=70||after>70))return false;
  report.terminalSetup={...setup,bias:side,contextUse:"advisory",rejection:undefined,reason:`${frame.replace("utc","")} held a swing reclaim at ${reclaim.level} and RSI14 moved from ${before.toFixed(2)} to ${after.toFixed(2)}. This is a tactical ${side} setup. Higher-timeframe trend remains visible for context.`};
  applyGlobalDiscretionaryPlan(report,settings,true,{
    side,family:"breakout_retest",
    entryBasis:{kind:"reclaimed_level",timeframe:frame,price:reclaim.level,knownAt:reclaim.levelKnownAt},
    evidence:{kind:"held_reclaim",timeframe:frame,level:reclaim.level,testTs:reclaim.testTs,completedAt:reclaim.knownAt,extreme:reclaim.protection},
  });
  return true;
}

/** A complete conditional scenario when an observed signal is not established.
 * It does not change the canonical signal, history or execution permission. */
export function applyGlobalDiscretionaryPlan(report:GlobalReport,settings:Partial<GlobalExecutionSettings>={},coreOnly=false,forcedChoice?:Choice){
  if(report.decisionVersion!=="decision-v5"||report.strategy?.targetPolicy!=="active-zones-v1")return;
  const legacySourceSelection=settings.sourceSelection==="legacy-v4";
  report.setupPolicyVersion=legacySourceSelection?"source-limits-v4":"source-limits-v5";
  delete report.discretionaryPlan;
  delete report.scenario;
  delete report.alternatePlan;
  delete report.alternatePlanReason;
  if(report.terminalSetup?.rejection)return;
  const terminalDirection=terminalSetupDirection(report);
  const single=Boolean(report.terminalSetup);
  const directional=single&&report.snapshot.timeframe!=="1Wutc";
  const canonical=report.tradePlan;
  if(!report.terminalSetup?.targetBandsRequired&&!forcedChoice&&canonical?.state==="confirmed"&&canonical.referenceEntry&&canonical.referenceStop!==null&&(!terminalDirection||terminalDirection===canonical.side))return;
  const study=report.entryStudy?.status==="available"?report.entryStudy:null,bars=study?.candles??report.candles,timeframe=study?.timeframe??report.snapshot.timeframe,last=bars.at(-1),prior=bars.at(-2);
  const primaryLast=report.candles.at(-1),primaryTimeframe=report.snapshot.timeframe;
  const strictExecutionFrame=!legacySourceSelection&&(report.terminalSetup?.primaryCloseAt!==undefined||["1Dutc","1D","1Wutc","1W"].includes(primaryTimeframe));
  if(!last||!prior||!primaryLast)return;
  const completedAt=candleCloseTime(last.ts,timeframe),cutoff=Date.parse(report.snapshot.observedAt);
  const primaryClosed=candleCloseTime(primaryLast.ts,primaryTimeframe);
  if(completedAt===null||completedAt>cutoff||primaryClosed===null||primaryClosed>cutoff)return;
  const lower=report.entryStudy?.source===report.snapshot.source?report.entryStudy:null,lowerLast=lower?.candles.at(-1),lowerClosed=lowerLast?candleCloseTime(lowerLast.ts,lower!.timeframe):null;
  const reference=!strictExecutionFrame&&lowerLast&&lowerClosed!==null&&lowerClosed>=completedAt&&lowerClosed<=cutoff?{timeframe:lower!.timeframe,candleTs:lowerLast.ts,completedAt:lowerClosed,price:lowerLast.close}:{timeframe,candleTs:last.ts,completedAt,price:last.close};
  let entry=last.close;
  const atr=(study?.atr??report.indicators.atr.points).at(-1)?.value??Math.max(last.high-last.low,entry*.001),tick=10**-report.snapshot.pricePrecision;
  const round=(p:number)=>Number(p.toPrecision(12));
  const sources=[{bars,pivots:study?.pivots??report.indicators.pivots,timeframe},...(study&&timeframe!==primaryTimeframe?[{bars:report.candles,pivots:report.indicators.pivots,timeframe:primaryTimeframe}]:[])];
  const known=sources.flatMap(source=>source.pivots.flatMap(a=>{
    const knownAt=a.confirmedAt===null?null:candleCloseTime(a.confirmedAt,source.timeframe);
    if(knownAt===null||knownAt>cutoff||source.bars.some(c=>c.ts>=knownAt&&(a.kind==="high"?c.close>a.price:c.close<a.price)))return [];
    return [{price:a.price,anchorTs:a.ts,knownAt,timeframe:source.timeframe,kind:a.kind,basis:"confirmed_swing" as const}];
  }));
  const primaryAtr=report.indicators.atr.points.at(-1)?.value??atr;
  const coreChoice=forcedChoice??selectGlobalSetupContext(report,{bars,timeframe,completedAt,primaryClosed,primaryAtr,cutoff,strictExecutionFrame,terminalDirection,requireReaction:directional&&!terminalDirection});
  if(!coreChoice)return;
  let twoSided=!single&&!forcedChoice?globalTwoSidedStructureChoices(report,coreChoice,false):null;
  const mixed=applyGlobalStrategyMix(report,report.marketEvidence);
  if(coreOnly||mixed.choice&&terminalDirection&&mixed.choice.side!==terminalDirection){mixed.choice=undefined;mixed.candidate=undefined;delete mixed.mix.selectedVariant;}
  // An admitted observed event retains its own source and defended region.
  // Neighboring passive zones must not erase an actual held reclaim.
  if(mixed.choice)twoSided=null;
  mixed.mix.primary={family:coreChoice.family,side:coreChoice.side,variant:"core",reason:"Core source selection retained alongside separately admitted complementary price events."};
  report.strategyMix=mixed.mix;
  const {side,family,entryBasis,evidence,entryReaction}=(mixed.choice??coreChoice) as Choice;
  const valueVariant=mixed.candidate?.id==="value_area_rotation";
  const sign=side==="long"?1:-1;entry=entryBasis.price;
  const vwap=report.indicators.vwap,band=(multiple:number,edge:"upper"|"lower")=>vwap?.bands?.find(b=>b.multiple===multiple)?.[edge].at(-1)?.value;
  const protection=known.filter(a=>a.timeframe===primaryTimeframe&&a.kind===(side==="long"?"low":"high")&&sign*(entry-a.price)>tick).sort((a,b)=>b.anchorTs-a.anchorTs)[0];
  const recent=report.candles.slice(-3),extreme=recent.reduce((a,b)=>side==="long"?(b.low<a.low?b:a):(b.high>a.high?b:a));
  const rangeBreak=report.range&&family==="breakout_retest"&&entryBasis.kind==="range_edge";
  let stopBasis:NonNullable<GlobalReport["discretionaryPlan"]>["stopBasis"]=report.range&&family==="range_rotation"&&!valueVariant?{price:side==="long"?report.range.lower[0]:report.range.upper[1],timeframe:primaryTimeframe,anchorTs:report.range.startTs,knownAt:primaryClosed}:rangeBreak?{price:side==="long"?report.range!.upper[0]:report.range!.lower[1],timeframe:primaryTimeframe,anchorTs:report.range!.startTs,knownAt:primaryClosed}:protection??{price:side==="long"?extreme.low:extreme.high,anchorTs:extreme.ts,knownAt:candleCloseTime(extreme.ts,primaryTimeframe)!,timeframe:primaryTimeframe};
  if(entryBasis.kind==="structure_zone"){
    const zone=report.horizonContext!.zones.find(z=>z.role===(side==="long"?"support":"resistance")&&(side==="long"?z.upper:z.lower)===entry)!;
    stopBasis={price:side==="long"?zone.lower:zone.upper,timeframe:primaryTimeframe,anchorTs:zone.startTs,knownAt:zone.knownAt};
  }
  if(evidence?.kind==="primary_reclaim"){
    const zone=report.horizonContext?.zones.find(z=>entry>=z.lower-primaryAtr&&entry<=z.upper+primaryAtr&&(side==="long"?z.lower<evidence.extreme:z.upper>evidence.extreme));
    const observed=report.candles.slice(-3).filter(c=>side==="long"?c.low<=evidence.extreme:c.high>=evidence.extreme).at(-1);
    if(zone)stopBasis={price:side==="long"?zone.lower:zone.upper,timeframe:primaryTimeframe,anchorTs:zone.startTs,knownAt:zone.knownAt};
    else if(observed)stopBasis={price:side==="long"?observed.low:observed.high,timeframe:primaryTimeframe,anchorTs:observed.ts,knownAt:candleCloseTime(observed.ts,primaryTimeframe)!};
  }
  if(report.strategy.id==="fast"&&(family==="ema_pullback"||evidence?.kind==="local_reclaim")){
    // Fast protection follows a completed primary reaction and a later break
    // of its high/low. An old session extreme cannot override that newer test.
    const recent=report.candles.slice(-12),reaction=recent.flatMap((c,i)=>{
      const level=side==="long"?c.low:c.high,later=recent.slice(i+1);
      if(sign*(entry-level)<=tick||!later.some(b=>side==="long"?b.close>c.high:b.close<c.low)||later.some(b=>side==="long"?b.low<=level:b.high>=level))return [];
      return [{price:level,timeframe:primaryTimeframe,anchorTs:c.ts,knownAt:candleCloseTime(c.ts,primaryTimeframe)!}];
    }).at(-1);
    if(reaction&&reaction.anchorTs>stopBasis.anchorTs)stopBasis=reaction;
  }
  let stop=round(side==="long"?Math.max(tick,Math.min(entry-primaryAtr*.5,stopBasis.price-primaryAtr*.2)):Math.max(entry+primaryAtr*.5,stopBasis.price+primaryAtr*.2));
  if(entryReaction){
    const source=study?.candles.find(c=>c.ts===entryReaction.anchorTs);
    if(!source)return;
    stopBasis={price:entryReaction.kind==="completed_break"&&!entryReaction.level?.reference?entryReaction.level!.price:side==="long"?source.low:source.high,timeframe:entryReaction.timeframe,anchorTs:source.ts,knownAt:entryReaction.knownAt};
    stop=round(side==="long"?Math.min(stopBasis.price-entryReaction.atrValue*.2,entry-entryReaction.atrValue*.5):Math.max(stopBasis.price+entryReaction.atrValue*.2,entry+entryReaction.atrValue*.5));
  }
  if(evidence?.kind==="held_reclaim"){
    const confirmed=report.candles.find(c=>candleCloseTime(c.ts,primaryTimeframe)===evidence.completedAt);
    const volatility=report.indicators.atr.points.find(p=>p.ts===confirmed?.ts)?.value;
    if(!volatility)return;
    stopBasis={price:evidence.extreme,timeframe:primaryTimeframe,anchorTs:evidence.testTs,knownAt:evidence.completedAt};
    stop=round(side==="long"?Math.min(evidence.extreme-volatility*.2,entry-volatility*.5):Math.max(evidence.extreme+volatility*.2,entry+volatility*.5));
  }
  if(family==="vwap_reversion"){const outer=band(3,side==="long"?"lower":"upper");if(outer!==undefined&&outer>tick){stop=round(side==="long"?Math.max(tick,Math.min(outer,primaryLast.low)-primaryAtr*.2):Math.max(outer,primaryLast.high)+primaryAtr*.2);stopBasis={price:outer,timeframe:primaryTimeframe,anchorTs:vwap?.anchorTs??report.candles[0].ts,knownAt:primaryClosed};}}
  if(!(stop>0)||sign*(entry-stop)<=0)return;
  const targetSources=[...sources,...(!study&&lower?[{bars:lower.candles,timeframe:lower.timeframe}]:[]),...(report.currentMarket?.frames.map(f=>({bars:f.candles,timeframe:f.timeframe}))??[])];
  // Legacy event policies retain unconsumed objectives. Structural passive
  // limits below use the first active primary obstacle after their future entry;
  // a prior touch must not send that exit to a distant archive objective.
  const forward=(price:number)=>sign*(price-entry)>tick;
  const unplayed=(price:number,knownAt:number)=>!targetSources.some(source=>candleLevelTouchedAfter(source.bars,source.timeframe,price,side,knownAt,cutoff));
  const horizonStart=report.candles.at(-Math.min(report.strategy.lookbackBars,report.candles.length))!.ts;
  const candidates:NonNullable<GlobalReport["discretionaryPlan"]>["targets"]=known.filter(a=>a.timeframe===primaryTimeframe&&a.anchorTs>=horizonStart&&a.kind===(side==="long"?"high":"low")&&forward(a.price)&&unplayed(a.price,a.knownAt)).map(a=>({price:a.price,timeframe:a.timeframe,anchorTs:a.anchorTs,knownAt:a.knownAt,basis:a.basis}));
  if(evidence?.kind==="held_reclaim"){
    const source=report.candles.find(c=>candleCloseTime(c.ts,primaryTimeframe)===evidence.completedAt);
    const price=source&&(side==="long"?source.high:source.low);
    if(source&&price&&forward(price)&&!candidates.some(t=>t.price===price))candidates.push({price,timeframe:primaryTimeframe,anchorTs:source.ts,knownAt:evidence.completedAt,basis:"observed_extreme"});
  }
  for(const zone of report.horizonContext?.zones??[]){const price=side==="long"?zone.lower:zone.upper;if(zone.role===(side==="long"?"resistance":"support")&&forward(price)&&unplayed(price,zone.knownAt)&&!candidates.some(c=>c.price===price))candidates.push({price,timeframe:primaryTimeframe,anchorTs:zone.startTs,knownAt:zone.knownAt,basis:"structure_zone"});}
  // The latest primary swing extreme is a nearer objective even before a
  // multi-candle pivot confirms it. Keep its observed, unconfirmed basis.
  const objective=report.candles.slice(-20).reduce((a,b)=>side==="long"?(b.high>a.high?b:a):(b.low<a.low?b:a));
  const observedPrice=side==="long"?objective.high:objective.low,observedAt=candleCloseTime(objective.ts,primaryTimeframe)!;
  if(forward(observedPrice)&&unplayed(observedPrice,observedAt)&&!candidates.some(a=>a.price===observedPrice))candidates.push({price:observedPrice,timeframe:primaryTimeframe,anchorTs:objective.ts,knownAt:observedAt,basis:"observed_extreme"});
  candidates.sort((a,b)=>sign*(a.price-b.price));
  const targets:NonNullable<GlobalReport["discretionaryPlan"]>["targets"]=mixed.candidate?.id==="value_area_rotation"?globalStrategyMixObjectives(report,mixed.candidate,report.marketEvidence):[];
  if(!valueVariant&&!targets.length&&family==="range_rotation"&&report.range){
    const low=report.range.lower[1],high=report.range.upper[0],span=high-low;
    for(const [price,basis] of [[low+span*.5,"range_midpoint"],[low+span*(side==="long"?.75:.25),"range_quartile"],[side==="long"?high:low,"range_boundary"]] as const){
      if(forward(price)&&(!targets.length||Math.abs(price-targets.at(-1)!.price)>tick))targets.push({price,timeframe:primaryTimeframe,anchorTs:report.range.startTs,knownAt:primaryClosed,basis});
    }
  }
  if(family==="vwap_reversion"&&vwap){
    for(const [price,multiple] of [[band(1,side==="long"?"lower":"upper"),side==="long"?-1:1],[vwap.points.at(-1)?.value,0]] as const)if(price!==undefined&&forward(price))targets.push({price,timeframe:primaryTimeframe,anchorTs:vwap.anchorTs??report.candles[0].ts,knownAt:primaryClosed,basis:"vwap_band",bandMultiple:multiple});
  }
  for(const a of candidates)if(!targets.length||Math.abs(a.price-targets.at(-1)!.price)>Math.max(tick,primaryAtr*.3)){
    if(family==="vwap_reversion"||family==="range_rotation"&&targets.length)break;
    targets.push(a);if(targets.length===3)break;
  }
  // A range objective remains within its established opposite edge. Nearby
  // entry-frame obstacles are retained separately, never silently skipped.
  if(!valueVariant&&report.range&&entry>=report.range.lower[0]&&entry<=report.range.upper[1]&&!rangeBreak){const boundary=side==="long"?report.range.upper[0]:report.range.lower[1];
    for(let i=targets.length-1;i>=0;i--)if(sign*(targets[i].price-boundary)>tick)targets.splice(i,1);
    if(!targets.length&&forward(boundary))targets.push({price:boundary,timeframe:report.snapshot.timeframe,anchorTs:report.range.startTs,knownAt:candleCloseTime(report.candles.at(-1)!.ts,report.snapshot.timeframe)!,basis:"range_boundary"});
  }
  if(!targets.length){
    const measured=Math.max(primaryAtr,Math.max(...report.candles.slice(-20).map(c=>c.high))-Math.min(...report.candles.slice(-20).map(c=>c.low))),price=round(entry+sign*measured);
    if(price>0)targets.push({price,anchorTs:report.candles.at(-Math.min(20,report.candles.length))!.ts,knownAt:candleCloseTime(report.candles.at(-1)!.ts,report.snapshot.timeframe)!,timeframe:report.snapshot.timeframe,basis:"measured_projection"});
  }
  // A resting structural order exits at the first active PRIMARY obstacle.
  // Previously touched but still active structure is a valid future retouch
  // objective after entry; skipping it produced distant archive targets.
  if(family==="level_retest"&&(entryBasis.kind==="structure_zone"||entryReaction)&&!evidence){
    const source=entryBasis.kind==="structure_zone"?report.horizonContext!.zones.find(z=>z.role===(side==="long"?"support":"resistance")&&(side==="long"?z.upper:z.lower)===entry):undefined;
    const edge=source?(side==="long"?source.lower:source.upper):entry;
    const structural=globalPrimaryStructuralObstacles(side,edge,report.snapshot.pricePrecision,cutoff,report.candles,report.horizonContext?.zones??[],report.indicators.pivots,primaryTimeframe);
    if(!structural.length&&!(single&&entryReaction))return;
    const distinct=globalCanonicalStructuralTargets(side,entryBasis.price,structural,report.candles,report.horizonContext?.zones??[],report.indicators.pivots,primaryTimeframe);
    targets.splice(0,targets.length,...distinct.map(t=>({...t,timeframe:primaryTimeframe})));
  }
  if(entryReaction&&study){
    const primaryContact=targets[0]?globalPrimaryTargetFirstContact(side,entryBasis.price,targets[0],report.candles,report.horizonContext?.zones):undefined;
    const local = globalEntryStudyObstacles(report, side);
    if (entryReaction.kind === "participation_reclaim") {
      const source = study.candles.find(c => c.ts === entryReaction.anchorTs);
      if (source) local.push({price:source.high,timeframe,anchorTs:source.ts,knownAt:entryReaction.knownAt,basis:"observed_extreme"});
    }
    const first=local.filter(a=>sign*(a.price-entry)>tick&&(primaryContact===undefined?single:sign*(primaryContact-a.price)>tick)).sort((a,b)=>sign*(a.price-b.price))[0];
    if(first){
      const next=report.terminalSetup?.primaryCloseAt!==undefined&&first.timeframe===primaryTimeframe
        ?globalCanonicalStructuralTargets(side,entryBasis.price,globalPrimaryStructuralObstacles(side,entry,report.snapshot.pricePrecision,cutoff,report.candles,report.horizonContext?.zones??[],report.indicators.pivots,primaryTimeframe),report.candles,report.horizonContext?.zones??[],report.indicators.pivots,primaryTimeframe,first).map(t=>({...t,timeframe:primaryTimeframe}))
        :targets.slice(0,2);
      targets.splice(0,targets.length,first,...next);
    }
  }
  if(!targets.length)return;
  const brokenRetest=family==="level_retest"&&entryReaction?.kind==="completed_break"?entryReaction.level:undefined;
  if(report.terminalSetup?.primaryCloseAt!==undefined&&(family==="breakout_retest"||brokenRetest)&&targets[0].basis!=="measured_projection"&&targets.length<3){
    // A completed continuation can extend the exit ladder. It inherits the
    // existing entry, structural stop and nearer objectives from the setup.
    const outlook=globalWaveOutlook(report),wave=outlook?.paths.find(path=>path.direction===(sign>0?"up":"down"));
    for(const projection of wave?.objectives??[]){
      const {measure,price,basis,ts}=projection;
      if(measure?.breakoutTs===undefined||(basis!=="range-height"&&basis!=="equal-legs")||sign*(price-targets.at(-1)!.price)<=tick||!unplayed(price,measure.knownAt))continue;
      if(basis==="equal-legs"&&sign*(primaryLast.close-measure.anchors[1].price)<=0)continue;
      const boundary=basis==="equal-legs"?measure.anchors[1].price:(sign>0?Math.max:Math.min)(...measure.anchors.map(a=>a.price));
      const continuesMeasuredBreak=boundary===brokenRetest?.price||brokenRetest?.reference==="previous-candle"&&sign*(brokenRetest.price-boundary)>0&&measure.knownAt<=entryReaction!.knownAt;
      if(brokenRetest&&(!continuesMeasuredBreak||entryReaction!.timeframe!==primaryTimeframe))continue;
      targets.push({price,timeframe:primaryTimeframe,anchorTs:ts,knownAt:measure.knownAt,basis:"measured_projection",waveProjection:{method:basis,anchorIds:measure.anchors.map(a=>a.id)}});
      if(targets.length===3)break;
    }
  }
  const barriers=globalRouteObstacles(report,side,Boolean(entryReaction)).filter(a=>sign*(a.price-entry)>tick&&sign*(targets[0].price-a.price)>tick).sort((a,b)=>sign*(a.price-b.price)).slice(0,5);
  report.discretionaryPlan={family,entryBasis,...(entryReaction?{entryReaction}:{}),...(evidence?{evidence}:{}),objectiveTimeframe:primaryTimeframe,barriers,version:"discretionary-plan-v5",requiresNewTestAfter:cutoff,side,entry,stop,reference,stopBasis:{price:stopBasis.price,timeframe:stopBasis.timeframe,anchorTs:stopBasis.anchorTs,knownAt:stopBasis.knownAt},targets};
  applyGlobalPriceZones(report,settings);
  // A completed price event is not admission. A weak complementary event
  // cannot replace a supported core limit plan merely by being more recent.
  // Compare only these independently sourced plans; never move their prices.
  if(!coreOnly&&mixed.choice&&!globalSetupAdmission(report).geometryEligible){
    const alternate=structuredClone(report);applyGlobalDiscretionaryPlan(alternate,settings,true);
    if(alternate.discretionaryPlan&&globalSetupAdmission(alternate).geometryEligible){report.discretionaryPlan=alternate.discretionaryPlan;report.strategyMix=alternate.strategyMix;}
  }
  if(!coreOnly&&twoSided&&report.discretionaryPlan){
    const alternate=structuredClone(report);
    delete alternate.scenario;delete alternate.alternatePlan;delete alternate.alternatePlanReason;
    applyGlobalDiscretionaryPlan(alternate,settings,true,twoSided.alternate);
    if(alternate.discretionaryPlan){report.alternatePlan=alternate.discretionaryPlan;report.alternatePlanReason=twoSided.reason;}
  }
  // Daily and weekly objectives retain their horizon, while execution can use
  // the declared 4H/daily reaction. Enumerate fixed causal sources newest first;
  // admission may reject them, but may never move their entry or stop for R.
  // Legacy source selection requires an explicit research compatibility flag.
  if(!coreOnly&&!forcedChoice&&strictExecutionFrame&&report.discretionaryPlan){
    const core=report.discretionaryPlan,reactions=globalEntryReactions(report).filter(reaction=>!terminalDirection||reaction.side===terminalDirection);
    const latestBreak=reactions.find(c=>c.kind==="completed_break"&&c.knownAt>(core.evidence?.completedAt??0));
    const selectedSide=latestBreak?.side??core.side;
    // Build only the newest source on each side. This also prevents a failed
    // newer source from silently falling back to a more attractive older one.
    const newest=(single?[selectedSide]:(["long","short"] as const)).flatMap(side=>reactions.find(c=>c.side===side)??[]);
    const candidates=newest.flatMap(reaction=>{
      const candidate=structuredClone(report);
      applyGlobalDiscretionaryPlan(candidate,settings,true,reactionChoice(reaction));
      return candidate.discretionaryPlan?.version==="discretionary-plan-v8"?[candidate.discretionaryPlan]:[];
    });
    // Pick the source before measuring reward. Searching older sources until
    // one clears 1R recreates the distant, unfillable entries this fixes.
    const replaceFallback=Boolean(latestBreak)||!core.evidence&&(core.family==="ema_pullback"||core.family==="level_retest"&&core.entryBasis.kind==="structure_zone");
    const preferred=replaceFallback?candidates.find(c=>c.side===selectedSide):undefined;
    if(preferred&&(!directional||Boolean(latestBreak)||globalSetupAdmission({...report,discretionaryPlan:preferred}).geometryEligible||!globalSetupAdmission(report).geometryEligible)){
      report.discretionaryPlan=preferred;
      if(report.alternatePlan?.side===preferred.side){
        if(core.side!==preferred.side){report.alternatePlan=core;report.alternatePlanReason="The primary-horizon plan is retained as the opposing alternative after a completed execution-frame break changed the selected execution direction. It retains its own source, entry and fixed stop.";}
        else{delete report.alternatePlan;delete report.alternatePlanReason;}
      }
      if(report.strategyMix){delete report.strategyMix.selectedVariant;report.strategyMix.primary={family:preferred.family,side:preferred.side,variant:"core",reason:latestBreak?"A surviving completed execution-frame structure break selects the execution direction separately from the slower primary trend. Entry and fixed protection are chosen before payoff.":"Newest surviving completed execution-frame reaction in the selected market direction. Entry and fixed protection are chosen before measuring payoff; objectives retain the primary horizon."};}
    }
    // A requested break direction may have no constructible primary target.
    // Its failure leaves the core selected; alternatives oppose that actual plan.
    const opposing=single?undefined:candidates.find(c=>c.side!==report.discretionaryPlan!.side);
    if(opposing){report.alternatePlan=opposing;report.alternatePlanReason="Opposing completed execution-frame reaction, priced and assessed independently. It is an alternative if its own limit trades, not a second simultaneous recommendation.";}
  }
}
