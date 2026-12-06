import {createHash} from "node:crypto";
import {terminalSetupCandidates} from "@pulse/analysis";
import type {AppConfig} from "@pulse/config";
import {globalSetupAdmission,globalWaveOutlook,terminalRecoveryEvidence,terminalRecoveryWatch,type TerminalFlowTool,type TerminalMarketSnapshot} from "@pulse/domain";

type Review=NonNullable<TerminalMarketSnapshot["setupReview"]>;
const cautions = ["none", "opposing_primary_momentum", "opposing_execution_flow"] as const;
type Caution = typeof cautions[number];
type Vote={id:string;reason:string;model:string;caution:Caution};
type Entry={fingerprint:string;vote:Promise<Vote>};

function recentFlow(flow: TerminalFlowTool | undefined, observedAt: number) {
  if (!flow || !["available","partial"].includes(flow.status) || !flow.coverage?.completeCapturedInterval ||
    flow.knownAt > observedAt || flow.windowStart === undefined || flow.windowEnd === undefined || flow.windowEnd > observedAt || observedAt - flow.windowEnd > 15 * 60_000 ||
    flow.windowEnd - flow.windowStart < 60_000 ||
    flow.buy === undefined || flow.sell === undefined || flow.buy + flow.sell <= 0) return;
  return {marketType:flow.marketType,source:flow.source,windowStart:flow.windowStart,windowEnd:flow.windowEnd,buy:flow.buy,sell:flow.sell,imbalance:(flow.buy-flow.sell)/(flow.buy+flow.sell)};
}

type Choice = {id:string;score:number;risks:readonly Caution[]};

/** PULSE compares admitted reward and gives grounded model input bounded weight. */
export function rankTerminalSetup<T extends Choice>(plans: readonly T[], vote: Pick<Vote,"id"|"caution">) {
  const selected = [...plans].sort((a,b)=>
    (b.score+Number(b.id===vote.id)*.6)-(a.score+Number(a.id===vote.id)*.6))[0];
  const held=Boolean(selected&&vote.id==="stand_aside"&&vote.caution!=="none"&&selected.risks.includes(vote.caution));
  return {selected,held};
}

