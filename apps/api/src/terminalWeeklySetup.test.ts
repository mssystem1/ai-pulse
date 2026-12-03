import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {gunzipSync} from "node:zlib";
import {advanceGlobalScenario,createTerminalMarketSnapshot} from "@pulse/analysis";
import {loadConfig,type AppConfig} from "@pulse/config";
import {GlobalReportSchema} from "@pulse/schemas";
import {globalReportChartSvg} from "@pulse/domain";
import {globalScenarioStorageKey,globalScenarioStore,MemoryGlobalScenarioStorage,type GlobalScenarioRecord} from "./globalScenarioStore.js";
import {TerminalRuntime} from "./terminalRuntime.js";

type CandleRow=[number,number,number,number,number,number,number];
function fixture<T>(path:string):T{
  return JSON.parse(gunzipSync(readFileSync(new URL(path,import.meta.url))).toString()) as T;
}
const {record,rows}=fixture<{record:GlobalScenarioRecord;rows:CandleRow[]}>("./terminalWeeklySetup.fixture.json.gz");
const market=fixture<{observedAt:string;quote:number;frames:Record<string,CandleRow[]>}>("../../../packages/analysis/src/terminalMarketSelloff.fixture.json.gz");
const {observedAt}=market,now=Date.parse(observedAt),instId="BTC-USDT";
const owner="0x1111111111111111111111111111111111111111",other="0x2222222222222222222222222222222222222222";
const scope={ownerWallet:owner,networkKey:"terminal"},scenarioId=record.snapshot.scenarioId;
const candle=([ts,open,high,low,close,volume,quoteVolume]:CandleRow)=>({ts,open,high,low,close,volume,volumeCcy:quoteVolume,quoteVolume,confirmed:true});
const snapshot=createTerminalMarketSnapshot({
  instId,timeframe:"1Wutc",now,
  loadMarket:async({timeframe:bar="1Wutc",candleLimit})=>({
    instId,bar,source:"okx-public-spot",fetchedAt:observedAt,summary:null,
    ticker:{instId,last:market.quote,priceCurrency:"USDT",ts:String(now),open24h:0,high24h:0,low24h:0,vol24h:0,volCcy24h:0,change24hPct:0},
    candles:market.frames[bar].slice(0,candleLimit).reverse().map(candle),
  }),
  loadParticipation:async()=>({capture:null,derivatives:{instId:`${instId}-SWAP`,knownAt:0},liquidity:{knownAt:0}}),
});

