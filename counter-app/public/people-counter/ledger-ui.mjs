import {analyze, csv, estimateClock, uploadPending} from './ledger.mjs?v=3';
import {initialConnection,observeConnection} from './connection.mjs?v=17';
import {sameStationScope,stationResults} from './station-command.mjs?v=18';
import {createVisionPipeline} from './vision.mjs?v=19';

const $ = id => document.getElementById(id);
const setupKey = 'pcs-counter-ledger-settings-v1';
function load(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
let settings = load(setupKey);
const requestedDay=window.location?.search?new URLSearchParams(window.location.search).get("day"):null;
if(settings && /^[a-f0-9-]{36}_[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(requestedDay) && requestedDay!==settings.eventId){
  settings=null;
  try{localStorage.setItem(setupKey,'null');}catch{}
}
let measuringClock=false, retryClockAt=0;
let clock = load('pcs-counter-clock-v1');
let device = load('pcs-counter-device-v1');
let store;
let result;
let resultScope;
let editParent;
let editTimeSource;
let editing = false;
let busy = false;
let retry = 5000;
let syncTimer, syncDue = Infinity;
let pending = 0;
let network = '同期未確認';
let connection = initialConnection;
let deviceCount = 0;
let lastSuccessfulPull = 0;
let syncError = '';
let lastClockSample = {wall: Date.now(), mono: performance.now()};
let clockChanged = false;
let remoteModule, remoteLoading;
let remoteAttempts = 0;
let stationState = 'unchecked';
let approvalConfirmed = false;
let dayEnded = loadEnded(settings);
let assignedRole = loadAssignedRole(settings);
let deniedStation = loadDeniedStation(settings);
let stationNote = '';
let pairingBusy=false;
let roleChangeBusy=false;
let roleDirectionCheck=!!settings&&load('pcs-counter-role-check-v1:'+settings.eventId)===true;
let control = loadControl(settings);
let controlUnavailable = !!control;
let controlTimer, controlDue = Infinity;
let controlFlight;
let lastHeartbeat = -Infinity;
let heartbeatScope, heartbeatFlight, heartbeatQueued = false;
let heartbeatFailures = 0, commandFailures = 0;
let heartbeatNote = '', commandNote = '';
let activePending = 0, reportedBacklog = false;
let retainedPending = 0;
let stationCommandFlight, pendingCommandRead, lastResult, lateResult;
let lastCommandPoll = -Infinity;
let lastCommandScope;
const dedicatedDay = cfg => /^[a-f0-9-]{36}_[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(cfg?.eventId ?? '');
const pairingKey = cfg => 'pcs-counter-pair-v1:' + cfg.eventId;
const pairingNameKey = cfg => 'pcs-counter-pair-name-v1:' + cfg.eventId;
const commandResultKey = cfg => 'pcs-counter-command-result-v1:' + cfg.eventId;
const controlKey = cfg => 'pcs-counter-control-v1:' + cfg.eventId + ':' + cfg.mode;
function loadControl(cfg) {
  if (!cfg) return null;
  const cached = load('pcs-counter-control-v1:' + cfg.eventId + ':' + cfg.mode);
  if (!cached || ![cached.opened,cached.closed].every(value => value === null || Number.isSafeInteger(value)) ||
      typeof cached.paused !== 'boolean' || typeof cached.verified !== 'boolean') return null;
  return cached;
}
function loadAssignedRole(cfg) {
  if (!cfg) return null;
  const value = load('pcs-counter-role-v1:' + cfg.eventId);
  return ['in','out'].includes(value) ? value : null;
}
function loadDeniedStation(cfg) {
  if (!cfg) return '';
  const cached = load('pcs-counter-denied-v1:' + cfg.eventId);
  return ['rejected','revoked','mismatch'].includes(cached) ? cached : '';
}
const approvalKey = cfg => 'pcs-counter-approved-v1:' + cfg.eventId;
function cachedApproval(cfg) {
  if (!dedicatedDay(cfg) || !device) return null;
  const saved=load(approvalKey(cfg));
  return saved?.device===device && ['in','out'].includes(saved.role) ? saved : null;
}
function loadEnded(cfg){return !!cfg && load('pcs-counter-ended-v1:'+cfg.eventId)===true;}
function pairingReady() {
  if (!dedicatedDay(settings) || !device || deniedStation || dayEnded) return false;
  if (approvalConfirmed && stationState==='approved' && assignedRole===settings.role) return true;
  // On a fresh online launch, always verify on the server first. Explicitly offline
  // launches may use an earlier successful approval of the same installation/day.
  return stationState==='unchecked' && navigator.onLine===false && cachedApproval(settings)?.role===settings.role;
}
async function refreshStart(){
  const config=settings;
  if(!config||!pairingReady()||roleDirectionCheck||roleChangeBusy||navigator.onLine===false)return false;
  const remote=await deadline(remoteApi(),'通信機能の読み込み');
  return settings===config&&await checkStation(config,remote)&&settings===config&&!captureBlockReason();
}
function selectMode(config,mode){
  if(config.mode===mode)return;
  config.mode=mode;
  $('ledgerMode').value=mode;
  result=null;resultScope=undefined;lastSuccessfulPull=0;
  editing=false;editParent=undefined;editTimeSource=undefined;$('ledgerTarget').value='';
  try{localStorage.setItem(setupKey,JSON.stringify(config));}catch{error('運用状態を保存できませんでした。');}
  changed();schedule(0);
}
function captureBlockReason() {
  if(roleChangeBusy)return '端末の役割を変更中です。';
  if(dayEnded)return '開催日が終了しました。次の開催日は新しくペアリングしてください。';
  if ((settings?.mode === 'live' || dedicatedDay(settings)) && deniedStation) return 'この端末の本番承認を確認してください。管理画面で再承認されるまで計測を待機します。';
  if (!pairingReady()) return '管理アプリで端末のペアリング承認を完了してください。';
  if(roleDirectionCheck)return '入口・出口が変更されました。認識調整で通過方向を確認してください。';
  if (dedicatedDay(settings) &&
      (!control || !Number.isSafeInteger(control.version))) return '管理画面からの運用設定をまだ確認できません。';
  if (control?.closed != null && control.closed <= Date.now()) return '管理画面で閉場済みです。';
  if (control?.paused) {
    if(control.waitReason)return control.waitReason;
    if(controlUnavailable)return '通信未確認。前回の計測待機・一時停止設定を保持しています。';
    if (dedicatedDay(settings) && settings.mode === 'test')
      return '試験運用外です。管理画面の開催状態を確認してください。';
    if (dedicatedDay(settings) && control.opened == null)
      return '開場待ちです。管理画面で対象のイベントを開いてください。';
    return '計測は一時停止中です。管理画面で運用状態を確認してください。';
  }
  if (assignedRole && settings?.role !== assignedRole) return '端末の設置区分が管理画面で変更されました。停止中に運用設定とA・Bの方向を確認してください。';
  return '';
}
function renderReleaseBackup() {
  const button=$('releaseBackup');
  if (!button) return;
  button.hidden=!activePending || !(dayEnded || stationState==='revoked');
  if (!button.hidden) button.textContent='未同期記録 '+activePending+'件を保存（JSON）';
}
function renderStation() {
  renderReleaseBackup();
  const statuses = {
    ended:'開催日終了・受付解除', unchecked:'端末登録の状態を未確認', missing:'未申請', pending:'承認待ち', approved:'承認済み',
    rejected:'申請が却下されました', revoked:'端末承認が解除されました', mismatch:'このSafariの登録と端末IDが一致しません',
  };
  $('counterStationState').textContent = !settings ? '開催日を選択して申請してください。'
    : (dayEnded ? statuses.ended : (statuses[stationState] ?? statuses.unchecked)) + (assignedRole ? ' · 管理側の指定 ' + (assignedRole === 'out' ? '出口' : '入口') : '') +
      (stationNote ? ' · ' + stationNote : '') +
      (stationState === 'approved' && (commandNote || heartbeatNote) ? ' · ' + (commandNote || heartbeatNote) : '');
  $('counterStationApply').textContent = '再申請';
  $('counterStationApply').disabled = pairingBusy || !settings || !device || dayEnded || !['rejected','revoked','missing'].includes(stationState);
  $('counterPairCode').textContent = '';
  $('pairExpiry').textContent = '';
  $('counterRemoteControl').textContent = controlUnavailable && stationState === 'approved'
    ? '通信未確認。前回の運用設定を保持しています。再接続後に自動で確認します。'
    : captureBlockReason() || (control ? '管理画面の集計期間を使用しています。' : '');
}
async function remoteApi() {
  if (remoteModule) return remoteModule;
  // The initial status check and record sync can start in the same tick.
  // Share one import, but allow a fresh URL if loading fails or times out.
  if (!remoteLoading) {
    const start=async()=>await import('./counter-sync.js?v=26&try=' + remoteAttempts++);
    remoteLoading=deadline(start(),'通信機能の読み込み')
      .then(api=>{remoteModule=api;return api;})
      .finally(()=>{remoteLoading=undefined;});
  }
  return remoteLoading;
}
function storeControl(config, next) {
  if (settings !== config || (!next && (control?.paused || control?.closed != null))) return;
  if (JSON.stringify(control) === JSON.stringify(next)) return;
  control = next;
  try { localStorage.setItem(controlKey(config), JSON.stringify(next)); }
  catch { error('取得した管理設定を端末に保存できませんでした。'); }
  window.dispatchEvent(new Event('pcs-counter-control-changed'));
  changed();
}
// A late receipt must never overwrite the result of a more recent action.
function rememberResult(config, record, late=false) {
  if (late) lateResult = record;
  else lastResult = record;
  try {localStorage.setItem(commandResultKey(config)+(late?':late':''),JSON.stringify(record));}
  catch {error('遠隔操作の結果を端末に保存できませんでした。');}
}
function savedResult(config, id) {
  if (lastResult?.id === id) return lastResult;
  if (lateResult?.id === id) return lateResult;
  const key=commandResultKey(config), saved=load(key);
  return saved?.id === id ? saved : load(key+':late');
}
// A timer cannot cancel a Firestore transaction. If our claim is confirmed
// only after timeout, report an interruption instead of acting on a late reply.
async function claimCommand(config, remote, id) {
  const claim = remote.updateStationCommand(config.eventId, id);
  try { return await deadline(claim, '指示の受信確認'); }
  catch (e) {
    if (e?.code === 'station-timeout') void claim.then(async won => {
      if (!won) return;
      rememberResult(config, {id,device,result:'interrupted'}, true);
      await deadline(remote.updateStationCommand(config.eventId,id,'interrupted'),'中断の報告');
    }).catch(() => {});
    throw e;
  }
}
async function readCommand(config, remote) {
  // Allow a confirmed server notification to satisfy an outstanding poll.
  const pending = {config};
  const pushed = new Promise(resolve => {
    pending.resolve = offer => { pending.offer = offer; resolve(offer); };
  });
  pendingCommandRead = pending;
  try {
    const row=await deadline(Promise.race([remote.readStationCommand(config.eventId), pushed]), '指示の確認');
    // The poll may have settled just before its continuation runs. Keep the
    // notification that arrived in that gap. The claim checks its ID again.
    return pending.offer ?? row;
  } catch (cause) {
    if (pending.offer) return pending.offer;
    throw cause;
  } finally {
    if (pendingCommandRead === pending) pendingCommandRead = undefined;
  }
}
function pollStationCommand(config, remote, station, offered) {
  if (settings !== config || !dedicatedDay(config) || !Number.isSafeInteger(control?.version) ||
      stationCommandFlight || !pairingReady() || document.hidden || navigator.onLine === false) return;
  const scope = config.eventId + ':' + config.mode + ':' + control.version;
  const now = performance.now();
  if (!offered && lastCommandScope === scope && now - lastCommandPoll < 12000) return;
  lastCommandScope = scope;
  lastCommandPoll = now;

  const active = () => settings === config && pairingReady() && !dayEnded;
  const matches = command => sameStationScope(command,
    releaseWatch?.config === config ? releaseWatch.station : station, config.mode, control?.version);
  const run = async () => {
    const command = offered ?? await readCommand(config, remote);
    if (!command || !active() || document.hidden) return;
    const saved = command.state === 'running' ? savedResult(config,command.id) : null;
    if (command.state === 'running' && saved?.id === command.id &&
        saved.device === device && Object.prototype.hasOwnProperty.call(stationResults,saved.result)) {
      await deadline(remote.updateStationCommand(config.eventId,command.id,saved.result,saved.downtimeMs));
      return;
    }
    if (command.state !== 'issued' || !matches(command)) return;
    // Use two server timestamps so a device clock error cannot reject a fresh command.
    if (station.lastSeen?.toMillis?.() - command.issuedAt?.toMillis?.() >= 120000) return;
    if (store?.canControlCamera && !await deadline(store.canControlCamera(window.counterStationCamera?.().leaseOwner))) return;
    if (!active() || document.hidden || !matches(command) || !await claimCommand(config,remote,command.id)) return;
    let outcome = 'failed', downtimeMs;
    try {
      if (!active() || !matches(command)) outcome = 'stale';
      else if (document.hidden) outcome = 'interrupted';
      else if (command.action === 'sync') {
        const until = performance.now()+20000;
        while (busy && settings === config && performance.now() < until) {
          await new Promise(resolve => setTimeout(resolve,250));
        }
        if (!active() || !matches(command) || document.hidden) outcome = 'stale';
        else outcome = busy ? 'busy' : await sync() ? 'ok' : 'failed';
      } else {
        const result = await window.counterStationAction?.(command.action);
        outcome = typeof result === 'string' ? result : result?.result ?? 'local';
        downtimeMs = result?.downtimeMs;
      }
    } catch {}
    rememberResult(config, {id:command.id,device,result:outcome,downtimeMs});
    if (active()) reportCameraState();
    await deadline(remote.updateStationCommand(config.eventId,command.id,outcome,downtimeMs),'指示の結果送信');
  };
  const flight = run();
  stationCommandFlight = flight;
  void flight.then(() => {
    if (!active()) return;
    commandFailures = 0;
    if (commandNote) {commandNote = ''; renderStation();}
  }, cause => {
    if (!active()) return;
    lastCommandPoll = -Infinity;
    commandNote = '指示の受信・結果送信を再確認しています。';
    renderStation();
    // A retry reads the latest state. It never directly repeats an action.
    if (cause?.code !== 'permission-denied' && ++commandFailures <= 2) scheduleControl(commandFailures * 3000);
  }).finally(() => {if (stationCommandFlight === flight) stationCommandFlight = null;});
}

let releaseWatch;
function stopWatch(){
  const watch=releaseWatch;
  releaseWatch=undefined;
  watch?.stop?.();
}
function watchRelease(config,remote,station){
  if (releaseWatch?.config === config && !releaseWatch.broken) {
    releaseWatch.station = station;
    return;
  }
  stopWatch();
  if (!remote.watchStationRelease) return;
  const watch={config,station};
  releaseWatch=watch;
  const refreshIf = needsRefresh => {
    const refresh = () => {
      if (watch===releaseWatch && settings===config && needsRefresh()) {
        void checkStation(config,remote).catch(()=>{});
      }
    };
    if(controlFlight)void controlFlight.promise.then(refresh,refresh);else refresh();
  };
  void remote.watchStationRelease(config.eventId,device,()=>{
    if(settings!==config||watch!==releaseWatch)return;
    stopWatch();
    // Invalidate reads started before the release, including a late approval.
    settings={...config};
    approvalConfirmed=false;assignedRole=null;stationState=deniedStation='revoked';
    try{
      localStorage.setItem(approvalKey(config),'null');
      localStorage.setItem('pcs-counter-denied-v1:'+config.eventId,JSON.stringify('revoked'));
    }catch{}
    renderStation();
    window.dispatchEvent(new Event('pcs-counter-control-changed'));
    scheduleControl(0);
  },version=>{
    refreshIf(()=>!(version<=control?.version));
  },async (id,data)=>{
    if(watch!==releaseWatch || settings!==config || watch.receiving===id || !pairingReady() || document.hidden)return;
    const offer=data?.id===id && data.state==='issued' ? data : undefined;
    if (offer && pendingCommandRead?.config===config) {
      pendingCommandRead.resolve(offer);
      await stationCommandFlight?.catch(()=>{});
      return;
    }
    watch.receiving=id;
    try {
      while(stationCommandFlight)await stationCommandFlight.catch(()=>{});
      if(watch!==releaseWatch||settings!==config||!pairingReady()||document.hidden)return;
      lastCommandPoll=-Infinity;
      pollStationCommand(config,remote,watch.station,offer);
      await stationCommandFlight?.catch(()=>{});
    } finally {
      if(watch.receiving===id)watch.receiving=undefined;
    }
  },()=>{
    if(watch===releaseWatch)watch.broken=true;
  },updatedAt=>{
    // Ignore our own heartbeats. Recheck as soon as the manager changes the assignment.
    const changed=()=>updatedAt.toMillis()>(watch.station.updatedAt?.toMillis?.()??0);
    if(changed())refreshIf(changed);
  }).then(stop=>{
    if(watch===releaseWatch&&settings===config)watch.stop=stop;
    else stop();
  }).catch(()=>{if(releaseWatch===watch)releaseWatch=undefined;});
}
let openingTimer;
function stationTime(raw=Date.now()){
  return raw+(clock&&!clockChanged?clock.offset:0);
}
function checkOpening(now=stationTime()){
  clearTimeout(openingTimer);
  if(settings?.mode!=='test'||dayEnded||!pairingReady()||control?.paused||!Number.isSafeInteger(control?.autoStart))return;
  const delay=control.autoStart-now;
  if(delay>0){
    openingTimer=setTimeout(()=>checkOpening(),Math.min(60000,delay));
    return;
  }
  const next=now<control.dayEnd?{...control.live,opened:control.autoStart,paused:false}:control.live;
  selectMode(settings,'live');
  storeControl(settings,next);
  renderStation();
}
function reportCameraState() {
  lastHeartbeat = -Infinity;
  if (pairingReady()) scheduleControl(500);
}
function reportDrainedBacklog() {
  if (!reportedBacklog || activePending !== 0 || stationState !== 'approved') return;
  reportedBacklog = false;
  lastHeartbeat = -Infinity;
  scheduleControl(500);
}
function heartbeat(config, remote, station) {
  const scope = JSON.stringify([config.eventId, config.mode, control?.version, station.role, station.updatedAt?.toMillis?.()]);
  const now = performance.now();
  if (heartbeatScope === scope && now - lastHeartbeat < 30000) return;
  if (heartbeatFlight) { heartbeatQueued = true; return; }
  heartbeatScope = scope;
  lastHeartbeat = now;
  const send = async () => {
    const state = window.counterStationCamera?.() ?? {};
    if (store?.canControlCamera && !await deadline(store.canControlCamera(state.leaseOwner))) {
      lastHeartbeat = -Infinity;
      return;
    }
    if (settings !== config || stationState !== 'approved' || (!dayEnded && !pairingReady()) || document.hidden) {
      lastHeartbeat = -Infinity;
      return;
    }
    const metrics = {
      version:'17', camera:state.camera === true, ai:state.ai === true,
      profile:['baseline','detail','lighting'].includes(state.profile) ? state.profile : 'unknown',
      pending:Math.min(activePending,1000000), mode:config.mode, configVersion:control?.version ?? null,
      ...(state.activity||state.fps!=null||state.inferenceMs!=null ? {lux:{
        fps:Number.isFinite(state.fps)?Math.min(240,Math.max(0,state.fps)):null,
        inferenceMs:Number.isSafeInteger(state.inferenceMs)?Math.min(60000,Math.max(0,state.inferenceMs)):null,
        activity:state.activity??null,
      }} : {}),
      alert:(state.paused || control?.paused || control?.closed != null) ? 'paused' : captureBlockReason() ? 'setup'
        : ['recalibrate','camera','storage'].includes(state.alert) ? state.alert
        : network === '同期エラー' ? 'network' : 'none',
    };
    // Keep reporting separate from counting and record uploads.
    await deadline(remote.heartbeatCounterStation(config.eventId,metrics,station),'端末状態の送信');
    if (settings === config && config.mode === metrics.mode) {
      reportedBacklog = metrics.pending > 0;
      reportDrainedBacklog();
    }
  };
  heartbeatFlight = send().then(() => {
    if (settings !== config) return;
    heartbeatFailures = 0;
    if (heartbeatNote) {heartbeatNote = '';renderStation();}
  }, () => {
    if (settings !== config || stationState !== 'approved') return;
    lastHeartbeat = -Infinity;
    heartbeatNote = '管理画面へ端末状態を再送します。';
    renderStation();
    if (++heartbeatFailures <= 2) scheduleControl(heartbeatFailures * 3000);
  }).finally(() => {
    heartbeatFlight = undefined;
    if (heartbeatQueued) {heartbeatQueued = false; scheduleControl(0);}
  });
}
function checkStation(config, remote) {
  if (controlFlight?.config === config) return controlFlight.promise;
  const promise = (async () => {
    const started=performance.now();
    const station = await readStatus(()=>remote.readCounterStation(config.eventId),'受付の承認確認');
    if (settings !== config) return false;

    stationNote = '';
    if (station && station.device !== device) {
      stationState = 'mismatch';
      assignedRole = null;
    } else {
      stationState = station?.status ?? 'missing';
      assignedRole = stationState === 'approved' && ['in','out'].includes(station?.role) ? station.role : null;
    }
    if (assignedRole) {
      try { localStorage.setItem('pcs-counter-role-v1:' + config.eventId,JSON.stringify(assignedRole)); } catch {}
    }
    if (stationState !== 'approved') approvalConfirmed = false;
    if (stationState !== 'approved') {try {localStorage.setItem(approvalKey(config), 'null');} catch {}}
    const denial = ['rejected','revoked','mismatch'].includes(stationState) ? stationState : '';
    if (denial || stationState === 'approved') {
      deniedStation = denial;
      try { localStorage.setItem('pcs-counter-denied-v1:' + config.eventId,JSON.stringify(denial)); } catch {}
    }
    renderStation();
    window.dispatchEvent(new Event('pcs-counter-control-changed'));
    if (stationState !== 'approved') { stopWatch(); return false; }
    let nextControl;
    try {nextControl=await readStatus(()=>remote.readCounterConfig(config.eventId,config.mode),'運用設定の取得');}
    catch(e){
      if(settings===config && String(e?.code??'').includes('permission-denied')){
        stopWatch();approvalConfirmed=false;
        stationState='revoked';deniedStation='revoked';assignedRole=null;
        try {localStorage.setItem(approvalKey(config),'null');localStorage.setItem('pcs-counter-denied-v1:'+config.eventId,JSON.stringify('revoked'));} catch {}
        renderStation();window.dispatchEvent(new Event('pcs-counter-control-changed'));
      }
      throw e;
    }
    if(settings!==config)return false;
    if(!nextControl || !Number.isSafeInteger(nextControl.version)){
      throw new Error('運用設定が未配信です。管理画面の開催状況を確認してください。');
    }
    const liveControl=config.mode==='live'?nextControl:await readStatus(()=>remote.readCounterConfig(config.eventId,'live'),'開催状況の確認');
    if(settings!==config)return false;
    if(!liveControl||!Number.isSafeInteger(liveControl.version))throw Error('開催状況を確認できません。');
    if(liveControl.closed!=null){
      dayEnded=true;
      try{localStorage.setItem('pcs-counter-ended-v1:'+config.eventId,'true');localStorage.setItem(approvalKey(config),'null');}catch{}
    }else if(!liveControl.paused&&liveControl.opened!=null){
      nextControl=liveControl;
      selectMode(config,'live');
    }else if(liveControl.paused&&liveControl.opened==null){
      const trial=config.mode==='test'?nextControl:await readStatus(()=>remote.readCounterConfig(config.eventId,'test'),'試験設定の確認');
      if(settings!==config)return false;
      if(!trial||trial.version!==liveControl.version)throw Error('運用状態の更新中です。');
      const plan=dedicatedDay(config)&&remote.readStationSchedule
        ?await readStatus(()=>remote.readStationSchedule(config.eventId),'開場予定の確認'):null;
      if(settings!==config)return false;
      if(plan&&(plan.version!==liveControl.version||!['prepare','trial'].includes(plan.stage)||
        !Number.isSafeInteger(plan.at)||!Number.isSafeInteger(plan.dayEnd)))throw Error('開場予定の更新中です。');
      const now=stationTime();
      if(plan&&now>=plan.at&&now<plan.dayEnd){
        selectMode(config,'live');
        nextControl={...liveControl,opened:plan.at,paused:false};
      }else if(plan&&now<plan.at&&(!trial.paused||trial.opened==null)){
        selectMode(config,'test');
        nextControl={...trial,paused:false,opened:trial.opened??(control?.autoStart===plan.at?control.opened:now),
          autoStart:plan.at,dayEnd:plan.dayEnd,live:liveControl};
      }else if(plan&&now>=plan.dayEnd&&plan.stage==='trial'&&!trial.paused&&trial.opened!=null){
        selectMode(config,'test');
        nextControl=trial;
      }else if(plan&&now>=plan.dayEnd){
        selectMode(config,"live");
        nextControl={...liveControl,waitReason:'開催日を過ぎています。管理画面で今日のイベントを選んで再申請してください。'};
      }else if(plan&&trial.paused&&trial.opened!=null){
        selectMode(config,'test');
        nextControl={...trial,waitReason:'管理画面で準備中に戻されました。開場後に計測を開始してください。'};
      }else if(!plan&&!trial.paused&&trial.opened!=null){
        nextControl=trial;
        selectMode(config,'test');
      }
    }
    const changedRole=assignedRole && config.role!==assignedRole;
    if(changedRole&&!dayEnded){
      localStorage.setItem('pcs-counter-role-check-v1:'+config.eventId,'true');
      localStorage.setItem(setupKey,JSON.stringify({...config,role:assignedRole}));
      config.role=assignedRole;
      deviceCount=0;
      changed();
      $('ledgerRole').value=assignedRole;
      roleDirectionCheck=true;
      window.dispatchEvent(new Event('pcs-counter-role-changed'));
    }
    approvalConfirmed=true;
    if(!dayEnded)watchRelease(config,remote,station);else stopWatch();
    if(!dayEnded)try {localStorage.setItem(approvalKey(config),JSON.stringify({device,role:assignedRole}));} catch {}
    controlUnavailable=navigator.onLine===false;
    if(!controlUnavailable)connection=observeConnection(connection,{success:true,roundTrip:performance.now()-started});
    storeControl(config,nextControl);
    checkOpening();
    renderStation();window.dispatchEvent(new Event('pcs-counter-control-changed'));
    if (releaseWatch?.config === config) {
      releaseWatch.checkedAt = started;
      releaseWatch.mode = config.mode;
      releaseWatch.version = control?.version;
    }
    if (settings === config && !dayEnded) pollStationCommand(config,remote,station);
    // Finished days still need a final status for record recovery until verification.
    if (settings === config) heartbeat(config,remote,station);
    return settings === config;
  })();
  void promise.catch(()=>{
    if(settings===config){
      controlUnavailable=true;
      renderStation();
      window.dispatchEvent(new Event('pcs-counter-control-changed'));
    }
  });
  const flight = {config,promise};
  controlFlight = flight;
  void promise.finally(() => { if (controlFlight === flight) controlFlight = null; }).catch(() => {});
  return promise;
}
function scheduleControl(ms = 15000) {
  const due = performance.now() + ms;
  if (controlDue <= due) return;
  clearTimeout(controlTimer);
  controlDue = due;
  controlTimer = setTimeout(async () => {
    controlDue = Infinity;
    const config = settings;
    if (config && device && !document.hidden && navigator.onLine !== false) {
      try {
        const approved = await checkStation(config,await deadline(remoteApi(),'通信機能の読み込み'));
        if (approved && stationState === 'approved' && ['未承認','同期エラー','オフライン'].includes(network) && !busy) schedule(0);
      } catch (error) {
        if (settings === config) {
          if (!String(error?.code ?? '').includes('permission-denied') && !busy) {
            connection=observeConnection(connection,{success:false,offline:navigator.onLine===false});renderState();
          }
          controlUnavailable=true;
          stationNote = 'サーバーに接続できません。端末内の記録を保持します。';
          renderStation();
        }
      }
    }
    scheduleControl(stationState==="pending"?3000:15000);
  },ms);
}
const iso = ms => Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : '';
const minutes = ms => Number.isFinite(ms) ? (ms / 60000).toFixed(2) : '算出不可';
const localDate = ms => Number.isFinite(ms) ? iso(ms - new Date(ms).getTimezoneOffset() * 60000).slice(0,23) : '';
const error = message => { $('ledgerError').textContent = message; };
function renderState() {
  renderReleaseBackup();
  $('ledgerState').textContent = settings
    ? (settings.mode === 'live' ? '本番' : '試験') + ' · ' + (settings.role === 'in' ? '入口' : '出口') +
      ' · 通信 ' + connection.label + ' · 同期 ' + network + ' · 未同期 ' + pending + '件'
    : '運用設定を保存すると通過ごとの記録を始めます。';
  if (syncError) $('ledgerState').textContent += ' · ' + syncError;
  if (pending>activePending) $('ledgerState').textContent += ' · 別の開催日・運用区分に未同期 '+(pending-activePending)+'件';
  if (retainedPending) $('ledgerState').textContent += ' · 同期できない旧端末記録 ' + retainedPending +
    '件。CSVで確認し、人数カウント管理画面で必要な修正を行ってください。';
  $('adaptiveSync').textContent = syncError ? network + ' · 未同期 ' + pending + '件' : '';
  $('clockState').textContent = clock && !clockChanged
    ? '時刻補正 ' + Math.round(clock.offset) + ' ms · 通信による誤差の目安 ±' +
      Math.round(clock.uncertainty) + ' ms · 測定 ' + new Date(clock.measured).toLocaleString('ja-JP')
    : '端末の時計を使用中です。';
  if(retryClockAt) $('clockState').textContent += ' 時刻合わせは自動で再試行します。';
}
function checkClock(rawAt) {
  const mono = performance.now();
  if (Math.abs(rawAt - lastClockSample.wall - (mono - lastClockSample.mono)) > 2500) clockChanged = true;
  if (clock && rawAt < clock.measured - 2500) clockChanged = true;
  lastClockSample = {wall: rawAt, mono};
}
function capture(rawAt, source) {
  if (!settings || !device) return undefined;
  checkClock(rawAt);
  if(settings.mode==="test"&&stationTime(rawAt)>=control?.autoStart)checkOpening(stationTime(rawAt));
  const usable = clock && !clockChanged;
  return {eventId: settings.eventId, mode: settings.mode, rawAt,
    ...(source==='manual'?{reason:'受付補正 +1'}:{}),
    ...(Number.isSafeInteger(control?.version) ? {configVersion:control.version} : {}),
    at: rawAt + (usable ? clock.offset : 0), device, station: settings.role, direction: settings.role,
    person: 'visitor', source, invalid: false, clockUncertainty: usable ? clock.uncertainty : null,
    clockWarning: clockChanged ? '端末の時計が変更された疑い' : !usable ? '時刻未補正'
      : rawAt - clock.measured > 3600000 ? '時刻補正が1時間以上前'
      : Math.abs(clock.offset) > 30000 ? '端末時刻差が30秒超（補正済み）' : ''};
}
// Only the last unedited passage from this installation may be withdrawn.
async function subtract(){
  if(!store||!pairingReady()||captureBlockReason())return error(captureBlockReason()||'接続状態を確認してください。');
  const current=settings;
  const rows=await store.ledger();
  if(current!==settings||!pairingReady()||captureBlockReason())return;
  const own=analyze(rows,{...current,...control}).effective
    .filter(r=>r.device===device&&r.direction===current.role&&!r.invalid&&!r.modified&&r.person==='visitor'&&r.at>=control.opened)
    .sort((a,b)=>b.at-a.at)[0];
  if(!own)return error('この端末で取り消せる通過記録がありません。');
  const before={at:own.at,direction:own.direction,person:'visitor',invalid:false,
    clockWarning:own.clockWarning??null,clockUncertainty:own.clockUncertainty??null};
  await store.addLedger({id:'edit:'+crypto.randomUUID(),kind:'revision',target:own.originalId,parent:own.originalId,
    reason:'受付補正 -1',resolves:[],device,station:current.role,source:'manual',rawAt:Date.now(),eventId:current.eventId,
    mode:current.mode,before,after:{...before,invalid:true},synced:false});
  error('');await refresh();schedule(500);return true;
}
function correction(row){
  return row.device===device&&row.source==='manual'&&
    (row.kind==='passage'&&row.reason==='受付補正 +1'||row.kind==='revision'&&row.reason==='受付補正 -1');
}
let refreshTimer;
function changed() {
  if (!refreshTimer) refreshTimer = setTimeout(() => {refreshTimer = null; void refresh().catch(e => error(e.message));}, 300);
}
function readLedger(fresh) {
  return !fresh && store.ledgerSnapshot ? store.ledgerSnapshot() : store.ledger();
}
async function refresh(fresh = false) {
  if (!store || !settings) return;
  const config = settings,requestedMode=config.mode;
  const rows = await readLedger(fresh);
  if (config !== settings||requestedMode!==config.mode) return;
  pending = activePending = retainedPending = 0;
  for (const row of rows) {
    if (row.synced) continue;
    pending++;
    if (row.eventId !== config.eventId || row.mode !== config.mode) continue;
    activePending++;
    if (!(automaticPassage(row) || correction(row)) || (assignedRole && row.station !== assignedRole)) retainedPending++;
  }
  reportDrainedBacklog();
  const windowSettings = control ? {...config,...control} : config;
  result = analyze(rows, {...windowSettings, verified: windowSettings.verified && windowSettings.closed != null &&
    lastSuccessfulPull >= windowSettings.closed && network === 'オンライン'});
  resultScope = config;
  deviceCount = 0;
  for (const row of result.effective) {
    if (row.device===device && row.direction===config.role && !row.invalid &&
        row.person==='visitor' && row.at >= (control?.opened ?? 0)) deviceCount++;
  }
  const {entries, exits, occupancy, area, sumAverage, integralAverage, estimate, issues} = result;
  $('ledgerSummary').textContent = [
    '入場 ' + entries + '人　退場 ' + exits + '人　滞在人数 ' + occupancy + '人',
    '累積滞在 ' + minutes(area) + ' 人・分',
    '確定平均（時刻差 / 人数積分） ' + minutes(sumAverage) + ' / ' + minutes(integralAverage) + ' 分',
    '暫定平均 ' + minutes(estimate) + ' 分。開場中に10件以上入場し、現在空室で、未同期や異常がない時点の累積人・分 ÷ 入場数。',
    '判定 ' + (sumAverage != null ? '確定可能' : '確定条件未充足') + ' · イベント内未同期 ' + result.pending + '件 · 異常 ' + issues.length + '件',
  ].join('\n');
  $('ledgerIssues').replaceChildren(...issues.slice(0, 50).map(({code,at,target}) => {
    const item = document.createElement('li');
    item.textContent = code + ' · ' + iso(at) + ' · ' + target;
    return item;
  }));
  if (!editing && !$('ledgerEdit').hidden) {
    const previous = $('ledgerTarget').value;
    $('ledgerTarget').replaceChildren(new Option('新規通過記録',''), ...result.effective.slice()
      .sort((a,b) => b.at - a.at).map(r => new Option(
        iso(r.at) + ' · ' + (r.direction === 'in' ? '入場' : '退場') + (r.invalid ? ' · 無効' : '') + ' · ' + r.originalId.slice(-8),
        r.originalId)));
    if (result.effective.some(r => r.originalId === previous)) $('ledgerTarget').value = previous;
  }
  renderState();
}

// Only repeat idempotent reads. Never replay commands or writes on timeout.
async function readStatus(read,label){
  try {return await deadline(read(),label);}
  catch(e){
    if(navigator.onLine===false || !['station-timeout','unavailable','deadline-exceeded'].includes(e?.code))throw e;
    return deadline(read(),label);
  }
}
async function deadline(work,label='同期',ms=15000) {
  let timer;
  try {
    return await Promise.race([work, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(label+'の応答が'+(ms/1000)+'秒以内に届きませんでした。通信環境を確認してください。'),{code:'station-timeout'})), ms);
    })]);
  } finally {clearTimeout(timer);}
}
function automaticPassage(row) {
  return row.kind === 'passage' && row.source === 'auto' && row.person === 'visitor' && row.device === device && row.station === row.direction;
}
function schedule(ms) {
  // Keep the earliest deadline even when people are passing continuously.
  const due = performance.now() + ms;
  if (syncDue <= due) return;
  clearTimeout(syncTimer);
  syncDue = due;
  syncTimer = setTimeout(() => {
    syncDue = Infinity;
    if (navigator.onLine === false) {
      // The online event normally wakes us immediately. Keep a fallback
      // for browsers which missed the event while suspended.
      schedule(30000);
      return;
    }
    void sync(true);
  }, ms);
}
async function refreshClock(config,remote) {
  const sent=Date.now(), mono=performance.now();
  if(settings!==config||measuringClock||mono<retryClockAt||
    (clock&&!clockChanged&&sent>=clock.measured&&sent-clock.measured<=600000))return;
  measuringClock=true;
  try {
    const server=await deadline(remote.serverClock(config.eventId),'時刻合わせ',5000);
    if(settings!==config||!pairingReady())return;
    const sample=estimateClock(sent,Date.now(),server,performance.now()-mono);
    clock={...sample,offset:Math.round(sample.offset),uncertainty:Math.ceil(sample.uncertainty)};
    clockChanged=false;
    retryClockAt=0;
    lastClockSample={wall:Date.now(),mono:performance.now()};
    try {localStorage.setItem('pcs-counter-clock-v1',JSON.stringify(clock));} catch {}
    checkOpening();
  } catch {
    retryClockAt=performance.now()+60000;
  } finally {
    measuringClock=false;
    renderState();
  }
}
// Only automatic uploads can share a recent successful check. Keep the
// independent 15s control timer, live revocation listener and server rules.
function recentlyChecked(config) {
  const watch = releaseWatch;
  return !controlFlight && !controlUnavailable && pairingReady() && watch?.config === config &&
    watch.stop && !watch.broken && watch.mode === config.mode && watch.version === control?.version &&
    performance.now() - watch.checkedAt < 12000;
}
async function sync(automatic = false) {
  if (busy || !store || !settings || !device) return;
  const config = settings;
  let scopeMode,scopeRole;
  const current = () => settings === config && stationState === 'approved' &&
      config.mode === scopeMode && assignedRole === scopeRole;
  busy = true;
  network = '同期中';
  renderState();
  try {
    if (navigator.onLine === false) throw new Error('インターネットに接続していません。');
    const remote = await deadline(remoteApi(),'通信機能の読み込み');
    if (!(automatic && recentlyChecked(config)) && !await checkStation(config,remote)) {
      network = '未承認';
      syncError = '';
      retry = 15000;
      return;
    }
    scopeMode = config.mode;
    scopeRole = assignedRole;
    void refreshClock(config,remote);
    const snapshot = await readLedger(!automatic);
    // Prioritize the current day. Never attribute a delayed trial response to live records.
    const activeScope = JSON.stringify([config.eventId,scopeMode]);
    const scopes = new Map([[activeScope,{eventId:config.eventId,mode:scopeMode,rows:[]}]]);
    for (const row of snapshot) {
      if (row.synced) continue;
      const key = JSON.stringify([row.eventId,row.mode]);
      if (!scopes.has(key)) scopes.set(key,{eventId:row.eventId,mode:row.mode,rows:[]});
      scopes.get(key).rows.push(row);
    }
    const send = (...args) => {
      if (!current()) throw new Error('運用状態が変わったため送信を保留しました。');
      return deadline(remote.pushOperations(...args));
    };
    let activeError;
    for (const [scope,{eventId,mode,rows}] of scopes) {
      try {
        if (!current()) break;
        let role = scopeRole;
        if (eventId !== config.eventId) {
          const other = await deadline(remote.readCounterStation(eventId));
          if (other?.status !== 'approved' || other.device !== device) continue;
          role = other.role;
        }
        if (!current()) break;
        const allowed = rows.filter(row => automaticPassage(row) && row.station === role);
        // A failed write must not stop the other station's counts coming in.
        // Keep dependent corrections queued until their original passages are uploaded.
        try {
          await uploadPending(store, allowed, eventId, mode, send);
          for(const kind of ['passage','revision']){
            const changes=rows.filter(row=>correction(row)&&row.kind===kind&&row.station===role);
            await uploadPending(store,changes,eventId,mode,send);
          }
        } catch(e) {
          if (scope === activeScope) activeError=e;
        }
        if (!current()) break;
        if (scope !== activeScope) continue;
        let activeCursor = await store.readCursor?.(eventId,mode);
        do {
          const page = await deadline(remote.pullOperations(eventId,mode,activeCursor));
          if (!page.rows.length) break;
          await store.mergeLedger(page.rows, page.cursor && {eventId,mode,cursor:page.cursor});
          activeCursor = page.cursor;
          if (page.rows.length < 200) break;
        } while (current());
      } catch (e) {
        // Older queues are retained locally and shown separately. They must
        // not turn a successful sync of the current event into a failure.
        if (scope === activeScope) activeError=e;
      }
    }
    if (!current()) return false;
    if (navigator.onLine === false) throw new Error('通信が切れました。');
    if (activeError) throw activeError;
    network = 'オンライン';
    syncError = '';
    lastSuccessfulPull = stationTime();
    retry = 5000;
  } catch (e) {
    if (settings===config && !String(e?.code ?? '').includes('permission-denied')) {
      connection=observeConnection(connection,{success:false,offline:navigator.onLine===false});
    }
    network = navigator.onLine === false ? 'オフライン' : '同期エラー';
    syncError = '端末内の記録を保持して再試行します。 ' + e.message;
    retry = Math.min(retry * 2, 120000);
  } finally {
    if (settings !== config || (scopeMode && !current())) {
      network = '同期未確認';
      syncError = '';
      schedule(0);
    }
    busy = false;
    try {await refresh(!automatic);} catch (e) {error(e.message);}
    schedule(network === 'オンライン' ? (activePending > retainedPending ? 3000 : 30000) : retry);
  }
  return network === 'オンライン' && current();
}

