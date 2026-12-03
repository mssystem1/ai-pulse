import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {gunzipSync} from "node:zlib";
import {candleCloseTime,GlobalReportSchema} from "@pulse/schemas";
import {globalDefaultChartLayers,globalReportChartSvg,globalSetupAdmission} from "@pulse/domain";
import {createTerminalMarketSnapshot} from "./terminalMarket.js";

type Row=[number,number,number,number,number,number,number];
const fixture=JSON.parse(gunzipSync(readFileSync(new URL("./terminalMarketSelloff.fixture.json.gz",import.meta.url))).toString()) as {
  observedAt:string;
  quote:number;
  frames:Record<string,Row[]>;
};
const now=Date.parse(fixture.observedAt),instId="BTC-USDT";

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
      instId,timeframe,now,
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
    if(entry===null)assert.doesNotMatch(svg,/data-trade-plan=|TRADE PLAN · ENTRY/);
    else assert.match(svg,/data-trade-plan=/);
  }
});
