import {useEffect,useState} from "react";
import {collection,getDocsFromServer,onSnapshot,orderBy,query,limit} from "firebase/firestore";
import {transferManager} from "./counterManagerRequests";
import {getFirebaseDb,signOutTransferredManager} from "../../counter-app/src/managerFirebaseClient";
import type {CounterManager} from "./counterAuth";
import type {CounterStation} from "./counterManagementData";
import {commandLabels,type Command} from "./counterLifecycle";
import {Trend} from "./Trend";
import type {Evidence} from "./luxnora/assistant";

const fmt=(n?:number)=>n==null?"—":n.toLocaleString("ja-JP");
const when=(t:number)=>new Date(t).toLocaleString("ja-JP",{timeZone:"Asia/Tokyo",month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});
const names={in:"入口",out:"出口"};
export function stationState(row:CounterStation|undefined,now:number){
  if(!row)return "未接続";
  if(!row.lastSeen||now-row.lastSeen>180000)return "通信未確認";
  if(row.alert==="storage"||row.alert==="network"||row.alert==="camera")return "要確認";
  return row.camera&&row.ai?"計測中":"待機中";
}
export function Summary({evidence,details,go}:{evidence:Evidence;details:boolean;go:(page:"stations"|"event"|"analysis",side?:"in"|"out")=>void}){
  const {analysis:r,config,now,stations,mode,current,sealed,prediction}=evidence;
  const peak=r?.timeline.reduce((n,p)=>Math.max(p.occupancy,n),0);
  const end=config?.closed??now,start=config?.opened;
  const mean=r?.area!=null&&start!=null&&end>start?Math.round(r.area/(end-start)):undefined;
  const points=start==null||!r?[]:[{at:start,occupancy:0},...r.timeline,{at:end,occupancy:r.occupancy}];
  const max=Math.max(1,...(r?.hours??[]).map(p=>Math.max(p.entries,p.exits)));
  return <>
    <div className={"totals"+(details?" four":"")} data-lux-focus="occupancy">
      {details?<><div>累計入場<strong>{fmt(r?.entries)}<small>回</small></strong></div><div>累計退場<strong>{fmt(r?.exits)}<small>回</small></strong></div></>:<div>現在の滞在人数<strong>{fmt(r?.occupancy)}<small>人</small></strong></div>}
      <div>{details?"最大滞在人数":"本日のピーク"}<strong>{fmt(peak)}<small>人</small></strong></div>
      {details&&<div>平均滞在人数<strong>{fmt(mean)}<small>人</small></strong></div>}
    </div>
    {!details&&(["in","out"] as const).map(side=>{
      const s=stations.find(v=>v.role===side&&v.status==="approved");
      const status=stationState(s,now);
      return <button className="gate-row" key={side} onClick={()=>s?go("stations",side):go("stations")}>
        <svg width="28" height="32" viewBox="0 0 24 28" stroke="currentColor" strokeWidth="1.8" fill="none" style={{transform:side==="in"?"none":"scaleX(-1)"}}><path d="M4 5L20 2V26L4 23Z"/><circle cx="15" cy="14" r=".9"/></svg>
        {names[side]}<span className="signal" data-live={status==="計測中"&&s?.mode===mode}>{s&&s.mode&&s.mode!==mode?(s.mode==="test"?"試験":"本番"):status}</span>
        <strong>{fmt(side==="in"?r?.entries:r?.exits)}回</strong><span>›</span></button>
    })}
    {start!=null&&r?<><Trend lines={[{name:"滞在人数",points},...(details&&prediction.length?[{name:"予測",points:[points.at(-1)!,...prediction],color:"#6857c7",dashed:true}]:[])]} from={start} to={details?prediction.at(-1)?.at??end:end}/>
      {!current&&!sealed&&<p className="cm-caption">暫定値　通信状況や未同期の記録により変わります。</p>}
    </>:<div className="empty-action"><p>{config?"計測開始後に滞在人数の推移が表示されます。":"集計の設定を確認しています。"}</p><button onClick={()=>go("event")}>開催状況を確認</button></div>}
    {details&&r&&<><h2>時間帯別の入退場</h2><p className="cm-caption">入場（青）・退場（水色）</p><div className="bars">{r.hours.map(p=><div key={p.at}>
      <i style={{height:110*p.entries/max}}>{p.entries}</i><i style={{height:110*p.exits/max}}>{p.exits}</i>
      <small>{new Date(p.at).toLocaleTimeString("ja-JP",{timeZone:"Asia/Tokyo",hour:"numeric"})}</small></div>)}</div>
      {!!r.issues.length&&<details><summary>確認が必要な記録 {r.issues.length}件</summary>{[...new Set(r.issues.map(p=>p.code))].map(c=><p key={c}>{c}</p>)}</details>}</>}
  </>;
}
export function MemberList({manager,enabled}:{manager:CounterManager;enabled:boolean}){
  const [rows,setRows]=useState<CounterManager[]>([manager]);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState("");
  const [current,setCurrent]=useState(false);
  const admin=manager.role==="admin";
  useEffect(()=>{
    if(!admin)return;
    return onSnapshot(collection(getFirebaseDb(),"counterManagers"),{includeMetadataChanges:true},list=>{
      if(list.metadata.fromCache||list.metadata.hasPendingWrites){setCurrent(false);return;}
      setRows(list.docs.filter(s=>s.get("enabled")===true&&["admin","subAdmin"].includes(s.get("role")))
        .map(s=>({uid:s.id,terminalId:s.id,name:String(s.get("name")??"管理端末"),role:s.get("role")})));
      setCurrent(true);
    },()=>{setError("一覧を取得できません。管理端末を開き直してください。");setCurrent(false);});
  },[manager.uid,admin]);

  async function handOver(person:CounterManager){
    if(!admin||busy||!enabled||!current||!navigator.onLine||person.uid===manager.uid||person.role!=="subAdmin")return;
    if(!window.confirm("「"+person.name+"」（UID末尾 "+person.uid.slice(-6)+"）に管理者権限を渡しますか？\n\nこの端末はログアウトし、接続申請画面に戻ります。再度使うには新しい管理者の承認が必要です。"))return;
    setBusy(person.uid);
    setError("");
    try {
      await transferManager(manager.uid,person);
    } catch {
      setBusy("");
      setError("引き継ぎを確認できませんでした。通信状況と相手の権限を確認してください。");
      return;
    }
    try {await signOutTransferredManager(manager.uid);}
    catch {setError("引き継ぎは完了しました。再読み込みしてログアウトを完了してください。");}
  }

  return <section className="cm-section" aria-busy={!!busy}><h2>管理端末</h2>
    {admin&&current&&!rows.some(p=>p.role==="subAdmin")&&<p className="cm-caption">権限を渡すには「承認待ち」で相手を副管理者として承認してください。</p>}
    {error&&<p role="alert">{error}</p>}
    {rows.map(p=><details className="plain" key={p.uid}><summary>{p.uid===manager.uid&&p.name==="管理者"?"この端末":p.name+(p.uid===manager.uid?"（この端末）":"")}　{p.role==="admin"?"管理者":"副管理者"}</summary>
      <p>端末UID　<code>{p.uid}</code></p><p>イベントの作成・運営、記録の修正{p.role==="admin"?"、端末の承認":""}</p>
      {admin&&p.uid!==manager.uid&&p.role==="subAdmin"&&<>
        <p className="cm-caption">権限を渡すと、この端末はログアウトします。</p>
        <button type="button" disabled={!enabled||!current||!!busy} onClick={()=>void handOver(p)}>
          {busy===p.uid?"引き継ぎ中…":"管理者権限を渡す"}
        </button>
      </>}
    </details>)}
  </section>
}
export function Activity({day,stations}:{day:string;stations:CounterStation[]}){
  const [actions,setActions]=useState<{label:string;at:number}[]>([]);
  const [state,set]=useState("履歴を読み込んでいます");
  useEffect(()=>{
    let active=true;
    getDocsFromServer(query(collection(getFirebaseDb(),"counterDays",day,"actions"),orderBy("updatedAt","desc"),limit(60))).then(list=>{
      if(!active)return;
      setActions(list.docs.map(p=>({label:commandLabels[p.get("command") as Command],at:p.get("updatedAt").toMillis()})));set("");
    }).catch(()=>set("開催履歴の取得に失敗しました。"));
    return ()=>{active=false};
  },[day]);
  const rows=[...stations.map(s=>({label:s.name+"　接続申請",at:s.requestedAt})),...actions].sort((a,b)=>b.at-a.at);
  return <section className="cm-section"><h2>申請・開催履歴</h2><p role="status">{state||(!rows.length?"履歴はまだありません。":"")}</p>
    {rows.map((r,i)=><div className="pcs-row plain" key={i}>{r.label}<small>{when(r.at)}</small></div>)}
    <p className="cm-caption">遠隔操作の履歴は各受付端末の詳細から確認できます。</p></section>
}
export function Preferences({manager,lock,status,open}:{manager:CounterManager;lock:()=>void;status:string;open:(page:"stations"|"records"|"event")=>void}){
  const [motion,setMotion]=useState(()=>localStorage.getItem("pcs-calm")==="true");
  return <section><h1>設定</h1><div className="pcs-row totals"><b>{manager.name}　{manager.role==="admin"?"管理者":"副管理者"}</b><button onClick={lock}>ロック</button></div>
    <div className="preferences"><div><h2>この端末のみ</h2>
      <details className="plain"><summary>一般</summary>端末UID　<code>{manager.uid}</code></details>
      <details className="plain"><summary>外観</summary><label><input type="checkbox" checked={motion} onChange={e=>{setMotion(e.target.checked);document.body.toggleAttribute("data-calm",e.target.checked);localStorage.setItem("pcs-calm",String(e.target.checked))}}/> 光と動きを抑える</label></details>
      <details className="plain"><summary>Luxnora・通知</summary><p>右上のLuxnoraから「支援設定」で通知の頻度を選べます。</p></details>
      <details className="plain"><summary>システム情報</summary>People Counter System · 交通研究部<p>日本標準時（JST）</p></details>
      <a className="plain" href="?local">端末内の記録を開く</a></div>
      <div><h2>運営・データ</h2>
      <button className="plain" onClick={()=>open("stations")}>端末と権限　›</button>
      <button className="plain" onClick={()=>open("event")}>計測・開催設定　›</button>
      <details className="plain"><summary>通信・同期</summary>Firebase　{status}<p>受付端末の未同期件数は「端末」で確認できます。</p></details>
      <button className="plain" onClick={()=>open("records")}>記録・データ出力　›</button></div></div>
  </section>
}
