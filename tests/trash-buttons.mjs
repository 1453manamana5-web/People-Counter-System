// Test-only build, using independent Auth users and actual browser storage.
import assert from "node:assert/strict";
import {build,preview} from "vite";
import {chromium} from "playwright-core";
import {initializeTestEnvironment} from "@firebase/rules-unit-testing";
import {getDocs,collection,getDoc,doc,setDoc} from "firebase/firestore";
import {existsSync,readFileSync,writeFileSync} from "node:fs";
const projectId="demo-people-counter";
assert.match(process.env.FIRESTORE_EMULATOR_HOST||"",/^(localhost|127\.0\.0\.1):8080$/);
assert.match(process.env.FIREBASE_AUTH_EMULATOR_HOST||"",/^(localhost|127\.0\.0\.1):9099$/);
const opts={configFile:"counter-app/vite.config.ts",build:{outDir:"dist-browser"},logLevel:"warn"};
const log=(...s)=>console.log("E2E",...s);
await build({...opts,plugins:[{
 name:"use-local-emulators",enforce:"pre",
 transform(src,id){
  if(!id.endsWith("/counter-app/src/firebaseConfig.ts"))return;
  log("Firebase test endpoints enabled");
  return src.slice(0,src.indexOf("export const config="))+
    'import {connectAuthEmulator} from "firebase/auth";import {connectFirestoreEmulator} from "firebase/firestore";'+
    'export const config=Object.freeze({projectId:"demo-people-counter",apiKey:"demo-only",appId:"demo-only"});'+
    src.slice(src.indexOf("export function counterApp")).replace("return existing??initializeApp(config,name);",
      'if(existing)return existing;const app=initializeApp(config,name);connectAuthEmulator(getAuth(app),"http://127.0.0.1:9099",{disableWarnings:true});connectFirestoreEmulator(getFirestore(app),"127.0.0.1",8080);return app;');
 }
}]});
// Match this temporary HTML's connect-src to the two loopback servers.
const htmlPath="counter-app/dist-browser/counter-management/index.html";
const html=readFileSync(htmlPath,"utf8");
assert.ok(html.includes("https://firestore.googleapis.com"));
writeFileSync(htmlPath,html.replace("https://firestore.googleapis.com","http://127.0.0.1:8080").replace("https://identitytoolkit.googleapis.com","http://127.0.0.1:9099"));
const env=await initializeTestEnvironment({projectId,firestore:{host:"127.0.0.1",port:8080}});
const inspect=fn=>env.withSecurityRulesDisabled(async ctx=>fn(ctx.firestore()));
await inspect(db=>setDoc(doc(db,"counterAdministration","initial"),{firstUid:"*"}));
const server=await preview({...opts,preview:{host:"127.0.0.1",port:4173,strictPort:true}});
const base="http://127.0.0.1:4173/People-Counter-System/";
const browsers=[],pages=[];
async function open(path) {
 const b=await chromium.launch({executablePath:["/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync),args:["--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream"]});
 browsers.push(b);
 const p=await b.newPage({viewport:{width:1180,height:860},timezoneId:"Asia/Tokyo",locale:"ja-JP"});
 pages.push(p);p.setDefaultTimeout(20000);
 p.on("pageerror",e=>log("page error",e.message.slice(0,180)));
 p.on("console",m=>{if(m.type()==="error")log("console",m.text().slice(0,180))});
 await p.goto(base+path+"/");return p;
}
const button=(p,name)=>p.getByRole("button",{name,exact:true});
const navigate=(p,name)=>p.locator("nav.glass-nav button").filter({hasText:name}).click();
async function state(){
 let result;
 await inspect(async db=>{
  const days=await getDocs(collection(db,"counterDays"));
  const d=days.docs.sort((a,b)=>b.get("updatedAt").toMillis()-a.get("updatedAt").toMillis())[0];
  const devices=await getDocs(collection(db,"events",d.id,"counterDevices"));
  const slots=await Promise.all(["in","out"].map(r=>getDoc(doc(db,"events",d.id,"counterAssignments",r))));
  result={stage:d.get("stage"),devices:devices.docs.map(x=>({name:x.get("name"),role:x.get("role"),status:x.get("status"),seen:!!x.get("lastSeen")})),
    uniqueIDs:new Set(devices.docs.map(x=>x.get("device"))).size,
    linked:slots.filter(s=>s.get("uid")!=null).length,
    bothCleared:slots.every(s=>s.exists()&&s.get("uid")===null),
    enrollment:(await getDoc(doc(db,"counterEnrollmentDays",d.id))).exists()};
 });
 return result;
}
async function run(manager,offline){
 log(offline?"reconnect scenario":"two online stations");
 await manager.locator(".cm-picker summary").click();
 await manager.locator(".cm-picker-menu button").filter({hasText:"新規作成"}).click();
 const form=manager.locator(".cm-create");
 await form.getByLabel("イベント名").fill("ゴミ箱動作確認");
 await form.getByLabel("会場名").fill("接続試験");
 await form.locator('input[type=date]').fill("2097-05-05");
 await form.locator('input[type=time]').first().fill("09:00");
 await form.locator('input[type=time]').last().fill("17:00");
 await button(form,"イベントを作成").click();

 const trash=manager.locator("details.event-trash");
 const prompts=[];
 let approve=true;
 manager.on("dialog",async d=>{
   prompts.push(d.message());log("prompt",d.message().replaceAll("\n"," "));
   if(approve&&d.type()==="confirm"&&d.message().includes("ゴミ箱動作確認"))await d.accept();else await d.dismiss();
 });
 await button(manager,"ゴミ箱に移す").click();
 await trash.locator("summary").click();
 await button(trash,"復元").waitFor();
 approve=false;
 await button(trash,"完全に削除").click();
 await button(trash,"復元").waitFor();
 assert.match(prompts.at(-1),/復元できません/);
 log("cancelled, still restorable");
 approve=true;
 const started=Date.now();
 await button(trash,"完全に削除").click();
 await manager.getByText("「ゴミ箱動作確認」を完全に削除しました。",{exact:true}).waitFor();
 log("confirmed delete ms",Date.now()-started);
 await trash.waitFor({state:"detached"});
 await manager.reload();
 await navigate(manager,"イベント");
 await button(manager,"新規イベントを作成").waitFor();
 assert.equal(await trash.count(),0);
 await inspect(async db=>{
   for(const name of ["counterDays","counterEvents","counterEnrollmentDays"])assert.equal((await getDocs(collection(db,name))).size,0);
 });
 log("PASS no archived event after reload");
}
try{await run(await open("counter-management"),false)}catch(e){
 for(const p of pages)log("screen",(await p.locator("body").innerText()).replaceAll("\n"," ").slice(0,650));throw e;
}finally{await Promise.all(browsers.map(b=>b.close()));await env.cleanup();server.httpServer.close();}
