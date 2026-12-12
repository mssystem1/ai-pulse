import test from "node:test";
import assert from "node:assert/strict";
import {globalDesignFixture} from "./globalReport.fixtures.js";
import {globalTradeAnnotations} from "./globalTradeAnnotations.js";
import {globalChartAnnotations,globalReportChartSvg,type GlobalChartCoordinates} from "./globalChart.js";
import {globalStructuralWindow,terminalFibonacciRange} from "./globalViewport.js";
import {themeGlobalChartSvg} from "./globalChartAppearance.js";

/** Synthetic display geometry only, not historical evidence or a strategy. */
function fixture(){
  const report=globalDesignFixture("pro"),ts=report.candles.at(-1)!.ts;
  report.decisionVersion="decision-v5";
  report.discretionaryPlan={version:"discretionary-plan-v7",side:"long",family:"level_retest",objectiveTimeframe:"1H",requiresNewTestAfter:Date.parse(report.snapshot.observedAt),entry:80,stop:77,
    entryBasis:{kind:"structure_zone",timeframe:"1H",knownAt:ts,price:80},stopBasis:{timeframe:"1H",anchorTs:ts,knownAt:ts,price:78},reference:{timeframe:"15m",candleTs:ts,completedAt:ts+900000,price:81},
    priceZones:{version:"price-zones-v1",entry:{lower:78,upper:80,sourceLower:78,sourceUpper:80,sourcePrice:80},stop:{lower:77,upper:78},targets:[{lower:86,upper:88},{lower:96,upper:98}],payoffFloor:1,payoffLimited:false},
    targets:[88,98].map(price=>({price,timeframe:"1H" as const,anchorTs:ts,knownAt:ts,basis:"observed_extreme" as const})),barriers:[]};
  return report;
}
const attributes=(tag:string)=>Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(m=>[m[1],m[2]]));
const rects=(svg:string)=>[...svg.matchAll(/<rect\b[^>]*>/g)].map(m=>attributes(m[0]));
const geometry:GlobalChartCoordinates={left:62,right:1110,historyEnd:818,top:132,bottom:548,x:()=>100,y:price=>600-price*3};

test("Terminal Fibonacci anchors to primary history and renders extensions across the entire chart",()=>{
  const report=fixture();
  report.terminalSetup={version:"terminal-single-v1",bias:"neutral",reason:"Fixture"};
  report.snapshot.timeframe="1Wutc";
  const week=604_800_000,start=Date.UTC(2023,0,2);
  report.candles=report.candles.slice(0,160).map((c,index)=>({...c,ts:start+index*week,low:index===5?40:65,high:index===60?140:100}));
  report.snapshot.observedAt=new Date(start+160*week).toISOString();
  const range=terminalFibonacciRange(report)!;
  assert.equal(range.a.ts,report.candles[5].ts);
  assert.equal(range.b.ts,report.candles[60].ts);
  assert.equal(range.levels.find(l=>l.kind==="retracement"&&l.ratio===.5)?.price,90);
  assert.equal(range.levels.find(l=>l.kind==="extension"&&l.ratio===1.618)?.price,201.8);
  assert.ok(Math.abs(range.levels.find(l=>l.kind==="extension"&&l.ratio===4.236)!.price-463.6)<1e-8);
  assert.ok(range.levels.every(l=>l.price>0));
  assert.equal(globalStructuralWindow(report,true),156);
  const complete=globalReportChartSvg(report,{layers:{fibonacci:true},fitFibonacci:true})!;
  assert.match(complete,/data-fib-kind="extension" data-fib-ratio="4.236"/);
  const before=JSON.stringify(report);
  const line=globalChartAnnotations(report,{...geometry,plotRight:1200,y:price=>500-price*.75},{layers:{fibonacci:true}});
  assert.match(line,/data-fib-kind="extension" data-fib-ratio="1.618"[^>]*>.*?<line x1="62"[^>]*x2="1200"[^>]*stroke-dasharray="5 4"/);
  assert.doesNotMatch(globalChartAnnotations(report,geometry,{layers:{fibonacci:false}}),/data-fib-kind=/);
  assert.equal(JSON.stringify(report),before);
  report.candles=report.candles.map((c,index)=>({...c,low:index===60?40:65,high:index===5?140:100}));
  const falling=terminalFibonacciRange(report)!;
  assert.equal(falling.a.price,140);
  assert.equal(falling.b.price,40);
  assert.equal(falling.levels.find(l=>l.kind==="external"&&l.ratio===1.618)?.price,201.8);
});

