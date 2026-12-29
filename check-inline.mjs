import {build} from "esbuild";
import {chromium} from "playwright-core";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
const result=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import {createRoot} from "react-dom/client";
import {ChatWorkspace} from "./management-app/src/luxnora/ChatWorkspace";
createRoot(document.querySelector("main")).render(<ChatWorkspace renderTool={(r,open)=><div data-action={r.tool} style={{height:660}}><button onClick={()=>open({tool:"alerts"})}>続き</button></div>} onToolChange={()=>{}} operator="tester" admin controls={{}} evidence={{now:Date.now(),stations:[],scope:location.search||"demo",mode:"test"}} screen={{page:"home",tab:0,requests:0,hasEvent:false}}/>);
`},bundle:true,jsx:"automatic",write:false,plugins:[{name:"mock",setup(b){
 b.onResolve({filter:/firebaseConfig|luxnoraEndpoint/},a=>({path:a.path,namespace:"mock"}));b.onLoad({filter:/.*/,namespace:"mock"},()=>({contents:'export const luxnoraOrigin="https://test.invalid",counterAuth=()=>({currentUser:{uid:"tester",isAnonymous:true,getIdToken:async()=>"test"}})'}));
}}]});
const b=await chromium.launch({executablePath:"/usr/bin/google-chrome"});
try{
for(const width of [320,390,1240]){
const p=await b.newPage({viewport:{width,height:760}});p.setDefaultTimeout(5000);
p.on("pageerror",e=>console.log("INLINE error",e.message));
await p.route("**/*",r=>r.fulfill({contentType:"text/html",body:'<div class="cm-shell"><div class="cm-main"><main id="cm-content" data-chat></main></div></div>'}));
let hang=false;
await p.route("**/ask",async r=>{if(hang)return;await r.fulfill({json:{answer:"回答テスト",model:"luxnora"}})});
async function open(scope=""){
await p.goto("https://test.invalid/"+scope);
for(const f of ["counter-management","counter-workspace","luxnora/visual","festival","luxnora/chat"])await p.addStyleTag({content:readFileSync("management-app/src/"+f+".css","utf8")});
await p.addScriptTag({content:result.outputFiles[0].text});
}
await open();
const field=p.locator(".lx-entry textarea"),send=p.locator(".lux-send"),card=p.locator(".lx-thread-log .lux-turn .lx-feature");
await field.waitFor();
async function ask(q){await field.fill(q);await send.click()}
await ask("グラフと記録と承認待ちを見せて");
await card.locator("[data-action=requests]").waitFor();
assert.equal(await p.locator(".lux-turn").count(),4);
await open("?other");await p.locator(".lx-greeting").waitFor();
await open();await p.locator(".lux-turn").nth(3).waitFor();
assert.equal(await p.locator(".lux-turn").count(),4);
console.log("INLINE scopes and three instructions OK",width);
await ask("入口を一時停止して、出口を再開して");
const review=p.locator(".lx-review");
await review.getByText(/入口 · 一時停止/).waitFor();
await review.getByText("キャンセル").click();
await review.getByText(/出口 · 再開/).waitFor();
await review.getByText("キャンセル").click();
console.log("INLINE individual confirmation OK",width);
await ask("今日の天気はどうですか");
await p.getByText("回答テスト",{exact:true}).waitFor();
hang=true;
await ask("明日の予定を教えて");
await p.getByText(/回答を作成中/).first().waitFor();
await open();
await p.getByText("入力欄に戻す").click();
assert.equal(await field.inputValue(),"明日の予定を教えて");
assert.equal(await p.getByText("回答テスト",{exact:true}).count(),1);
assert.equal(await p.getByText("取り消しました。",{exact:true}).count(),2);
console.log("INLINE recovered after interrupted reply",width);
await p.close();
}
}finally{await b.close()}