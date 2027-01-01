import {LayoutSetting,useModernLayout} from "./LayoutSetting";
import {ManagementReview,type ManagementPrompt,type Choice} from "./luxnora/ManagementReview";
import {namedTargets} from "./luxnora/adminCommands";
import {memo,useEffect,useState,useId} from "react";
import {collection,getDocsFromServer,onSnapshot,orderBy,query,where,limit} from "firebase/firestore";
import {activeManagers,managerAccounts} from "./managerAccounts";
import {manageMembers,transferManager,type MemberAction} from "./counterManagerRequests";
import {getFirebaseDb,signOutTransferredManager} from "../../counter-app/src/managerFirebaseClient";
import type {CounterManager} from "./counterAuth";
import type {CounterStation} from "./counterManagementData";
import {commandLabels,type Command} from "./counterLifecycle";
import {occupancyPath} from "./occupancyPath";
import {Trend} from "./Trend";
import type {Evidence} from "./luxnora/assistant";

const fmt=(n?:number)=>n==null?"—":n.toLocaleString("ja-JP");
const when=(t:number)=>new Date(t).toLocaleString("ja-JP",{timeZone:"Asia/Tokyo",month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});
const names={in:"入口",out:"出口"};
export function stationState(row:CounterStation|undefined,now:number){
  if(!row)return "未接続";
  if(!row.lastSeen||now-row.lastSeen>180000)return "通信未確認";
  if(row.camera&&row.alert==="paused")return "一時停止中";
  if(row.alert==="storage"||row.alert==="network"||row.alert==="camera")return "要確認";
  return row.camera&&row.ai?"計測中":"待機中";
}
type VisitPoint={at:number;occupancy:number};
const MiniTrend=memo(function MiniTrend({rows,start,end}:{rows:VisitPoint[];start:number;end:number}){
  const id=useId();
  // Keep both extrema in each time interval, even on very busy days.
  const bins=new Map<number,{low:number;high:number;last:number}>();
  const duration=Math.max(1,end-start);
  let low=0,high=0;
  for(const [index,row] of rows.entries()){
    low=Math.min(low,row.occupancy);high=Math.max(high,row.occupancy);
    const slot=Math.floor(48*(row.at-start)/duration);
    const pair=bins.get(slot);
    if(!pair)bins.set(slot,{low:index,high:index,last:index});
    else{
      if(row.occupancy<rows[pair.low].occupancy)pair.low=index;
      if(row.occupancy>rows[pair.high].occupancy)pair.high=index;
      pair.last=index;
    }
  }
  const points=Array.from(bins.values()).flatMap(b=>[...new Set([b.low,b.high,b.last])].sort((a,b)=>a-b).map(i=>rows[i]));
  const y=(v:number)=>54-46*(v-low)/Math.max(1,high-low);
  const last=y(rows.at(-1)?.occupancy??0);
  const line=occupancyPath([{at:start,occupancy:0},...points,{at:start+duration,occupancy:rows.at(-1)?.occupancy??0}],
    at=>2+152*Math.min(1,Math.max(0,(at-start)/duration)),y,8);
  return <svg viewBox="0 0 160 62" aria-hidden="true" className="home-trend">
    <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
      <stop stopColor="#318bff" stopOpacity=".20"/><stop offset="1" stopColor="#83ccff" stopOpacity=".03"/>
    </linearGradient></defs>
    <path d={line+" V61 H2 Z"} fill={"url(#"+id+")"}/>
    <path d={line} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round"/>
    <circle cx="154" cy={last} r="4" fill="currentColor"/>
  </svg>;
});

