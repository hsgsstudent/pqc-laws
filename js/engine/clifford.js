// Conjugation of Pauli strings by fixed gates.
import { Pauli } from "./pauli.js";

const EPS = 1e-9;
const cache = new Map();

/** Return the matrix element data of a local Pauli string: P|b> = i^ph (-1)^{z.b} |b xor x>. */
function localPauli(code, k) {                         // code: two bits for each qubit (x, z); qubit 0 is the most significant bit
  let x = 0, z = 0, y = 0;
  for (let q = 0; q < k; q++) {
    const c = (code >> (2 * q)) & 3, bit = 1 << (k - 1 - q);
    if (c & 1) x |= bit;
    if (c & 2) z |= bit;
    if (c === 3) y++;
  }
  return { x, z, y: y & 3 };
}
const parity = (v) => { v ^= v >> 8; v ^= v >> 4; v ^= v >> 2; v ^= v >> 1; return v & 1; };
const IR = [1, 0, -1, 0], II = [0, 1, 0, -1];

/** Return E^dagger P E as a dense matrix {re, im}. */
function conjugate(E, k, code) {
  const d = 1 << k, { x, z, y } = localPauli(code, k);
  const re = new Float64Array(d * d), im = new Float64Array(d * d);
  // (P E)[a ^ x, c] = i^y (-1)^{z.a} E[a, c];  then multiply by E^dagger from the left.
  for (let a = 0; a < d; a++) {
    const s = parity(z & a) ? -1 : 1, fr = s * IR[y], fi = s * II[y], row = a ^ x;
    for (let c = 0; c < d; c++) {
      const er = E.re[a * d + c], ei = E.im[a * d + c];
      if (er === 0 && ei === 0) continue;
      const pr = fr * er - fi * ei, pi = fr * ei + fi * er;
      for (let b = 0; b < d; b++) {
        const cr = E.re[row * d + b], ci = -E.im[row * d + b];
        re[b * d + c] += cr * pr - ci * pi; im[b * d + c] += cr * pi + ci * pr;
      }
    }
  }
  return { re, im };
}
/** If M is +P or -P for a Pauli string P, return {code, sign}.  If it is not, return null. */
function asPauli(M, k) {
  const d = 1 << k;
  let x = -1;
  for (let a = 0; a < d; a++) if (Math.hypot(M.re[a * d], M.im[a * d]) > 0.5) { x = a; break; }
  if (x < 0) return null;
  for (let zc = 0; zc < d; zc++) {
    let y = 0;
    for (let q = 0; q < k; q++) if ((x >> q) & (zc >> q) & 1) y++;
    for (const sign of [1, -1]) {
      let ok = true;
      for (let c = 0; c < d && ok; c++) {
        for (let r = 0; r < d && ok; r++) {
          const s = parity(zc & c) ? -sign : sign, on = r === (c ^ x);
          ok = Math.abs(M.re[r * d + c] - (on ? s * IR[y & 3] : 0)) < EPS && Math.abs(M.im[r * d + c] - (on ? s * II[y & 3] : 0)) < EPS;
        }
      }
      if (ok) {
        let code = 0;
        for (let q = 0; q < k; q++) { const bit = 1 << (k - 1 - q); code |= ((x & bit ? 1 : 0) | (zc & bit ? 2 : 0)) << (2 * q); }
        return { code, sign };
      }
    }
  }
  return null;
}

/** Return the table code -> {code, sign} of P -> E^dagger P E for the generators X_q and Z_q, or null if E is not Clifford. */
export function cliffordTable(gate) {
  const k = gate.w.length;
  const key = k + ":" + Array.from(gate.re, (v) => v.toFixed(9)).join() + "|" + Array.from(gate.im, (v) => v.toFixed(9)).join();
  if (cache.has(key)) return cache.get(key);
  let table = [];
  for (let q = 0; q < k && table; q++) {
    for (const c of [1, 2]) {
      const r = asPauli(conjugate(gate, k, c << (2 * q)), k);
      if (!r) { table = null; break; }
      table.push(r);
    }
  }
  cache.set(key, table);
  return table;
}

