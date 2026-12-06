import {createHash} from "node:crypto";
import {terminalSetupCandidates} from "@pulse/analysis";
import type {AppConfig} from "@pulse/config";
import {globalSetupAdmission,globalWaveOutlook,terminalRecoveryEvidence,type TerminalMarketSnapshot} from "@pulse/domain";

type Review=NonNullable<TerminalMarketSnapshot["setupReview"]>;
type Vote={id:string;reason:string;model:string};
type Entry={fingerprint:string;vote:Promise<Vote>};

export function createTerminalGrokSetup(cfg:AppConfig,provider:typeof fetch=fetch){
  const reviews=new Map<string,Entry>();
  return async (owner:string,snapshot:TerminalMarketSnapshot,requested:boolean,reserve:()=>Promise<void>):Promise<TerminalMarketSnapshot>=>{
    const key=`${owner}:${snapshot.instId}:${snapshot.timeframe}`;
    const cached=reviews.get(key);
    if(!requested&&!cached)return snapshot;
    const {report}=snapshot;
    if(report.scenario?.state==="entry_observed"||report.scenario?.outcome?.kind==="ambiguous_bar")return snapshot;
    const candidates=terminalSetupCandidates(report).map((candidate,i)=>({id:`plan-${i+1}`,report:candidate}));
    const plans=candidates.map(({id,report})=>({id,plan:report.discretionaryPlan,reason:report.terminalSetup?.reason}));
    if(!plans.length){
      if(cached)reviews.delete(key);
      return requested?{...snapshot,setupReview:{decision:"stand_aside",reason:"PULSE found no eligible setup to review.",model:null} satisfies Review}:snapshot;
    }
    const fingerprint=createHash("sha256").update(JSON.stringify([report.terminalSetup?.primaryCloseAt,plans])).digest("hex");
    let pending=cached?.fingerprint===fingerprint?cached.vote:undefined;
    if(!pending&&requested){
      pending=(async()=>{
        await reserve();
        const ids=[...plans.map(plan=>plan.id),"stand_aside"];
        const outlook=globalWaveOutlook(report);
        const {derivatives}=snapshot.tools;
        const positioning=derivatives?.status==="available"||derivatives?.status==="partial"
          ?{source:derivatives.source,knownAt:derivatives.knownAt,openInterest:derivatives.openInterest,openInterestAt:derivatives.openInterestAt,
            fundingRate:derivatives.fundingRate,fundingObservedAt:derivatives.fundingObservedAt}:undefined;
        const response=await provider(`${cfg.XAI_BASE_URL.replace(/\/$/,"")}/chat/completions`,{
          method:"POST",headers:{authorization:`Bearer ${cfg.XAI_API_KEY}`,"content-type":"application/json"},signal:AbortSignal.timeout(25_000),
          body:JSON.stringify({model:cfg.GROK_COPILOT_MODEL,reasoning_effort:cfg.GROK_REASONING_COPILOT,max_tokens:Math.min(768,cfg.GROK_MAX_OUTPUT_COPILOT),
            response_format:{type:"json_schema",json_schema:{name:"terminal_setup_vote",strict:true,schema:{type:"object",properties:{id:{type:"string",enum:ids},reason:{type:"string"}},required:["id","reason"],additionalProperties:false}}},
            messages:[{role:"system",content:"Review eligible price-action setups as one input to PULSE. Select exactly one supplied id or stand_aside. Compare the defended level and invalidation, the nearest opposing area and staged exits, momentum, and any confirmed swing pattern. Use only supplied evidence. Give one short reason; do not propose new prices, trade execution, or predict a fill."},
              {role:"user",content:JSON.stringify({market:snapshot.instId,timeframe:snapshot.timeframe,primaryCloseAt:report.terminalSetup?.primaryCloseAt,quote:report.currentMarket?.quote,plans,
                candles:report.candles.slice(-12),rsi:report.indicators.rsi.points.slice(-4),atr:report.indicators.atr.points.at(-1),
                ema:report.indicators.ema?.map(series=>({period:series.period,point:series.points.at(-1)})),
                vwap:report.indicators.vwap?.points.at(-1),volumeRatio:report.indicators.volumeRatio,positioning,
                context:report.hierarchy,pattern:outlook?.pattern,counts:report.waveCount,recovery:terminalRecoveryEvidence(report)})}]})
        });
        if(!response.ok){
          console.warn(JSON.stringify({event:"terminal_grok_setup_provider_error",status:response.status}));
          throw new Error("Grok setup review is temporarily unavailable.");
        }
        const body=await response.json() as {model?:string;choices?:{message?:{content?:string}}[]};
        const raw=body.choices?.[0]?.message?.content;
        const answer=raw?JSON.parse(raw) as Partial<Vote>:null;
        if(!answer?.id||!ids.includes(answer.id)||typeof answer.reason!=="string"||!answer.reason.trim())throw new Error("Grok returned an invalid setup selection.");
        const model=typeof body.model==="string"&&/^[\w.-]{1,120}$/.test(body.model)?body.model:cfg.GROK_COPILOT_MODEL;
        return {id:answer.id,reason:answer.reason.trim().slice(0,320),model};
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
    const payoff=(candidate:typeof candidates[number])=>{
      const risk=globalSetupAdmission(candidate.report);
      return risk.plannedWeightedRewardRisk??risk.firstObstacleRewardRisk??0;
    };
    // The PULSE selection has priority if still admitted. An advisory vote
    // only breaks a technical payoff tie between qualified replacements.
    const selected=candidates.find(candidate=>candidate.report===report)??[...candidates].sort((a,b)=>
      payoff(b)-payoff(a)||Number(b.id===vote.id)-Number(a.id===vote.id))[0];
    const setupReview:Review={decision:"selected",reason:vote.reason,model:vote.model,
      opinion:vote.id==="stand_aside"?"cautious":vote.id===selected.id?"supports_selected":"prefers_other"};
    return {...snapshot,setupReview,report:selected.report};
  };
}
