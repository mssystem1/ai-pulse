import test from "node:test";
import assert from "node:assert/strict";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {globalDesignFixture} from "../../../packages/domain/dist/globalReport.fixtures.js";
import {TerminalWaveOutlook} from "./TerminalWaveOutlook";
import {TerminalChartStudies} from "./TerminalChartStudies";

test("a weekly wave reference already passed by the latest quote retains its completed-close condition",()=>{
  const report=globalDesignFixture("pro"),start=Date.UTC(2025,0,6),week=604_800_000;
  report.snapshot.timeframe="1Wutc";
  report.snapshot.observedAt=new Date(start+4*week).toISOString();
  report.setupSelection={version:"single-setup-v4",assessment:"long",side:"none",regime:"trend",rule:"none",pathId:null,evidence:[],limitations:[]};
  report.candles=Array.from({length:4},(_,i)=>({ts:start+i*week,open:99,close:100,low:96,high:i===0?140:i===1?120:105,volume:10,confirmed:true}));
  report.indicators.pivots=[{id:"far",price:140,ts:start,confirmedAt:start+week,kind:"high"},{id:"near",price:120,ts:start+week,confirmedAt:start+2*week,kind:"high"}];
  const render=(quote:number)=>renderToStaticMarkup(createElement(TerminalWaveOutlook,{report,quote,onFit:()=>{}}));
  assert.match(render(115),/data-wave-objective="140" data-wave-past-quote="false"/);
  const passed=render(145);
  assert.match(passed,/data-wave-objective="140" data-wave-past-quote="true"/);
  assert.doesNotMatch(passed,/data-wave-path="down"/);
  assert.match(passed,/If 1W \(UTC\) closes above 120/);
  assert.match(passed,/Earlier references passed by the latest quote/);
  assert.match(passed,/The live quote crossed the trigger\. The last completed 1W \(UTC\) close was 100/);
});

test("restored chart defaults show the volume and RSI controls as enabled",()=>{
  const report=globalDesignFixture("pro");
  const render=(layers:{volume?:boolean;rsi?:boolean})=>renderToStaticMarkup(createElement(TerminalChartStudies,{report,layers,studies:[],visibility:{},onLayers:()=>{},onToggle:()=>{},onReset:()=>{}}));
  for(const study of ["volume","rsi"]){
    assert.match(render({}),new RegExp(`data-study-key="${study}" aria-pressed="true"`));
    assert.match(render({volume:false,rsi:false}),new RegExp(`data-study-key="${study}" aria-pressed="false"`));
  }
});
