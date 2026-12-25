import {useEffect,useMemo,useRef,useState,type RefObject} from "react";
import {createPortal} from "react-dom";
import {luxnoraOrigin} from "../../../shared/luxnoraEndpoint";
import {counterAuth} from "../../../counter-app/src/firebaseConfig";
import type {Evidence,Target} from "./assistant";
import {describeScreen,destinations,items,safeTarget,timeAt,type Destination,type Pick,type ScreenView} from "./screen";

import {requestFor,findingText,type Controls} from "./operations";
import {Review,type Proposal} from "./Review";

export type CloudModel = "auto"|"luxnora"|"apeir";
type Turn = {label:string;question:string;answer:string;target?:Destination;model:string};
type Props = {
  controls?:Controls;toolsOpen:boolean; toggleTools:()=>void;
  evidence:Evidence; screen:ScreenView; operator:string; model:CloudModel; onModelChange:(next:CloudModel)=>void; ready:boolean;
  focus:(target:Target)=>void; show:(next:boolean)=>void; open:boolean;
  prompt:RefObject<HTMLInputElement|null>; busy:(value:boolean)=>void;
};
const selector="[data-lux-ask],[data-lux-focus]";
const failures:Record<number,string>={
  403:"管理端末の承認を確認できません。接続状態と権限を確認してください。",
  429:"利用上限に達しました。時間をおいてから試してください。自動再送はしません。",
  502:"回答を読み取れませんでした。質問を短くして試してください。",
};

