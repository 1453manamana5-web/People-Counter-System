import assert from "node:assert/strict";
import test from "node:test";
import {createServer} from "vite";

test("Luxnora prioritizes current reports and keeps communication uncertainty visible", async () => {
  const server = await createServer({configFile:false,server:{middlewareMode:true,ws:false},optimizeDeps:{noDiscovery:true,include:[]},appType:"custom"});
  try {
    const {visualAlert,recoveryReports}=await server.ssrLoadModule("/management-app/src/luxnora/visual.ts");
    const now=1_000_000;
    const config={opened:now-60_000,closed:null,paused:false,verified:false};
    const station={name:"入口端末",role:"in",mode:"live",status:"approved",lastSeen:now};
    const exit={...station,name:"出口端末",role:"out"};
    const evidence={now,mode:"live",config,stations:[station,exit]};
    assert.equal(visualAlert(evidence),null);
    const combined=visualAlert({...evidence,stations:[{...station,alert:"storage"},{...exit,alert:"camera"}]});
    assert.equal(combined.severity,"critical");
    assert.equal(combined.messages.length,2);
    assert.equal(visualAlert({...evidence,stations:[station,{...exit,alert:"recalibrate"}]}).severity,"warning");
    assert.equal(visualAlert({...evidence,stations:[{...station,lastSeen:0,alert:"storage"},exit]}).severity,"minor");
    const stopped={...station,alert:"camera",camera:false,ai:false,lux:{activity:{state:"failed",at:now}}};
    assert.equal(visualAlert({...evidence,stations:[stopped,exit]}).severity,"critical");
    const verified={...stopped,alert:"none",camera:true,ai:true,lux:{activity:{state:"verified",at:now}}};
    assert.equal(recoveryReports({...evidence,stations:[verified]}).length,1);
    assert.deepEqual(recoveryReports({...evidence,stations:[{...verified,ai:false}]}),[]);
    assert.equal(visualAlert({...evidence,config:{...config,closed:now},stations:[]}),null);
  } finally {
    await server.close();
  }
});

test("LXF quality requires sustained measurements and a stable period", async () => {
  const server = await createServer({configFile:false,server:{middlewareMode:true,ws:false},optimizeDeps:{noDiscovery:true,include:[]}});
  try {
    const {evaluateWindow,initialQuality}=await server.ssrLoadModule("/management-app/src/luxnora/rendering.ts");
    const fast={frames:36,slow:0,meanMs:16.7,inputMs:12};
    const slow={frames:36,slow:10,meanMs:27,inputMs:100};
    let state=evaluateWindow(initialQuality,slow,100);
    assert.equal(state.quality,"standard");
    state=evaluateWindow(state,slow,700);
    assert.equal(state.quality,"lite");
    for(const now of [1300,1900,2500]) state=evaluateWindow(state,fast,now);
    assert.equal(state.quality,"lite");
    state=evaluateWindow(state,fast,8700);
    assert.equal(state.quality,"standard");
    for(const now of [17000,17600,18200]) state=evaluateWindow(state,fast,now);
    assert.equal(state.quality,"ultra");
  } finally {
    await server.close();
  }
});

test("LXF preserves analysis with critical alerts and gates Apeir on readiness", async () => {
  const server = await createServer({configFile:false,server:{middlewareMode:true,ws:false},optimizeDeps:{noDiscovery:true,include:[]}});
  try {
    const {motionChannels}=await server.ssrLoadModule("/management-app/src/luxnora/motion.ts");
    const {availableModel,productionAvailability}=await server.ssrLoadModule("/management-app/src/luxnora/profiles.ts");
    const critical=motionChannels(true,"analysis","critical","standard",false,false,true);
    assert.equal(critical.core,true);
    assert.equal(critical.alert,"critical");
    assert.equal(critical.transition,false);
    assert.equal(critical.context,false);
    assert.equal(motionChannels(true,"analysis",undefined,"ultra",true,false,false).core,false);
    assert.equal(motionChannels(true,"analysis","warning","standard",false,true,false).interface,false);
    assert.equal(motionChannels(false,"analysis",undefined,"standard",false,false,false).core,false);
    assert.equal(availableModel("apeir",productionAvailability),"luxnora");
    assert.equal(availableModel("apeir",{luxnora:true,apeir:true}),"apeir");
  } finally {
    await server.close();
  }
});
