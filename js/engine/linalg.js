// Linear algebra for the law space.

/** An orthonormal basis that grows with each new vector (modified Gram-Schmidt, two passes). */
export class Basis {
  constructor(p, tol = 1e-8) { this.p = p; this.tol = tol; this.Q = []; this.minKept = 1; this.maxDropped = 0; }
  add(v) {
    let n0 = 0;
    for (let i = 0; i < this.p; i++) n0 += v[i] * v[i];
    n0 = Math.sqrt(n0);
    if (n0 < 1e-13) return false;
    const r = Float64Array.from(v, (a) => a / n0);
    for (let pass = 0; pass < 2; pass++) {
      for (const q of this.Q) {
        let d = 0;
        for (let i = 0; i < this.p; i++) d += q[i] * r[i];
        for (let i = 0; i < this.p; i++) r[i] -= d * q[i];
      }
    }
    let n = 0;
    for (let i = 0; i < this.p; i++) n += r[i] * r[i];
    n = Math.sqrt(n);
    if (n <= this.tol || this.Q.length >= this.p) { this.maxDropped = Math.max(this.maxDropped, n); return false; }
    this.minKept = Math.min(this.minKept, n);
    for (let i = 0; i < this.p; i++) r[i] /= n;
    this.Q.push(r);
    return true;
  }
  get rank() { return this.Q.length; }
}

/** Round v to a fraction with a small denominator if it is near one. */
export function snap(v, tol = 1e-7) {
  for (let d = 1; d <= 12; d++) { const k = Math.round(v * d); if (Math.abs(v * d - k) < tol * d) return k / d; }
  return v;
}

/** Find the structure of the law space from an orthonormal basis Q of the gradient space (rows, length p).
 *  Return {frozen, groups, free, dep}.  groups = [[[index, sign], ...], ...].  free contains the indices of the
 *  independent groups.  dep = [[group, [[freeGroup, coefficient], ...]], ...]. */
export function structure(Q, p) {
  const r = Q.length, frozen = [], groups = [], key = new Map();
  const row = (b) => Float64Array.from({ length: r }, (_, k) => Q[k][b]);
  const reps = [];
  // Hash the rows with a random projection.  Then compare only the rows that have the same hash.
  const h = Float64Array.from({ length: r }, (_, k) => Math.cos(12.9898 * (k + 1) + 0.5) * 1.37);
  for (let b = 0; b < p; b++) {
    const w = row(b);
    let n = 0, s = 0;
    for (let k = 0; k < r; k++) { n += w[k] * w[k]; s += w[k] * h[k]; }
    if (Math.sqrt(n) < 1e-8) { frozen.push(b); continue; }
    const bucket = Math.round(Math.abs(s) * 1e5);
    let hit = false;
    for (const q of [bucket - 1, bucket, bucket + 1]) {
      for (const g of key.get(q) || []) {
        for (const sign of [1, -1]) {
          let d = 0;
          for (let k = 0; k < r && d < 1e-14; k++) d += (w[k] - sign * reps[g][k]) ** 2;
          if (d < 1e-14) { groups[g].push([b, sign]); hit = true; break; }
        }
        if (hit) break;
      }
      if (hit) break;
    }
    if (hit) continue;
    if (!key.has(bucket)) key.set(bucket, []);
    key.get(bucket).push(groups.length);
    groups.push([[b, 1]]); reps.push(w);
  }
  const m = groups.length;
  if (m === r) return { frozen, groups, free: groups.map((_, i) => i), dep: [] };
  // Select r independent rows, in the sequence of the circuit.  Then write the other rows as combinations of them.
  const B = new Basis(r, 1e-5), free = [], rest = [];
  for (let g = 0; g < m; g++) (B.add(reps[g]) ? free : rest).push(g);
  const A = free.map((g) => Float64Array.from(reps[g]));                     // r x r
  const inv = invert(A);
  const dep = rest.map((g) => {
    const c = [];
    for (let j = 0; j < r; j++) {
      let v = 0;
      for (let k = 0; k < r; k++) v += reps[g][k] * inv[k][j];
      v = snap(v);
      if (Math.abs(v) > 1e-7) c.push([free[j], v]);
    }
    return [g, c];
  });
  return { frozen, groups, free, dep };
}

function invert(A) {
  const n = A.length, M = A.map((r, i) => { const v = new Float64Array(2 * n); v.set(r); v[n + i] = 1; return v; });
  for (let c = 0; c < n; c++) {
    let best = c;
    for (let i = c + 1; i < n; i++) if (Math.abs(M[i][c]) > Math.abs(M[best][c])) best = i;
    [M[c], M[best]] = [M[best], M[c]];
    const f = 1 / M[c][c];
    for (let j = c; j < 2 * n; j++) M[c][j] *= f;
    for (let i = 0; i < n; i++) {
      const g = M[i][c];
      if (i === c || g === 0) continue;
      for (let j = c; j < 2 * n; j++) M[i][j] -= g * M[c][j];
    }
  }
  return M.map((r) => r.slice(n));
}
