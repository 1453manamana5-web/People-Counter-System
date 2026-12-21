// Presentation only. The existing camera, ledger and calibration modules keep their DOM nodes.
const $=id=>document.getElementById(id);
const pages=["capture","setup","adjust","records"];
const formatCount=new Intl.NumberFormat("ja-JP").format;
const workspace=$("stationWorkspace");
let wasPaired=false;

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
 const local=window.counterLedger?.local;
 document.querySelector(".station-shell").dataset.paired=String(approved);
 for(const id of ["stationNav","stationSetupHeading","stationOfflineCard","ledgerState","stationCameraState","message","counterRemoteControl","syncLedger","clockState"])$(id).hidden=!approved;
 $("pairingIntro").hidden=approved;
 if(local){
   $("syncLedger").hidden=true;
   $("pairModeField").hidden=true;
   $("ledgerTitle").closest("section").hidden=true;
 }
 const needsDirection=approved && window.counterLedger?.directionCheck?.()===true;
 $("roleDirectionNotice").hidden=!needsDirection;
 $("directionShortcut").hidden=!needsDirection || workspace.dataset.page==="adjust";
 const ended=window.counterLedger?.ended?.()===true;
 const state=window.counterLedger?.pairingStatus?.();
assign("pairingTitle",ended?"開催日が終了しました":"受付端末");
assign("pairingHint",ended?"次の開催日については管理者に確認してください。":state==="unchecked"&&window.counterLedger?.day?.()?"接続を確認しています。":"新しい端末の登録は休止中です。登録済みの端末とブラウザで開いてください。");
$("pairFormCard").hidden=!approved;
$("pairWaitCard").hidden=!approved;
$("pairNameField").hidden=true;
$("pairRoleField").hidden=!approved;
$("pairDayField").hidden=true;
$("pairSubmit").disabled=!approved||!!window.counterLedger?.setupBusy?.();
$("pairLinkSummary").hidden=true;

 if(approved!==wasPaired){wasPaired=approved;show(approved?"capture":"setup");window.scrollTo({top:0,behavior:"auto"});return;}
 if(!approved&&workspace.dataset.page!=="setup"){show("setup");return;}

 const configured=window.counterLedger?.configured?.()===true;
 const role=window.counterLedger?.role?.();
 const badge=$("stationRoleBadge");badge.textContent=!approved?"未接続":role==="out"?"出口":role==="in"?"入口":"未設定";badge.dataset.role=approved?role||"":"";

 assign("stationApproval",$("counterStationState").textContent||"未設定");
 assign("stationControl",$("counterRemoteControl").textContent||"");
 assign("stationCameraState","カメラ："+$("status").textContent);
 const summary=window.counterLedger?.summary?.();
 assign("stationCountLabel",configured?(role==="out"?"退場者数":"入場者数"):"端末内の試験回数");
 workspace.dataset.mode=configured ? summary?.mode ?? "" : "";
 assign("stationCountMode",configured?(summary?.mode==="live"?"本番":summary?.mode==="test"?"試験":"確認中"):"未設定");
 assign("stationCount",configured?(summary?formatCount(role==="out"?summary.exits:summary.entries):"—"):$("total").textContent);
 assign("stationCountNote",local?"このブラウザの集計です。":configured?(summary?.mode==="test"?"試験用の集計です。未同期の記録を含みます。":"未同期の記録を含みます。"):"未接続の試験セッションの回数です。");
 assign("stationEventTotals",summary?"入場 "+formatCount(summary.entries)+"人　退場 "+formatCount(summary.exits)+"人　滞在 "+formatCount(summary.occupancy)+"人":"");
}
for(const button of document.querySelectorAll("[data-go]"))button.addEventListener("click",()=>{show(button.dataset.go);window.scrollTo({top:0,behavior:"auto"});});
const observer=new MutationObserver(refreshStatus);
for(const id of ["counterStationState","counterRemoteControl","ledgerSummary","ledgerState","status","total"])observer.observe($(id),{childList:true,characterData:true,subtree:true});
window.addEventListener("pcs-counter-role-changed",refreshStatus);
window.addEventListener("pcs-counter-control-changed",refreshStatus);

$("confirmRoleDirection").addEventListener("click",()=>{window.counterLedger?.confirmDirection?.();});

window.addEventListener("online",refreshStatus);window.addEventListener("offline",refreshStatus);
show("setup");
