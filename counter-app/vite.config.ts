import {defineConfig} from "vite";
import react from "@vitejs/plugin-react";
import {managementOffline} from "./managementOffline";
import {productionBrowserPolicy} from "../shared/browserPolicy";
export default defineConfig({
  root:"counter-app",envDir:"..",base:"/People-Counter-System/",
  plugins:[react(),productionBrowserPolicy(),managementOffline(),{
    name:"check-station-api",
    generateBundle(_,bundle) {
      // The public station shell is outside Vite's import graph.
      const api=bundle["people-counter/counter-sync.js"];
      for(const fn of ["readCounterStation","listCounterEnrollmentDays","requestCounterStation","changeCounterStationRole",
        "readStationCommand","updateStationCommand","readCounterConfig","heartbeatCounterStation","serverClock",
        "pushOperations","pullOperations","watchPreview","watchStationRelease","readStationSchedule"]){
        if(api?.type!=="chunk"||!api.exports.includes(fn))this.error("Missing station API export: "+fn);
      }
    },
  }],
  build:{rollupOptions:{preserveEntrySignatures:"strict",input:{counterManagement:"counter-app/counter-management/index.html",counterSync:"counter-app/src/counterSync.ts"},output:{entryFileNames:entry=>entry.name==="counterSync"?"people-counter/counter-sync.js":"counter-management/app-[hash].js"}}}
});