test("Terminal Fibonacci bounds each timeframe and excludes old and forming extremes",()=>{
  const profiles=[
    ["15m",48,900_000,1.618], ["1H",48,3_600_000,1.618], ["4H",42,14_400_000,2.618],
    ["1Dutc",60,86_400_000,4.236], ["1Wutc",156,604_800_000,4.236],
  ] as const;
  for(const [timeframe,bars,interval,maxRatio] of profiles){
    const report=fixture(),start=Date.UTC(2023,0,2),template=report.candles[0];
    report.terminalSetup={version:"terminal-single-v1",bias:"neutral",reason:"Fixture"};
    report.snapshot.timeframe=timeframe;
    report.snapshot.observedAt=new Date(start+(bars+3)*interval).toISOString();
    report.candles=Array.from({length:bars+4},(_,index)=>({...template,ts:start+index*interval,
      high:index<3||index===bars+3?64000:index===4?48400:48000,
      low:index<3||index===bars+3?40000:index===bars?46900:47500,confirmed:index!==bars+3,
    }));
    const range=terminalFibonacciRange(report)!;
    assert.equal(range.candleCount,bars,timeframe);
    assert.deepEqual([range.a.price,range.b.price],[48400,46900],timeframe);
    assert.equal(Math.max(...range.levels.map(level=>level.ratio)),maxRatio,timeframe);
    assert.equal(report.candles.at(-globalStructuralWindow(report,true))?.ts,range.startTs,timeframe);
    report.candles.splice(4,1);
    const incomplete=terminalFibonacciRange(report)!;
    assert.equal(incomplete.candleCount,bars-1,timeframe);
    assert.deepEqual([incomplete.a.price,incomplete.b.price],[48000,46900],timeframe);
  }
});

test("floating price ledger clears full target bands and role labels in both themes",()=>{
  const report=fixture(),before=JSON.stringify(report);
  for(const appearance of ["dark","light"] as const){
    const svg=themeGlobalChartSvg(globalTradeAnnotations(report,geometry,{}),appearance),ledger=svg.match(/<g\b[^>]*data-trade-price-ledger="[^"]+"[^>]*>(<rect\b[^>]*>)/);
    assert.ok(ledger,"Weekly-style layout must retain its floating price ledger");assert.match(ledger[0],/clear-forecast-gap/);
    const box=attributes(ledger[1]),top=Number(box.y),bottom=top+Number(box.height);
    assert.ok(top>=geometry.top&&bottom<=geometry.bottom);
    for(const zone of rects(svg).filter(r=>r["data-trade-zone"]))assert.ok(bottom<=Number(zone.y)-4||top>=Number(zone.y)+Number(zone.height)+4,"Ledger masks a complete trade zone");
    for(const group of svg.matchAll(/<g\b[^>]*data-trade-role="[^"]+"[^>]*>(.*?)<\/g>/g)){
      const tag=group[1].match(/<text\b[^>]*>/)!,label=attributes(tag[0]),baseline=Number(label.y);
      assert.ok(bottom<=baseline-12||top>=baseline+5,"Ledger masks a role label");
    }
    assert.ok(svg.includes("Hard SL: 77.00"));assert.ok(svg.includes("78.00–80.00"));assert.ok(svg.includes("96.00–98.00"));
  }
  assert.equal(JSON.stringify(report),before,"Layout must not alter setup prices or source data");
});

test("ledger headline reflects admission instead of presenting an unqualified side as an action",()=>{
  const blocked=fixture(),b=blocked.discretionaryPlan!;
  b.barriers=[{price:81,timeframe:"1H",anchorTs:b.reference.candleTs,knownAt:Date.parse(blocked.snapshot.observedAt)}];
  const blockedSvg=globalTradeAnnotations(blocked,geometry,{});
  assert.match(blockedSvg,/>LONG \/ NO ENTRY<\/text>/);
  assert.match(blockedSvg,/NO ENTRY \/ REFERENCES FOR REVIEW/);
  assert.doesNotMatch(blockedSvg,/>LONG \/ BUY<\/text>/);

  const qualified=fixture(),q=qualified.discretionaryPlan!;
  q.side="short";q.entry=86;q.stop=90;q.entryBasis.price=86;q.targets[0].price=70;q.targets[1].price=60;
  q.priceZones!.entry={lower:84,upper:86,sourceLower:84,sourceUpper:86,sourcePrice:86};
  q.priceZones!.stop={lower:90,upper:91};q.priceZones!.targets=[{lower:70,upper:72},{lower:60,upper:62}];
  qualified.currentMarket={source:qualified.snapshot.source,quote:{price:85,ts:Date.parse(qualified.snapshot.observedAt)},frames:[]};
  const qualifiedSvg=globalTradeAnnotations(qualified,geometry,{});
  assert.match(qualifiedSvg,/>CONDITIONAL SHORT<\/text>/);
  assert.doesNotMatch(qualifiedSvg,/>SHORT \/ SELL<\/text>/);
});

