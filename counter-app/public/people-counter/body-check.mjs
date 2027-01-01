import { associate } from './assignment.mjs?v=1';

// BodyPix part IDs 12/13 represent the front/back of the torso. Heads, arms,
// hands and legs never contribute evidence. Masks are transient, never stored.
const isTorso = value => value === 12 || value === 13;

function torsoRegions(parts, owners) {
  const { width, height, data } = parts || {};
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
    !data || data.length !== width * height) return [];
  const luma = parts.luma?.length === data.length ? parts.luma : null;
  const visited = new Uint8Array(data.length), queue = new Int32Array(data.length), regions = [];
  for (let i = 0; i < data.length; i++) {
    const owner = owners?.[i];
    if (visited[i] || !isTorso(data[i]) || (owners && owner <= 0)) continue;
    let read = 0, end = 1, sumX = 0, sumY = 0, light = 0;
    let left = width, right = 0, top = height, bottom = 0;
    queue[0] = i; visited[i] = 1;
    const visit = next => {
      if (!visited[next] && isTorso(data[next]) && (!owners || owners[next] === owner)) {
        visited[next] = 1; queue[end++] = next;
      }
    };
    while (read < end) {
      const at = queue[read++], x = at % width, y = Math.floor(at / width);
      sumX += x; sumY += y;
      if (luma) light += luma[at];
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
      if (x > 0) visit(at - 1);
      if (x + 1 < width) visit(at + 1);
      if (y > 0) visit(at - width);
      if (y + 1 < height) visit(at + width);
    }
    const rw = right - left + 1, rh = bottom - top + 1;
    // A substantial, connected upright area; a few mislabelled arm pixels
    // cannot establish a visitor. No head or full-body landmarks are required.
    if (end < Math.max(16, width * height * 0.0007) || rw < 3 ||
      rh < Math.max(6, height * 0.06) || rh < rw * 0.65 || end / (rw * rh) < 0.2) continue;
    // Require substantial torso material throughout its height, rather than a
    // blob with a thin one-pixel bridge or an isolated shoulder-sized patch.
    const bands = new Uint32Array(3);
    for (let q = 0; q < end; q++) {
      const y = Math.floor(queue[q] / width);
      bands[Math.min(2, Math.floor((y - top) * 3 / rh))]++;
    }
    if (bands.some(count => count < end * 0.12)) continue;
    regions.push({ owner, left: left / width, top: top / height, width: rw / width, height: rh / height,
      x: (sumX / end + 0.5) / width, y: (sumY / end + 0.5) / height,
      pixels: end, pixelArea: width * height, luma: luma ? light / end : undefined });
  }
  return regions;
}

// BodyPix IDs: upper legs 14..17, lower legs 18..21, feet 22/23.
// A side-on person needs only one visible, connected upper-leg → lower-leg →
// foot chain. Never borrow disconnected feet or another person's lower body.
function legRegions(parts) {
  const { width, height, data } = parts || {};
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || data?.length !== width * height) return [];
  const visited = new Uint8Array(data.length), queue = new Int32Array(data.length), regions = [];
  const isLeg = id => id >= 14 && id <= 23;
  for (let i = 0; i < data.length; i++) {
    if (visited[i] || !isLeg(data[i])) continue;
    let read = 0, end = 1, left = width, right = 0, top = height, bottom = 0;
    const sides = [Array.from({length: 3}, () => ({n: 0, x: 0, y: 0})), Array.from({length: 3}, () => ({n: 0, x: 0, y: 0}))];
    queue[0] = i; visited[i] = 1;
    const visit = next => { if (!visited[next] && isLeg(data[next])) {visited[next] = 1; queue[end++] = next;} };
    while (read < end) {
      const at = queue[read++], x = at % width, y = Math.floor(at / width), id = data[at];
      left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
      const side = id < 18 ? Math.floor((id - 14) / 2) : id < 22 ? Math.floor((id - 18) / 2) : id - 22;
      const band = id < 18 ? 0 : id < 22 ? 1 : 2, group = sides[side][band];
      group.n++; group.x += x + 0.5; group.y += y + 0.5;
      if (x) visit(at - 1); if (x + 1 < width) visit(at + 1);
      if (y) visit(at - width); if (y + 1 < height) visit(at + width);
    }
    const chains = sides.filter(groups => groups.every(g => g.n >= Math.max(3, width * height * 0.0001)))
      .map(groups => groups.map(g => ({x: g.x / g.n / width, y: g.y / g.n / height})));
    if (chains.length) regions.push({left: left / width, right: (right + 1) / width, top: top / height,
      bottom: (bottom + 1) / height, chains});
  }
  return regions;
}
function legFits(leg, body, box, width, height) {
  const dl = box.originX / width, dt = box.originY / height, dr = dl + box.width / width, db = dt + box.height / height;
  const bottom = body.top + body.height;
  if (leg.top < body.y || leg.top > bottom + Math.max(0.02, body.height * 0.15) ||
    leg.bottom - leg.top < Math.max(body.height * 0.55, box.height / height * 0.25)) return false;
  return leg.chains.some(([upper, lower, foot]) =>
    upper.y > body.y && lower.y > upper.y + body.height * 0.05 && foot.y > lower.y + body.height * 0.05 &&
    Math.abs(upper.x - body.x) <= body.width * 0.75 + 0.025 && foot.y > bottom + body.height * 0.4 &&
    [upper, lower, foot].every(p => p.x >= dl - 0.02 && p.x <= dr + 0.02 && p.y >= dt && p.y <= db + 0.02));
}