export function Home({evidence,requests,openInbox,go,peak,connected}:{
  evidence:Evidence;requests:number;openInbox:()=>void;peak?:VisitPoint|null;connected:boolean;
  go:(page:"event"|"stations"|"records"|"analysis",detail?:"in"|"out"|"peak")=>void;
}){
  const {analysis:r,config,stations,mode,now,current,sealed}=evidence;
  const peakAt=peak?.at;
  const clock=peakAt==null?null:new Date(peakAt).toLocaleTimeString("ja-JP",{timeZone:"Asia/Tokyo",hour:"2-digit",minute:"2-digit"});
  const count=(value?:number)=><>{fmt(value)}{value!=null&&<small>人</small>}</>;
  const started=r!=null&&config?.opened!=null;
  const preparing=useModernLayout()&&connected&&evidence.day?.stage==="prepare";
  const missing=(["in","out"] as const).filter(side=>!stations.some(s=>s.status==="approved"&&s.role===side));
  return <div className="festival-home">
    <button className="home-overview" data-lux-focus="occupancy" onClick={()=>go(started?"analysis":"event")}>
      <span>現在の滞在人数<strong>{count(r?.occupancy)}</strong></span>
      {started?<MiniTrend rows={r.timeline} start={config.opened!} end={config.closed??now}/>:
        <span className="home-wait">{connected?"計測開始前":"集計を確認中"}　›</span>}
    </button>
    {requests>0&&<button className="home-requests" onClick={openInbox}>
      <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 11v6m0-11v2"/></svg>
      接続申請　{requests}件<span aria-hidden="true">›</span>
    </button>}
    {preparing&&!requests&&<button className="home-next" onClick={()=>go(missing.length?"stations":"event")}>
      <span>
        <b>{missing.length?missing.map(side=>names[side]).join("・")+"の端末を接続":"試験運用で通過方向を確認"}</b>
        <small>{missing.length?"「接続申請を受け付ける」を押し、受付から届いた申請を承認します。":"入口と出口の端末は承認済みです。試験の記録は本番の集計に入りません。"}</small>
      </span>
      <span aria-hidden="true">›</span>
    </button>}
    <section className="home-list">
      <h2>受付端末</h2>
      {(["in","out"] as const).map(side=>{
        const station=stations.find(s=>s.role===side&&s.status==="approved");
        const state=stationState(station,now);
        const active=connected&&state==="計測中"&&station?.mode===mode&&started&&!config.paused&&config.closed==null;
        const label=!connected?"通信未確認":
          evidence.day&&station&&state!=="通信未確認"&&state!=="要確認"&&station.mode===mode&&config?.paused?
            evidence.day.stage==="finished"?"計測終了":mode==="test"?"試験運用外":config.opened==null?"開場待ち":"一時停止中":
          state!=="計測中"?state:!station?.mode?"運用未確認":station.mode!==mode?"モード不一致":
          !started?"待機中":config.closed!=null?"計測終了":config.paused?"一時停止中":"稼働中";
        return <button className="home-camera" data-lux-ask={side} key={side} onClick={()=>go("stations",station?side:undefined)}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 6.5h4L9 4h6l2 2.5h4a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H3A1.5 1.5 0 0 1 1.5 18V8A1.5 1.5 0 0 1 3 6.5Z"/><circle cx="12" cy="13" r="4"/>
          </svg>
          <span>{names[side]}<span className="home-camera-type">（{side==="in"?"入場":"退場"}カメラ）</span>
            <span className="home-health" data-live={active}>{label}</span></span>
          <span className="home-count">累計{side==="in"?"入場":"退場"}<strong>{count(side==="in"?r?.entries:r?.exits)}</strong></span>
        </button>
      })}
    </section>
    <section className="home-list">
      <h2>本日の記録</h2>
      <button data-lux-ask="peak" onClick={()=>go("analysis","peak")}>ピーク<strong>{count(peak?.occupancy??(r?0:undefined))}{clock&&<small>（{clock}）</small>}</strong></button>
      <button data-lux-ask="entries" onClick={()=>go("records","in")}>累計入場<strong>{count(r?.entries)}</strong></button>
    </section>
    {r&&!current&&!sealed&&<p className="cm-caption">暫定値　端末の通信・同期状況を確認してください。</p>}
  </div>;
}

