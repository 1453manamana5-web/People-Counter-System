// Select storage before the camera module opens IndexedDB.
try {
  if(new URLSearchParams(location.search).has("local")) await import("./local-ui.mjs?v=3");
  else await import("./ledger-ui.mjs?v=33");
  await import("./adaptive-ui.mjs?v=17");
  await import("./app.js?v=22");
  await import("./station-ui.mjs?v=15");
  await import("./camera-ui.mjs?v=1");
} catch (error) {
  document.getElementById("ledgerError").textContent="起動できませんでした。通信を確認して再読み込みしてください。";
  console.error(error);
}
