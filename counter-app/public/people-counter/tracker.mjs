// Rectangular minimum-cost assignment (Hungarian algorithm). One row per
// detection (at most ten), one column per recent track plus a fresh-track
// option for each row. This allows waiting tracks to remain unmatched.
function associate(costs, trackCount) {
  const rows = costs.length, cols = trackCount + rows;
  const u = new Float64Array(rows + 1), v = new Float64Array(cols + 1);
  const owner = new Int32Array(cols + 1), prev = new Int32Array(cols + 1);
  const best = new Float64Array(cols + 1), used = new Uint8Array(cols + 1);
  for (let row = 1; row <= rows; row++) {
    owner[0] = row;
    best.fill(Infinity); used.fill(0);
    let col = 0;
    do {
      used[col] = 1;
      const i = owner[col];
      let delta = Infinity, next = 0;
      for (let j = 1; j <= cols; j++) {
        if (used[j]) continue;
        const cost = j <= trackCount ? costs[i - 1][j - 1] : 0.72;
        const reduced = cost - u[i] - v[j];
        if (reduced < best[j]) { best[j] = reduced; prev[j] = col; }
        if (best[j] < delta) { delta = best[j]; next = j; }
      }
      for (let j = 0; j <= cols; j++) {
        if (used[j]) { u[owner[j]] += delta; v[j] -= delta; }
        else best[j] -= delta;
      }
      col = next;
    } while (owner[col]);
    do {
      const before = prev[col];
      owner[col] = owner[before]; col = before;
    } while (col);
  }
  const assignments = new Map(), matched = new Set();
  for (let j = 1; j <= trackCount; j++) {
    if (!owner[j]) continue;
    assignments.set(j - 1, owner[j] - 1);
    matched.add(owner[j] - 1);
  }
  return { assignments, matched };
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
    // A slow device may have long intervals between observations. Several
    // actually empty frames are stronger evidence of departure than latency.
    const recent = this.tracks.filter(t => {
      const gap = now - t.lastSeen;
      const established = t.hits >= 5 && now - this.lastUpdate <= maxGap;
      const timeout = established ? Math.max(1400, maxGap) : maxGap;
      return gap >= 0 && gap <= timeout && !(t.hits < 5 && t.emptyFrames >= 3 && gap >= 500);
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
      const anchor = track.hint || track;
      const horizon = Math.min(now - anchor.lastSeen, Math.max(850, (this.frameInterval || 0) * 1.5));
      const predicted = { x: anchor.x + track.vx * horizon, y: anchor.y + track.vy * horizon };
      observations.forEach((point, pi) => {
        const weak = pi >= points.length;
        const predictedDistance = Math.hypot(predicted.x - point.x, predicted.y - point.y);
        const rawDistance = Math.hypot(track.x - point.x, track.y - point.y);
        // Only established, still-predictable tracks can bridge an occlusion.
        if ((dt > maxGap || (track.emptyFrames >= 3 && dt >= 500)) && predictedDistance > 0.055) return;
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
        if (stature > 0 && stature < 0.25 && predictedDistance > 0.55 * stature + dt * 0.00032 &&
          rawDistance > 0.55 * stature + dt * 0.00032) return;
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
        if (contrast > 100 && predictedDistance > 0.025) return;
        const distance = predictedDistance * 0.8 + rawDistance * 0.2;
        costs[pi][ti] = distance + 2 * distance ** 2 + across * 0.45 + Math.max(0, contrast - 20) * 0.002 +
          Math.log(sizeRatio) * 0.035 + Math.log(heightRatio) * 0.06 + track.emptyFrames * 0.008 + (weak ? 0.035 : 0);
      });
    });
    const { assignments, matched } = associate(costs, recent.length);
    for (const [ti, pi] of assignments) {
      const track = recent[ti], point = observations[pi];
      track.emptyFrames = 0;
      if (pi >= points.length) {
        // This position is for the next association only. Keep the last
        // verified coordinates, velocity, crossing state and deadline intact.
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
      track.vx = track.vx * 0.35 + ((point.x - track.x) / dt) * 0.65;
      track.vy = track.vy * 0.35 + ((point.y - track.y) / dt) * 0.65;
      Object.assign(track, { x: point.x, y: point.y, w: point.w || 0, h: point.h || 0, lastSeen: now, observation: point });
      track.trail.push({x: point.x, y: point.y});
      if (track.trail.length > 10) track.trail.shift();
    }
    recent.forEach((track, ti) => { if (!assignments.has(ti)) { track.streak = 0; track.emptyFrames++; } });
    points.forEach((point, pi) => {
      if (matched.has(pi)) return;
      recent.push({ id: this.nextId++, x: point.x, y: point.y, w: point.w || 0, h: point.h || 0,
        vx: 0, vy: 0, luma: point.luma, hits: 1, streak: 1, hint: null, emptyFrames: 0, scoreSum: point.score ?? 1, lastSeen: now,
        observation: point, trail: [{x: point.x, y: point.y}], continuousEvidence: false,
        counted: false, armedAt: null, pending: false,
        reverseSeen: false, reverseArmedAt: null, reversePending: false });
    });
    this.tracks = recent;
    return recent;
  }

  lineAt(value) { return this.direction === 1 ? value : 1 - value; }
}
