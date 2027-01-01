import {useEffect,useRef,useState} from "react";
import {collection,doc,onSnapshot,serverTimestamp,writeBatch,runTransaction, type DocumentData} from "firebase/firestore";
import {getFirebaseDb} from "../../counter-app/src/managerFirebaseClient";
import {activeManagers} from "./managerAccounts";
import type {CounterManager} from "./counterAuth";
import {Trend} from "./Trend";

const rights={counts:"人数の閲覧",graph:"滞在人数グラフの閲覧",event:"イベント・開催日の作成",schedule:"イベント名・日程の編集",operate:"試験・開場・入場制限・閉場",finish:"開催日の終了と全台解除",verify:"集計確定",manual:"手動で人数を追加",revise:"通過記録の修正",remote:"受付端末への遠隔指示",enroll:"一般部員の承認・申請却下",pair:"受付端末の承認・再承認・却下",assign:"入口・出口の変更",release:"受付端末の承認解除",trash:"ゴミ箱に移動（受付解除を含む）",recover:"イベントをゴミ箱から復元",unverify:"集計確定を取り消す",backup:"バックアップから記録を復元",purge:"完全削除・全日程の強制削除（復元不可）"};
type Key=keyof typeof rights;
type Policy=Record<Key,boolean>&{day:string};
const defaults:Policy={day:"",counts:true,graph:true,event:true,schedule:true,operate:true,finish:true,verify:true,manual:true,revise:true,remote:true,enroll:false,pair:false,assign:false,release:false,trash:false,recover:false,unverify:false,backup:false,purge:false};
const policy=()=>doc(getFirebaseDb(),"counterPolicy","roles");
const view=(key:string)=>doc(getFirebaseDb(),"counterViews",key);
export function Permissions({day,name,actor}:{day:string;name:string;actor:string}){
 const [people,setPeople]=useState<CounterManager[]>([]);
 const [value,set]=useState<Policy>();
 const [message,say]=useState("");
 const [busy,wait]=useState(false);
 useEffect(()=>{
   const fail=()=>say("権限情報を取得できません。接続と管理者権限を確認してください。");
   const stop=onSnapshot(collection(getFirebaseDb(),"counterManagers"),s=>setPeople(activeManagers(s.docs)),fail);
   const read=onSnapshot(policy(),s=>set({...defaults,...s.data()}),fail);
   return ()=>{stop();read()};
 },[]);
 async function save(){
   if(!value||busy)return;
   if(value.purge&&!confirm("副管理者全員に、開催中を含むイベントの完全削除を許可します。保存しますか？"))return;
   wait(true);
   try{
    const batch=writeBatch(getFirebaseDb());
    batch.set(policy(),{...value,label:value.day===day?name:(value as Policy & {label?:string}).label??""});
    batch.delete(view("counts"));batch.delete(view("graph"));
    await batch.commit();say("権限を保存しました。");
   }catch{say("保存できませんでした。管理者権限と通信を確認してください。")}finally{wait(false)}
 }
 async function change(person:CounterManager){
   const role=person.role==="member"?"subAdmin":"member";
   if(!confirm(person.name+" を"+(role==="member"?"一般部員":"副管理者")+"に変更しますか？"))return;
   wait(true);
   try{await runTransaction(getFirebaseDb(),async tx=>{
     const ref=doc(getFirebaseDb(),"counterManagers",person.uid);
     const s=await tx.get(ref);
     if(s.get("role")!==person.role||!s.get("enabled"))throw Error();
     tx.update(ref,{role,updatedAt:serverTimestamp(),updatedByUid:actor});
   });say("役職を変更しました。")}catch{say("変更できませんでした。登録状態を確認してください。")}finally{wait(false)}
 }
 return <details className="cm-section pcs-access"><summary>権限設定</summary>
 <p>役職ごとに設定します。管理者はすべての操作ができます。</p>
 {value&&<>{["一般部員","副管理者"].map((title,i)=><fieldset key={title} disabled={busy}>
 <legend>{title}</legend>
 {(Object.keys(rights) as Key[]).filter(k=>i? k!=="counts"&&k!=="graph": k==="counts"||k==="graph").map(k=>
 <label key={k}><input type="checkbox" checked={value[k]} onChange={e=>{set({...value,[k]:e.target.checked});say("未保存の変更があります")}}/>{rights[k]}</label>)}
 {!i&&<><p>本番の集計のみ。承認済みの受付がオンラインなら、管理画面を閉じても更新されます。</p>
 <label><input type="checkbox" disabled={!day} checked={!!day&&value.day===day} onChange={e=>set({...value,day:e.target.checked?day:""})}/>この開催日を共有　{name}</label>
 {value.day&&value.day!==day&&<button onClick={()=>set({...value,day:""})}>別の開催日の共有を停止</button>}</>}
 </fieldset>)}
 <button className="cm-primary" disabled={busy} onClick={()=>void save()}>権限を保存</button></>}
 <p role="status">{message}</p><h3>部員の役職</h3>
 {people.filter(p=>p.role!=="admin").map(p=><div key={p.uid} className="pcs-row"><span>{p.name} · {p.role==="member"?"一般部員":"副管理者"}</span>
 <button disabled={busy} onClick={()=>void change(p)}>{p.role==="member"?"副管理者":"一般部員"}に変更</button></div>)}
 </details>
}

