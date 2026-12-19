// Pauli strings in bit-packed form.  The operator is i^ph * prod_j X_j^{x_j} Z_j^{z_j}.

function popcount(v) {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export class Pauli {
  constructor(words) { this.x = new Uint32Array(words); this.z = new Uint32Array(words); this.ph = 0; }
  clone() { const p = new Pauli(this.x.length); p.x.set(this.x); p.z.set(this.z); p.ph = this.ph; return p; }
  /** Make a Hermitian Pauli string from a list [[wire, letter], ...]. */
  static from(list, words) {
    const p = new Pauli(words);
    for (const [w, c] of list) {
      const b = 1 << (w & 31), i = w >> 5;
      if (c === "X" || c === "Y") p.x[i] |= b;
      if (c === "Z" || c === "Y") p.z[i] |= b;
      if (c === "Y") p.ph = (p.ph + 1) & 3;
    }
    return p;
  }
  /** Replace this by this * q. */
  mulRight(q) {
    let c = 0;
    for (let i = 0; i < this.x.length; i++) {
      c += popcount(this.z[i] & q.x[i]);
      this.x[i] ^= q.x[i]; this.z[i] ^= q.z[i];
    }
    this.ph = (this.ph + q.ph + 2 * c) & 3;
    return this;
  }
  anticommutes(q) {
    let v = 0;
    for (let i = 0; i < this.x.length; i++) v ^= (this.x[i] & q.z[i]) ^ (this.z[i] & q.x[i]);
    return (popcount(v) & 1) === 1;
  }
  sameString(q) {
    for (let i = 0; i < this.x.length; i++) if (this.x[i] !== q.x[i] || this.z[i] !== q.z[i]) return false;
    return true;
  }
  isIdentity() { return this.x.every((v) => v === 0) && this.z.every((v) => v === 0); }
  /** Return the sign +1 or -1 of a Hermitian Pauli string. */
  sign() {
    let y = 0;
    for (let i = 0; i < this.x.length; i++) y += popcount(this.x[i] & this.z[i]);
    const r = (this.ph - y) & 3;
    if (r & 1) throw new Error("The Pauli string is not Hermitian.");
    return r === 0 ? 1 : -1;
  }
  letters() {
    const out = [];
    for (let i = 0; i < this.x.length; i++) {
      for (let b = 0; b < 32; b++) {
        const x = (this.x[i] >>> b) & 1, z = (this.z[i] >>> b) & 1;
        if (x | z) out.push([32 * i + b, x ? (z ? "Y" : "X") : "Z"]);
      }
    }
    return out;
  }
}

/** The span over F2 of Pauli strings.  It keeps a basis in echelon form. */
export class PauliSpan {
  constructor() { this.rows = []; }
  add(p) {
    const v = p.clone();
    for (const { r, i, b, part } of this.rows) if ((v[part][i] >>> b) & 1) { for (let k = 0; k < v.x.length; k++) { v.x[k] ^= r.x[k]; v.z[k] ^= r.z[k]; } }
    for (const part of ["x", "z"]) {
      for (let i = 0; i < v[part].length; i++) {
        if (v[part][i]) { this.rows.push({ r: v, part, i, b: 31 - Math.clz32(v[part][i]) }); return true; }
      }
    }
    return false;
  }
  anticommutesWith(p) { return this.rows.some(({ r }) => r.anticommutes(p)); }
}
