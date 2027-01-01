// Resolve the task separately from device state. No model supplies IDs, values,
// permissions, or arbitrary DOM selectors.
const commands = {
  reverseDirection:"通過方向を反転", confirmRoleDirection:"通過方向を確認した",
  prepareOffline:"オフライン準備",exportPendingJson:"未同期記録のJSONを保存",
  exportButton:"端末のCSV出力",resetButton:"新しい試験を開始",
  adaptiveLineSuggest:"判定線を提案",adaptiveLineApply:"ライン案を反映",
  adaptiveStart:"設置試験を開始",adaptiveBegin:"今回の試験を開始",adaptiveFinish:"今回の試験を終了",
  adaptiveAccept:"検証した設定を保存",adaptiveCancel:"設置試験をキャンセル",
  adaptiveRollback:"一つ前の設定に戻す",adaptiveRestore:"最後に検証した設定に戻す",
  trialStart:"検証開始",trialEnd:"検証終了",trialSave:"検証結果を保存",trialDiscard:"検証を取り消す",
  pairEdit:"開催日を選び直す",pairRefresh:"承認状況を確認",pairReload:"開催日を再確認",
};
const exact=new Map(Object.entries(commands).map(([id,text])=>[text,id]));
const reports={通過記録:"passages",修正履歴:"edits",時間帯別入退場:"hours",時間帯別:"hours",滞在人数推移:"timeline",滞在時間分析:"average",整合性検証:"issues"};
const plan=(op,value)=>({text:commands[op]??"受付操作",action:{type:"station",op,value}});
const invalid="操作できる状態か、入力した値を確認してください。変更していません。";
export function normalizeRequest(raw){
  return raw.normalize("NFKC").trim().replace(/[。!]+$/,"").replace(/\s/g,"")
    .replace(/^(?:ルクノラ|Luxnora)[、,]?/i,"").replace(/^(?:すみません|お願い(?:します)?)[、,]?/,"")
    .replace(/(?:今|いま|現在)(?:の|ここに|中に|会場内に)?(?:いる|おる)(?:人数|人の数)/g,"滞在人数").replace(/入り口/g,"入口").replace(/一人/g,"1人").replace(/ＣＳＶ|csv/ig,"CSV")
    .replace(/(?:して)?(?:もらえますか|くれる|くれますか|いただけますか)\??$/,"して")
    .replace(/(?:ください|下さい|ほしい|欲しい|くれ|お願いします|お願い)$/,"")
    .replace(/(?:を?して|しといて|しておいて|する|してもらいたい|したいです|したい)$/,"");
}
export function otherTask(q,s){
  const id=exact.get(q.replace(/戻して$/,"戻す").replace(/選び直して$/,"選び直す"));
  if(!s.paired){
    if(["pairRefresh","pairReload","pairEdit","exportPendingJson"].includes(id))return plan(id);
    if(/^(?:接続)?(?:再)?申請$/.test(q))return plan("pairSubmit");
    const day=/^開催日(?:を)?(\d+)番(?:に変更|に)?$/.exec(q);
    if(day)return plan("pairDaySelect",+day[1]);
    return;
  }
  if(!s.ready||s.busy)return;
  if(/^(?:カメラ|映像)(?:の)?共有を?(?:やめて|切って|止めて)$/.test(q))return plan("shareAllowed",false);
  if(/^調整を開始$|^判定線を調整$|^調整完了$/.test(q))return plan("tune",q!=="調整完了");
  if(/^(?:端末|受付)の?(?:担当|役割)(?:は|を教えて)?\??$/.test(q))return {text:s.role==="in"?"入口です。":"出口です。"};
  if(/^(?:設置|検証)角度を?(?:真横|斜め?(?:25|45)度?)(?:に|に変更|に設定)?$/.test(q))return plan("trialAngle",q.match(/25|45/)?.[0]??"side");
  if(/^(?:この)?(?:端末|受付)の?(?:人数|カウント)(?:を教えて|は|は何人)?\??$/.test(q)&&s.totals)
    return {text:"この端末 "+(s.totals.deviceCount??(s.role==="out"?s.totals.exits:s.totals.entries))+"人"};
  if(/^(?:入口|出口)(?:から|を)(?:出口|入口)に(?:変更|切り替えて|変えて)$/.test(q)&&q.slice(0,2)!==q.match(/(入口|出口)に/)[1])
    return s.role===(q.startsWith("入口")?"in":"out")?plan("role",s.role==="in"?"out":"in"):{text:"現在の担当と依頼が一致しません。"};
  const handle=/^(?:調整対象を)?(ラインA|ラインB|白枠の[左右上下]端|スライダー)(?:に変更|に|を選択)$/.exec(q);
  if(handle)return plan("overlayTarget",{"ラインA":"firstLine","ラインB":"secondLine","白枠の左端":"left","白枠の右端":"right","白枠の上端":"top","白枠の下端":"bottom","スライダー":""}[handle[1]]);
  if(id)return plan(id);
  if(/^(?:この)?(?:受付|端末)?(?:の)?(?:担当|役割)?(?:を)?(?:入口|出口)に(?:切り替え|切り替えて|変更|変えて|設定)?$/.test(q))
    return plan("role",q.includes("入口")?"in":"out");
  if(/^(?:通過)?方向を?(?:逆に|逆にして|反転|逆向きに)$/.test(q))return plan("reverseDirection");
  if(/^(?:通過)?方向を?確認(?:済み|した)$/.test(q))return plan("confirmRoleDirection");
  if(/^(?:この端末の|ブラウザの)?(?:計測)?記録を?CSV(?:で|に)?(?:保存|出力|書き出して)$/.test(q))return plan("exportButton");
  const csv=/^(通過記録|修正履歴|時間帯別(?:入退場)?|滞在人数推移|滞在時間分析|整合性検証)?(?:の|を)?CSV(?:で|に)?(?:出力|保存|ダウンロード|書き出|書き出して|を?出|を出して)?$/.exec(q);
  if(csv)return s.local&&!csv[1]?plan("exportButton"):plan("exportLedger",reports[csv[1]]??"passages");
  if(/^(?:未同期|未送信)(?:分|の?記録|データ)?を?(?:JSON(?:で|に)?保存|バックアップ|JSON出力)$/i.test(q))return plan("exportPendingJson");
  if(/^オフライン(?:の|で使えるように)?(?:準備|に備えて)?$/.test(q))return plan("prepareOffline");
  const toggle=/^(追跡(?:ID|表示|情報|軌跡)?|自動調整|設定の?固定|カメラ共有|映像共有)(?:を|は)?(オン|オフ|有効化?|無効化?|許可|解除|終了|停止|表示|非表示)(?:に)?$/i.exec(q);
  if(toggle){
    const op=toggle[1].startsWith("追跡")?"showTracking":toggle[1]==="自動調整"?"adaptiveAuto":toggle[1].endsWith("固定")?"adaptivePin":"shareAllowed";
    const on=/^(オン|有効化?|許可|表示)$/.test(toggle[2]);
    if(op==="shareAllowed"&&on&&toggle[2]!=="許可")return {text:"共有する場合は「映像共有を許可」と送信してください。"};
    return plan(op,on);
  }
  if(/^(?:現在の)?設定に固定$/.test(q))return plan("adaptivePin",true);
  const mode=/^(?:カメラ|撮影|認識|検出|通過|体の判定)?(?:の)?(?:モード|角度|方式)?(?:を)?(真横|横向き|標準|斜め上|胴体|肩から腰|脚|足先|胴体と脚)(?:で確認|に変更|に設定|に|に変えて)$/.exec(q);
  if(mode)return ["真横","横向き","標準","斜め上"].includes(mode[1])?plan("viewMode",/真横|横向き/.test(mode[1])?"side":"standard"):plan("bodyMode",/脚|足/.test(mode[1])?"legs":"torso");
  if(/^設置試験を?(?:始めて|開始)$/.test(q))return plan("adaptiveStart");
  if(/^(?:設置試験を?中止|始める前の設定に戻して)$/.test(q))return plan("adaptiveCancel");
  if(/^(?:今回の)?試験を?開始$/.test(q))return plan("adaptiveBegin");
  if(/^(?:今回の)?試験を?終了$/.test(q))return plan("adaptiveFinish");
  if(/^検証を?(?:中止|キャンセル|取り消|取り消して)$/.test(q))return plan("trialDiscard");
  if(/^検証を?(?:終了|終えて)$/.test(q))return plan("trialEnd");
  const trial=/^(?:(真横|斜め(?:25|45)度?)で)?検証を?(?:開始|始めて)$/.exec(q);
  if(trial)return plan("trialStart",trial[1]&&(trial[1]==="真横"?"side":trial[1].slice(2,4)));
  const count=/^(実人数|横並び|今回の試験|検証結果)(?:は|を)?(\d+)人(?:で|に)?(?:保存|開始|設定)?$/.exec(q);
  if(count)return plan(count[1]==="横並び"?"adaptiveActual":count[1]==="今回の試験"?"adaptiveBegin":"trialSave",+count[2]);
  if(/^新しい試験を始めて$/.test(q))return plan("resetButton");
}
export async function stationControl({op,value},state){
  const el=id=>document.getElementById(id);
  const message=text=>({message:text||invalid});
  if(!state.paired&&!["pairRefresh","pairReload","pairEdit","pairSubmit","pairDaySelect","exportPendingJson","counterStationName"].includes(op))return message(invalid);
  if(state.isolated&&!/^(adaptive|trial)/.test(op))return message("試験を終了してから操作してください。");
  if(state.local&&["shareAllowed","exportLedger","exportPendingJson","pairEdit","confirmRoleDirection"].includes(op))return message("単体モードでは使用できません。");
  if(op==="role"){
    if(state.running||state.camera.previewOnly)return message("カメラを停止してから切り替えてください。");
    if(state.role===value)return message("すでに指定された担当です。");
    el("ledgerRole").value=value;
    if(!state.local){
      await window.counterLedger.applySetup();
      return message(window.counterLedger.role()===value?"担当を変更しました。通過方向を確認してください。":el("ledgerError").textContent);
    }
    el("ledgerSetup").requestSubmit();
    return message("担当の切り替えを依頼しました。");
  }
  const node=el(op);
  if(!node||node.disabled)return message(invalid);
  if(op==="pairDaySelect"){
    const option=[...node.options].filter(o=>o.value)[value-1];
    if(!option)return message(invalid);
    node.value=option.value;node.dispatchEvent(new Event("change"));
    return message(option.textContent+" を選択しました。");
  }
  if(["counterStationName","trialNote"].includes(op)){
    if(!value||value.length>node.maxLength)return message(invalid);
    node.value=value;
    node.dispatchEvent(new Event("input",{bubbles:true}));
    return message("入力しました。");
  }
  if(["showTracking","adaptiveAuto","adaptivePin","shareAllowed"].includes(op)){
    if(node.checked!==value)node.click();
    if(op==="shareAllowed")return message(el("shareNote").textContent);
    return message(node.checked===value?(value?"オン":"オフ")+"にしました。":invalid);
  }
  if(op==="tune"){
    if(!state.running||el("stationWorkspace").dataset.page!=="capture")return message("計測中のカメラで調整できます。");
    if(el("tuning").hidden===value)node.click();
    return message(el("tuning").hidden?"調整を終了しました。":"判定線を調整できます。");
  }
  if(op==="trialAngle"){
    node.value=value;
    return message("設置角度を"+node.selectedOptions[0].textContent+"に設定しました。");
  }
  if(["viewMode","bodyMode","overlayTarget"].includes(op)){
    if(state.running&&!state.camera.paused)return message("計測を一時停止してから変更してください。");
    node.value=value;node.dispatchEvent(new Event("input"));
    return message(node.selectedOptions[0].textContent+" に設定しました。");
  }
  if(op==="exportLedger"||op==="exportPendingJson"){
    const saved=op==="exportLedger"?await window.counterLedger.exportReport(value):await window.counterLedger.exportPending();
    return message(saved?"ダウンロードを開始しました。":el("ledgerError").textContent);
  }
  if(op==="prepareOffline"){
    await window.counterLedger.prepareOffline();
    return message(el("offlineState").textContent);
  }
  if(op==="pairSubmit"){
    if(!el("counterStationName").value.trim()||!el("ledgerEvent").value)return message("開催日と端末名を指定してください。");
    await window.counterLedger.applySetup();
    return message(el("ledgerError").textContent||el("counterStationState").textContent);
  }
  if(op==="trialStart"&&value)el("trialAngle").value=value;
  if(op==="adaptiveActual"||op==="adaptiveBegin"&&value!==undefined){
    if(el("adaptiveActual").disabled||value<2||value>10)return message("横並び試験の人数は2〜10人です。");
    el("adaptiveActual").value=String(value);
    if(op==="adaptiveActual")return message(value+"人に設定しました。");
  }
  if(op==="trialSave"&&value!==undefined)el("trialActual").value=String(value);
  if(op==="confirmRoleDirection"&&!window.counterLedger.directionCheck?.())return message("確認待ちの方向変更はありません。");
  if(!Object.hasOwn(commands,op))return message(invalid);
  node.click();
  if(op.startsWith("adaptiveLine"))return message(el("adaptiveLineText").textContent);
  if(op.startsWith("adaptive"))return message([el("adaptiveNotice"),el("adaptiveInstructions")].map(n=>n.textContent).join("\n"));
  if(op.startsWith("trial"))return message(el("trialStatus").textContent+"\n"+el("message").textContent);
  if(op==="confirmRoleDirection")return message(window.counterLedger.directionCheck()?"確認を保存できませんでした。":"通過方向の確認を保存しました。");
  if(op==="reverseDirection")return message("通過方向　"+el("movement").selectedOptions[0].textContent);
  if(op==="exportButton")return message("端末のCSV出力を開始しました。");
  return message((commands[op]??"接続申請")+"の処理を呼び出しました。");
}

