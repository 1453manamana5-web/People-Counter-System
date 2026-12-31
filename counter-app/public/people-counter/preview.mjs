// Same-network WebRTC. Signal only after all local candidates are collected.
export async function description(peer){
  if(peer.iceGatheringState!=="complete")await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error("接続先を取得できませんでした。")),8000);
    peer.onicegatheringstatechange=()=>{
      if(peer.iceGatheringState==="complete"){clearTimeout(timer);resolve();}
    };
  });
  return peer.localDescription.sdp;
}
// Limit only the WebRTC encoder. The local detector keeps the original
// camera resolution and frame rate, including during remote calibration.
export async function configurePreview(sender) {
  try {
    const params = sender.getParameters();
    if (!params.encodings?.length) return;
    const {width = 0, height = 0} = sender.track?.getSettings?.() ?? {};
    for (const encoding of params.encodings) {
      encoding.maxBitrate = Math.min(encoding.maxBitrate ?? Infinity, 900000);
      encoding.maxFramerate = Math.min(encoding.maxFramerate ?? Infinity, 15);
      encoding.scaleResolutionDownBy = Math.max(encoding.scaleResolutionDownBy ?? 1, Math.max(width,height)/960);
    }
    await sender.setParameters(params);
  } catch { /* Older Safari versions negotiate their own encoder settings. */ }
}

// Apply the reviewed patch synchronously on the reception device. A lost
// connection between pause and resume cannot leave a previously live camera paused.
export function adjustGeometry(camera,patch){
  const keys=["movement","first","second","left","right","top","bottom"];
  if(!patch||typeof patch!=="object"||Array.isArray(patch)||!Object.keys(patch).length||
     Object.keys(patch).some(k=>!keys.includes(k)))return {saved:false,restored:true};
  const previous=camera.read(),paused=camera.paused();
  if(!paused&&!camera.pause(true))return {saved:false,restored:true};
  let saved=false,restored=paused;
  try{saved=camera.apply({...previous,...patch})===true;}
  finally{if(!paused)restored=camera.pause(false)===true;}
  return {saved,restored};
}

export function setupSharing(ledger,camera,video){
  const $=key=>document.getElementById(key);
  const toggle=$("shareAllowed"),end=$("endShare");
  let active,unwatch,session=0,timeout;
  function close(note="共有を終了しました。"){
    ++session;
    clearTimeout(timeout);
    unwatch?.();unwatch=null;
    const peer=active?.peer;active=null;
    peer?.close();
    toggle.checked=false;end.hidden=true;
    $("shareNote").textContent=note;
  }
  function allowed(){
    return ledger.paired()&&toggle.checked&&navigator.onLine&&!document.hidden&&video.srcObject?.active;
  }
  async function answer(data,respond){
    if(!data){if(active)close();return}
    if(active&&active.id!==data.id){close();return}
    if(active?.id===data.id||data.answer||Math.abs(Date.now()-data.at.toMillis())>60000||data.device!==ledger.device())return;
    if(!allowed()||active)return;
    const peer=new RTCPeerConnection({iceServers:[]});
    active={id:data.id,peer,day:ledger.day(),role:ledger.role()};
    const current=()=>active?.peer===peer&&allowed()&&active.day===ledger.day()&&active.role===ledger.role();
    const stop=()=>{if(peer===active?.peer)close()};
    peer.onconnectionstatechange=()=>{if(["closed","failed","disconnected"].includes(peer.connectionState))stop()};
    const track=video.srcObject.getVideoTracks()[0];
    const sender=peer.addTrack(track,video.srcObject);
    peer.ondatachannel=e=>{
      const channel=e.channel;
      if(channel.label!=="adjust"){channel.close();return}
      const report=(message,result)=>channel.send(JSON.stringify({settings:camera.read(),paused:camera.paused(),message,adjust:true,result}));
      channel.onopen=()=>{if(current()){$("shareNote").textContent="管理端末にカメラ映像を共有中です。";report("映像を接続しました。")}else stop()};
      channel.onclose=stop;
      channel.onmessage=event=>{
        if(!current()){stop();return}
        if(typeof event.data!=="string"||event.data.length>1024)return;
        try{
          const action=JSON.parse(event.data);
          if(action.type==="adjust"){
            const result=adjustGeometry(camera,action.settings);
            report((result.saved?"受付端末の設定を保存しました。":"変更できません。計測状態、枠と判定線の位置を確認してください。")+
              (result.restored?"":"計測を再開できませんでした。現地で確認してください。"),result);
          }
          if(action.type==="apply")report(camera.apply(action.settings)?"設定を保存しました。":"計測を一時停止し、エリアと判定線を確認してください。");
          if(action.type==="pause"||action.type==="resume")report(camera.pause(action.type==="pause")?"計測状態を変更しました。":"受付で状態を確認してください。");
        }catch{stop()}
      };
    };
    await peer.setRemoteDescription({type:"offer",sdp:data.offer});
    await peer.setLocalDescription(await peer.createAnswer());
    if (current()) void configurePreview(sender);
    const sdp=await description(peer);
    if(current())await respond(sdp);
  }
  toggle.onchange=async()=>{
    if(!toggle.checked){close();return}
    if(!allowed()||!window.RTCPeerConnection){close("通信とカメラの起動を確認してください。");return}
    const key=++session;
    const fail=()=>{if(key===session)close("共有できません。接続状態とFirebaseの権限を確認してください。")};
    const day=ledger.day();
    $("shareNote").textContent="管理端末の接続待ちです。5分で自動終了します。";
    end.hidden=false;
    timeout=setTimeout(()=>close(),300000);
    try{
      const stop=await ledger.preview((data,send)=>{
        if(session!==key)return;
        if(!allowed()||ledger.day()!==day){close();return}
        void answer(data,send).catch(fail);
      },fail);
      if(key!==session)stop();else unwatch=stop;
    }catch{fail()}
  };
  end.onclick=()=>close();
  const check=()=>{if(toggle.checked&&(!allowed()||active&&active.role!==ledger.role()))close()};
  new MutationObserver(check).observe($("placeholder"),{attributes:true,attributeFilter:["hidden"]});
  for(const ev of ["offline","pagehide","pcs-counter-control-changed","pcs-counter-role-changed"])window.addEventListener(ev,check);
  document.addEventListener("visibilitychange",check);
}
