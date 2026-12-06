import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {gunzipSync} from "node:zlib";
import {prepareGlobalReport,terminalSetupCandidates} from "@pulse/analysis";
import {loadConfig} from "@pulse/config";
import {globalDecision,type TerminalMarketSnapshot} from "@pulse/domain";
import {createTerminalGrokSetup,rankTerminalSetup} from "./terminalGrokSetup.js";

const fixture=JSON.parse(gunzipSync(readFileSync(new URL("../../../packages/analysis/src/terminalTacticalReclaim.fixture.json.gz",import.meta.url))).toString()) as Parameters<typeof prepareGlobalReport>[0];
const report=prepareGlobalReport({...fixture,tier:"premium",decisionVersion:"decision-v5",targetPolicy:"active-zones-v1",terminal:"primary-close"});
const snapshot:TerminalMarketSnapshot={version:"terminal-market-v1",instId:"BTC-USDT",timeframe:"1H",observedAt:Date.parse(report.snapshot.observedAt),report,tools:{} as TerminalMarketSnapshot["tools"],observations:[],sources:[]};

test("Grok reviews a validated setup, and identical market refreshes reuse one call",async()=>{
  const expected=terminalSetupCandidates(report)[0]?.discretionaryPlan;
  assert.equal(expected?.side,"long");
  assert.equal(expected.entry,41540.7);
  let calls=0,reservations=0;
  const review=createTerminalGrokSetup(loadConfig(),async(_url,options)=>{
    calls++;
    const body=JSON.parse(String(options?.body));
    assert.ok(body.response_format.json_schema.schema.properties.id.enum.includes("plan-1"));
    return Response.json({choices:[{message:{content:JSON.stringify({id:"plan-1",caution:"none",reason:"Held prior support with room to resistance."})}}]});
  });
  const reserve=async()=>{reservations++;};
  assert.strictEqual(await review("owner",snapshot,false,reserve),snapshot);
  const [first,retry]=await Promise.all([review("owner",snapshot,true,reserve),review("owner",snapshot,true,reserve)]);
  assert.equal(first.setupReview?.decision,"selected");
  assert.equal(first.setupReview?.opinion,"supports_selected");
  assert.deepEqual(first.report.discretionaryPlan,expected);
  assert.deepEqual(first,retry);
  assert.deepEqual(await review("owner",snapshot,false,reserve),first);
  assert.strictEqual(await review("other",snapshot,false,reserve),snapshot);
  assert.equal(calls,1);
  assert.equal(reservations,1);
});

test("Grok cannot substitute an unknown setup or hold a plan with unsupported caution",async()=>{
  let id="made-up";
  const review=createTerminalGrokSetup(loadConfig(),async()=>Response.json({choices:[{message:{content:JSON.stringify({id,caution:"none",reason:"The market is extended."})}}]}));
  const reserve=async()=>{};
  await assert.rejects(review("owner",snapshot,true,reserve),/invalid setup selection/);
  id="stand_aside";
  const result=await review("owner",snapshot,true,reserve);
  assert.equal(result.setupReview?.decision,"selected");
  assert.equal(result.setupReview?.opinion,"cautious");
  const selected=terminalSetupCandidates(snapshot.report).find(candidate=>candidate.discretionaryPlan?.entry===result.report.discretionaryPlan?.entry);
  assert.ok(selected);
  assert.deepEqual(result.report.discretionaryPlan,selected.discretionaryPlan);
  assert.deepEqual(result.report.scenario,selected.scenario);
  assert.equal(globalDecision(result.report).limitPlanReady,true);
  assert.ok(snapshot.report.discretionaryPlan);
});

test("Grok changes a close selection and can hold a plan with verified adverse evidence",()=>{
  const first={id:"plan-1",score:2.5,risks:["opposing_execution_flow"] as const};
  const second={id:"plan-2",score:2.1,risks:[]};
  const distant={id:"plan-3",score:1.2,risks:[]};
  const plans=[first,second,distant];
  assert.equal(rankTerminalSetup(plans,{id:"plan-2",caution:"none"}).selected,second);
  assert.equal(rankTerminalSetup(plans,{id:"plan-3",caution:"none"}).selected,first);
  assert.equal(rankTerminalSetup(plans,{id:"stand_aside",caution:"opposing_execution_flow"}).held,true);
  assert.equal(rankTerminalSetup(plans,{id:"stand_aside",caution:"opposing_primary_momentum"}).held,false);
});

test("an owner review can hold a live-valid candidate using matched spot and perpetual evidence",async()=>{
  const fresh=structuredClone(snapshot);
  const flow={
    id:"flow",label:"Executions",source:"okx-history-trades",status:"available" as const,
    knownAt:fresh.observedAt,windowStart:fresh.observedAt-180_000,windowEnd:fresh.observedAt-60_000,points:[],
    buy:20,sell:80,delta:-60,
    coverage:{completeCapturedInterval:true} as TerminalMarketSnapshot["tools"]["flow"]["coverage"],
  };
  fresh.tools.flow={...flow,marketType:"spot"};
  fresh.tools.perpetualFlow={...flow,id:"perp",marketType:"perpetual"};
  const review=createTerminalGrokSetup(loadConfig(),async(_url,options)=>{
    const payload=JSON.parse(JSON.parse(String(options?.body)).messages[1].content);
    assert.deepEqual(payload.flows.map((source:{marketType:string})=>source.marketType),["spot","perpetual"]);
    assert.ok(payload.plans[0].risks.includes("opposing_execution_flow"));
    return Response.json({choices:[{message:{content:JSON.stringify({id:"stand_aside",caution:"opposing_execution_flow",reason:"Both execution samples show sell aggression."})}}]});
  });
  const held=await review("owner",fresh,true,async()=>{});
  assert.equal(held.setupReview?.decision,"stand_aside");
  assert.equal(globalDecision(held.report).limitPlanReady,false);
  assert.equal(held.report.scenario,undefined);
  assert.match(held.report.terminalSetup?.rejection??"", /Grok flagged opposing execution flow/);
});

test("Grok can diagnose missing evidence without pricing a new setup",async()=>{
  const unavailable=structuredClone(snapshot);
  unavailable.report.terminalSetup!.rejection="The latest primary candle is missing from the market feed.";
  delete unavailable.report.discretionaryPlan;
  delete unavailable.report.scenario;
  let reservations=0;
  const review=createTerminalGrokSetup(loadConfig(),async(_url,options)=>{
    const body=JSON.parse(String(options?.body));
    assert.deepEqual(body.response_format.json_schema.schema.properties.id.enum,["stand_aside"]);
    return Response.json({choices:[{message:{content:JSON.stringify({id:"stand_aside",caution:"none",reason:"There is no current completed primary candle."})}}]});
  });
  assert.equal((await review("owner",unavailable,true,async()=>{reservations++;})).setupReview?.decision,"stand_aside");
  assert.equal(reservations,1);
});

test("reopening an already-observed setup does not reserve an AI request",async()=>{
  const observed=structuredClone(snapshot);
  assert.ok(observed.report.scenario);
  observed.report.scenario.state="entry_observed";
  const review=createTerminalGrokSetup(loadConfig(),async()=>assert.fail("A tracked setup reached the provider"));
  assert.strictEqual(await review("owner",observed,true,async()=>assert.fail("A tracked setup used the AI allowance")),observed);
});