export function CloudChat({controls,toolsOpen,toggleTools,screen,evidence,operator,model,onModelChange,ready,focus,open,show,prompt,busy}:Props) {
  const [proposal,propose]=useState<Proposal|null>(null);
  const [local,setLocal]=useState("");
  const [health,showHealth]=useState(false);
  useEffect(()=>{if(!open||!ready){propose(null);setLocal("");showHealth(false);}},[open,ready]);
  const [draft,setDraft]=useState("");
  const [collapsed,collapse]=useState(true);

  const [turns,setTurns]=useState<Turn[]>([]);
  const [problem,setProblem]=useState("");
  const [online,setOnline]=useState(()=>typeof navigator==="undefined"||navigator.onLine!==false);
  const [pending,setPending]=useState("");
  useEffect(()=>{if(!open&&!pending)collapse(true);},[open]);
  const active=useRef<AbortController|null>(null);
  const log=useRef<HTMLDivElement>(null);
  const [picking,setPicking]=useState(false);
  const [choice,choose]=useState<Pick>();
  const [include,setInclude]=useState(true);
  const [shareHistory,setShareHistory]=useState(true);
  const selected=choice??screen.selected;
  const snapshot=useMemo(()=>describeScreen(evidence,{...screen,selected}),[evidence,screen,selected]);
  const summary=snapshot.lines.slice(1).filter((line,i)=>i<4||
    line.startsWith("上記の差")||line.startsWith("前の時台")||line.startsWith("滞在人数　")||line.startsWith("予測区間")||
    (line.startsWith("時間帯別")&&selected?.at!=null)||
    (line.startsWith("入口　")&&selected?.item==="in")||
    (line.startsWith("出口　")&&selected?.item==="out"));
  const available=!!luxnoraOrigin&&ready&&online;
  const history=shareHistory?turns.slice(-2).map(({question,answer,label})=>({question,answer:answer.slice(0,700),label})):[];
  const screenText=include?snapshot.lines.join("\n"):"画面共有なし。現在の画面は不明。";
  const viewKey=[screen.page,screen.tab,screen.create,screen.selected?.item,screen.selected?.at,screen.direction].join("/");
  useEffect(()=>{choose(undefined);setPicking(false);},[viewKey]);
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

  async function send(){
    const question=draft.trim();
    if(!question||!available||active.current||picking)return;
    if(proposal)return;
    setLocal("");setProblem("");showHealth(false);
    const action=requestFor(question,Date.now(),include?selected:undefined);
    if(action){
      collapse(true);
      if(action.kind==="visit"){
        if(screen.create)setLocal("編集中のイベントを保存するか、作成画面を閉じてください。");
        else if(!screen.hasEvent&&action.target!=="settings")setLocal("先に開催日を選択してください。");
        else visit(action.target);
      }else if(action.kind==="health"){
        showHealth(true);
      }else if(action.kind==="help")setLocal(action.message);
      else if(!controls||screen.create)setLocal("編集中の画面を閉じてから操作してください。");
      else {if(toolsOpen)toggleTools();propose(action);}
      setDraft("");return;
    }
    collapse(false);
    if(/(?:Bearer\s+|AIza[\w-]{20}|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|\b[\w-]{28,}\b)/i.test(question)){
      setProblem("メールアドレスや識別子らしき文字列を取り除いてください。");return;
    }
    const user=counterAuth("manager").currentUser;
    if(!user?.isAnonymous||user.uid!==operator){setProblem(failures[403]);return;}
    const controller=new AbortController();
    active.current=controller;setPending(question);busy(true);setProblem("");
    let timedOut=false;
    const timer=window.setTimeout(()=>{timedOut=true;controller.abort();},45000);
    try {
      const token=await user.getIdToken();
      if(controller.signal.aborted || counterAuth("manager").currentUser?.uid!==operator)throw Error();
      const response=await fetch(luxnoraOrigin+"/ask",{
        method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},
        body:JSON.stringify({model,question,screen:screenText,history}),credentials:"omit",redirect:"error",
        cache:"no-store",signal:controller.signal,
      });
      if(!response.ok){setProblem(failures[response.status]??"クラウドが応答できません。時間をおいて試してください。");return;}
      const result=await response.json();
      if(typeof result?.answer!=="string"||!result.answer.trim())throw Error();
      if(controller.signal.aborted||counterAuth("manager").currentUser?.uid!==operator)return;
      const turn={question,answer:result.answer.slice(0,2400),label:include?snapshot.label:"画面なし",
        target:safeTarget(result.target),model:result.model==="apeir"?"Apeir":"Luxnora"};
      setTurns(prev=>[...prev.slice(-9),turn]);setDraft("");
    }catch{
      setProblem(timedOut?"応答が遅いため待機を終了しました。":controller.signal.aborted?"回答の待機を中止しました。":"接続できません。ネットワークとクラウド設定を確認してください。");
    }finally{clearTimeout(timer);active.current=null;setPending("");busy(false);}
  }
  const viewTarget=selected?.item==="in"||selected?.item==="out"?selected.item:
    screen.page==="home"?"stations":screen.page==="analysis"?"records":"occupancy";
  function visit(target:Destination){focus(target);show(false);}
  return <>
    {picking&&createPortal(<div className="lx-hint" role="status">青紫の枠から選択
      <button onClick={()=>{setPicking(false);show(true);}}>キャンセル</button></div>,document.body)}
    {proposal&&controls?<Review proposal={proposal} controls={controls} evidence={evidence} busy={busy}
      cancel={()=>{propose(null);setLocal("取り消しました。");}}
      complete={text=>{propose(null);setLocal(text);}}/>:<>
    {health&&<div className="lx-local" role="status">
      {!screen.hasEvent?"開催日を選択してください。":screen.findings?.length?screen.findings.map((f,i)=>
        <button type="button" key={i} disabled={screen.create} onClick={()=>visit(f.target)}>{findingText(f)} ›</button>):
        !evidence.current||evidence.config?.opened==null||evidence.config.closed!=null||evidence.config.paused?
        "計測状態か同期状況が未確認です。現在の異常の有無は判断できません。":"現在、検知した異常はありません。"}
    </div>}
    {local&&<div role="status" className="lx-local">{local}</div>}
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
        {available&&<button className="lx-suggest" onClick={()=>{setDraft(include?snapshot.suggestion:"どんな操作を案内できる？");prompt.current?.focus();}}>
          {include?snapshot.suggestion:"どんな操作を案内できる？"}</button>}
        {!screen.create&&screen.hasEvent&&<button onClick={()=>visit(viewTarget)}>{destinations[viewTarget]}を開く ›</button>}
      </>}
      {toolsOpen&&available&&!pending&&!selected&&!screen.create&&<div className="lx-examples">
        {["異常は？","入口の計測を一時停止して","明日の9時から15時まで文化祭を作って"].map(q=>
          <button key={q} onClick={()=>{setDraft(q);toggleTools();prompt.current?.focus();}}>{q}</button>)}
      </div>}
      {turns.map((row,i)=><div className="lux-turn" key={i}>
        <p className="lux-question">{row.question}</p>
        <small>{row.model} · {row.label}</small><p className="lux-response">{row.answer}</p>
        {row.target&&!screen.create&&(screen.hasEvent||row.target==="settings")&&
          <button onClick={()=>visit(row.target!)}>{destinations[row.target]}を開く ›</button>}
      </div>)}
      {pending&&<p role="status">{pending}<br/>回答を作成中…</p>}
      {problem&&<p role="alert">{problem}</p>}
    </div>}
    {toolsOpen&&<details className="lx-privacy">
      <summary>送信内容を確認 · {include?"画面情報あり":"画面情報なし"}{history.length?" · 会話"+history.length+"件":""}</summary>
      <label><input type="checkbox" checked={include} onChange={e=>setInclude(e.target.checked)}/> 今の画面情報</label>
      {include&&<p>{screenText}</p>}
      <label><input type="checkbox" checked={shareHistory} onChange={e=>setShareHistory(e.target.checked)}/> 直近の会話（最大2往復）</label>
      {history.map((t,i)=><p key={i}>{t.label}　{t.question}{"\n"}{t.answer}</p>)}
      <p>対応する定型指示は端末内で処理します。それ以外の入力はAIに送ります。</p>
      <p>AIへの質問と選択した情報をCloudflareに送ります。個人情報は書かないでください。映像や画面画像は送りません。</p>
      {!!turns.length&&<button disabled={!!pending} onClick={()=>setTurns([])}>会話を消去</button>}
    </details>}
    <div className="lx-models" data-selected={model} role="group" aria-label="AIモデル">
      {([["auto","Auto","自動選択"],["luxnora","Luxnora","Gemma 4"],["apeir","Apeir","GPT-OSS 120B"]] as const).map(([id,label,detail])=>
        <button type="button" key={id} aria-pressed={model===id} disabled={!!pending}
          title={model===id?"画面選択・送信設定・従来の操作":detail}
          aria-expanded={model===id?toolsOpen:undefined}
          aria-label={label+" · "+detail+(model===id?" · メニュー":"")}
          onMouseDown={e=>e.preventDefault()} onClick={()=>model===id?toggleTools():onModelChange(id)}>
          {label}
        </button>)}
    </div>
    {!available?<small role="status">{!online?"オフラインのためAIは停止中です。":!ready?"管理端末の権限を確認中です。":"クラウド未接続です。画面情報の確認と画面移動を使えます。"}</small>:
    <form className="lux-composer" onSubmit={e=>{e.preventDefault();void send();}}>
      <input enterKeyHint="send" ref={prompt} aria-label="画面について質問" placeholder={include?"画面について質問":"質問を入力"} maxLength={500}
        readOnly={!!pending} autoComplete="off" value={draft} onChange={e=>setDraft(e.target.value)}/>
      {pending?<button type="button" onClick={()=>active.current?.abort()}>中止</button>:
        <button className="lux-send" type="submit" disabled={!draft.trim()} aria-label="クラウドに送信"><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/></svg></button>}
    </form>}
    </>}
  </>;
}
