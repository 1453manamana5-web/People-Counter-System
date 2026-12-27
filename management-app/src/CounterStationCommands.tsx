import {useEffect,useState} from "react";
import {collection,doc,getDocsFromServer,limit,onSnapshot,orderBy,query,runTransaction,serverTimestamp,Timestamp} from "firebase/firestore";
import {getFirebaseDb,getFirebaseUid} from "../../counter-app/src/managerFirebaseClient";
import {stationActions,stationResults} from "../../counter-app/public/people-counter/station-command.mjs";
import type {CounterStation} from "./counterManagementData";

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
export async function issue(day:string,stationUid:string,action:Action,expected?:{role:string;mode:string;device?:string;assignment?:number;version?:number}) {
  const db=getFirebaseDb(),uid=await getFirebaseUid(),ref=scope(day,stationUid),id=crypto.randomUUID();
  await runTransaction(db,async tx=>{
    const [state,previous]=await Promise.all([
      tx.get(doc(db,"events",day,"counterDevices",stationUid)),tx.get(ref)]);
    const station=state.data(),previousData=previous.data(),old=readCommand(previousData);
    if (!station || expected&&(station.role!==expected.role||station.mode!==expected.mode||
        expected.device!==undefined&&(station.device!==expected.device||station.updatedAt?.toMillis?.()!==expected.assignment||
          station.configVersion!==expected.version)) || station.status!=="approved" || !station.mode || !station.updatedAt ||
        !(station.lastSeen instanceof Timestamp) || !(station.updatedAt instanceof Timestamp) ||
        station.lastSeen.toMillis()<station.updatedAt.toMillis() || Date.now()-station.lastSeen.toMillis()>90000)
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

export function CounterRemotePanel({day,station,enabled,now,version}:{
  day:string;station:CounterStation;enabled:boolean;now:number;version?:number
}) {
  const [open,setOpen]=useState(false),[command,setCommand]=useState<Command|null>(null);
  const [action,setAction]=useState<Action>("diagnose"),[busy,setBusy]=useState(false),[note,setNote]=useState("");
  const [history,setHistory]=useState<Command[]|null>(null);
  const [connected,setConnected]=useState(false),[retrying,setRetrying]=useState(false);
  const state=command?describe(command,now):"";
  const waiting=state==="端末の受信待ち"||state==="端末受信・実行中";
  const watching=open||busy||waiting;
  useEffect(()=>{
    if (!watching) return;
    let active=true, timer:ReturnType<typeof setTimeout>|undefined, stop:(()=>void)|undefined, delay=2000;
    const watch=()=>{
      stop=onSnapshot(scope(day,station.uid),{includeMetadataChanges:true},snapshot=>{
        if (!active || snapshot.metadata.hasPendingWrites) return;
        setConnected(!snapshot.metadata.fromCache);
        if (snapshot.metadata.fromCache) return;
        delay=2000;
        setRetrying(false);
        setCommand(readCommand(snapshot.data()));
      },()=>{
        if (!active) return;
        setConnected(false);
        setRetrying(true);
        timer=setTimeout(watch,delay);
        delay=Math.min(30000,delay*2);
      });
    };
    setConnected(false);
    setRetrying(false);
    watch();
    return ()=>{active=false;stop?.();clearTimeout(timer);};
  },[watching,day,station.uid]);
  const reason=!enabled ? "管理画面の接続と開催状態を確認してください。"
    : station.lastSeen===undefined||now-station.lastSeen>90000 ? "受付画面を開き、端末の通信が戻るまでお待ちください。"
    : !(Number(station.version)>=15) ? "受付画面を再読み込みして最新版に更新してください。"
    : !station.mode||station.updatedAt===undefined||station.lastSeen<station.updatedAt ? "受付での割り当て確認を待っています。"
    : station.configVersion===undefined||version!==undefined&&version!==station.configVersion ? "受付が最新の運用設定を確認するまでお待ちください。"
    : !connected ? retrying ? "指示の確認を再試行しています。" : "サーバーで指示の状態を確認しています…" : "";
  async function send() {
    if (reason || busy || waiting || !station.mode) return;
    if (["stop","camera","engine","pause","resume"].includes(action)&&!window.confirm("「"+station.name+"」に「"+stationActions[action]+"」を送りますか？")) return;
    setBusy(true);setNote("");
    try {
      await issue(day,station.uid,action,{role:station.role,mode:station.mode,device:station.device,
        assignment:station.updatedAt,version:station.configVersion});
      setHistory(null);
    }
    catch(e){
      const code=(e as {code?:string})?.code;
      setNote(code==="permission-denied" ? "指示を送信できません。権限と端末の割り当てを確認してください。"
        : e instanceof Error && !code ? e.message : "送信を確認できません。再送する前に指示の状態を確認してください。");
    }
    finally{setBusy(false);}
  }
  async function loadHistory() {
    try {
      const rows=await getDocsFromServer(query(collection(scope(day,station.uid),"history"),orderBy("issuedAt","desc"),limit(12)));
      setHistory(rows.docs.flatMap(row=>{const item=readCommand(row.data());return item?[item]:[];}));
    }catch{setNote("操作履歴を読み込めませんでした。");}
  }
  return <details className="station-remote" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>遠隔操作 {command&&<small role="status">{stationActions[command.action]} · {state}</small>}</summary>
    {(action==="camera"||action==="engine")&&<p className="cm-caption">カメラ・認識エンジンの再起動は、稼働中で通過追跡や設置試験がない場合に実行します。端末で許可が必要な場合は現地で操作してください。</p>}
    <form aria-busy={busy} className="cm-form" onSubmit={e=>{e.preventDefault();void send();}}>
      <label>操作<select disabled={busy||waiting} value={action} onChange={e=>setAction(e.target.value as Action)}>
        {Object.entries(stationActions).map(([id,label])=><option key={id} value={id}>{label}</option>)}
      </select></label>
      <button className="cm-primary" disabled={!!reason||busy||waiting}>{busy?"送信中…":waiting?state:"指示を送る"}</button>
      <button type="button" onClick={()=>void loadHistory()}>操作履歴</button>
    </form>
    {command&&state==="端末の受信待ち"&&now-command.issuedAt.toMillis()>10000&&<p className="cm-caption">受付の画面を開き、通信を確認してください。送信から2分で期限が切れます。</p>}
    {history&&(history.length?<ul>{history.map(item=><li key={item.id}>{item.issuedAt.toDate().toLocaleString("ja-JP")}　{stationActions[item.action]}　{describe(item,now)}</li>)}</ul>:<p>過去の指示はありません。</p>)}
    {note&&<p role="status">{note}</p>}
    {reason&&<p className="cm-caption" role="status">{reason}</p>}
  </details>;
}
