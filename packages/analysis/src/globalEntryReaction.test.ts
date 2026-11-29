import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {globalEntryReactions} from "./globalEntryReaction.js";
import {prepareGlobalReport,globalContextTimeframe} from "./globalReport.js";
import {globalEntryStudyObstacles,globalEntryOpposition} from "./globalRouteObstacles.js";
import {GlobalReportSchema,candleCloseTime,globalPrimaryTargetFirstContact,globalPrimaryStructuralObstacles,globalCanonicalStructuralTargets,type GlobalReport} from "@pulse/schemas";

const HOUR=3600000,BORN=Date.UTC(2026,10,17,12);
test("canonical source selection retains a distinct far zone edge after an overlapping same-price pivot in both directions",()=>{
  for(const reflected of [false,true]){
    const side=reflected?"long":"short",p=(n:number)=>reflected?200-n:n;
    const candles=[{ts:0,open:p(94),close:p(95),low:p(reflected?96:90),high:p(reflected?90:96)},
      {ts:HOUR,open:p(92),close:p(93),low:p(reflected?94:80),high:p(reflected?80:94)},
      {ts:2*HOUR,open:p(101),close:p(100),low:p(reflected?102:99),high:p(reflected?99:102)}];
    const zones=[{role:reflected?"resistance":"support",startTs:2*HOUR,knownAt:3*HOUR,lower:p(reflected?110:80),upper:p(reflected?80:110)}];
    const pivots=[{ts:0,price:p(90),kind:reflected?"high":"low",confirmedAt:0},{ts:HOUR,price:p(80),kind:reflected?"high":"low",confirmedAt:HOUR}];
    const raw=globalPrimaryStructuralObstacles(side,100,2,3*HOUR,candles,zones,pivots,"1H");
    assert.equal(raw.filter(t=>t.price===p(80)).length,2,"Do not deduplicate distinct causal witnesses before interval selection");
    const targets=globalCanonicalStructuralTargets(side,100,raw,candles,zones,pivots,"1H");
    assert.deepEqual(targets.map(t=>[t.price,t.basis]),[[p(90),"confirmed_swing"],[p(80),"structure_zone"]]);
    assert.equal(targets[1].anchorTs,2*HOUR);assert.equal(targets[1].knownAt,3*HOUR);
    assert.equal(globalPrimaryTargetFirstContact(side,100,targets[1],candles,zones),p(80),"A real far edge retains a point rather than claiming the opposing band's facing edge");
    assert.equal(globalEntryOpposition({horizonContext:{zones}} as GlobalReport,side,{lower:100,upper:100}).length,1,"Source provenance does not waive the blocked entry overlap");
  }
});
function fixture():GlobalReport{
  return {snapshot:{observedAt:new Date(BORN).toISOString(),source:"okx-public-spot",pricePrecision:2},currentMarket:{quote:{price:99,ts:BORN}},entryStudy:{status:"available",observedAt:new Date(BORN).toISOString(),source:"okx-public-spot",timeframe:"4H",atr:[{ts:BORN-4*HOUR,value:4}],candles:[
    {ts:BORN-8*HOUR,open:104,high:107,low:99,close:103,volume:1,confirmed:true},
    {ts:BORN-4*HOUR,open:103,high:105,low:98,close:100,volume:1,confirmed:true},
  ]}} as GlobalReport;
}

test("a daily plan can inspect the actual 4H rejection without moving entry to a distant daily EMA",()=>{
  const report=fixture(),before=structuredClone(report),[p]=globalEntryReactions(report);
  assert.equal(p.side,"short");assert.equal(p.timeframe,"4H");assert.equal(p.entry,103);
  assert.equal(p.invalidation,105);assert.equal(p.stop,105.8);assert.equal(p.atr.value,4);
  assert.equal(p.knownAt,BORN);assert.equal(p.expiresAt,BORN+16*4*HOUR);
  assert.deepEqual(report,before);
});

test("reflection creates a source-backed buy limit with reflected protection",()=>{
  const report=fixture();report.currentMarket!.quote!.price=201;
  report.entryStudy!.candles=report.entryStudy!.candles.map(c=>({...c,open:300-c.open,high:300-c.low,low:300-c.high,close:300-c.close}));
  const [p]=globalEntryReactions(report);assert.equal(p.side,"long");assert.equal(p.entry,197);assert.equal(p.stop,194.2);
});

test("an executed-frame sweep and reclaim gives an independent opposing location without another candle",()=>{
  const report=fixture();
  report.entryStudy!.candles[1]={ts:BORN-4*HOUR,open:103,high:109,low:98,close:100,volume:1,confirmed:true};
  const [short]=globalEntryReactions(report);
  assert.equal(short.kind,"completed_sweep");assert.equal(short.entry,103);assert.equal(short.invalidation,109);assert.equal(short.stop,109.8);
  report.currentMarket!.quote!.price=201;
  report.entryStudy!.candles=report.entryStudy!.candles.map(c=>({...c,open:300-c.open,high:300-c.low,low:300-c.high,close:300-c.close}));
  const [long]=globalEntryReactions(report);assert.equal(long.kind,"completed_sweep");assert.equal(long.side,"long");assert.equal(long.entry,197);
});

