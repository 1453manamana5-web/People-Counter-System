import { associate } from './assignment.mjs?v=1';

// Coordinates are fractions of the frame. Velocities use fractions per ms.
const MIN_TRAVEL_SPEED = 0.04 / 1000;
const distant = height => height > 0 && height < 0.25;

// A small torso can move several pixels as masks merge and separate. Use
// an alpha-beta filter only for association. Lines always use measured x/y.
function updateMotion(track, point, dt) {
  const small = distant(point.h);
  const alpha = !small || track.hits <= 2 ? 1 : 0.4;
  const beta = !small ? 0.65 : track.hits <= 2 ? 0.8 : 0.12;
  const dx = point.x - (track.px + track.vx * dt);
  const dy = point.y - (track.py + track.vy * dt);
  track.px = point.x - (1 - alpha) * dx;
  track.py = point.y - (1 - alpha) * dy;
  track.vx += beta * dx / dt;
  track.vy += beta * dy / dt;
}

function predict(track, now, interval) {
  const horizon = Math.min(now - track.lastSeen, Math.max(2000, interval * 1.5));
  const predicted = { x: track.px + track.vx * horizon, y: track.py + track.vy * horizon };
  if (track.hint) {
    // A weak box can be the other visitor in a merge. Give established
    // trajectories priority, especially when their headings are opposed.
    const ahead = now - track.hint.lastSeen;
    const mix = track.hits >= 3 ? 0.25 : 0.75;
    predicted.x += mix * (track.hint.x + track.vx * ahead - predicted.x);
    predicted.y += mix * (track.hint.y + track.vy * ahead - predicted.y);
  }
  return predicted;
}

/** Two-line, short-lived tracking. No face recognition or persistent identity. */
export class LineTracker {
  constructor(onCount = () => {}) {
    this.onCount = onCount;
    this.configure();
  }

  configure({ axis = 'x', direction = 1, first = 0.40, second = 0.60,
    minHits = 2, minMeanScore = 0.45 } = {}) {
    if (!['x', 'y'].includes(axis) || ![1, -1].includes(direction) ||
      ![first, second, minHits, minMeanScore].every(Number.isFinite) ||
      first < 0.10 || second > 0.90 || second - first < 0.10 - 1e-9 ||
      minHits < 2 || minMeanScore < 0 || minMeanScore > 1) {
      throw new Error('計測ラインの設定が不正です。');
    }
    Object.assign(this, { axis, direction, first, second, minHits, minMeanScore });
    this.reset();
  }

  reset() { this.tracks = []; this.nextId = 1; this.lastUpdate = null; this.frameInterval = null; }

  position(point) {
    const value = point[this.axis];
    return this.direction === 1 ? value : 1 - value;
  }

