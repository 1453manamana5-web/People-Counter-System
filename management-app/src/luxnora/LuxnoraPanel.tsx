import {Component,useEffect,useRef,useState,type FormEvent,type ReactNode} from "react";
import {InsightView} from "./InsightView";
import {insights,type Insight} from "./insights";
import {ModelTransitionView} from "./ModelTransition";
import {useExperience,type PreviewState} from "./experience";
import {severityLabel} from "./visual";
import {qualitySettings,type QualitySetting} from "./rendering";
import {interpret} from "./language";
import {watchAlerts,diagnose,luxRange,type Answer,type Evidence,type Target} from "./assistant";
import type {ViewState} from "./capabilities";
import type {Interpretation,Plan} from "./language";
import {recognizeCancellation} from "./understanding";
import type {Profile} from "./runtime";
import {rememberOutcomes,scopedContext,type ContextMemory} from "./context";
import {readComparisonDays} from "../counterComparisonData";
import {observeLedger} from "./reasoning";
import {createHistoryMemo} from "./session";
import {processLuxnoraRequest} from "./core";
import {clearMemory,loadMemory,rememberExperience,saveProfile} from "./memory";
import type {SeriesAndDays} from "../counterEvents";
import {TaskQueue,type QueueState,type Task} from "./taskQueue";