test("unconfirmed and not-yet-closed bars or ATR values cannot supply a current location",()=>{
  for(const mutate of [(r:GlobalReport)=>{r.entryStudy!.candles[1].confirmed=false},(r:GlobalReport)=>{r.entryStudy!.candles[1].ts+=1},(r:GlobalReport)=>{r.entryStudy!.atr[0].ts+=1}]){
    const report=fixture();mutate(report);assert.deepEqual(globalEntryReactions(report),[]);
  }
});

test("a later failure invalidates the source, and missing source intervals cannot prove a held reaction",()=>{
  for(const next of [{ts:BORN,open:100,high:106,low:99,close:105.5,volume:1,confirmed:true},{ts:BORN+4*HOUR,open:100,high:102,low:99,close:100,volume:1,confirmed:true}]){
    const report=fixture();report.snapshot.observedAt=new Date(BORN+8*HOUR).toISOString();report.entryStudy!.observedAt=report.snapshot.observedAt;report.currentMarket!.quote!.ts=BORN+8*HOUR;report.entryStudy!.candles.push(next);
    assert.ok(!globalEntryReactions(report).some(p=>p.anchorTs===BORN-4*HOUR));
  }
});

test("source expiry cannot be reset by a newer report clock",()=>{
  const report=fixture();report.snapshot.observedAt=new Date(BORN+16*4*HOUR).toISOString();report.entryStudy!.observedAt=report.snapshot.observedAt;report.currentMarket!.quote!.ts=BORN+16*4*HOUR;
  assert.deepEqual(globalEntryReactions(report),[]);
});

test("a later ATR cannot change protection and a future quote cannot choose the passive side",()=>{
  const report=fixture(),before=globalEntryReactions(report)[0];
  report.entryStudy!.atr.push({ts:BORN,value:100});
  report.currentMarket!.quote={price:200,ts:BORN+1};
  assert.deepEqual(globalEntryReactions(report)[0],{...before,referencePrice:100});
});

test("a completed break uses the previously known boundary, not the impulse open, with reflected stops",()=>{
  const r=fixture(),s=r.entryStudy!;
  s.pivots=[{id:"known-low",kind:"low",price:102,ts:BORN-16*HOUR,confirmedAt:BORN-12*HOUR}];
  const p=globalEntryReactions(r).find(p=>p.kind==="completed_break")!;
  assert.equal(p.entry,102);assert.equal(p.invalidation,102);assert.equal(p.stop,104);assert.equal(p.level!.knownAt,BORN-8*HOUR);
  s.pivots[0].confirmedAt=BORN-4*HOUR;
  assert.ok(!globalEntryReactions(r).some(p=>p.kind==="completed_break"),"A pivot learned at the break close was not available before the break");
});

test("a study obstacle inside the first primary wick cannot displace that primary objective in either direction",()=>{
  // This development-period construction failure predates outcome evaluation.
  // Rebuild its exact causal inputs from the checked-in public-price archive.
  type Row=[number,number,number,number,number,number];
  const archive=JSON.parse(gunzipSync(readFileSync(new URL("../../../docs/backtests/data/btc-okx-20261020.json.gz",import.meta.url))).toString()) as {frames:Record<string,Row[]>};
  const at=Date.UTC(2025,9,21,8),fifteen=archive.frames["15m"].filter(c=>c[0]+900000<=at);
  const aggregate=(size:number):Row[]=>{
    const duration=size*900000,groups=new Map<number,Row[]>();
    for(const c of fifteen){const start=Math.floor(c[0]/duration)*duration,g=groups.get(start)??[];g.push(c);groups.set(start,g);}
    return [...groups].flatMap(([ts,g])=>g.length===size&&g.every((c,i)=>c[0]===ts+i*900000)?[[ts,g[0][1],Math.max(...g.map(c=>c[2])),Math.min(...g.map(c=>c[3])),g.at(-1)![4],g.reduce((sum,c)=>sum+c[5],0)] as Row]:[]);
  };
  const raw={...archive.frames,"1H":aggregate(4),"4H":aggregate(16)};
  for(const reflected of [false,true]){
    const p=(value:number)=>reflected?300000-value:value;
    const markets=Object.entries(raw).map(([bar,rows])=>({bar,instId:"BTC-USDT",source:"okx-public-spot",fetchedAt:new Date(at).toISOString(),ticker:{priceCurrency:"USDT",last:p(fifteen.at(-1)![4]),ts:String(at)},candles:rows.filter(c=>(candleCloseTime(c[0],bar)??Infinity)<=at).slice(-520).map(([ts,open,high,low,close,volume])=>({ts,open:p(open),high:p(reflected?low:high),low:p(reflected?high:low),close:p(close),volume,confirmed:true}))}));
    const r=prepareGlobalReport({market:markets.find(m=>m.bar==="1Dutc")!,contextMarket:markets.find(m=>m.bar===globalContextTimeframe("1Dutc")),hierarchyMarkets:markets,tier:"premium",lang:"en"}),plan=r.discretionaryPlan!;
    assert.equal(plan.side,reflected?"long":"short");assert.equal(plan.entryBasis.kind,"entry_reaction");
    const inside=p(107652),expected=p(107421.4),contact=p(108262.1);
    assert.ok(globalEntryStudyObstacles(r,plan.side).some(t=>t.price===inside),"Retain the real study obstacle as evidence");
    assert.equal(plan.targets[0].timeframe,"1Dutc");assert.equal(plan.targets[0].price,expected,"The first primary objective cannot be silently skipped");
    assert.equal(globalPrimaryTargetFirstContact(plan.side,plan.entryBasis.price,plan.targets[0],r.candles,r.horizonContext?.zones),contact);
    assert.ok(inside>=plan.priceZones!.targets[0].lower&&inside<=plan.priceZones!.targets[0].upper,"The study point is already inside the earlier primary target interval");
    assert.equal(plan.targets.length,3);assert.ok(plan.targets.every(t=>t.timeframe==="1Dutc"));
    assert.deepEqual(plan.executionPolicy!.targetAllocations,[.5,.3,.2]);assert.equal(plan.executionPolicy!.targetAllocations.reduce((sum,a)=>sum+a,0),1);
    assert.equal(GlobalReportSchema.safeParse(r).success,true);
  }
});

