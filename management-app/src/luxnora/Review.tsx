import {useEffect,useLayoutEffect,useRef,useState} from "react";
import {correctedPassage,matchingRecords} from "./passageAction";
import {stageLabels} from "../counterLifecycle";
import {dateText} from "../counterReport";
import {luxRange,type Evidence} from "./assistant";
import {actionLabel,blockedReason,candidates,fieldName,reviewKey,sideName,targetLabel} from "./actionPolicy";
import {recipients,remoteNames,type Controls,type Remote} from "./operations";
import {amendAction,amendmentExample} from "./amendAction";
import type {Confirmation,Proposal} from "./actionTypes";

export type {Proposal} from "./actionTypes";
type Props={
  proposal:Proposal;source?:string;evidence:Evidence;controls:Controls;cancel:()=>void;
  complete:(text:string,sent?:boolean,ok?:boolean,actual?:Proposal)=>void;
  busy:(value:boolean)=>void;
};
const jstTime=(value:number)=>new Date(value+32400000).toISOString().slice(0,19);
const label={remote:"指示を送る",event:"作成する",day:"確定する",schedule:"変更を保存",enrollment:"申請受付を開始",
  request:"申請を処理",rename:"端末名を保存",passage:"通過を追加",revision:"修正を保存",file:"ダウンロード"};

function DayWarning({evidence:e,action,empty,setEmpty,disabled}:{
  evidence:Evidence;action:Extract<Proposal,{kind:"day"}>["operation"];empty:boolean;setEmpty:(v:boolean)=>void;disabled:boolean;
}){
  return <>
    {e.day&&<p>現在は{stageLabels[e.day.stage]}です。</p>}
    {action==="open"&&<p>本番の計測を開始します。試験の人数は引き継ぎません。</p>}
    {action==="trial"&&<p>試験の計測を開始します。試験の人数は本番集計に含まれません。</p>}
    {action==="prepare"&&<p>試験計測を止めて準備に戻ります。受付の接続状況により、自動切替が働くことがあります。</p>}
    {action==="restrict"&&<p>計測は続きます。来場者への案内は現地で行ってください。</p>}
    {action==="close"&&<p>閉場処理中も退場を数えます。計測は開催日の終了まで続きます。</p>}
    {action==="finish"&&<>
      <p>この開催日の受付端末をすべて解除します。オフラインの端末は再接続時に停止し、未同期分は端末に残ります。</p>
      {e.stations.map(s=>{
        const stale=s.lastSeen==null||e.now-s.lastSeen>180000||s.mode!=="live"||s.pending==null;
        return stale||s.pending?<p key={s.uid} role="alert">{s.name}　{stale?"同期未確認":"未同期 "+s.pending+"件"}。終了前に確認してください。</p>:null;
      })}
    </>}
    {(action==="finish"||action==="verify")&&<label className="lx-check">
      <input type="checkbox" disabled={disabled} checked={empty} onChange={event=>setEmpty(event.target.checked)}/>
      {action==="verify"?"会場が空で、全受付端末の記録を回収・照合した":"会場内に対象の来場者がいないことを現地で確認した"}
    </label>}
  </>;
}

