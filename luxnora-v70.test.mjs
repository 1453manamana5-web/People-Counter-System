import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const {outputFiles:[bundle]}=await build({entryPoints:["management-app/src/luxnora/composition.ts"],bundle:true,write:false,format:"esm"});
const {composeRead}=await import("data:text/javascript;base64,"+Buffer.from(bundle.contents).toString("base64"));
test("read candidates compose a scoped count with occupancy",()=>{
 const request=composeRead("出口の端末内に残っている記録数を教えて。それから現在中に何人いる？");
 assert.deepEqual(request.plans.map(p=>[p.intent,p.deliverable,p.role]),[
  ["stations","pending-records","out"],["occupancy",undefined,undefined],
 ]);
 assert.equal(request.constraints.readOnly,true);
});
test("learned composition defers when conditions or writes must be interpreted",()=>{
 for(const text of ["出口の未同期は何件？ そして閉場して","午後の未同期件数を確認して","あとで開場して","未同期がなければ人数を教えて"])
  assert.equal(composeRead(text),undefined);
});
