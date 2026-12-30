import {chromium} from 'playwright-core';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
const read=f=>readFileSync("management-app/src/"+f,"utf8");
const src=read('CounterManagerApp.tsx');
const bundle=await build({stdin:{contents:`import React,{useRef} from 'react';import {createRoot} from 'react-dom/client';
${src.slice(src.indexOf('function GlassNav('),src.indexOf('function useManager('))}
window.hits=[]; window.cancelled=0;
document.addEventListener('pointercancel',()=>window.cancelled++);
createRoot(document.querySelector('main')).render(<GlassNav local={window.n===2}>{Array.from({length:window.n},(_,i)=><button key={i} aria-current={i?undefined:"page"} onClick={()=>hits.push(i)}>tab{i}</button>)}</GlassNav>);`,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false});
const b=await chromium.launch({executablePath:"/usr/bin/google-chrome"});
try{
for(const [width,n] of [[390,5],[768,6],[1024,2]])for(const before of [true,false]){
const p=await b.newPage({hasTouch:true,isMobile:true,viewport:{width,height:760}});
const c=await p.context().newCDPSession(p);
const touch=(t,x,y)=>c.send('Input.dispatchTouchEvent',{type:'touch'+t,touchPoints:t==='End'?[]:[{x,y}]});
await p.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><main id="cm-content" style="height:3000px"></main>');
await p.evaluate(v=>window.n=v,n);
for(const f of ['counter-management.css','counter-workspace.css','luxnora/visual.css','festival.css','luxnora/chat.css']){
const css=read(f);await p.addStyleTag({content:before&&f==='festival.css'?css.replace('touch-action:pinch-zoom;', 'touch-action:pan-y pinch-zoom;'):css})}
await p.addScriptTag({content:bundle.outputFiles[0].text});
await p.waitForSelector('nav button');
const [x,y,z]=await p.evaluate(()=>{let nav=document.querySelector('nav'),a=nav.firstElementChild.getBoundingClientRect(),b=nav.lastElementChild.getBoundingClientRect();return [a.x+a.width/2,a.y+a.height/2,b.x+b.width/2]});
p.on('console',m=>console.log('NAVTEST',m.text()));
await p.evaluate(()=>{for(const k of ['pointerdown','pointerup','click','pointercancel'])document.addEventListener(k,e=>console.log(k,e.target.outerHTML.slice(0,90),e.clientX,e.clientY,e.detail),true)});
console.log('NAVTEST xy',x,y,z,await p.evaluate(()=>[innerWidth,visualViewport.scale]));
await touch('Start',x,y);await p.waitForTimeout(85);await touch('End');await p.waitForTimeout(400);
console.log('NAVTEST initial',await p.evaluate(()=>hits));assert.deepEqual(await p.evaluate(()=>hits),[0]);await p.evaluate(()=>hits.length=0);
await touch('Start',x,y);
for(let i=1;i<=10;i++)await touch('Move',x+(z-x)*i*i/100,y-Math.min(65,12*i));
await touch('End');await p.waitForTimeout(120);
const result=await p.evaluate(()=>[cancelled,scrollY,hits,document.querySelector('nav').dataset.dragging||false]);
console.log('NAVTEST',width,n,before,result);
if(!before){
assert.deepEqual(result,[0,0,[n-1],false]);
await p.waitForTimeout(500);
await touch('Start',x,y);await p.waitForTimeout(90);await touch('End');
await p.waitForTimeout(400);
console.log('NAVTEST tap',await p.evaluate(()=>hits));assert.deepEqual(await p.evaluate(()=>hits),[n-1,0]);

await touch('Start',z,y);await touch('Move',z,y-75);await touch('End');await p.waitForTimeout(200);
assert.deepEqual(await p.evaluate(()=>hits),[n-1,0]);
await touch('Start',100,450);await touch('Move',100,350);await touch('Move',100,250);await touch('End');await p.waitForTimeout(120);
assert.ok(await p.evaluate(()=>scrollY>0));
}
await p.close();
}
}finally{await b.close()}