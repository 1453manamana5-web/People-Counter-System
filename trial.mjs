import {chromium} from "playwright-core";
import {createServer} from "node:http";
import {readFileSync} from "node:fs";
const server=createServer((req,res)=>{
const name=req.url.split("?")[0].slice(1);
if(!/^[\w.-]+\.mjs$/.test(name)){res.end("<html></html>");return}
res.setHeader("Content-Type","text/javascript");
res.end(readFileSync("counter-app/public/people-counter/"+name));
});
server.listen(8098,"127.0.0.1");
const b=await chromium.launch({executablePath:"/usr/bin/google-chrome",args:["--enable-unsafe-swiftshader"]});
try{
const page=await b.newPage();
page.on("console",m=>console.log("MODEL",m.text().slice(0,240)));
page.on("requestfailed",r=>console.log("MODEL failed",r.url()));
await page.goto("http://127.0.0.1:8098");
await page.evaluate(async()=>{
const {createVisionPipeline}=await import("./vision.mjs");
const {peopleFromResult}=await import("./detection.mjs");
const {verifyBodies}=await import("./body-check.mjs");
const model=await createVisionPipeline({onProgress:console.log});
const bp=globalThis["body-pix"];
const heavy=await bp.load({architecture:"MobileNetV1",outputStride:16,multiplier:0.75,quantBytes:2});
const tf=globalThis.tf;
for(const url of ["https://raw.githubusercontent.com/ultralytics/ultralytics/main/ultralytics/assets/bus.jpg","https://raw.githubusercontent.com/ultralytics/ultralytics/main/ultralytics/assets/zidane.jpg","https://storage.googleapis.com/mediapipe-assets/pose.jpg"]){
const pic=new Image();pic.crossOrigin="anonymous";pic.src=url;
try{await pic.decode()}catch{console.log("no sample",url);continue}
const c=document.createElement("canvas");c.width=736;c.height=Math.round(736*pic.height/pic.width);
c.getContext("2d").drawImage(pic,0,0,c.width,c.height);
const r=await model.detectForVideo(c,performance.now()),ds=peopleFromResult(r.objects,c.width,c.height);
for(const k of [0,1,2,3,4,5,6,7,8]){
const mask=k===0?r.parts:await (await import("./decode"+k+".mjs")).inferPartMask(tf,bp,heavy,c);
const exclusive=ds.map((d,i)=>{
const copy=mask.data.slice(),boxes=ds.map(({box:b})=>[b.originX/c.width,b.originY/c.height,(b.originX+b.width)/c.width,(b.originY+b.height)/c.height]);
for(let j=0;j<copy.length;j++){
const x=(j%mask.width+.5)/mask.width,y=(Math.floor(j/mask.width)+.5)/mask.height;
const inside=([a,b,c,d])=>x>=a&&x<=c&&y>=b&&y<=d;
if(!inside(boxes[i])||boxes.some((b,j)=>j!==i&&inside(b)))copy[j]=-1;
}
return verifyBodies([d],{...mask,data:copy},c.width,c.height,"torso").accepted.length;
});
const regs=(await import("./probe.mjs")).torsoRegions(mask);
console.log("details",k,exclusive.join(""),verifyBodies(ds,mask,c.width,c.height,"torso").accepted.length,mask.width,mask.height,mask.data.filter(v=>v===12||v===13).length,JSON.stringify(regs.map(b=>[b.x,b.y,b.width,b.height].map(v=>Math.round(v*100)))));
}
const {accepted}=verifyBodies(ds,r.parts,c.width,c.height,"torso");
console.log("sample",url,ds.length,accepted.length,JSON.stringify(ds.map(d=>[d.score.toFixed(2),Math.round(d.w*100),Math.round(d.h*100)])));
}
model.close();
});
}finally{await b.close();server.close()}