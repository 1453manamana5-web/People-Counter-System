import {LayoutSetting,useModernLayout} from "./LayoutSetting";
import {Permissions,MemberHome,usePublish,useRights} from "./Permissions";
import {RecordReview} from "./luxnora/RecordReview";
import {ReapprovalReview} from "./luxnora/ReapprovalReview";
import {requiresAdmin,namedTargets} from "./luxnora/adminCommands";
import {ManagementReview,type ManagementPrompt,type Choice} from "./luxnora/ManagementReview";
import {decideManagerRequest} from "./counterManagerRequests";
import {applyChange,exportRequestedFile,runRemote} from "./luxnora/actionService";
import {counterAuth} from "../../counter-app/src/firebaseConfig";
import {detect,type Controls} from "./luxnora/operations";
import {LiveView} from "./LiveView";
import {ManagerEnrollment,ManagerRequestList,useManagerInbox} from "./CounterManagerEnrollment";
import type {ToolRequest,Tool} from "./luxnora/workspaceTools";
import {Home,Summary,Preferences,betaKey,betaEnabled,Activity,MemberList,MemberReview,stationState} from "./Workspace";
import {purgeCounterEvent,disconnectReception,publishCounterEnrollment,changeEventTrash,watchCatalog,type ArchivedSeries} from "./counterEvents";
import {Trend} from "./Trend";
import {confidence,dateText,download,passageCsv} from "./counterReport";
import {previousOperation} from "./luxnora/adapt";
import type {Plan} from "./luxnora/language";
import {LuxnoraBoundary} from "./luxnora/LuxnoraBoundary";
import {canOpenTarget,matchesProposal} from "./luxnora/application";
import {diagnose,luxRange,type Target} from "./luxnora/assistant";
import {forecast,type Forecast} from "./luxnora/forecast";
import {restoreIsStopped} from "./counterRestore";
import {lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type PointerEvent as NavPointer, type ReactNode} from "react";
import {bounded, counterEvents, authCode, permissionDenied, verifyManager, watchCounterAuth, watchManagerRole, type CounterEvent, type CounterManager} from "./counterAuth";

import {
  addCounterPassage, analyze, pauseCounterEvent, reviseCounterPassage, saveCounterConfig, saveCounterStation,
  subscribeCounterEvent, type CounterConfig, type CounterMode, type CounterOperation, type CounterSnapshot, type CounterStation,
} from "./counterManagementData";
import {createCounterSeries,editCounterSchedule,operateCounterDay,watchCounterDay,type SeriesAndDays} from "./counterEvents";
import {stageLabels,scheduledStep,type Day} from "./counterLifecycle";
import {CounterDayPanel,CounterScheduleEditor,NewCounterEvent,type EventDraft,type LuxnoraEventProvider} from "./CounterEventPanels";
import {CounterRemotePanel} from "./CounterStationCommands";
import {createLiveAnalysis, reconcile, type EffectiveCounterPassage} from "../../counter-app/public/people-counter/ledger.mjs";

