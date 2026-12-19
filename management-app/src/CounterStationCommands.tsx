import {useEffect,useState} from "react";
import {collection,doc,getDocsFromServer,limit,onSnapshot,orderBy,query,runTransaction,serverTimestamp,Timestamp} from "firebase/firestore";
import {getFirebaseDb,getFirebaseUid} from "../../counter-app/src/managerFirebaseClient";
import {stationActions,stationResults} from "../../counter-app/public/people-counter/station-command.mjs";
import type {CounterStation} from "./counterManagementData";
import {publishCounterEnrollment} from "./counterEvents";

type Action=keyof typeof stationActions;
type Command={
  id:string;action:Action;state:"issued"|"running"|"finished";
  issuedAt:Timestamp;startedAt?:Timestamp;finishedAt?:Timestamp;downtimeMs?:number;result?:keyof typeof stationResults;
};
const scope=(day:string,uid:string)=>doc(getFirebaseDb(),"events",day,"counterCommands",uid);
function readCommand(value:Record<string,unknown>|undefined):Command|null {
  return value && value.issuedAt instanceof Timestamp && typeof value.id==="string" && typeof value.action==="string" &&
    Object.prototype.hasOwnProperty.call(stationActions,value.action) ? value as Command : null;
}
function describe(command:Command,now:number) {
  if (command.state==="finished") {
    const elapsed=command.downtimeMs;
    return stationResults[command.result??"failed"]+(elapsed===undefined?"":"（計測停止 約"+Math.max(1,Math.round(elapsed/1000))+"秒）");
  }
  if (command.state==="running") return now-(command.startedAt?.toMillis()??now)>=240000?"実行結果未確認":"端末受信・実行中";
  return now-command.issuedAt.toMillis()>=120000?"期限切れ":"端末の受信待ち";
}
async function issue(day:string,stationUid:string,action:Action) {
  const db=getFirebaseDb(),uid=await getFirebaseUid(),ref=scope(day,stationUid),id=crypto.randomUUID();
  await runTransaction(db,async tx=>{
    const [state,previous]=await Promise.all([
      tx.get(doc(db,"events",day,"counterDevices",stationUid)),tx.get(ref)]);
    const station=state.data(),previousData=previous.data(),old=readCommand(previousData);
    if (!station || station.status!=="approved" || !station.mode || !station.updatedAt ||
        !(station.lastSeen instanceof Timestamp) || Date.now()-station.lastSeen.toMillis()>90000)
      throw new Error("端末の通信と割り当てを確認してください。");
    const config=await tx.get(doc(db,"events",day,"counterConfig",station.mode));
    const version=config.get("version");
    if (!Number.isSafeInteger(version) || version!==station.configVersion)
      throw new Error("端末が最新の運用設定を適用した後に送信できます。");
    if (old) {
      const status=describe(old,Date.now());
      if (status==="端末の受信待ち" || status==="端末受信・実行中")
        throw new Error("前回の指示が処理中です。");
      tx.set(doc(ref,"history",old.id),previousData!);
    }
    tx.set(ref,{id,action,device:station.device,role:station.role,mode:station.mode,
      assignment:station.updatedAt,configVersion:version,state:"issued",issuedAt:serverTimestamp(),issuedBy:uid});
  });
}

export function CounterPairPanel({day,enabled,eventName}:{day:string;enabled:boolean;eventName?:string}) {
  const [state,setState]=useState<"idle"|"loading"|"ready"|"error">("idle");
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    if(!enabled)return;
    let active=true;setState("loading");
    void publishCounterEnrollment(day).then(()=>{if(active)setState("ready");},()=>{if(active)setState("error");});
    return()=>{active=false;};
  },[day,enabled,eventName,retry]);
  const url=new URL("../people-counter/",window.location.href);
  url.searchParams.set("day", day);
  return <section className="cm-section">
    <h2>受付端末の接続先</h2>
    <p className="cm-caption">{eventName||"選択中のイベント"} · {day.slice(-10)}</p>
    {!enabled?<p>現在は新規申請を受け付けていません。</p>:<>
      <p role="status">{state==="ready"?"申請受付中":state==="error"?"申請受付を開始できませんでした。": "申請受付を確認中…"}</p>
      <p>受付端末で「申請する」を押すと、下の一覧に届きます。承認すると端末の計測画面が自動で開きます。</p>
      <div className="cm-form">{state==="ready"&&<a href={url.href} target="_blank" rel="noopener noreferrer">この開催日の受付アプリを開く</a>}{state==="error"&&<button type="button" onClick={()=>setRetry(v=>v+1)}>再試行</button>}</div>
    </>}
  </section>;
}

export function CounterRemotePanel({day,station,enabled,now}:{day:string;station:CounterStation;enabled:boolean;now:number}) {
  const [open,setOpen]=useState(false),[command,setCommand]=useState<Command|null>(null);
  const [action,setAction]=useState<Action>("diagnose"),[busy,setBusy]=useState(false),[note,setNote]=useState("");
  const [history,setHistory]=useState<Command[]|null>(null);
  const canSend=enabled && station.lastSeen!==undefined && now-station.lastSeen<=90000 && Number(station.version)>=15;
  useEffect(()=>{
    if (!open) return;
    return onSnapshot(scope(day,station.uid),{includeMetadataChanges:true},snapshot=>{
      if (!snapshot.metadata.fromCache&&!snapshot.metadata.hasPendingWrites) setCommand(readCommand(snapshot.data()));
    },()=>setNote("端末への指示を確認できません。"));
  },[open,day,station.uid]);
  async function send() {
    if (["stop","camera","engine"].includes(action)&&!window.confirm("計測が止まる可能性があります。入口・出口の状況を確認して指示を送りますか？")) return;
    setBusy(true);setNote("");
    try {await issue(day,station.uid,action);setHistory(null);}
    catch(e){setNote(e instanceof Error&&!("code" in e)?e.message:"指示を送信できませんでした。最新の端末状態を確認してください。");}
    finally{setBusy(false);}
  }
  async function loadHistory() {
    try {
      const rows=await getDocsFromServer(query(collection(scope(day,station.uid),"history"),orderBy("issuedAt","desc"),limit(12)));
      setHistory(rows.docs.flatMap(row=>{const item=readCommand(row.data());return item?[item]:[];}));
    }catch{setNote("操作履歴を読み込めませんでした。");}
  }
  return <details onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>遠隔操作</summary>
    <p className="cm-caption">カメラ・認識エンジンの再起動は、稼働中で通過追跡や設置試験がない場合に実行します。端末で許可が必要な場合は現地で操作してください。</p>
    <form className="cm-form" onSubmit={e=>{e.preventDefault();void send();}}>
      <label>操作<select value={action} onChange={e=>setAction(e.target.value as Action)}>
        {Object.entries(stationActions).map(([id,label])=><option key={id} value={id}>{label}</option>)}
      </select></label>
      <button disabled={!canSend||busy}>端末へ指示</button>
      <button type="button" onClick={()=>void loadHistory()}>操作履歴</button>
    </form>
    {command&&<p role="status">{stationActions[command.action]}　{describe(command,now)}</p>}
    {history&&(history.length?<ul>{history.map(item=><li key={item.id}>{item.issuedAt.toDate().toLocaleString("ja-JP")}　{stationActions[item.action]}　{describe(item,now)}</li>)}</ul>:<p>過去の指示はありません。</p>)}
    {note&&<p role="status">{note}</p>}
    {!canSend&&<p className="cm-caption">送信には更新済みの計測端末との通信が必要です。</p>}
  </details>;
}
