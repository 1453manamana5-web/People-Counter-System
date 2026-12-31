import type {RegionPatch} from "./luxnora/semanticAction";
import {useEffect,useRef,useState} from "react";
import {doc,onSnapshot,runTransaction,serverTimestamp} from "firebase/firestore";
import {getFirebaseDb,getFirebaseUid} from "../../counter-app/src/managerFirebaseClient";
import {description} from "../../counter-app/public/people-counter/preview.mjs";
import type {CounterStation} from "./counterManagementData";

type Region={movement:string;first:number;second:number;top:number;bottom:number;left:number;right:number};
const sliders=[
  ["first","判定線 A",20,48],["second","判定線 B",52,80],
  ["left","左端",0,100],["right","右端",0,100],["top","上端",0,100],["bottom","下端",0,100]
] as const;

const fields={first:"判定線A",second:"判定線B",left:"左端",right:"右端",top:"上端",bottom:"下端",movement:"通過方向"};
const directions:Record<string,string>={"x+":"左から右","x-":"右から左","y+":"上から下","y-":"下から上"};
export function LiveView({station,day,enabled,suggested,review}:{review?:{busy:(value:boolean)=>void;canAct:()=>boolean;finish:(r:{ok:boolean;text:string})=>void};suggested?:RegionPatch;station:CounterStation;day:string;enabled:boolean}){
  const [open,setOpen]=useState(false),[region,edit]=useState<Region>();
  const [paused,pause]=useState(false),[note,setNote]=useState("");
  const [pending,setPending]=useState(false);
  const latest=useRef({review,enabled});
  latest.current={review,enabled};
  const direct=!!review&&!!suggested&&!!Object.keys(suggested).length;
  const values=Object.entries(suggested??{}).map(([k,v])=>fields[k as keyof Region]+
    (k==="movement"?directions[String(v)]:v+"%")).join("、");
  const responseTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const container=useRef<HTMLDivElement>(null);
  const video=useRef<HTMLVideoElement>(null),pipe=useRef<RTCDataChannel|null>(null);
  useEffect(()=>{
    setPending(false);
    if(!open)return;
    edit(undefined);pause(false);
    let disposed=false,answered=false,sent=false,stop:(()=>void)|undefined;
    const db=getFirebaseDb(),ref=doc(db,"events",day,"counterPreview",station.uid);
    const id=crypto.randomUUID();
    const peer=new RTCPeerConnection({iceServers:[]});
    const channel=peer.createDataChannel("adjust");
    pipe.current=channel;
    const fail=()=>{if(!disposed){if(direct)latest.current.review?.busy(false);setNote(sent?"結果を確認できません。再送する前に受付端末で設定と計測状態を確認してください。":"接続を終了しました。受付の共有許可、同じネットワークへの接続、Firebaseの権限を確認してください。");setOpen(false)}};
    const timer=setTimeout(fail,60000);
    peer.addTransceiver("video",{direction:"recvonly"});
    peer.ontrack=e=>{if(video.current)video.current.srcObject=new MediaStream([e.track])};
    channel.onmessage=e=>{
      try{
        const row=JSON.parse(e.data);
        if(!disposed&&row.settings&&typeof row.message==="string"){
          clearTimeout(timer);
          if(direct){
            const {enabled,review}=latest.current;
            if(!review||!enabled||!review.canAct()){fail();return;}
            if(row.adjust!==true){setNote("受付アプリを更新してから再度依頼してください。");setOpen(false);return;}
            if(!sent){
              sent=true;
              channel.send(JSON.stringify({type:"adjust",settings:suggested}));
              setPending(true);review.busy(true);setNote("受付端末で設定を反映中です。");
              responseTimer.current=setTimeout(fail,10000);
            }else if(row.result){
              const saved=row.result.saved===true&&Object.entries(suggested!).every(([k,v])=>row.settings[k]===v);
              clearTimeout(responseTimer.current);review.busy(false);setOpen(false);
              review.finish({ok:saved&&row.result.restored===true,
                text:station.name+" · "+values+"\n"+(saved||!row.result.saved?row.message:"受付端末の設定が一致しません。確認してください。")});
            }
            return;
          }
          clearTimeout(responseTimer.current);setPending(false);
          edit(row.settings);setNote(row.message);
          pause(row.paused===true);
        }
      }catch{fail()}
    };
    channel.onclose=fail;
    peer.onconnectionstatechange=()=>{if(["failed","disconnected"].includes(peer.connectionState))fail()};
    function remove(){
      void runTransaction(db,async tx=>{
        const prior=await tx.get(ref);
        if(prior.get("id")===id)tx.delete(ref);
      }).catch(()=>{});
    }
    let created=false;
    async function start(){
      const owner=await getFirebaseUid();
      await peer.setLocalDescription(await peer.createOffer());
      const offer=await description(peer);
      if(disposed)return;
      await runTransaction(db,async tx=>{
        const prior=await tx.get(ref);
        if(disposed||prior.exists()&&Date.now()-prior.get("at").toMillis()<60000)throw Error("使用中");
        tx.set(ref,{owner,id,device:station.device,offer,at:serverTimestamp()});
      });
      created=true;
      if(disposed){remove();return}
      stop=onSnapshot(ref,{includeMetadataChanges:true},s=>{
        if(disposed||s.metadata.hasPendingWrites||s.metadata.fromCache)return;
        if(s.get("id")!==id){fail();return}
        if(!answered&&s.get("answer")){
          answered=true;
          void peer.setRemoteDescription({type:"answer",sdp:s.get("answer")}).catch(fail);
        }
      },fail);
    }
    void start().catch(fail);
    const hide=()=>{if(document.hidden)fail()};
    const details=container.current?.closest("details");
    const collapse=()=>{if(!details?.open){setOpen(false);setNote("")}};
    details?.addEventListener("toggle",collapse);
    window.addEventListener("offline",fail);
    document.addEventListener("visibilitychange",hide);
    return ()=>{
      if(direct&&sent)latest.current.review?.busy(false);
      disposed=true;clearTimeout(timer);clearTimeout(responseTimer.current);stop?.();channel.close();peer.close();pipe.current=null;
      if(created)remove();
      details?.removeEventListener("toggle",collapse);
      window.removeEventListener("offline",fail);
      document.removeEventListener("visibilitychange",hide);
    };
  },[open,day,station.uid,station.device,station.role]);
  useEffect(()=>{if(!enabled&&!navigator.onLine)setOpen(false)},[enabled]);
  function send(type:"apply"|"pause"|"resume"){
    if(pending||!enabled)return;
    const channel=pipe.current;
    if(channel?.readyState!=="open"){setNote("映像の接続を確認できません。もう一度共有を開始してください。");setOpen(false);return;}
    const label={apply:"変更を保存",pause:"一時停止",resume:"再開"}[type];
    if(confirm(station.name+" の計測端末で「"+label+"」を実行しますか？")){
      try {
        channel.send(JSON.stringify({type,settings:region}));
        setPending(true);
        setNote("受付端末の応答を待っています。");
        responseTimer.current=setTimeout(()=>{
          if(pipe.current!==channel)return;
          setNote("受付からの応答を確認できませんでした。再接続して計測状態と設定を確認してください。");
          setOpen(false);
        },10000);
      } catch {
        setNote("送信できませんでした。もう一度共有を開始してください。");
        setOpen(false);
      }
    }
  }
  return <div className="remote" ref={container}>
    {direct&&<p>{values}。受付でカメラ共有を許可してください。計測中は一時停止して反映し、元の状態に戻します。</p>}
    {open&&<p>受付のカメラを起動し、設定で「カメラ共有」を許可してください。映像は録画しません。</p>}
    <button disabled={direct&&pending||!open&&(!enabled||!window.RTCPeerConnection)} onClick={()=>{
      if(!open&&review&&!review.canAct()){setNote("接続と管理端末の権限を確認してください。");return;}
      edit(undefined);setNote(open?"":"受付の接続待ちです。");setOpen(!open)
    }}>{open?"共有を終了":direct?"接続して設定を反映":"カメラ映像・遠隔調整"}</button>
    <p role="status">{note}</p>
    {open&&<><div style={{position:"relative",maxWidth:740}}>
      <video autoPlay playsInline ref={video} muted style={{width:"100%",display:"block",background:"#08142a"}}/>
      {region&&<svg viewBox="0 0 100 100" preserveAspectRatio="none" style={{position:"absolute",inset:0,width:"100%",height:"100%"}}>
        <rect x={region.left} y={region.top} width={Math.max(0,region.right-region.left)} height={Math.max(0,region.bottom-region.top)} stroke="white" fill="none" strokeWidth=".4" strokeDasharray="2 1"/>
        {[region.first,region.second].map((value,i)=>{
          const pos=region.movement.endsWith("-")?100-value:value;
          return <path key={i} d={region.movement.startsWith("x")?"M"+pos+" 0V100":"M0 "+pos+"H100"} strokeWidth=".5" stroke={i?"orange":"cyan"}/>
        })}
      </svg>}
    </div>
    {region&&<><button disabled={pending||!enabled} onClick={()=>send(paused?"resume":"pause")}>{paused?"再開":"調整のため一時停止"}</button>
      <fieldset disabled={pending||!paused||!enabled} className="cm-form">
        <label>通過方向<select value={region.movement} onChange={e=>edit({...region,movement:e.target.value})}>
          {["左 → 右","右 → 左","上 → 下","下 → 上"].map((v,i)=><option key={v} value={["x+","x-","y+","y-"][i]}>{v}</option>)}
        </select></label>
        {sliders.map(([field,label,min,max])=><label key={field}>{label} {region[field]}%<input type="range" value={region[field]} min={min} max={max} onChange={e=>edit({...region,[field]:Number(e.target.value)})}/></label>)}
        <button onClick={()=>send("apply")}>設定を反映</button>
      </fieldset></>}
    </>}
  </div>
}