function boxOverlap(a, b) {
  return Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
    Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
}

function overlappingGroups(boxes) {
  const neighbors = boxes.map(() => []);
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j], overlap = boxOverlap(a, b);
      if (!overlap) continue;
      const smaller = Math.min((a.right - a.left) * (a.bottom - a.top),
        (b.right - b.left) * (b.bottom - b.top));
      const duplicate = overlap >= smaller * 0.75;
      neighbors[i].push({index: j, duplicate});
      neighbors[j].push({index: i, duplicate});
    }
  }
  const visited = new Set(), groups = [];
  for (let i = 0; i < boxes.length; i++) {
    if (visited.has(i) || !neighbors[i].length) continue;
    const indices = [i];
    let duplicate = false;
    visited.add(i);
    for (const index of indices) {
      for (const neighbor of neighbors[index]) {
        duplicate ||= neighbor.duplicate;
        if (visited.has(neighbor.index)) continue;
        visited.add(neighbor.index);
        indices.push(neighbor.index);
      }
    }
    if (!duplicate) groups.push(indices);
  }
  return groups;
}

function projectToFrame(crop, regions, legs, width, height) {
  // Part regions are normalized to the mask. Project them once into full
  // frame space for detector overlap, tracking, the overlay and counting lines.
  if (crop) {
    const sx = crop.width / width, sy = crop.height / height;
    const frameX = x => crop.x / width + x * sx, frameY = y => crop.y / height + y * sy;
    for (const body of regions) {
      body.left = frameX(body.left); body.top = frameY(body.top);
      body.x = frameX(body.x); body.y = frameY(body.y);
      body.width *= sx; body.height *= sy; body.pixelArea /= sx * sy;
    }
    for (const leg of legs) {
      leg.left = frameX(leg.left); leg.right = frameX(leg.right);
      leg.top = frameY(leg.top); leg.bottom = frameY(leg.bottom);
      for (const chain of leg.chains) for (const p of chain) {
        p.x = frameX(p.x); p.y = frameY(p.y);
      }
    }
  }
}