export function createTerminalGrokSetup(cfg:AppConfig,provider:typeof fetch=fetch){
  const reviews=new Map<string,Entry>();
  return async (owner:string,snapshot:TerminalMarketSnapshot,requested:boolean,reserve:()=>Promise<void>):Promise<TerminalMarketSnapshot>=>{
    const key=`${owner}:${snapshot.instId}:${snapshot.timeframe}`;
    const cached=reviews.get(key);
    if(!requested&&!cached)return snapshot;
    const {report}=snapshot;
    if(report.scenario?.state==="entry_observed"||report.scenario?.outcome?.kind==="ambiguous_bar")return snapshot;
    const flows = [recentFlow(snapshot.tools.flow,snapshot.observedAt),recentFlow(snapshot.tools.perpetualFlow,snapshot.observedAt)].filter(flow=>flow!==undefined);
    const overlap = Math.min(...flows.map(flow => flow.windowEnd)) - Math.max(...flows.map(flow => flow.windowStart));
    const comparableFlow = flows.length === 2 && overlap >= Math.max(60_000, ...flows.map(flow => (flow.windowEnd - flow.windowStart) * .8));
    const recovery = terminalRecoveryWatch(report);
    const ema12=report.indicators.ema?.find(series=>series.period===12)?.points.at(-1)?.value;
    const ema25=report.indicators.ema?.find(series=>series.period===25)?.points.at(-1)?.value;
    const [priorRsi,rsi]=report.indicators.rsi.points.slice(-2).map(point=>point.value);
    const atr = report.indicators.atr.points.at(-1)?.value;
    const quote = report.currentMarket?.quote;
    const reference = quote && quote.ts <= snapshot.observedAt + 5_000 && quote.ts >= snapshot.observedAt - 60_000 ? quote.price : report.snapshot.price;
    const candidates=terminalSetupCandidates(report).map((source,i)=>{
      const plan = source.discretionaryPlan!;
      const admission=globalSetupAdmission(source), sign=plan.side==="long"?1:-1;
      const momentumOpposes=ema12!==undefined&&ema25!==undefined&&priorRsi!==undefined&&rsi!==undefined&&
        sign*(ema12-ema25)<0&&sign*(rsi-priorRsi)<0&&(plan.side==="long"?rsi<30:rsi>70);
      const flowScore = comparableFlow && flows.every(flow => sign * flow.imbalance >= .1) ? .25
        : comparableFlow && flows.every(flow => sign * flow.imbalance <= -.1) ? -.25 : 0;
      const risks:Caution[]=[];
      if(momentumOpposes)risks.push("opposing_primary_momentum");
      if(flowScore<0)risks.push("opposing_execution_flow");
      const payoff=Math.min(3,admission.plannedWeightedRewardRisk??admission.firstObstacleRewardRisk??0);
      const distanceAtr = reference !== null && atr ? Math.abs(plan.entry - reference) / atr : null;
      const score = payoff + flowScore + Number(source===report)*.1 - Math.min(.5, (distanceAtr ?? 0)*.35);
      return {id:`plan-${i+1}`,report:source,score,risks,distanceAtr};
    });
    const plans=candidates.map(({id,report,score,risks,distanceAtr})=>({id,plan:report.discretionaryPlan,reason:report.terminalSetup?.reason,score,risks,distanceAtr}));
    const blockers=globalSetupAdmission(report).blockers;
    const fingerprint=createHash("sha256").update(JSON.stringify([report.terminalSetup?.primaryCloseAt,plans.map(({score,distanceAtr,...plan})=>plan),recovery,snapshot.recoveryCandidate,blockers])).digest("hex");
    let pending=cached?.fingerprint===fingerprint?cached.vote:undefined;
    if(!pending&&requested){
      pending=(async()=>{
        await reserve();
        const ids=[...plans.map(plan=>plan.id),"stand_aside"];
        const outlook=globalWaveOutlook(report);
        const {derivatives}=snapshot.tools;
        const positioning=derivatives?.knownAt<=snapshot.observedAt&&(derivatives.status==="available"||derivatives.status==="partial")
          ?{source:derivatives.source,knownAt:derivatives.knownAt,openInterest:derivatives.openInterest,openInterestAt:derivatives.openInterestAt,
            recentOpenInterest:derivatives.openInterestHistory?.filter(point=>point.ts<=snapshot.observedAt).slice(-8),
            fundingRate:derivatives.fundingRate,fundingObservedAt:derivatives.fundingObservedAt,
            recentFunding:derivatives.fundingHistory?.filter(point=>point.ts<=snapshot.observedAt).slice(-8)}:undefined;
        const response=await provider(`${cfg.XAI_BASE_URL.replace(/\/$/,"")}/chat/completions`,{
          method:"POST",headers:{authorization:`Bearer ${cfg.XAI_API_KEY}`,"content-type":"application/json"},signal:AbortSignal.timeout(25_000),
          body:JSON.stringify({model:cfg.GROK_COPILOT_MODEL,reasoning_effort:cfg.GROK_REASONING_COPILOT,max_tokens:Math.min(768,cfg.GROK_MAX_OUTPUT_COPILOT),
            response_format:{type:"json_schema",json_schema:{name:"terminal_setup_vote",strict:true,schema:{type:"object",properties:{id:{type:"string",enum:ids},caution:{type:"string",enum:cautions},reason:{type:"string"}},required:["id","caution","reason"],additionalProperties:false}}},
            messages:[{role:"system",content:"Contribute to PULSE setup selection. Prefer one supplied plan or stand_aside. Compare price structure, candle participation, nearest opposition, staged exits and any timed spot and perpetual execution evidence. If standing aside, cite one supplied risk code or use none. If no plan qualifies, use stand_aside and identify the missing condition for a setup. A recoveryCandidate is research evidence only and cannot be selected. Cite only supplied observations. Do not propose new prices or assume missing data."},
              {role:"user",content:JSON.stringify({market:snapshot.instId,timeframe:snapshot.timeframe,primaryCloseAt:report.terminalSetup?.primaryCloseAt,quote:report.currentMarket?.quote,plans,
                candles:report.candles.slice(-12),rsi:report.indicators.rsi.points.slice(-4),atr:report.indicators.atr.points.at(-1),
                ema:report.indicators.ema?.map(series=>({period:series.period,point:series.points.at(-1)})),
                vwap:report.indicators.vwap?.points.at(-1),volumeRatio:report.indicators.volumeRatio,positioning,flows,comparableFlow,
                context:report.hierarchy,pattern:outlook?.pattern,counts:report.waveCount,recovery:terminalRecoveryEvidence(report),recoveryWatch:recovery,recoveryCandidate:snapshot.recoveryCandidate,blockers})}]})
        });
        if(!response.ok){
          console.warn(JSON.stringify({event:"terminal_grok_setup_provider_error",status:response.status}));
          throw new Error("Grok setup review is temporarily unavailable.");
        }
        const body=await response.json() as {model?:string;choices?:{message?:{content?:string}}[]};
        const raw=body.choices?.[0]?.message?.content;
        const answer=raw?JSON.parse(raw) as Partial<Vote>:null;
        if(!answer?.id||!ids.includes(answer.id)||typeof answer.reason!=="string"||!answer.reason.trim()||!answer.caution||!cautions.includes(answer.caution))throw new Error("Grok returned an invalid setup selection.");
        const model=typeof body.model==="string"&&/^[\w.-]{1,120}$/.test(body.model)?body.model:cfg.GROK_COPILOT_MODEL;
        return {id:answer.id,reason:answer.reason.trim().slice(0,320),model,caution:answer.caution};
      })();
      reviews.set(key,{fingerprint,vote:pending});
      if(reviews.size>200)reviews.delete(reviews.keys().next().value!);
    }
    if(!pending)return snapshot;
    let vote:Vote;
    try{vote=await pending;}catch(error){
      if(reviews.get(key)?.vote===pending)reviews.delete(key);
      if(requested)throw error;
      return snapshot;
    }
    const {selected,held}=rankTerminalSetup(candidates,vote);
    if(!selected)return {...snapshot,setupReview:{decision:"stand_aside",reason:vote.reason,model:vote.model,opinion:"cautious"}};
    if(held){
      const reason=vote.caution==="opposing_primary_momentum"
        ?"Grok flagged opposing primary momentum. PULSE verified that EMA alignment and the latest RSI move both oppose this setup."
        :"Grok flagged opposing execution flow. PULSE verified agreement between recent spot and perpetual sell or buy aggression against this setup.";
      return {...snapshot,setupReview:{decision:"stand_aside",reason:vote.reason,model:vote.model,opinion:"cautious"},
        report:{...selected.report,scenario:undefined,terminalSetup:{...selected.report.terminalSetup!,rejection:reason}}};
    }
    const setupReview:Review={decision:"selected",reason:vote.reason,model:vote.model,
      opinion:vote.id==="stand_aside"?"cautious":vote.id===selected.id?"supports_selected":"prefers_other"};
    return {...snapshot,setupReview,report:selected.report};
  };
}
