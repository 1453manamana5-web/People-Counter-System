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
let total=0;
for(const url of ["https://raw.githubusercontent.com/ultralytics/ultralytics/main/ultralytics/assets/bus.jpg","https://raw.githubusercontent.com/ultralytics/ultralytics/main/ultralytics/assets/zidane.jpg","https://storage.googleapis.com/mediapipe-assets/pose.jpg"]){
const pic=new Image();pic.crossOrigin="anonymous";pic.src=url;
try{await pic.decode()}catch{console.log("no sample",url);continue}
const c=document.createElement("canvas");c.width=736;c.height=Math.round(736*pic.height/pic.width);
c.getContext("2d").drawImage(pic,0,0,c.width,c.height);
const r=await model.detectForVideo(c,performance.now()),ds=peopleFromResult(r.objects,c.width,c.height);
const {accepted}=verifyBodies(ds,r.parts,c.width,c.height,"torso");
if(url.endsWith("pose.jpg")){
const {LineTracker}=await import("./tracker.mjs");
const frames=[];
const ctx=c.getContext("2d");
let width=288;
for(let k=-5;k<=5;k++){
 ctx.fillStyle="#bbb";ctx.fillRect(0,0,c.width,c.height);
 ctx.drawImage(pic,Math.round(c.width*k*.05),0,c.width,c.height);
 const r=await model.detectForVideo(c,performance.now(),width);
 const cand=peopleFromResult(r.objects,c.width,c.height);
 const ok=verifyBodies(cand,r.parts,c.width,c.height,"torso").accepted;
 width=!cand.length?288:ok.length?width:width===288?320:288;
 frames.push(ok);
}
console.log("motion",JSON.stringify(frames.map(f=>f.map(o=>Math.round(o.x*100)))));
for(const direction of [1,-1])for(const travel of [1,-1]){
let count=0;
const line=new LineTracker(()=>count++);
line.configure({axis:"x",direction,minHits:3,minMeanScore:.34});
(travel===1?frames:frames.slice().reverse()).forEach((a,i)=>line.update(a,i*180));
console.log("motion count",direction,travel,count);
if(count!==Number(direction===travel))throw Error("direction count");
}
}
total+=accepted.length;console.log("sample",url,ds.length,accepted.length,JSON.stringify(ds.map(d=>[d.score.toFixed(2),Math.round(d.w*100),Math.round(d.h*100)])));
}
model.close();if(total<5)throw Error("missed torso regression: "+total);
});
}finally{await b.close();server.close()}