import {safeTool,type Tool} from "./workspaceTools";
import {safeTarget,type Destination} from "./screen";

export type Turn={label:string;question:string;answer:string;target?:Destination;model:string;local?:boolean;tool?:Tool};
export type Thread={id:string;updated:number;turns:Turn[]};
export type Archive={active:string;threads:Thread[]};
export const historyKey=(operator:string,scope:string)=>"pcs-luxnora-chats-v1:"+JSON.stringify([operator,scope]);
export const newThread=()=>({active:crypto.randomUUID(),threads:[] as Thread[]});
const text=(s:unknown,n:number):s is string=>typeof s==="string"&&s.length>0&&s.length<=n;
export const incompleteAnswer="この質問の回答は履歴に残っていません。入力欄に戻して再送できます。";
function cleanTurn(t:Turn):Turn[]{
  if(!text(t?.question,500)||!text(t.answer,2400)||!text(t.label,80)||!text(t.model,32))return [];
  // Older cloud answers stored the display name. Local actions use the app name.
  const model=t.local===true?t.model:t.model==="Luxnora"?"Core":t.model==="Apeir"?"Pro":t.model;
  return [{question:t.question,answer:t.local===true&&t.label==="未完了"&&t.answer==="回答を保存する前に通信が中断されました。"?incompleteAnswer:t.answer,label:t.label,model,local:t.local===true,target:safeTarget(t.target),tool:t.local===true?safeTool(t.tool):undefined}];
}
export function restore(raw:string|null):Archive{
  const empty=newThread();
  if(!raw)return empty;
  try{
    const data=JSON.parse(raw);
    if(!Array.isArray(data?.threads))return empty;
    const threads:Thread[]=[];
    for(const t of data.threads.slice(0,30)){
      if(!text(t?.id,80)||!Array.isArray(t.turns)||!Number.isSafeInteger(t.updated)||t.updated<0||t.updated>8640000000000000||
        threads.some(row=>row.id===t.id))continue;
      const turns=t.turns.slice(-50).flatMap(cleanTurn);
      if(turns.length)threads.push({id:t.id,updated:t.updated,turns});
    }
    return {active:threads.some(t=>t.id===data.active)?data.active:empty.active,threads};
  }catch{return empty;}
}
export function appendTurn(data:Archive,turn:Turn,now:number):Archive{
  const current=data.threads.find(t=>t.id===data.active);
  const next={id:data.active,updated:now,turns:[...(current?.turns??[]).slice(-49),turn]};
  return {active:data.active,threads:[next,...data.threads.filter(t=>t.id!==next.id).slice(0,29)]};
}
export function deleteThread(data:Archive,id:string):Archive{
  return {active:data.active===id?newThread().active:data.active,threads:data.threads.filter(t=>t.id!==id)};
}
export function contextFor(turns:Turn[]){
  return turns.filter(t=>!t.local).slice(-2).map(({question,answer,label})=>({question,answer:answer.slice(0,700),label}));
}
