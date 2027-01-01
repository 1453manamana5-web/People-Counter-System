import test from "node:test";
import assert from "node:assert/strict";
import {stationIntent} from "./counter-app/public/people-counter/luxnora-station.mjs";

const state={role:"in",ready:true,geometry:true,paired:true,totals:{entries:3,exits:1,occupancy:2},pending:2,
 camera:{ai:false,camera:false,paused:false},settings:{first:40,second:60,movement:"x+",left:0,top:0,right:100,bottom:100},
 suggested:{first:33,second:67}};
const live={...state,running:true,camera:{camera:true,ai:true,paused:false}};
const paused={...live,camera:{camera:true,ai:false,paused:true}};
test("Japanese reception commands use only on-device actions with role and state checks",()=>{
 for(const [input,type,s=state] of [
  ["入口を止めて","pause",live],["計測を一時停止して","pause",live],["入口のカメラを再取得して","camera",live],
  ["計測を再開して","resume",paused],["再開お願いします","resume",paused],["計測を始めて","start"],
  ["カメラを停止して","stop",live],["計測を完全に停止して","stop",live],["AIを再起動して","engine",live],
  ["今すぐ同期して","sync"],["未送信分を再送して","sync"],["カメラを診断して","diagnose"],
  ["入口で1人追加","add"],["通過を一人追加して","add"],["＋１","add"],
 ])assert.equal(stationIntent(input,s).action?.type,type,input);
 for(const q of ["入口の同期をしないで","計測を止める方法は？","計測を止めないで","人が来たら止めて","もし止めたら",
  "今は何もしないで","イベントを終了して","管理者にして","削除して","端末の電源を切って","出口の計測を止めて",
  "全端末を止めて","両方を停止して","入口を停止して、出口は再開して","映像を送って","記録を30人追加して",
  "計測を開始してから止めて","10分後に止めて","AIを再起動しないで","通知を停止して","停止を禁止","『入口を止めて』"]){
   assert.equal(stationIntent(q,live).action,undefined,q);
 }
 assert.match(stationIntent("今いる人数を教えて",state).text,/入場 3回 · 退場 1回 · 滞在 2人/);
 assert.match(stationIntent("未同期は何件？",state).text,/未同期 2件/);
 assert.match(stationIntent("再同期して",{...state,local:true}).text,/単体モード/);
 assert.equal(stationIntent("計測を開始して",{...state,isolated:true}).action,undefined);
 assert.equal(stationIntent("1人追加して",{...state,blocked:"開催前"}).action,undefined);
 assert.equal(stationIntent("計測を開始して",{...state,paired:false}).action,undefined);
});
test("Station line and white-frame changes remain within the same constraints as the drag handles",()=>{
 const request=q=>stationIntent(q,state).action?.value;
 assert.deepEqual(request("判定線Ａを３５％、Ｂを６５％にして"),{...state.settings,first:35,second:65});
 assert.deepEqual(request("白枠からラインを提案して"),{...state.settings,...state.suggested});
 assert.equal(request("白枠の上端を15％に調整して").top,15);
 assert.equal(request("通過方向を上から下にして").movement,"y+");
 assert.equal(request("通過方向を右から左に変えて").movement,"x-");
 for(const q of ["白枠の左端を40％にして","判定線Aを19%にして","ラインBを90%にして","Aを46%、Bを54%にして",
   "判定線Aを20%とAを30%にして","白枠の上端を99%にして","白枠の右端を130%にして"]){
   assert.equal(request(q),undefined,q);
 }
 assert.equal(stationIntent("Aを30%にして",live).action,undefined);
 assert.equal(stationIntent("Aを30%にして",paused).action.value.first,30);
});

import {groundedRequest} from "./counter-app/public/people-counter/station-language.mjs";
test("reception resolves the target and value before executing a single request",()=>{
 for(const [text,expected,value] of [
  ["今から人数を数え始めてください","start"],["1人減らして","subtract"],["1人増やして","add"],
  ["出口に切り替えて","role","out"],["追跡IDを非表示にして","showTracking",false],
  ["カメラを真横に変更して","viewMode","side"],["映像共有を許可","shareAllowed",true],
  ["設置試験を始めて","adaptiveStart"],["実人数は5人で保存","trialSave",5],
  ["未同期分をバックアップして","exportPendingJson"],["時間帯別のCSVを出して","exportLedger","hours"],
  ["通過方向を反転して","reverseDirection"],["オフライン準備","prepareOffline"],
 ]){
   const a=stationIntent(text,state).action;
   assert.equal(a?.op??a?.type,expected,text);assert.equal(a?.value,value,text);
 }
 for(const text of ["操作しないで","2人減らして","追跡IDを表示しないで","出口を止めて","映像を送って","カメラを止める方法","実行","現在の人数をリセットしないで"])
   assert.equal(stationIntent(text,live).action,undefined,text);
 assert.equal(groundedRequest("カウントを一旦休んで","pause"),"一時停止");
 for(const op of ["resetButton","shareAllowed","stop","add","subtract","role","constructor"])
   assert.equal(groundedRequest("人の数を知りたい",op),undefined);
});