export function Summary({evidence,go}:{evidence:Evidence;go:(page:"event")=>void}){
  const {analysis:r,config,now,current,sealed,prediction}=evidence;
  const peak=r?.timeline.reduce((n,p)=>Math.max(p.occupancy,n),0);
  const end=config?.closed??now,start=config?.opened;
  const mean=r?.area!=null&&start!=null&&end>start?Math.round(r.area/(end-start)):undefined;
  const points=start==null||!r?[]:[{at:start,occupancy:0},...r.timeline,{at:end,occupancy:r.occupancy}];
  const max=Math.max(1,...(r?.hours??[]).map(p=>Math.max(p.entries,p.exits)));
  return <>
    <div className="totals four" data-lux-focus="occupancy">
      <div data-lux-ask="entries">累計入場<strong>{fmt(r?.entries)}<small>回</small></strong></div><div data-lux-ask="exits">累計退場<strong>{fmt(r?.exits)}<small>回</small></strong></div>
      <div data-lux-ask="peak">最大滞在人数<strong>{fmt(peak)}<small>人</small></strong></div>
      <div data-lux-ask="mean">平均滞在人数<strong>{fmt(mean)}<small>人</small></strong></div>
    </div>
    {start!=null&&r?<><Trend lines={[{name:"滞在人数",actual:true,points},...(prediction.length?[{name:"予測",points:[points.at(-1)!,...prediction],color:"#6857c7",dashed:true}]:[])]} from={start} to={prediction.at(-1)?.at??end}/>
      {!current&&!sealed&&<p className="cm-caption">暫定値　通信状況や未同期の記録により変わります。</p>}
    </>:<div className="empty-action"><p>{config?"計測開始後に滞在人数の推移が表示されます。":"集計の設定を確認しています。"}</p><button onClick={()=>go("event")}>開催状況を確認</button></div>}
    {r&&<><h2>時間帯別の入退場</h2><p className="cm-caption">入場（青）・退場（水色）</p><div className="bars">{r.hours.map(p=><div key={p.at} data-lux-ask="graph" data-lux-at={p.at}>
      <i style={{height:110*p.entries/max}}>{p.entries}</i><i style={{height:110*p.exits/max}}>{p.exits}</i>
      <small>{new Date(p.at).toLocaleTimeString("ja-JP",{timeZone:"Asia/Tokyo",hour:"numeric"})}</small></div>)}</div>
      {!!r.issues.length&&<details><summary>確認が必要な記録 {r.issues.length}件</summary>{[...new Set(r.issues.map(p=>p.code))].map(c=><p key={c}>{c}</p>)}</details>}</>}
  </>;
}
function useManagerDirectory(manager:CounterManager,all:boolean){
  const scope=manager.role==="admin"?(all?"*":manager.accountId):undefined;
  const [data,setData]=useState<{scope:string;rows:CounterManager[];current:boolean;failed?:boolean}>();
  useEffect(()=>{
    if(!scope)return;
    const grants=collection(getFirebaseDb(),"counterManagers");
    const source=scope==="*"?grants:query(grants,where("accountId","==",scope));
    return onSnapshot(source,{includeMetadataChanges:true},list=>{
      if(list.metadata.fromCache||list.metadata.hasPendingWrites){
        setData(last=>last&&{...last,current:false});
        return;
      }
      setData({scope,rows:activeManagers(list.docs),current:true});
    },()=>setData({scope,rows:[],current:false,failed:true}));
  },[scope,manager.uid]);
  const result=scope&&data?.scope===scope?data:undefined;
  const rows=result&&!result.failed?result.rows:[manager];
  const accounts=managerAccounts(rows);
  const own=accounts.find(a=>a.devices.some(d=>d.uid===manager.uid));
  return {accounts,own,rows,current:!!result?.current,failed:result?.failed};
}

