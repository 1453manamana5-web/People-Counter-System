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

test('the approaching walker keeps the crossing when a stationary torso overlaps line A',()=>{
  // Subset of the same clip captured through a virtual camera at uneven
  // intervals. Milliseconds followed by the visible torso observations.
  const frames = [
    [5267,[0.676,0.381,0.042,0.134,0.597,169.547],[0.566,0.371,0.049,0.156,0.505,196.112],[0.516,0.369,0.039,0.152,0.482,47.835]],
    [5533,[0.652,0.368,0.048,0.125,0.596,199.583],[0.517,0.372,0.041,0.149,0.53,81.949]],
    [5767,[0.612,0.364,0.057,0.136,0.686,183.82],[0.569,0.381,0.054,0.149,0.545,188.032],[0.522,0.384,0.039,0.147,0.395,44.493]],
    [6000,[0.53,0.387,0.054,0.147,0.654,43.864],[0.591,0.365,0.042,0.158,0.571,117.417]],
    [6217,[0.551,0.381,0.069,0.185,0.57,181.581],[0.6,0.381,0.041,0.163,0.361,46.121]],
    [6466,[0.547,0.374,0.082,0.208,0.475,203.607],[0.601,0.393,0.039,0.136,0.449,71.8]],
    [6683,[0.611,0.402,0.052,0.145,0.715,63.649],[0.517,0.351,0.053,0.13,0.617,174.898]],
    [6933,[0.628,0.404,0.05,0.141,0.645,57.202],[0.491,0.342,0.039,0.127,0.469,227.403]],
    [7216,[0.463,0.341,0.046,0.12,0.679,215.753],[0.594,0.408,0.05,0.161,0.659,138.161]],
    [7466,[0.427,0.34,0.058,0.123,0.708,186.69]],
    [7700,[0.411,0.339,0.056,0.127,0.627,177.978]],
    [7966,[0.381,0.334,0.039,0.118,0.592,204.985]],
    [8200]
  ];
  const counts=[], tracker=new LineTracker(e=>counts.push(e.trackId));
  tracker.configure({...PROFILES.side,direction:-1});
  for (const [time,...points] of frames) {
    tracker.update(points.map(([x,y,w,h,score,luma])=>({x,y,w,h,score,luma})),time);
  }
  assert.deepEqual(counts,[1]);
});
