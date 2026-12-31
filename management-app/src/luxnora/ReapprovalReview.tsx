import {useState} from "react";
import {publishCounterEnrollment} from "../counterEvents";
import {saveCounterStation,type CounterStation} from "../counterManagementData";
import {dateText} from "../counterReport";
import {sideName} from "./actionPolicy";
import type {Evidence} from "./assistant";
import {ManagementReview,type ManagementPrompt,type Choice} from "./ManagementReview";

export function ReapprovalReview({prompt,evidence:e,stations,canAct}:{
  prompt:ManagementPrompt;evidence:Evidence;stations:CounterStation[];canAct:()=>boolean
}){
  const [waiting,setWaiting]=useState(false);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState("");
  const [version]=useState(e.day?.version);
  const day=e.day,a=prompt.action;
  if(a.op!=="reapprove"||!day)return null;
  const requests=stations.filter(s=>s.status==="pending"&&(!a.name||a.name===s.name)&&(!a.side||a.side===s.role));
  const choices:Choice[]=requests.map(station=>({
    key:JSON.stringify([station.uid,station.device,station.name,station.role,station.requestedAt,station.updatedAt]),
    label:station.name+" · "+sideName[station.role]+" · "+dateText(station.requestedAt)+" · "+station.uid.slice(-6),
    disabled:e.stations.some(t=>t.role===station.role)?"この方向は他の端末が使用中です。":"",
    run:async()=>{
      await saveCounterStation(day.id,station.uid,{status:"approved"},undefined,{dayVersion:day.version,station});
      return {ok:true,text:station.name+"を"+sideName[station.role]+"として承認しました。"};
    }
  }));
  const blocked=version!==day.version||day.stage==="finished"?"開催状態が変わったか、開催日が終了しました。":error;
  async function begin(){
    if(!day||saving||blocked||!canAct())return;
    setSaving(true);prompt.busy(true);
    try{await publishCounterEnrollment(day.id,{version:day.version,name:e.name});setWaiting(true);}
    catch{setError("申請受付を開始できませんでした。通信状態と開催日を確認してください。");}
    finally{setSaving(false);prompt.busy(false);}
  }
  if(choices.length||blocked)return <ManagementReview {...prompt} canAct={canAct} choices={choices} button="再申請を承認"
    blocked={blocked} note={e.name+" · "+day.date+"　再申請した現地端末と照合してください。"}/>;
  return <div className="lx-review" role="group" aria-label="管理操作の確認">
    <strong>{e.name} · {day.date}　受付端末の再承認</strong>
    <p role="status">{waiting?"受付中です。端末から再申請が届くとここで承認できます。":"再承認には端末からの再申請が必要です。受付を開始するとイベント名と日付を申請画面に公開します。"}</p>
    <div className="lx-confirm-buttons"><button disabled={saving} onClick={()=>prompt.finish({ok:false,text:waiting?"申請受付を開始しました。端末は未承認です。":"再承認を取り消しました。"})}>{waiting?"待機を終了":"キャンセル"}</button>
    {!waiting&&<button className="lx-apply" disabled={saving} onClick={()=>void begin()}>再申請の受付を開始</button>}</div>
  </div>;
}
