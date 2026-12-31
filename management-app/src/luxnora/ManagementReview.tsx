import {useRef,useState,type ReactNode} from "react";
import {managementLabel,type ManagementAction} from "./semanticAction";
import type {Outcome} from "./actionTypes";

export type ManagementPrompt={
  action:ManagementAction;source:string;chatChoices?:Choice[];busy:(value:boolean)=>void;finish:(result:Outcome)=>void;
};
export type Choice={
  // Never use a position in a mutable list to identify the target.
  key:string;label:string;detail?:string;disabled?:string;match?:boolean;
  // Only an explicit local input for this exact choice can satisfy a challenge.
  confirmName?:string;button?:string;
  // A blocked ordinary deletion can offer a separate, explicit review. The
  // selection key includes the event identity and current day versions.
  forceReview?:{confirmName:string;note:string;run:()=>Promise<Outcome>};
  run?:()=>Promise<Outcome>;content?:ReactNode|((pending:(saving:boolean)=>void)=>ReactNode);
};
type Props=ManagementPrompt&{
  fields?:ReactNode;choices:Choice[];blocked?:string;note?:string;canAct:()=>boolean;button?:string;
};

export function ManagementReview({action,source,busy,finish,fields,choices,blocked,note,canAct,button}:Props){
  const [key,select]=useState(()=>{
    const matches=choices.filter(c=>c.match);
    return matches.length===1?matches[0].key:"";
  });
  const [saving,setSaving]=useState(false);
  const [confirmation,confirmName]=useState({key:"",value:""});
  const flight=useRef(false);
  const [forceKey,reviewForce]=useState("");
  const selected=choices.find(c=>c.key===key);
  const force=action.op==="trash"&&forceKey===key?selected?.forceReview:undefined;
  const target=selected&&force?{...selected,...force,disabled:undefined,button:"全日程を強制削除"}:selected;
  const entered=confirmation.key===key?confirmation.value:"";
  const needsName=target?.confirmName!==undefined&&entered!==target.confirmName;
  const problem=blocked||target?.disabled||(key&&!target?"対象の状態が変わりました。最新の内容を確認してください。":
    !choices.length?"該当する対象がありません。":"");
  async function execute(){
    if(problem||needsName||!target?.run||flight.current)return;
    if(!canAct())return finish({ok:false,text:"接続・開催日・端末の権限を確認してください。実行していません。"});
    flight.current=true;setSaving(true);busy(true);
    try{finish(await target.run());}
    catch(error){
      finish({ok:false,text:error instanceof Error&&!("code" in error)?error.message:"処理結果を確認できません。再試行前に最新の状態と権限を確認してください。"});
    }finally{busy(false);}
  }
  return <div className="lx-review" role="group" aria-label="管理操作の確認" aria-busy={saving}>
    <small>依頼　{source}</small>
    <strong>{managementLabel(force?{op:"forcePurge"}:action)}</strong>
    {force?<p>{force.note}</p>:note&&<p>{note}</p>}
    {fields}
    {!blocked&&choices.length>0&&(choices.length>1||!key||!target?
      <label>対象<select aria-label="対象" disabled={saving} value={key} onChange={e=>{select(e.target.value);reviewForce("");confirmName({key:"",value:""});}}>
        <option value="">選択してください</option>
        {choices.map(c=><option key={c.key} value={c.key}>{c.label}</option>)}
      </select></label>:<p>{target.label}</p>)}
    {target?.detail&&<p>{target.detail}</p>}
    {!problem&&target?.confirmName!==undefined&&<>
      <p>確認のため「{target.confirmName}」と入力してください。</p>
      <label>イベント名<input autoComplete="off" disabled={saving} value={entered}
        onChange={e=>confirmName({key,value:e.target.value})}/></label>
      {entered&&needsName&&<small role="alert">イベント名が一致しません。削除は開始していません。</small>}
    </>}
    {problem&&<p className="lx-warning" role="alert">{problem}</p>}
    {!blocked&&target?.disabled&&target.forceReview&&<button type="button" disabled={saving}
      onClick={()=>reviewForce(key)}>強制削除の確認に進む（復元不可）</button>}
    {!problem&&(typeof target?.content==="function"?target.content(value=>{
      setSaving(value);busy(value);
    }):target?.content)}
    <div className="lx-confirm-buttons">
      <button disabled={saving} type="button" onClick={()=>finish({ok:false,text:target?.content?"操作を終了しました。":"キャンセルしました。変更はありません。"})}>
        {target?.content?"閉じる":"キャンセル"}</button>
      {!target?.content&&<button className="lx-apply" type="button" disabled={saving||!!problem||needsName||!target?.run} onClick={()=>void execute()}>
        {saving?"処理中…":target?.button??button??"実行する"}</button>}
    </div>
  </div>;
}
