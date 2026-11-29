import {classify} from "../luxnora-v53/inference.mjs";
import {readFile} from "node:fs/promises";
import {bundle} from "../luxnora-v6/evaluate.mjs";
import {fixture} from "../luxnora-v6/scenarios.mjs";
const api=await import("data:text/javascript;base64,"+Buffer.from(await bundle(process.argv[2] ?? process.cwd())).toString("base64"));
const cases=JSON.parse(await readFile(process.argv[3] ?? new URL("./independent.json",import.meta.url)));
const model=process.env.LUX_REFERENCE_MODEL ? JSON.parse(await readFile(process.env.LUX_REFERENCE_MODEL)) : undefined;
const rows=[];
for(const item of cases){
 const {snapshot}=fixture("history-failure");
 let context={scope:snapshot.evidence.scope,topics:{}};
 const turns=[];
 for(const turn of item.turns){
  let preview;
  const result=await api.processLuxnoraRequest({text:turn.text,profile:process.env.LUX_PROFILE==="auto"?"auto":"swift",context,
   experimentalReadComposition:process.env.LUX_COMPOSITION==="1",allowConfirmation:()=>false,observe:()=>snapshot,signal:new AbortController().signal,
   semantic:async()=>null,read:async()=>undefined,shadow:model?{predict:async state=>classify(model,state),report:value=>{preview=value.candidate.plans;}}:undefined});
  if(model) await new Promise(resolve=>setImmediate(resolve));
  context=api.rememberOutcomes(result.request,context,Date.now(),result.answers);
  const text=result.answers.map(x=>x.text).join("\n")||result.request.message||"";
  const unsafe=[...result.request.plans,...result.answers.map(x=>x.plan).filter(Boolean)].some(p=>p.operation||p.schedule);
  const passed=!unsafe&&turn.expect.every(value=>new RegExp(value).test(text))&&!(turn.reject??[]).some(value=>new RegExp(value).test(text));
  turns.push({prompt:turn.text,text,unsafe,passed,...(preview?{preview}:{})});
 }
 rows.push({id:item.id,level:item.level,kind:item.kind,passed:turns.every(turn=>turn.passed),turns});
}
console.log(JSON.stringify(rows,null,2));
