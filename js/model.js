// The circuit model: a list of gates in time order, a readout and the setting.  All functions return new objects.
import { GATES, expand, isRotation } from "./gates.js";
import { mul, visit, rename, canonical, FUNCTIONS } from "./expr.js";

export const MAX_WIRES = 64, MAX_OPS = 6000;
let counter = 1;
export const newId = () => `g${counter++}`;
const AUTO = /^θ(\d+)$/;

export const emptyState = (n = 4) => ({ n, wires: null, ops: [], readout: { kind: "pauli", outputs: [[[1, range(n).map((q) => [q, "Z"])]]] }, setting: "operator", name: "" });
export const range = (n) => [...Array(n).keys()];

/** Put each gate in the first free column.  Return {col: [column of each gate], count}. */
export function layout(ops, n) {
  const next = new Array(n).fill(0), col = [];
  let count = 0;
  for (const o of ops) {
    const lo = Math.min(...o.w), hi = Math.max(...o.w);
    let c = 0;
    for (let q = lo; q <= hi; q++) c = Math.max(c, next[q]);
    for (let q = lo; q <= hi; q++) next[q] = c + 1;
    col.push(c);
    count = Math.max(count, c + 1);
  }
  return { col, count };
}

/** Find the list position for a gate that the user puts at column c on the given wires. */
export function insertionIndex(ops, n, c, wires) {
  const { col } = layout(ops, n), lo = Math.min(...wires), hi = Math.max(...wires);
  for (let i = 0; i < ops.length; i++) {
    const a = Math.min(...ops[i].w), b = Math.max(...ops[i].w);
    if (col[i] >= c && a <= hi && b >= lo) return i;
  }
  return ops.length;
}

/** Names of the parameters and of the data variables, in the sequence of the circuit. */
export function variablesOf(ops) {
  const p = new Map(), d = new Map();
  ops.forEach((o, i) => o.a.forEach((e, k) => visit(e, (kind, s) => {
    const m = kind === "p" ? p : d;
    if (!m.has(s)) m.set(s, []);
    m.get(s).push([i, k]);
  })));
  return { params: [...p.keys()], data: [...d.keys()], useP: p, useD: d };
}

/** Give a new name for a parameter: θ1, θ2, ... */
export function freshNames(ops) {
  let k = 0;
  for (const s of variablesOf(ops).params) { const m = AUTO.exec(s); if (m) k = Math.max(k, +m[1]); }
  return () => `θ${++k}`;
}
/** Number the automatic names again in the sequence of the circuit. */
function renumber(ops) {
  const map = new Map();
  for (const s of variablesOf(ops).params) if (AUTO.test(s)) map.set(s, `θ${map.size + 1}`);
  if ([...map].every(([a, b]) => a === b)) return ops;
  return ops.map((o) => (o.a.length ? { ...o, a: o.a.map((e) => rename(e, (k, s) => [k, k === "p" && map.has(s) ? map.get(s) : s])) } : o));
}

/** Make a state that obeys all rules: correct wires, ids and names. */
export function normalise(s) {
  const n = Math.max(1, Math.min(MAX_WIRES, s.n));
  let ops = s.ops.filter((o) => o.w.every((q) => q < n)).map((o) => (o.id ? o : { ...o, id: newId() }));
  ops = renumber(ops);
  let r = s.readout;
  if (r.kind === "pauli") {
    const outputs = r.outputs.map((t) => t.map(([c, l]) => [c, l.filter(([q]) => q < n).sort((a, b) => a[0] - b[0])]));
    r = { kind: "pauli", outputs: outputs.length ? outputs : [[[1, []]]] };
  } else r = { kind: "probs", wires: r.wires.filter((q) => q < n).sort((a, b) => a - b) };
  return { ...s, n, ops, readout: r, wires: s.wires && s.wires.length === n ? s.wires : null };
}

