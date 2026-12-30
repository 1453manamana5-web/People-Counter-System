// Select storage before the camera module opens IndexedDB.
try {
  if(new URLSearchParams(location.search).has("local")) await import("./local-ui.mjs?v=7");
  else await import("./ledger-ui.mjs?v=45");
  await import("./adaptive-ui.mjs?v=17");
  await import("./app.js?v=28");
  await import("./station-ui.mjs?v=17");
  await import("./camera-ui.mjs?v=4");
} catch (error) {
  document.getElementById("ledgerError").textContent="起動できませんでした。通信を確認して再読み込みしてください。";
  console.error(error);
}
