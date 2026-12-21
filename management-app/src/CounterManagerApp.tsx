import {previousOperation} from "./luxnora/adapt";
import type {Plan} from "./luxnora/language";
import {LuxnoraBoundary,LuxnoraPanel} from "./luxnora/LuxnoraPanel";
import {canOpenTarget,matchesProposal} from "./luxnora/application";
import {diagnose,type Target} from "./luxnora/assistant";
import {forecast,type Forecast} from "./luxnora/forecast";
import {useCallback, useEffect, useMemo, useRef, useState, type FormEvent} from "react";
import {bounded, counterEvents, authCode, permissionDenied, verifyManager, watchCounterAuth, type CounterEvent, type CounterManager} from "./counterAuth";

import {
  addCounterPassage, analyze, csv, pauseCounterEvent, reviseCounterPassage, saveCounterConfig, saveCounterStation,
  subscribeCounterEvent, type CounterConfig, type CounterMode, type CounterOperation, type CounterSnapshot, type CounterStation,
} from "./counterManagementData";
import {createCounterSeries,editCounterSchedule,listCounterSeries,operateCounterDay,watchCounterDay,type SeriesAndDays} from "./counterEvents";
import {stageLabels,type Day} from "./counterLifecycle";
import {CounterDayPanel,CounterScheduleEditor,NewCounterEvent,type EventDraft,type LuxnoraEventProvider} from "./CounterEventPanels";
import {CounterComparison} from "./CounterComparison";
import {CounterRestorePanel} from "./CounterRestorePanel";
import {CounterRemotePanel} from "./CounterStationCommands";
import {CounterAnalysisTools} from "./CounterAnalysisTools";
import type {EffectiveCounterPassage} from "../../counter-app/public/people-counter/ledger.mjs";

const base = import.meta.env.BASE_URL;
const stamp = (at?: number | null) => typeof at === "number" && Number.isFinite(at)
  ? new Intl.DateTimeFormat("ja-JP",{timeZone:"Asia/Tokyo",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}).format(at) : "—";
