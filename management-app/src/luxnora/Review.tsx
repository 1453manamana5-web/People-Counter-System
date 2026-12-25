import {useRef,useState} from "react";
import {scheduleValid} from "../counterLifecycle";
import type {Evidence} from "./assistant";
import {assignmentKey,recipients,remoteNames,type Controls,type PlanRequest} from "./operations";

export type Proposal=Extract<PlanRequest,{kind:"remote"|"event"}>;
export function Review({proposal,source,evidence,controls,cancel,complete,busy}:{
  proposal:Proposal;source?:string;evidence:Evidence;controls:Controls;cancel:()=>void;complete:(text:string,sent?:boolean)=>void;busy:(value:boolean)=>void;
}){
  const [key]=useState(()=>proposal.kind==="remote"?assignmentKey(evidence,proposal):"");
  const [event,setEvent]=useState(()=>proposal.kind==="event"?proposal.draft:null);
  const [saving,setSaving]=useState(false),lock=useRef(false);
  const [error,setError]=useState("");
  const remote=proposal.kind==="remote"?proposal:null;
  const targets=remote?recipients(evidence.stations,evidence.mode,remote):[];
  const stale=remote&&key!==assignmentKey(evidence,remote);
  const blocked=saving?"":!controls.allowed||!navigator.onLine?"接続と権限を確認してください。":
    stale?"端末または開催状態が変わりました。取り消してからもう一度指示してください。":
    remote&&(!targets.length||!evidence.day||evidence.day.stage==="finished"||!evidence.stationsFromServer)?"現在の開催日と区分で操作できる端末がありません。":
    remote&&targets.some(s=>!s.lastSeen||evidence.now-s.lastSeen>90000||!(Number(s.version)>=15))?"端末の通信またはバージョンを確認してください。":"";
  async function execute(){
    if(lock.current||blocked)return;
    if(event&&(!event.name.trim()||!event.venue.trim()||!scheduleValid(event.days[0]))){
      setError("イベント名・会場・日付を入力し、終了を開始より後にしてください。");return;
    }
    lock.current=true;setSaving(true);busy(true);setError("");
    try{
      if(remote){
        const result=await controls.dispatch(remote,key);
        complete(result.text,result.sent);
      }
      if(event){
        if(await controls.create(event))complete("イベントを作成しました。");
        else setError("保存を確認できません。イベント一覧と通信状態を確認してください。");
      }
    }catch{setError("操作結果を確認できません。再試行の前に最新の状態を確認してください。");}
    finally{setSaving(false);lock.current=false;busy(false);}
  }
  return <div className="lx-review" role="group" aria-label="実行前の確認">
    {source&&<small>AIの提案　「{source}」</small>}
    {event&&<>
      <strong>イベントを作成</strong>
      <label>イベント名<input disabled={saving} maxLength={100} value={event.name} onChange={e=>setEvent({...event,name:e.target.value})}/></label>
      <label>会場<input disabled={saving} placeholder="会場を入力" maxLength={100} value={event.venue} onChange={e=>setEvent({...event,venue:e.target.value})}/></label>
      {(["date","start","end"] as const).map((k,i)=><label key={k}>{["開催日","開始","終了"][i]}
        <input disabled={saving} type={i===0?"date":"time"} value={event.days[0][k]}
          onChange={e=>setEvent({...event,days:[{...event.days[0],[k]:e.target.value}]})}/></label>)}
      <small>日本時間で作成し、受付端末の接続申請を開始します。</small>
    </>}
    {remote&&<>
      <strong>{evidence.name} · {evidence.mode==="live"?"本番":"試験"}</strong>
      <p>{evidence.day?.date}　{remote.side==="all"?"入口と出口":remote.side==="in"?"入口":"出口"} · {remoteNames[remote.action]}</p>
      {targets.map(s=><p key={s.uid}>{s.role==="in"?"入口":"出口"}　{s.name}</p>)}
      {remote.action==="stop"&&<small>計測を停止します。再度の計測開始には現地の操作が必要になる場合があります。</small>}
      {(remote.action==="camera"||remote.action==="engine")&&<small>再初期化の間は通過を計測できない場合があります。</small>}
      {remote.action==="pause"&&<small>一時停止中の通過は自動計測されません。</small>}
    </>}
    {(blocked||error)&&<p role="alert">{blocked||error}</p>}
    <div><button disabled={saving} type="button" onClick={cancel}>キャンセル</button>
      <button className="lx-apply" type="button" disabled={saving||!!blocked} onClick={()=>void execute()}>
        {saving?"処理中…":event?"作成する":"指示を送る"}</button></div>
  </div>;
}
