import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { personFocus } from './counter-app/public/people-counter/torso.mjs';
import { decodePartMask, inferPartMask } from './counter-app/public/people-counter/torso-decoder.mjs';
import { verifyBodies } from './counter-app/public/people-counter/body-check.mjs';
import { LineTracker } from './counter-app/public/people-counter/tracker.mjs';
import { createVisionPipeline } from './counter-app/public/people-counter/vision.mjs';

const box = (originX, originY, width, height) => ({boundingBox:{originX, originY, width, height}});
test('shared focus retains all small people including edge boxes and keeps the input budget bounded', () => {
  for (const boxes of [[box(40,30,35,80)], [box(-5,150,50,85),box(700,160,47,90)]]) {
    const {crop,width,height} = personFocus(boxes,736,552);
    assert.ok(width <= crop.width && height <= crop.height);
    assert.ok((width - 0.5) * (height - 0.5) <= 288 * 216);
    assert.ok(width / crop.width > 288 / 736);
    for (const {boundingBox:b} of boxes) {
      assert.ok(crop.x <= Math.max(0,b.originX) && crop.y <= Math.max(0,b.originY));
      assert.ok(crop.x + crop.width >= Math.min(736,b.originX + b.width));
      assert.ok(crop.y + crop.height >= Math.min(552,b.originY + b.height));
    }
  }
  for (const boxes of [[], [box(0,0,120,355)], [box(15,20,30,60),box(NaN,20,10,40)], [box(20,20,2,3)]])
    assert.equal(personFocus(boxes,736,552), null);
});

test('a cropped body, leg chain and torso brightness are associated in the original detector frame', () => {
  const data = new Int8Array(10000).fill(-1), luma = new Uint8Array(10000).fill(240);
  for (let y=15;y<90;y++) for (let x=40;x<60;x++) {
    data[y*100+x] = y < 45 ? 12 : y < 65 ? 14 : y < 84 ? 18 : 22;
    if (y < 45) luma[y*100+x] = 38;
  }
  const parts = {width:100,height:100,data,luma,crop:{x:300,y:100,width:200,height:300}};
  const people = [{x:0.4,y:0.2,box:box(360,120,80,270).boundingBox}];
  const [p] = verifyBodies(people,parts,1000,1000,'legs').accepted;
  assert.ok(Math.abs(p.x-.4)<1e-8 && Math.abs(p.y-.19)<1e-8);
  assert.equal(p.luma,38);
  assert.ok(Math.abs(p.legs.bottom-.37)<1e-8);
  assert.ok(p.legs.chains[0][2].x > .39 && p.legs.chains[0][2].x < .41);
  assert.equal(p.box,people[0].box);
  data.fill(4);
  assert.equal(verifyBodies(people,parts,1000,1000).accepted.length,0);
});

test('part decoder uses bilinear logits, removes padding and keeps the zero boundary as background', () => {
  const heat = new Float32Array(4 * 24);
  for (const [i,id] of [12,13,14,22].entries()) heat[i*24+id] = 8;
  const raw = decodePartMask([1,-1,1,1],heat,2,2,3,3);
  assert.deepEqual([...raw.data],[12,-1,-1,12,12,-1,14,14,22]);
  const cropped = decodePartMask([1,-1,1,1],heat,2,2,3,1,0,1);
  assert.deepEqual([...cropped.data],[12,12,-1]);
  assert.throws(()=>decodePartMask([1],heat,1,1,1,1),/サイズ/);
});

test('model outputs are disposed even when reading a part tensor fails', async () => {
  let freed = 0;
  const tf = {tidy:fn=>fn(), pad3d:x=>x, image:{resizeBilinear:x=>x}};
  const grid = {shape:[2,2,1],dispose:()=>freed++,data:async()=>new Float32Array(4)};
  const model = {baseModel:{predict:()=>({segmentation:grid,
    partHeatmaps:{...grid,data:async()=>{throw Error('read error');}}})}};
  await assert.rejects(inferPartMask(tf,model,{shape:[16,16,3]}), /read error/);
  assert.equal(freed,2);
});

const point = (x,y=.45) => ({x,y,w:.075,h:.29,score:.85});
test('two or three close followers retain separate passage counts on both axes and in either direction', () => {
  for (const axis of ['x','y']) for (const direction of [1,-1]) for (const n of [2,3])
    for (const step of [.075,.11,.14]) for (const gap of [.08,.11]) for (const hide of [-1,2,3]) {
      const counts = [];
      const tracker = new LineTracker(e=>counts.push(e.trackId));
      tracker.configure({axis,direction,minHits:3});
      for(let i=0;i<=Math.ceil(.66/step);i++){
        const points=[];
        for(let j=0;j<n;j++){
          const s=.075+i*step+j*gap;
          if(s>1 || (j===1 && i===hide)) continue;
          const pos=direction===1?s:1-s;
          points.push(axis==='x'?point(pos):point(.45,pos));
        }
        tracker.update(i%2?points.reverse():points,110*i);
      }
      assert.equal(counts.length,n);
      assert.equal(new Set(counts).size,n);
    }
});

