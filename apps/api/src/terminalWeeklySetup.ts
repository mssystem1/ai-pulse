import {globalScenarioId,isGlobalScenarioTerminal,restoreGlobalScenarioBoundPlan} from "@pulse/analysis";
import {getHistoricalCandles,type Candle} from "@pulse/market";
import {candleCloseTime,GlobalReportSchema,type GlobalReport,type GlobalScenarioDefinition} from "@pulse/schemas";
import type {GlobalScenarioRecord,GlobalScenarioScope,GlobalScenarioStore} from "./globalScenarioStore.js";
import type {TerminalWorkspace} from "./terminalStore.js";
import {terminalPricePathEvents} from "./terminalPricePath.js";

const fiveMinutes=300_000;
const maxReplayMs=7*86_400_000;

async function completeFiveMinutePath(definition:GlobalScenarioDefinition,instId:string,asOf:number,load:typeof getHistoricalCandles):Promise<Candle[]|null>{
  const from=Math.floor(definition.createdAt/fiveMinutes)*fiveMinutes;
  const through=Math.floor(asOf/fiveMinutes)*fiveMinutes;
  if(through<=from||through-from>maxReplayMs)return null;
  const rows:Candle[]=[];
  for(let before=through;before>from;){
    const wanted=Math.min(300,(before-from)/fiveMinutes);
    const page=(await load(instId,"5m",wanted,before)).filter(c=>c.ts>=from&&c.ts<before);
    if(page.length!==wanted||page.some((c,i)=>!c.confirmed||c.ts!==before-(wanted-i)*fiveMinutes))return null;
    rows.unshift(...page);
    before=page[0].ts;
  }
  const first=rows[0];
  // A candle that straddles publication cannot tell whether a relevant price
  // moved before or after the plan appeared.
  if(first.ts<definition.createdAt&&(
    first.low<=definition.entryZone[1]&&first.high>=definition.entryZone[0]||
    (definition.side==="short"?first.high>=definition.hardStop:first.low<=definition.hardStop)
  ))return null;
  return rows;
}

function previousWeeklyIds(report:GlobalReport,workspace:TerminalWorkspace){
  const instId=report.snapshot.instId,market=`${report.snapshot.source}:${instId}`,timeframe=report.snapshot.timeframe;
  const ids=workspace.watches.filter(w=>w.instId===instId&&w.timeframe===timeframe).map(w=>w.scenario.scenarioId);
  // Older workspaces predate the saved-chart pointer. Look up only their
  // published reaction identities. This performs one bounded batch read.
  if(report.entryStudy?.status==="available"&&report.entryStudy.timeframe==="1Dutc"){
    for(const candle of report.entryStudy.candles.slice(-17))for(const side of ["long","short"] as const){
      ids.push(globalScenarioId({market,timeframe,side,family:"level_retest",policyId:"entry-reaction-passive-v1",
        configurationKey:`${instId}:${timeframe}:level_retest:entry-reaction-v1`,
        sourceKey:`entry_reaction:1Dutc:${candle.ts}`}));
    }
  }
  return [...new Set(ids)];
}

