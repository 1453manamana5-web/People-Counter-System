import {useEffect,useRef,useState,type FormEvent} from "react";
import {answer,watchAlerts,diagnose,luxRange,type Answer,type Evidence,type Target} from "./assistant";
import {interpret,type Plan} from "./language";
import motionAsset from "./motion.svg?url";

const clock=new Intl.DateTimeFormat("ja-JP",{timeZone:"Asia/Tokyo",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
type Preview={kind:"chart"|"report"|"forecast";name:string;mode:Evidence["mode"];at:number;current:boolean;rows:{label:string;entries:number;exits:number}[];metrics:{label:string;value:string}[]};
function previewFor(plan:Plan|undefined,result:Answer,data:Evidence):Preview|null {
  if(!plan||!data.analysis||data.config?.opened==null)return null;
  if(plan.intent!=="briefing"&&result.target!=="graph")return null;
  const a=data.analysis,end=Math.min(data.now,data.config.closed??data.now);
  const range=luxRange(plan.period,data.config.opened,end);
  if(range.to<=range.from)return null;
  const inRange=(at:number)=>at>=range.from&&at<=range.to&&(!range.untilExclusive||at!==range.to);
  const records=a.effective.filter(row=>inRange(row.at)&&!row.invalid&&row.person==="visitor");
  const hour=3600000,first=Math.floor((range.from+32400000)/hour)*hour-32400000;
  // Limit the visible number of bins without losing any records.
  const step=Math.max(1,Math.ceil((range.to-first)/(24*hour)))*hour;
  const rows=Array.from({length:Math.max(1,Math.ceil((range.to-first)/step))},(_,i)=>({label:clock.format(first+i*step),entries:0,exits:0}));
  for(const row of records){const i=Math.min(rows.length-1,Math.floor((row.at-first)/step));if(i>=0){if(row.direction==="in")rows[i].entries++;else rows[i].exits++;}}
  const base={name:data.name,mode:data.mode,at:data.now,current:data.current};
  if(plan.intent==="forecast")return data.prediction.length?{...base,kind:"forecast",rows:[],metrics:data.prediction.map(p=>({label:clock.format(p.at)+"頃（予測）",value:p.occupancy+"人（"+p.low+"〜"+p.high+"人）"}))}:null;
  if(plan.intent==="briefing"&&plan.period===undefined){
    const mean=a.sumAverage??(data.current?a.estimate:null);
    return {...base,kind:"report",rows,metrics:[{label:"累計入場",value:a.entries+"回"},{label:"累計退場",value:a.exits+"回"},{label:"最終滞在",value:a.occupancy+"人"},{label:"平均滞在",value:mean==null?"算出不可":(mean/60000).toFixed(1)+"分"+(a.sumAverage==null?"（暫定）":"（確定）")},{label:"整合性の指摘",value:a.issues.length+"件"}]};
  }
  return {...base,kind:"chart",rows,metrics:[]};
}
function AnswerPreview({data}:{data:Preview}){
  const max=Math.max(1,...data.rows.flatMap(row=>[row.entries,row.exits]));
  return <section className="lux-preview" aria-label={data.kind==="report"?"報告書プレビュー":"分析プレビュー"}>
    <strong>{data.kind==="report"?"報告書プレビュー":data.kind==="forecast"?"混雑予測":"時間帯別入退場回数"}</strong>
    <small>{data.name} · {data.mode==="test"?"試験":"本番"} · {clock.format(data.at)}時点{!data.current?" · 同期・最新状態未確認":""}</small>
    {!!data.metrics.length&&<dl>{data.metrics.map(item=><div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>}
    {!!data.rows.length&&<><div className="lux-chart-legend"><span>■ 入場</span><span>■ 退場</span></div><div className="lux-chart" aria-label="時間帯別入退場回数">{data.rows.map((row,i)=><div className="lux-chart-column" key={i} title={row.label+" 入場"+row.entries+"回・退場"+row.exits+"回"}><div className="lux-chart-bars"><i style={{height:row.entries/max*100+"%"}}/><i style={{height:row.exits/max*100+"%"}}/></div><small>{row.label}</small></div>)}</div><details><summary>数値を確認</summary><table><thead><tr><th>時間帯</th><th>入場</th><th>退場</th></tr></thead><tbody>{data.rows.map((row,i)=><tr key={i}><td>{row.label}</td><td>{row.entries}</td><td>{row.exits}</td></tr>)}</tbody></table></details></>}
  </section>;
}
const activityLabel:Record<string,string>={checking:"原因調査中",recovering:"復旧処理を報告",verified:"復旧確認を報告",failed:"現地での対応が必要",continued:"計測継続を報告"};
export function LuxnoraPanel({evidence,focus,cancel}:{evidence:Evidence;focus:(target:Target,plan?:Plan)=>void;cancel:()=>void}) {
  const [open,setOpen]=useState(false),[input,setInput]=useState("");
  const isOpen=useRef(false);
  const [motion,setMotion]=useState("idle");
  const [mounted,setMounted]=useState(false);
  const closeTimer=useRef<number|undefined>(undefined);
  const motionTimer=useRef<number|undefined>(undefined);
  useEffect(()=>()=>{clearTimeout(motionTimer.current);clearTimeout(closeTimer.current);},[]);
  function changeMotion(next:string,after:string,ms:number) {
    clearTimeout(motionTimer.current);
    setMotion(next);
    motionTimer.current=window.setTimeout(()=>setMotion(after),ms);
  }
  function changeOpen(next:boolean) {
    clearTimeout(closeTimer.current);
    isOpen.current=next;
    setOpen(next);
    const reduced=window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    clearTimeout(motionTimer.current);
    if(next) {
      setMounted(true);
      if(inFlight.current) setMotion("checking");
      else if(reduced) setMotion("idle");
      else changeMotion("ignition","idle",580);
      requestAnimationFrame(()=>{
        if(!active.current||!isOpen.current)return;
        if(window.matchMedia("(pointer: coarse)").matches||inFlight.current) closeButton.current?.focus({preventScroll:true});
        else prompt.current?.focus({preventScroll:true});
      });
    } else {
      if(reduced){setMotion("idle");setMounted(false);}
      else {
        changeMotion("convergence","idle",360);
        closeTimer.current=window.setTimeout(()=>setMounted(false),360);
      }
      requestAnimationFrame(()=>{if(active.current&&!isOpen.current)trigger.current?.focus({preventScroll:true});});
    }
  }
  const [notes,setNotes]=useState<{prompt:string;response:Answer[];previews:(Preview|null)[]}[]>([]);
  const [setting,setSetting]=useState(()=>{
    try {return localStorage.getItem("pcs-counter-lux-support")??"smart";}catch{return "smart";}
  }),[working,setWorking]=useState(false);
  const [monitor,setMonitor]=useState<{role?:Plan["role"];until:number}|null>(null);
  const [offered,setOffered]=useState<Plan|null>(null);
  const [activity,setActivity]=useState<string[]>([]);
  const monitorSnapshot=useRef("");
  useEffect(()=>{
    if(!monitor) return;
    if(Date.now()>=monitor.until){setMonitor(null);setActivity(rows=>[...rows.slice(-5),"見守り時間が終了しました。"]);return;}
    if(document.hidden) return;
    const alarms=watchAlerts(evidence,monitor.role),status=alarms.join("\n");
    if(status===monitorSnapshot.current) return;
    monitorSnapshot.current=status;
    setActivity(rows=>[...rows.slice(-3),...(alarms.length?alarms:["取得済みの端末に新たな注意はありません。"])].slice(-6));
  },[evidence,monitor]);
  const replies=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(replies.current) replies.current.scrollTop=replies.current.scrollHeight;},[notes,mounted,working]);
  const inFlight=useRef(false),active=useRef(true);
  useEffect(()=>{active.current=true;return ()=>{active.current=false;};},[]);
  const previous=useRef<Plan|undefined>(undefined);
  const latestEvidence=useRef(evidence);
  useEffect(()=>{latestEvidence.current=evidence;},[evidence]);
  const prompt=useRef<HTMLInputElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  const closeButton=useRef<HTMLButtonElement>(null);
  async function submit(event:FormEvent) {
    event.preventDefault();
    const text=input.trim();
    if(!text||inFlight.current) return;
    let plan=interpret(text,previous.current);
    if(!plan.plans.length&&!plan.reset&&plan.message?.startsWith("依頼の対象")) {
      inFlight.current=true;
      setWorking(true);
      clearTimeout(motionTimer.current);
      if(isOpen.current) setMotion("checking");
      const intent=await import("./semantic").then(module=>module.semanticRead(text)).catch(()=>null);
      if(!active.current) return;
      if(intent) plan={plans:[{intent,focus:/見せ|表示|確認|開い|調べ|移動/.test(text),readOnly:true,role:text.includes("入口")&&text.includes("出口")?undefined:text.includes("入口")?"in":text.includes("出口")?"out":undefined}]};
      inFlight.current=false;
      setWorking(false);
      if(isOpen.current) setMotion("idle");
    }
    const response=plan.plans.map(item=>answer(item,latestEvidence.current));
    if(plan.reset) {previous.current=undefined;cancel();setOffered(null);setMonitor(null);}
    const routine=plan.plans.find(item=>item.intent==="routine");
    if(routine&&!routine.readOnly) setOffered(routine);
    if(plan.plans.length) previous.current=plan.plans.at(-1);
    const previews=response.map((item,index)=>previewFor(plan.plans[index],item,latestEvidence.current));
    setNotes(current=>[...current.slice(-11),{prompt:text,response:response.length?response:[{text:plan.message??"対象を指定してください。"}],previews}]);
    setInput("");
    const item=response.find((result,index)=>result.target&&!previews[index]);
    if(isOpen.current&&item?.target) focus(item.target,item.plan);
    if(isOpen.current&&response.some(item=>item.target==="graph")&&latestEvidence.current.prediction.length>0) changeMotion("forecast","idle",800);
  }
  const last=notes.at(-1);
  const detailed=last?.previews.some(Boolean)||last?.response.some(row=>row.target==="compare"||row.target==="graph"||row.text.length>150);
  const stage=detailed?3:(notes.length>1||monitor||offered)?2:1;
  const approved=evidence.stations.filter(row=>row.status==="approved"&&row.mode===evidence.mode);
  const alerts=approved.filter(row=>row.lastSeen!=null&&evidence.now-row.lastSeen<=180000&&["storage","camera","network","recalibrate"].includes(row.alert??""));
  const critical=alerts.some(row=>row.alert==="storage");
  const recovery=approved.filter(row=>row.lux?.activity);
  return <aside data-alert={critical?"critical":alerts.length?"warning":"none"} className="lux-dock" data-open={open} data-mounted={mounted} data-stage={stage} data-motion={motion} data-has-answer={notes.length>0||working} aria-label="Luxnora">
    {mounted&&<div className="lux-screen-aura" aria-hidden="true" data-closing={!open}><div className="lux-aura-blue"/><div className="lux-aura-violet"/></div>}
    {mounted&&<section id="lux-panel" className="lux-panel" data-closing={!open} inert={!open} aria-label="Luxnoraとの会話" onKeyDown={e=>{
      if(e.key==="Escape"){e.stopPropagation();changeOpen(false);}
    }}>
      <header><span className="lux-panel-brand"><picture className="lux-header-mark"><source media="(prefers-reduced-motion: reduce)" srcSet={motionAsset+"#idle"}/><img key={motion} alt="" width="42" height="36" src={motionAsset+"#"+motion}/></picture><strong>Luxnora</strong></span><button ref={closeButton} className="lux-close" onClick={()=>changeOpen(false)} aria-label="会話を閉じる"><span aria-hidden="true">×</span></button></header>
      {!!alerts.length&&<div className="lux-alert" role="status"><strong>{critical?"保存異常":"端末からの注意"}</strong>{alerts.map(row=><p key={row.uid}>{row.name}：{diagnose(row,evidence.now)}</p>)}</div>}
      {!!recovery.length&&<details className="lux-recovery"><summary>端末の診断・復旧状況</summary>{recovery.map(row=>{const a=row.lux!.activity!;return <p key={row.uid}><strong>{row.name}</strong>：{activityLabel[a.state]??"状態未確認"} · {clock.format(a.at)}<small>最後に取得した端末報告。現在の状態は{row.lastSeen==null||evidence.now-row.lastSeen>180000?"未確認":"端末情報を参照"}。</small></p>})}</details>}
      <div ref={replies} className="lux-answers" role="log" aria-label="会話">
        {working&&<p className="lux-progress" role="status">依頼を確認しています…</p>}
        {notes.map((note,i)=><div className="lux-turn" key={i}><p className="lux-question">{note.prompt}</p>{note.response.map((item,index)=><div key={index}><p className="lux-response">{item.text}</p>{note.previews[index]&&<AnswerPreview data={note.previews[index]!}/>}{item.target&&(note.response.length>1||note.previews[index])&&<button type="button" className="cm-text-action" onClick={()=>focus(item.target!,item.plan)}>該当箇所を表示</button>}{note.previews[index]?.kind==="report"&&<button type="button" className="cm-text-action" onClick={()=>focus("graph")}>分析・印刷画面を開く</button>}</div>)}</div>)}
      </div>

      <details className="lux-support"><summary>支援設定</summary><label className="lux-setting">支援 <select value={setting} onChange={e=>{setSetting(e.target.value);try {localStorage.setItem("pcs-counter-lux-support",e.target.value);}catch{}}}><option value="onRequest">指示したときのみ</option><option value="smart">スマートサポート</option><option value="active">積極的なサポート</option></select></label></details>
      {setting!=="onRequest"&&evidence.config?.opened!=null&&!evidence.current&&<small>端末の通信状態または未同期記録を確認してください。</small>}
      {setting==="active"&&!!evidence.analysis?.issues.length&&<small>整合性の指摘 {evidence.analysis.issues.length}件を通過記録と照合できます。</small>}
      {offered&&<button onClick={()=>{monitorSnapshot.current="";setActivity([]);setMonitor({role:offered.role,until:Date.now()+15*60000});setOffered(null);}}>15分間の見守りを開始</button>}
      {monitor&&<button onClick={()=>{setMonitor(null);setActivity(rows=>[...rows.slice(-5),"見守りを終了しました。"]);}}>見守りを終了</button>}
      {!!activity.length&&<div className="lux-activity" aria-live="polite">{activity.map((text,i)=><p key={i}>{text}</p>)}</div>}
      <form className="lux-composer" onSubmit={event=>void submit(event)}>
        <input ref={prompt} aria-label="Luxnoraへの依頼" placeholder="何をしましょうか？" value={input} onChange={e=>setInput(e.target.value)} maxLength={320} autoComplete="off" disabled={working}/>
        <button type="submit" className="lux-send" aria-label={working?"解析中":"送信"} disabled={working||!input.trim()}>
          {working?<span className="lux-send-progress" aria-hidden="true"/>:<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/></svg>}
        </button>
      </form>
    </section>}
    <button ref={trigger} className="lux-trigger" aria-label={critical?"Luxnora：保存異常":alerts.length?"Luxnora：端末からの注意":"Luxnora"} aria-expanded={open} aria-controls={mounted?"lux-panel":undefined} tabIndex={open?-1:0} aria-hidden={open||undefined} onClick={()=>changeOpen(!open)}>
      <picture>
        <source media="(prefers-reduced-motion: reduce)" srcSet={motionAsset+"#idle"}/>
        <img className="lux-mark" alt="" width="43" height="37" src={motionAsset+"#"+(open?"idle":motion)}/>
      </picture>
      {!!alerts.length&&<span className="lux-alert-dot" aria-hidden="true">!</span>}
    </button>
  </aside>;
}
