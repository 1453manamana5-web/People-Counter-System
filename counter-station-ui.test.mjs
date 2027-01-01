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
 for(const asset of ["app.js?v=34","luxnora-station.mjs?v=4","style.css?v=25","local-ui.mjs?v=16","station-ui.mjs?v=19","ledger-ui.mjs?v=54","station-start.mjs?v=23","camera.css?v=6","camera-ui.mjs?v=6"]) {assert.ok(html.includes(asset));assert.ok(sw.includes(asset));}
 for(const file of ["station-language.mjs?v=2","station-meaning.mjs?v=1"])assert.ok(sw.includes(file));
 assert.ok(sw.includes("pcs-counter-v59"));assert.ok(ledger.includes("pcs-counter-v59"));assert.ok(read("ledger-ui.mjs").includes("pcs-counter-v59"));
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

test("both camera roles draw A and B inside the video for all four directions",()=>{
 const src=read("app.js");
 const draw=src.slice(src.indexOf("function drawOverlay("),src.indexOf("function discardDetector("));
 const sides=src.slice(src.indexOf("const entranceSides"),src.indexOf("function renderDirections"));
 for(const role of ["in","out"])for(const axis of ["x","y"])for(const direction of [-1,1]){
   const labels=[],canvas={width:960,height:720,clientWidth:360};
   const ctx=new Proxy({fillText:(name,x,y)=>labels.push({name,x,y}),measureText:()=>({width:160})},{get:(o,k)=>o[k]??(()=>{})});
   const tracker={axis,direction,first:.4,second:.6,lineAt:v=>direction===1?v:1-v};
   new Function("window","canvas","analysisFrame","ctx","settings","tracker","$",sides+draw+";drawOverlay([])")(
     {counterLedger:{role:()=>role}},canvas,canvas,ctx,{left:0,right:100,top:0,bottom:100},tracker,()=>({checked:false}));
   assert.deepEqual(labels.map(l=>l.name),role==="in"?["A 廊下側","B 展示室側"]:["A 展示室側","B 廊下側"]);
   assert.ok(labels.every(l=>l.x>=0&&l.x+160<=canvas.width&&l.y>0&&l.y<canvas.height));
   assert.ok((labels[1][axis]-labels[0][axis])*direction>0);
 }
});

test("the station form recovers from a directory failure and requires a selected date and name",async()=>{
 const {runInNewContext}=await import("node:vm");
 const nodes=new Map([...read("index.html").matchAll(/\bid="([^"]+)"/g)].map(([,id])=>[id,{
   attributes:{},dataset:{},value:"",textContent:"",children:[],
   setAttribute(key,value){this.attributes[key]=value;},
   addEventListener(type,fn){this[type]=fn;},
   replaceChildren(...rows){this.children=rows;},
   append(row){this.children.push(row);},
   prepend(row){this.children.unshift(row);}
 }]));
 const get=id=>nodes.get(id), next=()=>new Promise(resolve=>setImmediate(resolve));
 const days=[{id:"one",date:"2027-01-01",name:"文化祭"},{id:"two",date:"2027-01-02",name:"文化祭"}];
 let directory=null,state="missing";
 const handlers={};
 const window={scrollTo(){},addEventListener(type,fn){handlers[type]=fn;},counterLedger:{
   paired:()=>false,pairingStatus:()=>state,
   async enrollmentDays(){if(!directory)throw Error("offline");return directory;}
 }};
 runInNewContext(read("station-ui.mjs"),{window,URLSearchParams,MutationObserver:class{observe(){}},
   document:{getElementById:get,createElement:()=>({}),querySelector:()=>({dataset:{}}),querySelectorAll:()=>[]}});
 await next();
 assert.equal(get("pairSubmit").disabled,true);
 assert.equal(get("dayPicker").dataset.state,"error");
 assert.match(get("pairDaySelect").children[0].textContent,/取得できません/);
 directory=[];
 get("pairReload").click();await next();
 assert.equal(get("dayPicker").dataset.state,"empty");
 assert.equal(get("pairDaySelect").disabled,true);
 directory=days;
 get("pairReload").click();await next();
 assert.equal(get("pairDaySelect").disabled,false);
 assert.equal(get("pairSubmit").disabled,true);
 get("pairDaySelect").value="two";get("pairDaySelect").change();
 get("counterStationName").value="　 ";get("counterStationName").input();
 assert.equal(get("pairSubmit").disabled,true);
 get("counterStationName").value="受付担当";get("counterStationName").input();
 assert.equal(get("pairSubmit").disabled,false);
 assert.equal(get("ledgerEvent").value,"two");
 state="pending";handlers["pcs-counter-control-changed"]();
 assert.equal(get("pairStepWait").attributes["aria-current"],"step");
 assert.equal(get("pairFormCard").hidden,true);
 assert.match(get("pairCodeGuide").textContent,/受付担当/);
});

test("the offline station shell includes every versioned HTML asset and startup import",()=>{
 const html=read("index.html")+read("station-start.mjs");
 const sw=read("counter-offline.js");
 for(const [,url] of html.matchAll(/["']\.\/([-\w.]+\?v=\d+)/g)){
   assert.ok(sw.includes("'"+url+"'"),"offline copy of "+url);
   assert.ok(read(url.split("?")[0]).length>0);
 }
});

test("both station layouts expose the same camera, settings and ledger controls offline",()=>{
 const start=read("station-start.mjs"),sw=read("counter-offline.js");
 for(const file of ["classic.html","index.html"]){
   const html=read(file);
   for(const id of ["stationWorkspace","stationNav","ledgerSetup","addButton","stopButton","stationCount","ledgerError"]){
     assert.equal(html.split('id="'+id+'"').length,2,file+" "+id);
   }
   assert.ok(html.includes('data-screen="setup"'));
 }
 for(const asset of ["classic.html","classic-style.css","classic-camera.css","classic-station-ui.mjs","classic-camera-ui.mjs"]){
   assert.ok(start.includes(asset)&&sw.includes(asset),asset);
 }
});
