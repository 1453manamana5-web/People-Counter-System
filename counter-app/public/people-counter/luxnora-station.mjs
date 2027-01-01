import {normalizeRequest,otherTask,stationControl,interpretMeaning} from "./station-language.mjs?v=1";
// On-device receptionist commands. No conversation, frame, credential or
// device identifier is persisted or sent to a language model.
const roleNames={in:"入口",out:"出口"};
const movement={"x+":"左から右","x-":"右から左","y+":"上から下","y-":"下から上"};
const label={
  start:"計測を開始",pause:"計測を一時停止",resume:"計測を再開",stop:"計測を停止",
  camera:"カメラを再取得",engine:"認識エンジンを再起動",add:"1人追加",sync:"今すぐ同期",
  geometry:"設定を反映",diagnose:"稼働状態を診断",
};
const remoteOnly="この受付で操作できるのは、この端末だけです。別の端末や開催日の操作は管理アプリに依頼してください。";
const answer=text=>({text});
const plan=(type,text,value)=>({text,action:value?{type,value}:{type}});
const position=s=>"通過方向　"+movement[s.movement]+"\n判定線　A "+s.first+"% ／ B "+s.second+"%";
const area=s=>"白枠　左右 "+s.left+"〜"+s.right+"% ／ 上下 "+s.top+"〜"+s.bottom+"%";
const syncText=s=>s.local?"単体モードではこのブラウザ内に記録します。サーバー同期は行いません。":
  "同期　"+(s.network??"未確認")+" · 未同期 "+(s.pending??"未確認")+(s.pending==null?"":"件")+
    (s.other>0?"（別の開催日・区分にも "+s.other+"件）":"");
const statusText=s=>[s.status,s.blocked,
  "カメラ "+(s.camera.previewOnly?"プレビュー":s.camera.camera?"起動中":"停止")+" · 認識 "+(s.camera.paused?"一時停止":s.camera.ai?"稼働中":"停止"),
  syncText(s)].filter(Boolean).join("\n");
const usage="「今何人？」「計測を一時停止して」「判定線Aを35%、Bを65%にして」のように一つずつ依頼してください。";
const editSuffix=/(?:に(?:して|変更|変えて|合わせて|設定|調整)|で|に)?$/;
function geometry(q,state){
  const s=state.settings;
  const text=q.replace(editSuffix,"");
  let changed,what;
  const direction=/^(?:通過(?:方向)?|向き|方向)(?:は|を)?(左から右|右から左|上から下|下から上|左→右|右→左|上→下|下→上)$/.exec(text);
  const line=/^(?:(?:判定)?(?:ライン|線))?([AB])(?:の位置)?[をは:=]?(\d{1,3})%?(?:(?:[、,と・])?(?:(?:判定)?(?:ライン|線))?([AB])[をは:=]?(\d{1,3})%?)?$/i.exec(text);
  const edge=/^(?:検出エリア|白枠)の?(左|右|上|下)(?:端)?[をは:=]?(\d{1,3})%?$/.exec(text);
  if(direction){
    const value=direction[1].replace("→","から");
    changed={...s,movement:Object.keys(movement).find(key=>movement[key]===value)};
    what="通過方向を変更します。";
  }else if(line){
    const fields=k=>k.toUpperCase()==="A"?"first":"second";
    if(line[3]&&fields(line[1])===fields(line[3]))return answer("同じ判定線の位置は一つだけ指定してください。");
    changed={...s,[fields(line[1])]:+line[2]};
    if(line[3])changed[fields(line[3])]=+line[4];
    what="判定線を変更します。";
  }else if(edge){
    const key={左:"left",右:"right",上:"top",下:"bottom"}[edge[1]];
    changed={...s,[key]:+edge[2]};
    what="白枠を変更します。";
  }else if(/^(?:白枠から|自動で)?(?:判定線|ライン)(?:の位置)?を?(?:提案|調整|自動調整|再調整)$/.test(text)){
    if(!state.suggested)return answer("この白枠には2本の判定線を置けません。白枠を広げてください。");
    changed={...s,...state.suggested};
    what="白枠をもとにした判定線の提案です。";
  }else return;
  const {first,second,left,right,top,bottom,movement:axis}=changed;
  if(first<20||first>48||second<52||second>80||second-first<10)
    return answer("判定線Aは20〜48%、Bは52〜80%、間隔は10ポイント以上で指定してください。");
  if(Math.max(left,right,top,bottom)>100||right-left<10||bottom-top<10)
    return answer("白枠の端は0〜100%、縦横とも10ポイント以上の幅で指定してください。");
  const [a,b]=axis[0]==="x"?[left,right]:[top,bottom];
  const [low,high]=axis[1]==="+"?[a,b]:[100-b,100-a];
  if(first<=low||second>=high)return answer("判定線の前後が白枠に収まりません。白枠の範囲と通過方向を確認してください。");
  if(state.running&&!state.camera.paused||state.camera.previewOnly)return answer("計測を一時停止するかカメラを停止してから変更してください。");
  if(Object.keys(changed).every(k=>s[k]===changed[k]))return answer("現在の設定と同じです。\n"+position(s)+"\n"+area(s));
  return plan("geometry",what+"\n"+position(changed)+"\n"+area(changed)+"\n反映後は試しに通過し、向きと人数を確認してください。",changed);
}