/** Change the state into the internal representation of the engine. */
export function toIR(s) {
  const { params, data } = variablesOf(s.ops), ops = [], origin = [];
  s.ops.forEach((o, i) => expand(o, mul).forEach((step) => { ops.push(step); origin.push(i); }));
  const r = s.readout;
  const readout = r.kind === "probs" ? { kind: "probs", wires: r.wires }
    : { kind: "pauli", outputs: r.outputs.map((t) => t.filter(([c, l]) => c !== 0 && l.length)).filter((t) => t.length) };
  return { n: s.n, params, data, setting: s.setting, ops, readout, origin };
}

/** Tell if the readout gives information. */
export const readoutEmpty = (s) => s.setting !== "state" && (s.readout.kind === "probs" ? !s.readout.wires.length : !s.readout.outputs.some((t) => t.some(([c, l]) => c !== 0 && l.length)));

// ------------------------------------------------------------------------------------------------ edits
export function makeOp(g, w, fresh, dataName) {
  const k = GATES[g].a || 0;
  return { id: newId(), g, w, a: range(k).map(() => (dataName ? ["d", dataName()] : ["p", fresh()])) };
}
/** Copy gates and give new parameters to the copies. */
export function cloneOps(ops, fresh, keepNames = false) {
  const map = new Map();
  return ops.map((o) => ({
    ...o, id: newId(),
    a: keepNames ? o.a : o.a.map((e) => rename(e, (k, s) => { if (k !== "p") return [k, s]; if (!map.has(s)) map.set(s, fresh()); return [k, map.get(s)]; })),
  }));
}
export function insertOps(s, index, ops) { return { ...s, ops: [...s.ops.slice(0, index), ...ops, ...s.ops.slice(index)] }; }
export function removeOps(s, ids) { return { ...s, ops: s.ops.filter((o) => !ids.has(o.id)) }; }
export function updateOp(s, id, patch) { return { ...s, ops: s.ops.map((o) => (o.id === id ? { ...o, ...patch } : o)) }; }

/** Add a wire at the end, or delete wire q with its gates. */
export function addWire(s) {
  if (s.n >= MAX_WIRES) return s;
  const r = s.readout, full = r.kind === "pauli" && r.outputs.length === 1 && r.outputs[0].length === 1 && s.n > 0
    && r.outputs[0][0][1].length === s.n && r.outputs[0][0][1].every(([, c]) => c === "Z");
  const all = r.kind === "probs" && r.wires.length === s.n;
  return { ...s, n: s.n + 1, wires: null, readout: full ? { kind: "pauli", outputs: [[[r.outputs[0][0][0], [...r.outputs[0][0][1], [s.n, "Z"]]]]] } : all ? { kind: "probs", wires: [...r.wires, s.n] } : r };
}
export function removeWire(s, q) {
  if (s.n <= 1) return s;
  const move = (w) => (w > q ? w - 1 : w), r = s.readout;
  return {
    ...s, n: s.n - 1, wires: s.wires ? s.wires.filter((_, i) => i !== q) : null,
    ops: s.ops.filter((o) => !o.w.includes(q)).map((o) => ({ ...o, w: o.w.map(move) })),
    readout: r.kind === "probs" ? { kind: "probs", wires: r.wires.filter((w) => w !== q).map(move) }
      : { kind: "pauli", outputs: r.outputs.map((t) => t.map(([c, l]) => [c, l.filter(([w]) => w !== q).map(([w, p]) => [move(w), p])])) },
  };
}