type Report={selected:readonly unknown[];entries:number;exits:number;occupancy:number;timeline:readonly {at:number;occupancy:number}[]};
export function useRights(admin:boolean){
 const [rights,setRights]=useState<Policy>();
 const can=(key:Key)=>admin||!!rights?.[key];
 useEffect(()=>onSnapshot(policy(),s=>{if(!s.metadata.fromCache)setRights({...defaults,...s.data()})},()=>setRights(undefined)),[]);
 return can;
}
export function usePublish(day:string,name:string,r:Report|null){
 const latest=useRef(r);latest.current=r;
 useEffect(()=>{

  let timer:number|undefined;
  return (()=>{const stop=onSnapshot(policy(),s=>{
    clearInterval(timer);
    const p=s.data();if(!day)return;
    if(p?.day!==day||(!p.counts&&!p.graph))return;
    let previous="";
    async function publish(){
     const data=latest.current;if(!data)return;
     const {entries,exits,occupancy,timeline}=data;
     const step=Math.max(1,Math.ceil(timeline.length/299));
     const points=timeline.filter((_,i)=>i%step===0||i===timeline.length-1).map(({at,occupancy})=>({at,occupancy}));
     const signature=JSON.stringify([entries,exits,occupancy,points]);
     if(signature===previous)return;
     const batch=writeBatch(getFirebaseDb()),base={day,name,size:data.selected.length,time:serverTimestamp()};
     if(p?.counts)batch.set(view("counts"),{...base,entries,exits,occupancy});
     if(p?.graph)batch.set(view("graph"),{...base,points});
     try{await batch.commit();previous=signature}catch{previous=""}
    }
    void publish();timer=window.setInterval(publish,30000);
  },()=>clearInterval(timer));
  return ()=>{stop();clearInterval(timer)}})();
 },[day,name]);
}
function useView(kind:string){
 const [data,set]=useState<DocumentData>();
 useEffect(()=>{
  let stop=()=>{},timer:number|undefined,active=true;
  function read(){
    stop=onSnapshot(view(kind),{includeMetadataChanges:true},s=>{
      if(!s.metadata.fromCache)set(s.data());
    },()=>{set(undefined);if(active)timer=window.setTimeout(read,30000)});
  }
  read();return ()=>{active=false;stop();clearTimeout(timer)};
 },[kind]);
 return data;
}
export function MemberHome({lock}:{lock:()=>void}){
 const c=useView("counts"),g=useView("graph");
 const points:{at:number;occupancy:number}[]=g?.points??[];
 const data=c??g;
 return <div className="cm-shell"><div className="cm-main"><main id="cm-content">
 <header className="pcs-row"><h1>{data?.name??"一般部員"}</h1><button onClick={lock}>ロック</button></header>
 {!data?<p role="status">現在、共有中の集計はありません。自動で再確認します。</p>:<small>一般部員 · 本番 · 最終集計 {data.time?.toDate().toLocaleString("ja-JP")}</small>}
 {c&&<section className="cm-section"><h2>会場滞在　{c.occupancy} 人</h2><p>累計入場 {c.entries} 人　累計退場 {c.exits} 人</p></section>}
 {g&&g.day===data?.day&&<section className="cm-section"><h2>滞在人数の推移</h2>
 {points.length?<Trend lines={[{name:"滞在人数",actual:true,points}]} from={points[0].at} to={Math.max(points[0].at+60000,g.time.toMillis())}/>:<p>通過記録を待っています。</p>}</section>}
 </main></div></div>
}
