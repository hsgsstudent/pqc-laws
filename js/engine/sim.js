// State-vector simulation with adjoint gradients.  Qubit j is bit j of the basis index.
import { evaluate, linear, isNum, hasP } from "../expr.js";

/** A seeded random number generator (mulberry32) with a normal variate. */
export function rng(seed) {
  let a = seed >>> 0;
  const u = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const g = () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
  return { u, g, angle: () => (2 * u() - 1) * Math.PI, int: (n) => Math.floor(u() * n) };
}

/** Compile an angle expression into fast evaluation data. */
function compileAngle(e, pIndex) {
  const L = linear(e);
  if (!L) return { nonlinear: true, e };
  return { terms: [...L.t].filter(([, c]) => c !== 0).map(([k, c]) => [pIndex.get(k), c]), rest: L.r };
}

export class Sim {
  constructor(ir) {
    this.n = ir.n; this.N = 1 << ir.n; this.p = ir.params.length;
    this.pIndex = new Map(ir.params.map((s, i) => [s, i]));
    this.dIndex = new Map(ir.data.map((s, i) => [s, i]));
    this.par = new Uint8Array(this.N);
    for (let i = 1; i < this.N; i++) this.par[i] = this.par[i >> 1] ^ (i & 1);
    this.ops = ir.ops.map((op) => (op.t === "rot" ? this.rotOp(op) : this.fixOp(op)));
    this.rots = this.ops.filter((o) => o.rot && o.trainable);
    this.re = new Float64Array(this.N); this.im = new Float64Array(this.N);
    this.lr = new Float64Array(this.N); this.li = new Float64Array(this.N);
    this.tr = new Float64Array(64); this.ti = new Float64Array(64);
  }
  mask(list) {
    let x = 0, z = 0, y = 0;
    for (const [w, c] of list) {
      if (c === "X" || c === "Y") x |= 1 << w;
      if (c === "Z" || c === "Y") z |= 1 << w;
      if (c === "Y") y++;
    }
    return { x, z, y: y & 3 };
  }
  rotOp(op) {
    return { rot: true, ...this.mask(op.p), a: compileAngle(op.e, this.pIndex), trainable: !isNum(op.e) && hasP(op.e), phi: 0, dphi: 0 };
  }
  fixOp(op) {
    const k = op.w.length, d = 1 << k, off = new Int32Array(d);
    for (let a = 0; a < d; a++) for (let q = 0; q < k; q++) if ((a >> (k - 1 - q)) & 1) off[a] |= 1 << op.w[q];
    let all = 0;
    for (const w of op.w) all |= 1 << w;
    const rows = [], cols = [];
    for (let a = 0; a < d; a++) {
      const r = [], c = [];
      for (let b = 0; b < d; b++) {
        if (op.re[a * d + b] || op.im[a * d + b]) r.push([b, op.re[a * d + b], op.im[a * d + b]]);
        if (op.re[b * d + a] || op.im[b * d + a]) c.push([b, op.re[b * d + a], -op.im[b * d + a]]);
      }
      rows.push(r); cols.push(c);
    }
    return { rot: false, d, off, all, rows, cols };
  }
  setAngles(theta, data) {
    const env = { p: (s) => theta[this.pIndex.get(s)], d: (s) => data[this.dIndex.get(s)] };
    this.env = env;
    const val = (c) => (isNum(c) ? c : evaluate(c, env));
    for (const op of this.ops) {
      if (!op.rot) continue;
      if (op.a.nonlinear) {
        op.g = [];
        op.phi = evaluate(op.a.e, env, (s, w) => op.g.push([this.pIndex.get(s), w]));
      } else {
        let v = val(op.a.rest);
        op.g = op.a.terms.map(([j, c]) => { const w = val(c); v += w * theta[j]; return [j, w]; });
        op.phi = v;
      }
    }
  }
  applyRot(op, phi, re, im) {
    const c = Math.cos(phi / 2), s = Math.sin(phi / 2), { x, z, y } = op, par = this.par, N = this.N;
    // new = cos * psi - i sin * P psi,  P|b> = i^y (-1)^{z.b} |b^x>
    const fr = [0, s, 0, -s][y], fi = [-s, 0, s, 0][y];           // the factor -i * i^y * sin
    if (x === 0) {
      for (let b = 0; b < N; b++) {
        const t = par[b & z] ? -fi : fi, r = re[b], m = im[b];
        re[b] = c * r - t * m; im[b] = c * m + t * r;
      }
      return;
    }
    const top = 31 - Math.clz32(x), bit = 1 << top;
    for (let hi = 0; hi < N; hi += 2 * bit) {
      for (let b = hi; b < hi + bit; b++) {
        const a = b ^ x;
        const sb = par[b & z] ? -1 : 1, sa = par[a & z] ? -1 : 1;
        const rb = re[b], ib = im[b], ra = re[a], ia = im[a];
        re[b] = c * rb + sa * (fr * ra - fi * ia); im[b] = c * ib + sa * (fr * ia + fi * ra);
        re[a] = c * ra + sb * (fr * rb - fi * ib); im[a] = c * ia + sb * (fr * ib + fi * rb);
      }
    }
  }
  applyFix(op, M, re, im) {
    const { d, off, all } = op, N = this.N;
    if (this.tr.length < d) { this.tr = new Float64Array(d); this.ti = new Float64Array(d); }
    const tr = this.tr, ti = this.ti;
    for (let b = 0; b < N; b++) {
      if (b & all) continue;
      for (let a = 0; a < d; a++) { tr[a] = re[b | off[a]]; ti[a] = im[b | off[a]]; }
      for (let a = 0; a < d; a++) {
        let r = 0, m = 0;
        for (const [j, u, v] of M[a]) { r += u * tr[j] - v * ti[j]; m += u * ti[j] + v * tr[j]; }
        re[b | off[a]] = r; im[b | off[a]] = m;
      }
    }
  }
  forward(re, im) { for (const op of this.ops) op.rot ? this.applyRot(op, op.phi, re, im) : this.applyFix(op, op.rows, re, im); }
  /** Return Im <lambda| P |psi>. */
  overlap(op, lr, li, re, im) {
    const { x, z, y } = op, par = this.par;
    let r = 0, m = 0;
    for (let b = 0; b < this.N; b++) {
      const a = b ^ x, s = par[b & z] ? -1 : 1;
      r += s * (lr[a] * re[b] + li[a] * im[b]); m += s * (lr[a] * im[b] - li[a] * re[b]);
    }
    return y === 0 ? m : y === 1 ? r : y === 2 ? -m : -r;
  }
  /** Calculate F = <psi0| U^dagger M U |psi0> and add scale * gradient to grad.  obs(re, im, lr, li) writes M psi to lr, li. */
  gradient(psi0, obs, grad, scaleOf) {
    const { re, im, lr, li } = this;
    re.set(psi0.re); im.set(psi0.im);
    this.forward(re, im);
    obs(re, im, lr, li);
    let F = 0;
    for (let b = 0; b < this.N; b++) F += re[b] * lr[b] + im[b] * li[b];
    const scale = scaleOf ? scaleOf(F) : 1;
    for (let k = this.ops.length - 1; k >= 0; k--) {
      const op = this.ops[k];
      if (op.rot) {
        if (op.trainable) {
          const d = scale * this.overlap(op, lr, li, re, im);
          for (const [j, w] of op.g) grad[j] += w * d;
        }
        this.applyRot(op, -op.phi, re, im); this.applyRot(op, -op.phi, lr, li);
      } else { this.applyFix(op, op.cols, re, im); this.applyFix(op, op.cols, lr, li); }
    }
    return F;
  }
  /** Return a function that applies sum_j c_j P_j.  terms = [[c, [[wire, letter], ...]], ...]. */
  pauliSum(terms) {
    const diag = new Float64Array(this.N), rest = [];
    let hasDiag = false;
    for (const [c, list] of terms) {
      const m = this.mask(list);
      if (m.x === 0) { hasDiag = true; for (let b = 0; b < this.N; b++) diag[b] += this.par[b & m.z] ? -c : c; }
      else rest.push([c, m]);
    }
    return (re, im, lr, li) => {
      if (hasDiag) for (let b = 0; b < this.N; b++) { lr[b] = diag[b] * re[b]; li[b] = diag[b] * im[b]; } else { lr.fill(0); li.fill(0); }
      for (const [c, { x, z, y }] of rest) {
        const fr = c * [1, 0, -1, 0][y], fi = c * [0, 1, 0, -1][y];
        for (let b = 0; b < this.N; b++) {
          const s = this.par[b & z] ? -1 : 1, a = b ^ x;
          lr[a] += s * (fr * re[b] - fi * im[b]); li[a] += s * (fr * im[b] + fi * re[b]);
        }
      }
    };
  }
  /** Return a function that applies |v><v|. */
  rankOne(v) {
    return (re, im, lr, li) => {
      let r = 0, m = 0;
      for (let b = 0; b < this.N; b++) { r += v.re[b] * re[b] + v.im[b] * im[b]; m += v.re[b] * im[b] - v.im[b] * re[b]; }
      for (let b = 0; b < this.N; b++) { lr[b] = r * v.re[b] - m * v.im[b]; li[b] = r * v.im[b] + m * v.re[b]; }
    };
  }
  diagonal(f) {
    return (re, im, lr, li) => { for (let b = 0; b < this.N; b++) { lr[b] = f[b] * re[b]; li[b] = f[b] * im[b]; } };
  }
  randomState(R) {
    const re = new Float64Array(this.N), im = new Float64Array(this.N);
    let s = 0;
    for (let b = 0; b < this.N; b++) { re[b] = R.g(); im[b] = R.g(); s += re[b] ** 2 + im[b] ** 2; }
    s = 1 / Math.sqrt(s);
    for (let b = 0; b < this.N; b++) { re[b] *= s; im[b] *= s; }
    return { re, im };
  }
  zeroState() { const re = new Float64Array(this.N), im = new Float64Array(this.N); re[0] = 1; return { re, im }; }
}