export function Review({proposal,source,evidence,controls,cancel,complete,busy}:Props){
  const [p,setProposal]=useState(proposal);
  const [correction,setCorrection]=useState("");
  const [response,setResponse]=useState("");
  const example=amendmentExample(p);
  function change(next:Proposal){
    setResponse("");setProposal(next);
  }
  const [initial]=useState(()=>({evidence,context:controls.context}));
  const [empty,setEmpty]=useState(false);
  const requests=p.kind==="request"?candidates(p,controls.context):[];
  const [assignedRole,assign]=useState<"in"|"out">();
  const [assignedName,rename]=useState<string>();
  const [requestUid,selectRequest]=useState(()=>requests.length===1&&(p.kind==="request"&&(p.name||p.side))?requests[0].uid:"");
  function select(uid:string){selectRequest(uid);assign(undefined);rename(undefined);}
  const applicant=requests.find(row=>row.uid===requestUid);
  const records=p.kind==="revision"?matchingRecords(evidence,p):[];
  const [recordId,setRecordId]=useState(()=>records.length===1?records[0].id:"");
  const selected=records.find(row=>row.id===recordId);
  const after=selected&&p.kind==="revision"?correctedPassage(selected,p):undefined;
  const [saving,setSaving]=useState(false);
  const [progress,setProgress]=useState("");
  const flight=useRef<AbortController|null>(null);
  const buttons=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    if(!response&&!progress)return;
    const row=buttons.current;
    const scroll=row?.closest<HTMLElement>(".lx-thread-log,.lux-panel .lx-review");
    if(!row||!scroll)return;
    const delta=row.getBoundingClientRect().bottom-scroll.getBoundingClientRect().bottom+12;
    if(delta>0)scroll.scrollTop+=delta;
  },[response,progress]);
  useEffect(()=>()=>{flight.current?.abort();},[]);
  // Capture the identity at proposal time. Edits may change fields or side, but
  // must not silently accept a new assignment/version from a later snapshot.
  const key=reviewKey(initial.evidence,p,initial.context);
  const check:Confirmation={key,empty,requestUid,assignedRole,assignedName,recordId};
  const blocked=!controls.allowed||!navigator.onLine?"接続と管理端末の権限を確認してください。":
    blockedReason(evidence,p,controls.context,check,Date.now());
  function correct(){
    if(flight.current||!correction.trim())return;
    const result=amendAction(p,correction,{now:Date.now(),mode:evidence.mode,day:evidence.day?.date,
      start:evidence.day?.start,end:evidence.day?.end});
    if(result.kind==="cancel"){cancel();return;}
    if(result.kind==="help"){setResponse(result.message);return;}
    const next=result.proposal;
    change(next);
    if(next.kind==="request"){
      const eligible=candidates(next,controls.context);
      select(eligible.length===1?eligible[0].uid:"");
    }
    setEmpty(false);setCorrection("");setResponse("確認内容を更新しました。まだ実行していません。");
  }
  async function execute(){
    if(flight.current||correction.trim()||blocked||!navigator.onLine||blockedReason(evidence,p,controls.context,check,Date.now()))return;
    const controller=new AbortController();
    flight.current=controller;
    setSaving(true);busy(true);
    try{
      if(p.kind==="remote"){
        const result=await controls.dispatch(p,key,{progress:setProgress,signal:controller.signal});
        complete(result.text,result.sent,result.ok??result.sent,p);
      }else if(p.kind==="event"){
        const result=await controls.create(p.draft);
        if(typeof result==="boolean")complete(result?"イベントを作成しました。":"保存を確認できません。イベント一覧と通信状態を確認してください。",false,result,p);
        else complete(result.text,false,result.ok,p);
      }else{
        const result=p.kind==="file"?await controls.exportFile?.(p,controller.signal):await controls.manage?.(p,check);
        complete(result?.text??"この画面では操作できません。",false,result?.ok??false,p);
      }
    }catch{complete("操作結果を確認できません。再試行の前に最新の状態を確認してください。",false,false,p);}
    finally{flight.current=null;setSaving(false);busy(false);}
  }
  const targets=p.kind==="remote"?recipients(evidence.stations,evidence.mode,p):[];
  const day=evidence.day,context=controls.context;
  const before={name:evidence.name,venue:context?.venue,start:day?.start,end:day?.end};
  const range=p.kind==="file"&&evidence.config?.opened!=null?luxRange(p.period,evidence.config.opened,evidence.config.closed??evidence.now):undefined;
  return <div className="lx-review" role="group" aria-label="実行前の確認" aria-busy={saving}>
    {source&&<small>依頼　「{source}」</small>}
    <strong>{actionLabel(p)}</strong>
    {p.kind!=="event"&&<small>{targetLabel(evidence)}</small>}
    {p.kind==="event"&&<>
      <label>イベント名<input disabled={saving} maxLength={100} placeholder="イベント名を入力" value={p.draft.name}
        onChange={e=>change({...p,draft:{...p.draft,name:e.target.value}})}/></label>
      <label>会場<input disabled={saving} placeholder="会場を入力" maxLength={100} value={p.draft.venue}
        onChange={e=>change({...p,draft:{...p.draft,venue:e.target.value}})}/></label>
      {p.draft.days.map((d,index)=><fieldset key={index}>
        {p.draft.days.length>1&&<legend>{index+1}日目</legend>}
        {(["date","start","end"] as const).map((k,i)=><label key={k}>{["開催日","開始","終了"][i]}
          <input disabled={saving} type={i===0?"date":"time"} value={d[k]} onChange={e=>
            change({...p,draft:{...p.draft,days:p.draft.days.map((row,j)=>index===j?{...row,[k]:e.target.value}:row)}})}/></label>)}
      </fieldset>)}
      <small>日本時間で作成し、初日の受付端末の接続申請を開始します。{evidence.day?"現在の受付の接続は維持します。":""}</small>
    </>}
    {p.kind==="remote"&&<>
      {!p.pendingOnly&&<label>操作対象<select disabled={saving} value={p.side} onChange={e=>change({...p,side:e.target.value as Remote["side"]})}>
        {(["in","out","all"] as const).map(side=><option key={side} value={side}>{sideName[side]}</option>)}
      </select></label>}
      {p.pendingOnly&&<small>未同期の記録がある端末だけに送信します。送信前に件数を再確認します。</small>}
      {targets.map(s=><p key={s.uid}>{sideName[s.role]}　{s.name} · {remoteNames[p.action]}{p.pendingOnly?"（未同期 "+(s.pending??"不明")+"件）":""}</p>)}
      {p.action==="stop"&&<small>計測を停止します。再度の計測開始には現地の操作が必要になる場合があります。</small>}
      {(p.action==="camera"||p.action==="engine")&&<small>再初期化の間は通過を計測できない場合があります。</small>}
      {p.action==="pause"&&<small>一時停止中の通過は自動計測されません。</small>}
    </>}
    {p.kind==="day"&&<DayWarning evidence={evidence} action={p.operation} empty={empty} setEmpty={setEmpty} disabled={saving}/>}
    {p.kind==="schedule"&&<>
      {(Object.keys(fieldName) as (keyof typeof fieldName)[]).filter(k=>p.fields[k]!==undefined).map(k=>
        <label key={k}><span>{fieldName[k]}<small>現在 {before[k]}</small></span>
          <input type={k==="start"||k==="end"?"time":"text"} value={p.fields[k]} disabled={saving} maxLength={100}
            onChange={e=>change({...p,fields:{...p.fields,[k]:e.target.value}})}/></label>)}
      <small>予定時刻は日本時間です。開場・閉場の操作は行いません。{p.fields.name||p.fields.venue?"イベント名と会場は全日程に反映されます。":""}</small>
    </>}
    {p.kind==="enrollment"&&<p>受付端末の申請画面にイベント名と日付を公開します。接続には別途承認が必要です。</p>}
    {p.kind==="request"&&!!requests.length&&<>
      <label>申請端末<select disabled={saving} value={requestUid} onChange={e=>select(e.target.value)}>
        <option value="">選択してください</option>
        {requests.map(s=><option key={s.uid} value={s.uid}>{s.name} · {sideName[s.role]} · {dateText(s.requestedAt)}</option>)}
      </select></label>
      {p.decision==="approved"&&applicant&&<>
        <label>登録名<input disabled={saving} maxLength={60} value={assignedName??applicant.name} onChange={e=>rename(e.target.value)}/></label>
        <label>担当<select disabled={saving} value={assignedRole??applicant.role} onChange={e=>assign(e.target.value==="in"?"in":"out")}>
          <option value="in">入口</option><option value="out">出口</option>
        </select></label>
      </>}
      <p>実際に申請した端末の名前・役割・申請日時を確認してください。</p>
    </>}
    {p.kind==="rename"&&<>
      <p>現在の端末名　{evidence.stations.find(s=>s.mode===evidence.mode&&s.role===p.side)?.name}</p>
      <label>新しい名前<input value={p.name} maxLength={60} disabled={saving} onChange={e=>change({...p,name:e.target.value})}/></label>
    </>}
    {p.kind==="revision"&&<>
      {records.length>1&&<label>対象の記録<select value={recordId} disabled={saving} onChange={e=>setRecordId(e.target.value)}>
        <option value="">1件選択してください</option>
        {records.map(row=><option key={row.id} value={row.id}>
          {jstTime(row.at).replace("T"," ")} · {row.direction==="in"?"入場":"退場"} · {row.source==="manual"?"手動":"自動"} · {row.originalId.slice(-6)}
        </option>)}
      </select></label>}
      {selected&&after&&<>
        <p>修正前　{jstTime(selected.at).replace("T"," ")} · {selected.direction==="in"?"入場":"退場"} · {selected.source==="manual"?"手動":"自動"}{selected.invalid?" · 無効":selected.person==="staff"?" · 部員":""}</p>
        <p>修正後　{jstTime(after.at).replace("T"," ")+" · "+(after.direction==="in"?"入場":"退場")+" · "+(after.person==="staff"?"部員（集計対象外）":"来場者")+(after.invalid?" · 無効（集計対象外）":"")}</p>
      </>}
      <label>修正理由<input value={p.reason} placeholder="理由を入力" maxLength={180} disabled={saving} onChange={e=>change({...p,reason:e.target.value})}/></label>
      <small>日時は日本時間です。元の記録は残し、修正履歴を1件追加します。</small>
    </>}
    {p.kind==="passage"&&<>
      <label>通過日時<input type="datetime-local" step="1" disabled={saving} value={p.at!=null&&Number.isFinite(p.at)?jstTime(p.at):""}
        onChange={e=>change({...p,at:e.target.value?Date.parse(e.target.value+"+09:00"):undefined})}/></label>
      <label>方向<select value={p.direction??""} disabled={saving} onChange={e=>change({...p,direction:e.target.value==="in"?"in":e.target.value==="out"?"out":undefined})}>
        <option value="">入場か退場を選択</option><option value="in">入場</option><option value="out">退場</option>
      </select></label>
      <label>人数<input type="number" inputMode="numeric" min={1} max={20} disabled={saving} value={p.count||""}
        onChange={e=>change({...p,count:Number(e.target.value)})}/></label>
      <label>追加理由<input value={p.reason} placeholder="理由を入力" maxLength={180} disabled={saving} onChange={e=>change({...p,reason:e.target.value})}/></label>
      <small>日本時間で指定してください。{p.count>1?"一緒に通過した人を同じ時刻で1人ずつ記録します。":""}追加すると{evidence.mode==="test"?"試験":"本番"}の集計に反映されます。</small>
    </>}
    {p.kind==="file"&&<>
      {range&&<p>{p.direction?sideName[p.direction]+"　":""}{dateText(range.from)}〜{dateText(range.to)}（日本時間）</p>}
      <small>{p.format==="json"?"復元用に記録・修正履歴と端末の識別情報を含むファイルをこの端末に保存します。":
        p.format==="passages"?"記録ID、無効な記録と部員を含む通過記録をこの端末に保存します。":"この端末に保存します。"}</small>
    </>}
    {!saving&&example&&<form className="lx-amend" onSubmit={e=>{e.preventDefault();correct();}}>
      <input autoComplete="off" aria-label="依頼内容を訂正" maxLength={200} value={correction}
        placeholder={"訂正例　"+example} onChange={e=>{setCorrection(e.target.value);setResponse("");}}/>
      <button type="submit" disabled={!correction.trim()}>訂正を反映</button>
    </form>}
    {!saving&&response&&<small role="status">{response}</small>}
    {!saving&&blocked&&<p role="status" className="lx-warning">{blocked}</p>}
    {saving&&progress&&<p className="lx-progress-text" role="status">{progress}</p>}
    <div className="lx-confirm-buttons" ref={buttons}>
      {saving&&p.kind==="remote"?
        <button type="button" onClick={()=>flight.current?.abort()}>結果の待機を終了</button>:
        <button disabled={saving} type="button" onClick={cancel}>キャンセル</button>}
      <button className="lx-apply" type="button" disabled={saving||!!blocked||!!correction.trim()} onClick={()=>void execute()}>
        {saving?"処理中…":p.kind==="request"?p.decision==="approved"?"承認する":"却下する":label[p.kind]}</button>
    </div>
  </div>;
}
