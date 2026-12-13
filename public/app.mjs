const $ = id => document.getElementById(id);
const number = n => Number(n).toLocaleString('ja-JP');
const formatTime = new Intl.DateTimeFormat('ja-JP', {timeZone:'Asia/Tokyo',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const formatDate = new Intl.DateTimeFormat('ja-JP', {timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'});
const clock = t => {const d=new Date(t);return Number.isFinite(+d)?formatTime.format(d):'—';};
const date = t => {const d=new Date(t);return Number.isFinite(+d)?formatDate.format(d):'—';};
const labels = {'in':'入場',out:'退場',undo:'取消','undo-in':'入場取消','undo-out':'退場取消'};
const text = (id,v) => {if($(id).textContent!==v) $(id).textContent=v;};
const err = e => String(e?.code||'').split('/').pop();
const roles = {admin:'管理者', operator:'受付担当', viewer:'閲覧のみ'};
let api, user, current, pending, accountKey, lastSync=0, generation=0, approval;
let approvalContext='';
let firstPagesView=true;
function refreshApproval(){
 if(!approval)return;
 const uid=user?.uid??null, role=current?.role??null, visible=Boolean(uid&&role==='admin'&&!$('manage').hidden);
 const key=JSON.stringify([uid,role,visible]);
 if(key===approvalContext)return;
 approvalContext=key;
 if(!uid){approval.clear();return;}
 Promise.resolve(approval.refresh({uid,role,visible})).catch(()=>{});
}
let healthy=false, storageOK=true, busy=false, refreshing=false, issue='', page=0;
let items=[], truncated=false, historySeq=0, historyRevision=-1, historyOK=false, editing=false;
const pageSize=15, staleAfter=20_000;
let staleTimer, historyFetching=-1, historyView=0, exporting=false;
function stale(){return Date.now()-lastSync>=staleAfter;}
function historyVisible(){
  return Boolean(user&&current?.role==='admin'&&!document.hidden&&!$('manage').hidden&&!$('history').hidden);
}
function exportReady(){
  return historyVisible()&&available()&&!exporting&&historyOK&&items.length>0&&historyRevision===current.event.revision;
}
function tell(message,state='neutral',retry=''){
  text('notice',message);
  $('feedback').dataset.state=state;
  $('retry').hidden=!retry;
  if(retry) text('retry',retry);
}
function stamp(s){
  if(!s||s.uid!==user?.uid)throw Object.assign(Error('identity'),{code:'unauthenticated'});
  if(!s.event||!Object.hasOwn(roles,s.role)) throw Error('state');
  const e=s.event;
  if(![e.entries,e.exits,e.inside,e.revision,e.capacity].every(x=>Number.isSafeInteger(x)&&x>=0)
      ||e.inside!==e.entries-e.exits||!['open','closed'].includes(e.status)) throw Error('state');
  if(current && e.revision<current.event.revision)return false;
  if(s.role!=='admin'&&current?.role==='admin'){
    ++historySeq;historyFetching=-1;items=[];historyOK=false;historyRevision=-1;editing=false;page=0;
    $('settings').reset();historyTable();
  }
  current=s; healthy=true; lastSync=Date.now(); issue='';
  if(firstPagesView && api.pagesPreview){
    firstPagesView=false;
    if(document.documentElement.dataset.view==='manage'&&s.role==='admin')tab(true);
  }
  refreshApproval();
  // Keep the existing safety window even when a refresh is still pending.
  clearTimeout(staleTimer);
  staleTimer=setTimeout(()=>{if(user&&healthy&&stale())render();},staleAfter+1);
  return true;
}
function getPending(){
  if(!accountKey)return null;
  try{
    const raw=localStorage.getItem(accountKey);
    const op=raw===null?null:JSON.parse(raw);
    if(raw!==null&&(!op||typeof op.id!=='string'||!['in','out','undo'].includes(op.kind)
      ||!Number.isSafeInteger(op.amount)||op.amount<1||op.amount>50))throw Error('pending');
    storageOK=true; return op;
  } catch{storageOK=false; return pending;}
}
function removePending(id){
  const stored=getPending();
  if(!storageOK)return false;
  if(stored?.id===id){
    try{localStorage.removeItem(accountKey);}catch{storageOK=false;return false;}
  }
  pending=getPending();
  return storageOK&&pending?.id!==id;
}
function available(){
  return Boolean(user&&healthy&&current&&!issue&&storageOK&&!busy&&!pending&&navigator.onLine
    &&!stale());
}
function canRecord(){
  return available()&&current.event.status==='open'&&['admin','operator'].includes(current.role);
}
function gate(label,type=''){
  text('gate',label);$('gate').dataset.gate=type;
}
function tab(admin=false){
  admin=Boolean(admin&&current?.role==='admin');
  if(!admin){++historySeq;++historyView;historyFetching=-1;}
  $('desk').hidden=admin;$('manage').hidden=$('history').hidden=!admin;
  for(const [id,on] of [['desk-tab',!admin],['admin-tab',admin]]){
    if(on)$(id).setAttribute('aria-current','page');else $(id).removeAttribute('aria-current');
  }
  document.title='人数カウント｜'+(admin?'管理':'受付');
  refreshApproval();
  if(admin)refreshHistoryIfNeeded();
  $('export').disabled=!exportReady();
}
function refreshMessage(){
  if(!storageOK){tell('この端末に保存できません。受付を止め、ブラウザの保存設定を確認してください。','warn','再確認');return;}
  if(pending){
    const what=(labels[pending.kind]||'操作')+' '+pending.amount+'人';
    if(!current&&issue)tell(what+'は未確認です。会場の権限を確認し、同じアカウントでログインし直してください。','warn','再確認');
    else tell(what+'は未確認です。押し直さず、同じ記録を再確認してください。','warn','同じ記録を再確認');
    return;
  }
  if(!healthy||issue){tell(issue||'集計を確認中です。','warn','再取得');return;}
  if(!current)return;
  if(current.role==='viewer')tell('閲覧専用です。入退場の記録には受付担当のアカウントが必要です。');
  else if(current.event.status==='closed')tell(current.role==='admin'?'受付を終了しています。「管理」から再開できます。':'受付を終了しています。管理者に確認してください。');
  else if(api.mode==='local')tell('練習用です。このPCに保存され、本番には反映されません。');
  else tell('会場全体の集計を表示しています。');
}
function render(){
  refreshApproval();
  const e=current?.event, admin=current?.role==='admin', ok=canRecord(), latest=current?.latest;
  $('workspace').hidden=!user;
  $('nav').hidden=!user;
  $('admin-tab').hidden=!admin;
  $('logout').hidden=!user||api?.mode!=='firebase'||api.authMethod==='approved-device';
  $('logout').disabled=busy;
  text('role',roles[current?.role]||'');
  if(!user){
    for(const id of ['inside','entries','exits'])text(id,'—');
    $('recent').replaceChildren();text('last','');text('notice','');text('remaining','');
    $('fill').hidden=true;$('fill').value=0;
    for(const id of ['in','out','undo','control','save','export'])$(id).disabled=true;
    return;
  }
  if(!admin&&!$('manage').hidden)tab(false);
  text('venue',e?.name||'会場を確認中');
  if(!healthy||!e)gate(issue?'集計未確認':'確認中',issue?'error':'');
  else if(stale())gate('集計を再確認中','error');
  else if(!storageOK)gate('保存不可','error');
  else if(pending)gate(busy?'記録中':'未確認あり',busy?'':'error');
  else gate(e.status==='open'?'受付中':'受付終了',e.status);
  text('clock',lastSync?(healthy?'更新 ':'前回 ')+clock(lastSync):'');
  for(const id of ['inside','entries','exits'])text(id,e?number(e[id]):'—');
  $('inside').dataset.large=String(e?.inside>=10000);
  $('capacity-block').dataset.alert=String(!!e?.capacity&&e.inside>=e.capacity);
  $('fill').hidden=!e?.capacity;
  if(e?.capacity){
    $('fill').max=e.capacity;$('fill').value=Math.min(e.inside,e.capacity);
    const d=e.capacity-e.inside;
    text('remaining','定員 '+number(e.capacity)+'人 ・ '+(d>0?'あと'+number(d)+'人':d===0?'満員':number(-d)+'人超過'));
  }else text('remaining',e?'定員なし':'定員を確認中');
  $('in').disabled=!ok;$('out').disabled=!ok||!e?.inside;
  $('undo').disabled=!ok||!latest||latest.kind==='in'&&e.inside<latest.amount;
  text('last',latest?clock(latest.at)+'　'+labels[latest.kind]+' '+latest.amount+'人':e?'取り消せる記録はありません':'確認中');
  text('undo',latest?labels[latest.kind]+'を取り消す':'取り消す');
  let hint='間違えたら、下のボタンで直前の記録を取り消せます。';
  if(!e||!healthy||stale())hint='人数が確認できるまで受付を停止しています。';
  else if(pending||busy)hint='確認が済むまで次の記録をお待ちください。';
  else if(!storageOK)hint='端末の保存設定を確認してください。';
  else if(e.status==='closed')hint='受付終了中は入退場を記録できません。';
  else if(current.role==='viewer')hint='このアカウントは閲覧専用です。';
  else if(e.inside===0)hint='現在0人のため、退場は記録できません。';
  else if(e.capacity&&e.inside>=e.capacity)hint='定員に達しました。入場前に責任者に確認してください。';
  text('limit',hint);
  $('control').disabled=$('save').disabled=!admin||!available();
  $('name').disabled=$('capacity').disabled=!admin||busy;
  if(admin){
    const open=e.status==='open';
    text('control',open?'受付を終了':'受付を開始');
    $('control').dataset.close=String(open);
    text('control-description',open?'終了すると、全端末で記録を停止します。集計と履歴は残ります。':'再開すると、現在の人数と履歴を引き継いで受付できます。');
    if(!editing){$('name').value=e.name;$('capacity').value=String(e.capacity);}
  }
  $('retry').disabled=busy||refreshing;
  renderRecent();
  $('export').disabled=!exportReady();
}
function renderRecent(){
  // Reception needs only this account's latest undoable action, not the venue ledger.
  const rows=current?.latest?[current.latest]:[];
  text('recent-heading','自分の記録');
  text('recent-scope','このアカウントで取り消せる直前の1件');
  const nodes=rows.map(op=>{
    const li=document.createElement('li'), t=document.createElement('time'), label=document.createElement('span');
    t.textContent=clock(op.at);label.textContent=(labels[op.kind]||'記録')+' '+number(op.amount)+'人';label.dataset.kind=op.kind;
    li.append(t,label);return li;
  });
  if(!nodes.length){
    const li=document.createElement('li');li.className='empty';
    li.textContent=!current?'集計を確認中':'取り消せる記録はありません';
    nodes.push(li);
  }
  $('recent').replaceChildren(...nodes);
}
function historyTable(){
  const pages=Math.max(1,Math.ceil(items.length/pageSize));page=Math.min(page,pages-1);
  text('history-info',!historyOK?'履歴を確認できません。':truncated?'最新'+number(items.length)+'件のみ表示・CSV出力できます。':number(items.length)+'件の記録');
  const rows=items.slice(page*pageSize,(page+1)*pageSize).map(op=>{
    const row=document.createElement('tr');
    for(const v of [date(op.at)+' '+clock(op.at),labels[op.kind]||'記録',number(op.amount)+'人',number(op.inside)+'人']){
      const cell=document.createElement('td');cell.textContent=v;row.append(cell);
    }
    return row;
  });
  $('rows').replaceChildren(...rows);
  $('previous').disabled=page===0;$('next').disabled=page>=pages-1;
  $('previous').parentElement.hidden=pages===1;
  text('page',(page+1)+' / '+pages);
  text('export',truncated?'表示対象のCSVを保存':'CSVを保存');
}
function deadline(task,ms=10500){
  let timer;
  return Promise.race([task,new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Object.assign(Error('timeout'),{code:'offline'})),ms);
  })]).finally(()=>clearTimeout(timer));
}
function refreshHistoryIfNeeded(){
  if(!historyVisible()||exporting||!healthy||stale())return;
  const revision=current.event.revision;
  if(historyFetching!==revision&&(!historyOK||historyRevision!==revision))void loadHistory();
}
async function loadHistory(){
  if(!historyVisible()||!healthy||stale()||!navigator.onLine)return false;
  const request=++historySeq, revision=current.event.revision, gen=generation;
  historyFetching=revision;
  const valid=()=>gen===generation&&request===historySeq&&historyVisible()&&healthy&&
    !stale()&&current.event.revision===revision;
  try{
    const result=await deadline(api.call('history'));
    if(!valid())return false;
    if(!Array.isArray(result.items))throw Error('history');
    items=result.items.slice().sort((a,b)=>b.at-a.at);
    truncated=!!result.truncated;historyRevision=revision;historyOK=true;
    historyTable();return true;
  }catch(e){
    if(!valid())return false;
    if(['permission-denied','unauthenticated'].includes(err(e))){freeze(e);return false;}
    items=[];historyOK=false;historyRevision=-2;historyTable();return false;
  }finally{
    if(request===historySeq){
      historyFetching=-1;
      $('export').disabled=!exportReady();
    }
  }
}
function freeze(e){
  healthy=false;
  const reason=err(e);
  if(reason==='permission-denied'||reason==='unauthenticated'){
    current=null;items=[];historyOK=false;historyRevision=-1;historySeq++;historyFetching=-1;lastSync=0;
    issue='この会場の権限を確認できません。ログインし直すか、管理者に連絡してください。';
    historyTable();
  }else issue='集計を確認できません。接続を確認し、再取得してください。';
  render();refreshMessage();
}
async function sync(recover=false){
  if(!user||refreshing||busy||exporting)return;
  const gen=generation;
  const reset=!healthy||!storageOK||!!issue||recover;
  refreshing=true;
  try{
    pending=getPending();
    if(!navigator.onLine)throw Error('offline');
    if(api.mode==='firebase'){
      const identity=await deadline(api.session());
      if(gen!==generation||busy)return;
      if(identity?.uid!==user?.uid){authSession(identity||null);return;}
    }
    const state=await deadline(api.call('state'));
    if(gen!==generation||busy)return;
    const previousStatus=current?.event.status, previousRole=current?.role;
    stamp(state);
    if(reset||pending||!storageOK||previousStatus!==current?.event.status||previousRole!==current?.role)refreshMessage();
    refreshHistoryIfNeeded();
  }catch(e){if(gen===generation&&!busy)freeze(e);}
  finally{if(gen===generation){refreshing=false;render();}}
  if(gen===generation&&recover&&pending&&healthy&&storageOK)sendRecord(null);
}
function authSession(identity){
  clearTimeout(staleTimer);historyFetching=-1;exporting=false;
  ++generation; ++historySeq; current=null; user=identity; pending=null; busy=false; refreshing=false;
  items=[]; historyOK=false; historyRevision=-1; editing=false; page=0; lastSync=0;
  healthy=false; storageOK=true; issue='';
  accountKey=user?'people-counter-rebuild:v1:'+api.mode+':'+encodeURIComponent(api.queueScope||'desk')+':'+encodeURIComponent(user.uid):null;
  $('startup').hidden=true;$('login').hidden=!!user;$('reload').hidden=true;
  $('settings').reset();$('login').reset();text('login-error','');
  if($('confirm').open)$('confirm').close('cancel');
  text('venue',user?'会場を確認中':'受付にログイン');text('clock','');
  gate(user?'確認中':'未ログイン');tab(false);historyTable();render();
  refreshApproval();
  if(user){tell('集計を読み込んでいます…');sync(true);}
}
function ask(title,detail,confirmText){
  const dialog=$('confirm');
  if(dialog.open)return Promise.resolve(false);
  text('confirm-heading',title);text('confirm-detail',detail);text('confirm-action',confirmText);
  dialog.returnValue='cancel';
  return new Promise(resolve=>{
    dialog.addEventListener('close',()=>resolve(dialog.returnValue==='confirm'),{once:true});
    dialog.showModal();
  });
}
async function withLock(fn){
  if(!navigator.locks?.request)throw Object.assign(Error('lock'),{code:'lock-required'});
  await navigator.locks.request(accountKey,{ifAvailable:true},async lock=>{
    if(lock){
      if(api.mode==='firebase'){
        const identity=await deadline(api.session());
        if(identity?.uid!==user?.uid){authSession(identity||null);return;}
      }
      await fn();
    }else tell('別のタブで記録中です。そのタブで結果を確認してください。','warn','再取得');
  });
}
async function sendRecord(kind){
  if(!user||busy||!healthy||!navigator.onLine||!storageOK)return;
  if(kind&&!canRecord())return;
  const last=current.latest;
  if(kind==='out'&&current.event.inside===0)return;
  if(kind==='undo'&&(!last||last.kind==='in'&&current.event.inside<last.amount))return;
  busy=true;render();
  const gen=generation;
  let rejected=false;
  try{
    await withLock(async()=>{
      pending=getPending();
      if(!storageOK)return refreshMessage();
      if(kind&&pending)return refreshMessage();
      if(kind){
        const op={id:crypto.randomUUID(),kind,amount:kind==='undo'?last.amount:1,parent:kind==='undo'?last.id:null};
        try{
          localStorage.setItem(accountKey,JSON.stringify(op));
          pending=getPending();
          if(!storageOK||pending?.id!==op.id)throw Error('persistence');
        }catch{storageOK=false;refreshMessage();return;}
      }
      const op=pending;
      if(!op){refreshMessage();return;}
      render();
      tell((labels[op.kind]||'記録')+' '+op.amount+'人を確認中です。','busy');
      try{
        const response=await deadline(api.call('record',op),12500);
        if(gen!==generation)return;
        if((response.ackId??response.opId)!==op.id)throw Error('wrong operation');
        stamp(response);
        if(!removePending(op.id)||pending){refreshMessage();return;}
        const action=op.kind==='undo'?'直前の記録を取り消しました':labels[op.kind]+' '+op.amount+'人を記録しました';
        tell(action+'。現在 '+number(current.event.inside)+'人です。','ok');
        refreshHistoryIfNeeded();
      }catch(e){
        if(gen!==generation)return;
        if(['failed-precondition','invalid-argument','out-of-range'].includes(err(e))){
          if(!removePending(op.id)||pending){refreshMessage();return;}
          healthy=false;rejected=true;issue='記録は反映されませんでした。最新の人数と受付状況を確認してください。';
          tell(issue,'warn','再取得');
        }else{
          healthy=false;
          if(['permission-denied','unauthenticated'].includes(err(e)))freeze(e);
          else issue='通信結果を確認できませんでした。';
          refreshMessage();
        }
      }
    });
  }catch(e){
    if(err(e)==='lock-required')tell('このブラウザでは安全に保存できません。最新版のEdgeまたはSafariを使用してください。','warn');
    else tell('記録を開始できませんでした。画面を再確認してください。','warn','再取得');
  }finally{
    if(gen===generation){busy=false;render();}
  }
  if(rejected&&gen===generation){
    await sync();
    if(healthy&&!pending)tell('記録は反映されませんでした。最新の人数と受付状況をご確認ください。','warn');
  }
}
async function control(input,success){
  if(current?.role!=='admin'||!available())return;
  busy=true;render();tell('会場の設定を確認中です。','busy');
  try{
    await withLock(async()=>{
      pending=getPending();
      if(!storageOK||pending){refreshMessage();return;}
      const result=await deadline(api.call('control',input),12500);
      stamp(result);editing=false;tell(success,'ok');
      refreshHistoryIfNeeded();
    });
  }catch(e){
    if(err(e)==='invalid-argument')tell('会場名と定員を確認してください。変更は保存されていません。','warn');
    else if(err(e)==='lock-required')tell('このブラウザでは安全に変更できません。最新版のEdgeまたはSafariを使用してください。','warn');
    else{freeze(e);tell('変更結果が未確認です。再取得して現在の状態をご確認ください。','warn','再取得');}
  }finally{busy=false;render();}
}
$('in').onclick=()=>sendRecord('in');$('out').onclick=()=>sendRecord('out');$('undo').onclick=()=>sendRecord('undo');
$('desk-tab').onclick=()=>tab(false);$('admin-tab').onclick=()=>tab(true);
$('retry').onclick=()=>sync(true);
$('settings').oninput=()=>{editing=true;};
$('settings').onsubmit=e=>{
  e.preventDefault();
  const name=$('name').value.trim(),capacity=$('capacity').valueAsNumber;
  if(!name||!Number.isSafeInteger(capacity)||capacity<0){tell('会場名と0以上の整数の定員を入力してください。','warn');return;}
  control({status:current.event.status,name,capacity},'会場名と定員を保存しました。');
};
$('control').onclick=async()=>{
  const state=current?.event.status;if(!state||!available())return;
  const close=state==='open', title=close?'受付を終了':'受付を開始';
  if(await ask(title+'しますか？',close?'全端末で入退場の記録を停止します。これまでの記録は消えません。':'現在の人数と履歴を引き継いで、全端末で受付を開始します。',title)){
    if(current?.event.status!==state||!available()){tell('状況が変わりました。状態を確認してやり直してください。','warn','再取得');return;}
    await control({status:close?'closed':'open'},title+'しました。');
  }
};
$('previous').onclick=()=>{page=Math.max(0,page-1);historyTable();};
$('next').onclick=()=>{page++;historyTable();};
$('export').onclick=async()=>{
  if(!exportReady())return;
  const gen=generation, view=historyView;
  const active=()=>gen===generation&&view===historyView&&historyVisible();
  exporting=true;render();
  try{
    // Recheck the signed-in user and the server snapshot at the point of export.
    if(api.mode==='firebase'){
      const identity=await deadline(api.session());
      if(!active())return;
      if(identity?.uid!==user.uid){authSession(identity||null);return;}
    }
    const state=await deadline(api.call('state'));
    if(!active())return;
    if(!stamp(state)||!active()||!available())return;
    if(!await loadHistory()||!active()||!available()||!historyOK||
       historyRevision!==current.event.revision||!items.length)return;
    saveCsv();
  }catch(e){if(active())freeze(e);}
  finally{if(gen===generation){exporting=false;render();}}
};
function saveCsv(){
  const lines=['日時（日本時間）,操作,人数,操作後の在場者'];
  for(const op of items){
    const digits=n=>Number.isSafeInteger(n)&&n>=0?String(n):'';
    lines.push([date(op.at)+' '+clock(op.at),labels[op.kind]||'記録',digits(op.amount),digits(op.inside)].join(','));
  }
  const url=URL.createObjectURL(new Blob(['\ufeff',lines.join('\r\n')+'\r\n'],{type:'text/csv;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download='人数カウント_'+date(Date.now()).replaceAll('/','')+'.csv';
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),15000);
  tell((truncated?'最新':'')+number(items.length)+'件のCSV保存を開始しました。','ok');
}
$('login').onsubmit=async e=>{
  e.preventDefault();const form=e.currentTarget, button=form.querySelector('button');
  if(button.disabled)return;
  const data=new FormData(form);button.disabled=true;text('login-error','ログイン中です…');
  try{authSession(await api.signIn(String(data.get('email')).trim(),data.get('password')));}
  catch{text('login-error',api.authMethod==='approved-device'?'端末を認証できませんでした。接続を確認してください。':'ログインできません。接続とメールアドレス、パスワードを確認してください。');}
  finally{button.disabled=false;}
};
$('logout').onclick=async()=>{
  if(busy||!user)return;
  if(pending&&!await ask('未確認の記録があります','この端末に未確認の記録を残します。同じアカウントで再ログインして確認してください。','ログアウト'))return;
  if(busy)return;
  busy=true;render();
  try{await api.signOut();authSession(null);}
  catch{busy=false;render();tell('ログアウトできませんでした。通信を確認してください。','warn');}
};
$('reload').onclick=()=>location.reload();
window.addEventListener('storage',e=>{
  if(!user||busy||e.key!==accountKey)return;
  pending=getPending();render();refreshMessage();sync();
});
window.addEventListener('offline',()=>{if(user)freeze(Error('offline'));});
window.addEventListener('online',()=>sync(true));
document.addEventListener('visibilitychange',()=>{if(!document.hidden){render();sync();}});
// Only active screens poll. Reconnect, focus and successful user actions still
// refresh immediately; a slow call never extends the write-safety window.
async function start(){
  try{
    api=await import('./api.mjs');
    if(!['local','firebase'].includes(api.mode))throw Error('mode');
    const firebase=api.mode==='firebase';
    setInterval(()=>{if(!document.hidden&&user&&!busy&&(!approval||current)){render();sync();}},firebase?12_000:4_000);
    text('mode',api.pagesPreview?'公開確認版 ・ このブラウザーに保存':firebase?'Firebase 接続':'練習用 ・ このPCに保存');
    $('mode').dataset.live=String(firebase);
    if(api.authMethod==='approved-device'){
      text('login-title','この端末を認証');
      text('login-help','まずこの端末を登録し、会場の管理者に利用を申請します。承認後に受付を使えます。');
      const {createDeviceApproval}=await import('./device-approval.mjs');
      approval=createDeviceApproval({api,host:$('approval-panel'),banner:$('device-auth'),onChanged:()=>sync(true)});
      for(const k of ['email-label','pass-label']) {
        $(k).hidden=true; $(k).querySelector('input').required=false;
      }
      $('login').querySelector('button').textContent='この端末で続ける';
    }
    authSession(await deadline(api.session(),18000));
  }catch{
    gate('接続できません','error');
    text('venue','人数カウント');
    text('startup','受付を開始できません。接続と設定を確認して、再読み込みしてください。');
    $('reload').hidden=false;
  }
}
start();