/** Make random probes for one circuit: each call adds the gradient of one random loss at a random point. */
export class Probe {
  constructor(ir, seed = 1) {
    this.ir = ir; this.R = rng(seed); this.sim = new Sim(ir);
    const r = ir.readout;
    this.sums = r.kind === "pauli" ? r.outputs.map((t) => this.sim.pauliSum(t)) : null;
  }
  observable() {
    const { sim, R, ir } = this, r = ir.readout;
    if (ir.setting === "state") return sim.rankOne(sim.randomState(R));
    if (r.kind === "probs") {                           // a random function of the measured bits
      const k = r.wires.length, v = Float64Array.from({ length: 1 << k }, () => R.g()), f = new Float64Array(sim.N);
      for (let b = 0; b < sim.N; b++) { let i = 0; r.wires.forEach((w, q) => { i |= ((b >> w) & 1) << q; }); f[b] = v[i]; }
      return sim.diagonal(f);
    }
    if (this.sums.length === 1) return this.sums[0];
    const c = this.sums.map(() => R.g());                // a random combination of the outputs
    return sim.pauliSum(r.outputs.flatMap((t, j) => t.map(([a, l]) => [a * c[j], l])));
  }
  input() { return this.ir.setting === "operator" ? this.sim.randomState(this.R) : this.sim.zeroState(); }
  /** Return the gradient of one random sample. */
  sample() {
    const { sim, R } = this, g = new Float64Array(sim.p);
    sim.setAngles(Float64Array.from({ length: sim.p }, R.angle), Float64Array.from(this.ir.data, R.angle));
    sim.gradient(this.input(), this.observable(), g);
    return g;
  }
}
