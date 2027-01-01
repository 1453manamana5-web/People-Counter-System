// Rectangular minimum-cost assignment (Hungarian algorithm). One row per
// detection (at most ten), one column per target plus an unmatched
// option for each row. Infinity marks forbidden pairs.
export function associate(costs, targets, unmatchedCost) {
  const rows = costs.length, cols = targets + rows;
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
        const cost = j <= targets ? costs[i - 1][j - 1] : unmatchedCost;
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
  for (let j = 1; j <= targets; j++) {
    if (!owner[j]) continue;
    assignments.set(j - 1, owner[j] - 1);
    matched.add(owner[j] - 1);
  }
  return { assignments, matched };
}