const clock=new Intl.DateTimeFormat("ja-JP",{timeZone:"Asia/Tokyo",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
type Preview={kind:"chart"|"report"|"forecast";name:string;mode:Evidence["mode"];at:number;current:boolean;rows:{label:string;entries:number;exits:number}[];metrics:{label:string;value:string}[]};
function previewFor(plan:Plan|undefined,result:Answer,data:Evidence):Preview|null {
  if(!plan||!data.analysis||data.config?.opened==null)return null;
  if(plan.intent!=="briefing"&&result.target!=="graph")return null;
  const ledger=observeLedger(data).value;
  if(!ledger?.consistent||ledger.occupancy<0||ledger.issues.length)return null;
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
export class LuxnoraBoundary extends Component<{children:ReactNode},{failed:boolean}> {
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  render() {
    return this.state.failed
      ? <p className="cm-warning" role="status">Luxnoraを表示できません。<button type="button" onClick={()=>this.setState({failed:false})}>再試行</button></p>
      : this.props.children;
  }
}

export function LuxnoraPanel({evidence,catalog=null,focus,cancel,operator="preview",view,target,focusMessage="",preview}:{view?:ViewState;operator?:string;evidence:Evidence;catalog?:SeriesAndDays|null;focus:(target:Target,plan?:Plan)=>void;cancel:()=>void;target?:Target;focusMessage?:string;preview?:PreviewState}) {
  const [input,setInput]=useState("");
  const scope=evidence.scope??"";
  const [memoryVisible,setMemoryVisible]=useState(false);
  const [modelsOpen,setModelsOpen]=useState(false);
  const modelMenu=useRef<HTMLDivElement>(null);
  const modelButton=useRef<HTMLButtonElement>(null);
  const [profile,setProfile]=useState<Profile>(()=>{
    if(preview)return "swift";try {return loadMemory(localStorage,operator,scope,Date.now()).profile??"auto";}catch{return "auto";}
  });
  const [notes,setNotes]=useState<{prompt:string;response:Answer[];previews:(Preview|null)[];insights:(Insight|null)[]}[]>([]);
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
  const queue=useRef<TaskQueue<{text:string;profile:Profile}>|null>(null);
  const [queueState,setQueueState]=useState<QueueState>({active:false,waiting:0,paused:false});
  const working=queueState.active;
  const last=notes.at(-1);
  const detailed=last?.previews.some(Boolean)||last?.insights.some(Boolean)||last?.response.some(row=>row.target==="compare"||row.target==="graph"||row.text.length>150);
  const experience=useExperience(evidence,working?"analysis":"idle",detailed?3:(notes.length>1||monitor||offered)?2:1,target,preview);
  const {dock,open,setOpen,stage,setSize,support:setting,alert,recovery,profile:visualProfile,rendering,channels}=experience;
  const isOpen=useRef(open);
  useEffect(()=>{isOpen.current=open;if(!open)setModelsOpen(false);},[open]);
  useEffect(()=>{if(!modelsOpen)return;const outside=(event:PointerEvent)=>{if(event.target instanceof Node&&!modelMenu.current?.contains(event.target))setModelsOpen(false);};document.addEventListener("pointerdown",outside);return()=>document.removeEventListener("pointerdown",outside);},[modelsOpen]);
  function chooseProfile(next:Profile){setProfile(next);setModelsOpen(false);if(!preview)try{saveProfile(localStorage,operator,scope,next,Date.now());}catch{}modelButton.current?.focus({preventScroll:true});}
  function changeOpen(next:boolean){isOpen.current=next;setOpen(next);requestAnimationFrame(()=>{if(isOpen.current!==next)return;if(next)(window.matchMedia("(pointer: coarse)").matches?closeButton:prompt).current?.focus({preventScroll:true});else trigger.current?.focus({preventScroll:true});});}
  useEffect(()=>{if(replies.current) replies.current.scrollTop=replies.current.scrollHeight;},[notes,open,queueState.active]);
  const [queueNotice,setQueueNotice]=useState("");
  const [historyMemo]=useState(createHistoryMemo);
  useEffect(()=>{if(!view?.ready) historyMemo.clear();},[view?.ready,historyMemo]);
  const previous=useRef<ContextMemory>({topics:{}});
  const latest=useRef({evidence,catalog,focus,view});
  useEffect(()=>{latest.current={evidence,catalog,focus,view};},[evidence,catalog,focus,view]);
  const prompt=useRef<HTMLInputElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  const closeButton=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    const runner=new TaskQueue(processTask,setQueueState,task=>{
      addReply(task.value.text,[{text:"確認を完了できませんでした。必要な場合はもう一度依頼してください。"}]);
    });
    queue.current=runner;
    return ()=>{runner.dispose();queue.current=null;};
  },[]);
  function cancelRequest() {
    queue.current?.cancel();
    previous.current={topics:{}};
    historyMemo.clear();
    cancel();
    setOffered(null);
    setMonitor(null);
    setQueueNotice("");
  }
  function addReply(text:string,response:Answer[],previews:(Preview|null)[] = [],rich:(Insight|null)[] = []) {
    setNotes(current=>[...current.slice(-11),{prompt:text,response,previews,insights:rich}]);
  }
  async function processTask(task:Task<{text:string;profile:Profile}>, signal:AbortSignal) {
    const {text,profile}=task.value;
    const currentScope=()=>latest.current.view?.ready?latest.current.evidence.scope:undefined;
    const startingScope=currentScope();
    const allow=()=>Boolean(queue.current?.isLatest(task))&&currentScope()===startingScope;
    const result=await processLuxnoraRequest({text,profile,context:previous.current,signal,
      allowConfirmation:allow,memo:historyMemo,
      read:async(day,window,signal)=>(await readComparisonDays([day],signal,window))[0],
      observe:()=>{
        let experiences;
        try {experiences=loadMemory(localStorage,operator,scope,Date.now()).experiences;}catch{}
        return {...latest.current,experiences};
      },
      semantic:async(raw,signal)=>(await import("./semantic")).semanticRead(raw,signal),
    });
    if(!result||signal.aborted) return;
    const plan:Interpretation=result.request;
    const response=result.answers.map(row=>!allow()&&(row.plan?.operation||row.plan?.schedule)
      ? {text:"新しい依頼を受け付けたため、操作候補を取り下げました。"}:row);
    try {
      for (const kind of result.experiences) rememberExperience(localStorage,operator,scope,kind,Date.now());
    } catch {}
    const routine=plan.plans.find(item=>item.intent==="routine");
    if(routine&&!routine.readOnly&&allow()) setOffered(routine);
    if(startingScope && currentScope()===startingScope) {
      previous.current=rememberOutcomes(plan,scopedContext(previous.current,startingScope),Date.now(),response);
    } else {
      previous.current={scope:currentScope(),topics:{}};
    }
    const previews=response.map((row,i)=>{
      const goal=plan.plans[i];
      if(!goal||goal.guidanceId||row.objective) return null;
      if(goal.intent==="forecast") return null;
      const data=latest.current.evidence;
      if(!("evidence" in result)||result.evidence!==data) return null;
      return previewFor(row.plan??goal,row,data);
    });
    const rich=response.map((row,i)=>{
      const goal=plan.plans[i], data=latest.current.evidence;
      if(!goal?.chart||goal.guidanceId||row.objective||!allow()||!("evidence" in result)||result.evidence!==data)return null;
      if(goal.chart!=="stations"&&goal.chart!=="sync"){const ledger=observeLedger(data).value;if(!ledger?.consistent||ledger.issues.length||ledger.occupancy<0)return null;}
      return insights(goal,data);
    });
    addReply(text,response.length?response:[{text:plan.message??"対象を指定してください。"}],previews,rich);
    const target=response.find((row,i)=>row.target&&!previews[i]&&!rich[i]);
    if(allow()&&isOpen.current&&target?.target) latest.current.focus(target.target,target.plan);
  }
  function submit(event:FormEvent) {
    event.preventDefault();
    const text=input.trim();
    if(!text) return;
    if(preview){const plan=interpret(text);const rich=plan.plans.filter(goal=>goal.chart).map(goal=>insights(goal,evidence));addReply(text,rich.length?rich.map(item=>({text:(item?.title??"分析")+"（模擬）"})):[{text:"検証用です。グラフまたは報告書を指定してください。"}],[],rich);setInput("");return;}
    const cancellation=recognizeCancellation(text);
    if(cancellation?.reset) {
      cancelRequest();
      addReply(text,[{text:cancellation.message??"依頼を取り消しました。"}]);
      setInput("");
      return;
    }
    const status=queue.current?.enqueue(profile+":"+text.normalize("NFKC"),{text,profile});
    if(status==="full") {setQueueNotice("待機中の依頼が4件あります。完了するか、取り消してから送信してください。");return;}
    cancel();
    setOffered(null);
    setQueueNotice(status==="duplicate"?"同じ依頼を処理中です。":"");
    setInput("");
  }
  return <aside ref={dock} className="lux-dock lux-motion"
    data-open={open} data-stage={open?stage:0} data-layout-stage={stage} data-phase={experience.phase} data-alert={channels.alert}
    data-model={experience.model} data-material={visualProfile.material} data-theme={rendering.dark?"dark":"light"}
    data-quality={rendering.quality} data-reduced={rendering.reduced} data-hidden={rendering.hidden}
    data-core={channels.core} data-interface={channels.interface} data-ambient={channels.ambient}
    data-context={channels.context} data-transition={channels.transition} aria-label={visualProfile.name}>
    <div className="lux-screen-aura" aria-hidden="true"/>
    <section id="lux-panel" className="lux-panel" inert={!open} aria-hidden={!open} aria-label={visualProfile.name+"との会話"} onKeyDown={e=>{
      if(e.key==="Escape"){e.stopPropagation();if(modelsOpen){setModelsOpen(false);modelButton.current?.focus({preventScroll:true});}else changeOpen(false);}
    }}>
      <header>
        <div className="lux-model-menu" ref={modelMenu}>
          <button ref={modelButton} className="lux-model-name" type="button" aria-label="Luxnora モデル選択" aria-expanded={modelsOpen} aria-controls="lux-model-options" onClick={()=>setModelsOpen(value=>!value)}>
            <span className="lux-header-mark"><img alt="" width="32" height="28" src={channels.core&&(rendering.quality==="ultra"||rendering.quality==="standard")?visualProfile.analysisLogo:visualProfile.logo}/></span>
            <span><strong>{visualProfile.name}</strong><small>{profile==="swift"?"Swift":"Auto"}</small></span>
            <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12"><path d="m3 4 3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>
          </button>
          {modelsOpen&&<div id="lux-model-options" className="lux-model-options" role="group" aria-label="モデル選択">
            {(["auto","swift"] as const).map(value=><button key={value} type="button" aria-pressed={profile===value} onClick={()=>chooseProfile(value)}><span><strong>Luxnora {value==="auto"?"Auto":"Swift"}</strong><small>{value==="auto"?"必要時に言語理解モデルを使用":"端末内ルールによる高速処理"}</small></span><span aria-hidden="true">{profile===value?"✓":""}</span></button>)}
          </div>}
        </div>
        <div className="lux-panel-controls">
          <button type="button" disabled={stage===1} onClick={()=>setSize(stage-1)} aria-label="パネルを縮小">−</button>
          <button type="button" disabled={stage===3} onClick={()=>setSize(stage+1)} aria-label="パネルを拡大">＋</button>
          <button ref={closeButton} type="button" onClick={()=>changeOpen(false)} aria-label="会話を閉じる">×</button>
        </div>
      </header>
      {experience.transition&&<ModelTransitionView key={experience.model} kind={experience.transition} onFinish={experience.finishTransition} />}

      {alert&&<div className="lux-alert" role={alert.severity==="critical"?"alert":"status"}>
        <strong>{severityLabel[alert.severity]}</strong>
        {alert.messages.map(message=><p key={message}>{message}</p>)}
        <button type="button" onClick={()=>focus("stations")}>端末を確認</button>
      </div>}
      <div ref={replies} className="lux-answers" role="log" aria-label="会話">
        {(working||queueState.paused||queueState.waiting>0)&&<div className="lux-progress">
          <p role="status">{queueState.paused?"中断中":working?"依頼を確認しています…":"待機中"}{queueState.waiting>0?"（待機 "+queueState.waiting+"件）":""}</p>
          <button type="button" onClick={()=>queueState.paused?queue.current?.resume():queue.current?.pause()}>{queueState.paused?"再開":"中断"}</button>
          <button type="button" onClick={cancelRequest}>取り消す</button>
        </div>}
        {queueNotice&&<p role="status">{queueNotice}</p>}
        {notes.map((note,i)=><div className="lux-turn" key={i}><p className="lux-question">{note.prompt}</p>{note.response.map((item,index)=><div key={index}><p className="lux-response">{item.text}</p>{note.insights[index]?<InsightView insight={note.insights[index]!}/>:note.previews[index]&&<AnswerPreview data={note.previews[index]!}/>}{item.target&&!item.plan?.operation&&!item.plan?.schedule&&(note.response.length>1||note.previews[index]||note.insights[index])&&<button type="button" className="cm-text-action" onClick={()=>focus(item.target!,item.plan)}>該当箇所を表示</button>}{note.previews[index]?.kind==="report"&&<button type="button" className="cm-text-action" onClick={()=>focus("graph")}>分析・印刷画面を開く</button>}</div>)}</div>)}
      </div>

      {!!recovery.length&&<div className="lux-activity" role="status">{recovery.map(item=><p key={item.id}>{item.text}</p>)}</div>}
      {focusMessage&&<small role="status">{focusMessage}</small>}
      <details className="lux-support"><summary>支援設定</summary><button type="button" onClick={()=>setSize(null)}>パネルサイズを自動に戻す</button><p>Luxnora 6.1 · ビルド {import.meta.env.VITE_LUXNORA_BUILD ?? "local"}<br/>処理方式 {profile === "swift" ? "Swift・端末内ルール" : "Auto・端末内ルールとRuri（利用可能時）"}<br/>Ruriは必要時に準備します。取得済みデータの分析はオフラインでも使用できます。</p><label className="lux-setting">支援 <select value={setting} onChange={e=>experience.changeSupport(e.target.value as typeof setting)}><option value="onRequest">指示したときのみ</option><option value="smart">スマートサポート</option><option value="active">積極的なサポート</option></select></label><label className="lux-setting">描画品質 <select value={experience.quality} onChange={e=>experience.changeQuality(e.target.value as QualitySetting)}>{qualitySettings.map(value=><option key={value} value={value}>{value==="auto"?"自動":value}</option>)}</select></label><button type="button" onClick={()=>setMemoryVisible(!memoryVisible)}>この開催区分の記憶</button>
        {memoryVisible&&<div>
          <p>処理モード {profile==="swift"?"Swift":"Auto"}</p>
          {(() => {
            try {return loadMemory(localStorage,operator,scope,Date.now()).experiences.map(item=>
              <p key={item.kind}>{item.kind==="ledger-recount"?"台帳の再集計":"前年記録の取得不可"} · {item.repeats}回</p>);}
            catch {return null;}
          })()}
          <button type="button" onClick={()=>{
            cancelRequest();
            try {clearMemory(localStorage,operator,scope);previous.current={topics:{}};historyMemo.clear();setProfile("auto");setNotes([]);}
            catch {setQueueNotice("記憶を削除できませんでした。");}
          }}>この開催区分の記憶を初期化</button>
        </div>}
      </details>
      {setting!=="onRequest"&&evidence.config?.opened!=null&&!evidence.current&&<small>端末の通信状態または未同期記録を確認してください。</small>}
      {setting==="active"&&!!evidence.analysis?.issues.length&&<small>整合性の指摘 {evidence.analysis.issues.length}件を通過記録と照合できます。</small>}
      {offered&&<button onClick={()=>{monitorSnapshot.current="";setActivity([]);setMonitor({role:offered.role,until:Date.now()+15*60000});setOffered(null);}}>15分間の見守りを開始</button>}
      {monitor&&<button onClick={()=>{setMonitor(null);setActivity(rows=>[...rows.slice(-5),"見守りを終了しました。"]);}}>見守りを終了</button>}
      {!!activity.length&&<div className="lux-activity" aria-live="polite">{activity.map((text,i)=><p key={i}>{text}</p>)}</div>}
      {preview&&rendering.metrics&&<small>描画間隔 {rendering.metrics.meanMs.toFixed(1)} ms · 遅延フレーム {rendering.metrics.slow}/{rendering.metrics.frames}</small>}
      <form className="lux-composer" onSubmit={event=>void submit(event)}>
        <img className="lux-composer-mark" alt="" src={visualProfile.logo} width="30" height="26"/>
        <input ref={prompt} aria-label="Luxnoraへの依頼" placeholder="Luxnoraに聞く" value={input} onChange={e=>setInput(e.target.value)} maxLength={320} autoComplete="off"/>
        <button type="submit" className="lux-send" aria-label="送信" disabled={!input.trim()}>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/></svg>
        </button>
      </form>
    </section>
    <button ref={trigger} className="lux-trigger" aria-label={alert?visualProfile.name+"・"+severityLabel[alert.severity]:visualProfile.name} aria-expanded={open} aria-controls="lux-panel" onClick={()=>changeOpen(!open)}>
      {alert&&<span className="lux-trigger-alert" aria-hidden="true">!</span>}
      <img className="lux-mark" alt="" width="30" height="26" src={visualProfile.logo}/><span className="lux-launch-name">Luxnora</span><svg className="lux-launch-chevron" aria-hidden="true" width="13" height="13" viewBox="0 0 12 12"><path d="m3 4 3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>
    </button>
  </aside>;
}
