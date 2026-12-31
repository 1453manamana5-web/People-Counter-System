import {requestsView,changesActualTime} from "../../../shared/luxnoraNavigation.mjs";
import {adjustGraph,type GraphRange} from "./GraphRange";
import {adminOps,adminProposal,adminLabelCommand,type AdminOp} from "./adminCommands";
import {AdminMenu,AdminActions} from "./AdminMenu";
import {splitInstructions,explicitTool,targetTools,toolNames,type ToolRequest} from "./workspaceTools";
import {useLayoutEffect,type ReactNode,useEffect,useMemo,useRef,useState,type RefObject} from "react";
import {createPortal} from "react-dom";
import {luxnoraOrigin} from "../../../shared/luxnoraEndpoint";
import {counterAuth} from "../../../counter-app/src/firebaseConfig";
import type {Evidence,Target} from "./assistant";
import {describeScreen,items,timeAt,type Destination,type Pick,type ScreenView} from "./screen";

import {InsightView} from "./InsightView";
import type {Insight} from "./insights";
import type {Plan} from "./language";
import {actionLabel} from "./actionPolicy";
import {readOnlyLanguage} from "./actionLanguage";
import {eventTrashRequest,trashHint,operatorRequest,previousTarget} from "./operatorRequest";
import {localQuery} from "./localQueries";
import {createHistoryMemo} from "./session";
import {advice,modelDecision} from "./modelDecision";
import type {Choice} from "./ManagementReview";
import {semanticAction,managementLabel,type Managed,type ManagementAction} from "./semanticAction";
import {type Clarification} from "./intent";
import {requestFor,findingText,remoteNames,assignmentKey,type Controls,type Remote,type PlanRequest} from "./operations";
import {contextFor,type Turn} from "./chatHistory";
import {Review,type Proposal} from "./Review";

// Keep the Worker request values stable when changing the displayed mode names.
const modes={
  auto:{name:"Auto",title:"質問に合わせて自動選択"},
  luxnora:{name:"Core",title:"通常の質問や操作 · Gemma 4"},
  apeir:{name:"Pro",title:"複雑な分析や推論 · GPT-OSS 120B"},
} as const;
export type CloudModel = keyof typeof modes;
type Sharing={screen:boolean;history:boolean};
type Props = {
  workspace?:{threadChoices?:(op:"newChat"|"switchChat"|"deleteChat")=>Choice[];startSaving?:(question:string)=>void;finishSaving?:()=>void;outcome?:(text:string)=>void;inline?:(adminActions:ReactNode)=>ReactNode;dismissMenu?:()=>void;owner?:Turn;openTool:(request:ToolRequest,owner?:Turn)=>void;area:RefObject<HTMLTextAreaElement|null>;turns:Turn[];append:(turn:Turn)=>void;sharing:Sharing;setSharing:(next:Sharing)=>void};
  controls?:Controls;toolsOpen:boolean; toggleTools:()=>void;
  evidence:Evidence; screen:ScreenView; operator:string; model:CloudModel; onModelChange:(next:CloudModel)=>void; ready:boolean;
  focus:(target:Target)=>void; show:(next:boolean)=>void; open:boolean;
  prompt?:RefObject<HTMLInputElement|null>; busy:(value:boolean)=>void;
};
const selector="[data-lux-ask],[data-lux-focus]";
const failures:Record<number,string>={
  400:"質問や会話履歴の形式を確認できません。新しいチャットで試してください。",
  413:"送信内容が長すぎます。質問を短くするか、会話共有をオフにしてください。",
  503:"AIサービスが一時的に応答できません。時間をおいて再送してください。",
  403:"管理端末の承認を確認できません。接続状態と権限を確認してください。",
  429:"利用上限に達しました。時間をおいてから試してください。自動再送はしません。",
  502:"回答を読み取れませんでした。質問を短くして試してください。",
};