test("an unconstructible break direction cannot make a same-side reaction the core plan's alternate",()=>{
  type Row=[number,number,number,number,number,number];
  const dir=new URL("../../../docs/backtests/strategy-research-v2/data/",import.meta.url);
  const archive=JSON.parse(gunzipSync(readFileSync(new URL("BTCUSDT.json.gz",dir))).toString()) as {datasets:Record<string,Row[]>};
  const context=JSON.parse(gunzipSync(readFileSync(new URL("BTCUSDT-context.json.gz",dir))).toString()) as {rows:Row[]};
  const at=1733414400000,day=24*HOUR;
  const daily=[...context.rows,...archive.datasets["1d"]].filter((c,i,all)=>all.findIndex(b=>b[0]===c[0])===i).sort((a,b)=>a[0]-b[0]);
  const aggregate=(rows:Row[],start:(ts:number)=>number):Row[]=>{
    const groups=new Map<number,Row[]>();for(const c of rows){const ts=start(c[0]),g=groups.get(ts)??[];g.push(c);groups.set(ts,g);}
    return [...groups].map(([ts,g])=>[ts,g[0][1],Math.max(...g.map(c=>c[2])),Math.min(...g.map(c=>c[3])),g.at(-1)![4],g.reduce((sum,c)=>sum+c[5],0)]);
  };
  const raw={"1H":aggregate(archive.datasets["15m"],ts=>Math.floor(ts/HOUR)*HOUR),"4H":aggregate(archive.datasets["15m"],ts=>Math.floor(ts/(4*HOUR))*4*HOUR),"1Dutc":daily,"1Wutc":aggregate(daily,ts=>Math.floor((ts-4*day)/(7*day))*7*day+4*day),"1Mutc":aggregate(daily,ts=>{const d=new Date(ts);return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1);})};
  const last=archive.datasets["15m"].filter(c=>c[0]+900000<=at).at(-1)!;
  for(const reflected of [false,true]){
    const p=(value:number)=>reflected?300000-value:value;
    const markets=Object.entries(raw).map(([bar,rows])=>({bar,instId:"BTC-USDT",source:"binance-public-spot",fetchedAt:new Date(at).toISOString(),ticker:{priceCurrency:"USDT",last:p(last[4]),ts:String(at)},candles:rows.filter(c=>(candleCloseTime(c[0],bar)??Infinity)<=at).slice(-520).map(([ts,open,high,low,close,volume])=>({ts,open:p(open),high:p(reflected?low:high),low:p(reflected?high:low),close:p(close),volume,confirmed:true}))}));
    const r=prepareGlobalReport({market:markets.find(m=>m.bar==="1Dutc")!,contextMarket:markets.find(m=>m.bar===globalContextTimeframe("1Dutc")),hierarchyMarkets:markets,tier:"premium",lang:"en"});
    const plan=r.discretionaryPlan!,desired=reflected?"short":"long";
    assert.ok(globalEntryReactions(r).some(c=>c.kind==="completed_break"&&c.side===desired));
    assert.equal(plan.side,reflected?"long":"short");assert.equal(plan.entryBasis.kind,"structure_zone","No primary objective can construct the requested break plan");
    assert.ok(!r.alternatePlan||r.alternatePlan.side!==plan.side);
    assert.equal(GlobalReportSchema.safeParse(r).success,true);
  }
});