export async function retainTerminalWeeklySetup(
  scope:GlobalScenarioScope,report:GlobalReport,workspace:TerminalWorkspace,store:GlobalScenarioStore,load=getHistoricalCandles,
):Promise<GlobalReport|null>{
  if(!report.terminalSetup||report.snapshot.timeframe!=="1Wutc")return null;
  const {instId,source}=report.snapshot,asOf=Date.parse(report.snapshot.observedAt);
  const pointer=workspace.weeklySetupIds?.[instId];
  const matches=(r:GlobalScenarioRecord)=>r.boundPlan&&r.snapshot.definition.market===`${source}:${instId}`&&
    r.snapshot.definition.timeframe==="1Wutc"&&r.snapshot.startedAt<=asOf&&r.snapshot.updatedAt<=asOf;
  const active=(r:GlobalScenarioRecord)=>!isGlobalScenarioTerminal(r.snapshot)&&(r.snapshot.state==="entry_observed"||asOf<r.snapshot.expiresAt);
  const pinned=pointer?(await store.getMany(scope,[pointer])).find(matches):undefined;
  let record=pinned&&active(pinned)?pinned:undefined;
  if(!record){
    const ids=previousWeeklyIds(report,workspace).filter(id=>id!==pointer);
    const candidates=[...(pinned?[pinned]:[]),...(await store.getMany(scope,ids)).filter(matches)].sort((a,b)=>b.snapshot.startedAt-a.snapshot.startedAt);
    let uncertain:GlobalScenarioRecord|undefined,unentered:GlobalScenarioRecord|undefined;
    for(let candidate of candidates){
      const outcome=candidate.snapshot.outcome;
      const coarseAmbiguity=outcome?.kind==="ambiguous_bar"&&candidate.snapshot.events.some(event=>
        event.at===outcome.at&&event.candleTs!==undefined&&event.at-event.candleTs>fiveMinutes);
      if(coarseAmbiguity&&candidate.snapshot.definition.mode==="passive_limit"&&source==="okx-public-spot"){
        const definition=candidate.snapshot.definition;
        const candles=await completeFiveMinutePath(definition,instId,asOf,load).catch(()=>null);
        if(candles){
          const evidence:GlobalReport={...report,currentMarket:{source,frames:[{timeframe:"5m",candles:candles.map(c=>({...c,confirmed:true}))}]}};
          const events=terminalPricePathEvents(evidence,definition,asOf,report.snapshot.priceCurrency);
          candidate=await store.refineAmbiguity(scope,candidate.snapshot.scenarioId,events,asOf)??candidate;
        }
      }
      if(active(candidate)&&candidate.snapshot.state==="entry_observed"){record=candidate;break;}
      if(candidate.snapshot.outcome?.kind==="ambiguous_bar")uncertain??=candidate;
      else if(active(candidate))unentered??=candidate;
    }
    record??=uncertain??unentered;
  }
  if(!record?.boundPlan)return null;
  const scenario=record.snapshot,plan=record.boundPlan;
  if(!plan||isGlobalScenarioTerminal(scenario)&&scenario.outcome?.kind!=="ambiguous_bar")return null;
  if(scenario.state!=="entry_observed"&&scenario.outcome?.kind!=="ambiguous_bar"&&asOf>=scenario.expiresAt)return null;
  const entry=plan.reference.timeframe===report.snapshot.timeframe?{timeframe:report.snapshot.timeframe,candles:report.candles}:report.entryStudy;
  if(!entry)return null;
  const candle=entry.candles.at(-1),completedAt=candle&&candleCloseTime(candle.ts,entry.timeframe);
  if(!candle||!completedAt||completedAt>asOf||entry.timeframe!==plan.reference.timeframe)return null;
  const restored=structuredClone(report);
  restored.discretionaryPlan={...structuredClone(plan),reference:{timeframe:entry.timeframe,candleTs:candle.ts,completedAt,price:candle.close}};
  restored.terminalSetup={...report.terminalSetup,bias:plan.side,reason:"Original weekly entry, hard stop and targets from the saved plan.",rejection:undefined,retainedWeekly:true};
  restored.scenario=scenario;
  delete restored.strategyMix;
  restoreGlobalScenarioBoundPlan(restored,plan);
  if(!GlobalReportSchema.safeParse(restored).success)return null;
  if(scenario.outcome?.kind!=="ambiguous_bar"&&scenario.updatedAt<asOf){
    await store.applyToReport(scope,restored,(r,d)=>terminalPricePathEvents(r,d,asOf,r.snapshot.priceCurrency));
    if(restored.scenario&&isGlobalScenarioTerminal(restored.scenario)&&restored.scenario.outcome?.kind!=="ambiguous_bar")return null;
  }
  return restored;
}