export function CloudChat({workspace,controls,toolsOpen,toggleTools,screen,evidence,operator,model,onModelChange,ready,focus,open,show,prompt,busy}:Props) {
  const [proposal,propose]=useState<Proposal|Managed|null>(null);
  const [source,setSource]=useState("");
  const [waiting,askSide]=useState<Clarification>();
  const [last,remember]=useState<{remote:Remote;key:string;at:number}>();
  const [local,setLocal]=useState("");
  const graphRange=useRef<GraphRange|undefined>(undefined);
  const charts=useRef(new WeakMap<Turn,Insight>());
  const recent=useRef<{plan:Plan;at:number}|undefined>(undefined);
  const [comparisonMemo]=useState(createHistoryMemo);
  const [health,showHealth]=useState(false);
  useEffect(()=>{if(!open||!ready){askSide(undefined);propose(null);setLocal("");showHealth(false);setQueue([]);setHold(false);}},[open,ready]);
  const [draft,setDraft]=useState("");
  const [collapsed,collapse]=useState(true);

  const [quickTurns,setTurns]=useState<Turn[]>([]);
  const turns=workspace?.turns??quickTurns;
  const [problem,setProblem]=useState("");
  const [online,setOnline]=useState(()=>typeof navigator==="undefined"||navigator.onLine!==false);
  const area=workspace?.area;
  useLayoutEffect(()=>{
    const el=area?.current;
    if(!el?.style)return;
    el.style.height="auto";
    el.style.height=el.scrollHeight+"px";
  },[area,draft,online,proposal]);
  const [queue,setQueue]=useState<string[]>([]);
  const [hold,setHold]=useState(false);
  const [pending,setPending]=useState("");
  useEffect(()=>{if(!open&&!pending)collapse(true);},[open]);
  const active=useRef<AbortController|null>(null);
  const log=useRef<HTMLDivElement>(null);
  const [picking,setPicking]=useState(false);
  const [choice,choose]=useState<Pick>();
  const [include,setInclude]=useState(workspace?.sharing.screen??true);
  const [shareHistory,setShareHistory]=useState(workspace?.sharing.history??true);
  const selected=choice??screen.selected;
  const snapshot=useMemo(()=>open&&include?describeScreen(evidence,{...screen,selected}):
    {label:"画面なし",lines:[] as string[],suggestion:"どんな操作を案内できる？"},[open,include,evidence,screen,selected]);
  const summary=snapshot.lines.slice(1).filter((line,i)=>i<4||
    line.startsWith("上記の差")||line.startsWith("前の時台")||line.startsWith("滞在人数　")||line.startsWith("予測区間")||
    (line.startsWith("時間帯別")&&selected?.at!=null)||
    (line.startsWith("入口　")&&selected?.item==="in")||
    (line.startsWith("出口　")&&selected?.item==="out"));
  const available=!!luxnoraOrigin&&ready&&online;
  const history=shareHistory?contextFor(turns):[];
  const screenText=include?snapshot.lines.join("\n"):"画面共有なし。現在の画面は不明。";
  const viewKey=[screen.page,screen.tab,screen.create,screen.selected?.item,screen.selected?.at,screen.direction].join("/");
  const live=useRef({viewKey,evidence,shareHistory,include,open,ready,catalog:controls?.catalog});
  live.current={viewKey,evidence,shareHistory,include,open,ready,catalog:controls?.catalog};
  useEffect(()=>{
    choose(undefined);setPicking(false);askSide(undefined);propose(null);
    active.current?.abort();
  },[viewKey]);
  useEffect(()=>{graphRange.current=undefined;},[evidence.scope,shareHistory,ready]);
  useEffect(()=>{if(!open)active.current?.abort();},[open]);
  useEffect(()=>{if(!shareHistory||!ready){remember(undefined);recent.current=undefined;comparisonMemo.clear();}},[shareHistory,ready,comparisonMemo]);
  useEffect(()=>{
    const update=()=>setOnline(navigator.onLine!==false);
    window.addEventListener("online",update);window.addEventListener("offline",update);
    return ()=>{window.removeEventListener("online",update);window.removeEventListener("offline",update);active.current?.abort();};
  },[]);
  useEffect(()=>{
    if(!online||!ready)active.current?.abort();
    if(!ready) {setTurns([]);setDraft("");setPicking(false);}
  },[online,ready]);
  useEffect(()=>{if(log.current)log.current.scrollTop=log.current.scrollHeight;},[turns,pending,open,problem,toolsOpen,local,proposal]);

  // While choosing, consume the underlying click so tapping a tile never runs its normal action.
  useEffect(()=>{
    if(!picking)return;
    if(open){setPicking(false);return;}
    const main=document.getElementById("cm-content");
    if(!main)return;
    main.classList.add("lx-picking");
    const done=()=>{setPicking(false);show(true);};
    const escape=(e:KeyboardEvent)=>{if(e.key==="Escape")done();};
    const click=(e:MouseEvent)=>{
      if(!(e.target instanceof Element))return;
      e.preventDefault();e.stopPropagation();
      const el=e.target.closest<HTMLElement>(selector);
      const key=el?.dataset.luxAsk??el?.dataset.luxFocus;
      if(!el||!key||!Object.hasOwn(items,key))return;
      const plot=e.target.closest<HTMLElement>("[data-lux-start]");
      const bounds=plot?.getBoundingClientRect();
      const at=plot&&bounds&&bounds.width&&e.detail>0 ?
        timeAt(Number(plot.dataset.luxStart),Number(plot.dataset.luxEnd),(e.clientX-bounds.left)/bounds.width)
        :Number(el.dataset.luxAt);
      choose({item:key as Pick["item"],at:at!=null&&Number.isFinite(at)?at:undefined,hourly:el.dataset.luxAt!=null});
      el.classList.add("lux-highlight");
      window.setTimeout(()=>el.classList.remove("lux-highlight"),2400);
      done();
    };
    main.addEventListener("click",click,true);window.addEventListener("keydown",escape);
    return ()=>{main.classList.remove("lx-picking");main.removeEventListener("click",click,true);window.removeEventListener("keydown",escape);};
  },[picking,open,show]);

  function append(turn:Turn,chart?:Insight){
    if(chart)charts.current.set(turn,chart);
    if(workspace)workspace.append(turn);
    else setTurns(prev=>[...prev.slice(-9),turn]);
  }
  function respond(question:string,text:string,label="回答",insight?:Insight){
    collapse(false);setDraft("");askSide(undefined);
    append({question,answer:text.slice(0,2400),label,model:"Luxnora",local:true},insight);
  }
  function openFeature(request:ToolRequest,question:string,answer?:string){
    if(!requestsView(question)){
      present({kind:"help",message:"どの対象をどうしたいですか？ まだ操作は行っていません。"},question);return;
    }
    askSide(undefined);setDraft("");collapse(false);
    const turn:Turn={question,answer:answer??toolNames[request.tool]+"を表示しました。",model:"Luxnora",label:"機能",local:true,tool:request.tool};
    if(workspace){
      append(turn);
      workspace.openTool(request,turn);
    }else if(controls?.openTool&&!screen.create){
      controls.openTool(request);
      if(!queue.length)show(false);
    }else respond(question,"編集中のイベントを保存するか、作成画面を閉じてください。");
  }
  function stopQueue(){
    setQueue([]);setHold(false);
  }
  function present(action:PlanRequest|Clarification|Proposal|Managed,origin:string){
    collapse(true);setDraft("");setSource(origin);askSide(undefined);
    if(toolsOpen&&!workspace)toggleTools();
    if(action.kind==="managed"&&action.action.op==="zoom"){
      const result=adjustGraph({...evidence,now:Date.now()},action.action,shareHistory?graphRange.current:undefined);
      graphRange.current=result.range;
      respond(origin,result.text,"滞在グラフ",result.chart);return;
    }
    if(action.kind==="visit"){
      if(!requestsView(origin)){respond(origin,"表示したい内容か、行いたい操作を教えてください。");setHold(true);return;}
      if(screen.create)respond(origin,"編集中のイベントを保存するか、作成画面を閉じてください。");
      else if(!screen.hasEvent&&action.target!=="settings"&&action.target!=="event")respond(origin,"先に開催日を選択してください。");
      else if(workspace)openFeature({tool:targetTools[action.target]},origin);
      else visit(action.target);
      return;
    }
    if(action.kind==="health"){
      const status=!screen.hasEvent?"開催日を選択してください。":screen.findings?.length?
        screen.findings.map(findingText).join("\n"):
        !evidence.current||evidence.config?.opened==null||evidence.config.closed!=null||evidence.config.paused?
        "計測状態か同期状況が未確認です。現在の異常の有無は判断できません。":"現在、検知した異常はありません。";
      respond(origin,status,"診断");showHealth(!!screen.findings?.length);return;
    }
    if(action.kind==="help"){respond(origin,action.message,"確認");setHold(true);return;}
    if(!controls||screen.create){respond(origin,"編集中の画面を閉じてから操作してください。");setHold(true);return;}
    if(action.kind==="choose"){
      if(workspace)respond(origin,"「"+remoteNames[action.action]+"」はどの受付端末が対象ですか？","対象の確認");
      askSide(action);return;
    }
    if(!online){respond(origin,"現在オフラインです。変更・送信はしていません。再接続後にもう一度依頼してください。","未実行");stopQueue();return;}
    if(action.kind==="managed"&&!controls.renderManagement){respond(origin,"管理アプリを更新してください。");stopQueue();return;}
    const label=action.kind==="managed"?managementLabel(action.action):actionLabel(action);
    if(workspace)append({question:origin,answer:label+"の確認が完了していません。最新の状態を確認してください。",label:"操作の依頼",model:"Luxnora",local:true});
    propose(action);
  }

  function advance(){
    if(!queue.length||!ready||!open||active.current||proposal||waiting||pending)return;
    const [next,...rest]=queue;
    setQueue(rest);setHold(false);
    void send(next);
  }
  useEffect(()=>{
    if(!queue.length||pending||problem||hold||proposal||waiting||!ready||!open)return;
    const timer=window.setTimeout(advance,180);
    return ()=>window.clearTimeout(timer);
  },[queue,pending,problem,hold,proposal,waiting,ready,open,viewKey]);
  async function send(part?:string){
    let question=part??draft.trim();
    if(!part&&queue.length&&!waiting)return;
    if(!question||!ready||!open||active.current||picking||proposal)return;
    setLocal("");setProblem("");showHealth(false);
    if(workspace&&toolsOpen)toggleTools();
    const now=Date.now();
    if(/(?:Bearer\s+|AIza[\w-]{20}|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|\b[\w-]{28,}\b)/i.test(question)){
      collapse(false);setProblem("メールアドレスや識別子らしき文字列を取り除いてください。");return;
    }
    if(!part&&!waiting){
      const label=adminLabelCommand(question);
      const trash=eventTrashRequest(question);
      if(label||trash==="confirm"){
        const direct=adminProposal(label??"trash",!!controls?.context?.admin);
        if(!direct){respond(question,"この操作は管理者のみ実行できます。");return;}
        workspace?.dismissMenu?.();
        present(direct,label?"管理者操作 · "+adminOps[label]:question);return;
      }
      if(!available&&trash==="clarify"){respond(question,trashHint);return;}
      const parts=splitInstructions(question);
      if(parts.length>6){collapse(false);setProblem("一度に送れる指示は6件までです。分けて送信してください。");return;}
      if(parts.length>1){
        append({question,answer:parts.length+"件の指示を順に確認します。",model:"Luxnora",label:"まとめて依頼",local:true});
        setQueue(parts.slice(1));setHold(false);question=parts[0];setDraft("");
      }
    }
    if(workspace?.inline&&!workspace.owner)workspace.dismissMenu?.();
    const previous=shareHistory&&last?previousTarget(last,now,assignmentKey(evidence,last.remote)):undefined;
    const reference=shareHistory&&recent.current&&now>=recent.current.at&&now-recent.current.at<300000?recent.current:undefined;
    const prior=reference?.plan;
    const ledgerReference=prior&&!["stations","sync"].includes(prior.chart??"")&&
      ["entries","exits","occupancy","graph","briefing","crowd"].includes(prior.intent);
    if(!waiting&&changesActualTime(question)){
      present({kind:"help",message:"開場・閉場の実績日時は開催操作で記録され、後から変更できません。予定時刻は変更していません。"},question);return;
    }
    const comparisonExport=/比較|年度|前年|去年|昨年/.test(question)&&/CSV|平均|出力|書き出/i.test(question);
    // Do not let a generic chart, file or approval match consume a more
    // specific request before the semantic planner can see its arguments.
    const graphChange=/(?:グラフ|推移|チャート)/.test(question)&&/拡大|縮小|ズーム|範囲|全時間/.test(question);
    const needsPlanner=!waiting&&(comparisonExport||graphChange||/再承認|競合|判定線|検出エリア/.test(question));
    const instruction=needsPlanner?undefined:operatorRequest(question,evidence,{now,selected:include?selected:undefined,
      waiting:waiting?.action,previous,period:ledgerReference?prior?.period:undefined,metric:prior?.intent,asOf:ledgerReference?reference?.at:undefined});
    if(instruction?.kind==="cancel"){
      stopQueue();askSide(undefined);remember(undefined);recent.current=undefined;
      respond(question,"未実行の依頼を取り消しました。","取り消し");return;
    }
    if(!available&&instruction?.kind==="tool"){openFeature(instruction.request,question);return;}
    // Only an explicit operator request for a non-identifying download may run
    // immediately. Raw records and backups are always reviewed before saving.
    if(instruction?.kind==="file"&&["png","csv"].includes(instruction.format)&&controls?.exportFile&&online&&!screen.create){
      const controller=new AbortController();
      active.current=controller;setPending(question);busy(true);setDraft("");
      try{
        const result=await controls.exportFile(instruction,controller.signal);
        if(controller.signal.aborted)return;
        respond(question,result.text,result.ok?"出力結果":"未出力");
        if(!result.ok)setHold(true);
      }catch{respond(question,"ファイルを出力できませんでした。保存先と記録を確認してください。","未出力");setHold(true);}
      finally{active.current=null;setPending("");busy(false);}
      return;
    }
    // Keep precise local proposals (including private names and record filters).
    // A partial match, a help message or a screen shortcut must never preempt
    // the semantic planner when an operation is available.
    if(instruction&&instruction.kind!=="tool"&&(!available||waiting||
       instruction.kind!=="help")){
      const prompt=waiting&&instruction.kind==="remote"?source+" → "+question:question;
      present(instruction,prompt.slice(0,500));return;
    }
    const action=requestFor(question,now,include?selected:undefined);
    if(!needsPlanner&&action&&(action.kind==="health"||action.kind==="visit")){present(action,question);return;}
    if(!needsPlanner&&/昨年|去年|前年/.test(question)&&!/比較画面|画面を開|使い方|設定方法/.test(question)){
      if(!online){respond(question,"年度比較はオンラインで確定記録を取得する必要があります。","未取得");setHold(true);return;}
      const controller=new AbortController();
      active.current=controller;setPending(question);busy(true);setDraft("");
      try{
        const [{comparePreviousYear},{readComparisonDays}]=await Promise.all([import("./comparisonQuery"),import("../counterComparisonData")]);
        if(controller.signal.aborted)return;
        const result=await comparePreviousYear({text:question,prior,now,scope:()=>live.current,signal:controller.signal,
          memo:shareHistory?comparisonMemo:undefined,
          read:async(day,range,signal)=>(await readComparisonDays([day],signal,range))[0]});
        if(controller.signal.aborted||!live.current.ready||!live.current.open)return;
        if(shareHistory)recent.current=result.plan?{at:now,plan:result.plan}:undefined;
        append({question,answer:result.text,model:"Luxnora",local:true,label:"年度比較"});
        collapse(false);askSide(undefined);
      }catch{
        if(!controller.signal.aborted)respond(question,"比較に必要な確定記録を取得できませんでした。通信状態と対象日を確認してください。","未取得");
        setHold(true);
      }finally{active.current=null;setPending("");busy(false);}
      return;
    }
    const localResult=needsPlanner?undefined:localQuery(question,{...evidence,now},{...screen,selected:include?selected:undefined},prior);
    function answerLocally(result:NonNullable<typeof localResult>){
      if(shareHistory)recent.current=result.plan?{at:now,plan:result.plan}:undefined;
      if(result.insight?.kind==="occupancy"&&evidence.config?.opened!=null){
        const from=result.insight.points[0]?.at,to=result.insight.points.at(-1)?.at;
        if(from!=null&&to!=null)graphRange.current={scope:evidence.scope,opened:evidence.config.opened,from,to};
      }
      if(result.open&&result.autoOpen){
        openFeature(result.open,question,result.text);
      }else{
        append({question,answer:result.text.slice(0,2400),model:"Luxnora",local:true,label:result.insight?"分析結果":"確認結果"},result.insight);
        collapse(false);setDraft("");askSide(undefined);
      }
      return;
    }
    // Only unambiguous numeric lookups bypass inference. Broad matches like
    // "入口" can describe either a question or an instruction.
    const lookup=/何人|何名|何台|何件|何回|何時|何分|いくつ|混雑状況|準備状況/.test(question)||
      /(?:人数|入場者数|退場者数|集計|滞在|入場|退場)(?:は|って)?[?？]?$/.test(question);
    if(localResult&&(!available||!comparisonExport&&!/印刷|PDF/i.test(question)&&(lookup||localResult.insight))){
      answerLocally(localResult);return;
    }
    const feature=explicitTool(question);
    if(feature&&(!available||feature.tool==="menu")&&!feature.operation&&!feature.schedule&&(!readOnlyLanguage(question)||feature.tool==="menu")){
      if(feature.tool==="menu"&&!workspace)respond(question,"開催日の切替・運営、イベントの作成・削除・復元、端末や権限の管理、記録の修正、集計・出力、設定変更を依頼できます。変更前には対象と内容を確認します。");
      else openFeature(feature,question);
      return;
    }
    if(waiting){
      collapse(false);
      setProblem("入口・出口・両方のいずれかを指定するか、「キャンセル」と入力してください。");return;
    }
    if(!available){
      respond(question,!online?"オフラインです。取得済みの人数や端末状態を確認できます。":"クラウド未接続です。人数の集計や明確な操作依頼はこの端末内で処理できます。");
      setHold(true);return;
    }
    collapse(false);
    function failed(message:string){
      if(!workspace){setProblem(message);return;}
      append({question,answer:message,label:"未完了",model:"Luxnora",local:true});
      setHold(true);
    }
    workspace?.startSaving?.(question);
    const user=counterAuth("manager").currentUser;
    if(!user?.isAnonymous||user.uid!==operator){failed(failures[403]);workspace?.finishSaving?.();return;}
    const controller=new AbortController();
    askSide(undefined);
    active.current=controller;setPending(question);busy(true);setProblem("");
    let timedOut=false;
    const timer=window.setTimeout(()=>{timedOut=true;controller.abort();},45000);
    try {
      const token=await user.getIdToken();
      if(controller.signal.aborted)throw Error();
      if(counterAuth("manager").currentUser?.uid!==operator){failed(failures[403]);return;}
      const response=await fetch(luxnoraOrigin+"/ask",{
        method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},
        body:JSON.stringify({model,protocol:"actions-v2",question,screen:screenText.slice(0,2600),history}),credentials:"omit",redirect:"error",
        cache:"no-store",signal:controller.signal,
      });
      if(!response.ok){
        const stage=response.status===503?(await response.json().catch(()=>null))?.stage:null;
        if(stage==="manager")failed("管理端末の権限確認サービスに接続できません。時間をおいて再送してください。");
        else if(stage==="limit")failed("利用回数を確認できません。時間をおいて再送してください。");
        else failed(failures[response.status]??"クラウドが応答できません（HTTP "+response.status+"）。時間をおいて試してください。");
        return;
      }
      const result=await response.json().catch(()=>null);
      if(controller.signal.aborted)throw Error();
      if(counterAuth("manager").currentUser?.uid!==operator){failed(failures[403]);return;}
      if(typeof result?.answer!=="string"||!result.answer.trim()){failed(failures[502]);return;}
      const current=live.current;
      if(!current.open||current.viewKey!==viewKey||current.shareHistory!==shareHistory||current.include!==include)return;
      const confirmedSide=previous&&last&&assignmentKey(current.evidence,last.remote)===last.key?previous:undefined;
      const context={now,day:evidence.day?.date,mode:evidence.mode,selected:include?selected:undefined,previous:confirmedSide};
      // Old Workers may still answer using the narrower v1 schema during rollout.
      const intent=/^\s*\{\s*"intent"\s*:/.test(result.answer)?
        modelDecision(result.answer,question,context,!!workspace):semanticAction(result.answer,question,evidence,context);
      if(!current.ready)return;
      if(intent){
        const stale=current.evidence.day?.version!==evidence.day?.version||current.evidence.scope!==evidence.scope||
          current.evidence.name!==evidence.name||current.evidence.venue!==evidence.venue||
          intent.kind==="remote"&&assignmentKey(current.evidence,intent)!==assignmentKey(evidence,intent);
        if(stale)present({kind:"help",message:"開催状態または対象が変わりました。変更・送信はしていません。"},question);
        else if(intent.kind==="tool")openFeature(intent.request,question);
        else present(intent,question);
        return;
      }
      if(localResult){answerLocally(localResult);return;}
      const turn={question,answer:advice(result.answer),label:include?snapshot.label:"画面なし",
        model:result.model==="apeir"?modes.apeir.name:modes.luxnora.name};
      append(turn);
      setDraft("");
    }catch{
      failed(timedOut?"45秒以内に回答が届きませんでした。時間をおいて再送してください。":navigator.onLine===false?"オフラインです。接続が戻ってから再送してください。":controller.signal.aborted?"回答の待機を中止しました。":"接続できません。ネットワークとクラウド設定を確認してください。");
    }finally{workspace?.finishSaving?.();clearTimeout(timer);active.current=null;setPending("");busy(false);}
  }
  const modelPicker=<div role="group" aria-label="AIモデル" style={{display:"flex",alignItems:"center",flexShrink:0,gap:0}}>
    <label style={{position:"relative",display:"flex",alignItems:"center",margin:0}}>
      <select aria-label="AIモデルを選択" title={modes[model].title} value={model} disabled={!!pending}
        onChange={e=>onModelChange(e.currentTarget.value as CloudModel)}
        style={{appearance:"none",WebkitAppearance:"none",width:"auto",height:44,padding:"0 22px 0 6px",border:0,
          background:"transparent",color:"inherit",fontSize:16,fontWeight:600,cursor:"pointer"}}>
        {Object.entries(modes).map(([id,mode])=><option key={id} value={id} title={mode.title}>{mode.name}</option>)}
      </select>
      <svg aria-hidden="true" style={{position:"absolute",right:4,pointerEvents:"none"}} width="14" height="14" viewBox="0 0 16 16">
        <path d="M3 6l5 5 5-5" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round"/>
      </svg>
    </label>
    <button type="button" aria-label={workspace?"送信設定":"画面選択・送信設定・従来の操作"} aria-expanded={toolsOpen}
      disabled={!!pending} onMouseDown={e=>e.preventDefault()} onClick={toggleTools}
      style={{width:44,height:44,padding:0,background:toolsOpen?"#787aff33":"transparent",color:"inherit",fontSize:20}}>⋯</button>
  </div>;
  function visit(target:Destination,owner?:Turn){
    if(workspace)workspace.openTool({tool:targetTools[target]},owner);
    else {focus(target);show(false);}
  }
  function chatChoices(action:ManagementAction):Choice[]|undefined{
    const one=(label:string,apply:()=>void):Choice[]=>[{key:action.op+label,label,match:true,run:async()=>{
      apply();return {ok:true,text:label+"に変更しました。"};
    }}];
    switch(action.op){
      case "chatModel":{
        const next=action.model==="auto"?"auto":action.model==="core"?"luxnora":"apeir";
        return one("AIモデルを"+modes[next].name,()=>onModelChange(next));
      }
      case "shareScreen":case "shareHistory":{
        const screen=action.op==="shareScreen";
        return one((screen?"今の画面情報":"直近の会話")+"の送信を"+(action.enabled?"オン":"オフ"),()=>{
          const next={screen:screen?action.enabled:include,history:screen?shareHistory:action.enabled};
          setInclude(next.screen);setShareHistory(next.history);workspace?.setSharing(next);
          if(!next.history){remember(undefined);recent.current=undefined;comparisonMemo.clear();}
        });
      }
      case "newChat":case "switchChat":case "deleteChat":
        if(workspace)return workspace.threadChoices?.(action.op);
        if(action.op==="switchChat")return [];
        return [{key:action.op,label:"この端末で現在開いている会話を消去します。",match:true,run:async()=>{
          setTurns([]);remember(undefined);askSide(undefined);recent.current=undefined;comparisonMemo.clear();
          return {ok:true,text:"会話を消去しました。"};
        }}];
    }
  }
  const review=proposal?.kind==="managed"?controls?.renderManagement?.({
    action:proposal.action,source,busy,chatChoices:chatChoices(proposal.action),finish:result=>{
      if(!result.ok)stopQueue();
      workspace?.outcome?.(result.text);propose(null);
      if(!workspace){
        if(result.ok&&(proposal.action.op==="deleteChat"||proposal.action.op==="newChat"))setLocal(result.text);
        else respond(source,result.text,"操作結果");
      }
    },
  }):proposal&&controls?<Review proposal={proposal} source={workspace?undefined:source} controls={controls} evidence={evidence} busy={busy}
      cancel={()=>{stopQueue();workspace?.outcome?.("取り消しました。");propose(null);if(!workspace)setLocal("取り消しました。");}}
      complete={(text,sent,ok,actual)=>{
        const action=actual??proposal;
        if(action.kind==="remote")remember(sent&&ok&&shareHistory?
          {remote:action,key:assignmentKey(evidence,action),at:Date.now()}:undefined);
        if(!ok)setHold(true);
        workspace?.outcome?.(text);
        propose(null);
        if(!workspace)respond(source,text,"操作結果");
      }}/>:null;
  const feedback=<>
    {waiting&&<div className="lx-local" role="group" aria-label="対象を選択">
      「{remoteNames[waiting.action]}」の対象はどちらですか？
      {(["in","out","all"] as const).map(side=><button type="button" key={side}
        onClick={()=>present({kind:"remote",action:waiting.action,side},source)}>
        {side==="in"?"入口":side==="out"?"出口":"入口と出口の両方"} ›</button>)}
      <button type="button" onClick={()=>{askSide(undefined);setProblem("");stopQueue();}}>キャンセル</button>
    </div>}
    {health&&<div className="lx-local" role="status">
      {!screen.hasEvent?"開催日を選択してください。":screen.findings?.length?screen.findings.map((f,i)=>
        <button type="button" key={i} disabled={screen.create} onClick={()=>visit(f.target)}>{findingText(f)} ›</button>):
        !evidence.current||evidence.config?.opened==null||evidence.config.closed!=null||evidence.config.paused?
        "計測状態か同期状況が未確認です。現在の異常の有無は判断できません。":"現在、検知した異常はありません。"}
    </div>}
    {local&&<div role="status" className="lx-local">{local}</div>}
  </>;
  const showAdmin=controls?.context?.admin&&ready&&!screen.create&&!proposal;
  const adminDisabled=!online||!controls?.allowed||!!pending||!!waiting||!!queue.length;
  function chooseAdmin(op:AdminOp){
    const action=adminProposal(op,!!controls?.context?.admin);
    if(!showAdmin||!action||adminDisabled||active.current)return;
    setProblem("");setLocal("");showHealth(false);
    workspace?.dismissMenu?.();
    if(workspace&&toolsOpen)toggleTools();
    present(action,"管理者操作 · "+adminOps[op]);
    setDraft(draft);
  }
  const adminMenu=showAdmin&&<AdminMenu disabled={adminDisabled} choose={chooseAdmin}/>;
  const inline=workspace?.inline?.(showAdmin&&<AdminActions disabled={adminDisabled} choose={chooseAdmin}/>);
  const messages=<>
      {turns.map((row,i)=>pending&&i===turns.length-1&&row.local&&row.label==="未完了"?null:<div className="lux-turn" key={i}>
        <p className="lux-question">{row.question}</p>
        {!(workspace&&proposal&&row.label==="操作の依頼"&&i===turns.length-1)&&<>
          <small>{row.model}{!workspace||row.local?" · "+row.label:""}</small><p className="lux-response" role={row.local&&row.label==="未完了"&&i===turns.length-1?"alert":undefined}>{row.answer}</p>
        </>}
        {charts.current.has(row)&&<InsightView insight={charts.current.get(row)!}/>}
        {workspace&&row.local&&row.label==="未完了"&&<button type="button" disabled={!!pending||!!proposal||!!queue.length} onClick={()=>{setDraft(row.question);workspace.area.current?.focus();}}>入力欄に戻す</button>}
        {workspace&&workspace.owner===row&&inline}
      </div>)}
      {pending&&<div role="status"><p className="lux-question">{pending}</p>回答を作成中…</div>}
      {problem&&<p role="alert">{problem}</p>}
  </>;
  const privacy=<>
    {toolsOpen&&<details className="lx-privacy" open={workspace?true:undefined}>
      <summary>送信内容を確認 · {include?"画面情報あり":"画面情報なし"}{history.length?" · 会話"+history.length+"件":""}</summary>
      <label><input type="checkbox" checked={include} disabled={!!pending} onChange={e=>{setInclude(e.target.checked);workspace?.setSharing({screen:e.target.checked,history:shareHistory});}}/> 今の画面情報</label>
      {include&&<p>{screenText}</p>}
      <label><input type="checkbox" checked={shareHistory} disabled={!!pending} onChange={e=>{setShareHistory(e.target.checked);workspace?.setSharing({screen:include,history:e.target.checked});}}/> 直近の会話（最大2往復）</label>
      {history.map((t,i)=><p key={i}>{t.label}　{t.question}{"\n"}{t.answer}</p>)}
      <p>人数の集計や定型の依頼は端末で処理し、それ以外はAIが目的と操作を読み取ります。変更・送信の前に対象を確認できます。</p>
      <p>AIへの質問と選択した情報をCloudflareに送ります。個人情報は書かないでください。映像や画面画像は送りません。</p>

      {shareHistory&&last&&<p>直前に指示を送った側を端末内で最大5分間参照します。</p>}
      {!workspace&&(!!turns.length||!!last||!!waiting)&&<button disabled={!!pending} onClick={()=>{setTurns([]);remember(undefined);askSide(undefined);recent.current=undefined;comparisonMemo.clear();}}>会話を消去</button>}
    </details>}
  </>;
  const composer=<>
    {!ready?<small role="status">管理端末の権限を確認中です。</small>:
    <form className="lux-composer" style={{display:"flex",alignItems:"center",gap:4,flexWrap:"nowrap"}} onSubmit={e=>{e.preventDefault();void send();}}>
      {!workspace&&modelPicker}
      {workspace?<textarea rows={1} maxLength={500} aria-label="Luxnora にメッセージ" placeholder={waiting?"対象を入力":"何でも聞いてください"}
        ref={workspace.area} value={draft} readOnly={!!pending||!!queue.length&&!waiting} onChange={e=>setDraft(e.target.value)}
        onKeyDown={e=>{
          if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229&&matchMedia("(pointer:fine)").matches){
            e.preventDefault();void send();
          }
        }}/>:<input style={{flex:"1 1 auto",minWidth:0,width:0}} enterKeyHint="send" ref={prompt} aria-label="質問や操作を入力" placeholder={waiting?"対象を入力":"質問や操作を入力"} maxLength={500}
        readOnly={!!pending||!!queue.length&&!waiting} autoComplete="off" value={draft} onChange={e=>setDraft(e.target.value)}/>}
      {pending?<button type="button" onClick={()=>active.current?.abort()} aria-label="回答を停止">{workspace?<svg aria-hidden="true" width="14" height="14"><rect width="14" height="14" rx="3" fill="currentColor"/></svg>:"中止"}</button>:
        <button className="lux-send" type="submit" disabled={!draft.trim()||!!queue.length&&!waiting} aria-label="依頼を送信"><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/></svg></button>}
    </form>}
  </>;
  const queueBar=!!queue.length&&<div className="lx-queue">
        <span role="status">残り{queue.length}件 · 次は「{queue[0]}」</span>
        {(hold||problem)&&!pending&&!proposal&&!waiting&&<button type="button" disabled={!ready} onClick={advance}>次へ</button>}
        <button type="button" onClick={stopQueue}>残りを中止</button>
      </div>;
  const connection=ready&&!available&&<small className="lx-offline" role="status">{online?"クラウド未接続 · 端末内で対応します":"オフライン · 取得済みの記録のみ確認できます"}</small>;
  if(workspace){
    const empty=!workspace.inline&&!turns.length&&!pending&&!problem&&!waiting&&!proposal&&!local&&!health;
    return <div className="lx-room" data-empty={empty||undefined}>
      <div className="lx-thread-log" ref={log} aria-live="polite">
        {empty?<div className="lx-greeting">
          <svg aria-hidden="true" viewBox="0 0 24 24" width="44" height="44" fill="none" strokeLinecap="round">
            <path d="M6.5 4 4 15.5Q3 20 8 20H19" stroke="#1853bf" strokeWidth="4"/>
            <path d="M10.5 14.5Q15 14.5 17 10" stroke="#309af4" strokeWidth="3.5"/>
            <circle cx="18.5" cy="4.5" r="2.4" fill="#309af4"/>
          </svg>
          <h2>何をお手伝いしましょうか？</h2>
        </div>:<>{messages}{!workspace.owner&&inline}{review??feedback}</>}
      </div>
      {queueBar}{connection}
      {!review&&<div className="lx-writing">
        {toolsOpen&&<div className="lx-options">{privacy}</div>}
        {adminMenu}<div className="lx-entry">{composer}
          <button type="button" className="lx-add-tool" aria-label="すべての機能" title="すべての機能" disabled={!!pending} onClick={()=>workspace.openTool({tool:"menu"})}>
            <svg width="20" height="20" aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M4 12h16M12 4v16"/></svg>
          </button>{modelPicker}
        </div>
      </div>}
    </div>;
  }
  return <>
    {picking&&createPortal(<div className="lx-hint" role="status">青紫の枠から選択
      <button onClick={()=>{setPicking(false);show(true);}}>キャンセル</button></div>,document.body)}
    {queueBar}{connection}
    {review??<>
    {feedback}{adminMenu}
    {toolsOpen&&<div className="lx-context">
      <strong>{include?snapshot.label:"画面を共有しない"}</strong>
      {choice&&<button onClick={()=>choose(undefined)}>解除</button>}
      {!!screen.findings?.length&&<button type="button" disabled={!!pending} onClick={()=>{showHealth(true);toggleTools();}}>要確認 {screen.findings.length}件</button>}
      {include&&!screen.create&&screen.hasEvent&&["home","analysis","stations","event","records"].includes(screen.page)&&
        !(screen.page==="stations"&&screen.tab!==0)&&!(screen.page==="analysis"&&screen.tab===3)&&
        <button disabled={!!pending} onClick={()=>{setProblem("");setPicking(true);show(false);}}>画面から選ぶ</button>}
    </div>}
    {(toolsOpen||pending||(!collapsed&&(turns.length>0||problem)))&&<div ref={log} className="lux-answers lx-log" aria-live="polite">
      {toolsOpen&&include&&selected&&<p className="lx-summary">{summary.join("\n")}</p>}
      {!turns.length&&!pending&&<>
        {include&&!available&&!selected&&<p className="lx-summary">{summary.join("\n")}</p>}
        {available&&<button className="lx-suggest" onClick={()=>{setDraft(include?snapshot.suggestion:"どんな操作を案内できる？");prompt?.current?.focus();}}>
          {include?snapshot.suggestion:"どんな操作を案内できる？"}</button>}
      </>}
      {toolsOpen&&ready&&!pending&&!selected&&!screen.create&&<div className="lx-examples">
        {["異常は？","入口の計測を一時停止して","明日の9時から15時まで文化祭を作って"].map(q=>
          <button key={q} onClick={()=>{setDraft(q);toggleTools();prompt?.current?.focus();}}>{q}</button>)}
      </div>}
      {messages}
    </div>}
    {privacy}
    {composer}
    </>}
  </>;
}