test("a refreshed weekly chart restores the published short and resolves its daily ambiguity",async()=>{
  const cfg:AppConfig={...loadConfig(),NODE_ENV:"test",QUEUE_PROVIDER:"memory",STORAGE_PROVIDER:"memory",PERSISTENCE_NAMESPACE:"weekly-scenario-test"};
  const raw=await snapshot;
  assert.equal(raw.report.strategy?.entryTimeframe,"1Wutc");
  assert.notEqual(raw.report.scenario?.scenarioId,scenarioId);
  const storage=new MemoryGlobalScenarioStorage(),scenarios=globalScenarioStore(storage);
  await storage.compareAndSet(globalScenarioStorageKey("pulse",scope,scenarioId),0,record,60);
  const definition={...record.snapshot.definition,sourceKey:"competing-weekly-revision",createdAt:record.snapshot.startedAt+1};
  const at=Date.parse("2026-12-01T17:15:00Z");
  const simultaneous=record.snapshot.events.filter(e=>e.kind==="entry_touch"||e.kind==="target_touch").map(e=>({...e,at,candleTs:at-300_000}));
  const competing=advanceGlobalScenario(definition,null,simultaneous,at);
  assert.equal(competing.outcome?.kind,"ambiguous_bar");
  await storage.compareAndSet(globalScenarioStorageKey("pulse",scope,competing.scenarioId),0,{...record,snapshot:competing},60);
  let reads=0;
  const runtime=new TerminalRuntime(cfg,{scenarios,weeklyHistoryCandles:async(asset,bar,limit,before)=>{
    assert.equal(asset,instId);
    assert.equal(bar,"5m");
    reads++;
    return rows.filter(r=>r[0]<before).slice(-limit).map(candle);
  }});
  await runtime.store.mutate(owner,value=>{value.weeklySetupIds={[instId]:competing.scenarioId};});
  const first=await runtime.bindOwnerSnapshot(owner,raw);
  const s=first.report.scenario;
  assert.equal(s?.revisionId,record.snapshot.revisionId);
  assert.equal(s?.startedAt,record.snapshot.startedAt);
  assert.equal(s?.state,"entry_observed");
  assert.equal(s?.entryObservedAt,Date.parse("2026-12-01T03:50:00Z"));
  assert.deepEqual(s?.exits.map(e=>e.targetId),["tp1","tp2"]);
  assert.equal(s?.exits[0].at,Date.parse("2026-12-01T22:40:00Z"));
  assert.equal(s?.exits[1].at,Date.parse("2026-12-01T23:25:00Z"));
  assert.ok(Math.abs(s!.remainingFraction-.2)<1e-12);
  assert.equal(first.report.discretionaryPlan?.entry,60574.5);
  assert.equal(first.report.discretionaryPlan?.stop,62835.9390337);
  assert.deepEqual(first.report.discretionaryPlan?.priceZones?.targets,record.boundPlan?.priceZones?.targets);
  assert.deepEqual(first.report.discretionaryPlan?.priceZones?.targets[2],{lower:39566.8,upper:43172.1});
  assert.equal(GlobalReportSchema.safeParse(first.report).success,true);
  assert.equal(first.report.terminalSetup?.retainedWeekly,true);
  assert.match(globalReportChartSvg(first.report)??"",/SHORT \/ ENTRY OBSERVED/);
  assert.deepEqual((await scenarios.get(scope,scenarioId))?.refinement,{ambiguousAt:Date.parse("2026-12-02T00:00:00Z"),verifiedThrough:Date.parse("2026-12-03T18:50:00Z"),interval:"5m"});
  assert.equal((await runtime.store.get(owner)).weeklySetupIds?.[instId],scenarioId);
  const proofReads=reads;
  assert.ok(proofReads>0);
  assert.equal((await runtime.bindOwnerSnapshot(owner,raw)).report.scenario?.revisionId,s?.revisionId);
  assert.equal(reads,proofReads,"Reopening the chart cannot refetch the already verified history");
  const otherReport=(await runtime.bindOwnerSnapshot(other,raw)).report;
  assert.equal(otherReport.terminalSetup?.retainedWeekly,undefined);
  assert.notEqual(otherReport.scenario?.scenarioId,scenarioId);
  assert.notEqual(raw.report.scenario?.revisionId,s?.revisionId);
});

test("incomplete five-minute history preserves the archived weekly outcome and prices",async()=>{
  const cfg:AppConfig={...loadConfig(),NODE_ENV:"test",QUEUE_PROVIDER:"memory",STORAGE_PROVIDER:"memory",PERSISTENCE_NAMESPACE:"weekly-gap-test"};
  const storage=new MemoryGlobalScenarioStorage(),scenarios=globalScenarioStore(storage);
  await storage.compareAndSet(globalScenarioStorageKey("pulse",scope,scenarioId),0,record,60);
  const runtime=new TerminalRuntime(cfg,{scenarios,weeklyHistoryCandles:async()=>[]});
  const outcome=await runtime.bindOwnerSnapshot(owner,await snapshot);
  assert.equal(outcome.report.scenario?.outcome?.kind,"ambiguous_bar");
  assert.equal(outcome.report.discretionaryPlan?.entry,record.boundPlan?.entry);
  assert.deepEqual(outcome.report.discretionaryPlan?.targets,record.boundPlan?.targets);
  assert.equal((await scenarios.get(scope,scenarioId))?.refinement,undefined);
});
