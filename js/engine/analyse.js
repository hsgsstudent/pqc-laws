// Calculate the conservation laws of a circuit in the internal representation (IR).
//
// IR = { n, params: [name], data: [name], setting: "operator" | "state" | "model",
//        ops: [ {t: "rot", p: [[wire, letter], ...], e: angleExpression}      the gate exp(-i e P / 2)
//             | {t: "fix", w: [wire, ...], re, im} ],                         a fixed unitary; w[0] is the most significant bit
//        readout: {kind: "pauli", outputs: [[[coefficient, [[wire, letter], ...]], ...], ...]} | {kind: "probs", wires} }
//
// Methods:
//   "classes"  The combinatorial algorithm for Clifford gates and Pauli-string outputs.  The time is polynomial in n.
//   "probes"   Gradients of random losses at random points span the orthogonal complement of the law space with
//              probability one.  This method applies to each gate and each readout, up to MAX_DENSE qubits.
import { Pauli, PauliSpan } from "./pauli.js";
import { cliffordTable, Frame, isQuarterTurn, pullBack } from "./clifford.js";
import { isNum, linear, evaluate, hasP, hasD, visit } from "../expr.js";
import { Probe, rng } from "./sim.js";
import { Basis, structure, snap } from "./linalg.js";

export const MAX_DENSE = 12;
const MAX_LINEAR_P = 900;

/** Move all Clifford gates to the output.  Return the dressed rotations and the frame, or the first gate that is not Clifford. */
function dress(ir, atZeroData = false) {
  const F = new Frame(ir.n), rots = [];
  for (let i = 0; i < ir.ops.length; i++) {
    const op = ir.ops[i];
    if (op.t === "rot") {
      let e = op.e;
      if (atZeroData && !isNum(e) && !hasP(e)) e = evaluate(e, { d: () => 0 });
      if (isNum(e)) {
        if (!op.p.length) continue;
        if (!isQuarterTurn(e)) return { bad: i };
        F.addQuarterTurn(op.p, e);
      } else if (op.p.length) rots.push({ P: F.dress(Pauli.from(op.p, F.words)), e, i });
    } else {
      const table = cliffordTable(op);
      if (!table) return { bad: i };
      F.addGate(op.w, table);
    }
  }
  return { F, rots };
}

/** Find the mergeable classes and their visibility.  letters = dressed readout strings.  Return [{members, visible}]. */
function pauliClasses(rots, letters) {
  const m = rots.length, next = new Int32Array(m).fill(-1), head = new Uint8Array(m).fill(1);
  for (let a = 0; a < m; a++) {
    for (let b = a + 1; b < m; b++) {
      if (rots[a].P.sameString(rots[b].P)) { next[a] = b; head[b] = 0; break; }
      if (rots[a].P.anticommutes(rots[b].P)) break;
    }
  }
  const span = new PauliSpan(), visible = new Uint8Array(m);
  for (const s of letters) if (!s.isIdentity()) span.add(s);
  for (let k = m - 1; k >= 0; k--) {
    const grows = span.anticommutesWith(rots[k].P);
    visible[k] = grows ? 1 : 0;
    if (grows) span.add(rots[k].P);
  }
  const classes = [];
  for (let a = 0; a < m; a++) {
    if (!head[a]) continue;
    const members = [];
    let last = a;
    for (let b = a; b >= 0; b = next[b]) { members.push(b); last = b; }
    classes.push({ members, visible: visible[last] === 1 });
  }
  return classes;
}

function readoutLetters(ir, F) {
  if (ir.readout.kind === "probs") return ir.readout.wires.map((w) => F.dress(Pauli.from([[w, "Z"]], F.words)));
  return ir.readout.outputs.flatMap((t) => t.map(([, l]) => F.dress(Pauli.from(l, F.words))));
}

/** How the parameters enter the rotations. */
function angleInfo(ir) {
  const use = new Map(ir.params.map((s) => [s, []])), lin = [];
  let nonlinear = false;
  ir.ops.forEach((op, i) => {
    if (op.t !== "rot" || isNum(op.e)) return;
    const L = linear(op.e);
    if (!L) { nonlinear = true; visit(op.e, (k, s) => { if (k === "p") use.get(s).push({ i, c: null }); }); return; }
    for (const [s, c] of L.t) if (c !== 0) use.get(s).push({ i, c });
    lin.push([i, L]);
  });
  return { use, lin: new Map(lin), nonlinear, separate: !nonlinear && [...use.values()].every((u) => u.length <= 1) };
}

