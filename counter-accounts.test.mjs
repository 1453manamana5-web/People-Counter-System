import test from "node:test";
import assert from "node:assert/strict";
import {buildSync} from "esbuild";

const build=buildSync({entryPoints:["management-app/src/managerAccounts.ts"],bundle:true,write:false,format:"esm",platform:"node"});
const {activeManagers,managerAccounts,linkedAccountId}=await import("data:text/javascript;base64,"+Buffer.from(build.outputFiles[0].contents).toString("base64"));
function grant(id,changes={}){
  const data={enabled:true,role:"admin",name:"テスト",accountId:"base",...changes};
  return {id,get:key=>data[key]};
}
const accounts=(...docs)=>managerAccounts(activeManagers(docs));

test("three explicit admin grants share one profile while retaining individual UIDs",()=>{
  const docs=[grant("first",{name:"管理者"}),grant("base",{name:"共通名"}),grant("third")];
  for(const order of [docs,docs.slice().reverse()]){
    const groups=accounts(...order);
    assert.equal(groups.length,1);
    assert.equal(groups[0].name,"共通名");
    assert.equal(groups[0].accountId,"base");
    assert.deepEqual(groups[0].devices.map(d=>[d.uid,d.terminalId]),order.map(d=>[d.id,d.id]));
  }
});
test("names and coincident UIDs cannot link untagged admins or deputies",()=>{
  const groups=accounts(grant("base",{accountId:undefined}),grant("other"),grant("new",{role:"subAdmin"}),grant("fourth",{accountId:"separate"}));
  assert.deepEqual(groups.map(g=>g.accountId),[undefined,"base",undefined,"separate"]);
  assert.equal(groups[2].devices[0].role,"subAdmin");
});
test("retiring the original device leaves the remaining profile intact",()=>{
  const groups=accounts(grant("base",{enabled:false}),grant("other",{name:"管理者"}),grant("third"),grant("gone",{role:"transferred"}),grant("invalid",{enabled:"true"}));
  assert.equal(groups.length,1);
  assert.equal(groups[0].name,"テスト");
  assert.deepEqual(groups[0].devices.map(d=>d.uid),["other","third"]);
});
test("invalid account IDs leave devices independent",()=>{
  for(const id of [null,undefined,""," "," bad","path/id","*","x".repeat(129),123,{}]){
    assert.equal(linkedAccountId("admin",id),undefined);
    assert.equal(accounts(grant("a",{accountId:id}),grant("b",{accountId:id})).length,2);
  }
});
