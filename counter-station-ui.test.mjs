import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const base=new URL("./counter-app/public/people-counter/",import.meta.url);
const read=p=>readFileSync(new URL(p,base),"utf8");
test("station UI retains unique control IDs and loads the public station",()=>{
 const html=read("index.html"),ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
 assert.equal(new Set(ids).size,ids.length);
 for(const id of ["video","overlay","cameraFrame","startButton","stopButton","ledgerSetup","ledgerEvent","ledgerEdit","adaptiveStart","trialStart","total","history","prepareOffline","ledgerError","ledgerState","stationEventTotals"])assert.ok(ids.includes(id),id);
 for(const page of ["adjust","records"])assert.match(html,new RegExp('data-screen="'+page+'" hidden'));
 assert.match(html,/data-screen="capture adjust" hidden/);assert.match(html,/id="stationNav" hidden/);assert.match(html,/station-start.mjs/);assert.match(read("station-start.mjs"),/local-ui.mjs/);
});
test("station screen script and updated ledger shell are available offline",()=>{
 const sw=read("counter-offline.js"),html=read("index.html")+read("station-start.mjs"),ledger=read("local-ui.mjs");
 for(const asset of ["style.css?v=24","local-ui.mjs?v=5","station-ui.mjs?v=17","ledger-ui.mjs?v=43","station-start.mjs?v=12","camera.css?v=2","camera-ui.mjs?v=2"]) {assert.ok(html.includes(asset));assert.ok(sw.includes(asset));}
 assert.ok(sw.includes("pcs-counter-v47"));assert.ok(ledger.includes("pcs-counter-v47"));assert.ok(read("ledger-ui.mjs").includes("pcs-counter-v47"));
});

test("count screen distinguishes event totals from the standalone trial counter",()=>{const html=read("index.html"),ui=read("station-ui.mjs"),ledger=read("ledger-ui.mjs");assert.match(html,/id="stationCount"/);assert.match(html,/id="total"/);assert.match(ui,/summary\.exits:summary\.entries/);assert.match(ledger,/resultScope === settings/);});

test("requests need a name and are separate from approved assignment edits",()=>{
 assert.match(read("ledger-ui.mjs"),/requestCounterStation/);
 assert.match(read("index.html"),/申請する/);
 assert.ok(read("ledger-ui.mjs").includes("if(wasPaired && settings?.eventId!=="));
 assert.match(read("station-ui.mjs"),/pairRoleField"\).hidden=!approved/);
});
test("direction reminder opens adjustment and clears after confirmation",async()=>{
 const {runInNewContext}=await import("node:vm");
 const elements=new Map([...read("index.html").matchAll(/\bid="([^"]+)"/g)].map(([,id])=>[id,{
   dataset:{},textContent:"",addEventListener(type,fn){this[type]=fn;}
 }]));
 const get=id=>elements.get(id);
 const shortcut=get("directionShortcut");
 shortcut.dataset.go="adjust";
 const handlers={};
 let check=true,mode="test";
 const window={scrollTo(){},addEventListener(type,fn){handlers[type]=fn;},counterLedger:{
   paired:()=>true,configured:()=>true,role:()=>"out",directionCheck:()=>check,
   confirmDirection(){check=false;handlers["pcs-counter-control-changed"]();},
   summary:()=>({entries:53,exits:12,occupancy:41,mode})
 }};
 runInNewContext(read("station-ui.mjs"),{window,URLSearchParams,MutationObserver:class{observe(){}},
   document:{getElementById:get,querySelector:()=>({dataset:{}}),querySelectorAll:q=>q==="[data-go]"?[shortcut]:[]}});
 const state=get("stationWorkspace").dataset;
 assert.equal(state.page,"capture");
 assert.equal(get("stationCount").textContent,"12");
 assert.equal(state.mode,"test");
 assert.equal(shortcut.hidden,false);
 shortcut.click();
 assert.equal(state.page,"adjust");
 assert.equal(get("roleDirectionNotice").hidden,false);
 mode="live";
 get("confirmRoleDirection").click();
 assert.equal(state.mode,"live");
 assert.equal(get("roleDirectionNotice").hidden,true);
});

test("public station opens without a device and shares only local totals",async()=>{
 const {runInNewContext}=await import("node:vm");
 const storage=new Map();
 const window={dispatchEvent(){}};
 const element={addEventListener(){}};
 runInNewContext(read("local-ui.mjs").replace(/^import .*$/m,""),{
   Event,window,navigator:{},document:{getElementById:()=>element},
   localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}
 });
 assert.equal(window.counterLedger.paired(),true);
 assert.equal(window.counterLedger.capture(),undefined);
 window.counterLedger.update({revision:4,events:[{direction:"in",delta:1},{direction:"out",delta:1},{direction:"out",delta:-1}]});
 assert.equal(JSON.parse(storage.get("pcs-public-summary-v1")).occupancy,1);
 window.counterLedger.update({revision:5,events:[]});
 assert.equal(window.counterLedger.summary().entries,0);
});
