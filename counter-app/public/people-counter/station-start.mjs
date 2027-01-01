// Select storage before the camera module opens IndexedDB.
try {
  if(new URLSearchParams(location.search).has("local")) await import("./local-ui.mjs?v=15");
  else await import("./ledger-ui.mjs?v=53");
  await import("./adaptive-ui.mjs?v=18");
  const {stationAssistant}=await import("./app.js?v=33");
  await import("./station-ui.mjs?v=18");
  await import("./camera-ui.mjs?v=5");
  // A missing optional assistant must not keep the main camera offline.
  void import("./luxnora-station.mjs?v=3").then(({mountStationAssistant})=>
    mountStationAssistant(stationAssistant)).catch(()=>console.warn("受付の指示入力を読み込めませんでした。"));
} catch (error) {
  document.getElementById("ledgerError").textContent="起動できませんでした。通信を確認して再読み込みしてください。";
  console.error(error);
}
