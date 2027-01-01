import test from 'node:test';
import assert from 'node:assert/strict';
import { LineTracker } from './counter-app/public/people-counter/tracker.mjs';
import { verifyBodies } from './counter-app/public/people-counter/body-check.mjs';

const frameSize = 1000;
const maskSize = 100;
const touchingPeople = [[40, 33, 10, 27], [51, 36, 10, 27], [49, 46, 3, 2]];
const detection = (id, x, y = .46) => ({id, x, y, score: .92,
  box: {originX: (x - .09) * frameSize, originY: (y - .18) * frameSize, width: 180, height: 580}});
const pair = () => [detection('left', .45), detection('right', .56, .48)];
function mask(rectangles) {
  const data = new Int32Array(maskSize * maskSize).fill(-1);
  for (const [x, y, w, h] of rectangles) {
    for (let row = y; row < y + h; row++) data.fill(12, row * maskSize + x, row * maskSize + x + w);
  }
  return {width: maskSize, height: maskSize, data};
}
const verify = (detections, parts, separate = true) => verifyBodies(detections, parts, frameSize, frameSize, 'torso', separate);
const confirmed = result => result.accepted.map(d => d.id).sort();

test('an unsupported distant detection does not prevent a touching pair from recovering', () => {
  const detections = [detection('unverified', .14), ...pair(), detection('alone', .82)];
  const parts = mask([...touchingPeople, [78, 34, 8, 30]]);
  const baseline = verify(detections, parts, false);
  const result = verify(detections, parts);
  assert.equal(baseline.accepted.length, 2);
  assert.deepEqual(confirmed(result), ['alone', 'left', 'right']);
  assert.deepEqual(result.accepted.find(d => d.id === 'alone'), baseline.accepted.find(d => d.id === 'alone'));
  assert.equal(result.annotated[0].bodyVerified, false);
  assert.equal(result.annotated.length, detections.length);
});

test('a near-duplicate still counts once without suppressing an independent overlapping group', () => {
  const detections = [detection('duplicate', .81), ...pair(), detection('other', .82)];
  const parts = mask([...touchingPeople, [78, 34, 8, 30]]);
  for (const order of [detections, detections.slice().reverse()]) {
    const result = verify(order, parts);
    assert.equal(result.accepted.length, 3);
    const ids = confirmed(result);
    assert.ok(ids.includes('left') && ids.includes('right'));
    assert.notEqual(ids.includes('duplicate'), ids.includes('other'));
  }
});

test('an unsupported box inside an overlapping group leaves that group on its original associations', () => {
  const detections = [...pair(), detection('unverified', .69)];
  const parts = mask(touchingPeople);
  const baseline = verify(detections, parts, false);
  assert.equal(baseline.accepted.length, 1);
  assert.deepEqual(verify(detections, parts), baseline);
});

test('one broad box cannot steal the only torso available to a narrower neighbour', () => {
  const broad = {id:'broad',x:.50,y:.44,box:{originX:335,originY:200,width:330,height:600}};
  const narrow = {id:'narrow',x:.43,y:.44,box:{originX:325,originY:200,width:210,height:600}};
  const parts = mask([[46,33,6,22],[57,33,6,22]]);
  for (const detections of [[broad,narrow],[narrow,broad]]) {
    const result = verify(detections,parts);
    assert.deepEqual(confirmed(result),['broad','narrow']);
    assert.equal(result.accepted.find(p=>p.id==='narrow').x,.49);
    assert.equal(result.accepted.find(p=>p.id==='broad').x,.60);
  }
});

function addLeg(parts, x) {
  for (let y = 60; y < 85; y++) {
    const offset = y * parts.width + x;
    parts.data.fill(y < 71 ? 14 : y < 81 ? 18 : 22, offset, offset + 4);
  }
}

test('two touching bodies in leg mode require two independent intact leg chains', () => {
  for (const detections of [pair(),pair().reverse()]) {
    const parts = mask(touchingPeople);
    const check = () => verifyBodies(detections,parts,frameSize,frameSize,'legs').accepted;
    assert.equal(check().length,0);
    addLeg(parts,41);
    assert.ok(check().length <= 1);
    addLeg(parts,56);
    const both = check();
    assert.equal(both.length,2);
    assert.ok(both.every(person => person.legVerified));
    assert.notEqual(both[0].legs,both[1].legs);
    // A single connected leg component must not turn into two on a mask split.
    parts.data.fill(14,64 * maskSize + 42,64 * maskSize + 58);
    assert.ok(check().length <= 1);
  }
});

test('exclusive torso evidence is projected into frame space even in a cropped crowd', () => {
  const parts = {...mask(touchingPeople),crop:{x:280,y:200,width:400,height:300}};
  const detections = pair().map(({x,y,box:b,...rest}) => ({...rest,x:.28+.4*x,y:.2+.3*y,
    box:{originX:280+.4*b.originX,originY:200+.3*b.originY,width:.4*b.width,height:.3*b.height}}));
  const result = verify(detections,parts);
  assert.deepEqual(confirmed(result),['left','right']);
  const [left,right] = result.accepted;
  assert.ok(left.x < .47 && left.x > .43 && right.x > .49 && right.x < .54);
  assert.ok(left.y > .29 && left.y < .39);
});

test('connected shoulders still allow two complete passages in both body modes', () => {
  for (const mode of ['torso','legs']) {
    const events = [], tracker = new LineTracker(event => events.push(event));
    tracker.configure({minHits:3});
    for (const [i,dx] of [-24,-13,-4,6,15,25,29].entries()) {
      const parts = mask(touchingPeople.map(([x,...rest]) => [x+dx,...rest]));
      addLeg(parts,41+dx);
      addLeg(parts,56+dx);
      const people = pair().map(({id,x,y})=>detection(id,x+dx/100,y));
      const checked = verifyBodies(i%2 ? people.reverse() : people,parts,1000,1000,mode);
      assert.equal(checked.accepted.length,2);
      tracker.update(checked.accepted,i*150);
    }
    assert.equal(events.length,2);
    assert.equal(new Set(events.map(e=>e.trackId)).size,2);
  }
});

test('global matching agrees with exhaustive search for small, partially hidden groups', async () => {
  const { associate } = await import('./counter-app/public/people-counter/assignment.mjs');
  const skip = 5;
  // All 2×3 costs, with forbidden pairs, ties, and matches worse than skipping.
  // Transposing checks that more detections than targets works too.
  for (const [rows,cols] of [[2,3],[3,2]]) {
    for (let seed = 0; seed < 4**6; seed++) {
      const costs = Array.from({length:rows},(_,r)=>Array.from({length:cols},(_,c)=>
        [0,3,6,Infinity][(seed >> (2*(r*cols+c))) & 3]));
      const minimum = (r,used) => {
        if (r === rows) return 0;
        let best = skip + minimum(r+1,used);
        for (let c = 0; c < cols; c++) {
          if (!(used & (1<<c))) best = Math.min(best,costs[r][c]+minimum(r+1,used | (1<<c)));
        }
        return best;
      };
      const {assignments,matched} = associate(costs,cols,skip);
      assert.equal(assignments.size,matched.size);
      let actual = (rows - matched.size) * skip;
      for (const [c,r] of assignments) {
        assert.ok(matched.has(r));
        actual += costs[r][c];
      }
      assert.equal(actual,minimum(0,0));
    }
  }
});