const memberLabels={promoteMember:"管理者に昇格",demoteMember:"副管理者に変更",removeMember:"登録を強制削除"};
export function MemberList({manager,enabled,transferOnly=false,action,onDone,source}:{
  source?:string;
  transferOnly?:boolean;manager:CounterManager;enabled:boolean;action?:MemberAction;onDone?:(text:string)=>void;
}){
  const {accounts,own,rows,current,failed}=useManagerDirectory(manager,true);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState("");
  const admin=manager.role==="admin";
  const [notice,notify]=useState("");
  function available(person:CounterManager,op:MemberAction){
    return person.uid!==manager.uid&&(op==="removeMember"||person.role===(op==="promoteMember"?"subAdmin":"admin"));
  }
  function memberButtons(targets:CounterManager[]){
    if(!admin||transferOnly||!targets.length)return null;
    const ops:MemberAction[]=action?[action]:["promoteMember","demoteMember","removeMember"];
    return ops.filter(op=>targets.every(t=>available(t,op))).map(op=>
      <button key={op} type="button" disabled={!enabled||!current||!!busy} onClick={()=>void change(targets,op)}>
        {targets.length>1?targets.length+"台まとめて":""}{memberLabels[op]}
      </button>);
  }
  async function change(targets:CounterManager[],op:MemberAction){
    if(!admin||busy||!enabled||!current||!navigator.onLine||!targets.every(t=>available(t,op)))return;
    const list=targets.map(t=>"「"+t.name+"」（UID末尾 "+t.uid.slice(-6)+"）").join("\n");
    const effect=op==="removeMember"?"管理権限と申請情報を削除します。再利用には申請と承認が必要です。通過履歴は残ります。":
      op==="promoteMember"?"イベントの強制削除と他の管理者の権限変更も可能になります。この端末にも管理者権限が残ります。":
      "対象端末からのイベント削除や権限変更ができなくなります。";
    if(!window.confirm(list+"\n"+memberLabels[op]+"しますか？\n"+effect))return;
    setBusy(targets[0].uid);setError("");notify("");
    try{
      await manageMembers(manager.uid,targets,op);
      const text=targets.length+"台の管理端末の操作が完了しました（"+memberLabels[op]+"）。";
      notify(text);onDone?.(text);
    }catch(err){
      setError(err instanceof Error&&!("code" in err)?err.message:"変更を確認できません。通信状態と管理者権限を確認してください。");
    }finally{setBusy("");}
  }
  const visible=namedTargets(accounts,source);
  const handoverNote=(own?.devices.length??0)>1?"同じアカウントのほかの端末には管理者権限が残ります。":"";

  async function handOver(person:CounterManager){
    if(!admin||busy||!enabled||!current||!navigator.onLine||person.uid===manager.uid||person.role!=="subAdmin")return;
    if(!window.confirm("「"+person.name+"」（UID末尾 "+person.uid.slice(-6)+"）に管理者権限を渡しますか？\n\nこの端末はログアウトし、接続申請画面に戻ります。再度使うには新しい管理者の承認が必要です。"+handoverNote))return;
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
    {admin&&current&&<p className="cm-caption">{accounts.length}アカウント・{rows.length}台</p>}
    {failed&&<p role="alert">一覧を取得できません。管理端末を開き直してください。</p>}
    {notice&&<p role="status">{notice}</p>}
    {action&&current&&!rows.some(p=>available(p,action))&&<p>操作対象になる他の管理端末はありません。</p>}
    {!action&&admin&&current&&!rows.some(p=>p.role==="subAdmin")&&<p className="cm-caption">権限を渡すには「承認待ち」で相手を副管理者として承認してください。</p>}
    {error&&<p role="alert">{error}</p>}
    {current&&visible.length!==accounts.length&&<p role="status">{visible.length?"依頼に一致する登録名に絞り込みました。端末UIDを確認してください。":"指定された登録名に一致する部員はいません。"}</p>}
    {visible.filter(a=>action?a.devices.some(t=>available(t,action)):!transferOnly||a.devices[0]?.role==="subAdmin").map(({key,accountId,name,devices})=>{
      const p=devices[0];
      return <details open={transferOnly||!!action||undefined} className="plain" key={key}>
      <summary>{accountId?name:(p.uid===manager.uid&&name==="管理者"?"この端末":name+(p.uid===manager.uid?"（この端末）":""))}　{p.role==="admin"?"管理者":p.role==="member"?"一般部員":"副管理者"}{accountId&&current&&"・"+devices.length+"台"}</summary>
      {devices.map(device=><p key={device.uid}>
        {accountId&&<strong>{device.uid===manager.uid?"この端末":"端末 "+device.uid.slice(-6)}<br/></strong>}
        端末UID　<code>{device.uid}</code>
        {memberButtons([device])}
      </p>)}
      {devices.length>1&&memberButtons(devices)}
      <p>{p.role==="member"?"人数・グラフの閲覧のみ":p.role==="admin"?"管理・運営の全操作":"権限設定に従って運営"}</p>
      {!action&&admin&&p.uid!==manager.uid&&p.role==="subAdmin"&&<>
        <p className="cm-caption">権限を渡すと、この端末はログアウトします。{handoverNote}</p>
        <button type="button" disabled={!enabled||!current||!!busy} onClick={()=>void handOver(p)}>
          {busy===p.uid?"引き継ぎ中…":"管理者権限を渡す"}
        </button>
      </>}
    </details>;})}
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
function DeviceCheckbox({storageKey,label,onSave}:{storageKey:string;label:string;onSave?:(checked:boolean)=>void}){
  const [checked,setChecked]=useState(()=>{
    try{return localStorage.getItem(storageKey)==="true";}catch{return false;}
  });
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    function sync(e:StorageEvent){if(e.key===storageKey||e.key===null)setChecked(e.newValue==="true");}
    window.addEventListener("storage",sync);
    return ()=>window.removeEventListener("storage",sync);
  },[storageKey]);
  function change(next:boolean){
    try{localStorage.setItem(storageKey,String(next));}
    catch{setFailed(true);return;}
    setFailed(false);
    setChecked(next);
    onSave?.(next);
  }
  return <>
    <label className="device-option">{label}<input type="checkbox" checked={checked} onChange={e=>change(e.target.checked)}/></label>
    {failed&&<small role="alert">設定を保存できませんでした。ブラウザの保存設定を確認してください。</small>}
  </>;
}

