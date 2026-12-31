import assert from "node:assert/strict";
import test from "node:test";
import {buildSync} from "esbuild";
import worker,{input,manager,result} from "./luxnora-worker/worker.mjs";

async function moduleAt(path) {
  const {outputFiles}=buildSync({entryPoints:[path],bundle:true,write:false,format:"esm",platform:"node"});
  return import("data:text/javascript;base64,"+Buffer.from(outputFiles[0].contents).toString("base64"));
}
const {describeScreen,safeTarget,timeAt}=await moduleAt("management-app/src/luxnora/screen.ts");
const {workerOrigin}=await moduleAt("shared/luxnoraEndpoint.ts");
const t=Date.parse("2026-12-24T10:00:00+09:00"), hour=3600000;
const evidence={
  mode:"test",scope:"private-scope",name:"private-event",now:t+hour,config:{opened:t-hour},current:false,
  stationsFromServer:true,stations:[{role:"out",status:"approved",mode:"live",uid:"private-id",device:"private-device",
    name:"private-name",pending:8,lastSeen:t,camera:true,ai:false,alert:"private-alert",lux:{fps:6,activity:"private-data"}}],
  analysis:{entries:15,exits:5,occupancy:10,issues:[{target:"private-record"}],effective:[{reason:"private-note"}],
    timeline:[{at:t,occupancy:10}],hours:[-2,-1,0,1].map(n=>({at:t+n*hour,entries:7,exits:2}))},
};
const view={page:"analysis",tab:0,create:false,hasEvent:true,requests:2,invalid:0};
test("Only send aggregates, the selected JST hour and neighbours",()=>{
  const snap=describeScreen(evidence,{...view,selected:{item:"graph",at:t}});
  const text=snap.lines.join("\n");
  assert.match(text,/★10:00 7\/2/);
  assert.match(text,/09:00 7\/2/);assert.match(text,/11:00 7\/2/);
  assert.doesNotMatch(text,/08:00|private/);
  assert.match(text,/暫定/);assert.match(text,/試験/);assert.match(text,/運用不一致/);
  assert.match(text,/現在未確認/);
});
test("Trend cursor uses the rendered axis, including its padding, not a future measurement",()=>{
  assert.equal(timeAt(t,t+hour,0),t);
  assert.equal(timeAt(t,t+hour,.5),t+hour/2);
  assert.equal(timeAt(t,t+hour,.96),t+hour);
  assert.equal(timeAt(t,t,1),undefined);
  const describe=at=>describeScreen(evidence,{...view,selected:{item:"graph",at}}).lines.join("\n");
  assert.match(describe(t+5*60000),/09:50に0人 → 10:05に10人/);
  assert.match(describe(t+2*hour),/予測区間/);
});
test("Station selection, tabs, missing readings, and editing boundaries",()=>{
  const station=describeScreen({...evidence,analysis:null},{...view,page:"stations",selected:{item:"out"}});
  assert.equal(station.label,"受付端末 › 出口端末");
  assert.match(station.lines.join(""),/集計値なし/);
  assert.equal(describeScreen(evidence,{...view,tab:1}).label,"比較");
  for(const change of [{page:"settings"},{create:true},{page:"stations",tab:2},{hasEvent:false}])
    assert.doesNotMatch(describeScreen(evidence,{...view,...change}).lines.join(""),/入場 15|未同期 8|private/);
  assert.match(describeScreen(evidence,{...view,page:"records",direction:"out"}).lines.join(""),/表示方向　退場/);
});
test("Never construct destinations or a bearer recipient from arbitrary text",()=>{
  for(const name of ["__proto__","constructor","delete","new-event","https://example.net"])assert.equal(safeTarget(name),undefined);
  for(const name of ["","x.y","example.com/@a","attacker/","http://a","x:1234"])assert.equal(workerOrigin(name),"");
  assert.equal(workerOrigin("unit-test"),"https://pcs-luxnora.unit-test.workers.dev");
  assert.equal(safeTarget("out"),"out");
});
const task={model:"auto",question:"これは？",screen:"画面　ホーム",history:[]};
test("Bounded history, fixed roles, automatic and manual model selection",()=>{
  assert.equal(input(task).model,"luxnora");
  assert.equal(input({...task,question:"原因を分析して"}).model,"apeir");
  assert.equal(input({...task,model:"luxnora",question:"原因を分析して"}).model,"luxnora");
  for(const patch of [{model:"unknown"},{screen:""},{question:"a".repeat(501)},{history:[{}, {}, {}]}])assert.equal(input({...task,...patch}),null);
  const previous={question:"最後の質問",label:"入口",answer:"はい",role:"system",uid:"secret"};
  const {messages}=input({...task,history:[previous],camera:"secret"});
  assert.deepEqual(messages.map(m=>m.role),["system","user","assistant","user"]);
  assert.doesNotMatch(JSON.stringify(messages),/secret/);
});
test("Only final text and explicit safe navigation survive model output",()=>{
  assert.deepEqual(result({response:"<think>secret</think>確認してください。\n[[out]]"}),{answer:"確認してください。",target:"out"});
  assert.deepEqual(result({choices:[{message:{content:"確認\n[[delete]]"}}]}),{answer:"確認",target:undefined});
  assert.equal(result({response:"<think>private"}),null);
  assert.equal(result({output:[{type:"message",content:[{type:"output_text",text:"はい"}]}]}).answer,"はい");
});
const aud="people-counter-system-aed75";
const auth="Bearer header."+Buffer.from(JSON.stringify({aud,iss:"https://securetoken.google.com/"+aud,sub:"managerA",
  firebase:{sign_in_provider:"anonymous"}})).toString("base64url")+".test";
