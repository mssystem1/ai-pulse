import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {gunzipSync} from "node:zlib";
import {candleCloseTime,GlobalReportSchema} from "@pulse/schemas";
import {globalChartTradeScaleValues,globalChartWaveSide,globalDecision,globalDefaultChartLayers,globalReportChartSvg,globalSetupAdmission,globalWaveOutlook,terminalRecoveryWatch} from "@pulse/domain";
import type {SpotMarketContext} from "@pulse/market";
import {createTerminalMarketSnapshot} from "./terminalMarket.js";
import {applyGlobalDiscretionaryPlan,terminalParticipationReclaim} from "./globalDiscretionaryPlan.js";
import {prepareGlobalReport} from "./globalReport.js";

type Row=[number,number,number,number,number,number,number];
const fixture=JSON.parse(gunzipSync(readFileSync(new URL("./terminalMarketSelloff.fixture.json.gz",import.meta.url))).toString()) as {
  observedAt:string;
  quote:number;
  frames:Record<string,Row[]>;
};
const now=Date.parse(fixture.observedAt),instId="BTC-USDT";

test("the Dec 5 BTC support sweep prices a daily recovery only after its own close",async()=>{
  const daily:Row[]=[
    [Date.UTC(2026,11,5),45_489.20,45_914.30,40_787.10,43_078.90,42_401.81073014,1_847_013_759.95],
    [Date.UTC(2026,11,4),52_846.90,53_641.50,41_540.70,45_492.20,50_649.34209865,2_472_188_459.73],
    [Date.UTC(2026,11,3),58_939.50,59_642.10,50_847,52_847,50_117.96922647,2_697_159_097.44],
  ];
  const next=Date.UTC(2026,11,6);
  const market=(bar:string,at:number,quote:number,shortVolume=false):SpotMarketContext=>({
      instId,bar,source:"okx-public-spot",fetchedAt:new Date(at).toISOString(),summary:null,
      ticker:{instId,last:quote,ts:String(at),priceCurrency:"USDT",open24h:0,high24h:0,low24h:0,vol24h:0,volCcy24h:0,change24hPct:0},
      candles:(bar==="1Dutc"?[...daily,...fixture.frames[bar]]:fixture.frames[bar]).slice().reverse().map(([ts,open,high,low,close,volume,quoteVolume])=>
        ({ts,open,high,low,close,volume:shortVolume&&ts===daily[0][0]?100:volume,volumeCcy:quoteVolume,quoteVolume,confirmed:true})),
  });
  const replay=(bar:string,at:number,quote:number,shortVolume=false)=>prepareGlobalReport({
    market:market(bar,at,quote,shortVolume),
    tier:"premium",decisionVersion:"decision-v5",targetPolicy:"active-zones-v1",terminal:"primary-close",
  });
  const earlier=replay("1Dutc",next-1,42_777.50);
  assert.equal(terminalRecoveryWatch(earlier)?.support.price,41_540.70);
  assert.equal(terminalParticipationReclaim(earlier),undefined);
  const dailyReport=replay("1Dutc",next+1,43_078.90);
  const research=terminalParticipationReclaim(dailyReport);
  assert.ok(research);
  const plan=research.plan;
  assert.equal(plan.entryReaction?.kind,"participation_reclaim");
  assert.equal(plan.entryReaction?.level?.price,41_540.70);
  assert.equal(plan.entry,43_078.90);
  assert.equal(plan.stopBasis.price,40_787.10);
  assert.ok(plan.stop<plan.stopBasis.price);
  assert.deepEqual(plan.priceZones?.targets,[
    {lower:45_489.20,upper:45_914.30},
    {lower:55_134.00,upper:58_952.60},
    {lower:60_574.50,upper:62_234.30},
  ]);
  assert.deepEqual(plan.executionPolicy?.targetAllocations,[0.5,0.3,0.2]);
  assert.equal(plan.executionPolicy?.eventAfter,next);
  assert.notEqual(dailyReport.discretionaryPlan?.entryReaction?.kind,"participation_reclaim");
  assert.equal(terminalParticipationReclaim(replay("1Dutc",next+1,43_078.90,true)),undefined);
  const priced={...dailyReport,terminalSetup:{...dailyReport.terminalSetup!,bias:"long" as const,rejection:undefined},setupPolicyVersion:"source-limits-v5" as const,
    discretionaryPlan:plan,scenario:undefined,strategyMix:undefined};
  assert.equal(GlobalReportSchema.safeParse(priced).success,true);
  const tampered=structuredClone(priced);
  tampered.discretionaryPlan!.entryReaction!.level!.price=42_000;
  assert.equal(GlobalReportSchema.safeParse(tampered).success,false);

  const weekly=replay("1Wutc",next+1,43_078.90);
  assert.equal(terminalRecoveryWatch(weekly)?.support.price,41_241.70);
  assert.equal(terminalRecoveryWatch(weekly)?.nextClose,Date.UTC(2026,11,7));
  assert.equal(terminalParticipationReclaim(weekly),undefined);

  const snapshot=await createTerminalMarketSnapshot({
    instId,timeframe:"1Dutc",now:next+1,
    loadMarket:async ({timeframe="1Dutc",candleLimit})=>{
      if(timeframe!=="1Dutc"&&!fixture.frames[timeframe])throw new Error("Unretained fixture frame");
      const input=market(timeframe,next+1,43_078.90);
      return candleLimit === undefined ? input : {...input,candles:input.candles.slice(-candleLimit)};
    },
    loadParticipation:async()=>({capture:null,derivatives:{instId:`${instId}-SWAP`,knownAt:0},liquidity:{knownAt:0}}),
  });
  assert.equal(snapshot.recoveryCandidate?.plan.entry,43_078.90);
  assert.equal(snapshot.report.discretionaryPlan?.side,"short");
  assert.equal(globalSetupAdmission(snapshot.report).geometryEligible,false);
  assert.ok(snapshot.recoveryCandidate);
  const options={researchPlan:snapshot.recoveryCandidate.plan};
  const chart=globalReportChartSvg(snapshot.report,options)!;
  const plottedZones=Array.from(chart.matchAll(/data-trade-zone="(TP[1-3])" data-lower="([\d.]+)" data-upper="([\d.]+)"/g),match=>({
    role:match[1],lower:Number(match[2]),upper:Number(match[3]),
  }));
  assert.deepEqual(plottedZones,plan.priceZones!.targets.map((zone,i)=>({role:`TP${i+1}`,...zone})));
  assert.ok(globalChartTradeScaleValues(snapshot.report,options).includes(62_234.30));
  assert.match(chart,/data-trade-plan="recovery-research"/);
  assert.match(chart,/RESEARCH ONLY · NO ENTRY/);
  assert.doesNotMatch(chart,/data-trade-plan="priced-setup"|SHORT \/ NO ENTRY/);
  const setupSide=globalChartWaveSide(snapshot.report,options);
  assert.equal(setupSide,"long");
  assert.equal(globalWaveOutlook(snapshot.report,43_078.90,setupSide)?.lead?.path.direction,"up");
});

