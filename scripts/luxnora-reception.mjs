import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {build} from "esbuild";

// All station UI and synchronization code runs unmodified. Chromium provides
// video frames and an empty detector replaces third-party model downloads.
const detector=`export async function createVisionPipeline(){
  return {async detectForVideo(){return {objects:{detections:[]},parts:null}},close(){}};
}`;
const types={mjs:"text/javascript",js:"text/javascript",css:"text/css",html:"text/html",svg:"image/svg+xml"};
export async function receptionAssets(plugin){
  const bundle=await build({entryPoints:["counter-app/src/counterSync.ts"],bundle:true,write:false,
    platform:"browser",format:"esm",plugins:[plugin]});
  const js=bundle.outputFiles[0].text;
  assert.ok(!js.includes("people-counter-system-aed75"));
  return (req,res)=>{
    const match=/^\/people-counter\/([A-Za-z0-9.-]*)(?:\?.*)?$/.exec(req.url);
    if(!match)return false;
    const path=match[1]||"index.html";
    const mime=types[path.split(".").at(-1)];
    if(!mime){res.writeHead(404);res.end();return true;}
    res.setHeader("Content-Type",mime+";charset=utf-8");
    if(path==="vision.mjs")res.end(detector);
    else if(path==="counter-sync.js")res.end(js);
    else try{res.end(readFileSync(new URL("../counter-app/public/people-counter/"+path,import.meta.url)));}
    catch{res.writeHead(404);res.end();}
    return true;
  };
}

export async function receptionTest({browser,manager,url,day,send,confirm,checkText,review,external,errors,phase}){
  const page=await browser.newPage({locale:"ja-JP",timezoneId:"Asia/Tokyo",permissions:["camera"],viewport:{width:390,height:844}});
  const dialog=page.locator("#luxStationDialog");
  const status=page.locator("#luxStationReply");
  const apply=page.locator("#luxStationApply");
  const open=()=>page.locator("#luxStationOpen").click();
  const close=()=>page.locator("#luxStationClose").click();
  const shot=async name=>{
    if(process.env.LUX_SHOTS)await page.screenshot({path:process.env.LUX_SHOTS+"/"+name+".png"});
  };
  async function ask(q){
    await page.locator("#luxStationInput").fill(q);
    await page.locator("#luxStationSend").click();
  }
  const response=text=>status.filter({hasText:text}).waitFor();
  page.setDefaultTimeout(15000);
  page.on("pageerror",error=>errors.push(error.message));
  await page.route("**/*",route=>{
    const u=new URL(route.request().url());
    if(u.hostname==="127.0.0.1")return route.continue();
    external.push(u.origin);return route.abort();
  });
  try{
    await page.goto(url+"/people-counter/?day="+day);
    await page.waitForFunction(()=>document.getElementById("ledgerEvent").value!=="");
    await page.locator("#counterStationName").fill("受付検証機");
    await page.locator("#pairSubmit").click();
    await manager.locator(".glass-nav button").filter({hasText:"端末"}).getByText("1",{exact:true}).waitFor();
    await send("入口の「受付検証機」の接続申請を承認して");
    await confirm("承認する");
    await checkText("承認しました");
    await page.locator("#luxStationOpen").waitFor();
    await page.waitForFunction(()=>window.counterLedger?.paired()&&window.counterLedger.summary()?.mode==="live");
    // Pairing and the first synchronized totals arrive on different subscriptions.
    await page.waitForFunction(()=>window.counterLedger.summary()?.occupancy===3);
    await shot("reception");
    await open();
    assert.match(await dialog.innerText(),/本番 · 入口/);
    await ask("今何人？");
    await response("滞在 3人");
    await ask("出口を一時停止して");
    await response("この端末だけ");
    assert.ok(await apply.isHidden());
    await ask("判定線Aを35%、Bを65%にして");
    await shot("reception-review");
    await page.locator("#luxStationCancel").click();
    assert.equal(await page.locator("#firstLine").inputValue(),"40");
    await ask("判定線Aを35%、Bを65%にして");
    await apply.click();
    await response("設定を保存しました");
    assert.equal(await page.locator("#firstLine").inputValue(),"35");
    assert.equal(await page.locator("#secondLine").inputValue(),"65");
    phase("real reception, scoped station name, current totals, verified line settings");
    await ask("計測を開始して");
    assert.equal(await page.evaluate(()=>!!document.getElementById("video").srcObject),false);
    await apply.click();
    await response("計測を開始しました");
    await page.waitForFunction(()=>window.counterStationCamera().ai===true&&document.getElementById("video").currentTime>0);
    await ask("診断して");
    await response("映像の更新を確認");
    await ask("計測を一時停止しないで");
    await response("変更していません");
    assert.ok(await apply.isHidden());
    await close();
    assert.equal(await page.evaluate(()=>window.counterStationCamera().paused),false);
    await shot("reception-live");
    phase("virtual video with the real camera lifecycle and diagnostic sampling");

    await send("「受付検証機」の計測を一時停止して");
    await confirm("指示を送る");
    await checkText("完了");
    assert.equal(await page.evaluate(()=>window.counterStationCamera().paused),true);
    await open();
    await ask("通過方向を上から下にして");
    await apply.click();
    await response("設定を保存しました");
    assert.equal(await page.locator("#movement").inputValue(),"y+");
    await close();
    await send("さっきの端末を再開して");
    await confirm("指示を送る");
    await checkText("完了");
    assert.equal(await page.evaluate(()=>window.counterStationCamera().ai),true);
    await send("入口のカメラを再取得して");
    await confirm("指示を送る");
    await review.waitFor({state:"hidden",timeout:23000});
    await checkText("完了");
    assert.equal(await page.evaluate(()=>window.counterStationCamera().ai),true);
    phase("manager instructions actually pause, resume and reacquire reception video");

    await open();
    await ask("入場を1人追加して");
    await apply.click();
    await response("記録に1人追加");
    await page.waitForFunction(()=>window.counterLedger.summary()?.occupancy===4);
    await page.waitForFunction(()=>!window.counterLedger.syncStatus().busy);
    await ask("今すぐ同期して");
    await apply.click();
    await response("同期処理を終えました");
    await ask("未同期は何件？");
    await response("未同期 0件");
    await send("今何人いる？");
    await checkText("4人");
    await ask("計測を停止して");
    await apply.click();
    await response("計測を停止しました");
    assert.equal(await page.evaluate(()=>!!document.getElementById("video").srcObject),false);
    await close();
    phase("reception count in IndexedDB, synchronization back to the dashboard, and confirmed camera stop");
  }catch(error){
    console.error("Reception failure",error.message,(await page.locator("body").innerText()).slice(-800));
    await shot("reception-error");
    throw error;
  }finally{await page.close();}
}
