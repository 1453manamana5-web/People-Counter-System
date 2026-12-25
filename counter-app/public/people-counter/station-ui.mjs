// Presentation only. The existing camera, ledger and calibration modules keep their DOM nodes.
const $=id=>document.getElementById(id);
const pages=["capture","setup","adjust","records"];
const formatCount=new Intl.NumberFormat("ja-JP").format;
const workspace=$("stationWorkspace");
let wasPaired=false;
let editingPair=false;
const query=new URLSearchParams(window.location?.search);
const incomingDay=query.get('day')||'';
const validIncoming=/^[a-f0-9-]{36}_[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(incomingDay);
let directory=[];
let directoryLoading=false;
let directoryLoaded=false;
const paired=()=>window.counterLedger?.paired?.()===true;
const assign=(target,value)=>{if($(target).textContent!==value)$(target).textContent=value;};
function show(page){
 if(!paired())page="setup";
 if(!pages.includes(page))page="capture";
 workspace.dataset.page=page;
 for(const element of document.querySelectorAll("[data-screen]"))element.hidden=!element.dataset.screen.split(" ").includes(page);
 for(const button of document.querySelectorAll(".station-nav [data-go]")){
  if(button.dataset.go===page)button.setAttribute("aria-current","page");else button.removeAttribute("aria-current");
 }
 refreshStatus();
}
function refreshStatus(){
 const approved=paired();
 if(approved)editingPair=false;
 if(wasPaired&&!approved){
   directoryLoaded=false;directory=[];
   $("ledgerEvent").value="";
 }
 document.querySelector(".station-shell").dataset.paired=String(approved);
 for(const id of ["stationNav","stationSetupHeading","stationOfflineCard","ledgerState","stationCameraState","message","counterRemoteControl","syncLedger","clockState"])$(id).hidden=!approved;
 $("pairingIntro").hidden=approved;
 const local=!!window.counterLedger?.local;
 if(local){$("syncLedger").hidden=true;$("ledgerTitle").closest("section").hidden=true;}
 $("pairModeField").hidden=!approved||local;
 const needsDirection=approved&&window.counterLedger?.directionCheck?.()===true;
 $("directionShortcut").hidden=!needsDirection||workspace.dataset.page==="adjust";
 const ended=window.counterLedger?.ended?.()===true;
 const state=window.counterLedger?.pairingStatus?.();
 const checking=state==="unchecked"&&!!window.counterLedger?.day?.();
 const wait=!approved&&!ended&&!editingPair&&(state==="pending"||state==="approved"||checking);
 if(!approved&&!wait&&!directoryLoaded&&!directoryLoading)void loadDirectory();

 assign("pairingTitle",ended?"開催日が終了しました":wait&&state==="pending"?"承認をお待ちください":"接続申請");
 const hint=ended?"未同期の記録は保持しています。次の開催日へ接続してください。":
  wait?state==="pending"?"管理者が承認すると、計測画面が自動で開きます。":"端末の承認と開催日の設定を確認しています。":
  state==="rejected"?"申請は却下されました。名前と開催日を確認して再申請してください。":
  state==="revoked"?"端末の承認が解除されました。再登録が必要な場合は申請してください。":
  "管理者が承認すると、計測画面が開きます。";
 assign("pairingHint",hint);
 $("pairFormCard").hidden=wait;
 $("pairWaitCard").hidden=!approved&&!wait;
 assign("pairWaitTitle",approved?"接続状態":"申請状況");
 assign("pairFormTitle",approved?"開催日・運用設定":"接続先を設定");
 assign("pairSubmit",approved?"設定を保存":state==="rejected"||state==="revoked"?"再申請":"接続を申請する");
 $("pairNameField").hidden=approved;
 $("pairRoleField").hidden=!approved;
 $("pairNameField").hidden=approved;
 $("roleDirectionNotice").hidden=window.counterLedger?.directionCheck?.()!==true;
 $("pairCodeGuide").hidden=approved||state!=="pending";
 $("pairEdit").hidden=local||(!approved&&!wait);
 assign("pairEdit",approved?"イベントを変更":"開催日を選び直す");
 $("pairRefresh").hidden=approved;
 $("pairDayField").hidden=approved||directory.length===1&&!!$("ledgerEvent").value;
 $("pairReload").hidden=approved||wait;
 $("pairDirectoryState").hidden=approved||wait;
 $("pairSubmit").disabled=window.counterLedger?.setupBusy?.()===true||(!approved&&(directoryLoading||!directory.some(row=>row.id===$("ledgerEvent").value)));
 $("counterStationApply").hidden=true;
 const selected=directory.find(row=>row.id===$("ledgerEvent").value);
 $("pairLinkSummary").hidden=approved||!selected;
 $("pairLinkSummary").textContent=selected?selected.name+" · "+selected.date:"";
 if(wait&&state==="pending")assign("pairCodeGuide","管理者に「"+$("counterStationName").value+"」と伝えてください。");
 for(const button of document.querySelectorAll("[data-side]"))button.setAttribute("aria-pressed",String(button.dataset.side===window.counterLedger?.role?.()));
 if(approved!==wasPaired){wasPaired=approved;show(approved?"capture":"setup");window.scrollTo({top:0,behavior:"auto"});return;}
 if(!approved&&workspace.dataset.page!=="setup"){show("setup");return;}

 const configured=window.counterLedger?.configured?.()===true;
 const role=window.counterLedger?.role?.();
 const badge=$("stationRoleBadge");badge.textContent=!approved?"未接続":role==="out"?"出口":role==="in"?"入口":"未設定";badge.dataset.role=approved?role||"":"";

 assign("stationApproval",$("counterStationState").textContent||"未設定");
 assign("stationControl",$("counterRemoteControl").textContent||"");
 assign("stationCameraState","カメラ："+$("status").textContent);
 const summary=window.counterLedger?.summary?.();
 workspace.dataset.mode=summary?.mode??"";
 assign("venueCount",summary?formatCount(summary.occupancy):"—");
 assign("stationCountLabel",configured?"この端末":"端末内の試験回数");
 assign("stationCountMode",configured?(summary?.mode==="live"?"本番":summary?.mode==="test"?"試験":"確認中"):"未設定");
 assign("stationCount",configured?(summary?formatCount(summary.deviceCount??(role==="out"?summary.exits:summary.entries)):"—"):$("total").textContent);
 assign("stationCountNote",configured?"未同期の記録を含みます。":"未接続の試験セッションの回数です。");
 assign("stationEventTotals",summary?"入場 "+formatCount(summary.entries)+"人　退場 "+formatCount(summary.exits)+"人　滞在 "+formatCount(summary.occupancy)+"人":"");
}
for(const button of document.querySelectorAll("[data-go]"))button.addEventListener("click",()=>{show(button.dataset.go);window.scrollTo({top:0,behavior:"auto"});});
const observer=new MutationObserver(refreshStatus);
for(const id of ["counterStationState","counterRemoteControl","ledgerSummary","ledgerState","status","total"])observer.observe($(id),{childList:true,characterData:true,subtree:true});
window.addEventListener("pcs-counter-role-changed",refreshStatus);
window.addEventListener("pcs-counter-control-changed",refreshStatus);
async function loadDirectory(){
 if(directoryLoading||paired())return;
 directoryLoading=true;
 $("pairDirectoryState").textContent="開催日を確認しています…";
 try{
  directory=await window.counterLedger.enrollmentDays();
  const select=$("pairDaySelect"),current=$("ledgerEvent").value;
  select.replaceChildren();
  for(const row of directory){const option=document.createElement("option");option.value=row.id;option.textContent=row.name+" · "+row.date;select.append(option);}
  const released=window.counterLedger?.pairingStatus?.()==="revoked";
  const preferred=validIncoming&&!released?directory.find(row=>row.id===incomingDay):
    (!released&&directory.find(row=>row.id===current))||(directory.length===1?directory[0]:null);
  if(!preferred){const option=document.createElement("option");option.value="";option.textContent="開催日を選択";select.prepend(option);}
  select.value=preferred?.id||"";$("ledgerEvent").value=select.value;

  $("pairDirectoryState").textContent=directory.length?"":"申請受付中の開催日がありません。管理者に端末管理を開いてもらい、再確認してください。";
 }catch(e){directory=[];$("ledgerEvent").value="";$("pairDirectoryState").textContent="開催日を確認できません。通信状況を確認して再試行してください。";}
 finally{directoryLoaded=true;directoryLoading=false;refreshStatus();}
}
$("pairDaySelect").addEventListener("change",()=>{$("ledgerEvent").value=$("pairDaySelect").value;refreshStatus();});
$("pairReload").addEventListener("click",()=>void loadDirectory());
$("pairEdit").addEventListener("click",()=>{
 if(paired()){
   if(!$("stopButton").disabled||window.counterLedger.setupBusy?.()||window.counterAdaptive?.isolated()){
     assign("counterStationState","計測や設定変更を終了してからイベントを変更してください。");return;
   }
   if(!window.confirm("この受付を接続申請画面に戻しますか？ 未同期の記録は端末に残ります。"))return;
   try{localStorage.setItem("pcs-counter-ledger-settings-v1","null");}
   catch{assign("counterStationState","端末の設定を変更できませんでした。");return;}
   const url=new URL(window.location.href);url.searchParams.delete("day");window.location.replace(url.href);
   return;
 }
 editingPair=true;void loadDirectory();refreshStatus();
});
$("ledgerSetup").addEventListener("submit",()=>{editingPair=false;});
$("confirmRoleDirection").addEventListener("click",()=>{window.counterLedger?.confirmDirection?.();});
$("pairRefresh").addEventListener("click",()=>window.counterLedger?.refreshPairing?.());
window.addEventListener("online",()=>{if(!paired()&&!directory.length)void loadDirectory();refreshStatus();});window.addEventListener("offline",refreshStatus);
show("setup");