// First choose distinct torsos globally. A broad detection that can use
// either torso must not take the only valid match of its smaller neighbour.
function matchBodies(detections, regions, legs, width, height, mode) {
  const costs = detections.map(() => new Float64Array(regions.length).fill(Infinity));
  if (width > 0 && height > 0) detections.forEach((d, di) => {
    const b = d.box;
    if (!b || ![b.originX, b.originY, b.width, b.height].every(Number.isFinite) || b.width <= 0) return;
    // A vertically cropped torso can have a wider person box. Retain the
    // independent torso checks and limit the exception to the torso mode.
    const cropped = mode === 'torso' && d.verticalCrop === true;
    if (b.height < b.width * (cropped ? 0.50 : 0.65)) return;
    const dl = b.originX / width, dt = b.originY / height;
    const dw = b.width / width, dh = b.height / height;
    regions.forEach((body, ri) => {
      if (body.owner !== undefined && body.owner !== di + 1) return;
      if ((cropped && b.height < b.width * 0.65 && body.height < dh * 0.40) || body.height < dh * 0.20 || body.y > dt + dh * 0.8) return;
      const overlapW = Math.max(0, Math.min(dl + dw, body.left + body.width) - Math.max(dl, body.left));
      const overlapH = Math.max(0, Math.min(dt + dh, body.top + body.height) - Math.max(dt, body.top));
      if (overlapW * overlapH < body.width * body.height * 0.65 ||
        body.pixels / body.pixelArea < dw * dh * 0.03) return;
      if (mode === 'legs' && !legs.some(leg => legFits(leg, body, b, width, height))) return;
      costs[di][ri] = Math.hypot(body.x - d.x, body.y - d.y);
    });
  });
  // Each coordinate is normalized. Losing a valid match costs more than
  // the sum of all possible displacement improvements in this frame.
  const unmatched = detections.length * 2 + 1;
  const bodies = [], lower = [];
  for (const [ri, di] of associate(costs, regions.length, unmatched).assignments) bodies[di] = regions[ri];
  if (mode === 'legs' && legs.length) {
    const legCosts = detections.map((d, di) => legs.map(leg => {
      const body = bodies[di];
      return body && legFits(leg, body, d.box, width, height)
        ? Math.abs((leg.left + leg.right) / 2 - body.x) : Infinity;
    }));
    for (const [li, di] of associate(legCosts, legs.length, unmatched).assignments) lower[di] = legs[li];
  }
  return detections.map((d, i) => {
    const body = bodies[i], legs = lower[i] || null;
    if (!body || (mode === 'legs' && !legs)) return { ...d, bodyVerified: false, legVerified: false };
    return { ...d, x: body.x, y: body.y, luma: body.luma, body, legs, legVerified: !!legs, bodyVerified: true };
  });
}

export function verifyBodies(detections, parts, width, height, mode = 'torso', separate = true) {
  const regions = torsoRegions(parts), legs = mode === 'legs' ? legRegions(parts) : [];
  projectToFrame(parts?.crop, regions, legs, width, height);
  const annotated = matchBodies(detections, regions, legs, width, height, mode);
  const accepted = annotated.filter(d => d.bodyVerified);
  const crop = parts?.crop ?? { x: 0, y: 0, width, height };
  if (separate && accepted.length < detections.length && detections.length > 1 && parts?.data &&
    detections.every(d => d.box && d.box.originX >= 0 && d.box.originY >= 0 &&
      d.box.originX + d.box.width <= width && d.box.originY + d.box.height <= height)) {
    // A semantic torso mask can join touching people. Each recovered person
    // must have its own detector box and torso pixels exclusive to that box.
    const boxes = detections.map(({box}) => ({
      left: Math.max(0, Math.floor((box.originX - crop.x) / crop.width * parts.width)),
      right: Math.min(parts.width, Math.ceil((box.originX + box.width - crop.x) / crop.width * parts.width)),
      top: Math.max(0, Math.floor((box.originY - crop.y) / crop.height * parts.height)),
      bottom: Math.min(parts.height, Math.ceil((box.originY + box.height - crop.y) / crop.height * parts.height)),
    }));
    // Near-duplicate or unsupported boxes invalidate only their connected group.
    // Keep the original associations unless every member can be verified from
    // its exclusive pixels and no other group's accepted body uses that area.
    const groups = overlappingGroups(boxes).filter(group => group.some(index => !annotated[index].bodyVerified));
    if (!groups.length) return { annotated, accepted };
    // Label exclusive pixels once, even with several overlapping groups.
    // A shared pixel (-1) is never used to verify either person. Leg chains
    // remain intact and cannot be split into two pieces by this operation.
    const owners = new Int16Array(parts.data.length);
    for (const group of groups) for (const i of group) {
      const box = boxes[i];
      for (let y = box.top; y < box.bottom; y++) {
        for (let x = box.left; x < box.right; x++) {
          const at = y * parts.width + x;
          owners[at] = owners[at] === 0 ? i + 1 : -1;
        }
      }
    }
    const exclusive = torsoRegions(parts, owners);
    projectToFrame(parts.crop, exclusive, [], width, height);
    const recovered = matchBodies(detections, exclusive, legs, width, height, mode);
    const bounds = ({left, top, width, height}) => ({left, top, right: left + width, bottom: top + height});
    for (const group of groups) {
      if (!group.every(i => recovered[i].bodyVerified)) continue;
      if (annotated.some((other, index) => other.bodyVerified && !group.includes(index) &&
        group.some(i => (other.legs && other.legs === recovered[i].legs) ||
          boxOverlap(bounds(other.body), bounds(recovered[i].body)) > 1e-9))) continue;
      for (const i of group) annotated[i] = recovered[i];
    }
    return { annotated, accepted: annotated.filter(d => d.bodyVerified) };
  }
  return { annotated, accepted };
}
