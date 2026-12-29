import {splitInstructions,explicitTool,remoteShortcut,reportFor,targetTools,toolNames,type ToolRequest} from "./workspaceTools";
import {useLayoutEffect,type ReactNode,useEffect,useMemo,useRef,useState,type RefObject} from "react";
import {createPortal} from "react-dom";
import {luxnoraOrigin} from "../../../shared/luxnoraEndpoint";
import {counterAuth} from "../../../counter-app/src/firebaseConfig";
import type {Evidence,Target} from "./assistant";
import {describeScreen,destinations,items,safeTarget,timeAt,type Destination,type Pick,type ScreenView} from "./screen";

import {intentInput,parseIntent,caution,type Clarification} from "./intent";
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
  workspace?:{startSaving?:(question:string)=>void;finishSaving?:()=>void;outcome?:(text:string)=>void;inline?:ReactNode;dismissMenu?:()=>void;owner?:Turn;openTool:(request:ToolRequest,owner?:Turn)=>void;area:RefObject<HTMLTextAreaElement|null>;turns:Turn[];append:(turn:Turn)=>void;sharing:Sharing;setSharing:(next:Sharing)=>void};
  controls?:Controls;toolsOpen:boolean; toggleTools:()=>void;
  evidence:Evidence; screen:ScreenView; operator:string; model:CloudModel; onModelChange:(next:CloudModel)=>void; ready:boolean;
  focus:(target:Target)=>void; show:(next:boolean)=>void; open:boolean;
  prompt?:RefObject<HTMLInputElement|null>; busy:(value:boolean)=>void;
};
const selector="[data-lux-ask],[data-lux-focus]";
const failures:Record<number,string>={
  403:"管理端末の承認を確認できません。接続状態と権限を確認してください。",
  429:"利用上限に達しました。時間をおいてから試してください。自動再送はしません。",
  502:"回答を読み取れませんでした。質問を短くして試してください。",
};

