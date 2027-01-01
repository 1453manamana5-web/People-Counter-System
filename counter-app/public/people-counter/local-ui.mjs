import {createVisionPipeline} from './vision.mjs?v=19';
const $=id=>document.getElementById(id);
const load=key=>{try{return JSON.parse(localStorage.getItem(key));}catch{return null;}};
let role=load('pcs-public-role')==='out'?'out':'in';
let totals={entries:0,exits:0,occupancy:0,mode:'test'};
let revision=-1;
function update(snapshot){
 if(snapshot.revision<=revision)return;
 revision=snapshot.revision;
 let entries=0,exits=0;
 for(const item of snapshot.events){
   if(item.direction==='out')exits+=item.delta;
   else entries+=item.delta;
 }
 totals={entries,exits,occupancy:entries-exits,mode:'test'};
 try{
   localStorage.setItem('pcs-public-summary-v1',JSON.stringify({...totals,recent:snapshot.events.slice(-100).reverse()}));
 }catch{$('ledgerError').textContent='管理画面に集計を共有できません。このブラウザの保存設定を確認してください。';}
 window.dispatchEvent(new Event('pcs-counter-control-changed'));
}
window.counterLedger={prepareOffline,local:true,paired:()=>true,configured:()=>true,role:()=>role,
 summary:()=>totals,capture:()=>undefined,attach:()=>{},update};
$('ledgerRole').value=role;
$('counterStationState').textContent='このブラウザ内で集計中';
$('ledgerState').textContent='登録不要 · 同じブラウザの管理画面に反映されます。';
$('ledgerSetup').addEventListener('submit',e=>{
 e.preventDefault();
 if($('startButton').disabled){$('ledgerError').textContent='計測を停止してから切り替えてください。';return;}
 try{localStorage.setItem('pcs-public-role',JSON.stringify($('ledgerRole').value));location.reload();}
 catch{$('ledgerError').textContent='設定を保存できませんでした。';}
});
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
