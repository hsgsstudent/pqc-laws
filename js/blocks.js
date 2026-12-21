// Blocks of gates for the palette, readout presets and complete examples.
import { range, freshNames, makeOp } from "./model.js";

const fixed = (g, w) => ({ g, w, a: [] });
const ring = (n, r = 1) => (n < 2 ? [] : n === 2 ? [[0, 1]] : range(n).map((i) => [i, (i + r) % n]));
const chain = (n) => range(n - 1).map((i) => [i, i + 1]);
const column = (g) => (n, fresh) => range(n).map((q) => makeOp(g, [q], fresh));
const shared = (g, pairs, name) => pairs.map((w) => ({ g, w, a: [["p", name]] }));
export const strongLayer = (n, fresh, l = 0) => [...column("Rot")(n, fresh), ...(n < 2 ? [] : range(n).map((i) => fixed("CNOT", [i, (i + (l % (n - 1)) + 1) % n])))];

/** Blocks: make(n, fresh, count) returns gates.  count is the number of Rot columns in the circuit. */
export const BLOCKS = [
  { id: "strong", label: "Strong layer", title: "Rot on each qubit, then a CNOT ring. The ring distance increases with each layer.", make: strongLayer },
  { id: "hea", label: "RY RZ + CZ layer", title: "RY and RZ on each qubit, then CZ gates on neighbors", make: (n, f) => [...column("RY")(n, f), ...column("RZ")(n, f), ...chain(n).map((w) => fixed("CZ", w))] },
  { id: "qaoa", label: "QAOA layer", title: "RZZ on a ring with one shared angle, then RX with one shared angle", make: (n, f) => { const g = f(), b = f(); return [...shared("RZZ", ring(n), g), ...shared("RX", range(n).map((q) => [q]), b)]; } },
  { id: "tfim", label: "Ising layer", title: "RZZ on neighbors and RX on each qubit. Each gate has its own angle.", make: (n, f) => [...chain(n).map((w) => makeOp("RZZ", w, f)), ...column("RX")(n, f)] },
  { id: "rot", label: "Rot column", title: "Rot on each qubit", make: column("Rot") },
  { id: "rx", label: "RX column", title: "RX on each qubit", make: column("RX") },
  { id: "ry", label: "RY column", title: "RY on each qubit", make: column("RY") },
  { id: "rz", label: "RZ column", title: "RZ on each qubit", make: column("RZ") },
  { id: "h", label: "H column", title: "Hadamard on each qubit", make: (n) => range(n).map((q) => fixed("H", [q])) },
  { id: "cnotring", label: "CNOT ring", title: "CNOT from each qubit to the next qubit, with a closed ring", make: (n) => ring(n).map((w) => fixed("CNOT", w)) },
  { id: "cnotchain", label: "CNOT chain", title: "CNOT from each qubit to the next qubit", make: (n) => chain(n).map((w) => fixed("CNOT", w)) },
  { id: "czring", label: "CZ ring", title: "CZ on neighbors, with a closed ring", make: (n) => ring(n).map((w) => fixed("CZ", w)) },
  { id: "encode", label: "Data column", title: "RX(x) on each qubit: one data variable for each qubit", make: (n) => range(n).map((q) => ({ g: "RX", w: [q], a: [["d", `x${q + 1}`]] })) },
];

const all = (n, p) => range(n).map((q) => [q, p]);
export const READOUTS = [
  { id: "zz", label: "Z on all", title: "One output: the product of Z on all qubits", make: (n) => ({ kind: "pauli", outputs: [[[1, all(n, "Z")]]] }) },
  { id: "z1", label: "Z on one", title: "One output: Z on the first qubit", make: () => ({ kind: "pauli", outputs: [[[1, [[0, "Z"]]]]] }) },
  { id: "each", label: "Z on each", title: "n outputs: Z on each qubit", make: (n) => ({ kind: "pauli", outputs: range(n).map((q) => [[1, [[q, "Z"]]]]) }) },
  { id: "sumz", label: "Sum of Z", title: "One output: the sum of Z on all qubits", make: (n) => ({ kind: "pauli", outputs: [range(n).map((q) => [1, [[q, "Z"]]])] }) },
  { id: "tfim", label: "Ising energy", title: "Transverse-field Ising model on a chain", make: (n) => ({ kind: "pauli", outputs: [[...chain(n).map(([a, b]) => [1, [[a, "Z"], [b, "Z"]]]), ...range(n).map((q) => [1, [[q, "X"]]])]] }) },
  { id: "heis", label: "Heisenberg", title: "Heisenberg model on a chain", make: (n) => ({ kind: "pauli", outputs: [chain(n).flatMap(([a, b]) => ["X", "Y", "Z"].map((c) => [1, [[a, c], [b, c]]]))] }) },
  { id: "bits", label: "Bits", title: "The probabilities of the bits of all qubits", make: (n) => ({ kind: "probs", wires: range(n) }) },
];

const build = (n, layers, readout, extra = {}) => {
  const fresh = freshNames([]), ops = [];
  layers(ops, fresh);
  return { n, ops, readout: typeof readout === "string" ? READOUTS.find((r) => r.id === readout).make(n) : readout, setting: "operator", wires: null, name: "", ...extra };
};
const rep = (k, f) => { for (let i = 0; i < k; i++) f(i); };
/** All rotations of this circuit have the same Pauli string after the fixed gates move to the end.  Thus they are in one class,
 *  and the circuit has p - 1 laws.  This is the maximum for a readout that depends on the parameters. */