export function CloudChat({workspace,controls,toolsOpen,toggleTools,screen,evidence,operator,model,onModelChange,ready,focus,open,show,prompt,busy}:Props) {
  const [proposal,propose]=useState<Proposal|null>(null);
  const [source,setSource]=useState("");
  const [waiting,askSide]=useState<Clarification>();
  const [last,remember]=useState<{remote:Remote;key:string;at:number}>();
  const [local,setLocal]=useState("");
  const [health,showHealth]=useState(false);
  useEffect(()=>{if(!open||!ready){askSide(undefined);propose(null);setLocal("");showHealth(false);}},[open,ready]);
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
  const snapshot=useMemo(()=>describeScreen(evidence,{...screen,selected}),[evidence,screen,selected]);
  const summary=snapshot.lines.slice(1).filter((line,i)=>i<4||
    line.startsWith("上記の差")||line.startsWith("前の時台")||line.startsWith("滞在人数　")||line.startsWith("予測区間")||
    (line.startsWith("時間帯別")&&selected?.at!=null)||
    (line.startsWith("入口　")&&selected?.item==="in")||
    (line.startsWith("出口　")&&selected?.item==="out"));
  const available=!!luxnoraOrigin&&ready&&online;
  const history=shareHistory?contextFor(turns):[];
  const screenText=include?snapshot.lines.join("\n"):"画面共有なし。現在の画面は不明。";
  const viewKey=[screen.page,screen.tab,screen.create,screen.selected?.item,screen.selected?.at,screen.direction].join("/");
  const live=useRef({viewKey,evidence,shareHistory,include,open});
  live.current={viewKey,evidence,shareHistory,include,open};
  useEffect(()=>{
    choose(undefined);setPicking(false);askSide(undefined);propose(null);
    active.current?.abort();
  },[viewKey]);
  useEffect(()=>{if(!open)active.current?.abort();},[open]);
  useEffect(()=>{if(!shareHistory||!ready)remember(undefined);},[shareHistory,ready]);
  useEffect(()=>{
    const update=()=>setOnline(navigator.onLine!==false);
    window.addEventListener("online",update);window.addEventListener("offline",update);
    return ()=>{window.removeEventListener("online",update);window.removeEventListener("offline",update);active.current?.abort();};
  },[]);
  useEffect(()=>{
    if(!available) active.current?.abort();
    if(!ready) {setTurns([]);setDraft("");setPicking(false);}
  },[available,ready]);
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

  function openFeature(request:ToolRequest,question:string){
    if(!workspace)return;
    askSide(undefined);setDraft("");collapse(false);
    const turn:Turn={question,answer:toolNames[request.tool]+"を表示しました。",model:"Luxnora",label:"機能",local:true,tool:request.tool};
    workspace.append(turn);
    if(request.operation||request.schedule)setHold(true);
    workspace.openTool(request,turn);
  }
  function present(action:PlanRequest|Clarification,origin=""){
    collapse(true);setDraft("");setSource(origin);askSide(undefined);
    if(toolsOpen&&!workspace)toggleTools();
    if(workspace&&action.kind==="visit"){
      openFeature({tool:targetTools[action.target]},origin||draft.trim());return;
    }
    if(workspace){
      const answer=action.kind==="choose"?"操作する端末の選択待ちです。":action.kind==="health"?(!screen.hasEvent?"開催日が未選択です。":
        screen.findings?.length?"要確認の項目が"+screen.findings.length+"件あります。":
        !evidence.current||evidence.config?.opened==null||evidence.config.closed!=null||evidence.config.paused?
        "計測状態か同期状況が未確認です。":"検知した異常はありません。"):
        action.kind==="visit"?destinations[action.target]+"への移動":action.kind==="help"?action.message:
        action.kind==="event"?"イベントの作成案を表示しました。":remoteNames[action.action]+"の確認画面を表示しました。";
      workspace.append({question:origin||draft.trim(),answer,label:"操作の依頼",model:"Luxnora",local:true});
    }
    if(action.kind==="visit"){
      if(screen.create)setLocal("編集中のイベントを保存するか、作成画面を閉じてください。");
      else if(!screen.hasEvent&&action.target!=="settings")setLocal("先に開催日を選択してください。");
      else visit(action.target);
    }else if(action.kind==="health")showHealth(true);
    else if(action.kind==="help")setLocal(action.message);
    else if(!controls||screen.create)setLocal("編集中の画面を閉じてから操作してください。");
    else if(action.kind==="choose")askSide(action);
    else propose(action);
  }

  function advance(){
    if(!queue.length||!available||active.current||proposal||waiting||pending)return;
    const [next,...rest]=queue;
    setQueue(rest);setHold(false);
    void send(next);
  }
  useEffect(()=>{
    if(!queue.length||pending||problem||hold||proposal||waiting||!available)return;
    const timer=window.setTimeout(advance,180);
    return ()=>window.clearTimeout(timer);
  },[queue,pending,problem,hold,proposal,waiting,available]);
  async function send(part?:string){
    let question=part??draft.trim();
    if(!part&&queue.length&&!waiting)return;
    if(!question||!available||active.current||picking||proposal)return;
    setLocal("");setProblem("");showHealth(false);
    if(workspace&&toolsOpen)toggleTools();
    const now=Date.now();
    if(/(?:Bearer\s+|AIza[\w-]{20}|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|\b[\w-]{28,}\b)/i.test(question)){
      collapse(false);setProblem("メールアドレスや識別子らしき文字列を取り除いてください。");return;
    }
    if(workspace&&!part&&!waiting){
      const parts=splitInstructions(question);
      if(parts.length>6){setProblem("一度に送れる指示は6件までです。分けて送信してください。");return;}
      if(parts.length>1){
        workspace.append({question,answer:parts.length+"件の指示を受け付けました。",model:"Luxnora",label:"まとめて依頼",local:true});
        setQueue(parts.slice(1));setHold(false);question=parts[0];setDraft("");
      }
    }
    if(workspace?.inline&&!workspace.owner)workspace.dismissMenu?.();
    const feature=workspace?explicitTool(question):undefined;
    if(feature){
      openFeature(feature,question);return;
    }
    const action=(workspace?remoteShortcut(question):undefined)??requestFor(question,now,include?selected:undefined);
    // Keep familiar shortcuts local. Pass free-form event descriptions to the model
    // even when the shortcut parser could guess part of the draft.
    const simpleEvent=/^(今日|明日|明後日)の?\d{1,2}時から\d{1,2}時まで(文化祭|学園祭|体育祭)(のイベント)?を作って[。!]*$/.test(question.normalize("NFKC"));
    if(action&&action.kind!=="help"&&(action.kind!=="event"||simpleEvent)&&!caution(question)){
      present(action,question);return;
    }
    collapse(false);
    workspace?.startSaving?.(question);
    const user=counterAuth("manager").currentUser;
    if(!user?.isAnonymous||user.uid!==operator){workspace?.finishSaving?.();setProblem(failures[403]);return;}
    const controller=new AbortController();
    const context=shareHistory?waiting:undefined;
    askSide(undefined);
    active.current=controller;setPending(question);busy(true);setProblem("");
    let timedOut=false;
    const timer=window.setTimeout(()=>{timedOut=true;controller.abort();},45000);
    try {
      const token=await user.getIdToken();
      if(controller.signal.aborted || counterAuth("manager").currentUser?.uid!==operator)throw Error();
      const response=await fetch(luxnoraOrigin+"/ask",{
        method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},
        body:JSON.stringify({model,...intentInput(question,screenText,now,context,!!workspace),history}),credentials:"omit",redirect:"error",
        cache:"no-store",signal:controller.signal,
      });
      if(!response.ok){setProblem(failures[response.status]??"クラウドが応答できません。時間をおいて試してください。");return;}
      const result=await response.json();
      if(typeof result?.answer!=="string"||!result.answer.trim())throw Error();
      if(controller.signal.aborted||counterAuth("manager").currentUser?.uid!==operator)return;
      const current=live.current;
      if(!current.open||current.viewKey!==viewKey||current.shareHistory!==shareHistory||current.include!==include)return;
      const previous=shareHistory&&last&&Date.now()-last.at<300000&&
        assignmentKey(current.evidence,last.remote)===last.key?last.remote.side:undefined;
      const intent=parseIntent(result.answer,question,now,include?selected:undefined,previous,!!workspace);
      if(intent?.kind==="tool"){openFeature(intent.request.tool==="report"?reportFor(question):intent.request,question);return;}
      if(workspace&&intent?.kind==="visit"){openFeature({tool:targetTools[intent.target]},question);return;}
      if(intent&&intent.kind!=="visit"){
        present(intent,question);return;
      }
      const turn={question,answer:intent?.kind==="visit"?destinations[intent.target]+"を表示できます。":result.answer.slice(0,2400),label:include?snapshot.label:"画面なし",
        target:intent?.kind==="visit"?intent.target:safeTarget(result.target),model:result.model==="apeir"?modes.apeir.name:modes.luxnora.name};
      if(workspace)workspace.append(turn);
      else setTurns(prev=>[...prev.slice(-9),turn]);
      setDraft("");
    }catch{
      setProblem(timedOut?"応答が遅いため待機を終了しました。":controller.signal.aborted?"回答の待機を中止しました。":"接続できません。ネットワークとクラウド設定を確認してください。");
    }finally{workspace?.finishSaving?.();clearTimeout(timer);active.current=null;setPending("");busy(false);}
  }
  const viewTarget=selected?.item==="in"||selected?.item==="out"?selected.item:
    screen.page==="home"?"stations":screen.page==="analysis"?"records":"occupancy";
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
  const review=proposal&&controls?<Review proposal={proposal} source={source} controls={controls} evidence={evidence} busy={busy}
      cancel={()=>{workspace?.outcome?.("取り消しました。");propose(null);setLocal("取り消しました。");}}
      complete={(text,sent)=>{
        if(proposal.kind==="remote")remember(sent&&shareHistory?
          {remote:proposal,key:assignmentKey(evidence,proposal),at:Date.now()}:undefined);
        workspace?.outcome?.(text);propose(null);setLocal(text);
      }}/>:null;
  const feedback=<>
    {waiting&&<div className="lx-local" role="group" aria-label="対象を選択">
      「{remoteNames[waiting.action]}」の対象はどちらですか？
      {(["in","out","all"] as const).map(side=><button type="button" key={side}
        onClick={()=>present({kind:"remote",action:waiting.action,side},source)}>
        {side==="in"?"入口":side==="out"?"出口":"入口と出口の両方"} ›</button>)}
      <button type="button" onClick={()=>askSide(undefined)}>キャンセル</button>
    </div>}
    {health&&<div className="lx-local" role="status">
      {!screen.hasEvent?"開催日を選択してください。":screen.findings?.length?screen.findings.map((f,i)=>
        <button type="button" key={i} disabled={screen.create} onClick={()=>visit(f.target)}>{findingText(f)} ›</button>):
        !evidence.current||evidence.config?.opened==null||evidence.config.closed!=null||evidence.config.paused?
        "計測状態か同期状況が未確認です。現在の異常の有無は判断できません。":"現在、検知した異常はありません。"}
    </div>}
    {local&&<div role="status" className="lx-local">{local}</div>}
  </>;
  const messages=<>
      {turns.map((row,i)=>pending&&i===turns.length-1&&row.local&&row.label==="未完了"?null:<div className="lux-turn" key={i}>
        <p className="lux-question">{row.question}</p>
        <small>{row.model}{!workspace||row.local?" · "+row.label:""}</small><p className="lux-response">{row.answer}</p>
        {workspace&&row.local&&row.label==="未完了"&&<button type="button" disabled={!!pending||!!proposal||!!queue.length} onClick={()=>{setDraft(row.question);workspace.area.current?.focus();}}>入力欄に戻す</button>}
        {workspace&&workspace.owner===row&&workspace.inline?workspace.inline:<>
        {workspace&&row.tool&&<button type="button" disabled={!!pending||!!proposal} onClick={()=>workspace.openTool({tool:row.tool!},row)}>{toolNames[row.tool]}を開く ›</button>}
        {row.target&&!screen.create&&(screen.hasEvent||row.target==="settings")&&
          <button disabled={!!pending||!!proposal} onClick={()=>visit(row.target!,row)}>{destinations[row.target]}を開く ›</button>}
        </>}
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
      <p>一部の短い指示は端末内で処理します。それ以外はAIが質問や操作の意図を読み取ります。変更には確認が必要です。</p>
      <p>AIへの質問と選択した情報をCloudflareに送ります。個人情報は書かないでください。映像や画面画像は送りません。</p>
      {shareHistory&&waiting&&<p>聞き返し中の操作「{remoteNames[waiting.action]}」も送ります。</p>}
      {shareHistory&&last&&<p>直前に指示を送った側を端末内で最大5分間参照します。</p>}
      {!workspace&&(!!turns.length||!!last||!!waiting)&&<button disabled={!!pending} onClick={()=>{setTurns([]);remember(undefined);askSide(undefined);}}>会話を消去</button>}
    </details>}
  </>;
  const composer=<>
    {!workspace&&!available&&modelPicker}
    {!available?<small role="status">{!online?"オフラインのためAIは停止中です。":!ready?"管理端末の権限を確認中です。":"クラウド未接続です。画面情報の確認と画面移動を使えます。"}</small>:
    <form className="lux-composer" style={{display:"flex",alignItems:"center",gap:4,flexWrap:"nowrap"}} onSubmit={e=>{e.preventDefault();void send();}}>
      {!workspace&&modelPicker}
      {workspace?<textarea rows={1} maxLength={500} aria-label="Luxnora にメッセージ" placeholder={waiting&&shareHistory?"対象を入力":"何でも聞いてください"}
        ref={workspace.area} value={draft} readOnly={!!pending||!!queue.length&&!waiting} onChange={e=>setDraft(e.target.value)}
        onKeyDown={e=>{
          if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229&&matchMedia("(pointer:fine)").matches){
            e.preventDefault();void send();
          }
        }}/>:<input style={{flex:"1 1 auto",minWidth:0,width:0}} enterKeyHint="send" ref={prompt} aria-label="質問や操作を入力" placeholder={waiting&&shareHistory?"対象を入力":"質問や操作を入力"} maxLength={500}
        readOnly={!!pending} autoComplete="off" value={draft} onChange={e=>setDraft(e.target.value)}/>}
      {pending?<button type="button" onClick={()=>active.current?.abort()} aria-label="回答を停止">{workspace?<svg aria-hidden="true" width="14" height="14"><rect width="14" height="14" rx="3" fill="currentColor"/></svg>:"中止"}</button>:
        <button className="lux-send" type="submit" disabled={!draft.trim()} aria-label="クラウドに送信"><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/></svg></button>}
    </form>}
  </>;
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
        </div>:<>{messages}{!workspace.owner&&workspace.inline}{review??feedback}</>}
      </div>
      {!!queue.length&&<div className="lx-queue">
        <span role="status">残り{queue.length}件 · 次は「{queue[0]}」</span>
        {(hold||problem)&&!pending&&!proposal&&!waiting&&<button type="button" disabled={!available} onClick={advance}>次へ</button>}
        <button type="button" onClick={()=>setQueue([])}>残りを中止</button>
      </div>}
      {!review&&<div className="lx-writing">
        {toolsOpen&&<div className="lx-options">{privacy}</div>}
        <div className="lx-entry">{composer}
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
    {review??<>
    {feedback}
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
        {!screen.create&&screen.hasEvent&&<button onClick={()=>visit(viewTarget)}>{destinations[viewTarget]}を開く ›</button>}
      </>}
      {toolsOpen&&available&&!pending&&!selected&&!screen.create&&<div className="lx-examples">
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
