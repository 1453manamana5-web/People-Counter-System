import {AdminMenu} from "./AdminMenu";
import {adminOps,adminLabelCommand,adminProposal,type AdminOp} from "./adminCommands";
import type {Managed} from "./semanticAction";
import {requestsView,changesActualTime} from "../../../shared/luxnoraNavigation.mjs";
import {useEffect,useRef,useState,type FormEvent} from "react";
import {CloudChat,type CloudModel} from "./CloudChat";
import {assignmentKey,remoteNames,type Controls,type Remote} from "./operations";
import {eventTrashRequest,trashHint,operatorRequest,previousTarget} from "./operatorRequest";
import {Review,type Proposal} from "./Review";
import {splitInstructions} from "./workspaceTools";
import type {ScreenView} from "./screen";
import {InsightView} from "./InsightView";
import {insights,type Insight} from "./insights";
import {useExperience,type PreviewState} from "./experience";
import {severityLabel} from "./visual";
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
import {loadMemory,rememberExperience} from "./memory";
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
export function LuxnoraPanel({controls,screen,shortcut,evidence,catalog=null,focus,cancel,operator="preview",view,target,focusMessage="",preview}:{controls?:Controls;screen?:ScreenView;shortcut?:(text:string)=>Promise<string>|undefined;view?:ViewState;operator?:string;evidence:Evidence;catalog?:SeriesAndDays|null;focus:(target:Target,plan?:Plan)=>void;cancel:()=>void;target?:Target;focusMessage?:string;preview?:PreviewState}) {
  const [input,setInput]=useState("");
  const [cloud,setCloud]=useState(Boolean(screen));
  const [toolsOpen,setToolsOpen]=useState(false);
  const [cloudBusy,setCloudBusy]=useState(false);
  const [review,setReview]=useState<{source:string;proposal:Proposal|Managed}>();
  const [waiting,askSide]=useState<{source:string;action:Remote["action"]}>();
  const lastStation=useRef<{remote:Remote;key:string;at:number}|undefined>(undefined);
  useEffect(()=>{
    if(!view?.ready||cloud){setReview(undefined);askSide(undefined);lastStation.current=undefined;}
  },[view?.ready,cloud]);
  const [model,setModel]=useState<CloudModel>("auto");
  const scope=evidence.scope??"";
  const profile:Profile=preview||screen?"swift":"auto";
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
  const experience=useExperience(evidence,working||cloudBusy?"analysis":notes.length?"complete":"idle",cloud?2:review||detailed?3:(notes.length>1||monitor||offered)?2:1,target,preview);
  const {dock,open,setOpen,stage,alert,profile:visualProfile,rendering,channels}=experience;
  const isOpen=useRef(open);
  useEffect(()=>{isOpen.current=open;},[open]);
  function changeOpen(next:boolean,returnFocus=true){
    isOpen.current=next;
    setOpen(next);
    if(!next){
      setToolsOpen(false);askSide(undefined);if(!cloudBusy)setReview(undefined);
      if(!working&&!queueState.waiting&&!monitor){
        setNotes([]);setOffered(null);setQueueNotice("");setActivity([]);
      }
      if(returnFocus)trigger.current?.focus({preventScroll:true});
    }
  }
  useEffect(()=>{if(replies.current) replies.current.scrollTop=replies.current.scrollHeight;},[notes,open,queueState.active]);
  const [queueNotice,setQueueNotice]=useState("");
  const [historyMemo]=useState(createHistoryMemo);
  useEffect(()=>{if(!view?.ready) historyMemo.clear();},[view?.ready,historyMemo]);
  const previous=useRef<ContextMemory>({topics:{}});
  const latest=useRef({evidence,catalog,focus,view});
  useEffect(()=>{latest.current={evidence,catalog,focus,view};},[evidence,catalog,focus,view]);
  const prompt=useRef<HTMLInputElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(!open)return;
    prompt.current?.focus({preventScroll:true});
  },[open]);
  useEffect(()=>{
    if(!open)return;
    function outside(event:PointerEvent){
      if(event.target instanceof Node&&!dock.current?.contains(event.target))changeOpen(false,false);
    }
    document.addEventListener("pointerdown",outside);
    return ()=>document.removeEventListener("pointerdown",outside);
  },[open,working,queueState.waiting,monitor]);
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
    const {processLuxnoraRequest}=await import("./core");
    if(signal.aborted||currentScope()!==startingScope)return;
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
    if(requestsView(text)&&allow()&&isOpen.current&&target?.target) latest.current.focus(target.target,target.plan);
  }
  function submit(event:FormEvent) {
    event.preventDefault();
    send(input.trim());
  }
  function chooseAdmin(op:AdminOp,source="管理者操作 · "+adminOps[op]){
    if(review||cloudBusy||working||queueState.waiting||waiting)return;
    setInput("");
    const proposal=adminProposal(op,!!controls?.context?.admin);
    if(!proposal){addReply(source,[{text:"この操作は管理者のみ実行できます。"}]);return;}
    if(!controls?.allowed||!controls.renderManagement||!navigator.onLine){
      addReply(source,[{text:"接続と管理端末の承認を確認してください。"}]);return;
    }
    setReview({source,proposal});
  }
  function send(text:string){
    if(!text) return;
    if(preview){const plan=interpret(text);const rich=plan.plans.filter(goal=>goal.chart).map(goal=>insights(goal,evidence));addReply(text,rich.length?rich.map(item=>({text:(item?.title??"分析")+"（模擬）"})):[{text:"検証用です。グラフまたは報告書を指定してください。"}],[],rich);setInput("");return;}
    if(screen&&controls&&view?.ready&&!screen.create){
      if(review||cloudBusy)return;
      if(changesActualTime(text)){
        setInput("");addReply(text,[{text:"開場・閉場の実績日時は変更できません。予定時刻は変更していません。"}]);return;
      }
      const trash=eventTrashRequest(text),label=adminLabelCommand(text);
      if(label||trash){
        if(waiting||working||queueState.waiting){addReply(text,[{text:"先の依頼を終了してから操作してください。"}]);return;}
        if(label)chooseAdmin(label);
        else if(trash==="confirm")chooseAdmin("trash",text);
        else {setInput("");addReply(text,[{text:trashHint}]);}
        return;
      }
      const now=Date.now(),last=lastStation.current;
      const next=operatorRequest(text,evidence,{now,selected:screen.selected,waiting:waiting?.action,
        previous:last?previousTarget(last,now,assignmentKey(evidence,last.remote)):undefined});
      const source=waiting?waiting.source+" → "+text:text;
      askSide(undefined);
      if(next&&next.kind!=="cancel"&&next.kind!=="tool"){
        setInput("");
        if(working||queueState.waiting){
          addReply(text,[{text:"処理中の依頼が終わった後に、もう一度依頼してください。"}]);return;
        }
        if(splitInstructions(text).length>1){
          addReply(text,[{text:"従来の操作では依頼を一つずつ指定してください。"}]);return;
        }
        if(next.kind==="help"){addReply(text,[{text:next.message}]);return;}
        if(next.kind==="choose"){
          askSide({source:text,action:next.action});
          addReply(text,[{text:"「"+remoteNames[next.action]+"」の対象を入口・出口・両方から選んで入力してください。"}]);return;
        }
        setReview({source,proposal:next});return;
      }
      if(waiting&&next?.kind==="cancel"){
        addReply(text,[{text:"取り消しました。"}]);setInput("");return;
      }
    }
    const cancellation=recognizeCancellation(text);
    if(cancellation?.reset) {
      cancelRequest();
      addReply(text,[{text:cancellation.message??"依頼を取り消しました。"}]);
      setInput("");
      return;
    }
    const immediate=shortcut?.(text);
    if(immediate){
      setInput("");
      void immediate.then(message=>addReply(text,[{text:message}]),()=>addReply(text,[{text:"処理できませんでした。通信状況と端末の権限を確認してください。"}]));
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
    data-open={open} data-stage={open?stage:0} data-phase={experience.phase} data-alert={channels.alert}
    data-model={experience.model} data-material={visualProfile.material} data-theme={rendering.dark?"dark":"light"}
    data-quality={rendering.quality} data-reduced={rendering.reduced} data-hidden={rendering.hidden}
    data-core={channels.core} data-interface={channels.interface} data-ambient={channels.ambient}
    data-context={channels.context} data-transition={channels.transition} aria-label={visualProfile.name}>
    <div className="lux-screen-aura" aria-hidden="true"/>
    <section id="lux-panel" className="lux-panel" inert={!open} aria-hidden={!open} aria-label={visualProfile.name+"との会話"} onKeyDown={e=>{
      if(e.key==="Escape"&&!e.nativeEvent.isComposing){e.stopPropagation();changeOpen(false);}
    }}>
      {screen&&(!cloud||toolsOpen)&&<div className="lx-controls">
        <strong className="lx-title">{cloud?"Luxnora":"従来の操作"}</strong>
        <button type="button" className="lx-switch" disabled={cloudBusy||working||!!queueState.waiting||!!review}
          onClick={()=>{setToolsOpen(false);setCloud(!cloud)}}>{cloud?"従来の操作":"AIに戻る"}</button>
        <button type="button" aria-label="会話を閉じる" onClick={()=>changeOpen(false)}>×</button>
      </div>}
      {cloud&&screen?<>
        {focusMessage&&<small role="status">{focusMessage}</small>}
        <CloudChat controls={controls} evidence={evidence} screen={screen} operator={operator} model={model} onModelChange={setModel} toolsOpen={toolsOpen} toggleTools={()=>setToolsOpen(v=>!v)} ready={!!view?.ready}
          focus={focus} show={setOpen} open={open} prompt={prompt} busy={setCloudBusy}/>
      </>:review?.proposal.kind==="managed"&&controls?controls.renderManagement?.({
        source:review.source,action:review.proposal.action,busy:setCloudBusy,
        finish:result=>{addReply(review.source,[{text:result.text}]);setReview(undefined);}
      }):review&&controls&&review.proposal.kind!=="managed"?(
        <Review evidence={evidence} proposal={review.proposal} source={review.source} controls={controls} busy={setCloudBusy}
          cancel={()=>{addReply(review.source,[{text:"取り消しました。"}]);setReview(undefined);}}
          complete={(text,sent,ok,actual)=>{
            if(actual?.kind==="remote")lastStation.current=sent&&ok?{remote:actual,key:assignmentKey(evidence,actual),at:Date.now()}:undefined;
            addReply(review.source,[{text}]);setReview(undefined);
          }}/>
      ):<>
      <div ref={replies} className="lux-answers" role="log" aria-label="会話">
        {(working||queueState.paused||queueState.waiting>0)&&<div className="lux-progress">
          <p role="status">{queueState.paused?"中断中":working?"依頼を確認しています…":"待機中"}{queueState.waiting>0?"（待機 "+queueState.waiting+"件）":""}</p>
          <button type="button" onClick={()=>queueState.paused?queue.current?.resume():queue.current?.pause()}>{queueState.paused?"再開":"中断"}</button>
          <button type="button" onClick={cancelRequest}>取り消す</button>
        </div>}
        {queueNotice&&<p role="status">{queueNotice}</p>}
        {notes.map((note,i)=><div className="lux-turn" key={i}><p className="lux-question">{note.prompt}</p>{note.response.map((item,index)=><div key={index}><p className="lux-response">{item.text}</p>{note.insights[index]?<InsightView insight={note.insights[index]!}/>:note.previews[index]&&<AnswerPreview data={note.previews[index]!}/>}</div>)}</div>)}
      </div>

      {notes.length>0&&focusMessage&&<small role="status">{focusMessage}</small>}
      {offered&&<button onClick={()=>{monitorSnapshot.current="";setActivity([]);setMonitor({role:offered.role,until:Date.now()+15*60000});setOffered(null);}}>15分間の見守りを開始</button>}
      {monitor&&<button onClick={()=>{setMonitor(null);setActivity(rows=>[...rows.slice(-5),"見守りを終了しました。"]);}}>見守りを終了</button>}
      {!!activity.length&&<div className="lux-activity" aria-live="polite">{activity.map((text,i)=><p key={i}>{text}</p>)}</div>}
      {controls?.context?.admin&&view?.ready&&!screen?.create&&<AdminMenu choose={chooseAdmin}
        disabled={!controls.allowed||cloudBusy||working||!!queueState.waiting||!!waiting}/>}
      <form className="lux-composer" onSubmit={event=>void submit(event)}>
        <input enterKeyHint="send" ref={prompt} aria-label="Luxnoraへの依頼" placeholder="質問や指示を入力" value={input} onChange={e=>setInput(e.target.value)} maxLength={320} autoComplete="off"/>
        <button type="submit" className="lux-send" aria-label="送信" disabled={!input.trim()}>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/></svg>
        </button>
      </form>
      </>}
    </section>
    <button ref={trigger} className="lux-trigger" aria-label={alert?visualProfile.name+"・"+severityLabel[alert.severity]:visualProfile.name} aria-expanded={open}  aria-controls="lux-panel" onClick={()=>changeOpen(!open)}>
      {alert&&<span className="lux-trigger-alert" aria-hidden="true">!</span>}
      <svg className="lux-monogram" aria-hidden="true" width="23" height="23" viewBox="0 0 24 24">
        <path d="M6.5 4 4 15.5Q3 20 8 20H19" fill="none" stroke="#1853bf" strokeWidth="4" strokeLinecap="round"/>
        <path d="M10.5 14.5Q15 14.5 17 10" fill="none" stroke="#309af4" strokeWidth="3.5" strokeLinecap="round"/>
        <circle cx="18.5" cy="4.5" r="2.4" fill="#309af4"/>
      </svg>Luxnora
    </button>
  </aside>;
}
