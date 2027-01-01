import type {Choice} from "./ManagementReview";
import {groups,toolNames,type ToolRequest} from "./workspaceTools";
import {useEffect,useRef,useState,type ReactNode} from "react";
import {CloudChat,type CloudModel} from "./CloudChat";
import type {Evidence,Target} from "./assistant";
import type {Controls} from "./operations";
import type {ScreenView} from "./screen";
import {incompleteAnswer,appendTurn,deleteThread,historyKey,newThread,restore,type Turn,type Archive} from "./chatHistory";

const stamp=new Intl.DateTimeFormat("ja-JP",{month:"numeric",day:"numeric",timeZone:"Asia/Tokyo"});
function load(key:string){
  try{return restore(localStorage.getItem(key));}catch{return newThread();}
}
function ComposeIcon(){
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-6M10 14l1-4 8-8 3 3-8 8z"/>
  </svg>;
}
type Props={
  renderTool:(request:ToolRequest,open:(next:ToolRequest)=>void,back:()=>void)=>ReactNode;
  onToolChange:()=>void;notice:string;admin:boolean;
  operator:string;controls:Controls;evidence:Evidence;screen:ScreenView;focus:(target:Target)=>void};

// References like 「この端末」 must use the visible tool and never a hidden
// dashboard selection or a device name from a prior chat.
function visibleScreen(base:ScreenView,request?:ToolRequest):ScreenView{
  if(!request)return base;
  switch(request.tool){
    case "in":case "out":return {...base,page:"stations",selected:{item:request.tool}};
    case "stations":case "members":case "requests":case "history":
      return {...base,page:"stations",tab:["stations","members","requests","history"].indexOf(request.tool)};
    case "records":return {...base,page:"records",direction:request.direction??"all"};
    case "analysis":case "compare":case "report":
      return {...base,page:"analysis",tab:request.tool==="report"?3:request.tool==="compare"?1:0};
    case "day":case "schedule":case "event":case "mode":case "trash":return {...base,page:"event"};
    case "settings":return {...base,page:"settings"};
    default:return base;
  }
}