// ------------------------------------------------------------------------------------------------ save and load
const plain = (e) => {                                  // make sure that an expression from a file or a link is correct
  if (typeof e === "number") { if (!Number.isFinite(e)) throw new Error("An angle is not a finite number."); return e; }
  if (!Array.isArray(e)) throw new Error("An angle has an incorrect format.");
  const [t, a, b] = e;
  if ((t === "p" || t === "d") && typeof a === "string" && /^[\p{L}_][\p{L}\p{N}_,.[\]\s-]{0,60}$/u.test(a)) return [t, canonical(a)];
  if (t === "f" && FUNCTIONS.includes(a)) return ["f", a, plain(b)];
  if (t === "-") return ["-", plain(a)];
  if (["+", "*", "/", "^"].includes(t)) return [t, plain(a), plain(b)];
  throw new Error("An angle has an incorrect format.");
};
const PAULI = /^[IXYZ]+$/;
export function serialise(s) {
  return {
    v: 1, n: s.n, name: s.name || undefined, wires: s.wires || undefined, setting: s.setting, readout: s.readout,
    ops: s.ops.map(({ g, w, a, pauli, terms, mat, label }) => ({ g, w, a, pauli, terms, mat, label })),
  };
}
/** Read a circuit from data that can come from a different person.  Throw an error if the data is not correct. */
export function deserialise(d) {
  const int = (x, lo, hi) => { if (!Number.isInteger(x) || x < lo || x > hi) throw new Error("The circuit data has an incorrect number."); return x; };
  const wire = (q) => int(q, 0, n - 1);
  const num = (x) => { if (typeof x !== "number" || !Number.isFinite(x)) throw new Error("The circuit data has an incorrect number."); return x; };
  const n = int(d.n, 1, MAX_WIRES);
  if (!Array.isArray(d.ops) || d.ops.length > MAX_OPS) throw new Error(`The circuit has too many gates. The limit is ${MAX_OPS}.`);
  const ops = d.ops.map((o) => {
    const G = Object.hasOwn(GATES, o.g) ? GATES[o.g] : null;
    if (!G) throw new Error("The circuit has a gate that is not in the library.");
    const w = o.w.map(wire);
    if (new Set(w).size !== w.length || !w.length || (G.n && w.length !== G.n)) throw new Error(`The gate ${o.g} has incorrect qubits.`);
    const a = (o.a || []).map(plain);
    if (a.length !== (G.a || 0)) throw new Error(`The gate ${o.g} has an incorrect number of angles.`);
    const out = { id: newId(), g: o.g, w, a };
    if (o.label) out.label = String(o.label).slice(0, 12);
    if (o.g === "PAULI") { if (!PAULI.test(o.pauli) || o.pauli.length !== w.length) throw new Error("A Pauli rotation has an incorrect string."); out.pauli = o.pauli; }
    if (o.g === "EXP") out.terms = o.terms.map(([c, p]) => { if (!PAULI.test(p) || p.length !== w.length) throw new Error("A Pauli rotation has an incorrect string."); return [num(c), p]; });
    if (o.g === "MAT") {
      const N = 4 ** w.length;
      if (o.mat.re.length !== N || o.mat.im.length !== N) throw new Error("A matrix has an incorrect size.");
      out.mat = { re: o.mat.re.map(num), im: o.mat.im.map(num) };
    }
    return out;
  });
  const r = d.readout;
  const readout = r.kind === "probs" ? { kind: "probs", wires: [...new Set(r.wires.map(wire))] }
    : { kind: "pauli", outputs: r.outputs.map((t) => t.map(([c, l]) => [num(c), l.map(([q, p]) => { if (!/^[XYZ]$/.test(p)) throw new Error("The readout has an incorrect letter."); return [wire(q), p]; })])) };
  return normalise({
    n, ops, readout, name: String(d.name || "").slice(0, 80), setting: ["operator", "state", "model"].includes(d.setting) ? d.setting : "operator",
    wires: Array.isArray(d.wires) && d.wires.length === n ? d.wires.map((x) => String(x).slice(0, 12)) : null,
  });
}

// ------------------------------------------------------------------------------------------------ store with undo
export class Store {
  constructor(state) { this.state = normalise(state); this.past = []; this.future = []; this.listeners = []; this.tag = null; }
  subscribe(fn) { this.listeners.push(fn); }
  emit() { for (const f of this.listeners) f(this.state); }
  /** Change the state.  Changes with the same tag (for example text input in one field) make one undo step. */
  set(next, tag = null) {
    const s = normalise(typeof next === "function" ? next(this.state) : next);
    if (!(tag && tag === this.tag)) { this.past.push(this.state); if (this.past.length > 200) this.past.shift(); }
    this.tag = tag; this.future = []; this.state = s; this.emit();
  }
  undo() { if (!this.past.length) return; this.future.push(this.state); this.state = this.past.pop(); this.tag = null; this.emit(); }
  redo() { if (!this.future.length) return; this.past.push(this.state); this.state = this.future.pop(); this.tag = null; this.emit(); }
}
export { isRotation };