function fillRecord(row) {
  editTimeSource = row;
  $('editAt').value = localDate(row?.at ?? Date.now());
  $('editDirection').value = row?.direction ?? settings?.role ?? 'in';
  $('editPerson').value = row?.person ?? 'visitor';
  $('editInvalid').checked = !!row?.invalid;
}
function selectRecord() {
  const id = $('ledgerTarget').value;
  const row = result?.effective.find(entry => entry.originalId === id);
  editParent = row?.id;
  editing = !!id;
  fillRecord(row);
  $('editHistory').textContent = (result?.selected ?? []).filter(r => r.kind === 'revision' && r.target === id)
    .map(r => iso(r.rawAt) + ' · ' + r.device + ' · ' + r.reason + '\n' + JSON.stringify(r.before) + ' → ' + JSON.stringify(r.after)).join('\n');
}
$('ledgerTarget').addEventListener('change', selectRecord);
$('restoreLedger').addEventListener('click', () => {
  const original = result?.selected.find(r => r.id === $('ledgerTarget').value);
  if (original) fillRecord(original);
});
$('ledgerEdit').addEventListener('submit', async event => {
  event.preventDefault();
  if (window.counterAdaptive?.isolated()) return error('認識設定の試験を終了してから通過記録を修正してください。');
  if (!store || !settings || !pairingReady()) return error('先に端末のペアリングを完了してください。');
  const at = new Date($('editAt').value).getTime();
  const reason = $('editReason').value.trim();
  if (!Number.isFinite(at) || !reason) return error('通過時刻と理由を入力してください。');
  const id = $('ledgerTarget').value, now = Date.now();
  const keptTime = editTimeSource && Math.trunc(editTimeSource.at) === at;
  const after = {at: keptTime ? editTimeSource.at : at, direction: $('editDirection').value,
    person: $('editPerson').value, invalid: $('editInvalid').checked,
    clockWarning: keptTime ? editTimeSource.clockWarning : '',
    clockUncertainty: keptTime ? editTimeSource.clockUncertainty : null};
  const base = {...capture(now,'manual'), synced: false};
  const parent = editParent;
  const conflictIds = result?.selected.filter(r => r.target === id && r.parent === parent).map(r => r.id) ?? [];
  try {
    const before = result?.effective.find(r => r.originalId === id && r.id === parent);
    if (id && !before) return error('対象が更新されました。選び直してください。');
    if (id && conflictIds.length > 1 && !confirm('競合した修正を残し、フォームの内容を採用しますか？')) return;
    const row = id ? {...base, kind: 'revision', id: 'edit:' + crypto.randomUUID(), target: id, parent,
      reason, resolves: conflictIds.length > 1 ? conflictIds : [],
      before: Object.fromEntries(Object.keys(after).map(k => [k,before[k] ?? null])), after}
      : {...base, ...after, rawAt: at, createdAt: now, kind: 'passage', id: 'ledger:' + crypto.randomUUID(), reason};
    await store.addLedger(row);
    editing = false;
    $('ledgerTarget').value = '';
    $('editReason').value = '';
    await refresh();
    selectRecord();
    schedule(500);
  } catch (e) {error('保存できませんでした。 ' + e.message);}
});

