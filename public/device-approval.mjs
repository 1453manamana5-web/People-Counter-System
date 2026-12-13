// Device approval is separate from the aggregate. No timers, live listeners or automatic sign-up.
const roles = {admin:'管理者', operator:'受付担当', viewer:'閲覧のみ'};
const states = {approved:'承認済み', pending:'承認待ち', revoked:'停止中'};
const stamp = new Intl.DateTimeFormat('ja-JP', {
  timeZone:'Asia/Tokyo', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23'
});
function node(tag, cls, value){
  const n=document.createElement(tag);
  if(cls)n.className=cls;
  if(value!=null)n.textContent=String(value);
  return n;
}
function button(action, label, onClick, cls='secondary'){
  const b=node('button',cls,label);
  b.type='button';
  b.dataset.deviceAction=action;
  b.addEventListener('click',onClick);
  return b;
}
function code(uid){return String(uid).slice(-6);}
function displayDate(t){return Number.isFinite(t)&&Number.isFinite(+new Date(t))?stamp.format(t):'';}
function validDevice(d){
  if(!d||typeof d.uid!=='string'||!d.uid||typeof d.label!=='string'||!Object.hasOwn(states,d.status))return false;
  return d.status==='approved'?Object.hasOwn(roles,d.role):d.role==null||d.role==='none';
}
function reject(code){return Object.assign(Error('device approval'),{code});}
function explain(error){
  switch(String(error?.code||'').split('/').pop()){
    case 'permission-denied': return '端末の権限を確認できません。管理者に確認してください。';
    case 'unauthenticated': return '使用中の端末が変わりました。ページを開き直してください。';
    case 'invalid-argument': return '端末名または権限を確認してください。';
    case 'resource-exhausted': return '利用上限に達しました。続けて押さず、会場の管理者に確認してください。';
    case 'failed-precondition': return '登録状態が変わりました。最新の状態を確認してください。';
    default: return '通信結果を確認できません。接続を確認してから状態を再取得してください。';
  }
}