const hour = (at: number) => new Intl.DateTimeFormat("ja-JP",{timeZone:"Asia/Tokyo",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(at);
const localInput = (at: number) => new Date(at + 32400000).toISOString().slice(0,16);
const parsedInput = (value: FormDataEntryValue | null) => value ? Date.parse(String(value) + ":00+09:00") : null;
const failure = (part:CounterSnapshot<unknown>) => /permission-denied|unauthenticated/.test(part.errorCode ?? '');
const count = (value: number) => value.toLocaleString("ja-JP");
const freshMs = 180000;
const modeTitle = {live:"本番",test:"試験"};
const roleTitle = {in:"入口",out:"出口"};
const statusTitle = {pending:"承認待ち",approved:"登録済み",rejected:"拒否",revoked:"解除済み"};
const alertTitle: Record<string,string> = {paused:"停止指示あり",setup:"設置設定を確認",recalibrate:"再キャリブレーション",camera:"カメラ要確認",storage:"保存エラー",network:"通信要確認"};
const modeLabels: Record<string,string> = {baseline:"無補正",detail:"細部優先",lighting:"暗部補助",unknown:"未確認"};
const pages = {home:"開催状況",analysis:"来場者分析",records:"通過記録",stations:"受付端末",event:"イベント管理",settings:"管理端末"} as const;
type Page = keyof typeof pages;
const pageIcons: Record<Page,string> = {
  home:"M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  analysis:"M3 3v18h18 M7 16v-4 M13 16V5 M19 16V9",
  records:"M4 4h16v16H4z M8 9h8 M8 14h6",
  stations:"M5 2h14v20H5z M11 18h2",
  event:"M3 5h18v16H3z M3 10h18 M8 3v4 M16 3v4",
  settings:"M3 4h18v12H3z M12 16v4 M7 20h10"
};
type AuthState = {kind:"loading"|"ready"|"stale"|"denied"|"error"; manager?:CounterManager; message?:string; code?:string};
type DataState = {config:CounterSnapshot<CounterConfig|null>; stations:CounterSnapshot<CounterStation[]>; operations:CounterSnapshot<CounterOperation[]>};
const initialData = (): DataState => ({config:{data:null,source:"pending"},stations:{data:[],source:"pending"},operations:{data:[],source:"pending"}});

function useManager(locked: boolean) {
  const [state,setState] = useState<AuthState>({kind:"loading"});
  const [request,refresh] = useState(0);
  const [uid,setUid] = useState<string|null>(null);
  useEffect(() => {
    if (locked) return;
    let active = true, version = 0, loading = false, currentUid: string|null|undefined;
    let unsubscribe: (() => void)|undefined;
    const verify = (force = false) => {
      if (loading && !force) return;
      loading = true;
      const generation = ++version;
      void bounded(verifyManager()).then(manager => {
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
    }).then(stop => {if (active) unsubscribe = stop; else stop();}).catch(() => {});
    verify();
    const update = () => verify();
    const offline = () => setState(prev => prev.manager ? {kind:"stale",manager:prev.manager} : prev);
    const interval = setInterval(update,45000);
    window.addEventListener("focus",update);
    window.addEventListener("online",update);
    window.addEventListener("offline",offline);
    return () => {
      active = false; unsubscribe?.(); clearInterval(interval);
      window.removeEventListener("focus",update);
      window.removeEventListener("online",update);
      window.removeEventListener("offline",offline);
    };
  },[locked,request]);
  const retry = useCallback(() => refresh(n => n + 1), []);
  return {state,uid,retry,clear:() => setState({kind:"loading"})};
}

export function CounterManagerApp({suggest}: {suggest?:LuxnoraEventProvider} = {}) {
  const [locked,setLocked] = useState(() => {try {return sessionStorage.getItem("pcs-counter-manager-lock") === "1";} catch {return false;}});
  const {state,uid,retry,clear} = useManager(locked);
  function lock(value: boolean) {
    clear(); setLocked(value);
    try {sessionStorage.setItem("pcs-counter-manager-lock",value ? "1" : "0");} catch { /* browser-only lock */ }
  }
  if (!locked && state.manager) return <Dashboard key={state.manager.uid} manager={state.manager} authReady={state.kind === "ready"} suggest={suggest} recheck={retry} lock={() => lock(true)} />;
  return <div className="cm-gate-layout">
    <main className="cm-gate">
      <div className="cm-brand-mark" aria-hidden="true"><i/><i/><i/></div>
      <p className="cm-tenant">交通研究部 · 文化祭</p>
      <h1>人数カウント管理</h1>
      <p className="cm-gate-copy">入退場の集計と、入口・出口に設置する端末を管理します。</p>
      {locked ? <div className="cm-gate-state"><strong>管理画面はロックされています</strong><p>再接続時にこの端末の権限を確認します。</p><button className="cm-primary" onClick={() => lock(false)}>管理画面を開く</button></div>
      : state.kind === "loading" ? <div className="cm-gate-state" role="status"><strong>管理端末の権限を確認しています</strong><p>初回はインターネット接続が必要です。</p></div>

      : <div className="cm-gate-state" role="status"><strong>{state.kind==="denied"?"アクセスできません":"サーバーに接続できません"}</strong>
<p>{state.kind==="denied"?"この端末には利用権限がありません。新規登録は休止中です。":state.message}</p>
        {uid&&<><label htmlFor="cm-device-uid">端末UID</label><input className="cm-device-uid" id="cm-device-uid" readOnly value={uid} onFocus={event=>event.currentTarget.select()}/></>}
        <button className="cm-primary" onClick={()=>{clear();retry();}}>再試行</button></div>}
      <div className="cm-gate-links"><a href={base + "people-counter/"}>計測端末を開く</a></div>
    </main>
  </div>;
}

function Dashboard({manager,authReady,recheck,lock,suggest}: {manager:CounterManager;authReady:boolean;recheck:()=>void;lock:()=>void;suggest?:LuxnoraEventProvider}) {
  const [page,setPage] = useState<Page>("home");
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
  const [working,setWorking] = useState(false);
  const [revision,setRevision] = useState(0);
  const scope = eventId + "/" + mode;
  const activeScope = useRef(scope);
  activeScope.current = scope;
  const submitting = useRef(false);
  const admin = manager.role === "admin";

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
    let current=true;
    setCatalogError("");
    void bounded(listCounterSeries()).then(next=>{
      if (!current) return;
      setCatalog(next);
      setEventId(prior=>prior || [...next.days].sort((a,b)=>b.date.localeCompare(a.date))[0]?.id || "");
    }).catch(()=>{if(current)setCatalogError("人数カウントのイベント一覧を取得できませんでした。");});
    return ()=>{current=false;};
  },[authReady,revision,manager.uid]);

  const nativeDay = !!catalog?.days.some(item=>item.id===eventId);
  useEffect(()=>{
    if (!nativeDay) return;
    return watchCounterDay(eventId,(row,verified)=>{
      if (verified) setActiveDay({id:eventId,row,verified});
      else setActiveDay(prior=>prior?.id===eventId ? {...prior,verified:false} : null);
    },()=>setActiveDay(prior=>prior?.id===eventId ? {...prior,verified:false}:null));
  },[eventId,nativeDay]);

  useEffect(() => {
    if (!eventId) return;
    let current = true;
    const setPart = <K extends keyof DataState>(part: K) => (value:DataState[K]) => {
      if (!current) return;
      setSnapshot(previous => ({key:scope,value:{...(previous?.key === scope ? previous.value : initialData()),[part]:value}}));
    };
    const stop = subscribeCounterEvent(eventId,mode,{config:setPart("config"),stations:setPart("stations"),operations:setPart("operations")});
    return () => {current = false;stop();};
  },[scope,eventId,mode,manager.uid,revision]);

  useEffect(()=>{const update=()=>{if(!document.hidden)setNow(Date.now());};const id=setInterval(update,10000);document.addEventListener("visibilitychange",update);return()=>{clearInterval(id);document.removeEventListener("visibilitychange",update);};},[]);

  const denied = !!data && Object.values(data).some(failure);
  const ready = authReady && !denied && !!data && Object.values(data).every(part => part.source === "server");
  const config = denied ? null : data?.config.data ?? null;
  const operations = denied ? undefined : data?.operations.data;
  const stations = denied ? [] : (data?.stations.data ?? []).filter(row=>row.status==="approved");
  const scopeStations = stations.filter(station => station.status === "approved" && station.mode === mode);
  const stationsCurrent = (["in","out"] as const).every(role => scopeStations.some(station =>
     station.role === role && station.lastSeen !== undefined && now - station.lastSeen <= freshMs)) &&
     stations.filter(station => station.status === "approved").every(station =>
       station.lastSeen !== undefined && now - station.lastSeen <= freshMs);
  const pending = scopeStations.reduce((sum,station) => sum + (station.pending ?? 0),0);
  const invalidRows = (data?.operations.invalid ?? 0) + (data?.config.invalid ?? 0) + (data?.stations.invalid ?? 0);
  const sealed = ready && !invalidRows && pending === 0 && config?.verified === true && config.closed != null &&
    (["in","out"] as const).every(role => scopeStations.some(station => station.role === role)) &&
    scopeStations.every(station => (station.lastSeen ?? 0) >= config.closed!);
  const analysisTime = config?.closed == null ? now : Math.min(now,config.closed);
  const analysis = useMemo(() => config?.opened != null && operations
    ? analyze(operations,{eventId,mode,opened:config.opened,closed:config.closed,now:analysisTime,verified:sealed}) : null,
    [operations,config,eventId,mode,analysisTime,sealed]);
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
    if(target==="compare"||target==="graph") setPage("analysis");
    else if(target==="in"||target==="out"||target==="stations") setPage("stations");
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

  async function perform(task: () => Promise<unknown>, success: string) {
    if (!ready || submitting.current) return;
    const current = scope;
    submitting.current = true;
    setWorking(true);setNotice("");
    try {
      await bounded(task());
      if (activeScope.current === current) setNotice(success);
    } catch(error) {
      if (activeScope.current === current) setNotice(permissionDenied(error)
        ? "権限が変更されたか、他の端末で先に更新されました。再確認してください。"
        : error instanceof Error && !("code" in error) ? error.message
        : "更新を確認できませんでした。表示を確認してから再試行してください。");
      if (permissionDenied(error)) recheck();
    } finally {submitting.current=false;setWorking(false);}
  }
  const choose = (next:string,nextMode=mode) => {
    setFocusRequest(null);setNotice("");setEventId(next);setMode(nextMode);
    if (eventMenu.current) eventMenu.current.open=false;
  };
  const homeScroll=useRef(0);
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
    setDirection(next==="records"&&(detail==="in"||detail==="out")?detail:undefined);
    setViewStation(next==="stations"&&(detail==="in"||detail==="out")?{scope,role:detail}:undefined);
    if(next==="stations"&&(detail==="in"||detail==="out")) setFocusRequest({target:detail,stamp:Date.now()});
    else if(next==="analysis"&&detail==="peak"&&peakPoint!=null) {
      const center=Math.floor((peakPoint+32400000)%86400000/60000);
      setFocusRequest({target:"graph",stamp:Date.now(),plan:{intent:"graph",focus:true,readOnly:true,period:{from:Math.max(0,center-15),to:Math.min(1440,center+15)}}});
    } else setFocusRequest(null);
    setPage(next);setNotice("");
  };
  const peakPoint=analysis?.timeline.reduce<{at:number;occupancy:number}|null>((best,row)=>!best||row.occupancy>best.occupancy?row:best,null)?.at;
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
  async function saveNew(draft:EventDraft) {
    if (!authReady || creating.current) return false;
    creating.current=true;setCreateBusy(true);setNotice("");
    try {
      const dayId=await createCounterSeries(draft);
      setEventId(dayId);setMode("live");setPage("event");setCreate(false);
      setNotice("イベントを作成しました。開催準備を確認してください。");fetchEvents();
      return true;
    } catch(error) {
      setNotice(error instanceof Error ? error.message : "イベントを保存できませんでした。");
      return false;
    } finally {creating.current=false;setCreateBusy(false);}
  }
  const eventSuggestions:LuxnoraEventProvider=async draft=>previousOperation(catalog,draft);

  const updating = Object.values(data ?? initialData()).some(part => part.source === "pending");
  const status = denied ? "権限を再確認中" : ready ? "接続済み" : updating ? "同期を確認中" : "現在の同期を確認できません";

  return <div className="cm-shell">
    <a className="cm-skip" href="#cm-content">内容へ移動</a>
    <div className="cm-main">
      <main ref={content} id="cm-content" tabIndex={-1}>
        <header className="cm-workspace-heading">
          <span className="cm-workspace-brand"><span className="cm-brand-mark" aria-hidden="true"><i/><i/><i/></span><span>人数カウント管理<small>交通研究部</small></span></span>
          <div className="cm-workspace-account"><span>{admin?"管理者":"副管理者"}</span><button type="button" onClick={lock}>ロック</button></div>
        </header>
        <div className="cm-title"><div>
          <span className="cm-context-label">イベントを切り替え</span><details className="cm-picker" ref={eventMenu}><summary>{eventName}</summary>
            <div className="cm-picker-menu">
              <label>イベントを検索<input type="search" value={search} onChange={e=>setSearch(e.target.value)}/></label>
              <button className="cm-primary" disabled={!authReady} onClick={()=>{setCreate(true);if(eventMenu.current)eventMenu.current.open=false;}}>新規作成</button>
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
          {series&&<p className="cm-venue">{series.venue} · {day?.date}</p>}

        </div>
          <div className="cm-selectors">
            <span className={"cm-health"+(ready?" is-ready":"")} role="status">{status}</span>
            {eventId&&<label className="cm-mode" data-mode={mode}><span>集計</span><select value={mode} onChange={e => choose(eventId,e.target.value as CounterMode)}><option value="live">本番</option><option value="test">試験</option></select></label>}
          </div>
        </div>
        <nav className="cm-workspace-nav" aria-label="管理画面の切り替え">
          {Object.entries(pages).map(([id,title]) => <button key={id} type="button" aria-current={!create&&id===page?"page":undefined}
            onClick={() => {setCreate(false);navigate(id as Page);}}> 
            <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round"><path d={pageIcons[id as Page]}/></svg>
            {title}
          </button>)}
        </nav>
        {!create&&<div className="cm-home-heading"><h1>{pages[page]}</h1></div>}
        {eventId && mode==="test" && !create && page!=="settings" && <p className="cm-trial-note" role="status">試験データを表示中です。本番の集計は上の「集計」で切り替えられます。</p>}
        {catalogError&&<p role="alert" className="cm-warning">{catalogError} <button onClick={fetchEvents}>再試行</button></p>}
        {eventsError && <p role="alert" className="cm-warning">{eventsError} <button onClick={fetchEvents}>再試行</button></p>}
        {notice && <p role="status" className="cm-notice">{notice}</p>}
        {!authReady && <p className="cm-warning" role="status">管理端末の権限を現在確認できません。表示済みの情報は古い可能性があります。 <button onClick={recheck}>再確認</button></p>}
        <div ref={detailSurface} className={"cm-detail-surface"+(page==="home"&&!create?" cm-home-surface":"")}>

        {create ? <NewCounterEvent owner={manager.uid} busy={createBusy} onSave={saveNew} onClose={()=>setCreate(false)} provider={suggest??eventSuggestions}/>
        : page === "settings" ? <section className="cm-section"><h2>この管理端末</h2><dl className="cm-definition"><dt>名称</dt><dd>{manager.name}</dd><dt>権限</dt><dd>{admin ? "管理者" : "副管理者"}</dd></dl>
          <p>端末UID：<code>{manager.uid}</code></p></section>
        : !eventId ? <section className="cm-section cm-start-card">{events?.length===0&&catalog?.days.length===0?<><h2>イベントを作成</h2><p className="cm-caption">開催日を登録すると、受付端末の接続や試験運用を始められます。</p><button className="cm-primary" disabled={!authReady} onClick={()=>setCreate(true)}>新規イベントを作成</button></>:<p className="cm-empty" role="status">イベントを読み込んでいます。</p>}</section>
        : denied ? <p className="cm-warning" role="alert">人数カウントの閲覧権限をサーバーで確認できません。 <button onClick={() => {recheck();fetchEvents();}}>再確認</button></p>
        : <>
          {mode === "test" && <p className="cm-test">試験運用　ここで表示・修正した内容は本番集計に含まれません。</p>}
          {(data?.operations.source === "error" || data?.config.source === "error" || data?.stations.source === "error") &&
            <p className="cm-warning" role="status">イベントの一部を取得できませんでした。 <button onClick={fetchEvents}>再試行</button></p>}
          {invalidRows > 0 && <p className="cm-warning" role="status">読み取れないデータが {invalidRows}件あります。集計を確認してください。</p>}
          {(page === "home" || page === "analysis") && <Home day={day??undefined} navigate={navigate} detailed={page==="analysis"} analysis={analysis} config={config} stations={stations} mode={mode} now={now}
            lastUpdate={lastUpdate} prediction={prediction} current={current||sealed} waiting={updating} inspect={luxFocus} />}
          {page==="analysis"&&analysis&&operations&&config?.opened!=null&&<CounterAnalysisTools key={scope}
            onSelectAt={selectChartAt} luxPeriod={focusRequest?.target==="graph"?focusRequest.plan?.period:undefined} luxStamp={focusRequest?.stamp}
            report={analysis} rows={operations} from={config.opened} to={config.closed??now} mode={mode} scope={eventId}
            name={eventName} venue={series?.venue} current={ready&&!invalidRows&&stationsCurrent&&pending===0}/>}
          {page==="analysis"&&catalog&&<div data-lux-focus="compare"><CounterComparison key={day?.eventId??"catalog"} catalog={catalog} initialSeriesId={day?.eventId} initialView={focusRequest?.target==="compare"?"year":undefined}/></div>}

          {page === "stations" && <StationList stations={stations} mode={mode} now={now} admin={admin} dedicated={nativeDay} finished={day?.stage==="finished"} enabled={ready&&!working}
            loading={data?.stations.source === "pending" || !data} perform={perform} eventId={eventId} version={day?.version} />}
          {page === "records" && <div data-lux-focus="records"><Records key={scope+":"+(direction??"all")} initialDirection={direction} eventId={eventId} mode={mode} rows={operations ?? []} enabled={ready&&!working}
            loading={data?.operations.source==="pending" || !data} perform={perform} now={now} /></div>}
          {page==="records"&&admin&&config?.verified&&<section className="cm-section">
            <h2>確定済みの集計を再確認</h2>
            <p>JSONからの復元前に、集計を確認待ちへ戻してください。開催日と計測端末は閉場したままです。</p>
            <button disabled={!ready||working||nativeDay&&(activeDay?.id!==eventId||!activeDay.verified)} onClick={()=>{
              if (!window.confirm("この日の集計を確認待ちに戻しますか？ 復元後に記録を確認し、再度確定できます。")) return;
              void perform(()=>nativeDay&&day
                ? operateCounterDay(day.id,day.version,"unverify",{empty:false,synced:false})
                : saveCounterConfig(eventId,mode,{...config,verified:false},config),"集計を確認待ちに戻しました。");
            }}>集計確定を取り消す</button>
          </section>}
          {page==="records"&&admin&&<CounterRestorePanel key={scope} scope={eventId} mode={mode} name={eventName}
            config={config} rows={operations??[]} enabled={ready&&!working}/>}
          {page==="event"&&series&&day&&<CounterScheduleEditor key={day.id+"/"+series.name+"/"+series.venue+"/"+day.start+"/"+day.end}
            suggestion={luxProposal?.schedule} suggestionId={focusRequest?.stamp}
            series={series} day={day} enabled={ready&&!working&&activeDay?.id===eventId&&activeDay.verified}
            onSave={fields=>{void perform(async()=>{await editCounterSchedule(series,day,fields);fetchEvents();},"イベント情報を保存しました。");}}/>}
          {page === "event" && <div data-lux-focus="event">{nativeDay && day ? <CounterDayPanel key={day.id+"/"+day.version} day={day} now={now}
            proposal={luxProposal?.operation} proposalId={focusRequest?.stamp}
            canOperate={ready&&!working&&activeDay?.id===eventId&&activeDay.verified} stations={stations}
            synced={mode==="live"&&ready&&!invalidRows&&pending===0&&analysis?.occupancy===0&&analysis.issues.length===0&&
              (["in","out"] as const).every(role=>scopeStations.some(station=>station.role===role))&&
              scopeStations.every(station=>station.pending===0&&(station.lastSeen??0)>=(day.ended??Infinity))}
            goStations={()=>navigate("stations")} openTest={()=>{choose(eventId,"test");navigate("analysis");}}
            onAction={(command,review)=>{setFocusRequest(null);void perform(()=>operateCounterDay(day.id,day.version,command,review),
              "操作を保存しました。端末の通信状況を確認してください。");}}
          /> : <EventControls key={scope+"/"+data?.config.serverAt} eventId={eventId} mode={mode} config={config}
            enabled={ready&&!working&&!nativeDay} admin={admin} perform={perform} />}</div>}
        </>}</div>
      </main>
    </div>
    {!denied&&<LuxnoraBoundary key={JSON.stringify([manager.uid,scope])}><LuxnoraPanel operator={manager.uid} view={{page,ready:authReady,chartAt:page==="analysis"&&chartSelection?.scope===scope?chartSelection.at:undefined,stationRole:page==="stations"&&viewStation?.scope===scope?viewStation.role:undefined}} catalog={catalog} evidence={{scope,sealed,ledgerFromServer:data?.operations.source==="server",stationsFromServer:data?.stations.source==="server",name:eventName,mode,now,config,day,stations,analysis,prediction,current}} focus={luxFocus} target={focusRequest?.target} focusMessage={focusMessage} cancel={()=>{setFocusRequest(null);setFocusMessage("");}}/></LuxnoraBoundary>}
  </div>;
}
type Analysis = ReturnType<typeof analyze>;
type Mutation = (task:()=>Promise<unknown>,success:string)=>Promise<void>;

