import React, {Component, type ReactNode} from "react";
import { createRoot } from "react-dom/client";
import { blockEmbeddedApp } from "../../shared/src/browserSecurity";
import { CounterManagerApp, PublicCounter } from "./CounterManagerApp";
import "./counter-management.css";
import "./counter-workspace.css";
import "./luxnora/visual.css";
import "./festival.css";
import "./luxnora/chat.css";

// Poll only while the manager is visible. The reception app has its own worker.
async function watchManagerRelease() {
  const sw=navigator.serviceWorker;
  const current=document.querySelector<HTMLMetaElement>('meta[name="pcs-release"]')?.content;
  const key="pcs-reloaded-release";
  let pending="", restarting=false, nextCheck=0;
  let retry:number|undefined;
  const edited=new Set<Element>();
  document.addEventListener("input",event=>{
    const field=event.target;
    if(field instanceof HTMLElement && field.matches('input:not([type]),input[type="text"],textarea,input[type="file"],[contenteditable=true],form input,form select')) {
      edited.add(field);
    }
  },true);
  function apply(){
    clearTimeout(retry);
    if(!pending||restarting||document.hidden||!navigator.onLine)return;
    for(const field of edited){
      if(!field.isConnected||("value" in field && field.value===""))edited.delete(field);
    }
    if(edited.size||document.querySelector('[aria-busy="true"],[data-editing="true"],.glass-nav[data-dragging],.remote video,dialog[open],input:focus,textarea:focus,select:focus')){
      retry=window.setTimeout(apply,1000);
      return;
    }
    // If a CDN still returns the previous document, never enter a reload loop.
    try {
      if(sessionStorage.getItem(key)===pending)return;
      sessionStorage.setItem(key,pending);
    } catch {return;}
    restarting=true;
    location.reload();
  }
  function received(version:string){
    if(!current||!/^[0-9a-f]{16}$/.test(version))return;
    pending=version===current?"":version;
    if(!pending){try{sessionStorage.removeItem(key);}catch{}}
    apply();
  }
  const ask=()=>sw.controller?.postMessage("pcs-release");
  let registration:ServiceWorkerRegistration|undefined;
  if(sw){
    sw.addEventListener("message",event=>{
      if(event.source===sw.controller&&event.data?.type==="pcs-release")received(event.data.version);
    });
    sw.addEventListener("controllerchange",ask);
    registration=await sw.register(new URL("./offline.js",location.href),{updateViaCache:"none"}).catch(()=>undefined);
  }
  async function refresh(){
    if(registration){
      await registration.update();
      if(!registration.installing&&!registration.waiting)ask();
    }else{
      // Some embedded browsers cannot register service workers.
      const html=await fetch("./index.html",{cache:"no-store"});
      if(html.ok)received((await html.text()).match(/name="pcs-release" content="([0-9a-f]{16})"/)?.[1]??"");
    }
  }
  function check(){
    if(document.hidden||!navigator.onLine)return;
    apply();
    if(Date.now()<nextCheck||restarting)return;
    nextCheck=Date.now()+30000;
    void refresh().catch(()=>{});
  }
  document.addEventListener("visibilitychange",check);
  window.addEventListener("online",check);
  window.addEventListener("pageshow",check);
  window.setInterval(check,60000);
}

function ManagementRoot() {
  return new URLSearchParams(location.search).has("local") ? <PublicCounter/> : <ManagedRoot/>;
}

function ManagedRoot() {
  const [online,setOnline]=React.useState(navigator.onLine);
  React.useEffect(()=>{
    const update=()=>setOnline(navigator.onLine);
    window.addEventListener("online",update);
    window.addEventListener("offline",update);
    return ()=>{window.removeEventListener("online",update);window.removeEventListener("offline",update);};
  },[]);
  return <>{!online&&<p className="cm-warning" role="status">オフラインです。最新の同期・権限は確認できません。保存済みの表示がある場合は暫定情報です。Luxnoraは表示済みの記録に対する集計のみ利用できます。</p>}<CounterManagerApp/></>;
}

class ScreenBoundary extends Component<{children: ReactNode}, {failed: boolean}> {
  state = {failed:false};
  static getDerivedStateFromError() {return {failed:true};}
  render() {
    return this.state.failed
      ? <main className="cm-gate"><h1>管理画面を表示できませんでした</h1><p>画面を読み込み直すと、改めて権限と通信状況を確認します。</p><button onClick={() => location.reload()}>再読み込み</button></main>
      : this.props.children;
  }
}
try{document.body.toggleAttribute("data-calm",localStorage.getItem("pcs-calm")==="true")}catch{}
const host = document.getElementById("counter-root");
if (host && !blockEmbeddedApp(host,window)) {
  if(import.meta.env.PROD) {
    void watchManagerRelease().catch(()=>{});
  }
  try { createRoot(host).render(<ScreenBoundary><ManagementRoot /></ScreenBoundary>); }
  catch {host.textContent = "管理画面を起動できませんでした。ブラウザを再読み込みしてください。";}
}
