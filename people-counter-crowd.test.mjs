import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {LineTracker} from './counter-app/public/people-counter/tracker.mjs';
import {PROFILES} from './counter-app/public/people-counter/detection.mjs';
import {personFocus} from './counter-app/public/people-counter/torso.mjs';

// Numeric observations only, from OpenCV samples/data/vtest.avi (4.x),
// frames 121–210 at 10 fps, scaled to 736×552, side profile, torso mode.
// Each row is normalized x, y, width, height, score, mean torso brightness.
// Null brightness denotes a detector box without verified torso pixels.
// Two right-to-left pedestrians disappear briefly behind a sign and other
// pedestrians. Both must cross x=.60 then x=.40, in that order, once each.
const observations = JSON.parse(readFileSync(new URL('./tests/fixtures/reception-crowd-pair.json',import.meta.url)));
function replay({stride,offset,axis='x',mirror=false,reverse=false}) {
  const counts = [], tracker = new LineTracker(event => counts.push(event));
  const direction = (mirror ? 1 : -1) * (reverse ? -1 : 1);
  tracker.configure({...PROFILES.side,axis,direction});
  const initial = [new Set(),new Set()];
  for (let i = offset; i < observations.length; i += stride) {
    const time = (121+i)*100;
    const points = [], hints = [];
    for (const [x,y,w,h,score,luma] of observations[i]) {
      const along = mirror ? 1-x : x;
      const p = {w,h,score,luma, [axis]:along, [axis==='x'?'y':'x']:y};
      if (luma === null) hints.push(p);
      else points.push(p);
    }
    if (i%2) points.reverse();
    const tracks = tracker.update(points,time,hints);
    // Identify each path while the walkers are still visually separated.
    if (i+121 >= 140 && i+121 <= 149) {
      for (const t of tracks) {
        if (t.lastSeen !== time) continue;
        const x = mirror ? 1-t[axis] : t[axis], y = t[axis==='x'?'y':'x'];
        if (x > .60 && x < .78 && y > .32 && y < .43 && t.observation.luma > 150) initial[0].add(t.id);
        if (x > .73 && y > .40 && y < .50 && t.observation.luma < 115) initial[1].add(t.id);
      }
    }
  }
  if (reverse) return assert.equal(counts.length,0);
  assert.equal(counts.length,2);
  assert.notEqual(counts[0].trackId,counts[1].trackId);
  counts.forEach(({trackId,at},i) => {
    assert.ok(initial[i].has(trackId), 'the measured approach must belong to the same track as the crossing');
    assert.ok(Math.abs(at/100 - [170,190][i])<=10,'count within one second of the observed crossing');
  });
}
for (let stride=1;stride<=5;stride++) {
  test('crowd replay keeps distinct approaches at '+(100*stride)+'ms sampling, every start offset',()=>{
    for (let offset=0;offset<stride;offset++) {
      replay({stride,offset});
      replay({stride,offset,reverse:true});
      replay({stride,offset,mirror:true,axis:'y'});
    }
  });
}

test('short predicted motion without a verified body cannot finish a crowd passage',()=>{
  const counts=[], tracker=new LineTracker(e=>counts.push(e));
  const person=x=>({x,y:.45,w:.055,h:.16,score:.92});
  tracker.configure(PROFILES.side);
  for (let i=0;i<6;i++) tracker.update([person(.22+i*.055)],i*160);
  for (let i=6;i<25;i++) tracker.update([],i*160,[person(Math.min(.95,.22+i*.055))]);
  assert.equal(tracker.tracks.length,0);
  assert.equal(counts.length,0);
});

test('a stalled camera invalidates even a well-supported moving track',()=>{
  const counts=[], tracker=new LineTracker(e=>counts.push(e));
  const person=x=>({x,y:.45,w:.055,h:.16,score:.92});
  tracker.configure(PROFILES.side);
  for (let i=0;i<7;i++) tracker.update([person(.26+i*.025)],i*100);
  tracker.update([],700,[person(.435)]);
  const [fresh] = tracker.update([person(.71)],1800);
  assert.equal(fresh.hits,1);
  assert.equal(counts.length,0);
});

test('distant crowds use one bounded stride-aligned mask and keep the alternate retry scale',()=>{
  const boxes=[5,310,685].map(originX=>({boundingBox:{originX,originY:160,width:45,height:82}}));
  const view=personFocus(boxes,736,552);
  assert.equal(view.crop.x,0);
  assert.equal(view.crop.width,736);
  assert.ok(view.width<=609 && view.height<=385);
  assert.ok((view.width-8)*(view.height-8)<=352**2*.75);
  assert.equal((view.width-1)%16,0);
  assert.notEqual(view.width,personFocus(boxes,736,552,320).width);
  assert.equal(personFocus([...boxes,null],736,552),null);
});
