import {setupSharing} from "./preview.mjs?v=3";
const $=id=>document.getElementById(id);
const ledger=window.counterLedger, camera=window.counterTuning;
const frame=$("cameraFrame"), video=$("video");
const page=()=> $("stationWorkspace").dataset.page;
const local=!!ledger.local;
const root=document.querySelector(".station-shell");
function layout(){
  const w=video.videoWidth||16,h=video.videoHeight||9;
  const scale=Math.min(innerWidth/w,innerHeight/h);
  frame.style.setProperty("--video-w",w*scale+"px");
  frame.style.setProperty("--video-h",h*scale+"px");
}
addEventListener("resize",layout);
video.addEventListener("loadedmetadata",layout);
layout();
function tune(active){
  if(active&&!camera.paused()&&!camera.pause(true))return;
  if(!active&&$("tuning").hidden)return;
  if(!active&&page()==="capture"&&camera.paused()&&$("areaStatus").textContent.startsWith("白枠に")){alert("白枠の中に判定線A・Bを収めてください。");return;}
  $("tune").setAttribute("aria-pressed",String(active));
  $("tune").textContent=active?"調整完了":"判定線を調整";
  $("tuning").hidden=!active;
  $("quickMove").value=$("movement").value;
  frame.classList.toggle("editing",active);
}
// Show the same A → B direction as the live overlay before requesting camera access.
function showDirection(){
  const move=$("movement").value;
  const leaving=ledger.role()==="out";
  if(frame.dataset.move===move&&frame.dataset.leaving===String(leaving))return;
  frame.dataset.leaving=String(leaving);
  const direction={"x+":"左から右","x-":"右から左","y+":"上から下","y-":"下から上"}[move];
  frame.dataset.move=move;
  $("directionTitle").textContent=leaving?"展示室から廊下へ":"廊下から展示室へ";
  $("directionDetail").textContent="映像の"+direction+"へ通ると"+(leaving?"退場":"入場")+"を記録します";
}
$("movement").addEventListener("input",showDirection);
addEventListener("pcs-counter-role-changed",showDirection);
function update(){
  const live=video.srcObject!=null&&$("placeholder").hidden;
  const onCounter=page()==="capture"&&ledger.paired();
  root.classList.toggle("capturing",onCounter&&live);
  root.classList.toggle("standby",onCounter&&!live);
  if(onCounter&&!live)showDirection();
  const preview=window.counterStationCamera?.().previewOnly;
  $("startButton").hidden=live&&!preview;
  $("stopButton").hidden=$("stopButton").disabled;
  $("pause").hidden=!live||preview;
  $("tune").disabled=!live||preview;
  if(local){
    const summary=ledger.summary();
    $("minusButton").disabled=$("addButton").disabled||(ledger.role()==="out"?summary.exits:summary.entries)<1;
  }
  if(!live||!camera.paused()||page()!=="capture")tune(false);
  if(page()==="capture")$("overlayTarget").value="";
  $("shareCard").hidden=local||!ledger.paired();
  if(!local){
    const block=ledger.captureBlockReason();
    $("stationControl").textContent=block||"";
    $("minusButton").disabled=!!block||!ledger.summary()?.deviceCount;
    $("addButton").disabled=!!block;
  }
}
$("pause").onclick=()=>camera.pause(!camera.paused());
$("tune").onclick=()=>tune($("tuning").hidden);
$("quickMove").onchange=e=>{
  $("movement").value=e.target.value;
  $("movement").dispatchEvent(new Event("input"));
};
for(const button of document.querySelectorAll("[data-side]"))button.onclick=()=>{
  if(button.dataset.side===ledger.role())return;
  if(!$("stopButton").disabled){
    if(!confirm("カメラを停止して入口・出口を切り替えますか？"))return;
    $("stopButton").click();
  }
  $("ledgerRole").value=button.dataset.side;
  $("ledgerSetup").requestSubmit();
};
// Suppress repeated copies only on the capture screen. Keep unrelated errors visible.
function deduplicate(){
  const seen=new Set();
  const direction=!$("directionShortcut").hidden;
  for(const id of ["status","ledgerError","stationControl","message","startTitle","startHint"]){
    const el=$(id),text=el.textContent.trim();
    const repeated=seen.has(text)||(direction&&id!=="status"&&text.includes("入口・出口")&&text.includes("通過方向"));
    el.toggleAttribute("data-repeat",!!text&&repeated);
    if(!el.hidden&&text)seen.add(text);
  }
}
const labels=new MutationObserver(deduplicate);
for(const id of ["status","ledgerError","stationControl","message","startTitle","startHint","directionShortcut"]){
  labels.observe($(id),{childList:true,characterData:true,subtree:true,attributes:true,attributeFilter:["hidden"]});
}
deduplicate();
const observer=new MutationObserver(update);
observer.observe($("stationWorkspace"),{attributes:true,attributeFilter:["data-page"]});
observer.observe($("stopButton"),{attributes:true,attributeFilter:["disabled"]});
for(const id of ["status","ledgerSummary","total"])observer.observe($(id),{childList:true});
observer.observe($("placeholder"),{attributes:true,attributeFilter:["hidden"]});
addEventListener("pcs-counter-control-changed",update);
update();
function position(event){
  const rect=frame.getBoundingClientRect();
  return {x:Math.round(100*(event.clientX-rect.left)/rect.width),y:Math.round(100*(event.clientY-rect.top)/rect.height)};
}
let drag;
frame.addEventListener("pointerdown",event=>{
  if($("tuning").hidden||drag)return;
  const p=position(event),s=camera.read(),axis=s.movement[0],reverse=s.movement.endsWith("-");
  const marks=[["firstLine",axis,reverse?100-s.first:s.first],["secondLine",axis,reverse?100-s.second:s.second],
    ["left","x",s.left],["right","x",s.right],["top","y",s.top],["bottom","y",s.bottom]];
  const distance=([,dir,v])=>Math.abs(p[dir]-v);
  const nearest=marks.sort((a,b)=>distance(a)-distance(b))[0];
  if(distance(nearest)>7)return;
  drag={id:event.pointerId,target:$(nearest[0]),axis:nearest[1],reverse:reverse&&nearest[0].endsWith("Line")};
  frame.setPointerCapture(event.pointerId);
});
frame.addEventListener("lostpointercapture",()=>drag=null);
frame.addEventListener("pointermove",e=>{
  if(!drag||e.pointerId!==drag.id||$("tuning").hidden)return;
  const v=position(e)[drag.axis];
  drag.target.value=String(drag.reverse?100-v:v);
  drag.target.dispatchEvent(new Event("input"));
});

if(!local)setupSharing(ledger,camera,video);
