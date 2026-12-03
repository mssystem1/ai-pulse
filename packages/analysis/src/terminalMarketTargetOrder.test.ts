import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {gunzipSync} from "node:zlib";
import {candleCloseTime} from "@pulse/schemas";
import {createTerminalMarketSnapshot} from "./terminalMarket.js";

type CandleRow = [number, number, number, number, number, number, number];
const fixture = JSON.parse(gunzipSync(readFileSync(
  new URL("./terminalMarketTargetOrder.fixture.json.gz", import.meta.url),
)).toString()) as {observedAt:string; quote:{last:number}; frames:Record<string,CandleRow[]>};
const now = Date.parse(fixture.observedAt), instId = "BTC-USDT";

// The Nov 29 daily screenshot showed a market validation error. Reconstruct
// its assessment from OKX candles actually closed by that observation clock.
test("BTC daily and weekly Terminal snapshots keep canonical target order and their own stop sources", async () => {
  const expected = [
    {timeframe:"1D", execution:"4H", close:59374.2, entry:61661.7, stop:62266.6884332, targets:[59111.2,58952.6]},
    {timeframe:"1W", execution:"1Dutc", close:61268.8, entry:61272.9, stop:62801.1445932, targets:[60000,59575.8,39566.8]},
  ];
  for (const e of expected) {
    const snapshot = await createTerminalMarketSnapshot({
      instId, timeframe:e.timeframe, now, setupTiming:"legacy",
      loadMarket:async ({timeframe:bar = e.timeframe,candleLimit}) => {
        const candles = fixture.frames[bar].filter(([ts]) => candleCloseTime(ts,bar)! <= now)
          .slice(0,candleLimit).reverse()
          .map(([ts,open,high,low,close,volume,volumeCcy]) => ({ts,open,high,low,close,volume,volumeCcy,confirmed:true}));
        return {
          source:"okx-public-spot", instId, bar, candles, summary:null, fetchedAt:fixture.observedAt,
          ticker:{instId,priceCurrency:"USDT",last:fixture.quote.last,ts:String(now),open24h:0,high24h:0,low24h:0,vol24h:0,volCcy24h:0,change24hPct:0},
        };
      },
      loadParticipation:async () => ({capture:null,derivatives:{instId:`${instId}-SWAP`,knownAt:0},liquidity:{knownAt:0}}),
    });
    const {report} = snapshot, plan = report.discretionaryPlan;
    assert.ok(plan);
    assert.equal(plan.side,"short");
    assert.equal(report.alternatePlan,undefined);
    assert.ok(report.candles.length > 400, "Completed price history must reach the chart and indicator engine");
    assert.equal(report.snapshot.price,e.close);
    assert.equal(plan.entry,e.entry);
    assert.equal(plan.stop,e.stop);
    assert.equal(plan.stopBasis.timeframe,e.execution);
    assert.deepEqual(plan.targets.map(target => target.price),e.targets);
  }
});