export function stationIntent(raw,s){
  const q=normalizeRequest(raw);
  const field=/^(端末名|設置メモ)(?:を|は|:)[「]([^「」\n]+)」(?:にして|に|に設定)?$/.exec(raw.trim());
  if(field&&(!s.paired&&field[1]==="端末名"||s.paired&&field[1]==="設置メモ"))
    return {text:"入力",action:{type:"station",op:s.paired?"trialNote":"counterStationName",value:field[2]}};
  const extra=otherTask(q,s);
  if(extra)return extra;
  if(/^(?:やっぱり?)?(?:やめて|取り消し|キャンセル|中止|やめる|やめとく)$/.test(q))return {cancel:true};
  if(!s.paired)return answer("受付端末の接続状態と承認を確認してください。");
  if(/(?:管理者|承認|権限|削除|イベント|開場|閉場|両方|全端末|他の端末|ほかの端末|映像共有|映像を送)/.test(q))return answer(remoteOnly);
  if(/^(?:今|いま|現在|ここ|会場|会場内|この端末|合計|今日)?(?:の|は|で|に)?(?:何人|何名|人数|入退場|来場者数|入場者数|退場者数|滞在人数|入場と退場|入場・退場)(?:いる|おる|なの|ですか|を教えて|教えて|を確認|を見せて|は|を表示)*\??$/.test(q)){
    const v=s.totals;
    return answer(v?"入場 "+v.entries+"回 · 退場 "+v.exits+"回 · 滞在 "+v.occupancy+"人\n"+
      (s.local?"このブラウザの単体集計です。":"端末で確認できた暫定値です。\n"+syncText(s)):"まだ集計を確認できません。");
  }
  if(/^(?:今の?|現在の?|この端末の?)?(?:同期状況|通信状況|未同期|未送信|同期の状態)(?:の記録|分|は|を|が|何件|残ってる|ある|教えて|確認|見せて|どう)*\??$/.test(q))return answer(syncText(s));
  if(/^(?:今の?|現在の?)?(?:判定線|通過方向|白枠|設定)(?:の位置|は|を見せて|を教えて|を確認|はどう)*\??$/.test(q))return answer(position(s.settings)+"\n"+area(s.settings));
  if(/^(?:今の?|現在の?|この端末の?|カメラの?|受付の?)?(?:稼働状態|状態|調子|状況|動いてる)(?:は|を教えて|を確認|を見せて|どう|ですか)*\??$/.test(q))return answer(statusText(s));
  if(/[?「」『』{}"。]|ない|なく|禁止|やめ|せず|するな|んといて|例え|例えば|なら|もし|とき|場合|たら|れば|から先|後で|ほしいけど|手順|説明|使い方|方法|あとで|してから|[0-9](?:時|分|秒)|と言|って言|してもいい|してはいけ/.test(q))
    return answer("変更していません。"+usage);
  const entry=/入口|入場/.test(q),exit=/出口|退場/.test(q);
  if(entry&&s.role!=="in"||exit&&s.role!=="out")return answer(remoteOnly);
  const task=q.replace(/^(?:中断|停止|一時停止)(?:していた|中の|してた)(?:計測|カウント)を?(?:続けて|再開|始めて)$/,"再開")
    .replace(/始めたい$/,"始めて")
    .replace(/^(?:今すぐ|今から|そろそろ|とりあえず|ひとまず|もう一度|お願いだから)[、,]?/,"")
    .replace(/^(?:ここで|この端末で|ここの|この受付で)/,"")
    .replace(/(?:人の数|人数|通過人数)(?:の|を)?(?:数えるの|カウント|計測|集計)/,"計測")
    .replace(/(?:カウント|計測|測定)(?:を|は)?(?:少し|ちょっと|いったん|一旦|一時的に)(?:止めて|中断|休んで|ストップ)$/,"一時停止")
    .replace(/^(?:もう一度|また|再び)?(?:通過した)?(?:人数|人)を?数え(?:始めて|て|直して)$/ ,s.camera.paused?"再開":"開始")
    .replace(/(?:数えるのを|カウントを|計測を)(?:続けて|再開|再開させて|再開させたい)$/,"再開")
    .replace(/(?:再開させて|再開させたい)$/,"再開")
    .replace(/(?:切って|消して|消|オフに)$/,"停止")
    .replace(/^(?:1人|1名)(?:分)?(?:を)?(?:カウント|入れて|足して|加算|増やす)$/,"1人追加")
    .replace(/^(?:この)?(?:入口|出口|受付)?(?:の)?(?:端末|受付)?(?:で|を|の|は|、|,)?/,"");
  if(/^(?:カメラ|認識|稼働状態|計測|通信)?(?:の|を)?(?:診断|ヘルスチェック|点検|チェック|調べて)$/.test(task))return plan("diagnose","稼働状態を確認します。");
  if(/^(?:今すぐ|すぐに|もう一度)?(?:未同期の記録|未送信分|データ|記録|通信)?を?(?:同期|再同期|再送|再送信|同期し直|同期を?再試行|送って)$/.test(task)){
    if(s.local)return answer(syncText(s));
    if(s.syncing)return answer("すでに同期中です。\n"+syncText(s));
    return plan("sync","承認済みの記録をサーバーと同期します。\n"+syncText(s));
  }
  if(!s.ready||s.isolated||s.busy)return answer("起動・復旧・設置試験の状態を確認してください。変更していません。");
  if(/^(?:(?:入場|退場|通過|人数|記録|カウント)を?)?1(?:人|名|件|回)分?を?(?:減らして|減ら|減らす|引いて|マイナス|取り消|取り消して|戻して|減算)$|^[-−]1$/.test(task))
    return s.blocked?answer(s.blocked):plan("subtract","1人減らします。");
  if(/^(?:通過|入場|退場|カウント|人数)?を?1(?:人|名)(?:分)?(?:多く|多めに)(?:数えた|カウントした)(?:から|ので)(?:引いて|減ら)$/.test(task))
    return s.blocked?answer(s.blocked):plan("subtract","1人減らします。");
  if(/^(?:この)?(?:受付の)?(?:人|人数|通過人数)(?:の|を)?(?:カウント|計測|数えるの)を?(?:いったん|一旦|少し|ちょっと)?(?:休んで|中断|一時停止)$/.test(q))
    return stationIntent("一時停止",s);
  const adjustment=geometry(task,s);
  if(adjustment)return adjustment;
  const target=task.replace(/^(?:自動計測|計測|カウント|測定|認識|カメラ)(?:を|の|は)?/,"");
  if(/^(?:入場|退場|通過|人数|手動で)?を?(?:1人|1名|1件|1回)を?(?:手動で)?(?:追加|加えて|増や|増やして|足|足して|プラス)$/.test(task)||/^\+1$/.test(task)){
    if(s.blocked)return answer(s.blocked);
    return plan("add",roleNames[s.role]+"で実際に通過した1人を追加し、記録に残します。");
  }
  if(/^(?:開始|始めて|スタート|起動|つけて)$/.test(target)){
    if(s.running)return answer(s.camera.paused?"一時停止中です。「再開して」と依頼してください。":"すでに計測中です。");
    if(!s.geometry)return answer("判定線の位置と白枠を確認してください。");
    return plan("start","この端末でカメラと人物認識を開始します。");
  }
  if(/^(?:完全に?停止|停止|終了|完全に止めて)$/.test(target)){
    if(!s.running&&!s.camera.previewOnly)return answer("カメラは停止しています。");
    return plan("stop","カメラを停止します。再度の計測には開始操作が必要です。");
  }
  const isPause=/^(?:ちょっと|一旦|いったん|少し)?(?:一時停止|止めて|とめて|止めといて|ストップ|ポーズ)$/.test(target);
  const isResume=/^(?:再開|一時停止を?解除|また動か|動か|再スタート|続けて)$/.test(target);
  const camera=/^(?:カメラ|映像)(?:を)?(?:再取得|取り直|再起動|つなぎ直|再接続)$/.test(task);
  const engine=/^(?:AI|認識)(?:処理|エンジン)?を?(?:再初期化|再起動|リスタート)$/i.test(task);
  if(isPause||isResume||camera||engine){
    if(!s.running)return answer("計測中ではありません。開始する場合は「計測を開始して」と依頼してください。");
    if(isPause)return s.camera.paused?answer("すでに一時停止中です。"):plan("pause","計測を一時停止します。一時停止中は自動で数えません。");
    if(isResume)return !s.camera.paused?answer("すでに計測中です。"):s.blocked?answer(s.blocked):plan("resume","計測を再開します。");
    if(s.camera.paused)return answer("一時停止中です。再取得・再起動の前に計測状態を確認してください。");
    return plan(camera?"camera":"engine",label[camera?"camera":"engine"]+"します。処理中は計測が途切れます。");
  }
  return {text:usage+"\n変更していません。",infer:q.length>=4&&q.length<=65&&
    !/[0-9、,;]|通知|電源|他の|別の|ほかの|あちら|勿論|しな|中止|取消|ません|共有|映像を送|しない|以外|くない|しちゃ|禁止|中断して再開|して続|しなく|そのまま|一方|けど|代わり|だけで|なら|やめ|保留|ダメ|だめ/.test(q)};
}

function outcome(type,result,state){
  if(result?.message)return result.message;
  const code=typeof result==="string"?result:result?.result;
  if(code==="stale")return "担当・開催状態・計測状態が変わりました。実行せずに中止しました。";
  if(code==="busy")return "通過追跡・検証・同期の処理中です。操作していません。";
  if(code==="interrupted")return "結果を確認できません。もう一度状態を確認してください。";
  if(type==="diagnose")return statusText(state)+"\n"+(code==="ok"?"映像の更新を確認しました。":"映像の更新と認識の稼働を確認できません。");
  if(type==="sync")return (code==="ok"?"同期処理を終えました。":"同期の完了を確認できません。")+"\n"+syncText(state);
  if(code!=="ok")return state.blocked||"操作の完了を確認できません。\n"+statusText(state);
  if(type==="geometry")return "設定を保存しました。試しに通過して確認してください。\n"+position(state.settings)+"\n"+area(state.settings);
  if(type==="subtract")return "この端末の記録から1人減らしました。";
  if(type==="add")return "この端末の記録に1人追加しました。"+(state.local?"":"同期状況は「未同期は何件？」で確認できます。");
  return label[type]+"しました。\n"+statusText(state);
}

export function mountStationAssistant(api){
  const el=id=>document.getElementById(id);
  const dialog=el("luxStationDialog"),form=el("luxStationForm"),input=el("luxStationInput");
  const result=el("luxStationReply"),send=el("luxStationSend");
  if(!dialog?.showModal||!api)return;
  let revision=0,busy=false;
  const placeholder=input.placeholder;
  function update(){
    input.readOnly=busy;
    send.disabled=busy||!input.value.trim();
    input.placeholder=placeholder;
    dialog.setAttribute("aria-busy",String(busy));
  }
  function reply(text){
    result.textContent=text;
    result.scrollTop=0;
    update();
  }
  async function execute(command){
    busy=true;
    reply((label[command.action.type]??"処理")+"中…");
    try{
      const current=api.snapshot();
      if(!dialog.open||document.hidden||current.key!==command.key)return reply("状態が変わりました。操作していません。");
      const value=command.action.type==="station"?await stationControl(command.action,current):await api.execute(command.action,command.key);
      reply(outcome(command.action.type,value,api.snapshot()));
    }catch{
      reply("結果を確認できません。もう一度操作する前に、計測状態と記録を確認してください。");
    }finally{
      busy=false;
      if(!dialog.open)reply("");
      else update();
    }
  }
  async function ask(raw){
    if(!dialog.open||!raw.trim()||busy)return;
    const state=api.snapshot(),ticket=revision;
    input.value="";
    const text=raw.trim();
    if(text==="閉じて"||text==="閉じる"){dialog.close();return;}
    if(text==="実行")return reply("依頼を直接入力してください。");
    let intent=stationIntent(raw,state);
    if(intent.cancel)return reply("確認待ちの依頼はありません。");
    if(intent.infer){
      busy=true;reply("依頼を読み取っています…");
      const meaning=await interpretMeaning(text);
      busy=false;update();
      if(!dialog.open||ticket!==revision||document.hidden)return;
      if(meaning)intent=stationIntent(meaning,state);
    }
    if(!intent.action)return reply(intent.text);
    await execute({key:state.key,action:intent.action});
  }
  function resize(){
    if(dialog.open)dialog.style.setProperty("--lux-height",(window.visualViewport?.height??innerHeight)+"px");
  }
  for(const button of [el("luxStationOpen"),el("luxStationAsk"),el("luxPairAsk")]){
    button.hidden=false;
    button.addEventListener("click",()=>{
      if(dialog.open)return;
      if(!busy)reply("");
      dialog.showModal();
      resize();
      window.visualViewport?.addEventListener("resize",resize);
    });
  }
  form.addEventListener("submit",e=>{e.preventDefault();ask(input.value);});
  input.addEventListener("input",update);
  // Only the backdrop dismisses the composer.
  dialog.addEventListener("click",event=>{
    if(event.target!==dialog)return;
    const rect=dialog.getBoundingClientRect();
    if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)
      dialog.close();
  });
  dialog.addEventListener("close",()=>{
    window.visualViewport?.removeEventListener("resize",resize);
    revision++;
    input.value="";
    if(!busy)reply("");
  });
  function changed(){
    if(!dialog.open)return;
    if(document.hidden||!api.snapshot().paired&&el("pairingIntro").hidden)dialog.close();
  }
  document.addEventListener("visibilitychange",changed);
  window.addEventListener("pcs-counter-control-changed",changed);
}
