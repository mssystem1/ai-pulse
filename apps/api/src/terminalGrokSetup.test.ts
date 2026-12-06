import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {gunzipSync} from "node:zlib";
import {prepareGlobalReport,terminalSetupCandidates} from "@pulse/analysis";
import {loadConfig} from "@pulse/config";
import {globalDecision,type TerminalMarketSnapshot} from "@pulse/domain";
import {createTerminalGrokSetup} from "./terminalGrokSetup.js";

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
    assert.deepEqual(body.response_format.json_schema.schema.properties.id.enum,["plan-1","stand_aside"]);
    return Response.json({choices:[{message:{content:JSON.stringify({id:"plan-1",reason:"Held prior support with room to resistance."})}}]});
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

test("Grok can flag caution without vetoing a PULSE-qualified plan or supplying prices",async()=>{
  let id="made-up";
  const review=createTerminalGrokSetup(loadConfig(),async()=>Response.json({choices:[{message:{content:JSON.stringify({id,reason:"The market is extended."})}}]}));
  const reserve=async()=>{};
  await assert.rejects(review("owner",snapshot,true,reserve),/invalid setup selection/);
  id="stand_aside";
  const result=await review("owner",snapshot,true,reserve);
  assert.equal(result.setupReview?.decision,"selected");
  assert.equal(result.setupReview?.opinion,"cautious");
  assert.deepEqual(result.report.discretionaryPlan,snapshot.report.discretionaryPlan);
  assert.deepEqual(result.report.scenario,snapshot.report.scenario);
  assert.equal(globalDecision(result.report).limitPlanReady,true);
  assert.ok(snapshot.report.discretionaryPlan);
});

test("reopening an already-observed setup does not reserve an AI request",async()=>{
  const observed=structuredClone(snapshot);
  assert.ok(observed.report.scenario);
  observed.report.scenario.state="entry_observed";
  const review=createTerminalGrokSetup(loadConfig(),async()=>assert.fail("A tracked setup reached the provider"));
  assert.strictEqual(await review("owner",observed,true,async()=>assert.fail("A tracked setup used the AI allowance")),observed);
});