test('unverified boxes cannot create, move, confirm or indefinitely extend a crossing', () => {
  const counts=[];
  const tracker=new LineTracker(e=>counts.push(e));
  tracker.configure({minHits:3});
  tracker.update([],0,[point(.17)]);
  assert.equal(tracker.tracks.length,0);
  tracker.update([point(.27)],100);
  tracker.update([point(.42)],200);
  for(let i=3;i<=5;i++)tracker.update([],i*100,[point(.42+(i-2)*.1)]);
  const [tr]=tracker.tracks;
  assert.equal(tr.lastSeen,200);
  assert.equal(tr.hits,2);
  assert.equal(tr.x,.42);
  assert.equal(tr.pending,false);
  for(let i=6;i<=18;i++)tracker.update([],i*100,[point(.75)]);
  assert.equal(tracker.tracks.length,0);
  assert.equal(counts.length,0);
});

test('an interrupted tentative track cannot borrow a later visitor beyond B', () => {
  const counts=[], tracker=new LineTracker(e=>counts.push(e));
  tracker.configure({minHits:3});
  tracker.update([point(.27)],0);
  tracker.update([point(.44)],110);
  for(let i=2;i<8;i++) tracker.update([],110*i);
  tracker.update([point(.65)],880);
  assert.equal(counts.length,0);
  assert.equal(tracker.tracks[0].hits,1);
});

test('software WebGL uses CPU and a failed accelerated load retries with a fresh canvas', async () => {
  const saved = globalThis.document;
  try {
    for (const renderer of ['SwiftShader','Hardware']) {
      const options=[];
      globalThis.document={createElement:()=>({getContext:()=>({getExtension:()=>({}),getParameter:()=>renderer})})};
      const pipeline=await createVisionPipeline({
        resolveSDK:async()=>({FilesetResolver:{forVisionTasks:async()=>({})},ObjectDetector:{
          async createFromOptions(_,o){options.push(o);if(o.baseOptions.delegate==='GPU')throw Error('GPU');return {close(){}};}
        }}),
        resolveTorso:async()=>({close(){}}),
      });
      pipeline.close();
      assert.deepEqual(options.map(o=>o.baseOptions.delegate),renderer==='Hardware'?['GPU','CPU']:['CPU']);
      if(options.length===2)assert.notEqual(options[0].canvas,options[1].canvas);
    }
  } finally { if (saved===undefined) delete globalThis.document; else globalThis.document=saved; }
});

test('the offline shell pins the entire camera module graph', () => {
  const read=name=>readFileSync(new URL('./counter-app/public/people-counter/'+name,import.meta.url),'utf8');
  const shell=read('counter-offline.js').split('self.addEventListener')[0];
  for (const file of ['station-start.mjs','app.js','local-ui.mjs','ledger-ui.mjs','vision.mjs','torso.mjs','adaptive-ui.mjs','tracker.mjs','body-check.mjs'])
    for(const [,url] of read(file).matchAll(/["']\.\/([\w.-]+\.m?js\?v=\d+)["']/g))
      assert.ok(shell.includes("'"+url+"'"),file+' -> '+url);
});

test('a shape-only hint between verified observations can guide one track without adding hits', () => {
  const counts=[], tracker=new LineTracker(e=>counts.push(e));
  tracker.configure({minHits:3});
  tracker.update([point(.29)],0);
  tracker.update([point(.42)],100);
  tracker.update([],200,[point(.51)]);
  assert.equal(tracker.tracks[0].hint.x,.51);
  tracker.update([point(.63)],300);
  assert.deepEqual(counts.map(e=>e.trackId),[1]);
  assert.equal(tracker.tracks[0].hits,3);
  assert.equal(tracker.tracks[0].hint,null);
});

test('two different torso brightness levels disambiguate a close counterflow', () => {
  const tracker=new LineTracker();
  tracker.update([{...point(.42),luma:25},{...point(.56),luma:200}],100);
  const tracks=tracker.update([{...point(.48),luma:190},{...point(.50),luma:32}],200);
  assert.equal(tracks.length,2);
  assert.equal(tracks[0].x,.50);
  assert.equal(tracks[1].x,.48);
});
