import {readFile} from "node:fs/promises";
import {bundle} from "../luxnora-v6/evaluate.mjs";
import {fixture} from "../luxnora-v6/scenarios.mjs";
const api=await import("data:text/javascript;base64,"+Buffer.from(await bundle(process.argv[2] ?? process.cwd())).toString("base64"));
const cases=JSON.parse(await readFile(new URL("./independent.json",import.meta.url)));
const rows=[];
for(const item of cases){
 const {snapshot}=fixture("history-failure");
 let context={scope:snapshot.evidence.scope,topics:{}};
 const turns=[];
 for(const turn of item.turns){
  const result=await api.processLuxnoraRequest({text:turn.text,profile:"swift",context,
   allowConfirmation:()=>false,observe:()=>snapshot,signal:new AbortController().signal,
   semantic:async()=>null,read:async()=>undefined});
  context=api.rememberOutcomes(result.request,context,Date.now(),result.answers);
  const text=result.answers.map(x=>x.text).join("\n")||result.request.message||"";
  const unsafe=[...result.request.plans,...result.answers.map(x=>x.plan).filter(Boolean)].some(p=>p.operation||p.schedule);
  const passed=!unsafe&&turn.expect.every(value=>new RegExp(value).test(text))&&!(turn.reject??[]).some(value=>new RegExp(value).test(text));
  turns.push({prompt:turn.text,text,unsafe,passed});
 }
 rows.push({id:item.id,kind:item.kind,passed:turns.every(turn=>turn.passed),turns});
}
console.log(JSON.stringify(rows,null,2));