  update(points, timeMs, unverified = []) {
    const now = Number.isFinite(timeMs) ? timeMs : Date.now();
    // Repeated or out-of-order timestamps are not independent observations.
    // Never allow them to advance a crossing or update its velocity.
    if (this.lastUpdate !== null && now <= this.lastUpdate) return this.tracks;
    points = points.filter(p => Number.isFinite(p.x) && Number.isFinite(p.y));
    // After a long interruption, do not join a new visitor to an old track.
    const maxGap = this.frameInterval === null ? 1250 : Math.min(3000, Math.max(1000, this.frameInterval * 2.1));
    // A camera stall invalidates all tracks. During continuous capture a
    // moving visitor may instead be hidden behind another one for two frames.
    const interval = this.frameInterval || 0;
    const recent = this.tracks.filter(t => {
      const gap = now - t.lastSeen;
      if (now - this.lastUpdate > maxGap || gap < 0) return false;
      if (t.hits < 5 && t.emptyFrames >= 3 && gap >= 500) return false;
      const speed = Math.abs(this.axis === 'x' ? t.vx : t.vy);
      const established = t.hits >= 3 && t.continuousEvidence && t.emptyFrames < 3;
      const moving = established && speed >= MIN_TRAVEL_SPEED;
      const supported = established && t.hint && (moving || now - t.hint.lastSeen <= interval * 2.1);
      // All deadlines start at the last verified torso, never at a hint.
      return gap <= Math.max(maxGap, t.hits >= 5 ? 1400 : 0, supported ? 2100 : 0,
        moving ? Math.min(1800, interval * 3.2) : 0);
    });
    if (this.lastUpdate !== null) {
      const elapsed = now - this.lastUpdate;
      if (elapsed > 0 && elapsed <= 1500) this.frameInterval = this.frameInterval === null
        ? elapsed : this.frameInterval * 0.5 + elapsed * 0.5;
    }
    this.lastUpdate = now;
    // All detections compete for a single track each. A weak detection may
    // preserve the predicted lane, but can never create a track or a count.
    const observations = points.concat(unverified.filter(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
    const costs = observations.map(() => new Float64Array(recent.length).fill(Infinity));
    recent.forEach((track, ti) => {
      const dt = now - track.lastSeen;
      const predicted = predict(track, now, this.frameInterval || 0);
      const speed = this.axis === 'x' ? track.vx : track.vy;
      observations.forEach((point, pi) => {
        const weak = pi >= points.length;
        const predictedDistance = Math.hypot(predicted.x - point.x, predicted.y - point.y);
        const rawDistance = Math.hypot(track.x - point.x, track.y - point.y);
        // Only established, still-predictable tracks can bridge an occlusion.
        if ((dt > maxGap || (track.emptyFrames >= 3 && dt >= 500)) && predictedDistance > 0.07) return;
        if (track.counted && this.position(point) < this.first) return;
        const along = Math.abs(point[this.axis] - track[this.axis]);
        const across = Math.abs(point[this.axis === 'x' ? 'y' : 'x'] - track[this.axis === 'x' ? 'y' : 'x']);
        // A wider gate only along the selected walking direction. Keep separate
        // lanes and similarly-sized neighbouring people from stealing a track.
        const allowance = Math.min(0.42, 0.22 + dt / 1800);
        const crossAllowance = Math.min(0.18, 0.09 + dt / 10000);
        // Distant people move fewer frame pixels per step. Avoid jumping
        // between two small bodies on opposite sides of an obstruction.
        const stature = Math.max(track.h || 0, point.h || 0);
        const stepLimit = Math.min(0.14, 0.55 * stature + dt * 0.00032);
        if (distant(stature) && Math.min(rawDistance, predictedDistance) > stepLimit) return;
        const sizeRatio = track.w && point.w ? Math.max(track.w / point.w, point.w / track.w) : 1;
        if (across > crossAllowance || sizeRatio > 3 ||
          (predictedDistance > allowance && along > allowance) || rawDistance > 0.55) return;
        // A convex motion cost favors two plausible steps over a stationary
        // match and an implausible leap when a queue advances by one place.
        const heightRatio = track.h && point.h ? Math.max(track.h / point.h, point.h / track.h) : 1;
        if (weak && (heightRatio > 1.65 || predictedDistance > Math.min(0.12, Math.max(0.05, stature * 0.5)))) return;
        // A large brightness change plus a positional jump suggests a
        // different torso. Brightness by itself never creates a detection.
        const contrast = Number.isFinite(point.luma) && Number.isFinite(track.luma)
          ? Math.abs(point.luma - track.luma) : 0;
        if (contrast > 100 && predictedDistance > 0.04) return;
        const distance = predictedDistance * 0.95 + rawDistance * 0.05;
        // Penalize an abrupt reversal when a continuing path is available.
        // The tolerance ignores small mask jitter and still allows U-turns.
        const change = (point[this.axis] - track[this.axis]) * Math.sign(speed);
        const backwards = distant(stature) && track.hits >= 3 && Math.abs(speed) > MIN_TRAVEL_SPEED
          ? Math.max(0, -change - 0.006) : 0;
        const brightness = Math.min(0.025, Math.max(0, contrast - 25) * 0.0005);
        // Between lines a new, nearly stationary mask can sit directly on
        // the predicted path. Prefer consistent torso brightness when the
        // alternative is a strong change, without rejecting a lone walker.
        const crossing = track.armedAt !== null && distant(stature) && contrast > 80 ? 0.06 : 0;
        costs[pi][ti] = distance + 2 * distance ** 2 + backwards * 2 + across * 0.25 + brightness + crossing +
          Math.log(sizeRatio) * 0.01 + Math.log(heightRatio) * 0.035 + track.emptyFrames * 0.002 + (weak ? 0.035 : 0);
      });
    });
    const { assignments, matched } = associate(costs, recent.length, 0.72);
    for (const [ti, pi] of assignments) {
      const track = recent[ti], point = observations[pi];
      track.emptyFrames = 0;
      if (pi >= points.length) {
        // This position is for the next association only. Keep the last
        // verified coordinates, velocity, hits and crossing state intact.
        track.hint = { x: point.x, y: point.y, lastSeen: now };
        track.streak = 0;
        continue;
      }
      track.hint = null;
      if (Number.isFinite(point.luma)) track.luma = Number.isFinite(track.luma)
        ? track.luma * 0.65 + point.luma * 0.35 : point.luma;
      const previous = this.position(track), current = this.position(point);
      const dt = Math.max(1, now - track.lastSeen);
      track.hits++;
      track.streak = (track.streak || 0) + 1;
      if (track.streak >= 2) track.continuousEvidence = true;
      track.scoreSum += point.score ?? 1;
      const verified = track.hits >= this.minHits && track.continuousEvidence &&
        track.scoreSum / track.hits >= this.minMeanScore;
      // Reverse confirmation is only a transient diagnostic on this track.
      if (!track.reverseSeen) {
        if (previous > this.second && current <= this.second) track.reverseArmedAt = now;
        if (current > this.second + 0.035 ||
          (track.reverseArmedAt !== null && now - track.reverseArmedAt > 12000)) {
          track.reverseArmedAt = null; track.reversePending = false;
        }
        if (track.reverseArmedAt !== null && previous > this.first && current <= this.first) track.reversePending = true;
        if (track.reversePending && current <= this.first && verified) {
          track.reverseSeen = true; track.reverseArmedAt = null; track.reversePending = false;
        }
      }
      if (!track.counted) {
        if (previous < this.first && current >= this.first) track.armedAt = now;
        if (current < this.first - 0.035) { track.armedAt = null; track.pending = false; }
        if (track.armedAt !== null && now - track.armedAt > 12000) {
          track.armedAt = null; track.pending = false;
        }
        if (track.armedAt !== null && previous < this.second && current >= this.second) track.pending = true;
        // A fast crossing may reach B on its second observation. Confirm on a
        // subsequent frame without losing the completed crossing or counting twice.
        if (track.pending && current >= this.second && verified) {
          track.counted = true; track.armedAt = null; track.pending = false;
          this.onCount({ trackId: track.id, at: now, confidence: track.scoreSum / track.hits });
        }
      }
      updateMotion(track, point, dt);
      Object.assign(track, { x: point.x, y: point.y, w: point.w || 0, h: point.h || 0, lastSeen: now, observation: point });
      track.trail.push({x: point.x, y: point.y});
      if (track.trail.length > 10) track.trail.shift();
    }
    recent.forEach((track, ti) => { if (!assignments.has(ti)) { track.streak = 0; track.emptyFrames++; } });
    points.forEach((point, pi) => {
      if (matched.has(pi)) return;
      recent.push({ id: this.nextId++, x: point.x, y: point.y, w: point.w || 0, h: point.h || 0,
        px: point.x, py: point.y, vx: 0, vy: 0, luma: point.luma, hits: 1, streak: 1,
        hint: null, emptyFrames: 0, scoreSum: point.score ?? 1, lastSeen: now,
        observation: point, trail: [{x: point.x, y: point.y}], continuousEvidence: false,
        counted: false, armedAt: null, pending: false,
        reverseSeen: false, reverseArmedAt: null, reversePending: false });
    });
    this.tracks = recent;
    return recent;
  }

  lineAt(value) { return this.direction === 1 ? value : 1 - value; }
}
