import {useState} from "react";
import {ManagementReview,type ManagementPrompt,type Choice} from "./ManagementReview";
import {dateText} from "../counterReport";
import type {Evidence} from "./assistant";
import {reviseCounterPassage,type CounterOperation,type CounterPassageFields} from "../counterManagementData";

const describe=(r:CounterPassageFields)=>[dateText(r.at),r.direction==="in"?"入場":"退場",r.person==="staff"?"部員":"来場者",r.invalid?"無効":"有効"].join(" · ");
export function RecordReview({prompt,evidence:e,rows,operator,canAct}:{
  prompt:ManagementPrompt;evidence:Evidence;rows:CounterOperation[];operator:string;canAct:()=>boolean
}){
  const a=prompt.action;
  const [reason,setReason]=useState(a.op==="resolve"?a.reason??"":"");
  const [busy,setBusy]=useState(false);
  if(a.op!=="resolve"&&a.op!=="recordDetail")return null;
  const detail=a.op==="recordDetail";
  const conflicts=new Set(e.analysis?.issues.filter(i=>i.code==="修正競合").map(i=>i.target));
  const matches=(e.analysis?.effective??[]).filter(row=>(detail||conflicts.has(row.originalId))&&(!a.side||row.direction===a.side)&&
    (a.minute===undefined||row.at>=a.minute&&row.at<a.minute+60000)).sort((x,y)=>y.at-x.at);
  const choices:Choice[]=[];
  const relevant=matches.filter(row=>!a.latest||row.at===matches[0].at);
  const history=new Map<string,Extract<CounterOperation,{kind:"revision"}>[]>();
  for(const op of rows)if(op.kind==="revision"){
    const list=history.get(op.target)??[];
    list.push(op);history.set(op.target,list);
  }
  for(const row of relevant){
    const label=describe(row)+" · "+row.originalId.slice(-6);
    const edits=history.get(row.originalId)??[];
    const key=JSON.stringify([row.id,e.day?.version,edits.map(r=>r.id).sort()]);
    if(detail){
      choices.push({key,label,match:!!a.latest||a.minute!==undefined,run:async()=>({ok:true,text:[
        label,row.source==="auto"?"自動計測":"手動追加",row.clockWarning,
        ...edits.map(r=>dateText(r.rawAt)+"　"+describe(r.after)+"　"+r.reason),
        conflicts.has(row.originalId)?"競合があります。採用する内容を指定して解決できます。":""
      ].filter(Boolean).join("\n")})});
      continue;
    }
    const siblings=edits.filter(r=>r.parent===row.id);
    if(siblings.length<2)continue;
    for(const edit of siblings){
      choices.push({key:key+edit.id,label:label+" → "+describe(edit.after)+" · "+edit.reason,
        detail:"採用する修正　"+describe(edit.after)+"（"+edit.reason+"）",
        disabled:!reason.trim()?"解決理由を入力してください。":"",
        run:async()=>{
          if(!e.day||!canAct()||!e.ledgerFromServer||e.config?.verified)throw Error("開催状態を再確認してください。");
          await reviseCounterPassage(e.day.id,e.mode,row,edit.after,reason,siblings.map(s=>s.id),undefined,{version:e.day.version,operator});
          return {ok:true,text:"競合した履歴を残し、選択した内容を採用しました。"+describe(edit.after)};
        }});
    }
  }
  return <ManagementReview {...prompt} canAct={canAct} choices={choices} busy={v=>{setBusy(v);prompt.busy(v)}}
    fields={!detail&&choices.length>0?<label>解決理由<input disabled={busy} value={reason} maxLength={180} onChange={event=>setReason(event.target.value)}/></label>:undefined}
    button={detail?"詳細を取得":"選択した修正を採用"}/>;
}