function Home({analysis,config,stations,mode,now,lastUpdate,current,waiting,day,navigate,detailed,prediction,inspect}: {
  analysis:Analysis|null;config:CounterConfig|null;stations:CounterStation[];mode:CounterMode;now:number;lastUpdate?:number;current:boolean;waiting:boolean;day?:Day;
  navigate:(page:Page,detail?:"in"|"out"|"peak")=>void;detailed:boolean;prediction:Forecast;inspect:(target:Target)=>void;
}) {
  const peak=analysis?.timeline.reduce<{at:number;occupancy:number}|null>((best,row)=>!best||row.occupancy>best.occupancy?row:best,null);
  const average=analysis?.sumAverage??(current?analysis?.estimate:null);
  const open=config?.opened;
  const stage=day?.stage??(config?.closed!=null?"finished":open==null||open>now?"prepare":"open");
  const label=day?stageLabels[day.stage]:stageLabels[stage];
  const preparation=stage==="prepare"||stage==="trial"&&mode==="live";
  const activeStations=stations.filter(row=>row.status==="approved");
  const issue=activeStations.find(row=>["camera","storage","network","recalibrate"].includes(row.alert??"")&&row.lastSeen!=null&&now-row.lastSeen<=freshMs);
  const showDashboard=true;
  const [range,setRange]=useState<"15"|"60"|"day">("day");
  const end=config?.closed??now;
  const chartFrom=open==null?null:Math.max(open,range==="day"||detailed?open:end-Number(range)*60000);
  const chartRows=analysis&&chartFrom!=null&&analysis.timeline.length?[
    {at:chartFrom,occupancy:analysis.timeline.filter(row=>row.at<=chartFrom).at(-1)?.occupancy??0},
    ...analysis.timeline.filter(row=>row.at>chartFrom&&row.at<=end)
  ]:[];
  const devices=<section className="cm-devices-home" aria-label="受付端末"><div className="cm-group-heading"><h2>受付端末</h2><button className="cm-quiet-action" onClick={()=>navigate("stations")}>端末管理 <Arrow/></button></div><ul className="cm-device-rows">
    {(["in","out"] as const).map(role=>{
      const matching=activeStations.filter(row=>row.role===role);
      const pending=matching.reduce((sum,row)=>sum+(row.pending??0),0);
      const reported=matching.length>0&&matching.every(row=>row.pending!==undefined&&row.lastSeen!=null&&now-row.lastSeen<=freshMs);
      const fault=matching.some(row=>["camera","storage","network","recalibrate"].includes(row.alert??""));
      const state=!matching.length?"未登録":!reported?"通信未確認":fault?"要確認":matching.every(row=>row.camera===true&&row.ai===true)?"計測中":"待機中";
      return <li key={role}><button className="cm-row-link" onClick={()=>navigate("stations",role)}>
        <StationBadge role={role}/><span><strong>{matching.length===1?matching[0].name:roleTitle[role]+"端末"}</strong>
          <small>{matching.length}台 · {reported?pending?"未同期 "+pending+"件":"同期済み":"同期未確認"}</small></span><span className={fault&&reported?"cm-problem":reported?"cm-row-state is-reported":"cm-row-state"}>{state}</span><Arrow/>
      </button></li>;
    })}
  </ul></section>;
  return <>
    {!detailed&&<div className="cm-event-strip"><button className={"cm-status-action stage-"+stage} onClick={()=>navigate("event")}>{label} <Arrow/></button>
      {day&&<span>{day.start} – {day.end}</span>}<span className="cm-updated">最終更新 {stamp(lastUpdate)}</span></div>}
    {waiting&&<p className="cm-empty" role="status">人数と端末の状況を読み込んでいます。</p>}
    {!preparation&&showDashboard&&!current&&!waiting&&<p className="cm-warning" role="status">一部の端末状態や同期を確認できていません。人数は取得済みの記録です。</p>}
    {issue&&<button className="cm-alert-link" onClick={()=>inspect(issue.role)}><strong>{roleTitle[issue.role]}端末に確認事項</strong><span>{alertTitle[issue.alert??""]} · 診断を見る</span><Arrow/></button>}
    {!detailed&&stage==="closing"&&<section className="cm-section cm-phase"><h2>退場を確認</h2><p>{analysis?"取得済みの滞在 "+count(analysis.occupancy)+"人。":"滞在人数は未取得です。"} 退場を計測中です。</p><button onClick={()=>navigate("event")}>閉場の確認へ <Arrow/></button></section>}
    {!detailed&&stage==="finished"&&<section className="cm-section cm-phase"><div className="cm-section-top"><div><h2>開催結果</h2><p className="cm-caption">{config?.verified?"集計確定済み":"暫定集計"}</p></div><button onClick={()=>navigate("analysis")}>分析・データ出力 <Arrow/></button></div></section>}
    {showDashboard&&<>{!detailed&&<dl className="cm-metrics">
      <Metric title={stage==="finished"?"閉場時の滞在":"現在の滞在"} value={analysis?count(analysis.occupancy):"—"} unit={analysis?"人":""} mark accent drill={!detailed?()=>navigate("analysis"):undefined}/>
      <Metric title="累計入場" value={analysis?count(analysis.entries):"—"} unit={analysis?"回":""} detail="再入場を含む" drill={()=>navigate("records","in")}/>
      <Metric title="累計退場" value={analysis?count(analysis.exits):"—"} unit={analysis?"回":""} drill={()=>navigate("records","out")}/>
    </dl>}
    <div className={"cm-overview"+(!detailed?" cm-home-overview":"")}>
      <section className="cm-section cm-occupancy-chart" data-lux-focus="graph">
        <div className="cm-dashboard-chart-head"><h2>{detailed?"滞在人数の推移":<button className="cm-chart-link" onClick={()=>navigate("analysis")}>滞在人数の推移 <Arrow/></button>}</h2>
        {!detailed&&<div className="cm-chart-range" aria-label="表示期間">{([["15","15分"],["60","1時間"],["day","本日"]] as const).map(([key,title])=><button key={key} aria-pressed={range===key} onClick={()=>setRange(key)}>{title}</button>)}</div>}</div>
        {chartRows.length&&chartFrom!=null?<OccupancyChart rows={detailed?analysis!.timeline:chartRows} from={chartFrom} to={end} prediction={prediction} onOpen={detailed?undefined:()=>navigate("analysis")} compact={!detailed}/>:<div className="cm-dashboard-empty"><span>{preparation?"開場後に滞在人数の推移が表示されます。":"まだ表示できる通過記録がありません。"}</span></div>}
      </section>
      {!detailed&&<dl className="cm-secondary-metrics">
      <Metric title="平均滞在" value={average==null?"—":(average/60000).toFixed(1)} unit={average==null?"":"分"}
        detail={average==null?"算出不可":analysis?.sumAverage==null?"暫定値":"確定値"} drill={!detailed?()=>navigate("analysis"):undefined}/>
      <Metric title="最大同時滞在" value={peak?count(peak.occupancy):"—"} unit={peak?"人":""} detail={peak?stamp(peak.at):""} drill={peak?()=>navigate("analysis","peak"):undefined}/>
    </dl>}
      {detailed&&<section className="cm-section cm-hourly-home"><h2>{detailed?"時間帯別の入退場":<button className="cm-chart-link" onClick={()=>navigate("analysis")}>時間帯別の入退場 <Arrow/></button>}</h2><p className="cm-caption"><span className="cm-legend in">入場</span><span className="cm-legend out">退場</span></p>
        {analysis?.hours.length?<HourlyChart rows={analysis.hours}/>:<p className="cm-chart-empty">まだ集計できる記録がありません。</p>}
      </section>}
    </div></>}
    {!detailed&&devices}
    {!detailed&&preparation&&<section className="cm-section cm-phase cm-prep-compact"><h2>開催準備</h2><ul className="cm-device-rows">
      <li><button className="cm-row-link" onClick={()=>navigate("event")}><strong>開催日程・開場時刻</strong><span>{day?day.start+" – "+day.end:"設定を確認"}</span><Arrow/></button></li>
      <li><button className="cm-row-link" onClick={()=>navigate("stations")}><strong>計測端末の設置・調整</strong><span>{activeStations.length}台登録</span><Arrow/></button></li>
      <li><button className="cm-row-link" onClick={()=>navigate("event")}><strong>試験運用・開場前確認</strong><span>{stage==="trial"?"試験実施中":"方向と通過を確認"}</span><Arrow/></button></li>
    </ul></section>}
    {analysis?.issues.length?<details className="cm-section"><summary>記録の確認事項 {analysis.issues.length}件</summary><ul>{[...new Set(analysis.issues.map(row=>row.code))].map(item=><li key={item}>{item}</li>)}</ul></details>:null}
  </>;
}
function Arrow(){return <span className="cm-chevron" aria-hidden="true">›</span>;}
function Metric({title,value,unit,detail,accent,drill,mark}: {title:string;value:string;unit:string;detail?:string;accent?:boolean;drill?:()=>void;mark?:boolean}) {
  return <div className={accent?"cm-metric cm-feature":"cm-metric"} data-lux-focus={mark?"occupancy":undefined}><dt>{title}</dt>
    <dd>{value}<small>{unit}</small></dd>{detail&&<p>{detail}</p>}
    {drill&&<button className="cm-metric-action" onClick={drill} aria-label={title+"の詳細"}><Arrow/></button>}</div>;
}
function OccupancyChart({rows,from,to,prediction,onOpen,compact=false}: {rows:Analysis["timeline"];from:number;to:number;prediction:Forecast;onOpen?:()=>void;compact?:boolean}) {
  const chunk = Math.ceil(rows.length/800);
  const points = rows.filter((_,i) => i % chunk === 0 || i === rows.length-1);
  const upper = rows.reduce((max,row) => Math.max(max,row.occupancy),Math.max(1,...prediction.map(row=>row.high)));
  const limit=prediction.at(-1)?.at??to;
  const last=rows.at(-1)!.occupancy;
  const lower = rows.reduce((min,row) => Math.min(min,row.occupancy),0);
  const px = (at:number) => 36 + 510 * (at-from)/Math.max(1,limit-from);
  const py = (people:number) => 156 - (people-lower)*130/(upper-lower);
  const plot = points.map(row => "H"+px(row.at)+"V"+py(row.occupancy)).join("");
  const initial=rows[0].at===from?rows[0].occupancy:0;
  const levels=Array.from({length:5},(_,i)=>Math.round(lower+(upper-lower)*i/4)).filter((v,i,all)=>all.indexOf(v)===i);
  const projected=[{at:to,occupancy:last,low:last,high:last},...prediction];
  const projection=(key:"occupancy"|"low"|"high",points:typeof projected)=>points.map(row=>px(row.at)+","+py(row[key])).join(" ");
  return <figure className="cm-plot"><svg className={onOpen?"cm-plot-interactive":undefined} onClick={onOpen} viewBox="0 0 572 190" role="img" aria-label={"滞在人数の時系列。現在 "+rows[rows.length-1].occupancy+"人。"}>
    {levels.map(value => <g key={value}><path d={"M36 "+py(value)+"H546"} className="cm-axis"/><text x="4" y={py(value)+4}>{value}</text></g>)}
    <path d={"M36 "+py(initial)+plot+"H"+px(to)+"V"+py(0)+"H36Z"} className="cm-chart-area"/><path d={"M36 "+py(initial)+plot+"H"+px(to)} className="cm-line"/><circle cx={px(to)} cy={py(last)} r="3.5" className="cm-chart-last"/>
    {!!prediction.length&&<g aria-label="推計の範囲">
      <polygon points={projection("high",projected)+" "+projection("low",[...projected].reverse())} className="lux-forecast-band"/>
      <line x1={px(to)} x2={px(to)} y1="26" y2="156" className="lux-forecast-border"/>
      <polyline points={projection("occupancy",projected)} className="lux-forecast-line"/>
    </g>}
    {[0,1,2,3,4].map(i=><text key={i} x={36+510*i/4} y="180" textAnchor={i===0?"start":i===4?"end":"middle"}>{hour(from+(limit-from)*i/4)}</text>)}
  </svg>{!!prediction.length&&<p className="cm-caption">青紫の破線は滞在人数の予測、帯は直近の変動から算出した目安です。</p>}{!compact&&<details><summary>推移の数値を表示（直近20点）</summary><table><thead><tr><th>時刻</th><th>滞在</th></tr></thead><tbody>
    {rows.slice(-20).map(row => <tr key={row.at}><td>{stamp(row.at)}</td><td>{row.occupancy}人</td></tr>)}</tbody></table></details>}</figure>;
}
function HourlyChart({rows}: {rows:Analysis["hours"]}) {
  const max = rows.reduce((a,b) => Math.max(a,b.entries,b.exits),1);
  return <div className="cm-hour-list">{rows.map(row => <div key={row.at} className="cm-hour">
    <span>{hour(row.at)}</span><div><div className="cm-hour-bar"><i className="in" style={{width:(row.entries/max*100)+"%"}}/><b aria-label={"入場 "+row.entries}>{row.entries}</b></div>
    <div className="cm-hour-bar"><i className="out" style={{width:(row.exits/max*100)+"%"}}/><b aria-label={"退場 "+row.exits}>{row.exits}</b></div></div></div>)}</div>;
}