export const betaKey="pcs-luxnora-beta";
export function betaEnabled(){
  try{return localStorage.getItem(betaKey)==="true";}catch{return false;}
}
export function Preferences({manager,lock,status,open,onBetaChange}:{onBetaChange:(checked:boolean)=>void;manager:CounterManager;lock:()=>void;status:string;open:(page:"stations"|"records"|"event")=>void}){
  const {own,current}=useManagerDirectory(manager,false);
  return <section data-lux-focus="settings"><h1>設定</h1><div className="pcs-row totals"><b>{own?.name??manager.name}　{manager.role==="admin"?"管理者":"副管理者"}</b><button onClick={lock}>ロック</button></div>
    <div className="preferences"><div><h2>この端末のみ</h2>
      <details className="plain"><summary>一般</summary>
        {manager.accountId&&<p>管理者アカウント{current&&own&&"・"+own.devices.length+"台"}<br/><code>{manager.accountId}</code></p>}
        <p>この端末のUID<br/><code>{manager.uid}</code></p>
      </details>
      <details className="plain"><summary>外観</summary>
        <LayoutSetting/>
        <DeviceCheckbox storageKey="pcs-calm" label="光と動きを抑える" onSave={checked=>document.body.toggleAttribute("data-calm",checked)}/>
      </details>
      <details className="plain"><summary>Luxnora</summary>
        <DeviceCheckbox storageKey={betaKey} label="ベータ版" onSave={onBetaChange}/>
      </details>
      <details className="plain"><summary>システム情報</summary>People Counter System · 交通研究部<p>日本標準時（JST）</p></details>
      <a className="plain" href="?local">端末内の記録を開く</a></div>
      <div><h2>運営・データ</h2>
      <button className="plain" onClick={()=>open("stations")}>端末と権限　›</button>
      <button className="plain" onClick={()=>open("event")}>計測・開催設定　›</button>
      <details className="plain"><summary>通信・同期</summary>Firebase　{status}<p>受付端末の未同期件数は「端末」で確認できます。</p></details>
      <button className="plain" onClick={()=>open("records")}>記録・データ出力　›</button></div></div>
  </section>
}