test("Terminal replays the Dec 3 selloff with one sourced plan and completed-candle VWAP",async()=>{
  const expected=[
    ["15m","5m",52163.9,[51760,51428.3]],
    ["1H","15m",52130,[51500,51428.3]],
    ["4H","1H",54061.3,[51428.3]],
    ["1Dutc","4H",55134,[50847]],
    ["1Wutc","1Dutc",null,[]],
  ] as const;
  for(const [timeframe,execution,entry,targets] of expected){
    const {report}=await createTerminalMarketSnapshot({
      instId,timeframe,now,setupTiming:"legacy",
      loadMarket:async({timeframe:bar=timeframe,candleLimit})=>({
        instId,bar,source:"okx-public-spot",fetchedAt:fixture.observedAt,summary:null,
        ticker:{instId,last:fixture.quote,priceCurrency:"USDT",ts:String(now),open24h:0,high24h:0,low24h:0,vol24h:0,volCcy24h:0,change24hPct:0},
        candles:fixture.frames[bar].slice(0,candleLimit).reverse().map(([ts,open,high,low,close,volume,quoteVolume])=>({ts,open,high,low,close,volume,volumeCcy:quoteVolume,quoteVolume,confirmed:true})),
      }),
      loadParticipation:async()=>({capture:null,derivatives:{instId:`${instId}-SWAP`,knownAt:0},liquidity:{knownAt:0}}),
    });
    assert.equal(report.snapshot.timeframe,timeframe);
    assert.equal(report.currentMarket?.quote?.price,fixture.quote);
    assert.equal(report.alternatePlan,undefined);
    assert.equal(report.terminalSetup?.bias,"short");
    const plan=report.discretionaryPlan;
    if(entry===null){
      assert.equal(plan,undefined);
      assert.match(report.terminalSetup?.rejection??"",/0\.83R/);
    }else{
      assert.ok(plan,report.terminalSetup?.rejection);
      assert.equal(plan.entry,entry);
      assert.equal(plan.stopBasis.timeframe,execution);
      assert.equal(plan.executionPolicy?.mode,"passive_limit");
      assert.deepEqual(plan.targets.map(t=>t.price),targets);
      assert.ok(plan.stop>entry);
      assert.ok(globalSetupAdmission(report).geometryEligible);
      if(timeframe==="4H"||timeframe==="1Dutc"){
        const target=plan.targets[0];
        assert.equal(target.timeframe,execution);
        assert.ok(report.entryStudy?.candles.some(c=>c.ts===target.anchorTs&&target.knownAt<=now));
        const altered=structuredClone(report);
        altered.discretionaryPlan!.targets[0].price-=500;
        assert.equal(GlobalReportSchema.safeParse(altered).success,false);
      }
    }
    const vwap=report.indicators.vwap;
    assert.ok(vwap?.quoteVolumeWeighted,timeframe);
    const anchored=report.candles.filter(c=>c.ts>=vwap.anchorTs!);
    assert.ok(anchored.every(c=>c.confirmed&&candleCloseTime(c.ts,timeframe)!<=now));
    assert.deepEqual(vwap.points.map(p=>p.ts),anchored.map(c=>c.ts));
    const value=anchored.reduce((sum,c)=>sum+c.quoteVolume!,0)/anchored.reduce((sum,c)=>sum+c.volume,0);
    assert.ok(Math.abs(vwap.points.at(-1)!.value-value)<1e-6);
    assert.equal(globalDefaultChartLayers(report).vwapBands,true);
    const svg=globalReportChartSvg(report)!;
    assert.match(svg,/data-setup-study="AVWAP"/);
    assert.doesNotMatch(svg,/data-wave-(?:swings|label)|data-channel-projection|data-channel="/);
    const reduced=globalReportChartSvg(report,{layers:{rsi:false,volume:false,waves:false}})!;
    assert.doesNotMatch(reduced,/data-wave-(?:swings|label)|data-candle-volume|RSI14 ·/);
    if(entry===null)assert.doesNotMatch(svg,/data-trade-plan=|TRADE PLAN · ENTRY/);
    else assert.match(svg,/data-trade-plan=/);
  }
});

test("new Terminal setups use the matching completed OHLCV candle across all horizons",async()=>{
  let priced=0;
  for(const timeframe of ["15m","1H","4H","1Dutc","1Wutc"]){
    const run=async(quote:number,changeLowerBars:boolean)=>createTerminalMarketSnapshot({
      instId,timeframe,now,
      loadMarket:async({timeframe:bar=timeframe,candleLimit})=>({
        instId,bar,source:"okx-public-spot",fetchedAt:fixture.observedAt,summary:null,
        ticker:{instId,last:quote,priceCurrency:"USDT",ts:String(now),open24h:0,high24h:0,low24h:0,vol24h:0,volCcy24h:0,change24hPct:0},
        candles:fixture.frames[bar].slice(0,candleLimit).reverse().map(([ts,open,high,low,close,volume,quoteVolume])=>{
          const factor=changeLowerBars&&candleCloseTime(ts,bar)!>primaryClose?1.15:1;
          return {ts,open:open*factor,high:high*factor,low:low*factor,close:close*factor,volume,volumeCcy:quoteVolume*factor,quoteVolume:quoteVolume*factor,confirmed:true};
        }),
      }),
      loadParticipation:async()=>({capture:null,derivatives:{instId:`${instId}-SWAP`,knownAt:0},liquidity:{knownAt:0}}),
    }).catch(error=>{throw new Error(`${timeframe}: ${error.sourceCause??error}`);});
    const latest=fixture.frames[timeframe].find(([ts])=>candleCloseTime(ts,timeframe)!<=now)!;
    const primaryClose=candleCloseTime(latest[0],timeframe)!;
    const {report}=await run(fixture.quote,false);
    const {report:changed}=await run(fixture.quote*1.15,true);
    assert.equal(report.terminalSetup?.primaryCloseAt,primaryClose);
    const wave=globalWaveOutlook(report)!;
    assert.equal(wave.cutoff,primaryClose);
    assert.deepEqual(globalWaveOutlook(changed),wave,"Later evidence on smaller frames cannot reprice wave references");
    assert.ok(wave.paths.every(path=>path.objectives.every(ref=>path.direction==="up"?ref.price>path.trigger.price:ref.price<path.trigger.price)));
    if(timeframe==="1Wutc"){
      const liveQuote=51_828.8,live=globalWaveOutlook(report,liveQuote)!;
      const prior=wave.paths.find(path=>path.direction==="down")!,down=live.paths.find(path=>path.direction==="down")!;
      assert.equal(live.cutoff,wave.cutoff);
      assert.deepEqual(down.trigger,prior.trigger);
      assert.equal(down.crossedByQuote,true);
      assert.equal(down.brokenAtClose,false);
      assert.deepEqual(down.passedObjectives.map(ref=>ref.price),[57_809.4,56_555,53_269]);
      assert.deepEqual(down.objectives.map(ref=>ref.price),[48_934.8,41_241.7,39_566.8]);
      assert.doesNotMatch(globalReportChartSvg(report,{layers:{waves:true},waveQuote:liveQuote})!,/data-wave-(?:guide|projection)/);
    }
    assert.equal(report.strategy?.entryTimeframe,timeframe);
    assert.equal(changed.currentMarket?.quote?.price,fixture.quote*1.15);
    assert.deepEqual(changed.terminalSetup,report.terminalSetup);
    assert.deepEqual(changed.tradePlan,report.tradePlan);
    assert.deepEqual(changed.discretionaryPlan,report.discretionaryPlan);
    assert.deepEqual(changed.indicators.vwap,report.indicators.vwap);
    assert.equal(report.alternatePlan,undefined);
    const last=report.candles.at(-1)!;
    assert.deepEqual([last.open,last.high,last.low,last.close,last.volume],latest.slice(1,6));
    const previous=report.candles.slice(-21,-1);
    assert.ok(Math.abs(report.indicators.volumeRatio!-last.volume/(previous.reduce((sum,bar)=>sum+bar.volume,0)/20))<1e-6);
    const plan=report.discretionaryPlan;
    if(plan){
      priced++;
      assert.equal(plan.reference.timeframe,timeframe);
      assert.equal(plan.executionPolicy?.eventTimeframe,timeframe);
      assert.equal(plan.stopBasis.timeframe,timeframe);
      assert.ok(plan.targets.every(target=>target.timeframe===timeframe&&target.knownAt<=primaryClose));
      const review=structuredClone(report);
      const target=plan.priceZones!.targets[0],passed=plan.side==="long"?target.upper+1:target.lower-1;
      review.currentMarket!.quote!.price=passed;
      assert.ok(globalSetupAdmission(review).blockers.includes("objective_already_reached"));
      assert.deepEqual(review.discretionaryPlan,plan);
    }else assert.ok(report.terminalSetup?.rejection||report.tradePlan?.state==="confirmed");
    const tampered=structuredClone(report);
    tampered.terminalSetup!.primaryCloseAt=primaryClose-1;
    assert.equal(GlobalReportSchema.safeParse(tampered).success,false);
  }
  assert.ok(priced>0,"The selloff replay must exercise a genuinely priced primary-frame plan");
});

test("the completed Dec 3 daily breakdown projects 45,668 and 38,534 from actual same-frame swings",async()=>{
  const timeframe="1Dutc",breakdown:Row=[Date.UTC(2026,11,3),58_939.50,59_642.10,50_847,52_847,50_117.96922647,2_697_159_097.4359365];
  const observedAt="2026-12-04T00:00:01.000Z",cutoff=Date.parse(observedAt);
  const replay=(weekly:"source"|"missing"|"up")=>createTerminalMarketSnapshot({
    instId,timeframe,now:cutoff,
    loadMarket:async({timeframe:bar=timeframe,candleLimit})=>{
      if(bar==="1Wutc"&&weekly==="missing")throw Error("Weekly feed unavailable");
      const rows=(bar===timeframe?[breakdown,...fixture.frames[bar]]:fixture.frames[bar]).slice(0,candleLimit).reverse();
      return {
        instId,bar,source:"okx-public-spot",fetchedAt:observedAt,summary:null,
        ticker:{instId,last:52_847,priceCurrency:"USDT",ts:String(cutoff),open24h:0,high24h:0,low24h:0,vol24h:0,volCcy24h:0,change24hPct:0},
        candles:rows.map(([ts,open,high,low,close,volume,quoteVolume])=>{
          if(bar==="1Wutc"&&weekly==="up")[open,high,low,close]=[200_000-open,200_000-low,200_000-high,200_000-close];
          return {ts,open,high,low,close,volume,volumeCcy:quoteVolume,quoteVolume,confirmed:true};
        }),
      };
    },
    loadParticipation:async()=>({capture:null,derivatives:{instId:`${instId}-SWAP`,knownAt:0},liquidity:{knownAt:0}}),
  });
  const [{report},{report:missing},{report:opposing}]=await Promise.all([replay("source"),replay("missing"),replay("up")]);
  assert.equal(missing.hierarchy?.find(row=>row.timeframe==="1Wutc")?.status,"unavailable");
  const weekly=opposing.hierarchy?.find(row=>row.timeframe==="1Wutc")!;
  assert.ok(weekly.price!>weekly.sma55!&&weekly.smaChange!>0);
  assert.equal(report.terminalSetup?.contextUse,"advisory");
  for(const alternative of [missing,opposing]){
    assert.deepEqual(alternative.terminalSetup,report.terminalSetup);
    assert.deepEqual(alternative.discretionaryPlan,report.discretionaryPlan);
    assert.deepEqual(alternative.tradePlan,report.tradePlan);
  }
  const outlook=globalWaveOutlook(report)!;
  const downside=outlook.paths.find(path=>path.direction==="down")!;
  assert.equal(outlook.phase,"confirmed-swings");
  assert.equal(downside.trigger.price,50_847);
  assert.deepEqual(downside.objectives.map(r=>[r.price,r.basis,r.measure?.anchors.map(a=>a.price)]),[
    [45_668,"range-height",[55_134,64_600,57_300,62_234.30]],
    [38_534,"equal-legs",[81_200,55_134,64_600]],
  ]);
  assert.doesNotMatch(globalReportChartSvg(report,{layers:{waves:true}})!,/data-wave-(?:guide|projection)/);
  assert.match(globalReportChartSvg(report,{layers:{waves:true}})!,/data-wave-pattern="converging-range" data-wave-breakout-close="52847"/);
  const dailyPlan=report.discretionaryPlan!;
  assert.equal(dailyPlan.entryReaction?.kind,"completed_break");
  assert.equal(dailyPlan.entry,55_134);
  assert.ok(Math.abs(dailyPlan.stop-56_731.2407257)<1e-6);
  assert.deepEqual(dailyPlan.targets.map(t=>t.price),[50_847,45_668,38_534]);
  assert.deepEqual(dailyPlan.executionPolicy?.targetAllocations,[.5,.3,.2]);
  assert.doesNotThrow(()=>GlobalReportSchema.parse(report));
  const prior=structuredClone(report);
  prior.snapshot.observedAt=new Date(breakdown[0]).toISOString();
  assert.ok(globalWaveOutlook(prior)!.paths.every(path=>path.objectives.every(ref=>ref.basis!=="range-height")));

  // Supply an independent retest candidate and compare its priced geometry
  // with and without the continuation targets using the same closed evidence.
  const retest=report.indicators.pivots.find(a=>a.kind==="low"&&a.price===57_300)!;
  const choice={
    side:"short",family:"breakout_retest",
    entryBasis:{kind:"reclaimed_level",timeframe,price:retest.price,knownAt:candleCloseTime(retest.confirmedAt!,timeframe)!},
  } as const;
  report.terminalSetup={version:"terminal-single-v1",bias:"short",reason:"Replay candidate",primaryCloseAt:outlook.cutoff};
  const baseline=structuredClone(report);
  delete baseline.terminalSetup!.primaryCloseAt;
  applyGlobalDiscretionaryPlan(baseline,{},true,choice);
  applyGlobalDiscretionaryPlan(report,{},true,choice);
  const plan=report.discretionaryPlan!,original=baseline.discretionaryPlan!;
  assert.deepEqual([plan.entry,plan.stop,plan.stopBasis,plan.targets[0]],[original.entry,original.stop,original.stopBasis,original.targets[0]]);
  assert.deepEqual(plan.targets.map(t=>t.price),[50_847,45_668,38_534]);
  assert.deepEqual(plan.targets.slice(1).map(t=>t.waveProjection?.method),["range-height","equal-legs"]);
  assert.equal(globalSetupAdmission(report).firstObstacleRewardRisk,globalSetupAdmission(baseline).firstObstacleRewardRisk);
  assert.doesNotThrow(()=>GlobalReportSchema.parse(report));
  const tampered=structuredClone(report);
  tampered.discretionaryPlan!.targets[1].price-=100;
  tampered.discretionaryPlan!.priceZones!.targets[1]={lower:45_568,upper:45_568};
  assert.ok(GlobalReportSchema.safeParse(tampered).error?.issues.some(issue=>issue.message.includes("Wave objectives")));
});

test("a distant daily entry falls back to the latest sourced break with wick protection",async()=>{
  const timeframe="1Dutc",observedAt="2026-12-05T15:20:06.878Z",cutoff=Date.parse(observedAt);
  const daily:Row[]=[
    [Date.UTC(2026,11,4),52_846.90,53_641.50,41_540.70,45_492.20,50_649.34209865,2_472_188_459.7275934],
    [Date.UTC(2026,11,3),58_939.50,59_642.10,50_847,52_847,50_117.96922647,2_697_159_097.4359365],
  ];
  const replay=(quote:number)=>createTerminalMarketSnapshot({
    instId,timeframe,now:cutoff,
    loadMarket:async({timeframe:bar=timeframe,candleLimit})=>({
      instId,bar,source:"okx-public-spot",fetchedAt:observedAt,summary:null,
      ticker:{instId,last:quote,priceCurrency:"USDT",ts:String(cutoff),open24h:0,high24h:0,low24h:0,vol24h:0,volCcy24h:0,change24hPct:0},
      candles:(bar===timeframe?[...daily,...fixture.frames[bar]]:fixture.frames[bar]).slice(0,candleLimit).reverse()
        .map(([ts,open,high,low,close,volume,quoteVolume])=>({ts,open,high,low,close,volume,volumeCcy:quoteVolume,quoteVolume,confirmed:true})),
    }),
    loadParticipation:async()=>({capture:null,derivatives:{instId:`${instId}-SWAP`,knownAt:0},liquidity:{knownAt:0}}),
  }).catch(error=>{throw error.sourceCause??error;});
  const [{report},{report:aboveTarget}]=await Promise.all([replay(42_777.50),replay(46_000)]);
  const plan=report.discretionaryPlan;
  assert.ok(plan,report.terminalSetup?.rejection);
  assert.deepEqual(plan,aboveTarget.discretionaryPlan);
  assert.equal(plan.side,"short");
  assert.equal(plan.entry,50_847);
  assert.equal(plan.entryReaction?.level?.reference,"previous-candle");
  assert.equal(plan.entryReaction?.level?.anchorTs,daily[1][0]);
  assert.equal(plan.entryReaction?.level?.knownAt,daily[0][0]);
  assert.equal(plan.stopBasis.price,53_641.50);
  assert.ok(Math.abs(plan.stop-54_407.6294124)<1e-5);
  assert.deepEqual(plan.priceZones?.targets[0],{lower:41_540.7,upper:45_492.2});
  assert.equal(plan.targets[1]?.price,38_534);
  const projectedBand=plan.priceZones?.targets[1];
  assert.ok(projectedBand&&projectedBand.lower<38_534);
  assert.equal(projectedBand.upper,38_534,"The original measured price remains the contact edge");
  assert.equal(plan.priceZones?.targetBandMethod,"terminal-atr14-v1");
  const tamperedBand=structuredClone(report);
  delete tamperedBand.scenario;
  tamperedBand.discretionaryPlan!.priceZones!.targets[1].lower-=100;
  assert.equal(GlobalReportSchema.safeParse(tamperedBand).success,false);
  assert.equal(report.alternatePlan,undefined);
  assert.deepEqual(globalSetupAdmission(aboveTarget).blockers,["recovery_priority"]);
  assert.deepEqual(globalSetupAdmission(report).blockers,["objective_already_reached","distant_short","recovery_priority"]);
  const altered=structuredClone(report);
  altered.discretionaryPlan!.entryReaction!.level!.anchorTs-=86_400_000;
  assert.equal(GlobalReportSchema.safeParse(altered).success,false);
});

test("a completed BTC hourly reclaim can qualify a single tactical long against the wider downtrend",()=>{
  const input=JSON.parse(gunzipSync(readFileSync(new URL("./terminalTacticalReclaim.fixture.json.gz",import.meta.url))).toString()) as Pick<Parameters<typeof prepareGlobalReport>[0],"market"|"hierarchyMarkets"|"contextMarket">;
  const replay=()=>prepareGlobalReport({...input,tier:"premium",decisionVersion:"decision-v5",targetPolicy:"active-zones-v1",terminal:"primary-close"});
  const r=replay(),p=r.discretionaryPlan!;
  assert.equal(r.terminalSetup?.bias,"long");
  assert.equal(r.terminalSetup?.contextUse,"advisory");
  const higher=r.hierarchy?.find(row=>row.timeframe==="4H");
  assert.ok(higher?.price!=null&&higher.sma55!=null&&higher.smaChange!=null&&higher.price<higher.sma55&&higher.smaChange<0);
  assert.equal(p.evidence?.kind,"held_reclaim");
  assert.equal(p.entry,41_540.70);
  assert.equal(p.stopBasis.price,40_787.10);
  assert.ok(Math.abs(p.stop-40_473.8808188)<1e-6);
  assert.deepEqual(p.priceZones?.targets,[{lower:42_948.40,upper:43_919.30},{lower:45_195.30,upper:45_437.20},{lower:48_989.90,upper:49_719.60}]);
  assert.equal(p.executionPolicy?.mode,"passive_limit");
  assert.equal(r.alternatePlan,undefined);
  assert.ok(globalDecision(r).limitPlanReady);
  const svg=globalReportChartSvg(r,{layers:{waves:true},waveQuote:r.currentMarket!.quote!.price})!;
  assert.match(svg,/data-wave-pattern="swing-reclaim" data-reclaim-level="41540.7"/);
  assert.doesNotMatch(svg,/data-wave-(?:guide|projection)/);
  const tampered=structuredClone(r);
  tampered.discretionaryPlan!.executionPolicy!.expiresAt+=3_600_000;
  assert.equal(GlobalReportSchema.safeParse(tampered).success,false);
  const heldClosed=p.evidence!.completedAt;
  input.market.fetchedAt=new Date(heldClosed-1).toISOString();
  assert.notEqual(replay().discretionaryPlan?.evidence?.kind,"held_reclaim");
  const next={ts:heldClosed,open:42_948.4,low:42_180,high:43_100,close:42_300,volume:1_400,confirmed:true};
  input.market={...input.market,fetchedAt:new Date(heldClosed+3_600_001).toISOString(),ticker:{...input.market.ticker,last:42_300,ts:String(heldClosed+3_600_001)},candles:[...input.market.candles,next]};
  const passed=replay();
  assert.equal(passed.discretionaryPlan?.entry,p.entry);
  assert.equal(passed.discretionaryPlan?.stop,p.stop);
  assert.ok(globalSetupAdmission(passed).blockers.includes("objective_already_reached"));
  assert.equal(globalDecision(passed).limitPlanReady,false);
});

test("a later completed BTC higher low supplies a retest while recovery holds",()=>{
  const input=JSON.parse(gunzipSync(readFileSync(new URL("./terminalTacticalReclaim.fixture.json.gz",import.meta.url))).toString()) as Pick<Parameters<typeof prepareGlobalReport>[0],"market"|"hierarchyMarkets"|"contextMarket">;
  const more=[
    [15,42948.4,43139.1,42000,42268.3,1709.67993606],
    [16,42264.9,43500,42007.9,43368.9,1622.66867235],
    [17,43364.6,44999,42805.8,44414.3,2378.23933511],
    [18,44419.4,44673.7,43287.2,43576.4,1064.64444252],
  ].map(([hour,open,high,low,close,volume])=>({ts:Date.UTC(2026,11,5,hour),open,high,low,close,volume,confirmed:true}));
  const at=Date.UTC(2026,11,5,19,19,43),fetchedAt=new Date(at).toISOString();
  const replay=(last:number)=>prepareGlobalReport({...input,market:{...input.market,fetchedAt,ticker:{...input.market.ticker,last,ts:String(at)},candles:[...input.market.candles,...more]},tier:"premium",decisionVersion:"decision-v5",targetPolicy:"active-zones-v1",terminal:"primary-close"});
  const qualified=replay(43_576.4),moved=replay(43_197.4);
  const plan=qualified.discretionaryPlan;
  assert.ok(plan,qualified.terminalSetup?.rejection);
  assert.equal(plan.side,"long");
  assert.equal(plan.entry,43_364.6);
  assert.equal(plan.stop,42_489.8634107);
  assert.ok(globalSetupAdmission(qualified).geometryEligible);
  assert.deepEqual(moved.discretionaryPlan,plan);
  assert.ok(globalSetupAdmission(moved).blockers.includes("passive_entry_passed"));
});
