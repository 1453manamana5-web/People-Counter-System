// Mount one presentation before binding the shared camera and ledger.
async function loadClassic() {
  const styles = [...document.querySelectorAll('link[rel="stylesheet"]')];
  const replacements = ["./classic-style.css?v=1","./classic-camera.css?v=1"].map(href=>{
    const link=document.createElement("link");
    link.rel="stylesheet";
    link.media="not all";
    link.href=href;
    return link;
  });
  try {
    const [markup]=await Promise.all([
      fetch("./classic.html?v=1", {signal: AbortSignal.timeout?.(10000)}).then(response=>{
        if(!response.ok) throw Error("Classic layout unavailable");
        return response.text();
      }),
      ...replacements.map(link=>new Promise((resolve,reject)=>{
        link.onload=resolve;
        link.onerror=reject;
        document.head.append(link);
      }))
    ]);
    const template=document.createElement("template");
    template.innerHTML=markup;
    if(!template.content.querySelector("#stationWorkspace")) throw Error("Invalid layout");
    document.body.replaceChildren(template.content);
    styles.forEach(link=>link.remove());
    replacements.forEach(link=>link.media="all");
    return true;
  } catch {
    replacements.forEach(link=>link.remove());
    return false;
  }
}

function addAppearance(classic) {
  const card=document.createElement("section");
  card.className="card";
  card.innerHTML=`<h2>画面設定</h2>
    <label>受付画面のデザイン
      <select><option value="classic">従来版</option><option value="modern">改善版</option></select>
    </label>
    <p class="hint">このブラウザの受付画面だけを変更します。切り替えると再読み込みします。</p>
    <button type="button" class="button primary" disabled>切り替える</button>
    <p role="alert" hidden></p>`;
  const select=card.querySelector("select"), button=card.querySelector("button"), error=card.querySelector("p[role]");
  const current=classic?"classic":"modern";
  select.value=current;
  select.onchange=()=>{button.disabled=select.value===current;error.hidden=true;};
  button.onclick=()=>{
    error.hidden=false;
    if(!document.getElementById("stopButton").disabled || window.counterLedger?.setupBusy?.() || window.counterAdaptive?.isolated()){
      error.textContent="計測や設定の処理が終わってから切り替えてください。";
      return;
    }
    try {localStorage.setItem("pcs-station-layout",select.value);}
    catch {error.textContent="ブラウザの保存設定を確認してください。";return;}
    location.reload();
  };
  document.querySelector('[data-screen="setup"]').append(card);
}

// Select storage before the camera module opens IndexedDB.
try {
  let modern=false;
  try {modern=localStorage.getItem("pcs-station-layout")==="modern";} catch {}
  const classic=!modern && await loadClassic();
  document.getElementById("layoutLoading")?.remove();
  addAppearance(classic);
  if(new URLSearchParams(location.search).has("local")) await import("./local-ui.mjs?v=16");
  else await import("./ledger-ui.mjs?v=54");
  await import("./adaptive-ui.mjs?v=18");
  const {stationAssistant}=await import("./app.js?v=34");
  if(classic){
    await import("./classic-station-ui.mjs?v=1");
    await import("./classic-camera-ui.mjs?v=1");
  }else{
    await import("./station-ui.mjs?v=19");
    await import("./camera-ui.mjs?v=6");
  }
  // A missing optional assistant must not keep the main camera offline.
  void import("./luxnora-station.mjs?v=4").then(({mountStationAssistant})=>
    mountStationAssistant(stationAssistant)).catch(()=>console.warn("受付の指示入力を読み込めませんでした。"));
} catch (error) {
  document.getElementById("ledgerError").textContent="起動できませんでした。通信を確認して再読み込みしてください。";
  console.error(error);
}