// Dashboard keys this workspace by the authenticated operator, event day and mode.
export function ChatWorkspace({renderTool,onToolChange,notice,admin,operator,controls,evidence,screen,focus}:Props){
  const storage=historyKey(operator,evidence.scope??"");
  const [feature,display]=useState<{request:ToolRequest;owner?:Turn;version?:number;id:number}>();
  const tool=feature?.request.tool;
  const sheet=useRef<HTMLElement>(null);
  const serial=useRef(0);
  function openTool(request:ToolRequest,owner?:Turn){
    setTools(false);showDrawer(false);onToolChange();
    display({request,owner,id:++serial.current,version:evidence.day?.version});
  }
  function closeTool(){display(undefined);requestAnimationFrame(()=>area.current?.focus({preventScroll:true}));}
  useEffect(()=>{
    if(feature){
      const node=sheet.current;
      const log=node?.closest(".lx-thread-log");
      if(node&&log){
        const anchor=node.closest(".lux-turn")??node;
        log.scrollTop+=anchor.getBoundingClientRect().top-log.getBoundingClientRect().top-10;
        node.focus({preventScroll:true});
      }
    }
  },[feature]);
  const [archive,setArchive]=useState(()=>load(storage));
  const [error,setError]=useState(false);
  const [model,setModel]=useState<CloudModel>("auto");
  const [busy,setBusy]=useState(false);
  const [tools,setTools]=useState(false);
  const [drawer,showDrawer]=useState(false);
  const [sharing,setSharing]=useState({screen:true,history:true});
  const area=useRef<HTMLTextAreaElement>(null);
  const panel=useRef<HTMLElement>(null);
  const active=archive.threads.find(t=>t.id===archive.active);
  const latest=active?.turns.at(-1);

  const current=useRef(archive);
  function save(next:Archive){
    current.current=next;
    setArchive(next);
    try{
      if(next.threads.length)localStorage.setItem(storage,JSON.stringify(next));
      else localStorage.removeItem(storage);
      setError(false);
    }catch{setError(true);}
  }
  const checkpoint=useRef<Turn|null>(null);
  function append(turn:Turn){
    const data=current.current, placeholder=checkpoint.current;
    checkpoint.current=null;
    const thread=data.threads.find(t=>t.id===data.active);
    if(placeholder&&thread?.turns.at(-1)===placeholder){
      save({...data,threads:data.threads.map(t=>t===thread?{...t,updated:Date.now(),turns:[...t.turns.slice(0,-1),turn]}:t)});
    }else save(appendTurn(data,turn,Date.now()));
  }
  function startSaving(question:string){
    const mark:Turn={question,answer:incompleteAnswer,label:"未完了",model:"Luxnora",local:true};
    append(mark);
    checkpoint.current=mark;
  }
  function finishSaving(){checkpoint.current=null;}
  function outcome(text:string){
    const data=current.current;
    const thread=data.threads.find(t=>t.id===data.active),last=thread?.turns.at(-1);
    if(!thread||!last?.local||last.label!=="操作の依頼")return;
    save({...data,threads:data.threads.map(t=>t===thread?{...t,updated:Date.now(),turns:[...t.turns.slice(0,-1),{...last,answer:text.slice(0,2400),label:"操作結果"}]}:t)});
  }
  function choose(id?:string){
    if(busy)return;
    display(undefined);
    save({...current.current,active:id??newThread().active});
    setTools(false);showDrawer(false);
    requestAnimationFrame(()=>area.current?.focus());
  }
  function remove(id:string){
    if(busy||!window.confirm("このチャットの履歴をこのブラウザから削除しますか？"))return false;
    save(deleteThread(current.current,id));
    if(id===archive.active){display(undefined);setTools(false);}
    return true;
  }
  function threadChoices(op:"newChat"|"deleteChat"|"switchChat"):Choice[]{
    if(op==="newChat")return [{key:"new",label:"新しいチャットで開始",match:true,run:async()=>{
      choose();return {ok:true,text:"新しいチャットを開始しました。"};
    }}];
    return archive.threads.filter(t=>op==="deleteChat"||t.id!==archive.active).map(t=>({
      key:JSON.stringify([t.id,t.updated]),label:(t.id===archive.active?"現在の会話 · ":"")+stamp.format(t.updated)+" · "+t.turns[0].question,
      run:async()=>{
        if(op==="deleteChat")return remove(t.id)?{ok:true,text:"チャットを削除しました。"}:{ok:false,text:"削除を取り消しました。"};
        choose(t.id);return {ok:true,text:"会話を切り替えました。"};
      },
    }));
  }
  useEffect(()=>{
    const desktop=matchMedia("(min-width: 761px)");
    function reset(){showDrawer(false);}
    desktop.addEventListener("change",reset);
    return ()=>desktop.removeEventListener("change",reset);
  },[]);
  useEffect(()=>{
    const viewport=window.visualViewport,el=panel.current;
    if(!viewport||!el)return;
    const resize=()=>{
      const keyboard=viewport.scale===1&&window.innerHeight-viewport.height>120;
      el.toggleAttribute("data-keyboard",keyboard);
      if(keyboard)el.style.setProperty("--chat-height",viewport.height+"px");
      else el.style.removeProperty("--chat-height");
      el.style.setProperty("--chat-top",viewport.offsetTop+"px");
    };
    resize();
    viewport.addEventListener("resize",resize);
    viewport.addEventListener("scroll",resize);
    return ()=>{viewport.removeEventListener("resize",resize);viewport.removeEventListener("scroll",resize);};
  },[]);
  const changed=feature&&(feature.request.operation||feature.request.schedule)&&feature.version!==evidence.day?.version;
  const inline=feature&&tool?(adminActions:ReactNode)=><section ref={sheet} tabIndex={-1} key={feature.id} className="lx-feature" aria-label={toolNames[tool]}>
      <div className="lx-feature-bar">
        <strong>{toolNames[tool]}</strong>
        {tool!=="menu"&&<button type="button" onClick={()=>openTool({tool:"menu"},feature.owner)}>機能一覧</button>}
        <button type="button" aria-label="表示を閉じる" onClick={closeTool}>×</button>
      </div>
      <div className="lx-feature-name">
        {tool!=="mode"&&<button type="button" onClick={()=>openTool({tool:"mode"},feature.owner)}>
          {screen.hasEvent?[evidence.name,evidence.day?.date,evidence.mode==="test"?"試験":"本番"].filter(Boolean).join(" · "):"開催日を選択"}　⌄
        </button>}
      </div>
      {tool==="menu"?<>
        {adminActions&&<><h2>管理者専用操作</h2>{adminActions}</>}
        <div className="lx-catalog">{groups.map(group=><section key={group.name}>
          <h2>{group.name}</h2>
          {group.tools.filter(id=>id!=="restore"&&(!admin||!["trash","members","requests"].includes(id))).map(id=>
            <button className="plain" key={id} onClick={()=>openTool({tool:id},feature.owner)}>{toolNames[id]}<span>›</span></button>)}
        </section>)}</div>
        <p className="cm-caption">「開場して」「承認待ちを見せて」「レポートを出して」のようにチャットでも呼び出せます。</p>
      </>:changed?<div role="status">
        <p>{notice||"開催状態が変わりました。最新の内容を確認してください。"}</p>
        <button type="button" onClick={()=>openTool({tool},feature.owner)}>最新の状態を表示</button>
      </div>:renderTool(feature.request,next=>openTool(next,feature.owner),closeTool)}
    </section>:undefined;
  return <>
    <section ref={panel} className="lx-work" data-history={drawer||undefined} aria-label="Luxnora"
    onKeyDown={e=>{if(e.key==="Escape"){showDrawer(false);setTools(false);}}}>
    <aside aria-label="チャット履歴">
      <div className="lx-history-top">
        <button type="button" className="lx-new" disabled={busy} onClick={()=>choose()}><ComposeIcon/>新規チャットを開始</button>
        <button type="button" className="lx-mobile" aria-label="履歴を閉じる" onClick={()=>showDrawer(false)}>×</button>
      </div>
      <h2>チャット履歴</h2>
      <small>{screen.hasEvent?[evidence.name,evidence.day?.date,evidence.mode==="test"?"試験":"本番"].filter(Boolean).join(" · "):"開催日未選択"}<br/>開催日・モード別に保存</small>
      <div className="lx-threads">
        {!archive.threads.length&&<p>この開催日・モードの履歴はありません</p>}
        {archive.threads.map(t=><div key={t.id} data-current={archive.active===t.id||undefined}>
          <button type="button" disabled={busy} title={t.turns[0].question}
            aria-current={archive.active===t.id?"true":undefined} onClick={()=>choose(t.id)}>
            <span>{t.turns[0].question}</span><small>{stamp.format(t.updated)}</small>
          </button>
          <button type="button" disabled={busy} aria-label={t.turns[0].question+" を削除"} onClick={()=>remove(t.id)}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
              <path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/>
            </svg>
          </button>
        </div>)}
      </div>
      <button type="button" disabled={busy} aria-expanded={tools} onClick={()=>{showDrawer(false);setTools(v=>!v);}}>送信設定</button>
      <small>このブラウザに最新30件を保存<br/>1件につき最大50往復</small>
    </aside>
    <div className="lx-conversation">
      <div className="lx-top">
        <button type="button" className="lx-mobile" aria-label="チャット履歴を開く" onClick={()=>showDrawer(true)}>
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="3"/><path d="M9 4v16"/></svg>
        </button>
        <h1>Luxnora <small>ベータ版</small></h1>
        <span>{screen.hasEvent?evidence.name+" · "+(evidence.mode==="test"?"試験":"本番"):"イベント未選択"}</span>
        <button type="button" className="lx-mobile" aria-label="新規チャットを開始" disabled={busy} onClick={()=>choose()}><ComposeIcon/></button>
      </div>
      {error&&<p role="alert">履歴の変更を保存できませんでした。ブラウザの保存設定と空き容量を確認してください。</p>}
      {notice&&latest?.answer!==notice&&<small className="lx-notice" role="status">{notice}</small>}
      <CloudChat key={archive.active} workspace={{threadChoices,openTool,inline,dismissMenu:tool==="menu"?()=>display(undefined):undefined,owner:feature?.owner,area,turns:active?.turns??[],append,startSaving,finishSaving,outcome,sharing,setSharing}}
        operator={operator} ready open show={()=>{}} screen={visibleScreen(screen,feature?.request)} evidence={evidence} controls={controls} focus={focus}
        busy={setBusy} model={model} onModelChange={setModel} toolsOpen={tools} toggleTools={()=>setTools(v=>!v)}/>
    </div>
    </section>
  </>;
}