export function MemberReview({manager,prompt,canAct}:{manager:CounterManager;prompt:ManagementPrompt;canAct:()=>boolean}){
  const {accounts,current,failed,own}=useManagerDirectory(manager,true);
  const op=prompt.action.op;
  if(op!=="transfer"&&op!=="promoteMember"&&op!=="demoteMember"&&op!=="removeMember")return null;
  const choices:Choice[]=[];
  const names=namedTargets(accounts,prompt.source);
  for(const account of names){
    const eligible=account.devices.filter(t=>t.uid!==manager.uid&&
      (op==="removeMember"||t.role===(op==="demoteMember"?"admin":"subAdmin")));
    const targets=eligible.map(t=>[t]);
    if(op!=="transfer"&&eligible.length>1&&eligible.length===account.devices.length)targets.push(eligible);
    for(const devices of targets){
      const person=devices[0];
      choices.push({
        key:JSON.stringify([op,devices.map(d=>[d.uid,d.role,d.name,d.accountId])]),
        label:account.name+" · "+(devices.length===1?"端末 "+person.uid.slice(-6):devices.length+"台すべて"),
        detail:devices.map(d=>d.name+" · "+(d.role==="admin"?"管理者":"副管理者")+" · "+d.uid).join("\n"),
        match:!prompt.source.startsWith("管理者操作 · ")&&names.length===1&&targets.length===1&&prompt.source.includes(account.name),
        run:async()=>{
          if(manager.role!=="admin"||!current||!canAct())throw Error("管理者権限と登録内容を再確認してください。");
          if(op==="transfer"){
            await transferManager(manager.uid,person);
            try{await signOutTransferredManager(manager.uid);}catch{return {ok:true,text:"引き継ぎ済みです。再読み込みしてログアウトを完了してください。"};}
            return {ok:true,text:"管理者権限を引き継ぎました。"};
          }
          await manageMembers(manager.uid,devices,op);
          return {ok:true,text:"「"+account.name+"」の"+devices.length+"台の管理端末の操作が完了しました（"+memberLabels[op]+"）。"};
        },
      });
    }
  }
  const effect=op==="transfer"?"管理者権限を渡し、この端末をログアウトします。"+((own?.devices.length??0)>1?"同じアカウントの他端末の権限は残ります。":""):
    op==="removeMember"?"登録・管理権限・申請情報を削除します。通過履歴は残ります。再利用には再申請が必要です。":
    op==="promoteMember"?"イベント強制削除と他の管理者の権限変更を許可します。この端末にも管理者権限が残ります。":"副管理者に変更します。イベント削除と権限変更ができなくなります。";
  return <ManagementReview key={current?"current":"loading"} {...prompt} choices={choices} note={effect} canAct={canAct}
    button={op==="transfer"?"管理者権限を渡す":memberLabels[op]}
    blocked={failed?"登録情報を取得できません。":!current?"管理端末を確認中です。":undefined}/>;
}
