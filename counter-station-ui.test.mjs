import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const base=new URL("./counter-app/public/people-counter/",import.meta.url);
const read=p=>readFileSync(new URL(p,base),"utf8");
test("station UI retains unique control IDs and defaults to the pairing screen",()=>{
 const html=read("index.html"),ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
 assert.equal(new Set(ids).size,ids.length);
 for(const id of ["video","overlay","cameraFrame","startButton","stopButton","ledgerSetup","ledgerEvent","ledgerEdit","adaptiveStart","trialStart","total","history","prepareOffline","ledgerError","ledgerState","stationEventTotals"])assert.ok(ids.includes(id),id);
 for(const page of ["adjust","records"])assert.match(html,new RegExp('data-screen="'+page+'" hidden'));
 assert.match(html,/data-screen="capture adjust" hidden/);assert.match(html,/id="stationNav" hidden/);assert.match(html,/id="pairingIntro"/);
});
test("station screen script and updated ledger shell are available offline",()=>{
 const sw=read("counter-offline.js"),html=read("index.html"),ledger=read("ledger-ui.mjs");
 for(const asset of ["style.css?v=23","ledger-ui.mjs?v=31","station-ui.mjs?v=12"]) {assert.ok(html.includes(asset));assert.ok(sw.includes(asset));}
 assert.ok(sw.includes("pcs-counter-v33"));assert.ok(ledger.includes("pcs-counter-v33"));
});

test("count screen distinguishes event totals from the standalone trial counter",()=>{const html=read("index.html"),ui=read("station-ui.mjs"),ledger=read("ledger-ui.mjs");assert.match(html,/id="stationCount"/);assert.match(html,/id="total"/);assert.match(ui,/summary\.exits:summary\.entries/);assert.match(ledger,/resultScope === settings/);});

test("new station registration is paused",()=>{assert.doesNotMatch(read("ledger-ui.mjs"),/requestCounterStation|requestPairing/);assert.doesNotMatch(read("index.html"),/申請|counterStationApply/);assert.match(read("station-ui.mjs"),/登録は休止中/);});

test("only existing assignments can be edited",()=>{assert.ok(read("ledger-ui.mjs").includes("if(!wasPaired || settings?.eventId!=="));});