$('ledgerSetup').addEventListener('submit',event=>{event.preventDefault();void applySetup();});
async function applySetup(){
  if(pairingBusy||roleChangeBusy)return;
  const wasPaired=pairingReady();
  if(wasPaired && settings?.eventId!==$('ledgerEvent').value)return;
  if(!wasPaired && !$('counterStationName').value.trim())return error('名前を入力してください。');
  if (window.counterAdaptive?.isolated()) return error('認識設定の試験を終了してから運用設定を変更してください。');
  if (! $('stopButton').disabled) return error('カメラを停止してから設定してください。');
  const eventId = $('ledgerEvent').value.trim();
  const opened = settings?.eventId===eventId ? settings.opened : Date.now();
  const closed = null;
  if (!dedicatedDay({eventId}) || !Number.isFinite(opened) ||
      (closed != null && (!Number.isFinite(closed) || closed < opened))) return error('管理アプリに表示される開催日IDを確認してください。');
  if (wasPaired && settings.eventId===eventId && assignedRole && $('ledgerRole').value!==assignedRole) {
    const requested=$('ledgerRole').value;
    if(navigator.onLine===false)return error('入口・出口の変更には通信接続が必要です。');
    if(!store)return error('端末内記録を読み込み中です。');
    const config=settings;
    roleChangeBusy=true;$('pairSubmit').disabled=true;
    window.dispatchEvent(new Event('pcs-counter-control-changed'));
    try{
      if(busy)throw Error('同期中です。完了後にもう一度変更してください。');
      await sync();
      if(settings!==config||!pairingReady()||dayEnded)throw Error('端末の承認状態が変更されました。');
      const rows=await store.ledger();
      if(rows.some(row=>!row.synced&&row.eventId===eventId&&row.device===device))throw Error('未同期記録が残っています。同期または管理者による記録回収を先に行ってください。');
      const remote=await deadline(remoteApi(),'通信機能の読み込み');
      if(window.counterStationCamera?.().camera===true||!$('stopButton').disabled)throw Error('カメラを停止してください。');
      await deadline(remote.heartbeatCounterStation(eventId,{version:'17',camera:false,ai:false,profile:'unknown',pending:0,alert:'setup',mode:config.mode,configVersion:control?.version??null}));
      await remote.changeCounterStationRole(eventId,requested,device);
      await checkStation(config,remote);
      error('入口・出口を変更しました。認識調整で通過方向を確認してください。');
    }catch(e){error(e.message||'役割を変更できませんでした。');}
    finally{roleChangeBusy=false;$('pairSubmit').disabled=false;$('ledgerRole').value=settings?.role??'in';renderStation();window.dispatchEvent(new Event('pcs-counter-control-changed'));scheduleControl(0);schedule(0);}
    return;
  }
  const next = {eventId, mode: $('ledgerMode').value, role: $('ledgerRole').value,
    opened, closed, verified: closed != null && $('ledgerVerified').checked};
  try {
    if (!device) {
      const id = crypto.randomUUID();
      localStorage.setItem('pcs-counter-device-v1', JSON.stringify(id));
      device = id;
    }
    localStorage.setItem(setupKey, JSON.stringify(next));
    const dayChanged = !settings || settings.eventId !== next.eventId;
    const scopeChanged = dayChanged || settings.mode !== next.mode;
    stopWatch();
    reportedBacklog=false;
    heartbeatNote=commandNote='';
    heartbeatFailures=commandFailures=0;
    lastCommandPoll=lastHeartbeat=-Infinity;
    settings = next;
    if(requestedDay&&requestedDay!==eventId&&window.location){
      const url=new URL(window.location.href);
      url.searchParams.delete("day");
      window.history.replaceState(null,"",url);
    }
    if (scopeChanged) {
      deviceCount=0;
      control = loadControl(settings);
      controlUnavailable = !!control;
      if(dayChanged){approvalConfirmed=false;stationState='unchecked';assignedRole=null;dayEnded=loadEnded(settings);roleDirectionCheck=load('pcs-counter-role-check-v1:'+settings.eventId)===true;}
      deniedStation = loadDeniedStation(settings);
      stationNote = '';
    }
    renderStation();
    window.dispatchEvent(new Event('pcs-counter-control-changed'));
    window.dispatchEvent(new Event("pcs-counter-role-changed"));
    lastSuccessfulPull = 0;
    editing = false;
    $('ledgerTarget').value = '';
    error('');
    if(!wasPaired){await requestPairing();}
    await refresh();
    selectRecord();
    schedule(0);
    scheduleControl(0);
  } catch (e) {error('運用設定を保存できませんでした。 ' + e.message);}
}

