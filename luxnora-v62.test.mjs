import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {build} from "esbuild";

test("station guidance matches direct enrollment and existing manager approval",async()=>{
 const {outputFiles:[bundle]}=await build({entryPoints:["management-app/src/luxnora/capabilities.ts"],bundle:true,write:false,format:"esm"});
 const {getCapability}=await import("data:text/javascript;base64,"+Buffer.from(bundle.contents).toString("base64"));
 const entry=getCapability("station.pair");
 const reception=readFileSync("counter-app/public/people-counter/index.html","utf8");
 const manager=readFileSync("management-app/src/CounterManagerApp.tsx","utf8");
 assert.match(reception,/id="pairDaySelect"/);
 assert.match(reception,/id="counterStationName"/);
 assert.match(manager,/端末管理/);
 assert.match(entry.guide,/開催日.*端末名.*申請.*入口または出口.*承認/);
 assert.doesNotMatch(entry.guide,/QR|コード/);
 assert.equal(entry.access,"manual");
});