test("dense forecast bands omit only the optional floating ledger",()=>{
  const report=fixture();report.discretionaryPlan!.priceZones!.targets[1]={lower:20,upper:160};const before=JSON.stringify(report);
  for(const appearance of ["dark","light"] as const){
    const svg=themeGlobalChartSvg(globalTradeAnnotations(report,geometry,{}),appearance);
    assert.match(svg,/<g data-trade-price-ledger="priced-setup" data-layout-status="omitted-no-clear-gap"\/>/);
    assert.equal(rects(svg).filter(r=>r["data-trade-zone"]).length,4);
    assert.ok(rects(svg).some(r=>r["data-trade-price-badge"]==="Entry"));
    assert.equal([...svg.matchAll(/data-trade-role=/g)].length,4,"Trade levels must remain drawn");
  }
  assert.equal(JSON.stringify(report),before);
  const full=globalReportChartSvg(report)!,body=[...full.matchAll(/<text\b[^>]*>(.*?)<\/text>/g)].map(m=>m[1]).join(" ");
  assert.ok(/Hard SL:? 77.00/.test(body),"Fixed Hard SL remains in the complete setup below the chart");assert.ok(body.includes("TP2 20.00–160.00"),"Full priced setup remains below the chart");
});

test("ordinary export ticks reserve the actual discretionary badge gutter",()=>{
  const report=fixture();report.levels=[];report.view.levelIds=[];report.paths=[];report.view.pathIds=[];
  report.candles=report.candles.map(c=>({...c,open:80,close:80,low:70,high:100}));
  const before=JSON.stringify(report),svg=globalReportChartSvg(report,{layers:{studyScale:"setup",sma:false,ema:false,vwap:false,vwapBands:false,waves:false,range:false,fibonacci:false,regression:false,channel:false,localChannel:false,channelMid:false}})!;
  for(const appearance of ["dark","light"] as const){
    const themed=themeGlobalChartSvg(svg,appearance),badges=rects(themed).filter(r=>r["data-trade-price-badge"]).map(r=>Number(r.y)+10),ticks=[...themed.matchAll(/data-price-axis-tick-y="([^"]+)"/g)].map(m=>Number(m[1]));
    assert.ok(badges.length>=3&&ticks.length>0,"Fixture must retain trade badges and noncolliding ordinary ticks");
    const grid=[132,215.2,298.4,381.6,464.8,548];assert.ok(grid.some(y=>badges.some(b=>Math.abs(b-y)<17)),"Fixture must reproduce a trade badge close to an ordinary tick");
    assert.ok(ticks.every(y=>badges.every(b=>Math.abs(b-y)>22)),"Ordinary tick text overlaps an exact price badge");
  }
  assert.equal(JSON.stringify(report),before);
});

test("native quote label omits colliding optional badges while retaining exact setup levels",()=>{
  const report=fixture(),before=JSON.stringify(report),entryY=geometry.y(80)!;
  const svg=globalTradeAnnotations(report,geometry,{priceBadgeAvoidYs:[entryY]});
  assert.doesNotMatch(svg,/<rect data-trade-price-badge="Entry"/);
  assert.match(svg,/<g data-trade-price-badge-omitted="Entry" data-reason="native-quote-label"/);
  assert.match(svg,/<g data-trade-role="Entry" data-price="80">/);
  assert.match(svg,/data-trade-zone="Entry" data-lower="78" data-upper="80"/);
  assert.ok(svg.includes("78.00–80.00"),"Exact Entry remains in the floating ledger");
  for(const badge of rects(svg).filter(rect=>rect["data-trade-price-badge"]))assert.ok(Math.abs(Number(badge.y)+10-entryY)>=26);
  assert.equal(JSON.stringify(report),before);
});