/** Return true if the rotations of each shared parameter can move together (block sharing, commensurate coefficients). */
function blockShared(ir, info) {
  const words = Math.max(1, Math.ceil(ir.n / 32));
  const rational = (x) => { for (let d = 1; d <= 1000; d++) if (Math.abs(x * d - Math.round(x * d)) < 1e-9 * d) return true; return false; };
  for (const u of info.use.values()) {
    if (u.length <= 1) continue;
    if (u.some(({ c }) => !isNum(c))) return false;
    if (u.some(({ i }) => info.lin.get(i).t.size !== 1)) return false;
    if (u.some(({ c }) => !rational(c / u[0].c))) return false;
    for (const { i } of u.slice(1)) {
      let Q = Pauli.from(ir.ops[i].p, words);
      for (let k = i - 1; k >= u[0].i; k--) {
        const op = ir.ops[k];
        if (op.t === "rot") { if (Q.anticommutes(Pauli.from(op.p, words))) return false; }
        else { Q = pullBack(Q, op, ir.n); if (!Q) return false; }
      }
    }
  }
  return true;
}

const result = (S, extra) => ({ ...S, ...extra });

/** Laws of circuits with one parameter for each rotation: the classes have disjoint parameters. */
function disjointStructure(ir, classes, rots, info) {
  const frozen = [], groups = [], free = [], dep = [], seen = new Set();
  const idx = new Map(ir.params.map((s, i) => [s, i]));
  for (const { members, visible } of classes) {
    const entries = [];                                 // gradient of parameter j is proportional to the weight w
    for (const a of members) {
      const s = rots[a].P.sign();
      for (const [name, c] of info.lin.get(rots[a].i).t) { if (c !== 0) { entries.push([idx.get(name), s * c]); seen.add(idx.get(name)); } }
    }
    if (!visible) { entries.forEach(([j]) => frozen.push(j)); continue; }
    if (!entries.length) continue;
    const sub = [];
    for (const [j, w] of entries) {
      const g = sub.find((q) => Math.abs(Math.abs(q.w) - Math.abs(w)) < 1e-12 * Math.abs(w));
      if (g) g.m.push([j, Math.sign(w * g.w)]); else sub.push({ w, m: [[j, 1]] });
    }
    const first = groups.length;
    sub.forEach((g, k) => {
      if (k === 0) free.push(groups.length); else dep.push([groups.length, [[first, snap(g.w / sub[0].w)]]]);
      groups.push(g.m);
    });
  }
  for (let j = 0; j < ir.params.length; j++) if (!seen.has(j)) frozen.push(j);
  return { frozen: frozen.sort((a, b) => a - b), groups, free, dep };
}

/** Rows that span a space that contains all gradients, from the classes of the lifted circuit. */
function liftedRows(ir, classes, rots, info) {
  const p = ir.params.length, idx = new Map(ir.params.map((s, i) => [s, i])), B = new Basis(p), R = rng(5);
  const dataDependent = [...info.lin.values()].some((L) => [...L.t.values()].some(hasD));
  for (const { members, visible } of classes) {
    if (!visible) continue;
    for (let t = 0; t < (dataDependent ? 2 * members.length + 4 : 1); t++) {
      const x = new Map(ir.data.map((s) => [s, R.angle()])), v = new Float64Array(p);
      for (const a of members) {
        const s = rots[a].P.sign();
        for (const [name, c] of info.lin.get(rots[a].i)?.t || []) v[idx.get(name)] += s * evaluate(c, { d: (k) => x.get(k) });
      }
      B.add(v);
    }
  }
  return B;
}

/** Span the gradient space with random probes. */
function probeSpan(ir, onProgress) {
  const p = ir.params.length, B = new Basis(p), probe = new Probe(ir, 7), patience = 12;
  let idle = 0, samples = 0;
  while (idle < patience && B.rank < p) {
    idle = B.add(probe.sample()) ? 0 : idle + 1;
    samples++;
    if (onProgress && samples % 8 === 0) onProgress(B.rank, p);
  }
  return { B, samples };
}

/** List the laws.  Each law is {kind: "frozen" | "tied" | "combination", v: [[index, coefficient], ...]}. */
export function listLaws(S) {
  const laws = S.frozen.map((b) => ({ kind: "frozen", v: [[b, 1]] }));
  for (const g of S.groups) for (const [b, s] of g.slice(1)) laws.push({ kind: "tied", v: [[g[0][0], 1], [b, -s]] });
  for (const [g, c] of S.dep) {
    let v = [[S.groups[g][0][0], 1], ...c.map(([f, a]) => [S.groups[f][0][0], -a])].sort((a, b) => a[0] - b[0]);
    let den = 1;                                        // use integer coefficients if they are small
    for (let d = 1; d <= 12; d++) if (v.every(([, a]) => Math.abs(a * d - Math.round(a * d)) < 1e-9)) { den = d; break; }
    const s = Math.sign(v[0][1]) * den;
    v = v.map(([b, a]) => { const w = a * s; return [b, Math.abs(w - Math.round(w)) < 1e-9 ? Math.round(w) : w]; });
    laws.push({ kind: "combination", v });
  }
  return laws;
}

