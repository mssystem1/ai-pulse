import {strict as assert} from "node:assert";
import {test} from "node:test";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {TerminalIndicatorPreview} from "./TerminalIndicatorPreview";
import type {TerminalChartIndicator} from "./terminalIndicatorChart";

const study: TerminalChartIndicator = {
  id:"test.preview", title:"Executed delta", units:"BTC", source:"fixture", status:"partial",
  windowStart:1000, windowEnd:9000, bucketMs:1000,
  points:[{ts:1000,value:0},{ts:2000,value:2},{ts:6000,value:-1},{ts:7000,value:1},{ts:8000}],
};

test("indicator previews draw resolved values and leave source gaps disconnected", () => {
  const html = renderToStaticMarkup(createElement(TerminalIndicatorPreview,{study,appearance:"dark"}));
  assert.match(html,/aria-label="Executed delta, recent values in BTC"/);
  const path = html.match(/ d="([^"]+)"/)?.[1] ?? "";
  assert.equal((path.match(/M/g)??[]).length,2);
  assert.equal((path.match(/L/g)??[]).length,2);
});

test("unresolved output leaves the preview empty while a single zero still draws", () => {
  const paint = (points:TerminalChartIndicator["points"]) => renderToStaticMarkup(createElement(TerminalIndicatorPreview,{study:{...study,points},appearance:"light"}));
  assert.equal(paint([{ts:1000}]),"");
  assert.match(paint([{ts:1000,value:0},{ts:2000}]),/<circle\b/);
});
