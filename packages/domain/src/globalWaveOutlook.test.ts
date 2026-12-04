import test from "node:test";
import assert from "node:assert/strict";
import type {GlobalAnchor} from "@pulse/schemas";
import {globalDesignFixture} from "./globalReport.fixtures.js";
import {globalWaveOutlook} from "./globalWaveOutlook.js";
import {globalChartAnnotations} from "./globalChart.js";

function fixture(timeframe:"1Dutc"|"1Wutc",direction:"up"|"down"="up"){
  const report=globalDesignFixture("pro"),start=Date.UTC(2025,0,6),period=(timeframe==="1Wutc"?7:1)*86_400_000;
  const invert=(price:number)=>direction==="up"?price:200-price;
  report.snapshot.timeframe=timeframe;
  report.snapshot.observedAt=new Date(start+25*period).toISOString();
  report.candles=Array.from({length:25},(_,i)=>{
    const [low,high]=i===4?[101,130]:i===12?[100,108]:i===15?[104,110]:i===20?[105,109]:[107,109];
    return {ts:start+i*period,open:invert(107),close:invert(108),low:Math.min(invert(low),invert(high)),high:Math.max(invert(low),invert(high)),volume:i===24?20:10,confirmed:true};
  });
  const anchor=(i:number,kind:"high"|"low",price:number,label?:string):GlobalAnchor=>({id:`swing-${i}`,ts:start+i*period,kind:direction==="up"?kind:kind==="high"?"low":"high",price:invert(price),confirmedAt:start+(i+1)*period,label});
  const anchors=[anchor(12,"low",100,"0"),anchor(15,"high",110,"1"),anchor(20,"low",105,"2")];
  report.waveCount={id:"saved-count",status:"candidate",structure:"impulse",direction,degree:"local",activeWave:"2?",anchors,invalidationLevelId:null,validation:[]};
  report.indicators.pivots=[anchor(4,"high",130),...anchors];
  return {report,invert,period};
}

for(const frame of ["1Dutc","1Wutc"] as const)for(const direction of ["up","down"] as const)test(`${frame} ${direction} wave 3 has a same-frame trigger, extension, and invalidation`,()=>{
  const {report,invert}=fixture(frame,direction),before=structuredClone(report);
  const outlook=globalWaveOutlook(report)!,path=outlook.paths[0];
  assert.equal(outlook.phase,"wave-two");
  assert.equal(path.direction,direction);
  assert.equal(path.trigger.price,invert(110));
  assert.equal(path.objectives[0]?.price,invert(121.18));
  assert.equal(path.objectives[0]?.basis,"wave-extension");
  assert.equal(path.objectives[1]?.price,invert(130));
  assert.equal(path.brokenAtClose,false);
  assert.equal(outlook.invalidation?.price,invert(100));
  assert.equal(outlook.volumeRatio,2);
  assert.equal(outlook.closePosition,.5);
  assert.deepEqual(report,before);
});

test("only a completed primary close can record a wave break and a touched origin retires the count",()=>{
  const {report,period}=fixture("1Wutc"),last=report.candles.at(-1)!;
  report.candles.push({...last,ts:last.ts+period,close:112,high:113,volume:500,confirmed:false});
  assert.equal(globalWaveOutlook(report)!.paths[0].brokenAtClose,false);
  last.high=113;last.close=112;
  assert.equal(globalWaveOutlook(report)!.paths[0].brokenAtClose,true);
  last.low=99;
  const invalid=globalWaveOutlook(report)!;
  assert.equal(invalid.phase,"confirmed-swings");
  assert.equal(invalid.anchors.length,0);
  assert.equal(invalid.invalidation,undefined);
  assert.ok(invalid.paths.every(path=>path.objectives.every(ref=>ref.basis!=="wave-extension")));
});

test("the native and exported chart renderer restores weekly labels and price guides on selection",()=>{
  const {report,period}=fixture("1Wutc");
  report.terminalSetup={version:"terminal-single-v1",bias:"neutral",reason:"Chart fixture."};
  const geometry={x:(ts:number)=>10+(ts-report.candles[0].ts)/period*20,y:(price:number)=>170-(price-100)*2,left:0,right:720,historyEnd:490,top:0,bottom:300};
  const svg=globalChartAnnotations(report,geometry,{layers:{waves:true}});
  assert.match(svg,/data-wave-label="swing-20"/);
  assert.match(svg,/data-wave-guide="objective" data-wave-side="up"/);
  assert.match(svg,/data-wave-projection="up" data-wave-gate="110" data-wave-targets="121.18,130"/);
  assert.match(globalChartAnnotations(report,geometry,{layers:{waves:true},waveQuote:122,showScenarios:false}),/data-wave-targets="130"/);
  assert.doesNotMatch(globalChartAnnotations(report,geometry,{layers:{waves:false}}),/data-wave-(?:label|guide|projection)/);
});
