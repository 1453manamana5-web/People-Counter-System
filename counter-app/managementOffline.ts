import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import type {Plugin} from "vite";

export function managementOffline():Plugin {
  return {
    name:"management-offline",
    apply:"build",
    generateBundle: {
      order:"post",
      handler(_,bundle) {
        const shell="counter-management/index.html";
        const files=Object.keys(bundle).filter(path=>path===shell||path==="people-counter/counter-sync.js"||path.startsWith("assets/")||path.startsWith("counter-management/app-"));
        if(!files.includes(shell))this.error("Management offline shell is missing");
        const source=readFileSync(new URL("./management-worker.js",import.meta.url),"utf8");
        const digest=createHash("sha256").update(source).update(files.sort().join("\n"));
        for(const file of files){
          const output=bundle[file];
          digest.update(output.type==="asset"?output.source:output.code);
        }
        const version=digest.digest("hex").slice(0,16);
        const index=bundle[shell];
        if(index.type!=="asset"||typeof index.source!=="string")throw Error("Missing manager HTML");
        index.source=index.source.replace("</head>",`<meta name="pcs-release" content="${version}"></head>`);
        this.emitFile({type:"asset",fileName:"counter-management/offline.js",source:
          `const version=${JSON.stringify(version)}, files=${JSON.stringify(files)};\n${source}`});
      },
    },
  };
}
