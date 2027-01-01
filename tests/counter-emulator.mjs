import * as stationLedger from "../counter-app/public/people-counter/ledger.mjs";
import {readFileSync} from "node:fs";
import ts from "typescript";
import * as firestore from "firebase/firestore";

// Run the real TypeScript business modules against the local Firestore emulator.
// Only their Firebase initialization is replaced: no production Firebase connection.
function load(path,imports={}){
 const source=readFileSync(new URL("../"+path,import.meta.url),"utf8");
 const output=ts.transpileModule(source,{fileName:path,compilerOptions:{jsx:ts.JsxEmit.React,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exports={};
 new Function("exports","require",output)(exports,key=>{
  if(key==="../public/people-counter/ledger.mjs")return stationLedger;
  if(key==="firebase/firestore")return firestore;
  if(Object.hasOwn(imports,key))return imports[key];
  throw Error("Unexpected integration import: "+key);
 });
 return exports;
}
const adapter=(db,uid)=>({getFirebaseDb:()=>db,getFirebaseUid:async()=>uid,ensureFirebaseAuth:async()=>({currentUser:{uid}})});
const dbFor=(env,uid)=>env.authenticatedContext(uid,{firebase:{sign_in_provider:"anonymous"}}).firestore();

function takeSnapshot(subscribe, matches){
 return new Promise((resolve,reject)=>{
  let stop=()=>{};
  const timer=setTimeout(()=>{stop();reject(Error("Timed out waiting for approval snapshot"));},15000);
  stop=subscribe(value=>{
   if(matches(value)){clearTimeout(timer);stop();resolve(value);}
  },()=>{});
 });
}

export {load,adapter,dbFor,takeSnapshot};