function codeToPauli(code, wires, words, sign) {
  const list = [];
  wires.forEach((w, q) => { const c = (code >> (2 * q)) & 3; if (c) list.push([w, "IXZY"[c]]); });
  const p = Pauli.from(list, words);
  if (sign < 0) p.ph = (p.ph + 2) & 3;
  return p;
}

/** A frame that stores C^dagger Q C for the generators Q = X_j, Z_j.  C is the product of the fixed gates so far. */
export class Frame {
  constructor(n) {
    this.n = n; this.words = Math.max(1, Math.ceil(n / 32));
    this.X = Array.from({ length: n }, (_, j) => Pauli.from([[j, "X"]], this.words));
    this.Z = Array.from({ length: n }, (_, j) => Pauli.from([[j, "Z"]], this.words));
  }
  /** Return C^dagger P C for the Pauli string P. */
  dress(p) {
    const out = new Pauli(this.words);
    out.ph = p.ph;
    for (const part of ["x", "z"]) {
      const G = part === "x" ? this.X : this.Z;
      for (let i = 0; i < p[part].length; i++) {
        let v = p[part][i];
        while (v) { const b = 31 - Math.clz32(v); out.mulRight(G[32 * i + b]); v &= ~(1 << b); }
      }
    }
    return out;
  }
  /** Add a Clifford gate with its conjugation table. */
  addGate(wires, table) {
    const nx = [], nz = [];
    wires.forEach((w, q) => {
      nx.push(this.dress(codeToPauli(table[2 * q].code, wires, this.words, table[2 * q].sign)));
      nz.push(this.dress(codeToPauli(table[2 * q + 1].code, wires, this.words, table[2 * q + 1].sign)));
    });
    wires.forEach((w, q) => { this.X[w] = nx[q]; this.Z[w] = nz[q]; });
  }
  /** Add the rotation exp(-i angle P / 2).  The angle must be a multiple of pi/2. */
  addQuarterTurn(list, angle) {
    const turns = ((Math.round(angle / (Math.PI / 2)) % 4) + 4) % 4;
    if (turns === 0) return;
    const p = Pauli.from(list, this.words), dp = this.dress(p), up = [];
    for (const [w] of list) {
      for (const part of ["X", "Z"]) {
        const q = Pauli.from([[w, part]], this.words);
        if (!q.anticommutes(p)) continue;
        const old = this[part][w];                    // E^dagger Q E = cos Q + sin (i P Q)
        let r = old.clone();
        if (turns === 2) r.ph = (r.ph + 2) & 3;
        else { r = dp.clone().mulRight(old); r.ph = (r.ph + (turns === 1 ? 1 : 3)) & 3; }
        up.push([part, w, r]);
      }
    }
    for (const [part, w, r] of up) this[part][w] = r;
  }
}
export const isQuarterTurn = (a) => Math.abs(a / (Math.PI / 2) - Math.round(a / (Math.PI / 2))) < 1e-9;

/** Return E^dagger P E for one fixed gate.  Return null if the result is not a Pauli string. */
export function pullBack(P, gate, n) {
  const words = P.x.length, local = [];
  for (const [w, c] of P.letters()) if (gate.w.includes(w)) local.push([w, c]);
  if (!local.length) return P;
  let code = 0;
  for (const [w, c] of local) code |= { X: 1, Z: 2, Y: 3 }[c] << (2 * gate.w.indexOf(w));
  const r = asPauli(conjugate(gate, gate.w.length, code), gate.w.length);
  if (!r) return null;
  const out = P.clone();
  for (const [w] of local) { out.x[w >> 5] &= ~(1 << (w & 31)); out.z[w >> 5] &= ~(1 << (w & 31)); }
  // Only the string is necessary here.  The sign does not change a commutation test.
  const q = codeToPauli(r.code, gate.w, words, 1);
  for (let i = 0; i < words; i++) { out.x[i] |= q.x[i]; out.z[i] |= q.z[i]; }
  out.ph = 0;
  for (const [, c] of out.letters()) if (c === "Y") out.ph = (out.ph + 1) & 3;
  return out;
}