function oneClass(o, f) {
  const pauli = (word) => ({ g: "PAULI", w: range(4), pauli: word, a: [["p", f()]] });
  for (const [a, b] of [[1, 2], [2, 1]]) {
    o.push(pauli("ZZZZ"), fixed("CNOT", [0, 1]), fixed("CNOT", [3, 2]), makeOp("RZZ", [1, 2], f), fixed("CNOT", [a, b]), makeOp("RZ", [b], f), fixed("H", [b]), makeOp("RX", [b], f),
      fixed("CNOT", [b, a]), makeOp("RXX", [1, 2], f), fixed("CNOT", [1, 0]), fixed("CNOT", [2, 3]), pauli("XXXX"));
    if (a === 1) o.push(...range(4).map((q) => fixed("H", [q])));
  }
}
/** A quantum convolutional neural network.  Each convolution block has 15 parameters.  Each pooling block has 2 parameters, and
 *  its first qubit is the control.  The number of active qubits decreases from 10 to 1. */
function qcnn(o, f) {
  const gate = (g, ...w) => makeOp(g, w, f);
  const conv = (a, b) => o.push(gate("U3", a), gate("U3", b), fixed("CNOT", [a, b]), gate("RY", a), gate("RZ", b), fixed("CNOT", [b, a]), gate("RY", a), fixed("CNOT", [a, b]), gate("U3", a), gate("U3", b));
  const pool = (a, b) => o.push(gate("CRZ", a, b), fixed("X", [a]), gate("CRX", a, b));
  for (const [block, pairs] of [
    [conv, ring(10).filter(([a]) => a % 2 === 0)], [conv, ring(10).filter(([a]) => a % 2)], [pool, [[0, 1], [2, 3], [4, 5], [6, 7], [8, 9]]],
    [conv, [[1, 3], [5, 7], [3, 5], [7, 9], [9, 1]]], [pool, [[1, 5], [3, 7], [5, 9]]],
    [conv, [[5, 7], [7, 9], [9, 5]]], [pool, [[5, 7], [7, 9]]],
    [conv, [[7, 9], [9, 7]]], [pool, [[7, 9]]],
  ]) for (const [a, b] of pairs) block(a, b);
  o.push(gate("RX", 9), gate("RY", 9), gate("RZ", 9));
}
export const EXAMPLES = [
  { id: "strong", name: "Strongly entangling layers", note: "4 qubits, 3 layers, Z on all", make: () => build(4, (o, f) => rep(3, (l) => o.push(...strongLayer(4, f, l))), "zz") },
  { id: "most", name: "Maximum number of laws", note: "4 qubits, 11 laws for 12 parameters", make: () => build(4, oneClass, "z1") },
  { id: "hea", name: "Hardware-efficient ansatz", note: "4 qubits, RY RZ and CZ, Z on each", make: () => build(4, (o, f) => rep(3, () => o.push(...BLOCKS[1].make(4, f))), "each") },
  { id: "ising", name: "Ising ansatz, free angles", note: "5 qubits, Ising energy", make: () => build(5, (o, f) => rep(3, () => o.push(...BLOCKS[3].make(5, f))), "tfim") },
  { id: "qaoa", name: "QAOA on a ring", note: "Shared angles, sum of ZZ", make: () => build(4, (o, f) => { o.push(...range(4).map((q) => fixed("H", [q]))); rep(3, () => o.push(...BLOCKS[2].make(4, f))); }, { kind: "pauli", outputs: [ring(4).map(([a, b]) => [1, [[Math.min(a, b), "Z"], [Math.max(a, b), "Z"]]])] }, { setting: "state" }) },
  {
    id: "reupload", name: "Data re-uploading", note: "Angles w·x + b on 2 qubits",
    make: () => build(2, (o) => { let k = 0; rep(3, (l) => { rep(2, (q) => o.push({ g: "Rot", w: [q], a: range(3).map(() => { k++; return ["+", ["*", ["p", `w${k}`], ["d", `x${((k - 1) % 3) + 1}`]], ["p", `b${k}`]]; }) })); if (l < 2) o.push(fixed("CZ", [0, 1])); }); }, "zz"),
  },
  {
    id: "xy", name: "A law with four angles", note: "XY chain, 4 qubits, 3 layers",
    make: () => build(4, (o, f) => { rep(2, (l) => o.push(...strongLayer(4, f, l))); o.push(...BLOCKS.find((b) => b.id === "rot").make(4, f)); }, { kind: "pauli", outputs: [chain(4).flatMap(([a, b]) => ["X", "Y"].map((c) => [1, [[a, c], [b, c]]]))] }),
  },
  { id: "sqrt", name: "Gates that are not Clifford", note: "√iSWAP ring, 4 qubits", make: () => build(4, (o, f) => rep(2, () => { o.push(...range(4).map((q) => makeOp("Rot", [q], f))); o.push(...ring(4).map((w) => fixed("SISWAP", w))); }), "zz") },
  { id: "qcnn", name: "Convolutional network (QCNN)", note: "10 qubits, 325 parameters, bit of the last qubit", make: () => build(10, qcnn, { kind: "probs", wires: [9] }) },
  { id: "large", name: "A large circuit", note: "20 qubits, 10 layers, 600 parameters", make: () => build(20, (o, f) => rep(10, (l) => o.push(...strongLayer(20, f, l))), "zz") },
];