const CounterRestorePanel = lazy(async () => ({default:(await import("./CounterRestorePanel")).CounterRestorePanel}));
const ComparisonReview=lazy(async()=>({default:(await import("./CounterComparison")).ComparisonReview}));
const CounterComparison = lazy(async () => ({default:(await import("./CounterComparison")).CounterComparison}));
const CounterAnalysisTools = lazy(async () => ({default:(await import("./CounterAnalysisTools")).CounterAnalysisTools}));
const LuxnoraPanel = lazy(async () => ({default:(await import("./luxnora/LuxnoraPanel")).LuxnoraPanel}));
const ChatWorkspace = lazy(async () => ({default:(await import("./luxnora/ChatWorkspace")).ChatWorkspace}));
const loadingPanel = <p role="status">読み込み中…</p>;
const base = import.meta.env.BASE_URL;
const stampFormat = new Intl.DateTimeFormat("ja-JP",{timeZone:"Asia/Tokyo",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"});
const stamp = (at?: number | null) => typeof at === "number" && Number.isFinite(at) ? stampFormat.format(at) : "—";
const hour = (at: number) => new Intl.DateTimeFormat("ja-JP",{timeZone:"Asia/Tokyo",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(at);
const localInput = (at: number) => new Date(at + 32400000).toISOString().slice(0,16);
const parsedInput = (value: FormDataEntryValue | null) => value ? Date.parse(String(value) + ":00+09:00") : null;
const failure = (part:CounterSnapshot<unknown>) => /permission-denied|unauthenticated/.test(part.errorCode ?? '');
const count = (value: number) => value.toLocaleString("ja-JP");
const freshMs = 180000;
const modeTitle = {live:"本番",test:"試験"};
const roleTitle = {in:"入口",out:"出口"};
const statusTitle = {pending:"承認待ち",approved:"登録済み",rejected:"拒否",revoked:"解除済み"};
const alertTitle: Record<string,string> = {paused:"計測待機中（運用区分・開催状況を確認）",setup:"設置設定を確認",recalibrate:"再キャリブレーション",camera:"カメラ要確認",storage:"保存エラー",network:"通信要確認"};
const modeLabels: Record<string,string> = {baseline:"無補正",detail:"細部優先",lighting:"暗部補助",unknown:"未確認"};
const pages = {home:"ホーム",analysis:"データ",records:"記録",stations:"端末",event:"イベント",settings:"設定",luxnora:"Luxnora"} as const;
const dataTabs=["分析","比較","記録","レポート"];
const deviceTabs=["受付端末","管理端末","承認待ち","履歴"];
type Page = keyof typeof pages;
const pageIcons: Record<Page,string> = {
  luxnora:"M6.5 4 4 15.5Q3 20 8 20H19 M10.5 14.5Q15 14.5 17 10 M18.5 3a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3",
  home:"M2 11L12 2L22 11V22H15V15H9V22H2Z",
  analysis:"M3 3v18h18 M7 16v-4 M13 16V5 M19 16V9",
  records:"M4 4h16v16H4z M8 9h8 M8 14h6",
  stations:"M5 2h14v20H5z M11 18h2",
  event:"M3 5h18v16H3z M3 10h18 M8 3v4 M16 3v4",
  settings:"M9 2h6l1 3 3 1 2 4-2 2 2 3-2 4-3 1-1 2H9l-1-2-3-1-2-4 2-3-2-2 2-4 3-1z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
};
type AuthState = {kind:"loading"|"ready"|"stale"|"denied"|"error"; manager?:CounterManager; message?:string; code?:string};
type DataState = {config:CounterSnapshot<CounterConfig|null>; stations:CounterSnapshot<CounterStation[]>; operations:CounterSnapshot<CounterOperation[]>};
const initialData = (): DataState => ({config:{data:null,source:"pending"},stations:{data:[],source:"pending"},operations:{data:[],source:"pending"}});

// Preview a dragged selection without moving the tabs or switching pages until release.
function GlassNav({children,local=false}:{children:ReactNode;local?:boolean}) {
  const gesture=useRef<{id:number;start:number;startY:number;pressed:HTMLButtonElement;buttons:HTMLButtonElement[];center:number;width:number;moving:boolean}|null>(null);
  const blockClick=useRef(false);
  function start(e:NavPointer<HTMLElement>){
    if(!e.isPrimary||e.button!==0||gesture.current)return;
    blockClick.current=false;
    const button=(e.target as Element).closest("button");
    if(!button)return;
    const buttons=Array.from(e.currentTarget.querySelectorAll("button"));
    const nav=e.currentTarget,style=getComputedStyle(nav);
    const left=nav.getBoundingClientRect().left+nav.clientLeft+parseFloat(style.paddingLeft);
    const width=(nav.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight))/buttons.length;
    if(!width)return;
    button.setPointerCapture(e.pointerId);
    gesture.current={id:e.pointerId,start:e.clientX,startY:e.clientY,pressed:button,buttons,center:left+width/2,width,moving:false};
  }
  function track(e:NavPointer<HTMLElement>){
    const g=gesture.current;
    if(!g||g.id!==e.pointerId||(!g.moving&&Math.abs(e.clientX-g.start)<5))return;
    g.moving=true;
    const pos=Math.max(0,Math.min(g.buttons.length-1,(e.clientX-g.center)/g.width));
    const target=g.buttons[Math.round(pos)];
    e.currentTarget.dataset.dragging="true";
    if(!target.hasAttribute("data-preview")){
      g.buttons.forEach(b=>b.toggleAttribute("data-preview",b===target));
    }
    return target;
  }
  function finish(e:NavPointer<HTMLElement>,commit:boolean){
    const g=gesture.current;
    if(!g||g.id!==e.pointerId)return;
    const target=commit&&g.moving?track(e):undefined;
    gesture.current=null;
    if(!g.moving){
      // A browser may suppress the compatibility click after a swipe.
      // Commit touch taps once on release, ignoring pure vertical swipes.
      if(commit&&e.pointerType==="touch"){
        blockClick.current=true;
        if(Math.abs(e.clientY-g.startY)<14&&Math.abs(e.clientX-g.start)<14)g.pressed.click();
      }
      return;
    }
    blockClick.current=true;
    delete e.currentTarget.dataset.dragging;
    g.buttons.forEach(b=>b.removeAttribute("data-preview"));
    if(target&&!target.hasAttribute("aria-current"))target.click();
  }
  return <nav className={local?"glass-nav cm-local-nav":"glass-nav"} aria-label={local?"管理メニュー":"管理画面の切り替え"}
    onPointerDown={start} onPointerMove={track} onPointerUp={e=>finish(e,true)}
    onPointerCancel={e=>finish(e,false)} onLostPointerCapture={e=>finish(e,false)}
    onClickCapture={e=>{
      // A captured drag can generate a second click on its starting button.
      if(blockClick.current&&e.detail>0){e.preventDefault();e.stopPropagation();blockClick.current=false;}
    }}>{children}</nav>;
}

function useManager(locked: boolean) {
  const [state,setState] = useState<AuthState>({kind:"loading"});
  const [request,refresh] = useState(0);
  const firstOpen = useRef(true);
  const [uid,setUid] = useState<string|null>(null);
  useEffect(() => {
    if (locked) return;
    let active = true, version = 0, loading = false, currentUid: string|null|undefined;
    let unsubscribe: (() => void)|undefined;
    const verify = (force = false) => {
      if (loading && !force) return;
      loading = true;
      const generation = ++version;
      // A tab already open before a reset must not claim admin on a background poll.
      const canClaim = firstOpen.current && document.visibilityState === "visible";
      if (canClaim) firstOpen.current = false;
      void bounded(verifyManager(canClaim)).then(manager => {
        if (active && generation === version) setState({kind:"ready",manager});
      }).catch(error => {
        if (active && generation === version) setState(previous =>
          permissionDenied(error) ? {kind:"denied",code:authCode(error),message:error instanceof Error?error.message:"管理者権限を確認できません。"} :
            previous.manager ? {kind:"stale",manager:previous.manager,message:"管理端末の権限を現在確認できません。"} :
              {kind:"error",message:"サーバーとの接続を確認してから再試行してください。"});
      }).finally(() => {if (generation === version) loading = false;});
    };
    void watchCounterAuth(uid => {
      if (!active || currentUid === uid) return;
      currentUid = uid;
      setUid(uid);
      setState({kind:"loading"});
      verify(true);
    }).then(stop => {if (active) unsubscribe = stop; else stop();}).catch(() => {
      if (active) setState({kind:"error",message:"端末の認証に失敗しました。通信状況を確認してください。"});
    });
    const startup = setTimeout(() => {
      if (active && currentUid === undefined) setState({kind:"error",message:"サーバーとの接続を確認してください。"});
    },12000);
    const update = () => { if (!document.hidden && navigator.onLine) verify(); };
    const visible = () => { if (firstOpen.current && document.visibilityState === "visible") verify(true); else update(); };
    const offline = () => setState(prev => prev.manager ? {kind:"stale",manager:prev.manager} : prev);
    const interval = setInterval(update,45000);
    document.addEventListener("visibilitychange",visible);
    window.addEventListener("focus",update);
    window.addEventListener("online",update);
    window.addEventListener("offline",offline);
    return () => {
      active = false; unsubscribe?.(); clearTimeout(startup); clearInterval(interval);
      document.removeEventListener("visibilitychange",visible);
      window.removeEventListener("focus",update);
      window.removeEventListener("online",update);
      window.removeEventListener("offline",offline);
    };
  },[locked,request]);
  const retry = useCallback(() => refresh(n => n + 1), []);
  const role = state.manager?.role;
  const verifiedUid = state.manager?.uid ?? (state.code === "manager/grant-missing" ? uid : null);
  useEffect(() => {
    if (!locked && verifiedUid) return watchManagerRole(verifiedUid, role, retry);
  }, [locked, verifiedUid, role, retry]);
  return {state,uid,retry,clear:() => setState({kind:"loading"})};
}

export function CounterManagerApp({suggest}: {suggest?:LuxnoraEventProvider} = {}) {
  const modern=useModernLayout();
  const [locked,setLocked] = useState(() => {try {return sessionStorage.getItem("pcs-counter-manager-lock") === "1";} catch {return false;}});
  const {state,uid,retry,clear} = useManager(locked);
  function lock(value: boolean) {
    clear(); setLocked(value);
    try {sessionStorage.setItem("pcs-counter-manager-lock",value ? "1" : "0");} catch { /* browser-only lock */ }
  }
  if (!locked && state.manager?.role==="member")return state.kind==="ready"?<MemberHome key={state.manager.uid} lock={()=>lock(true)}/>:loadingPanel;
  if (!locked && state.manager) return <Dashboard key={state.manager.uid} manager={state.manager} authReady={state.kind === "ready"} suggest={suggest} recheck={retry} lock={() => lock(true)} />;
  return <div className="cm-gate-layout">
    <main className="cm-gate">
      {modern?<div className="cm-gate-brand">
        <div className="cm-brand-mark" aria-hidden="true"><i/><i/><i/></div>
        交通研究部 · 文化祭
      </div>:<><div className="cm-brand-mark" aria-hidden="true"><i/><i/><i/></div><p className="cm-tenant">交通研究部 · 文化祭</p></>}
      <h1>人数カウント管理</h1>
      <p className="cm-gate-copy">{modern?"開催日の設定、受付端末の承認、入退場の集計ができます。":"入退場の集計と、入口・出口に設置する端末を管理します。"}</p>
      {locked ? <div className="cm-gate-state"><strong>管理画面はロックされています</strong><p>再接続時にこの端末の権限を確認します。</p><button className="cm-primary" onClick={() => lock(false)}>管理画面を開く</button></div>
      : state.kind === "loading" ? <div className="cm-gate-state" role="status"><strong>管理端末の権限を確認しています</strong><p>初回はインターネット接続が必要です。</p></div>

      : uid&&state.code==="manager/grant-missing"?<ManagerEnrollment key={uid} uid={uid} recheck={retry}/>
      : <div className="cm-gate-state" role="status"><strong>{state.kind==="denied"?"アクセスできません":"サーバーに接続できません"}</strong>
<p>{state.kind==="denied"?"この端末の管理権限を確認できません。":state.message}</p>
        {uid&&<><label htmlFor="cm-device-uid">端末UID</label><input className="cm-device-uid" id="cm-device-uid" readOnly value={uid} onFocus={event=>event.currentTarget.select()}/></>}
        <button className="cm-primary" onClick={()=>{clear();retry();}}>再試行</button></div>}
      <details className="layout-options"><summary>画面設定</summary><LayoutSetting/></details>
      <div className="cm-gate-links"><a href="?local">練習の集計を見る</a><a href={base + "people-counter/"}>受付画面を開く</a></div>
    </main>
  </div>;
}

function Dashboard({manager,authReady,recheck,lock,suggest}: {manager:CounterManager;authReady:boolean;recheck:()=>void;lock:()=>void;suggest?:LuxnoraEventProvider}) {
  const modern=useModernLayout();
  const [page,setPage] = useState<Page>("home");
  const [beta,setBeta]=useState(betaEnabled);
  useEffect(()=>{
    function sync(e:StorageEvent){
      if(e.key!==betaKey&&e.key!==null)return;
      const enabled=betaEnabled();
      setBeta(enabled);
      if(!enabled)setPage(p=>p==="luxnora"?"home":p);
    }
    window.addEventListener("storage",sync);
    return ()=>window.removeEventListener("storage",sync);
  },[]);
  const [dataTab,setDataTab]=useState(0);
  const [deviceTab,setDeviceTab]=useState(0);
  const [inbox,setInbox]=useState(false);
  const [mode,setMode] = useState<CounterMode>("live");
  const [eventId,setEventId] = useState("");
  const [events,setEvents] = useState<CounterEvent[]|null>(null);
  const [eventsError,setEventsError] = useState("");
  const [catalog,setCatalog] = useState<SeriesAndDays|null>(null);
  const [catalogError,setCatalogError] = useState("");
  const [create,setCreate] = useState(false);
  const [createBusy,setCreateBusy] = useState(false);
  const [search,setSearch] = useState("");
  const eventMenu=useRef<HTMLDetailsElement>(null);
  const creating=useRef(false);
  const [activeDay,setActiveDay] = useState<{id:string;row:Day|null;verified:boolean}|null>(null);
  const [snapshot,setSnapshot] = useState<{key:string;value:DataState} | null>(null);
  const [now,setNow] = useState(Date.now);
  const [notice,setNotice] = useState("");
  const [removal,setRemoval]=useState<{id:string,message:string,error?:boolean}>();
  const [working,setWorking] = useState(false);
  const [revision,setRevision] = useState(0);
  const [subscriptionRetry,retrySubscription] = useState(0);
  const scope = eventId + "/" + mode;
  const activeScope = useRef(scope);
  activeScope.current = scope;
  const submitting = useRef(false);
  const admin = manager.role === "admin";
  const canUse=useRights(admin);
  const managerInbox=useManagerInbox(canUse("enroll")&&authReady);

  const day = activeDay?.id===eventId ? activeDay.row : catalog?.days.find(item=>item.id===eventId);
  const event = events?.find(item => item.id === eventId);
  const series = catalog?.series.find(item=>item.id===day?.eventId);
  const eventName = series?.name ?? event?.name ?? "イベントを選ぶ";
  const data = snapshot?.key === scope ? snapshot.value : null;
  const fetchEvents = () => setRevision(n => n + 1);

  useEffect(() => {
    if (!authReady) return;
    let current = true;
    setEventsError("");
    void bounded(counterEvents()).then(items => {
      if (!current) return;
      setEvents(items);
      setEventId(prior => prior || items[0]?.id || "");
    }).catch(error => {if (current) setEventsError(permissionDenied(error) ? "イベントを閲覧する権限がありません。" : "イベント一覧を取得できませんでした。");});
    return () => {current = false;};
  },[manager.uid,authReady,revision]);

  useEffect(() => {
    if (!authReady) return;
    setCatalogError("");
    const failed=()=>setCatalogError("人数カウントのイベント一覧を取得できませんでした。");
    const timeout=setTimeout(failed,12000);
    const stop=watchCatalog(next=>{
      clearTimeout(timeout);
      setCatalogError("");
      setCatalog(next);
      setEventId(prior=>prior&&next.days.some(row=>row.id===prior)?prior:[...next.days].sort((a,b)=>b.date.localeCompare(a.date))[0]?.id || "");
    },failed);
    return ()=>{clearTimeout(timeout);stop();};
  },[authReady,revision,manager.uid]);

  const nativeDay = !!catalog?.days.some(item=>item.id===eventId);
  useEffect(()=>{
    if (!nativeDay) return;
    return watchCounterDay(eventId,(row,verified)=>{
      if (verified) {setActiveDay({id:eventId,row,verified});setNow(Date.now());}
      else setActiveDay(prior=>prior?.id===eventId ? {...prior,verified:false} : null);
    },()=>setActiveDay(prior=>prior?.id===eventId ? {...prior,verified:false}:null));
  },[eventId,nativeDay,subscriptionRetry]);

  useEffect(() => {
    if (!eventId) return;
    setNow(Date.now());
    let current = true;
    const setPart = <K extends keyof DataState>(part: K) => (value:DataState[K]) => {
      if (!current) return;
      setSnapshot(previous => ({key:scope,value:{...(previous?.key === scope ? previous.value : initialData()),[part]:value}}));
    };
    const stop = subscribeCounterEvent(eventId,mode,{config:setPart("config"),stations:setPart("stations"),operations:setPart("operations")});
    return () => {current = false;stop();};
  },[scope,eventId,mode,manager.uid,subscriptionRetry]);

  useEffect(()=>{const update=()=>{if(!document.hidden)setNow(Date.now());};const id=setInterval(update,10000);document.addEventListener("visibilitychange",update);return()=>{clearInterval(id);document.removeEventListener("visibilitychange",update);};},[]);

  const denied = !!data && Object.values(data).some(failure);
  const ready = authReady && !denied && !!data && Object.values(data).every(part => part.source === "server");
  const config = denied ? null : data?.config.data ?? null;
  const operations = denied ? undefined : data?.operations.data;
  const allStations = useMemo(()=>denied ? [] : (data?.stations.data ?? []),[denied,data?.stations.data]);
  const stations=useMemo(()=>allStations.filter(row=>row.status==="approved"),[allStations]);
  const hasStation=stations.length>0;
  useEffect(()=>{
    if(!authReady||!hasStation||!activeDay?.verified||activeDay.id!==eventId||!activeDay.row)return;
    const current=activeDay.row;
    if(current.stage!=="prepare"&&current.stage!=="trial")return;
    let disposed=false,timer:number;
    async function advance(){
      if(disposed)return;
      const now=Date.now(),step=scheduledStep(current,now,true);
      if(step&&navigator.onLine&&!submitting.current&&!creating.current){
        try{await operateCounterDay(current.id,current.version,step.command,{empty:false,synced:false},true);}
        catch{if(!disposed)setNotice("自動切替を確認中です。通信状態と開催状況をご確認ください。");}
      }
      const until=Date.parse(current.date+"T"+current.start+":00+09:00")-Date.now();
      if(!disposed)timer=window.setTimeout(advance,until>0?Math.min(10000,until):10000);
    }
    void advance();
    return ()=>{disposed=true;clearTimeout(timer);};
  },[activeDay,eventId,authReady,hasStation]);
  useEffect(()=>{
    if(day?.stage==="trial")setMode("test");
    else if(day)setMode("live");
  },[day?.id,day?.stage,mode]);
  const pendingStations=day?.stage==="finished"?[]:allStations.filter(s=>s.status==="pending");
  const requests=pendingStations.length+(managerInbox.requests?.length??0);

  const scopeStations = useMemo(()=>stations.filter(station => station.mode === mode),[stations,mode]);
  const stationsCurrent = (["in","out"] as const).every(role => scopeStations.some(station =>
     station.role === role && station.lastSeen !== undefined && now - station.lastSeen <= freshMs)) &&
     stations.every(station =>
       station.lastSeen !== undefined && now - station.lastSeen <= freshMs);
  const pending = scopeStations.reduce((sum,station) => sum + (station.pending ?? 0),0);
  const invalidRows = (data?.operations.invalid ?? 0) + (data?.config.invalid ?? 0) + (data?.stations.invalid ?? 0);
  const sealed = ready && !invalidRows && pending === 0 && config?.verified === true && config.closed != null &&
    (nativeDay ? day?.stage==="finished" && day.finalized!=null && day.ended===config.closed :
      (["in","out"] as const).every(role => scopeStations.some(station => station.role === role)) &&
      scopeStations.every(station => (station.lastSeen ?? 0) >= config.closed!));
  const analysisTime = Math.min(config?.closed??Infinity,Math.max(now,config?.opened??0,data?.operations.lastChangeAt??0));
  const reportAt = useMemo(() => config?.opened != null && operations
    ? createLiveAnalysis(operations,{eventId,mode,opened:config.opened,closed:config.closed,verified:sealed}) : null,
    [operations,config?.opened,config?.closed,eventId,mode,sealed]);
  const analysis = useMemo(()=>reportAt?.(analysisTime) ?? null,[reportAt,analysisTime]);
  const current = ready&&!invalidRows&&stationsCurrent&&pending===0;
  const prediction=useMemo(()=>analysis&&config?.opened!=null?forecast({
    now,opened:config.opened,
    ends:day?Date.parse(day.date+"T"+day.end+":00+09:00"):undefined,
    healthy:current&&mode==="live"&&config.closed==null&&!config.paused&&(!day||["open","restricted"].includes(day.stage))&&
      !analysis.issues.length&&scopeStations.every(station=>station.camera===true&&station.ai===true&&station.alert==="none"&&station.pending===0),
    total:analysis.entries,occupancy:analysis.occupancy,events:analysis.effective,
  }):[],[analysis,config,day,current,mode,now,scopeStations]);
  const [focusMessage,setFocusMessage]=useState("");
  const [focusRequest,setFocusRequest]=useState<{target:Target;stamp:number;plan?:Plan;proposalVersion?:number;proposalScope?:string}|null>(null);
  useEffect(()=>{
    if(!focusRequest) return;
    const targetId=focusRequest.target==="graph"&&focusRequest.plan?.period!==undefined?"range":focusRequest.target;
    const reduced=document.hidden||!!document.querySelector('.lux-motion[data-context="false"]')||window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let target:HTMLElement|null=null,ray:HTMLElement|null=null,panel:HTMLElement|null=null;
    function restorePanel(){if(panel?.hasAttribute('data-focus-position')){panel.setAttribute('data-focus-return','true');panel.removeAttribute('data-focus-position');}}
    let frameId=0,timer:number|undefined,stopped=false;
    const started=performance.now();
    function find(){
      if(stopped) return;
      target=document.querySelector<HTMLElement>('[data-lux-focus="'+targetId+'"]')??
        ((targetId==="in"||targetId==="out")?document.querySelector<HTMLElement>('[data-lux-focus="stations"]'):null);
      if(!target){if(!document.hidden&&performance.now()-started<1200)frameId=requestAnimationFrame(find);else setFocusMessage("この画面では該当箇所を表示できません。");return;}
      if(focusRequest?.target==="in"||focusRequest?.target==="out") {
        const detail=target.querySelector<HTMLDetailsElement>(".device-detail");if(detail)detail.open=true;
        const diagnosis=target.querySelector<HTMLDetailsElement>(".cm-station-diagnosis");
        if(diagnosis) diagnosis.open=true;
      }
      panel=document.querySelector<HTMLElement>(".lux-dock[data-open=true] .lux-panel");
      const bounds=target.getBoundingClientRect();
      if(panel){
        const p=panel.getBoundingClientRect();
        const overlap=bounds.left<p.right&&bounds.right>p.left&&bounds.top<p.bottom&&bounds.bottom>p.top;
        if(overlap||bounds.top<0||bounds.bottom>innerHeight||innerWidth<=700){
          panel.removeAttribute("data-focus-return");
          panel.setAttribute("data-focus-position","right");
        }
      }
      const p=panel?.getBoundingClientRect();
      const sheet=!!(p&&bounds.left<p.right&&bounds.right>p.left&&panel?.hasAttribute("data-focus-position"));
      const visibleBottom=sheet&&p?Math.max(90,p.top-18):innerHeight-24;
      const y=bounds.height>visibleBottom-50?60:Math.max(50,(visibleBottom-bounds.height)/2);
      if(bounds.top<40||bounds.bottom>visibleBottom)window.scrollTo({top:Math.max(0,scrollY+bounds.top-y),behavior:reduced?"auto":"smooth"});
      const movingSince=performance.now();
      let lastTop=NaN,lastLeft=NaN,lastWidth=NaN,stable=0;
      function settle(){
        if(stopped||!target?.isConnected)return;
        const box=target.getBoundingClientRect();
        if(Math.abs(box.top-lastTop)<.6&&Math.abs(box.left-lastLeft)<.6&&Math.abs(box.width-lastWidth)<.6)stable++;else stable=0;
        lastTop=box.top;lastLeft=box.left;lastWidth=box.width;
        const elapsed=performance.now()-movingSince;
        if(!reduced&&elapsed<900&&(elapsed<260||stable<5)){frameId=requestAnimationFrame(settle);return;}
        const origin=document.querySelector(".lux-dock[data-open=true] .lux-header-mark")??document.querySelector(".lux-trigger");
        if(!reduced&&!document.hidden&&origin&&box.bottom>0&&box.top<visibleBottom&&box.right>0&&box.left<innerWidth){
          const o=origin.getBoundingClientRect(),x=o.left+o.width/2,y=o.top+o.height/2;
          const dx=Math.min(innerWidth-8,Math.max(8,box.right))-x;
          const dy=Math.min(visibleBottom-8,Math.max(8,box.top+Math.min(28,box.height/2)))-y;
          ray=document.createElement("span");
          ray.className="lux-focus-ray";
          ray.style.setProperty("--ray-angle",Math.atan2(dy,dx)+"rad");
          Object.assign(ray.style,{left:x+"px",top:y+"px",width:Math.hypot(dx,dy)+"px"});
          ray.setAttribute("aria-hidden","true");document.body.append(ray);
        }
        target.classList.remove("lux-highlight");
        void target.offsetWidth;
        target.classList.add("lux-highlight");
        timer=window.setTimeout(()=>{target?.classList.remove("lux-highlight");ray?.remove();restorePanel();},3600);
      }
      frameId=requestAnimationFrame(settle);
    }
    frameId=requestAnimationFrame(find);
    return ()=>{stopped=true;cancelAnimationFrame(frameId);clearTimeout(timer);target?.classList.remove("lux-highlight");ray?.remove();restorePanel();};
  },[focusRequest,page]);
  const luxFocus=(target:Target,plan?:Plan)=>{
    if(denied||!canOpenTarget(target,Boolean(eventId),authReady,create)) return;
    if(target==="new-event") {setCreate(true);setFocusRequest(null);return;}
    const proposed=Boolean(plan?.operation||plan?.schedule);
    if(proposed&&(!ready||!day||activeDay?.id!==eventId||!activeDay.verified||mode!=="live")) return;
    if(page==="home") homeScroll.current=window.scrollY;
    setDirection(target==="records"?plan?.role:undefined);
    setViewStation(target==="in"||target==="out"?{scope,role:target}:undefined);
    if(target==="compare"||target==="graph"){setDataTab(target==="compare"?1:0);setPage("analysis");}
    else if(target==="in"||target==="out"||target==="stations"){setDeviceTab(0);setPage("stations");}
    else setPage(target==="occupancy"?"home":target);
    setFocusMessage("");
    setFocusRequest({target,plan,stamp:Date.now(),
      proposalScope:proposed?scope:undefined,proposalVersion:proposed?day?.version:undefined});
  };
  const luxProposal=matchesProposal(focusRequest,scope,day?.version,
    ready&&!working&&mode==="live"&&activeDay?.id===eventId&&activeDay.verified===true)?focusRequest?.plan:undefined;
  useEffect(()=>{
    if(focusRequest?.proposalScope&&!luxProposal) setFocusRequest(null);
  },[focusRequest,luxProposal]);
  const lastUpdate = denied ? undefined : data?.operations.lastChangeAt;
  useEffect(()=>{
    function closeEventPicker(e:PointerEvent) {
      const picker=eventMenu.current;
      if(picker?.open&&e.target instanceof Node&&!picker.contains(e.target)) picker.open=false;
    }
    function dismiss(e:KeyboardEvent) {
      const picker=eventMenu.current;
      if(e.key!=="Escape"||!picker?.open) return;
      picker.open=false;
      picker.querySelector("summary")?.focus();
    }
    document.addEventListener("pointerdown",closeEventPicker);
    document.addEventListener("keydown",dismiss);
    return ()=>{document.removeEventListener("pointerdown",closeEventPicker);document.removeEventListener("keydown",dismiss);};
  },[]);

  async function perform(task: () => Promise<unknown>, success: string, deniedMessage?:string) {
    if (!ready || submitting.current) return;
    const current = scope;
    submitting.current = true;
    setWorking(true);setNotice("");
    try {
      await bounded(task());
      if (activeScope.current === current) setNotice(success);
    } catch(error) {
      if (activeScope.current === current) setNotice(permissionDenied(error)
        ? deniedMessage ?? "権限が変更されたか、他の端末で先に更新されました。再確認してください。"
        : error instanceof Error && !("code" in error) ? error.message
        : "更新を確認できませんでした。表示を確認してから再試行してください。");
      if (permissionDenied(error)) recheck();
    } finally {submitting.current=false;setWorking(false);}
  }
  const selectDay = (next:string,nextMode:CounterMode) => {
    setFocusRequest(null);setEventId(next);setMode(nextMode);
    if (eventMenu.current) eventMenu.current.open=false;
  };
  const switchError="受付の切断を確認できないため切り替えを中止しました。通信と管理者権限を確認してください。";
  const choose = async (next:string,nextMode=mode) => {
    if(submitting.current||creating.current)return;
    setNotice("");
    if(next===eventId||!eventId){selectDay(next,nextMode);return true;}
    if(!authReady||!navigator.onLine){setNotice(switchError);return;}
    submitting.current=true;setWorking(true);
    setNotice("受付端末の接続を解除しています…");
    try{
      const count=await disconnectReception();
      selectDay(next,nextMode);
      setNotice(count?("受付"+count+"台の承認を解除しました。接続には再申請が必要です。"):"");
      return true;
    }catch{setNotice(switchError);}
    finally{submitting.current=false;setWorking(false);}
  };
  const homeScroll=useRef(0);
  const [recordFilter,setRecordFilter]=useState<"in"|"out"|"all">("all");
  const [viewStation,setViewStation]=useState<{scope:string;role:"in"|"out"}>();
  const [chartSelection,setChartSelection]=useState<{scope:string;at:number|undefined}>();
  const selectChartAt=useCallback((at:number|undefined)=>{
    setChartSelection(at===undefined?undefined:{scope,at});
  },[scope]);
  const [direction,setDirection]=useState<"in"|"out"|undefined>(undefined);
  const content=useRef<HTMLElement>(null);
  const transitionOrigin=useRef<DOMRect|undefined>(undefined);
  const detailSurface=useRef<HTMLDivElement>(null);
  const navigate = (next:Page,detail?:"in"|"out"|"peak") => {
    if(page==="home"&&next!=="home") {
      homeScroll.current=window.scrollY;
      const selected=document.activeElement;
      transitionOrigin.current=selected instanceof HTMLElement&&selected.matches(".cm-row-link,.cm-metric-action,.cm-chart-link,.cm-status-action")
        ?selected.getBoundingClientRect():undefined;
    }
    if(next==="analysis")setDataTab(0);
    if(next==="stations")setDeviceTab(0);
    setInbox(false);
    setDirection(next==="records"&&(detail==="in"||detail==="out")?detail:undefined);
    setViewStation(next==="stations"&&(detail==="in"||detail==="out")?{scope,role:detail}:undefined);
    if(next==="stations"&&(detail==="in"||detail==="out")) setFocusRequest({target:detail,stamp:Date.now()});
    else if(next==="analysis"&&detail==="peak"&&peakPoint!=null) {
      const center=Math.floor((peakPoint+32400000)%86400000/60000);
      setFocusRequest({target:"graph",stamp:Date.now(),plan:{intent:"graph",focus:true,readOnly:true,period:{from:Math.max(0,center-15),to:Math.min(1440,center+15)}}});
    } else setFocusRequest(null);
    setPage(next);setNotice("");
  };
  const peak=useMemo(()=>analysis?.timeline.reduce<{at:number;occupancy:number}|null>(
    (best,row)=>row.occupancy>(best?.occupancy??0)?row:best,null),[analysis?.timeline]);
  const peakPoint=peak?.at;
  useEffect(()=>{
    if(page==="home"&&!focusRequest) window.scrollTo(0,homeScroll.current);
    else if(!focusRequest) {window.scrollTo(0,0);content.current?.focus({preventScroll:true});}
    const origin=transitionOrigin.current;
    transitionOrigin.current=undefined;
    const surface=detailSurface.current;
    if(!origin||!surface||window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const frame=surface.getBoundingClientRect();
    const x=Math.max(0,Math.min(frame.width,origin.left+origin.width/2-frame.left));
    const y=Math.max(0,Math.min(frame.height,origin.top+origin.height/2-frame.top));
    const animation=surface.animate?.([
      {clipPath:`inset(${y}px ${frame.width-x}px ${frame.height-y}px ${x}px round 14px)`,opacity:.6},
      {clipPath:"inset(0 0 0 0 round 0)",opacity:1},
    ],{duration:240,easing:"cubic-bezier(.2,.75,.25,1)"});
    return ()=>animation?.cancel();
  },[page]);
  async function registerEvent(draft:EventDraft,keepSelection=false) {
    if (!authReady || creating.current || submitting.current) return {ok:false,text:"管理端末の承認と処理中の操作を確認してください。"};
    creating.current=true;setCreateBusy(true);setNotice("");
    const finish=(ok:boolean,text:string)=>{setNotice(text);return {ok,text};};
    try {
      const dayId=await createCounterSeries(draft);
      // Creating a future event in chat must not revoke the running reception.
      if(!keepSelection&&eventId){
        try{await disconnectReception();}
        catch{setCreate(false);return finish(true,"イベントは作成済みです。"+switchError);}
      }
      if(!keepSelection||!eventId){selectDay(dayId,"live");setPage("event");setCreate(false);}
      const published=await publishCounterEnrollment(dayId).then(()=>true,()=>false);
      return finish(true,"「"+draft.name.trim()+"」を作成しました。"+
        (published?"受付端末から接続を申請できます。":"接続申請の受付を開始できませんでした。「端末」で確認してください。")+
        (keepSelection&&eventId?"現在の開催日と受付の接続はそのままです。":""));
    } catch(error) {
      return finish(false,error instanceof Error&&!("code" in error)?error.message:"イベントの保存を確認できません。再試行前にイベント一覧を確認してください。");
    } finally {creating.current=false;setCreateBusy(false);}
  }
  const saveNew=async(draft:EventDraft)=>(await registerEvent(draft)).ok;
  async function confirmMoveEvent(item:ArchivedSeries,restore:boolean){
    if(!canUse(restore?"recover":"trash"))return "この操作は管理者のみ実行できます。";
    if(!authReady||submitting.current||creating.current||!navigator.onLine)return "接続と端末の承認を確認してください。";
    const description="「"+item.name+"」"+String.fromCharCode(10)+item.venue+"　"+item.dates.join("、");
    if(!window.confirm(description+(restore?
      "\nイベントを復元しますか？ 受付の再開は「端末」から行えます。":
      "\n全日程をゴミ箱に移しますか？ 受付の接続申請を停止し、記録は復元用に残します。")))return "キャンセルしました。変更はありません。";
    return moveEvent(item,restore);
  }
  // Dashboard dialogs and Luxnora reviews collect consent separately. Both
  // paths recheck the current actor and use the same server transactions.
  async function moveEvent(item:ArchivedSeries,restore:boolean){
    if(!canUse(restore?"recover":"trash")||!authReady||working||submitting.current||creating.current||!navigator.onLine)
      return {ok:false,text:"接続と管理者権限を確認してください。"};
    submitting.current=true;setWorking(true);setNotice("");
    try{
      const next=restore?item.id+"_"+item.dates[0]:item.id!==series?.id?eventId:
        catalog?.days.find(d=>d.eventId!==item.id)?.id??"";
      await changeEventTrash(item,restore);
      if(next!==eventId)selectDay(next,"live");
      const message="「"+item.name+"」を"+(restore?"復元しました。":"ゴミ箱に移しました。");
      setNotice(message);return {ok:true,text:message};
    }catch(err){
      const message=err instanceof Error&&!("code" in err)?err.message:"変更を確認できません。通信状況と権限を確認してください。";
      setNotice(message);fetchEvents();return {ok:false,text:message};
    }finally{submitting.current=false;setWorking(false);}
  }
  async function confirmPurge(item:ArchivedSeries,force=false){
    const cancelled={ok:false,text:"完全削除を開始していません。"};
    if(!canUse("purge")||!authReady||working||submitting.current||creating.current)return cancelled;
    if(!navigator.onLine){setNotice("オンラインで完全削除してください。");return cancelled;}
    if(force&&window.prompt("強制削除すると、開催中でも全日程の受付が停止し、未同期の記録は取り込めません。復元できません。\n"+
      item.venue+"　"+item.dates.join("、")+"\n確認のため「"+item.name+"」と入力してください。")!==item.name)return cancelled;
    const action=force?"強制削除":item.purging?"完全削除を再開":"完全に削除";
    if(!window.confirm("「"+item.name+"」を"+action+"しますか？\n"+item.venue+"　"+item.dates.join("、")+
      "\n全開催日とサーバー上の計測記録、受付端末の登録・操作履歴を削除します。開始後は復元できません。端末内の記録は残ります。"))return cancelled;
    return purge(item,force);
  }
  async function purge(item:ArchivedSeries,force:boolean){
    if(!canUse("purge")||!authReady||working||submitting.current||creating.current||!navigator.onLine)
      return {ok:false,text:"接続と管理者権限を確認してください。完全削除は開始していません。"};
    submitting.current=true;setWorking(true);setNotice("「"+item.name+"」を完全削除しています…");
    try{
      await purgeCounterEvent(item,message=>{
        setRemoval({id:item.id,message});
        setNotice("「"+item.name+"」　"+message);
      },force);
      setRemoval(undefined);
      setCatalog(previous=>previous?{...previous,trash:previous.trash?.filter(t=>t.id!==item.id)}:previous);
      const text="「"+item.name+"」を完全に削除しました。";
      setNotice(text);return {ok:true,text};
    }catch(error){
      const code=(error as {code?:string})?.code;
      const reason=code==="permission-denied"?"削除権限を確認できません。":code==="resource-exhausted"?"サーバーの利用上限に達しました。":
        code?"通信エラー（"+code+"）。":error instanceof Error?error.message:"削除結果を確認できません。";
      const message=reason+" 一覧を更新してから再試行してください。";
      setRemoval({id:item.id,message,error:true});
      setNotice(message);return {ok:false,text:message};
    }finally{submitting.current=false;setWorking(false);}
  }
  const eventDays=catalog?.days.filter(d=>d.eventId===series?.id)??[];
  const blocked=eventDays.some(d=>!["prepare","finished"].includes(d.id===day?.id?day.stage:d.stage));
  const trashPanel=!!catalog?.trash?.length&&<details className="event-trash" open={page==="luxnora"||undefined}>
    <summary>ゴミ箱（{catalog.trash.length}件）</summary>
    {catalog.trash.map(item=><div key={item.id} className="pcs-row">
      <div><strong>{item.name}</strong><p className="cm-caption">{item.venue}　{item.dates.join("、")}</p>
      {removal?.id===item.id&&<p role={removal.error?"alert":"status"} className={removal.error?"cm-warning":"cm-caption"}>{removal.message}</p>}</div>
      {item.purging?<small>完全削除中・復元不可</small>:canUse("recover")&&<button disabled={!authReady||working} onClick={()=>void confirmMoveEvent(item,true)}>復元</button>}
      {canUse("purge")&&<button style={{color:"#af2035"}} disabled={!authReady||working} onClick={()=>void confirmPurge(item)}>{removal?.id===item.id&&!removal.error?"削除中…":item.purging?"削除を再開":"完全に削除"}</button>}
    </div>)}
  </details>;

  function shortcut(input:string):Promise<string>|undefined{
    const text=input.normalize("NFKC").replace(/[\s。!?]/g,"");
    const answer=(msg:string)=>Promise.resolve(msg);
    if(create)return;
    if(/^設定(?:画面)?を開いて$/.test(text)){navigate("settings");return answer("設定を開きました。")}
    if(/^(?:接続)?申請を(?:確認して|見せて)$/.test(text)){
      return answer("承認待ちは"+requests+"件です。");
    }
    if(!eventId||denied)return;
    if(/^(?:受付)?端末の状況を確認して$/.test(text)){
      return answer(stations.map(s=>roleTitle[s.role]+"・"+s.name+"　"+stationState(s,now)+"　未同期 "+(s.pending??"不明")+"件").join("\n")||"接続済みの受付端末はありません。");
    }
    if(/^(?:認識信頼度|認識精度)が低い端末はある$/.test(text)){
      const scores=stations.flatMap(st=>{
        const observed=analysis?.effective.filter(p=>p.device===st.device&&!p.invalid).map(p=>parseFloat(confidence(p))).filter(Number.isFinite)??[];
        return observed.length?[roleTitle[st.role]+"　平均 "+(observed.reduce((a,b)=>a+b,0)/observed.length).toFixed(1)+"%（"+observed.length+"回）"]:[];
      });
      return answer(scores.length?scores.join("\n")+"\n検出モデルの信頼度です。計測の正答率とは異なります。":"信頼度を記録した通過がまだありません。");
    }
  }
  const eventSuggestions:LuxnoraEventProvider=async draft=>previousOperation(catalog,draft);

  const updating = Object.values(data ?? initialData()).some(part => part.source === "pending");
  const status = denied ? "権限を再確認中" : ready ? "接続済み" : updating ? "同期を確認中" : "現在の同期を確認できません";

  const chat=beta&&page==="luxnora"&&!create;
  const home=page==="home"&&!create;
  const live=ready&&mode==="live"&&(day?day.stage==="open":config?.opened!=null&&config.closed==null);
  const remaining=live&&day?Math.ceil((Date.parse(day.date+"T"+day.end+":00+09:00")-now)/60000):0;
  const stage=!authReady?"オフライン":!eventId?"":!ready?status:mode==="test"?"試験":live?"開催中":day?stageLabels[day.stage]:config?.closed!=null?"計測終了":status;
  const openRequests=()=>{setCreate(false);navigate("stations");setDeviceTab(2);};
  // A just-committed operation can be newer than the last 10-second UI tick.
  // Never let an export cut off records already included in this analysis.
  usePublish(ready&&mode==="live"&&day&&analysis?eventId:"",eventName+" · "+(day?.date??""),analysis);
  const reportNow=Math.max(now,analysisTime);
  const summaryData={scope,sealed,name:eventName,venue:series?.venue,mode,now:reportNow,config,day,stations,analysis,prediction,current,
    ledgerFromServer:data?.operations.source==="server",stationsFromServer:data?.stations.source==="server"};
  const problems=useMemo(()=>detect(summaryData,invalidRows),[data,analysis,mode,now,invalidRows]);
  const synced=mode==="live"&&ready&&!invalidRows&&pending===0&&analysis?.occupancy===0&&analysis.issues.length===0&&
    day?.stage==="finished"&&day.ended!=null&&config?.closed===day.ended&&
    stations.every(station=>station.mode==="live"&&station.pending===0&&(station.lastSeen??0)>=day.ended!);
  const actionContext={
    ready:ready&&nativeDay&&activeDay?.id===eventId&&activeDay.verified,
    admin,synced,unreadable:invalidRows,venue:series?.venue,pending:pendingStations,
  };
  const canAct=()=>authReady&&!denied&&!create&&!submitting.current&&!creating.current&&
    navigator.onLine&&activeScope.current===scope&&counterAuth("manager").currentUser?.uid===manager.uid;
  const unavailable="状態が変わりました。開催日・通信と管理端末の承認を確認してください。";
  function renderManagement(prompt:ManagementPrompt){
    const a=prompt.action;
    const done=(text:string)=>({ok:true,text});
    const fail=(text:string)=>({ok:false,text});
    let choices:Choice[]=[],note="",blockedMessage="",button="";
    const one=(label:string,run:Choice["run"],content?:Choice["content"])=>{
      choices=[{label,key:JSON.stringify([a.op,scope,day?.version,manager.uid,manager.role,label]),match:true,run,content}];
    };
    const context=eventName+" · "+(day?.date??"")+" · "+modeTitle[mode];
    if(requiresAdmin(a.op)&&!admin)
      blockedMessage="この操作は管理者のみ実行できます。";
    else switch(a.op){
      case "select":{
        note="別の開催日に切り替えると、受付端末の承認を解除します。再接続には再申請が必要です。";
        button="開催日を切り替える";
        choices=(catalog?.days??[]).map(d=>{
          const item=catalog?.series.find(s=>s.id===d.eventId);
          return {key:JSON.stringify([d.id,d.version,item?.name,item?.venue]),label:[item?.name,item?.venue,d.date].join(" · "),
            match:!!(a.name||a.date)&&(!a.name||item?.name===a.name)&&(!a.date||a.date===d.date),
            disabled:d.id===eventId?"現在選択中の開催日です。":"",
            run:async()=>await choose(d.id,"live")?done("開催日を切り替えました。"):fail(switchError)};
        });
        break;
      }
      case "trash":case "restoreEvent":case "purge":case "forcePurge":{
        const force=a.op==="forcePurge",removing=a.op==="trash"||force,permanent=a.op==="purge"||force;
        const items=removing?(catalog?.series??[]).map(s=>({...s,dates:(catalog?.days??[]).filter(d=>d.eventId===s.id).map(d=>d.date).sort()})):catalog?.trash??[];
        const deletionNote="サーバー上の記録、受付の登録と操作履歴も削除します。端末内の記録は残ります。";
        const forceNote="開催中の受付も停止し、全日程と記録を強制削除します。復元できません。"+deletionNote+"未同期の記録は取り込めなくなります。";
        note=force?forceNote:permanent?"全日程の記録を完全に削除します。復元できません。"+deletionNote:
          (removing?"全日程をゴミ箱に移します。記録は復元できます。":"全日程を復元します。")+" 対象イベントの受付は再申請が必要です。";
        button=force?"全日程を強制削除":permanent?"完全に削除":removing?"全日程をゴミ箱に移す":"全日程を復元";
        choices=items.filter(item=>(!a.name||item.name===a.name)&&(!a.date||item.dates.includes(a.date))).map((item:ArchivedSeries)=>{
          const days=catalog?.days.filter(d=>d.eventId===item.id)??[];
          const running=days.some(d=>!["prepare","finished"].includes(d.id===day?.id?day.stage:d.stage));
          return {key:JSON.stringify([item,days.map(d=>d.version)]),label:item.name+" · "+item.venue+(permanent?" · "+item.id.slice(-6):""),detail:item.dates.join("、"),
            confirmName:permanent?item.name:undefined,
            forceReview:a.op==="trash"&&running?{note:forceNote,confirmName:item.name,run:()=>purge(item,true)}:undefined,
            button:item.purging&&permanent?"完全削除を再開":button,
            match:!prompt.source.startsWith("管理者操作 · ")&&(!!a.name||!!a.date||removing&&item.id===series?.id),
            disabled:removing&&(!days.length||(!force&&running))?"全日程が準備中または終了済みのときに削除できます。":
              !permanent&&item.purging?"完全削除を開始したため復元できません。":"",
            run:()=>permanent?purge(item,force):moveEvent(item,!removing)};
        });
        break;
      }
      case "reapprove":
        if(!day||!actionContext.ready||!summaryData.stationsFromServer){blockedMessage=unavailable;break;}
        return <ReapprovalReview prompt={prompt} evidence={summaryData} stations={allStations} canAct={canAct}/>;
      case "role":case "revoke":case "preview":{
        if(!actionContext.ready||!summaryData.stationsFromServer)blockedMessage=unavailable;
        const revoke=a.op==="revoke",preview=a.op==="preview";
        note=context;
        if(revoke)note+="\n旧端末が現地で停止していることを確認してください。未同期分は送信できなくなります。";
        else if(!preview)note+="\n停止・同期済みの端末が対象です。旧方向での未同期記録がないことを確認してください。";

        button=revoke?"停止を確認して承認を解除":"停止と同期を確認して役割変更";
        const targets=preview?stations.filter(s=>s.mode===mode):namedTargets(stations,prompt.source);
        choices=targets.map(s=>{
          const role=s.role==="in"?"out":"in";
          return {key:JSON.stringify([day?.version,s.uid,s.device,s.role,s.updatedAt,s.name]),
            label:roleTitle[s.role]+" · "+s.name,match:a.side?s.role===a.side:
              !preview&&!prompt.source.startsWith("管理者操作 · ")&&targets.length===1&&prompt.source.includes(s.name),
            detail:!preview&&!revoke?"変更後　"+roleTitle[role]:"",
            disabled:preview||revoke?"":day?.stage==="finished"?"開催日は終了しています。":
              stations.some(other=>other.role===role)?"変更先には別の端末が割り当てられています。":
              s.pending!==0||s.camera!==false||!s.lastSeen||Date.now()-s.lastSeen>freshMs?"停止と同期、端末の通信状態を確認してください。":"",
            content:preview?busy=><LiveView key={s.uid} day={eventId} station={s} enabled={ready&&!working} suggested={a.region} review={{canAct,finish:prompt.finish,busy}}/>:undefined,
            run:preview?undefined:async()=>{
              if(!day||!actionContext.ready)return fail(unavailable);
              await saveCounterStation(eventId,s.uid,revoke?{status:"revoked"}:{role},undefined,{dayVersion:day.version,station:s});
              return done("「"+s.name+"」の"+(revoke?"承認を解除しました。":"役割を"+roleTitle[role]+"に変更しました。"));
            }};
        });
        break;
      }
      case "approveManager":case "rejectManager":{
        const approve=a.op==="approveManager";
        if(!managerInbox.requests)blockedMessage="管理端末の申請を取得できません。";
        note="申請者と端末UIDを本人と照合してから選択してください。";
        button=approve?"副管理者として承認":"申請を却下";
        const applicants=namedTargets(managerInbox.requests??[],prompt.source);
        choices=applicants.map(request=>({
          key:JSON.stringify([request.uid,request.name,request.requestedAt.toMillis()]),
          match:!prompt.source.startsWith("管理者操作 · ")&&applicants.length===1&&prompt.source.includes(request.name),label:request.name+" · "+request.uid,detail:stamp(request.requestedAt.toMillis()),
          run:async()=>{
            await decideManagerRequest(request,approve?"approved":"rejected");
            return done("「"+request.name+"」の申請を"+(approve?"副管理者として承認しました。":"却下しました。"));
          }}));
        break;
      }
      case "removeMember":case "promoteMember":case "demoteMember":
      case "transfer":
        return <MemberReview manager={manager} prompt={prompt} canAct={canAct}/>;
      case "unverify":
        if(!actionContext.ready||!day?.finalized)blockedMessage="確定済みの開催日を選択してください。";
        button="集計確定を取り消す";
        one(context,async()=>{
          if(!day)return fail(unavailable);
          await operateCounterDay(day.id,day.version,"unverify",{empty:false,synced:false});
          return done("集計を確認待ちに戻しました。");
        });
        break;
      case "import":
        if(!ready||!operations||invalidRows)blockedMessage=unavailable;
        else if(config?.verified)blockedMessage="復元前に集計確定を取り消してください。";
        else if(!config||!restoreIsStopped(config))blockedMessage="復元前に計測を終了してください。";
        one(context,undefined,busy=><Suspense fallback={loadingPanel}><CounterRestorePanel key={scope} scope={eventId}
          mode={mode} name={eventName} config={config} rows={operations??[]} enabled={ready&&!working}
          review={{canAct,finish:prompt.finish,busy}}/></Suspense>);
        break;
      case "compare":
        if(!catalog){blockedMessage=unavailable;break;}
        return <Suspense fallback={loadingPanel}><ComparisonReview prompt={prompt} catalog={catalog} selectedId={day?.eventId} canAct={canAct}/></Suspense>;
      case "recordDetail":case "resolve":
        if(!actionContext.ready||!operations||!analysis||a.op==="resolve"&&(config?.verified||invalidRows)){blockedMessage=unavailable;break;}
        return <RecordReview prompt={prompt} evidence={summaryData} rows={operations} canAct={canAct} operator={manager.uid}/>;
      case "zoom": // Rendered locally by CloudChat without a write review.
        blockedMessage="グラフを再取得してください。";break;
      case "print":
        if(!analysis||!operations||config?.opened==null)blockedMessage="計測済みの開催日を選択してください。";
        one(context,undefined,analysis&&operations&&config?.opened!=null&&<Suspense fallback={loadingPanel}>
          <CounterAnalysisTools printOnly onPrinted={()=>prompt.finish(done("印刷ダイアログを開きました。保存の完了は端末で確認してください。"))} report={analysis} rows={operations} from={config.opened} to={config.closed??reportNow}
            mode={mode} scope={eventId} name={eventName} venue={series?.venue} current={summaryData.current} luxPeriod={a.period}/>
        </Suspense>);
        break;
      case "calm":case "beta":{
        const key=a.op==="calm"?"pcs-calm":betaKey;
        const value=String(a.enabled);
        one("この端末のみ · "+(a.enabled?"オン":"オフ"),async()=>{
          localStorage.setItem(key,value);
          if(a.op==="calm")document.body.toggleAttribute("data-calm",a.enabled);
          window.dispatchEvent(new StorageEvent("storage",{key,newValue:value}));
          return done("設定を"+(a.enabled?"オン":"オフ")+"にしました。");
        });
        break;
      }
      case "newChat":case "switchChat":case "deleteChat":case "chatModel":case "shareScreen":case "shareHistory":
        choices=prompt.chatChoices??[];
        if(!choices.length)blockedMessage="切り替えられる履歴がありません。";
        break;
      case "lock":one("この管理端末",async()=>{lock();return done("ロックしました。");});break;
      case "local":one("端末内の記録に移動します。",async()=>{location.assign("?local");return done("移動します。");});break;
      case "refresh":one("権限と最新のデータを再取得します。",async()=>{
        fetchEvents();retrySubscription(n=>n+1);managerInbox.retry();recheck();return done("再取得を開始しました。");
      });break;
      default:{const unsupported:never=a;return unsupported;}
    }
    return <ManagementReview {...prompt} choices={choices} canAct={canAct} blocked={blockedMessage} note={note} button={button||undefined}/>;
  }
  const controls:Controls={
    renderManagement,
    allowed:authReady&&!working&&!create&&!createBusy,context:actionContext,catalog,
    create:draft=>canAct()?registerEvent(draft,true):Promise.resolve(false),
    async dispatch(request,expected,monitor){
      if(!canAct()||!actionContext.ready)return {sent:false,ok:false,text:unavailable};
      return runRemote(summaryData,request,expected,monitor);
    },
    async manage(request,confirmation){
      if(!canAct()||!actionContext.ready)return {ok:false,text:unavailable};
      submitting.current=true;setWorking(true);setNotice("");
      try{
        const result=await bounded(applyChange(summaryData,actionContext,series,manager.uid,request,confirmation));
        // Changing stage can also change mode (and hence the chat's identity).
        if(request.kind==="day"&&result.ok&&["open","trial","prepare"].includes(request.operation))setNotice(result.text);
        return result;
      }catch(error){
        if(permissionDenied(error))recheck();
        return {ok:false,text:permissionDenied(error)?"権限または対象の状態が変わりました。最新の状態を確認してください。":
          error instanceof Error&&!("code" in error)?error.message:"保存結果を確認できません。再試行の前に最新の状態を確認してください。"};
      }finally{submitting.current=false;setWorking(false);}
    },
    async exportFile(request,signal){
      if(!canAct()||!ready||invalidRows)return {ok:false,text:invalidRows?"読み取れない記録があります。出力前に集計を確認してください。":unavailable};
      return exportRequestedFile(summaryData,eventId,series?.venue,operations,request,signal);
    },
    openTool({tool,period,direction:filter}){
      if(create||!authReady||denied)return;
      if(tool==="requests")return openRequests();
      if(tool==="create"){setCreate(true);return;}
      if(tool==="members"||tool==="history"){
        navigate("stations");setDeviceTab(tool==="history"?3:1);return;
      }
      if(tool==="report"||tool==="analysis"&&period!==undefined){
        navigate("analysis");setDataTab(3);
        if(period!==undefined)setFocusRequest({target:"graph",stamp:Date.now(),plan:{intent:"graph",focus:true,readOnly:true,period}});
        return;
      }
      if(tool==="records"||tool==="restore"){
        navigate("records",filter);
        if(period!==undefined)setFocusRequest({target:"records",stamp:Date.now(),plan:{intent:"records",focus:true,readOnly:true,period}});
        return;
      }
      if(tool==="alerts"){setInbox(true);return;}
      if(tool==="mode"&&eventMenu.current){eventMenu.current.open=true;return;}
      if(tool==="in"||tool==="out"){navigate("stations",tool);return;}
      if(tool==="compare"){navigate("analysis");setDataTab(1);return;}
      if(tool==="overview"){navigate("home");return;}
      if(tool==="menu"||tool==="schedule"||tool==="day"||tool==="trash"||tool==="mode")navigate("event");
      else navigate(tool);
    },
  };
  const recordPeriod=focusRequest?.target==="records"?focusRequest.plan?.period:undefined;
  function recordBounds(period?:Plan["period"]){
    if(period===undefined)return;
    if(config?.opened==null)return {from:0,to:0,untilExclusive:true};
    return luxRange(period,config.opened,Math.min(reportNow,config.closed??Infinity));
  }
  // Both entry points render the same components with the same authorization and writes.
  function renderSurface(page:Page,dataTab:number,deviceTab:number,create:boolean,feature?:ToolRequest,
    open?:(r:ToolRequest)=>void,back?:()=>void){
    const tool=feature?.tool;
    const go:typeof navigate=(next,detail)=>{
      if(!open)return navigate(next,detail);
      if(next==="stations"&&(detail==="in"||detail==="out"))return open({tool:detail});
      const destinations:Partial<Record<Page,Tool>>={home:"overview",analysis:"analysis",records:"records",stations:"stations",settings:"settings",event:"event"};
      open({tool:destinations[next]??"menu"});
    };
    return <>
        {catalogError&&<p role="alert" className="cm-warning">{catalogError} <button onClick={fetchEvents}>再試行</button></p>}
        {eventsError && <p role="alert" className="cm-warning">{eventsError} <button onClick={fetchEvents}>再試行</button></p>}
        {notice && <p role="status" className="cm-notice">{notice}</p>}
        {!authReady && <p className="cm-warning" role="status">管理端末の権限を現在確認できません。表示済みの情報は古い可能性があります。 <button onClick={recheck}>再確認</button></p>}
        <div ref={detailSurface} className={"cm-detail-surface"+(page==="home"&&!create?" cm-home-surface":"")}>

        {create ? <NewCounterEvent owner={manager.uid} busy={createBusy} onSave={saveNew} onClose={()=>feature?back?.():setCreate(false)} provider={suggest??eventSuggestions}/>
        : page === "settings" ? <><Preferences onBetaChange={enabled=>{setBeta(enabled);if(!enabled&&feature)setPage("home");}} manager={manager} status={status} lock={lock} open={go}/>{admin&&<Permissions actor={manager.uid} day={day?eventId:""} name={eventName+" "+(day?.date??"")}/>}</>
        : page==="stations"&&deviceTab===1?<MemberList key={manager.role} manager={manager} enabled={authReady && !working}/>
        : page==="stations"&&deviceTab===2&&!eventId&&canUse("enroll")?<ManagerRequestList memberOnly={!admin} {...managerInbox} enabled={authReady}/>
        : tool==="trash" ? (trashPanel||<p>ゴミ箱は空です。</p>)
        : feature&&!eventId&&tool!=="event"?<p>開催日を選択してください。 <button onClick={()=>open?.({tool:"mode"})}>開催日を選ぶ</button></p>
        : !eventId ? <section className="cm-section cm-start-card">{events?.length===0&&catalog?.days.length===0?<>
            {modern?<div className="first-event">
              <h2>計測の準備を始めましょう</h2>
              <ol>
                <li>イベント名と開催日を登録します。</li>
                <li>「端末」で接続申請を受け付け、入口・出口の端末を承認します。</li>
                <li>「イベント」で試験運用を始め、実際に通って確認します。</li>
              </ol>
            </div>:<><h2>イベントを作成</h2><p className="cm-caption">開催日を登録すると、受付端末の接続や試験運用を始められます。</p></>}
            <button className="cm-primary" disabled={!authReady||!canUse("event")} onClick={()=>feature?open?.({tool:"create"}):setCreate(true)}>新規イベントを作成</button>{page==="event"&&trashPanel}</>:<p className="cm-empty" role="status">イベントを読み込んでいます。</p>}</section>
        : denied ? <p className="cm-warning" role="alert">人数カウントの閲覧権限をサーバーで確認できません。 <button onClick={() => {recheck();retrySubscription(n=>n+1);}}>再確認</button></p>
        : <>
          {mode === "test" && page!=="home" && <p className="cm-test">試験運用　ここで表示・修正した内容は本番集計に含まれません。</p>}
          {(data?.operations.source === "error" || data?.config.source === "error" || data?.stations.source === "error") &&
            <p className="cm-warning" role="status">イベントの一部を取得できませんでした。 <button onClick={()=>retrySubscription(n=>n+1)}>再試行</button></p>}
          {invalidRows > 0 && <p className="cm-warning" role="status">読み取れないデータが {invalidRows}件あります。集計を確認してください。</p>}
          {page==="home"&&<Home key={scope} evidence={summaryData} requests={requests} openInbox={feature?()=>open?.({tool:"requests"}):openRequests} go={go} peak={peak} connected={ready}/>}
          {page==="analysis"&&dataTab===0&&<Summary key={scope} evidence={summaryData} go={go}/>}
          {page==="analysis"&&dataTab===3&&!analysis&&<p>計測を開始するとレポートを作成できます。</p>}
          {page==="analysis"&&(dataTab===3||feature?.period||focusRequest?.plan?.period)&&analysis&&operations&&config?.opened!=null&&<CounterAnalysisTools key={scope}
            onSelectAt={selectChartAt} luxPeriod={feature?feature.period:focusRequest?.target==="graph"?focusRequest.plan?.period:undefined} luxStamp={focusRequest?.stamp}
            report={analysis} rows={operations} from={config.opened} to={config.closed??reportNow} mode={mode} scope={eventId}
            name={eventName} venue={series?.venue} current={ready&&!invalidRows&&stationsCurrent&&pending===0}/>}
          {page==="analysis"&&dataTab===1&&catalog&&<div data-lux-focus="compare"><CounterComparison key={day?.eventId??"catalog"} catalog={catalog} initialSeriesId={day?.eventId} initialView="year"/></div>}

          {page==="stations"&&deviceTab===3&&<Activity key={scope} stations={allStations} day={eventId}/>}
          {page==="stations"&&deviceTab===2&&canUse("enroll")&&<ManagerRequestList memberOnly={!admin} {...managerInbox} enabled={authReady}/>}
          {page==="stations"&&deviceTab===0&&<div className="pcs-row"><h2>受付端末</h2><button disabled={!ready||working||day?.stage==="finished"} onClick={()=>void perform(()=>publishCounterEnrollment(eventId),"接続申請を受け付けています。受付画面で開催日を再確認してください。")}>接続申請を受け付ける</button></div>}
          {page==="stations"&&(deviceTab===0||deviceTab===2)&&<StationList expand={tool==="in"||tool==="out"?tool:undefined} onDetail={(role,open)=>setViewStation(prior=>open?{scope,role}:prior?.role===role?undefined:prior)} totals={analysis?.effective??[]} stations={deviceTab===2&&day?.stage==="finished"?[]:allStations} pendingOnly={deviceTab===2} mode={mode} now={now} admin={canUse("pair")} assign={canUse("assign")} release={canUse("release")} dedicated={nativeDay} finished={day?.stage==="finished"} enabled={ready&&!working}
            loading={data?.stations.source === "pending" || !data} perform={perform} eventId={eventId} version={day?.version} />}
          {page === "records" && tool!=="restore" && <div data-lux-focus="records"><Records manual={canUse("manual")} revise={canUse("revise")} range={recordBounds(feature?feature.period:recordPeriod)} report={analysis} onFilter={setRecordFilter} key={scope+":"+(feature?.direction??direction??"all")+":"+(focusRequest?.stamp??0)} initialDirection={feature?.direction??direction} eventId={eventId} mode={mode} rows={operations ?? []} enabled={ready&&!working}
            loading={data?.operations.source==="pending" || !data} perform={perform} now={now} /></div>}
          {page==="records"&&tool!=="records"&&canUse("unverify")&&config?.verified&&<section className="cm-section">
            <h2>確定済みの集計を再確認</h2>
            <p>JSONからの復元前に、集計を確認待ちへ戻してください。開催日と計測端末は閉場したままです。</p>
            <button disabled={!ready||working||nativeDay&&(activeDay?.id!==eventId||!activeDay.verified)} onClick={()=>{
              if (!window.confirm("この日の集計を確認待ちに戻しますか？ 復元後に記録を確認し、再度確定できます。")) return;
              void perform(()=>nativeDay&&day
                ? operateCounterDay(day.id,day.version,"unverify",{empty:false,synced:false})
                : saveCounterConfig(eventId,mode,{...config,verified:false},config),"集計を確認待ちに戻しました。");
            }}>集計確定を取り消す</button>
          </section>}
          {page==="records"&&tool!=="records"&&canUse("backup")&&<CounterRestorePanel key={scope} scope={eventId} mode={mode} name={eventName}
            config={config} rows={operations??[]} enabled={ready&&!working}/>}
          {page==="event"&&(!feature||tool==="event")&&<section className="cm-section"><div className="pcs-row"><h2>イベント管理</h2><button className="cm-primary" disabled={!authReady||!canUse("event")} onClick={()=>feature?open?.({tool:"create"}):setCreate(true)}>＋ 新規作成</button></div>
            {catalog?.days.map(d=><button className="plain" key={d.id} aria-current={d.id===eventId?"true":undefined} onClick={()=>choose(d.id,"live")}>{catalog.series.find(row=>row.id===d.eventId)?.name}　{d.date}　{d.start}–{d.end}　{stageLabels[d.id===eventId&&day?day.stage:d.stage]}</button>)}
            {(canUse("purge")||canUse("trash"))&&series&&<div className="event-remove">
              <button style={{color:"#af2035"}} disabled={!canUse("purge")||!authReady||working||!eventDays.length} onClick={()=>void confirmPurge({...series,dates:eventDays.map(d=>d.date).sort()},true)}>全日程を強制削除</button>
              <button disabled={!canUse("trash")||!authReady||working||blocked||!ready} onClick={()=>void confirmMoveEvent({...series,dates:eventDays.map(d=>d.date).sort()},false)}>ゴミ箱に移す</button>
              <p className="cm-caption">{blocked?"全日程が準備中または終了済みのときに削除できます。":"「"+series.name+"」の全日程が対象です。削除後はゴミ箱から復元できます。"}</p>
            </div>}
            {trashPanel}</section>}
          {tool==="schedule"&&(!series||!day)&&<p>この開催日では予定を編集できません。</p>}
          {tool==="compare"&&!catalog&&<p>比較データを読み込んでいます。</p>}
          {page==="event"&&(!feature||tool==="schedule")&&series&&day&&<CounterScheduleEditor key={day.id+"/"+series.name+"/"+series.venue+"/"+day.start+"/"+day.end}
            initiallyOpen={tool==="schedule"} suggestion={feature?feature.schedule:luxProposal?.schedule} suggestionId={focusRequest?.stamp}
            series={series} day={day} enabled={canUse("schedule")&&ready&&!working&&activeDay?.id===eventId&&activeDay.verified}
            onSave={fields=>{void perform(()=>editCounterSchedule(series,day,fields),"イベント情報を保存しました。");}}/>}
          {page === "event" && (!feature||tool==="day") && <div data-lux-focus="event">{nativeDay && day ? <CounterDayPanel key={day.id+"/"+day.version} day={day} now={now}
            proposal={feature?feature.operation:luxProposal?.operation} proposalId={focusRequest?.stamp}
            canOperate={ready&&!working&&activeDay?.id===eventId&&activeDay.verified} stations={stations}
            synced={synced}
            goStations={()=>go("stations")}
            onAction={(command,review)=>{if(!canUse(command==="finish"||command==="verify"?command:"operate")){setNotice("この操作は権限設定で制限されています。");return;}setFocusRequest(null);void perform(()=>operateCounterDay(day.id,day.version,command,review),
              command==="finish"?"開催日を終了し、すべての受付端末の承認を解除しました。":"操作を保存しました。端末の通信状況を確認してください。",
              command==="finish"&&!admin?"受付端末を解除できませんでした。管理者の端末で開催日を終了してください。":undefined);}}
          /> : <EventControls key={scope+"/"+data?.config.serverAt} eventId={eventId} mode={mode} config={config}
            enabled={ready&&!working&&!nativeDay} admin={admin} perform={perform} />}</div>}
        </>}</div>
    </>;
  }
  function renderTool(feature:ToolRequest,open:(request:ToolRequest)=>void,back:()=>void){
    const {tool}=feature;
    if(tool==="alerts")return <section className="cm-section">
      <p role="status">{status}　未同期 {pending}件</p>
      <button className="plain" onClick={()=>open({tool:"requests"})}>承認待ち　{requests}件 ›</button>
      {problems.map((f,i)=><button key={i} className="plain"
        onClick={()=>open({tool:f.target})}>{f.title}　{f.uid?stations.find(s=>s.uid===f.uid)?.name:""}　{f.advice} ›</button>)}
      {!problems.length&&<p>{!ready?"接続状況を確認できません。":"現在、要確認の通知はありません。"}</p>}
    </section>;
    if(tool==="mode")return <section className="cm-section">
      <div className="cm-form">
        <label>開催日<select value={eventId} onChange={e=>choose(e.target.value,"live")}>
          {!eventId&&<option value="" disabled>選択してください</option>}
          {catalog?.days.map(d=><option key={d.id} value={d.id}>{catalog.series.find(row=>row.id===d.eventId)?.name}　{d.date}</option>)}
          {events?.filter(e=>!catalog?.days.some(d=>d.id===e.id)).map(e=><option key={e.id} value={e.id}>{e.name}　{e.date}</option>)}
        </select></label>



      </div>
      <p>切り替えると、選んだ開催日のチャット履歴が表示されます。</p>
      <button onClick={()=>open({tool:"create"})}>新規イベントを作成</button>
    </section>;
    if(tool==="restore"&&!canUse("backup"))return <p>記録の復元には管理者権限が必要です。</p>;


    const screens:Record<Exclude<Tool,"mode"|"alerts">,[Page,number?,number?]>={
      menu:["home"],overview:["home"],analysis:["analysis"],compare:["analysis",1],report:["analysis",3],
      records:["records"],restore:["records"],stations:["stations"],in:["stations"],out:["stations"],
      members:["stations",0,1],requests:["stations",0,2],history:["stations",0,3],
      event:["event"],create:["event"],trash:["event"],schedule:["event"],day:["event"],settings:["settings"],
    };
    const [view,tab=0,device=0]=screens[tool];
    return renderSurface(view,tab,device,tool==="create",feature,open,back);
  }
  return <div className="cm-shell" data-home={home||undefined}>
    <a className="cm-skip" href="#cm-content">内容へ移動</a>
    <div className="cm-main">
      <main data-chat={chat||undefined} ref={content} aria-busy={working||createBusy} data-editing={create||undefined} id="cm-content" tabIndex={-1}>
        {!chat&&<header className="festival-header">
          <details className="cm-picker" ref={eventMenu}><summary>{eventName}</summary>
            <div className="cm-picker-menu">
              <label>イベントを検索<input type="search" value={search} onChange={e=>setSearch(e.target.value)}/></label>
              <button className="cm-primary" disabled={!authReady||!canUse("event")} onClick={()=>{setCreate(true);if(eventMenu.current)eventMenu.current.open=false;}}>新規作成</button>
              {catalog?.series.filter(item=>(item.name+" "+item.venue).includes(search.trim())).map(item=><div className="cm-event-option" key={item.id}>
                <strong>{item.name}</strong><p>{item.venue}</p>
                {catalog.days.filter(row=>row.eventId===item.id).sort((a,b)=>a.date.localeCompare(b.date)).map(row=><button
                  key={row.id} aria-current={eventId===row.id?"true":undefined} onClick={()=>{choose(row.id,"live");navigate("home");}}>
                  {row.date}　{stageLabels[row.id===day?.id ? day.stage : row.stage]}
                </button>)}
              </div>)}
              {events?.filter(item=>(item.name+" "+item.date).includes(search.trim())).map(item=><div className="cm-event-option" key={item.id}>
                <button aria-current={eventId===item.id?"true":undefined} onClick={()=>{choose(item.id,"live");navigate("home");}}>
                  {item.name}　{item.date} <small>従来のイベント</small>
                </button>
              </div>)}
            </div>
          </details>
          {!home&&<span className="festival-stage" data-live={live}>{stage}</span>}
          <button className="bell" aria-label={requests+problems.length?"通知　承認待ち"+requests+"件、要確認"+problems.length+"件":"通知"} aria-expanded={inbox} onClick={()=>setInbox(!inbox)}>
            <svg viewBox="0 0 24 24" width="24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M5 10a7 7 0 0 1 14 0c0 5 3 6 3 8H2c0-2 3-3 3-8M9 20q3 4 6 0"/></svg>
            {requests+problems.length>0&&<i>{requests+problems.length}</i>}
          </button>
          {inbox&&<section className="inbox"><div className="pcs-row"><h2>通知</h2><button onClick={()=>setInbox(false)}>閉じる</button></div>
            <button onClick={openRequests}>承認待ち　{requests}件　›</button>
            {problems.map(f=><button className="lx-finding" key={[f.target,f.uid,f.title].join("/")} onClick={()=>{
              setCreate(false);navigate(f.target==="records"?"records":"stations",f.target==="in"||f.target==="out"?f.target:undefined);
            }}><b>{f.uid?stations.find(s=>s.uid===f.uid)?.name:f.target==="records"?"記録":f.target==="stations"?"受付":roleTitle[f.target]}　{f.title} ›</b>
              <small>{f.advice}</small></button>)}
            <p>{status}　未同期 {pending}件</p></section>}
        </header>}
        {home&&eventId&&<button className="home-stage" data-live={live} onClick={()=>navigate("event")}>
          <b>{stage}</b>{remaining>0&&<span>終了まで {remaining>=60?Math.floor(remaining/60)+"時間":""}{remaining%60||remaining<60?remaining%60+"分":""}</span>}
        </button>}
        <GlassNav>
          {(Object.keys(pages) as Page[]).filter(id=>id!=="records"&&(beta||id!=="luxnora")).map(id=><button key={id} type="button" aria-current={id===(create?"event":page==="records"?"analysis":page)?"page":undefined}
            onClick={()=>{setCreate(false);navigate(id)}}>
            <svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" strokeLinecap="round"><path d={pageIcons[id]}/></svg>
            {pages[id]}{id==="stations"&&requests>0&&<i>{requests}</i>}
          </button>)}
        </GlassNav>
        {chat?(denied||!authReady?<p className="cm-warning" role="status">管理端末の権限を確認してください。 <button onClick={recheck}>再確認</button></p>:
          <LuxnoraBoundary key={JSON.stringify([manager.uid,manager.role,scope])}>
            <Suspense fallback={loadingPanel}><ChatWorkspace renderTool={renderTool} onToolChange={()=>setNotice("")} notice={notice} admin={admin} operator={manager.uid} controls={controls} focus={luxFocus} evidence={summaryData}
              screen={{page:"home",create:false,tab:0,requests,invalid:invalidRows,hasEvent:Boolean(eventId),findings:problems}}/></Suspense>
          </LuxnoraBoundary>):<>
        {!create&&(page==="analysis"||page==="records"||page==="stations")&&<nav className="subtabs">{(page==="stations"?deviceTabs:dataTabs).map((t,i)=>
          <button key={t} aria-current={(page==="stations"?deviceTab:page==="records"?2:dataTab)===i?"page":undefined} onClick={()=>{
            setFocusRequest(null);setNotice("");setViewStation(undefined);if(page==="stations")setDeviceTab(i);
            else{setDirection(undefined);setPage(i===2?"records":"analysis");setDataTab(i);}
          }}>{t}{page==="stations"&&i===2&&requests>0?" "+requests:""}</button>)}</nav>}
        {!create&&eventId&&page!=="home"&&page!=="settings"&&<div className="pcs-row context"><span>{day?.date}　{series?.venue}</span></div>}

        <Suspense fallback={loadingPanel}>{renderSurface(page,dataTab,deviceTab,create)}</Suspense>
        </>}
      </main>
    </div>
    {!denied&&page!=="luxnora"&&<LuxnoraBoundary key={JSON.stringify([manager.uid,manager.role,scope])}><Suspense fallback={null}><LuxnoraPanel controls={controls} screen={{findings:problems,page,create,tab:page==="stations"?deviceTab:page==="analysis"?dataTab:0,
      hasEvent:Boolean(eventId),requests,invalid:invalidRows,direction:recordFilter,
      selected:create?undefined:page==="stations"&&deviceTab===0&&viewStation?.scope===scope?{item:viewStation.role}:
        page==="analysis"&&(dataTab===3||focusRequest?.plan?.period)&&chartSelection?.scope===scope&&chartSelection.at!=null
          ?{item:"graph",at:chartSelection.at}:undefined}} shortcut={shortcut} operator={manager.uid} view={{page,ready:authReady,chartAt:page==="analysis"&&chartSelection?.scope===scope?chartSelection.at:undefined,stationRole:page==="stations"&&viewStation?.scope===scope?viewStation.role:undefined}} catalog={catalog} evidence={summaryData} focus={luxFocus} target={focusRequest?.target} focusMessage={focusMessage} cancel={()=>{setFocusRequest(null);setFocusMessage("");}}/></Suspense></LuxnoraBoundary>}
  </div>;
}
type Analysis = ReturnType<typeof analyze>;
type Mutation = (task:()=>Promise<unknown>,success:string)=>Promise<void>;

function StationBadge({role}:{role:"in"|"out"}) {return <span className={"cm-role "+role}>{roleTitle[role]}</span>;}
function DeviceSignal({station,now}:{station:CounterStation;now:number}) {
  const live = station.lastSeen !== undefined && now-station.lastSeen<=freshMs;
  return <span className={live ? "cm-health is-ready":"cm-health"}>{live ? "通信確認済み" : "現在は未確認"}</span>;
}
function StationList({expand,onDetail,stations,totals,pendingOnly,mode,now,admin,assign,release,dedicated,finished,enabled,loading,perform,eventId,version}: {
  expand?:"in"|"out";onDetail:(role:"in"|"out",open:boolean)=>void;
  pendingOnly:boolean;totals:EffectiveCounterPassage[];stations:CounterStation[];mode:CounterMode;now:number;admin:boolean;assign:boolean;release:boolean;dedicated:boolean;finished:boolean;enabled:boolean;loading:boolean;perform:Mutation;eventId:string;version?:number;
}) {
const list=stations.filter(row=>row.status===(pendingOnly?"pending":"approved")&&(!expand||row.role===expand&&row.mode===mode));
return <section className="cm-section" data-lux-focus="stations">{pendingOnly&&<h2>受付端末の申請</h2>}
    {loading ? <p className="cm-empty">端末を読み込んでいます。</p> : list.length === 0 ? <p className="cm-empty">申請された端末がありません。</p> :
      <ul className="cm-stations">{[...list].sort((a,b) => Number(b.status==="pending")-Number(a.status==="pending") || a.name.localeCompare(b.name,"ja")).map(station =>
        <li key={station.uid} data-lux-focus={station.status==="approved"?station.role:undefined}><details className="device-detail" open={expand?true:undefined} onToggle={e=>{if(station.status==="approved")onDetail(station.role,e.currentTarget.open);}}>
          <summary className="station-row">
            <StationBadge role={station.role}/>
            <span className="station-identity"><strong>{station.name}</strong>
              <small>{pendingOnly?statusTitle[station.status]:stationState(station,now)}
              {!!station.pending&&" · 未同期 "+station.pending+"件"}</small>
            </span>
            {!pendingOnly&&<span className="station-total">{totals.filter(v=>v.device===station.device&&!v.invalid&&v.person==="visitor").length}<small> 人</small></span>}
          </summary>
          {station.status==="pending"?<p className="cm-caption">申請日時 {stamp(station.requestedAt)}</p>:<>
            {dedicated&&<CounterRemotePanel key={eventId+':'+station.uid} day={eventId} station={station} enabled={enabled&&!finished} now={now} version={version}/>}
            <details><summary>接続情報と診断</summary><div className="cm-device-meta"><DeviceSignal station={station} now={now}/><span>最終通信 {stamp(station.lastSeen)}</span>
            <span>{station.mode ? modeTitle[station.mode]+"運用" : "運用未確認"}</span>{station.mode && station.mode !== mode && <span>表示中の運用と異なります</span>}</div>
          <dl className="cm-definition cm-telemetry"><dt>カメラ</dt><dd>{station.camera === undefined ? "—" : station.camera ? "稼働" : "停止"}</dd>
            <dt>AI</dt><dd>{station.ai === undefined ? "—" : station.ai ? "稼働" : "停止"}</dd><dt>認識</dt><dd>{modeLabels[station.profile ?? ""] ?? "—"}</dd>
            <dt>未同期</dt><dd>{station.pending ?? "—"}件</dd><dt>バージョン</dt><dd>{station.version ?? "—"}</dd>
            {version!==undefined&&<><dt>配信設定</dt><dd>{station.mode===mode&&station.configVersion===version&&station.lastSeen!=null&&now-station.lastSeen<=freshMs
              ? "端末で確認済み · v"+version : "端末で未確認 · v"+version}</dd></>}</dl>
          {station.lastSeen && now-station.lastSeen>freshMs && <p className="cm-caption">表示は最後に取得した状態です。</p>}
          {alertTitle[station.alert ?? ""] && <p className="cm-caption">端末からの通知　{alertTitle[station.alert ?? ""]}</p>}</details></>}
          {station.status==="approved"&&<details className="cm-station-diagnosis"><summary>Luxnoraの診断</summary><p>{diagnose(station,now)}</p>
            {Number(station.version)>=16&&station.lux&&<p>端末からの最終報告　{station.lux.fps??"—"} FPS · 推論 {station.lux.inferenceMs??"—"} ms</p>}
            {station.lux?.activity&&<p>直近の自己診断・復旧　{stamp(station.lux.activity.at)} ·
              {({camera:"カメラ",inference:"認識処理",storage:"端末内保存"})[station.lux.activity.reason as "camera"|"inference"|"storage"]??"状態未確認"} ·
              {({recovering:"復旧開始",verified:"復旧確認",failed:"現地確認待ち"})[station.lux.activity.state as "recovering"|"verified"|"failed"]??"結果未確認"}</p>}
          </details>}
          {dedicated&&station.status==="approved"&&<LiveView day={eventId} station={station} enabled={enabled}/>}
          {dedicated&&station.status==="pending"&&!admin&&<p className="cm-caption">受付端末の承認は管理者が行います。</p>}
          {((!dedicated&&admin)||(dedicated&&(station.status==="approved"||station.status==="pending"&&!finished))) && <details open={pendingOnly||undefined}><summary>{pendingOnly?"申請の確認":"名前・役割・承認の変更"}</summary><form className="cm-inline-form" key={station.uid+":"+station.name+":"+station.role+":"+station.status} onSubmit={event => {
            event.preventDefault();
            const button = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
            const fields = new FormData(event.currentTarget);
            const name = String(fields.get("name") ?? "").trim(), role = !(station.status==="pending"?admin:assign) ? station.role : fields.get("role") === "out" ? "out":"in";
            if (!name || !enabled) return;
            const status = button?.value as "approved" | "rejected" | "revoked" | "" | undefined;
            if ((status==="approved"||status==="rejected")&&(!admin||!window.confirm(name+"の申請を"+(status==="approved"?roleTitle[role]+"として承認":"却下")+"しますか？")))return;
            if (status === "revoked" && !window.confirm("旧端末が現地で停止していることを確認してください。同期済み記録は保持されます。承認を解除しますか？")) return;
            if (role !== station.role && station.status === "approved" &&
                (station.pending !== 0 || station.camera !== false || station.lastSeen == null || now-station.lastSeen>freshMs)) {
              window.alert("端末を停止して同期を完了し、最終通信状態が更新されてから役割を変更してください。");
              return;
            }
            if (role !== station.role && station.status === "approved" &&
                !window.confirm("役割変更の前に端末を停止し、以前の役割の未同期記録がないことを確認してください。続行しますか？")) return;
            void perform(() => saveCounterStation(eventId,station.uid,{name,role,...(status ? {status}:{})}),"端末情報を更新しました。");
          }}><label>名前<input name="name" defaultValue={station.name} maxLength={60} required disabled={!enabled}/></label>
            <label>役割<select name="role" key={station.status==="pending"?stations.filter(row=>row.status==="approved").map(row=>row.role).sort().join(","):station.role} defaultValue={station.status==="pending"?(stations.some(row=>row.status==="approved"&&row.role==="in")?"out":"in"):station.role} disabled={!enabled||finished||!(station.status==="pending"?admin:assign)}><option value="in">入口</option><option value="out">出口</option></select></label>
            {station.status === "pending" ? <><button className="cm-primary" disabled={!enabled||finished||!admin||dedicated&&stations.filter(row=>row.status==="approved").length>=2} value="approved">承認</button><button disabled={!enabled||!admin} value="rejected">却下</button></>
              : station.status === "approved" ? <><button disabled={!enabled}>変更を保存</button>{release&&<button disabled={!enabled} value="revoked">承認を解除</button>}</>
              : <button disabled={!enabled} value="approved">再承認</button>}
          </form></details>}</details>
        </li>)}</ul>}
  </section>;
}

function EventControls({eventId,mode,config,enabled,admin,perform}:{eventId:string;mode:CounterMode;config:CounterConfig|null;enabled:boolean;admin:boolean;perform:Mutation}) {
  return <section className="cm-section"><h2>{modeTitle[mode]}の運用設定</h2>
    <p className="cm-caption">時刻は日本時間で入力します。停止・再開は通信が届いた計測端末で反映されます。</p>
    {config && <p><button className={config.paused ? "cm-primary":""} disabled={!enabled || config.closed != null} onClick={() =>
      void perform(() => pauseCounterEvent(eventId,mode,!config.paused),config.paused ? "再開を指示しました。" : "停止を指示しました。")}>
      {config.paused ? "受付を再開" : "受付を停止"}</button></p>}
    {admin && <form className="cm-form" onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const opened = parsedInput(form.get("opened")),closed = parsedInput(form.get("closed"));
      if (opened == null || !Number.isFinite(opened) || (closed != null && (!Number.isFinite(closed) || closed < opened || closed > Date.now()))) {
        window.alert("開場日時と閉場日時の順序を確認してください。閉場日時は現在以前を指定してください。");return;
      }
      void perform(() => saveCounterConfig(eventId,mode,{opened,closed,paused:closed != null || !!config?.paused,
        verified:closed != null && form.get("verified") === "on"},config),"運用設定を保存しました。");
    }}>
      <label>開場日時<input name="opened" type="datetime-local" defaultValue={config?.opened != null ? localInput(config.opened) : ""} required disabled={!enabled}/></label>
      <label>閉場日時<input name="closed" type="datetime-local" defaultValue={config?.closed != null ? localInput(config.closed) : ""} disabled={!enabled}/></label>
      <label className="cm-check"><input name="verified" type="checkbox" defaultChecked={config?.verified} disabled={!enabled}/>開場・閉場時は空室で、入退場記録を確認済み</label>
      <button className="cm-primary" disabled={!enabled}>運用設定を保存</button>
    </form>}
    {!admin && !config && <p className="cm-empty">管理者が運用設定を作成すると、受付の停止と再開を操作できます。</p>}
  </section>;
}

function Records({manual,revise,initialTarget,eventId,mode,rows,report,enabled,loading,perform,now,initialDirection,onFilter,range}:{
  manual:boolean;revise:boolean;initialTarget?:string;range?:{from:number;to:number;untilExclusive:boolean};
  report:ReturnType<typeof analyze>|null;
  onFilter:(value:"in"|"out"|"all")=>void;
  eventId:string;mode:CounterMode;rows:CounterOperation[];enabled:boolean;loading:boolean;perform:Mutation;now:number;initialDirection?:"in"|"out";
}) {
  const operations = useMemo(() => report ?? reconcile(rows,eventId,mode),[report,rows,eventId,mode]);
  const [target,setTarget] = useState(initialTarget??"");
  const [page,setPage] = useState(0);
  const [filter,setFilter]=useState<"in"|"out"|"all">(initialDirection??"all");
  useEffect(()=>onFilter(filter),[filter,onFilter]);
  const [limiting,limitRecords]=useState(!!range);
  const sorted = useMemo(() => operations.effective.filter(row=>(filter==="all"||row.direction===filter)&&
    (!limiting||!range||row.at>=range.from&&(row.at<range.to||!range.untilExclusive&&row.at===range.to)))
    .sort((a,b) => b.at-a.at),[operations.effective,filter,limiting,range?.from,range?.to,range?.untilExclusive]);
  const selected = sorted.find(row => row.originalId === target);
  const start = Math.min(page,Math.max(0,Math.ceil(sorted.length/25)-1))*25;
  const conflict = selected && operations.issues.some(row => row.target === selected.originalId && row.code === "修正競合");
  const revisions = selected ? rows.filter(row => row.kind==="revision" && row.target===selected.originalId) : [];
  const siblings = conflict && selected ? revisions.filter(row => row.kind === "revision" && row.parent === selected.id).map(row => row.id) : [];
  return <section className="cm-section">
    {!initialTarget&&<><div className="cm-section-top"><div><h2>正方向の通過記録</h2><p className="cm-caption">時刻は日本時間 · {sorted.length}件</p></div><div className="cm-record-tools"><label>方向 <select aria-label="通過方向" value={filter} onChange={e=>{setFilter(e.target.value as typeof filter);setPage(0);setTarget("");}}><option value="all">すべて</option><option value="in">入場</option><option value="out">退場</option></select></label><button disabled={!sorted.length} onClick={() => {
      download(passageCsv(sorted),"counter-"+eventId+"-"+mode+".csv");
    }}>CSVを出力</button></div></div>
    {limiting&&range&&<p className="cm-caption">{range.to>range.from?dateText(range.from)+"〜"+dateText(range.to):"集計期間がありません"}
      <button type="button" onClick={()=>{limitRecords(false);setPage(0);setTarget("");}}>期間指定を解除</button></p>}
    {loading ? <p className="cm-empty">記録を読み込んでいます。</p> : sorted.length === 0 ? <p className="cm-empty">保存済みの通過記録がありません。</p> :
      <div className="cm-table-wrap"><table><thead><tr><th>日時</th><th>方向</th><th>状態</th><th>認識信頼度</th><th>操作</th></tr></thead><tbody>
        {sorted.slice(start,start+25).map(row => <tr key={row.originalId}><td>{stamp(row.at)}</td><td><StationBadge role={row.direction}/></td>
          <td>{row.invalid ? "無効" : row.person==="staff" ? "部員・除外" : row.source==="manual" ? "手動" : "自動"}</td>
          <td>{confidence(row)}</td><td><button onClick={() => {setTarget(row.originalId);requestAnimationFrame(()=>document.getElementById("record-detail")?.scrollIntoView({block:"center"}))}}>詳細</button></td></tr>)}</tbody></table>
        {sorted.length>25 && <div className="cm-pagination"><button disabled={start===0} onClick={() => setPage(start/25-1)}>前へ</button><span>{start+1}–{Math.min(start+25,sorted.length)} / {sorted.length}</span><button disabled={start+25>=sorted.length} onClick={() => setPage(start/25+1)}>次へ</button></div>}
      </div>}
    </>}
    <details id={initialTarget?undefined:"record-detail"} open={selected ? true : undefined}><summary>{selected ? "記録の詳細・修正" : "未計測の通過を手動追加"}</summary>
      {selected&&<div className="plain"><strong>{new Date(selected.at).toLocaleString("ja-JP",{timeZone:"Asia/Tokyo"})}　{roleTitle[selected.direction]}</strong>
        <p>認識信頼度　{confidence(selected)}　{selected.source==="manual"?"手動":"自動"}</p><p>端末ID　<code>{selected.device}</code></p>
        <p>{selected.clockWarning}</p>{!initialTarget&&<button onClick={()=>setTarget("")}>選択を解除</button>}</div>}
      <PassageEditor key={selected?.id??"new"} selected={selected} enabled={enabled&&(selected?revise:manual)} now={now}
        conflict={!!conflict} commit={(form) => {
          if (conflict && (siblings.length < 2 || !window.confirm("競合した修正履歴を保持し、入力した内容を採用しますか？"))) return;
          const entered = String(form.get("at") ?? "");
          const unchanged = selected && entered === localInput(selected.at);
          const at = unchanged ? selected.at : parsedInput(entered),reason = String(form.get("reason") ?? "").trim();
          if (at == null || !Number.isFinite(at) || at > Date.now() || !reason) {window.alert("現在以前の通過日時と、修正理由を入力してください。");return;}
          const fields = {at,direction:form.get("direction")==="out" ? "out" as const:"in" as const,
            person:form.get("person")==="staff" ? "staff" as const:"visitor" as const,invalid:form.get("invalid")==="on",
            ...(unchanged ? {clockWarning:selected.clockWarning,clockUncertainty:selected.clockUncertainty} : {})};
          void perform(() => selected ? reviseCounterPassage(eventId,mode,selected,fields,reason,siblings)
            : addCounterPassage(eventId,mode,fields,reason),"通過記録を保存しました。");
        }} />
      {revisions.length>0 && <details><summary>修正履歴 {revisions.length}件</summary><ul>{revisions.map(row => <li key={row.id}>{stamp(row.rawAt)}　{row.reason}</li>)}</ul></details>}
    </details>
  </section>;
}
function PassageEditor({selected,enabled,now,commit,conflict}:{selected?:EffectiveCounterPassage;enabled:boolean;now:number;commit:(form:FormData)=>void;conflict:boolean}) {
  return <form className="cm-form" onSubmit={(event:FormEvent<HTMLFormElement>) => {event.preventDefault();if (enabled) commit(new FormData(event.currentTarget));}}>
    {conflict && <p className="cm-warning">競合した修正があります。履歴を確認して、採用する内容を入力してください。</p>}
    <label>通過日時<input name="at" type="datetime-local" defaultValue={localInput(selected?.at ?? now)} required disabled={!enabled}/></label>
    <label>方向<select name="direction" defaultValue={selected?.direction??"in"} disabled={!enabled}><option value="in">入場</option><option value="out">退場</option></select></label>
    {selected && <><label>来場者区分<select name="person" defaultValue={selected.person} disabled={!enabled}><option value="visitor">来場者</option><option value="staff">部員・集計から除外</option></select></label>
      <label className="cm-check"><input name="invalid" type="checkbox" defaultChecked={selected.invalid} disabled={!enabled}/>集計から除外する</label></>}
    <label>理由<input name="reason" required maxLength={180} disabled={!enabled}/></label>
    <button className="cm-primary" disabled={!enabled}>{selected ? "修正を保存" : "通過を追加"}</button>
  </form>;
}
type LocalRecord = {id:string; at:string; direction:string; delta:number; type:string};
type LocalSnapshot = {entries:number; exits:number; occupancy:number; recent:LocalRecord[]};
function readLocal(): LocalSnapshot | null {
  try {
    const raw=localStorage.getItem("pcs-public-summary-v1");
    if(!raw)return {entries:0,exits:0,occupancy:0,recent:[]};
    const data=JSON.parse(raw);
    return [data.entries,data.exits,data.occupancy].every(Number.isSafeInteger)&&Array.isArray(data.recent)?data:null;
  } catch { return null; }
}

export function PublicCounter() {
  const modern=useModernLayout();
  const [data,setData]=useState(readLocal);
  const [page,setPage]=useState<"home"|"records">("home");
  useEffect(()=>{
    const refresh=()=>setData(readLocal());
    const onStorage=(event:StorageEvent)=>{if(event.key===null||event.key==="pcs-public-summary-v1")refresh();};
    window.addEventListener("storage",onStorage);
    window.addEventListener("pageshow",refresh);
    return ()=>{window.removeEventListener("storage",onStorage);window.removeEventListener("pageshow",refresh);};
  },[]);
  const station=base+"people-counter/?local";
  return <div className={modern?"cm-shell cm-practice":"cm-shell"}><div className="cm-main"><main id="cm-content">
    <header className="cm-workspace-heading">
      <span className="cm-workspace-brand"><span className="cm-brand-mark" aria-hidden="true"><i/><i/><i/></span><span>人数カウント管理<small>交通研究部</small></span></span>
      <a href={station}>受付画面へ →</a>
    </header>
    <details className="layout-options"><summary>画面設定</summary><LayoutSetting/></details>
    <GlassNav local>
      {(["home","records"] as const).map(id=><button key={id} aria-current={page===id?"page":undefined} onClick={()=>setPage(id)}>
        <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d={pageIcons[id]}/></svg>
        {id==="home"?"集計":"通過記録"}</button>)}
    </GlassNav>
    <div className="cm-home-heading">
      <h1>{page==="home"?"現在の集計":"通過記録"}</h1>
      {modern&&<span className="practice-badge">練習</span>}
    </div>
    <p className="cm-caption">{modern?"このブラウザだけに保存した練習記録です。":"同じブラウザで開いた受付画面の記録を表示します。別端末とは同期しません。"}</p>
    {!data?<p role="alert">保存データを読み込めません。ブラウザの保存設定を確認してください。</p>:
      <div className="cm-home-surface">
        {page==="home"&&<div className="totals" aria-live="polite" aria-atomic="true">
          <div>滞在人数<strong>{count(data.occupancy)}<small>人</small></strong></div>
          <div>累計入場<strong>{count(data.entries)}<small>回</small></strong></div>
          <div>累計退場<strong>{count(data.exits)}<small>回</small></strong></div></div>}
        {data.occupancy<0&&<p className="cm-warning">退場が入場を上回っています。受付画面で記録を確認してください。</p>}
        <section className="cm-section"><h2>{page==="home"?"直近の記録":"最新100件"}</h2>
          {!data.recent.length?modern?<div className="practice-empty">
            <svg width="42" height="42" viewBox="0 0 40 40" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <rect x="7" y="5" width="26" height="32" rx="5"/><rect x="14" y="2" width="12" height="7" rx="2" fill="white"/>
              <path d="M14 17h12m-12 6h12m-12 6h7"/>
            </svg>
            <p>まだ通過記録がありません</p>
            <a href={station}>受付画面で計測を始める →</a>
          </div>:<p>まだ記録がありません。<a href={station}>受付画面で計測を始める</a></p>:
            <ul className="cm-local-log">{data.recent.slice(0,page==="home"?5:100).map(row=><li key={row.id}>
              <time dateTime={row.at}>{new Date(row.at).toLocaleTimeString("ja-JP")}</time>
              <strong data-direction={row.direction}>{row.direction==="out"?"退場":"入場"} {row.delta>0?"＋1":"−1"}</strong>
              <span>{row.type==="auto"?"カメラ":"手動"}</span></li>)}</ul>}
          {page==="home"&&data.recent.length>5&&<button onClick={()=>setPage("records")}>通過記録を見る</button>}
        </section>
      </div>}
    <a className="managed-link" href="?managed">イベントの管理画面へ</a>
  </main></div></div>;
}