export function createDeviceApproval({api,host,banner,onChanged}){
  let epoch=0, owner=null, view='', panel=null, pending=false, task=Promise.resolve();
  let list=[], draft='', notice, body, reload, latestApproval='';
  function clear(){
    epoch++;owner=null;view='';panel=null;pending=false;list=[];draft='';latestApproval='';
    notice=body=reload=null;task=Promise.resolve();
    for(const area of [host,banner]){
      area.hidden=true;area.removeAttribute('aria-busy');area.replaceChildren();
    }
  }
  function info(message,error=false){
    notice.dataset.error=String(error);
    notice.textContent=message;
  }
  function hint(uid, label='照合コード'){
    const span=node('span','da-code',label+' ');
    span.append(node('code','',code(uid)));return span;
  }
  function active(ticket){return ticket===epoch&&!!owner;}
  function paintFrame(){
    const admin=view==='admin';
    panel=admin?host:banner;
    panel.classList.add('device-approval');
    panel.hidden=false;
    const head=node('div','da-heading');
    const heading=node('h2','',admin?'端末の承認':'この端末を登録');
    heading.id=admin?'device-list-heading':'device-application-heading';
    panel.setAttribute('aria-labelledby',heading.id);
    reload=button('refresh',admin?'一覧を更新':'承認状況を確認',()=>run('read'));
    reload.id=admin?'device-list-refresh':'device-refresh';
    head.append(heading,reload);
    const help=node('p','da-help',admin?
      '申請者の画面と端末名・照合コードを照らし合わせてから承認してください。':
      '登録はこのブラウザー専用です。承認後も同じブラウザーで開いてください。');
    body=node('div','da-body');
    notice=node('p','da-notice');
    notice.setAttribute('role','status');notice.setAttribute('aria-live','polite');
    panel.replaceChildren(head,help,notice,body);
  }
  function renderApplicant(device){
    body.replaceChildren();
    if(!device){
      const form=node('form','da-apply'),label=node('label','','端末名');
      const input=node('input');input.id='device-label';input.type='text';input.required=true;
      input.maxLength=50;input.autocomplete='off';input.placeholder='例：体育館 入口1';input.value=draft;
      const tip=node('small','','担当場所と番号を入力してください。氏名は不要です。');tip.id='device-label-tip';
      input.setAttribute('aria-describedby',tip.id);
      input.addEventListener('input',()=>{draft=input.value;input.setCustomValidity('');});
      label.append(input,tip);
      const send=node('button','primary','管理者に承認を申請');
      send.id='device-request';send.type='submit';send.dataset.deviceAction='request';
      form.addEventListener('submit',e=>{
        e.preventDefault();if(pending||view!=='applicant'||!form.isConnected)return;
        const name=input.value.trim();draft=input.value;
        if(!name||name.length>50||/[\u0000-\u001f\u007f-\u009f]/u.test(name)){
          input.setCustomValidity('端末名を1〜50文字で入力してください。');input.reportValidity();return;
        }
        run('request',{label:name});
      });
      form.append(label,send);
      body.append(form,hint(owner));
    }else{
      draft='';
      const row=node('div','da-current');
      const status=node('span','da-state',states[device.status]);status.dataset.status=device.status;
      row.append(node('strong','da-label',device.label),hint(owner),status);
      body.append(row);
      if(device.status==='pending')body.append(node('p','da-guide','この画面を管理者に見せてください。承認後に「承認状況を確認」を押すと受付に進めます。'));
      if(device.status==='revoked')body.append(node('p','da-guide','この端末は停止中です。再度使う場合は、管理者に再承認を依頼してください。'));
      if(device.status==='approved')body.append(node('p','da-guide',roles[device.role]+'として承認されています。会場の状態を確認しています。'));
    }
    const support=node('details','da-support');
    support.append(node('summary','','管理者から端末IDを求められた場合'),node('code','',owner));
    body.append(support);
  }
  function adminRow(d,ticket){
    const row=node('li','da-row');
    const identity=node('div','da-identity'), name=node('strong','da-label',d.label);
    const meta=node('div','da-meta');meta.append(hint(d.uid));
    const dt=displayDate(d.requestedAt);
    if(dt)meta.append(node('span','','申請 '+dt));
    identity.append(name,meta);
    const state=node('span','da-state',states[d.status]);state.dataset.status=d.status;
    row.append(identity,state);
    const controls=node('div','da-actions');row.append(controls);
    if(d.uid===owner||d.role==='admin'){
      controls.append(node('strong','da-protected',d.uid===owner?'管理者（この端末）':'管理者'));
      return row;
    }
    const choices=node('select');choices.dataset.deviceRole='';choices.setAttribute('aria-label',d.label+' の権限');
    for(const k of ['operator','viewer']){
      const o=node('option','',roles[k]);o.value=k;choices.append(o);
    }
    choices.value=d.role==='viewer'?'viewer':'operator';
    const approved=d.status==='approved';
    const nameCode=d.label+'（'+code(d.uid)+'）';
    const action=approved?'権限変更':d.status==='revoked'?'再承認':'承認';
    const submit=button('approve',action,()=>{
      if(!active(ticket)||pending||!row.isConnected||!['operator','viewer'].includes(choices.value))return;
      if(approved&&choices.value===d.role)return;
      run('decide',{uid:d.uid,status:'approved',role:choices.value});
    },approved?'secondary':'primary');
    submit.setAttribute('aria-label',nameCode+' の'+action);
    const check=()=>{submit.disabled=approved&&choices.value===d.role;};
    choices.addEventListener('change',check);check();
    controls.append(choices,submit);
    if(approved){
      const revoke=button('revoke','停止',()=>{
        if(!active(ticket)||pending||!row.isConnected)return;
        const question=node('div','da-confirm');
        question.setAttribute('role','group');question.setAttribute('aria-label','端末停止の確認');
        question.append(node('p','',nameCode+' の受付・閲覧権限を停止しますか？ これまでの記録は残ります。'));
        function back(){
          if(!active(ticket)||pending||!row.isConnected)return;
          question.remove();controls.hidden=false;revoke.focus();
        }
        const cancel=button('cancel-revoke','戻る',back);
        const confirm=button('confirm-revoke','この端末を停止',()=>{
          if(!active(ticket)||pending||!question.isConnected)return;
          run('decide',{uid:d.uid,status:'revoked',role:'none'});
        },'da-danger');
        question.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();back();}});
        question.append(cancel,confirm);controls.hidden=true;row.append(question);cancel.focus();
      },'secondary da-stop');
      revoke.setAttribute('aria-label',nameCode+' を停止');
      controls.append(revoke);
    }
    return row;
  }
  function renderAdmin(){
    const count=list.filter(d=>d.status==='pending').length;
    const guide=node('p','da-guide','承認待ち '+count+'件 ／ '+(list.length===50?'直近の申請50件を表示':'表示 '+list.length+'件')+'。受付担当は入退場を記録でき、閲覧のみでは人数の確認だけができます。');
    body.replaceChildren(guide);
    if(!list.length){body.append(node('p','da-empty','登録された端末はありません。'));return;}
    const devices=node('ul','da-list');
    const sorted=list.slice().sort((a,b)=>Number(b.status==='pending')-Number(a.status==='pending')||(b.requestedAt||0)-(a.requestedAt||0));
    for(const d of sorted)devices.append(adminRow(d,epoch));
    body.append(devices);
  }
  function run(type,input){
    if(pending||!owner||!view)return task;
    const ticket=epoch, admin=view==='admin', uid=owner;
    if(type==='request'&&admin)return task;
    if(type==='decide'&&(!admin||input.uid===owner||!list.some(d=>d.uid===input.uid&&d.role!=='admin')))return task;
    pending=true;
    panel.setAttribute('aria-busy','true');reload.disabled=true;body.inert=true;
    info(type==='read'?'登録状況を確認中です…':type==='request'?'申請を送信しています…':'変更を確認しています…');
    task=(async()=>{
      let timer, expired=false;
      try{
        const request=async()=>{
          if(typeof api.session==='function'){
            const identity=await api.session();
            if(!active(ticket)||identity?.uid!==uid)throw reject('unauthenticated');
          }
          if(!active(ticket)||expired)return;
          if(type==='decide')return api.call('decideDevice',input);
          if(type==='request')return api.call('requestDevice',input);
          return api.call(admin?'listDevices':'deviceStatus');
        };
        const result=await Promise.race([request(),new Promise((_,fail)=>{
          timer=setTimeout(()=>{expired=true;fail(reject('offline'));},15000);
        })]);
        if(!active(ticket))return;
        if(admin){
          if(type==='decide'){
            const d=result?.device;
            if(!validDevice(d)||d.uid!==input.uid||d.role!==input.role||d.status!==input.status)throw reject('bad-response');
            list=list.map(previous=>previous.uid===d.uid?d:previous);
            renderAdmin();info(d.label+'：'+(d.status==='revoked'?'利用を停止しました。':roles[d.role]+'として承認しました。'));
          }else{
            if(!Array.isArray(result?.items)||!result.items.slice(0,50).every(validDevice))throw reject('bad-response');
            list=result.items.slice(0,50);
            if(new Set(list.map(d=>d.uid)).size!==list.length)throw reject('bad-response');
            renderAdmin();info('一覧を取得しました。新しい申請は「一覧を更新」で確認できます。');
          }
        }else{
          const d=result?.device;
          if(d!==null&&(!validDevice(d)||d.uid!==owner))throw reject('bad-response');
          if(type==='request'&&!d)throw reject('bad-response');
          renderApplicant(d);
          info(d?.status==='pending'?'管理者の承認を待っています。':d?.status==='approved'?'端末が承認されました。':d?.status==='revoked'?'この端末は現在利用できません。':'初回は管理者の承認が必要です。');
          if(d?.status==='approved'&&typeof onChanged==='function'){
            const token=d.uid+':'+d.role+':'+String(d.decidedAt);
            if(latestApproval!==token){
              latestApproval=token;
              Promise.resolve().then(()=>{if(active(ticket))return onChanged();})
                .catch(()=>{if(active(ticket)){latestApproval='';info('承認済みです。もう一度、承認状況を確認してください。',true);}});
            }else if(type==='read'){
              // The previous aggregate refresh may have failed; this is a manual retry.
              Promise.resolve().then(()=>{if(active(ticket))return onChanged();}).catch(()=>{});
            }
          }
        }
      }catch(error){
        if(!active(ticket))return;
        list=[];body.replaceChildren();
        info(explain(error),true);
      }finally{
        clearTimeout(timer);
        if(active(ticket)){pending=false;panel.removeAttribute('aria-busy');reload.disabled=false;body.inert=false;}
      }
    })();
    return task;
  }
  function refresh({uid,role,visible}={}){
    const next=typeof uid==='string'&&uid?(role==null?'applicant':role==='admin'&&visible?'admin':''):'';
    if(!next){if(view)clear();return Promise.resolve();}
    if(owner===uid&&view===next)return task;
    clear();owner=uid;view=next;paintFrame();
    return run('read');
  }
  clear();
  return {refresh,clear};
}
