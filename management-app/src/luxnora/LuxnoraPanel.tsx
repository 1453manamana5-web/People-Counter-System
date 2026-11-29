import {InsightView} from "./InsightView";
import {insights,type Insight} from "./insights";
import {Component,useEffect,useRef,useState,type FormEvent,type ReactNode} from "react";
import {answer,watchAlerts,type Answer,type Evidence,type Target} from "./assistant";
import {interpret,type Plan} from "./language";
import {ModelTransitionView} from "./ModelTransition";
import {useExperience,type PreviewState} from "./experience";
import {severityLabel} from "./visual";
import {qualitySettings,type QualitySetting} from "./rendering";
import type {Processing} from "./motion";

export class LuxnoraBoundary extends Component<{children:ReactNode},{failed:boolean}> {
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  render() {
    return this.state.failed
      ? <p className="cm-warning" role="status">Luxnoraを表示できません。<button type="button" onClick={()=>this.setState({failed:false})}>再試行</button></p>
      : this.props.children;
  }
}

export function LuxnoraPanel({evidence,focus,focusMessage,cancel,target,preview}:{
  evidence:Evidence;focus:(target:Target,plan?:Plan)=>void;focusMessage:string;cancel:()=>void;target?:Target;preview?:PreviewState;
}) {
  const [input,setInput]=useState("");
  const [phase,setPhase]=useState<Processing>("idle");
  const [notes,setNotes]=useState<{prompt:string;response:(Answer&{insight?:Insight|null})[]}[]>([]);
  const working=phase==="analysis";
  const [monitor,setMonitor]=useState<{role?:Plan["role"];until:number}|null>(null);
  const [offered,setOffered]=useState<Plan|null>(null);
  const [activity,setActivity]=useState<string[]>([]);
  const last=notes.at(-1);
  const detailed=last?.response.some(row=>row.insight||row.target==="compare"||row.target==="graph"||row.text.length>150);
  const experience=useExperience(evidence,phase,detailed?3:(notes.length>1||monitor||offered)?2:1,target,preview);
  const {dock,open,setOpen,stage,setSize,support:setting,alert,recovery,profile,rendering,channels}=experience;
  const isOpen=useRef(open);
  useEffect(()=>{isOpen.current=open;},[open]);
  function changeOpen(next:boolean) {
    isOpen.current=next;
    setOpen(next);
    requestAnimationFrame(()=>{if(isOpen.current!==next)return;if(next){if(!window.matchMedia("(pointer: coarse)").matches)prompt.current?.focus({preventScroll:true});else dock.current?.querySelector<HTMLButtonElement>('button[aria-label="会話を閉じる"]')?.focus({preventScroll:true});}else trigger.current?.focus({preventScroll:true});});
  }
  const monitorSnapshot=useRef("");
  useEffect(()=>{
    if(!monitor) return;
    if(Date.now()>=monitor.until){setMonitor(null);setActivity(rows=>[...rows.slice(-5),"見守り時間が終了しました。"]);return;}
    const alarms=watchAlerts(evidence,monitor.role),status=alarms.join("\n");
    if(status===monitorSnapshot.current) return;
    monitorSnapshot.current=status;
    setActivity(rows=>[...rows.slice(-3),...(alarms.length?alarms:["取得済みの端末に新たな注意はありません。"])].slice(-6));
  },[evidence,monitor]);
  const replies=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(replies.current) replies.current.scrollTop=replies.current.scrollHeight;},[notes,open,working]);
  const inFlight=useRef(false),active=useRef(true);
  useEffect(()=>{active.current=true;return ()=>{active.current=false;};},[]);
  const previous=useRef<Plan|undefined>(undefined);
  const latestEvidence=useRef(evidence);
  useEffect(()=>{latestEvidence.current=evidence;},[evidence]);
  const prompt=useRef<HTMLInputElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  async function submit(event:FormEvent) {
    event.preventDefault();
    const text=input.trim();
    if(!text||inFlight.current) return;
    let failed=false;
    let plan=interpret(text,previous.current);
    if(!preview&&navigator.onLine&&!plan.plans.length&&!plan.reset&&plan.message?.startsWith("依頼の対象")) {
      inFlight.current=true;
      setPhase("analysis");
      const intent=await import("./semantic").then(module=>module.semanticRead(text)).catch(()=>{failed=true;return null;});
      if(!active.current) return;
      if(intent) plan={plans:[{intent,focus:/見せ|表示|確認|開い|調べ|移動/.test(text),readOnly:true,role:text.includes("入口")&&text.includes("出口")?undefined:text.includes("入口")?"in":text.includes("出口")?"out":undefined}]};
      inFlight.current=false;
      if(failed) plan={plans:[],message:"依頼の解析に失敗しました。対象を指定してもう一度お試しください。"};
    }
    if(preview) plan={...plan,plans:plan.plans.filter(item=>item.chart)};
    const response:(Answer&{insight?:Insight|null})[]=plan.plans.map(item=>{
      const data=latestEvidence.current;
      const insight=insights(item.chart?item:item.intent==="briefing"?{...item,chart:"report"}:item,data);
      return insight?{text:insight.title+"を表示します。",insight}:{...answer(item,data),insight:null};
    });
    if(plan.reset) {previous.current=undefined;cancel();setOffered(null);setMonitor(null);}
    const routine=plan.plans.find(item=>item.intent==="routine");
    if(routine&&!routine.readOnly) setOffered(routine);
    if(plan.plans.length) previous.current=plan.plans.at(-1);
    setNotes(current=>[...current.slice(-11),{prompt:text,response:response.length?response:[{text:plan.message??"対象を指定してください。"}]}]);
    setInput("");
    setPhase(failed?"failed":response.length?"complete":"idle");
    const item=response.find(result=>result.target);
    if(isOpen.current&&item?.target) focus(item.target,item.plan);
  }
  return <aside ref={dock} className="lux-dock lux-motion"
    data-open={open} data-stage={open?stage:0} data-phase={experience.phase} data-alert={channels.alert}
    data-model={experience.model} data-material={profile.material} data-theme={rendering.dark?"dark":"light"}
    data-quality={rendering.quality} data-reduced={rendering.reduced} data-hidden={rendering.hidden}
    data-core={channels.core} data-interface={channels.interface} data-ambient={channels.ambient}
    data-context={channels.context} data-transition={channels.transition} aria-label={profile.name}>
    <div className="lux-screen-aura" aria-hidden="true"/>
    <section id="lux-panel" className="lux-panel" inert={!open} aria-hidden={!open} aria-label={profile.name+"との会話"} onKeyDown={e=>{
      if(e.key==="Escape"){e.stopPropagation();changeOpen(false);}
    }}>
      <header>
        <span className="lux-panel-brand"><span className="lux-header-mark"><img alt="" width="42" height="36" src={profile.logo}/></span><strong>{profile.name}</strong></span>
        <div className="lux-panel-controls">
          <button type="button" disabled={stage===1} onClick={()=>setSize(stage-1)} aria-label="パネルを縮小">−</button>
          <button type="button" disabled={stage===3} onClick={()=>setSize(stage+1)} aria-label="パネルを拡大">＋</button>
          <button type="button" onClick={()=>changeOpen(false)} aria-label="会話を閉じる">×</button>
        </div>
      </header>
      {experience.transition&&<ModelTransitionView key={experience.model} kind={experience.transition} onFinish={experience.finishTransition} />}

      {alert&&<div className="lux-alert" role={alert.severity==="critical"?"alert":"status"}>
        <strong>{severityLabel[alert.severity]}</strong>
        {alert.messages.map(message=><p key={message}>{message}</p>)}
        <button type="button" onClick={()=>focus("stations")}>端末を確認</button>
      </div>}
      <div ref={replies} className="lux-answers" role="log" aria-label="会話">
        {experience.phase==="analysis"&&<p className="lux-progress" role="status">依頼を確認しています…</p>}
        {notes.map((note,i)=><div className="lux-turn" key={i}><p className="lux-question">{note.prompt}</p>{note.response.map((item,index)=><div key={index}><p className="lux-response">{item.text}{item.target&&note.response.length>1&&<button type="button" className="cm-text-action" onClick={()=>focus(item.target!,item.plan)}>該当箇所を表示</button>}</p>{item.insight&&<InsightView insight={item.insight}/>}</div>)}</div>)}
      </div>

      {!!recovery.length&&<div className="lux-activity" role="status">{recovery.map(item=><p key={item.id}>{item.text}</p>)}</div>}
      {focusMessage&&<small role="status">{focusMessage}</small>}
      <details className="lux-support"><summary>支援設定</summary><label className="lux-setting">支援 <select value={setting} onChange={e=>experience.changeSupport(e.target.value as typeof setting)}><option value="onRequest">指示したときのみ</option><option value="smart">スマートサポート</option><option value="active">積極的なサポート</option></select></label>{!preview&&<label className="lux-setting">描画品質 <select value={experience.quality} onChange={e=>experience.changeQuality(e.target.value as QualitySetting)}>
        {qualitySettings.map(value=><option key={value} value={value}>{({auto:"自動",ultra:"Ultra",standard:"Standard",lite:"Lite",static:"Static"})[value]}</option>)}
      </select></label>}</details>
      {setting!=="onRequest"&&evidence.config?.opened!=null&&!evidence.current&&<small>端末の通信状態または未同期記録を確認してください。</small>}
      {setting==="active"&&!!evidence.analysis?.issues.length&&<small>整合性の指摘 {evidence.analysis.issues.length}件を通過記録と照合できます。</small>}
      {offered&&<button onClick={()=>{monitorSnapshot.current="";setActivity([]);setMonitor({role:offered.role,until:Date.now()+15*60000});setOffered(null);}}>15分間の見守りを開始</button>}
      {monitor&&<button onClick={()=>{setMonitor(null);setActivity(rows=>[...rows.slice(-5),"見守りを終了しました。"]);}}>見守りを終了</button>}
      {!!activity.length&&<div className="lux-activity" aria-live="polite">{activity.map((text,i)=><p key={i}>{text}</p>)}</div>}
      {preview&&rendering.metrics&&<small>描画間隔 {rendering.metrics.meanMs.toFixed(1)} ms · 遅延フレーム {rendering.metrics.slow}/{rendering.metrics.frames}</small>}
      <form className="lux-composer" onSubmit={event=>void submit(event)}>
        <input ref={prompt} aria-label="Luxnoraへの依頼" placeholder="何をしましょうか？" value={input} onChange={e=>setInput(e.target.value)} maxLength={320} autoComplete="off" disabled={working}/>
        <button type="submit" className="lux-send" aria-label={working?"解析中":"送信"} disabled={working||!input.trim()}>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/></svg>
        </button>
      </form>
    </section>
    <button ref={trigger} className="lux-trigger" aria-label={alert?profile.name+"・"+severityLabel[alert.severity]:profile.name} aria-expanded={open} aria-controls="lux-panel" onClick={()=>changeOpen(!open)}>
      {alert&&<span className="lux-trigger-alert" aria-hidden="true">!</span>}
      <img className="lux-mark" alt="" width="43" height="37" src={profile.logo}/>
    </button>
  </aside>;
}