/** Return the index set I and the rows of the matrix R with g = R g_I.  rows[b] = [[position in I, coefficient], ...]. */
export function reconstruction(S, p) {
  const I = S.free.map((g) => S.groups[g][0][0]).sort((a, b) => a - b), pos = new Map(I.map((b, k) => [b, k]));
  const rows = Array.from({ length: p }, () => []), dep = new Map(S.dep);
  S.groups.forEach((g, k) => {
    const base = dep.has(k) ? dep.get(k).map(([f, c]) => [pos.get(S.groups[f][0][0]), c]) : [[pos.get(g[0][0]), 1]];
    for (const [b, s] of g) rows[b] = base.map(([j, c]) => [j, s * c]).sort((x, y) => x[0] - y[0]);
  });
  return { I, rows };
}

function lawResidual(ir, laws, count = 4) {
  const probe = new Probe(ir, 99);
  let worst = 0;
  for (let t = 0; t < count; t++) {
    const g = probe.sample();
    let n = 0;
    for (const a of g) n += a * a;
    n = Math.sqrt(n);
    if (n < 1e-13) continue;
    for (const { v } of laws) {
      let d = 0, m = 0;
      for (const [b, c] of v) { d += c * g[b]; m += c * c; }
      worst = Math.max(worst, Math.abs(d) / (n * Math.sqrt(m)));
    }
  }
  return worst;
}

export function analyse(ir, { onProgress, force } = {}) {
  const t0 = performance.now(), p = ir.params.length, info = angleInfo(ir), dense = ir.n <= MAX_DENSE;
  const strings = ir.readout.kind === "probs" || ir.readout.outputs.every((t) => t.length <= 1);
  const notes = [];
  let S = null, method = "", complete = true, spanInfo = null;

  const D = ir.setting === "operator" && !info.nonlinear && force !== "probes" ? dress(ir) : { bad: -1 };
  if (D.rots) {
    const classes = pauliClasses(D.rots, readoutLetters(ir, D.F));
    const onlyTrained = D.rots.every((r) => info.lin.get(r.i)?.t.size > 0);
    if (strings && info.separate && onlyTrained) {
      const constant = [...info.lin.values()].every((L) => [...L.t.values()].every(isNum) && L.t.size === 1);
      if (constant) S = disjointStructure(ir, classes, D.rots, info);
      else if (p <= MAX_LINEAR_P) S = structure(liftedRows(ir, classes, D.rots, info).Q, p);
      if (S) method = "classes";
    }
    if (!S && !dense) {
      if (p > MAX_LINEAR_P) throw new Error(`This circuit has ${p} parameters and shared angles. The limit is ${MAX_LINEAR_P}.`);
      const low = liftedRows(ir, classes, D.rots, info);
      S = structure(low.Q, p); method = "classes"; complete = false;
      if (strings && info.separate && !onlyTrained) {    // data encodings: compare with the circuit at the data point 0
        const Z = dress(ir, true);
        if (Z.rots) {
          const up = liftedRows(ir, pauliClasses(Z.rots, readoutLetters(ir, Z.F)), Z.rots, info);
          if (up.rank === low.rank) complete = true;
        }
      }
      if (!complete) notes.push("bound");
    }
  }
  if (!S) {
    if (!dense) {
      throw new Error(ir.setting !== "operator"
        ? `A fixed input state must have a full simulation. The limit is ${MAX_DENSE} qubits, and this circuit has ${ir.n}.`
        : info.nonlinear
          ? `An angle is not linear in the parameters. This case must have a full simulation. The limit is ${MAX_DENSE} qubits, and this circuit has ${ir.n}.`
          : `This circuit has a gate that is not Clifford. This case must have a full simulation. The limit is ${MAX_DENSE} qubits, and this circuit has ${ir.n}.`);
    }
    spanInfo = probeSpan(ir, onProgress);
    S = structure(spanInfo.B.Q, p); method = "probes";
    if (spanInfo.B.minKept < 1e-6 || spanInfo.B.maxDropped > 1e-10) notes.push("precision");
  }

  const laws = listLaws(S), rec = reconstruction(S, p);
  const shared = !info.nonlinear && !info.separate;
  let status;                                           // what the theory says about completeness
  if (!complete) status = "bound";
  else if (ir.setting === "model") status = "model";
  else if (info.nonlinear) status = "nonlinear";
  else if (shared && !blockShared(ir, info)) status = "conjecture";
  else status = "complete";

  let residual = null;
  if (ir.n <= 10 && p > 0 && laws.length && ir.ops.length * (1 << ir.n) < 3e6) residual = lawResidual(ir, laws);
  return result(S, {
    p, q: laws.length, qAdam: laws.filter((l) => l.kind !== "combination").length, laws, I: rec.I, R: rec.rows,
    method, status, notes, shared, residual, samples: spanInfo?.samples ?? null, ms: performance.now() - t0,
  });
}