function StationBadge({role}:{role:"in"|"out"}) {return <span className={"cm-role "+role}>{roleTitle[role]}</span>;}
function DeviceSignal({station,now}:{station:CounterStation;now:number}) {
  const live = station.lastSeen !== undefined && now-station.lastSeen<=freshMs;
  return <span className={live ? "cm-health is-ready":"cm-health"}>{live ? "通信確認済み" : "現在は未確認"}</span>;
}
function StationList({stations,mode,now,admin,dedicated,finished,enabled,loading,perform,eventId,version}: {
  stations:CounterStation[];mode:CounterMode;now:number;admin:boolean;dedicated:boolean;finished:boolean;enabled:boolean;loading:boolean;perform:Mutation;eventId:string;version?:number;
}) {
return <section className="cm-section" data-lux-focus="stations"><h2>受付端末の一覧</h2>
    {loading ? <p className="cm-empty">端末を読み込んでいます。</p> : stations.length === 0 ? <p className="cm-empty">登録済みの端末がありません。</p> :
      <ul className="cm-stations">{[...stations].sort((a,b) => Number(b.status==="pending")-Number(a.status==="pending") || a.name.localeCompare(b.name,"ja")).map(station =>
        <li key={station.uid} data-lux-focus={station.status==="approved"?station.role:undefined}><div className="cm-device-title">{station.status==="approved"&&<StationBadge role={station.role}/>}<h3>{station.name}</h3><span>{statusTitle[station.status]}</span></div>
          {<><div className="cm-device-meta"><DeviceSignal station={station} now={now}/><span>最終通信 {stamp(station.lastSeen)}</span>
            <span>{station.mode ? modeTitle[station.mode]+"運用" : "運用未確認"}</span>{station.mode && station.mode !== mode && <span>表示中の運用と異なります</span>}</div>
          <dl className="cm-definition cm-telemetry"><dt>カメラ</dt><dd>{station.camera === undefined ? "—" : station.camera ? "稼働" : "停止"}</dd>
            <dt>AI</dt><dd>{station.ai === undefined ? "—" : station.ai ? "稼働" : "停止"}</dd><dt>認識</dt><dd>{modeLabels[station.profile ?? ""] ?? "—"}</dd>
            <dt>未同期</dt><dd>{station.pending ?? "—"}件</dd><dt>バージョン</dt><dd>{station.version ?? "—"}</dd>
            {version!==undefined&&<><dt>配信設定</dt><dd>{station.mode===mode&&station.configVersion===version&&station.lastSeen!=null&&now-station.lastSeen<=freshMs
              ? "端末で確認済み · v"+version : "端末で未確認 · v"+version}</dd></>}</dl>
          {station.lastSeen && now-station.lastSeen>freshMs && <p className="cm-caption">表示は最後に取得した状態です。</p>}
          {alertTitle[station.alert ?? ""] && <p className="cm-caption">端末からの通知　{alertTitle[station.alert ?? ""]}</p>}</>}
          {station.status==="approved"&&<details className="cm-station-diagnosis"><summary>Luxnoraの診断</summary><p>{diagnose(station,now)}</p>
            {Number(station.version)>=16&&station.lux&&<p>端末からの最終報告　{station.lux.fps??"—"} FPS · 推論 {station.lux.inferenceMs??"—"} ms</p>}
            {station.lux?.activity&&<p>直近の自己診断・復旧　{stamp(station.lux.activity.at)} ·
              {({camera:"カメラ",inference:"認識処理",storage:"端末内保存"})[station.lux.activity.reason as "camera"|"inference"|"storage"]??"状態未確認"} ·
              {({recovering:"復旧開始",verified:"復旧確認",failed:"現地確認待ち"})[station.lux.activity.state as "recovering"|"verified"|"failed"]??"結果未確認"}</p>}
          </details>}
          {dedicated&&station.status==="approved"&&<CounterRemotePanel day={eventId} station={station} enabled={enabled} now={now}/>}

{(dedicated||admin) && <form className="cm-inline-form" key={station.uid+":"+station.name+":"+station.role+":"+station.status} onSubmit={event => {
            event.preventDefault();

            const fields = new FormData(event.currentTarget);
            const name = String(fields.get("name") ?? "").trim(), role = fields.get("role") === "out" ? "out":"in";
            if (!name || !enabled) return;


            if (role !== station.role && station.status === "approved" &&
                (station.pending !== 0 || station.camera !== false || station.lastSeen == null || now-station.lastSeen>freshMs)) {
              window.alert("端末を停止して同期を完了し、最終通信状態が更新されてから役割を変更してください。");
              return;
            }
            if (role !== station.role && station.status === "approved" &&
                !window.confirm("役割変更の前に端末を停止し、以前の役割の未同期記録がないことを確認してください。続行しますか？")) return;
            void perform(() => saveCounterStation(eventId,station.uid,{name,role}),"端末情報を更新しました。");
          }}><label>端末名<input name="name" defaultValue={station.name} maxLength={60} required disabled={!enabled}/></label>
            <label>役割<select name="role" defaultValue={station.role} disabled={!enabled||finished}><option value="in">入口</option><option value="out">出口</option></select></label>
<button disabled={!enabled||finished}>変更を保存</button>


          </form>}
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

function Records({eventId,mode,rows,enabled,loading,perform,now,initialDirection}:{
  eventId:string;mode:CounterMode;rows:CounterOperation[];enabled:boolean;loading:boolean;perform:Mutation;now:number;initialDirection?:"in"|"out";
}) {
  const operations = useMemo(() => analyze(rows,{eventId,mode,opened:0,closed:null,now}),[rows,eventId,mode,now]);
  const [target,setTarget] = useState("");
  const [page,setPage] = useState(0);
  const [filter,setFilter]=useState<"in"|"out"|"all">(initialDirection??"all");
  const sorted = useMemo(() => operations.effective.filter(row=>filter==="all"||row.direction===filter).sort((a,b) => b.at-a.at),[operations.effective,filter]);
  const selected = sorted.find(row => row.originalId === target);
  const start = Math.min(page,Math.max(0,Math.ceil(sorted.length/25)-1))*25;
  const conflict = selected && operations.issues.some(row => row.target === selected.originalId && row.code === "修正競合");
  const revisions = selected ? rows.filter(row => row.kind==="revision" && row.target===selected.originalId) : [];
  const siblings = conflict && selected ? revisions.filter(row => row.kind === "revision" && row.parent === selected.id).map(row => row.id) : [];
  return <section className="cm-section">
    <div className="cm-section-top"><div><h2>正方向の通過記録</h2><p className="cm-caption">時刻は日本時間 · {sorted.length}件</p></div><div className="cm-record-tools"><label>方向 <select aria-label="通過方向" value={filter} onChange={e=>{setFilter(e.target.value as typeof filter);setPage(0);setTarget("");}}><option value="all">すべて</option><option value="in">入場</option><option value="out">退場</option></select></label><button disabled={!sorted.length} onClick={() => {
      const content = csv([["記録ID","日時（UTC）","方向","区分","無効"],...sorted.map(row =>
        [row.originalId,new Date(row.at).toISOString(),row.direction==="in"?"入場":"退場",row.person==="staff"?"部員":"来場者",row.invalid?"無効":""])]);
      const url = URL.createObjectURL(new Blob([content],{type:"text/csv;charset=utf-8"}));
      const anchor = document.createElement("a");anchor.href=url;anchor.download="counter-"+eventId+"-"+mode+".csv";document.body.append(anchor);anchor.click();anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url),1500);
    }}>CSVを出力</button></div></div>
    {loading ? <p className="cm-empty">記録を読み込んでいます。</p> : sorted.length === 0 ? <p className="cm-empty">保存済みの通過記録がありません。</p> :
      <div className="cm-table-wrap"><table><thead><tr><th>日時</th><th>方向</th><th>状態</th><th>操作</th></tr></thead><tbody>
        {sorted.slice(start,start+25).map(row => <tr key={row.originalId}><td>{stamp(row.at)}</td><td><StationBadge role={row.direction}/></td>
          <td>{row.invalid ? "無効" : row.person==="staff" ? "部員・除外" : row.source==="manual" ? "手動" : "自動"}</td>
          <td><button onClick={() => setTarget(row.originalId)}>修正</button></td></tr>)}</tbody></table>
        {sorted.length>25 && <div className="cm-pagination"><button disabled={start===0} onClick={() => setPage(start/25-1)}>前へ</button><span>{start+1}–{Math.min(start+25,sorted.length)} / {sorted.length}</span><button disabled={start+25>=sorted.length} onClick={() => setPage(start/25+1)}>次へ</button></div>}
      </div>}
    <details open={selected ? true : undefined}><summary>{selected ? "選択した記録を修正" : "未計測の通過を手動追加"}</summary>
      {selected && <p><button onClick={() => setTarget("")}>選択を解除</button></p>}
      <PassageEditor key={selected?.id??"new"} selected={selected} enabled={enabled} now={now}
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
  const [data,setData]=useState(readLocal);
  const [page,setPage]=useState<"home"|"records">("home");
  useEffect(()=>{
    const refresh=()=>setData(readLocal());
    window.addEventListener("storage",refresh);
    window.addEventListener("pageshow",refresh);
    return ()=>{window.removeEventListener("storage",refresh);window.removeEventListener("pageshow",refresh);};
  },[]);
  const station=base+"people-counter/";
  return <div className="cm-shell"><div className="cm-main"><main id="cm-content">
    <header className="cm-workspace-heading">
      <span className="cm-workspace-brand"><span className="cm-brand-mark" aria-hidden="true"><i/><i/><i/></span><span>人数カウント管理<small>交通研究部</small></span></span>
      <a href={station}>受付画面を開く →</a>
    </header>
    <nav className="cm-workspace-nav cm-local-nav" aria-label="管理メニュー">
      {(["home","records"] as const).map(id=><button key={id} aria-current={page===id?"page":undefined} onClick={()=>setPage(id)}>
        <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d={pageIcons[id]}/></svg>
        {id==="home"?"集計":"通過記録"}</button>)}
    </nav>
    <div className="cm-home-heading"><h1>{page==="home"?"現在の集計":"通過記録"}</h1></div>
    <p className="cm-caption">同じブラウザで開いた受付画面の記録を表示します。別端末とは同期しません。</p>
    {!data?<p role="alert">保存データを読み込めません。ブラウザの保存設定を確認してください。</p>:
      <div className="cm-home-surface">
        {page==="home"&&<dl className="cm-metrics">
          <Metric title="滞在人数" value={data.occupancy.toLocaleString()} unit="人" accent/>
          <Metric title="累計入場" value={data.entries.toLocaleString()} unit="回"/>
          <Metric title="累計退場" value={data.exits.toLocaleString()} unit="回"/>
        </dl>}
        {data.occupancy<0&&<p className="cm-warning">退場が入場を上回っています。受付画面で記録を確認してください。</p>}
        <section className="cm-section"><h2>{page==="home"?"直近の記録":"最新100件"}</h2>
          {!data.recent.length?<p>まだ記録がありません。<a href={station}>受付画面で計測を始める</a></p>:
            <ul className="cm-local-log">{data.recent.slice(0,page==="home"?5:100).map(row=><li key={row.id}>
              <time>{new Date(row.at).toLocaleTimeString("ja-JP")}</time>
              <strong>{row.direction==="out"?"退場":"入場"} {row.delta>0?"＋1":"−1"}</strong>
              <span>{row.type==="auto"?"カメラ":"手動"}</span></li>)}</ul>}
          {page==="home"&&data.recent.length>5&&<button onClick={()=>setPage("records")}>通過記録を見る</button>}
        </section>
      </div>}
  </main></div></div>;
}