// A prediction can only disambiguate a compatible request. In particular
// never infer a count correction, sharing consent or a reset from similarity.
const candidates={
  tracking:[/追跡|軌跡/,"追跡IDを表示"],
  hideTracking:[/非表示|隠して|消して/,"追跡IDを非表示"],
  offline:[/オフライン|ネット|通信/,"オフライン準備"],
  lines:[/ライン|判定線/,"判定線を提案"],
  pin:[/固定/,"現在の設定に固定"],
  restore:[/検証済み|検証した設定/,"最後に検証した設定に戻す"],
  start:[/始め|開始|起動|スタート|数え出/,"計測開始"],
  pause:[/中断|止め|一旦|休|ストップ|止ま/,"一時停止"],
  resume:[/再開|続け|また|再び|戻し|もう一度/,"計測再開"],
  stop:[/完全|終了|電源|切って|オフ/,"計測停止"],
  sync:[/同期|サーバー|送信|送って/,"今すぐ同期"],
  camera:[/カメラ|映像/,"カメラを再取得"],
  engine:[/認識|検出|AI/,"認識エンジンを再起動"],
  reverse:[/逆|反対|反転/,"通過方向を反転"],
  diagnose:[/確認|調べ|動作|診断|調子|チェック/,"稼働状態を診断"],
  network:[/同期|送信|通信|送って/,"同期状況"],
  occupancy:[/人数|人|来場|滞在/,"今何人"],
};
export function groundedRequest(text,op){
  if(!Object.hasOwn(candidates,op)||!candidates[op][0].test(text))return;
  if(/(?:開始|終了|止め|中断|停止|再開|続け|戻し|反転|同期|オフ|入れて).*(?:それから|次に|そして|その後|ついでに|同時に|してから|て、|して再)/.test(text))return;
  if((op==="camera"||op==="engine")&&!/再|直|リセット|復旧|やり直/.test(text))return;
  if(op==="hideTracking"&&!/追跡|軌跡/.test(text))return;
  if(op==="tracking"&&!/見せ|表示|出して/.test(text))return;
  if(op==="restore"&&!/戻|復元/.test(text))return;
  if(!["network","occupancy","diagnose","lines"].includes(op)&&
    (!/(?:て|で|して|たい|ください|お願い|ほしい|欲しい|くれる|頼む|開始|中断|再開|停止|終了|同期|する)[。!！]*$/.test(text)||
     /方法|仕方|説明|できる|どう|かも|せず|以外|じゃ|不要|取り消|キャンセル|しな|せん|禁止|てから|だけど|教え|ですか|[?？]|[な無]い/.test(text)))return;
  return candidates[op][1];
}
let worker,timer;
export function interpretMeaning(text){
  return new Promise(resolve=>{
    clearTimeout(timer);
    const finish=op=>{
      clearTimeout(timer);
      timer=setTimeout(()=>{worker?.terminate();worker=null;},45000);
      resolve(groundedRequest(text,op));
    };
    try{
      worker??=new Worker(new URL("./station-meaning.mjs?v=1",import.meta.url),{type:"module"});
      const fail=()=>{worker?.terminate();worker=null;finish(null);};
      timer=setTimeout(fail,25000);
      worker.onmessage=e=>finish(e.data);
      worker.onerror=fail;
      worker.postMessage(text);
    }catch{finish(null);}
  });
}