const access=(role,enabled=true)=>Response.json({fields:{role:{stringValue:role},enabled:{booleanValue:enabled}}});
test("Firestore authorizes the current manager before inference, fails closed on denial",async()=>{
  assert.equal(await manager(auth,async(url,options)=>{
    assert.match(url,/counterManagers\/managerA\?/);
    assert.equal(options.redirect,"manual");
    assert.equal(options.headers.Authorization,auth);return access("subAdmin");
  }),true);
  for(const denied of [Response.redirect("https://example.com"),access("admin",false),access("staff"),new Response(null,{status:403})])
    assert.equal(await manager(auth,async()=>denied),false);
  assert.equal(await manager(null),false);
});
test("Origin, rate, authorization, token isolation and one inference per request",async t=>{
  const request=(origin="https://1453manamana5-web.github.io")=>{
    const body=JSON.stringify(task);
    return new Request("https://pcs-luxnora.example.workers.dev/ask",{method:"POST",body,
      headers:{origin,"content-type":"application/json","content-length":String(Buffer.byteLength(body)),authorization:auth}});
  };
  let calls=0,enabled=false,limited=false;
  t.mock.method(globalThis,"fetch",async()=>access("admin",enabled));
  const env={LIMIT:{limit:async()=>({success:!limited})},AI:{run:async(model,params)=>{
    calls++;assert.equal(model,"@cf/google/gemma-4-26b-a4b-it");
    assert.deepEqual(params.chat_template_kwargs,{enable_thinking:false});
    assert.ok(!JSON.stringify(params).includes(auth));return {response:"確認 [[stations]]"};
  }}};
  assert.equal((await worker.fetch(request("https://example.com"),env)).status,403);
  assert.equal((await worker.fetch(request(),env)).status,403);
  enabled=true;limited=true;assert.equal((await worker.fetch(request(),env)).status,429);
  assert.equal(calls,0);limited=false;
  const ok=await worker.fetch(request(),env);
  assert.equal(ok.headers.get("Cache-Control"),"no-store");
  assert.deepEqual(await ok.json(),{model:"luxnora",answer:"確認",target:"stations"});
  assert.equal(calls,1);
  env.AI.run=async()=>{calls++;throw Error("quota");};
  assert.equal((await worker.fetch(request(),env)).status,429);assert.equal(calls,2);
});

test("Auto switches once inside Workers AI, fixed modes stay fixed, manager errors fail closed",async t=>{
  const ask=model=>{
    const body=JSON.stringify({...task,model});
    return worker.fetch(new Request("https://example.com/ask",{method:"POST",body,
      headers:{origin:"https://1453manamana5-web.github.io","content-type":"application/json",
        "content-length":String(Buffer.byteLength(body)),authorization:auth}}),env);
  };
  let down=false;
  t.mock.method(globalThis,"fetch",async()=>down?new Response(null,{status:503}):access("admin",true));
  const calls=[];
  const env={LIMIT:{limit:async()=>({success:true})},AI:{run:async model=>{
    calls.push(model);
    if(model.includes("gemma"))throw Error("unavailable");
    return {choices:[{message:{content:"確認"}}]};
  }}};
  assert.deepEqual(await (await ask("auto")).json(),{answer:"確認",model:"apeir"});
  assert.equal(calls.length,2);
  assert.equal((await ask("luxnora")).status,503);
  down=true;
  assert.deepEqual(await (await ask("auto")).json(),{stage:"manager"});
  assert.equal(calls.length,3);
});

test("actions-v2 retries an unwanted view once without sending an application operation",async t=>{
  t.mock.method(globalThis,"fetch",async()=>access("admin"));
  const ask=async (model,question,answers)=>{
    const body=JSON.stringify({...task,model,question,protocol:"actions-v2"});
    const calls=[];
    const response=await worker.fetch(new Request("https://example.com/ask",{method:"POST",body,
      headers:{origin:"https://1453manamana5-web.github.io","content-type":"application/json",
        "content-length":String(Buffer.byteLength(body)),authorization:auth}}),
      {LIMIT:{limit:async()=>({success:true})},AI:{run:async (name,{messages})=>{
        calls.push(name);
        assert.ok(!JSON.stringify(messages).includes(auth));
        return {response:JSON.stringify(answers.shift())};
      }}});
    assert.equal(response.status,200);
    return {calls,...await response.json()};
  };
  const view={op:"view",tool:"event"};
  for(const mode of ["auto","luxnora","apeir"]){
    const request=await ask(mode,"このイベントはもう要らないので片付けて",[view,{op:"trash"}]);
    assert.equal(request.calls.length,2);
    assert.equal(request.calls[0]===request.calls[1],mode!=="auto");
    assert.equal(request.answer,'{"op":"trash"}');
    const invalid=await ask(mode,"イベントを削除して",[view,view]);
    assert.equal(invalid.calls.length,2);
    assert.match(invalid.answer,/まだ操作は行っていません/);
    const explicit=await ask(mode,"イベントの画面を見せて",[view]);
    assert.equal(explicit.calls.length,1);
    assert.deepEqual(JSON.parse(explicit.answer),view);
  }
});
