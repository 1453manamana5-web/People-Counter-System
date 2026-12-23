import React, {Component, type ReactNode} from "react";
import { createRoot } from "react-dom/client";
import { blockEmbeddedApp } from "../../shared/src/browserSecurity";
import { CounterManagerApp, PublicCounter } from "./CounterManagerApp";
import "./counter-management.css";
import "./counter-workspace.css";
import "./luxnora/visual.css";
import "./festival.css";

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
  if(import.meta.env.PROD&&"serviceWorker" in navigator) {
    navigator.serviceWorker.register(new URL("./offline.js",window.location.href)).catch(()=>{});
  }
  try { createRoot(host).render(<ScreenBoundary><ManagementRoot /></ScreenBoundary>); }
  catch {host.textContent = "管理画面を起動できませんでした。ブラウザを再読み込みしてください。";}
}