$('exportLedger').addEventListener('click',()=>void exportReport($('ledgerExport').value));
async function exportReport(kind){
  const scope=settings;
  if (!settings || !store) return error('先に運用設定を保存してください。');
  try {await refresh(true);} catch (e) {return error(e.message);}
  if(settings!==scope||!pairingReady())return error('受付の状態が変わりました。');
  const {effective, selected, hours, timeline, issues, sumAverage, integralAverage, area, estimate, pending} = result;
  const unsynced = new Set();
  if (kind === 'passages') {
    for (const row of selected) if (!row.synced) unsynced.add(row.target ?? row.id);
  }
  const reports = {
    passages: () => [['記録ID','イベント','運用','元の日時 UTC','補正日時 UTC','端末','設置区分','方向','来場者区分','自動・手動','同期','修正','無効','時刻誤差ms'],
      ...effective.map(r => [r.originalId,r.eventId,r.mode,iso(r.rawAt),iso(r.at),r.device,r.station,r.direction,r.person,r.source,
        unsynced.has(r.originalId) ? '未同期' : '同期済み',
        r.modified,r.invalid,r.clockUncertainty])],
    edits: () => [['修正ID','元記録ID','直前版ID','修正時刻 UTC','端末','理由','修正前','修正後','同期済み'],
      ...selected.filter(r => r.kind === 'revision').map(r => [r.id,r.target,r.parent,iso(r.rawAt),r.device,r.reason,JSON.stringify(r.before),JSON.stringify(r.after),r.synced])],
    hours: () => [['時刻 JST','入場','退場'], ...hours.map(r => [iso(r.at + 32400000).replace('Z','+09:00'),r.entries,r.exits])],
    timeline: () => [['日時 UTC','滞在人数'],[iso(control ? control.opened : settings.opened),0],...timeline.map(r => [iso(r.at),r.occupancy])],
    average: () => [['イベント','運用','確定時刻差 分','確定積分 分','累積 人分','暫定 分','未同期','異常数'],
      [settings.eventId,settings.mode,minutes(sumAverage),minutes(integralAverage),minutes(area),minutes(estimate),pending,issues.length]],
    issues: () => [['異常','日時 UTC','対象'], ...issues.map(r => [r.code,iso(r.at),r.target])],
  };
  const url = URL.createObjectURL(new Blob([csv(reports[kind]())], {type: 'text/csv;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'counter-' + settings.eventId + '-' + settings.mode + '-' + kind + '.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return true;
}
$('releaseBackup')?.addEventListener('click', () => $('exportPendingJson').click());
$('exportPendingJson').addEventListener('click',exportPending);
async function exportPending(){
  if (!settings || !store) return error('先に運用設定を保存してください。');
  const scope = settings;
  try {
    const rows = (await store.ledger()).filter(row => row.eventId === scope.eventId && row.mode === scope.mode && !row.synced);
    if (settings !== scope) return;
    if (!rows.length) return error('選択中のイベント・運用区分に未同期記録はありません。');
    const clip = row => {
      if (row.kind !== 'revision') return row;
      // Old local drafts carry additional fields copied from the automatic passage.
      const {direction,person,invalid,clockWarning,clockUncertainty,configVersion,...revision} = row;
      return revision;
    };
    const window = control ?? scope;
    const savedAt = Date.now();
    const from = window.opened ?? 0;
    const blob = new Blob([JSON.stringify({schema:'counter-day-backup',version:1,scope:scope.eventId,mode:scope.mode,
      name:'未同期記録',savedAt,window:{from,to:window.closed ?? Math.max(from,savedAt)},operations:rows.map(clip)},null,2)],{type:'application/json'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'counter-' + scope.eventId + '-' + scope.mode + '-pending.json';
    document.body.append(link);link.click();link.remove();
    setTimeout(() => URL.revokeObjectURL(url),30000);
    error('');return true;
  } catch (cause) {error('未同期記録を出力できませんでした。 ' + cause.message);}
}
async function requestPairing() {
  if (!settings || !device || dayEnded || pairingBusy) return;
  const config = settings;
  const name = $('counterStationName').value.trim();
  if (!name || name.length > 40) return error('名前を1〜40文字で入力してください。');
  if (navigator.onLine === false) return error('端末登録にはインターネット接続が必要です。');
  pairingBusy=true;
  $('counterStationApply').disabled = true;
  $('pairSubmit').disabled=true;
  try {
    const remote = await deadline(remoteApi(),'通信機能の読み込み');
    // Keep the name already shown to the manager if this request is pending.
    const existing=await readStatus(()=>remote.readCounterStation(config.eventId),'受付の承認確認');
    if(settings!==config)return;
    if(existing?.status==='approved'){await checkStation(config,remote);return;}
    if(existing?.status==='pending'){
      $('counterStationName').value=existing.name;
      localStorage.setItem(pairingNameKey(config),JSON.stringify(existing.name));
      await checkStation(config,remote);
      return;
    }
    await deadline(remote.requestCounterStation(config.eventId,{name,device,role:config.role}));
    if (settings === config) {
      localStorage.setItem(pairingNameKey(config),JSON.stringify(name));
      error('');
      await checkStation(config,remote);
      schedule(0);
    }
  } catch (e) {
    if (settings === config) error('端末登録を申請できませんでした。 ' + e.message);
  } finally { pairingBusy=false;$('pairSubmit').disabled=false;renderStation(); }
}
$('counterStationApply').addEventListener('click',()=>{if(!$('counterStationApply').disabled)void requestPairing();});
$('syncLedger').addEventListener('click', () => { if (!busy) { clearTimeout(syncTimer); syncDue=Infinity; void sync(); } });
function resumeConnection() {
  if (document.hidden) return;
  lastCommandPoll = lastHeartbeat = -Infinity;
  if (retryClockAt) retryClockAt = 0;
  scheduleControl(0);
  schedule(500);
}
function disconnected() {
  connection=observeConnection(connection,{success:false,offline:true});
  controlUnavailable=true;
  network='オフライン';
  syncError='通信が戻るまで記録を端末内に保存します。';
  renderStation();
  renderState();
}
window.addEventListener('offline', disconnected);
if (navigator.onLine === false) disconnected();
window.addEventListener('online', () => {renderStation();window.dispatchEvent(new Event('pcs-counter-control-changed'));resumeConnection();});
window.addEventListener('pageshow', event => { if (event.persisted) resumeConnection(); });
window.addEventListener('focus', () => {changed(); scheduleControl(0); schedule(500);});
document.addEventListener('visibilitychange', resumeConnection);
setInterval(() => {if (stationState === 'pending') renderStation();},5000);
setInterval(() => {
  checkClock(Date.now());
  if (!document.hidden) changed();
}, 30000);

if (settings) {
  $('ledgerEvent').value = settings.eventId;
  $('ledgerMode').value = settings.mode;
  $('ledgerRole').value = settings.role;
  $('ledgerOpen').value = localDate(settings.opened).slice(0,16);
  $('ledgerClose').value = localDate(settings.closed).slice(0,16);
  $('ledgerVerified').checked = settings.verified;
  $('counterStationName').value = load(pairingNameKey(settings)) || (settings.role==='out'?'展示室 出口':'展示室 入口');
}
function attach(value) {
  store = value;
  checkOpening();
  changed();
  schedule(500);
  scheduleControl(500);
}
window.counterLedger = {applySetup,exportReport,exportPending,prepareOffline,
  syncNow:()=>sync(false),
  syncStatus:()=>({mode:settings?.mode,version:control?.version,network,busy,
    assignment:releaseWatch?.station?.updatedAt?.toMillis?.(),pending:result&&resultScope===settings?activePending:undefined,
    other:Math.max(0,pending-activePending)}),
  reportCameraState,refreshStart,capture, subtract, preview:async(...args)=>(await remoteApi()).watchPreview(settings.eventId,...args), device:()=>device, role: () => settings?.role, configured: () => !!settings, setupBusy: () => pairingBusy||roleChangeBusy, defaultName: () => {if(!device){device=crypto.randomUUID();localStorage.setItem("pcs-counter-device-v1",JSON.stringify(device));}return "受付端末 "+device.slice(-4).toUpperCase();}, enrollmentDays: async () => readStatus(async()=>(await deadline(remoteApi(),'通信機能の読み込み')).listCounterEnrollmentDays(),'開催日一覧の取得'), pairingStatus: () => stationState, day: () => settings?.eventId, paired: pairingReady, directionCheck: () => roleDirectionCheck, confirmDirection: () => {if(!pairingReady())return;try{localStorage.setItem('pcs-counter-role-check-v1:'+settings.eventId,'false');}catch(e){error('確認結果を保存できません。');return;}roleDirectionCheck=false;renderStation();window.dispatchEvent(new Event('pcs-counter-control-changed'));}, ended: () => dayEnded, refreshPairing: () => {scheduleControl(0);schedule(0);}, summary: () => result && resultScope === settings ? {entries:result.entries,exits:result.exits,occupancy:result.occupancy,mode:settings.mode,
    deviceCount} : null, attach, changed:()=>{changed();if(!busy&&navigator.onLine&&network!=='同期エラー')schedule(800)}, captureBlockReason};
if (window.counterRecordStore) attach(window.counterRecordStore);
fillRecord();
renderState();
renderStation();

const offlineState = $('offlineState');
const preparedKey = 'pcs-counter-offline-v10';
async function offlineLabel() {
  let ready = false;
  if (navigator.serviceWorker?.controller?.scriptURL.endsWith('/counter-offline.js') && load(preparedKey)) {
    try {
      const requests = await (await caches.open('pcs-counter-model-assets-v1')).keys();
      ready = (await caches.keys()).includes('pcs-counter-v57') &&
        requests.some(r => r.url.endsWith('/efficientdet_lite0.tflite')) &&
        requests.some(r => r.url.endsWith('/quant2/075/model-stride16.json'));
    } catch {}
  }
  offlineState.textContent = ready
    ? 'モデルのオフライン準備済み。カメラを使う前に通信を切って起動確認できます。'
    : '初回はオンラインでモデルのオフライン準備を行ってください。';
}
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./counter-offline.js').then(offlineLabel)
    .catch(e => {offlineState.textContent = 'オフライン準備に失敗しました。 ' + e.message;});
  navigator.serviceWorker.addEventListener('controllerchange', offlineLabel);
}
$('prepareOffline').addEventListener('click',prepareOffline);
async function prepareOffline(){
  if (!navigator.serviceWorker?.controller?.scriptURL.endsWith('/counter-offline.js')) {
    offlineState.textContent = 'オフライン準備の起動中です。少し待って再試行してください。';
    return;
  }
  if ($('startButton').disabled) {
    offlineState.textContent = 'カメラを停止してからオフライン準備を行ってください。';
    return;
  }
  const button = $('prepareOffline');
  button.disabled = true;
  $('startButton').disabled = true;
  let pipeline;
  try {
    pipeline = await createVisionPipeline({onProgress: message => {offlineState.textContent = message;}});
    localStorage.setItem(preparedKey, 'true');
    await offlineLabel();
  } catch (e) {offlineState.textContent = 'オフライン準備に失敗しました。 ' + e.message;}
  finally {
    pipeline?.close();
    button.disabled = false;
    $('startButton').disabled = false;
  }
}
