// The gate library.  A gate has a name, a number of wires and a number of angles.
//   mat:  a fixed unitary.  The first wire is the most significant bit.
//   seq:  a list of steps in time order.  A step is a rotation {p: "XZ", a: k, c: coefficient}, with the angle c * angle[k],
//         a fixed rotation {p, v: value}, or a fixed gate {g: gateName, w: [positions]}.

const h = Math.SQRT1_2;
const real = (m) => ({ re: m.flat(), im: m.flat().map(() => 0) });
const cplx = (m) => ({ re: m.flat().map((v) => (Array.isArray(v) ? v[0] : v)), im: m.flat().map((v) => (Array.isArray(v) ? v[1] : 0)) });
const i = [0, 1], mi = [0, -1];
const perm = (map) => { const d = map.length, re = new Array(d * d).fill(0); map.forEach((to, from) => { re[to * d + from] = 1; }); return { re, im: new Array(d * d).fill(0) }; };
const diag = (v) => { const d = v.length, re = new Array(d * d).fill(0), im = new Array(d * d).fill(0); v.forEach((z, k) => { re[k * d + k] = Array.isArray(z) ? z[0] : z; im[k * d + k] = Array.isArray(z) ? z[1] : 0; }); return { re, im }; };
const r = (p, a = 0, c = 1) => ({ p, a, c });

const CR = (x) => [r("I" + x, 0, 0.5), r("Z" + x, 0, -0.5)];
const CP = (a = 0, c = 1) => [r("ZI", a, c / 2), r("IZ", a, c / 2), r("ZZ", a, -c / 2)];
const DOUBLE = [["XXXY", -1], ["XXYX", -1], ["XYXX", 1], ["XYYY", -1], ["YXXX", 1], ["YXYY", -1], ["YYXY", 1], ["YYYX", 1]];

export const GATES = {
  // fixed gates on one qubit
  H: { n: 1, mat: real([[h, h], [h, -h]]), title: "Hadamard" },
  X: { n: 1, mat: real([[0, 1], [1, 0]]), title: "Pauli X" },
  Y: { n: 1, mat: cplx([[0, mi], [i, 0]]), title: "Pauli Y" },
  Z: { n: 1, mat: real([[1, 0], [0, -1]]), title: "Pauli Z" },
  S: { n: 1, mat: diag([1, i]), title: "S gate" },
  Sdg: { n: 1, mat: diag([1, mi]), label: "S†", title: "Inverse S gate" },
  T: { n: 1, mat: diag([1, [h, h]]), title: "T gate" },
  Tdg: { n: 1, mat: diag([1, [h, -h]]), label: "T†", title: "Inverse T gate" },
  SX: { n: 1, mat: cplx([[[0.5, 0.5], [0.5, -0.5]], [[0.5, -0.5], [0.5, 0.5]]]), label: "√X", title: "Square root of X" },
  SXdg: { n: 1, mat: cplx([[[0.5, -0.5], [0.5, 0.5]], [[0.5, 0.5], [0.5, -0.5]]]), label: "√X†", title: "Inverse square root of X" },
  // fixed gates on more qubits
  CNOT: { n: 2, mat: perm([0, 1, 3, 2]), draw: "c+", title: "CNOT" },
  CZ: { n: 2, mat: diag([1, 1, 1, -1]), draw: "cc", title: "Controlled Z" },
  CY: { n: 2, mat: cplx([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 0, mi], [0, 0, i, 0]]), draw: "cY", title: "Controlled Y" },
  CH: { n: 2, mat: real([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, h, h], [0, 0, h, -h]]), draw: "cH", title: "Controlled Hadamard" },
  SWAP: { n: 2, mat: perm([0, 2, 1, 3]), draw: "xx", title: "SWAP" },
  ISWAP: { n: 2, mat: cplx([[1, 0, 0, 0], [0, 0, i, 0], [0, i, 0, 0], [0, 0, 0, 1]]), label: "iSW", title: "iSWAP" },
  SISWAP: { n: 2, mat: cplx([[1, 0, 0, 0], [0, h, [0, h], 0], [0, [0, h], h, 0], [0, 0, 0, 1]]), label: "√iSW", title: "Square root of iSWAP" },
  ECR: { n: 2, mat: cplx([[0, 0, h, [0, h]], [0, 0, [0, h], h], [h, [0, -h], 0, 0], [[0, -h], h, 0, 0]]), title: "Echoed cross-resonance" },
  CCX: { n: 3, mat: perm([0, 1, 2, 3, 4, 5, 7, 6]), draw: "cc+", title: "Toffoli" },
  CCZ: { n: 3, mat: diag([1, 1, 1, 1, 1, 1, 1, -1]), draw: "ccc", title: "Doubly controlled Z" },
  CSWAP: { n: 3, mat: perm([0, 1, 2, 3, 4, 6, 5, 7]), draw: "cxx", title: "Controlled SWAP" },
  // rotations
  RX: { n: 1, a: 1, seq: [r("X")], title: "Rotation about X" },
  RY: { n: 1, a: 1, seq: [r("Y")], title: "Rotation about Y" },
  RZ: { n: 1, a: 1, seq: [r("Z")], title: "Rotation about Z" },
  P: { n: 1, a: 1, seq: [r("Z")], title: "Phase gate" },
  Rot: { n: 1, a: 3, seq: [r("Z", 0), r("Y", 1), r("Z", 2)], title: "Rotation RZ·RY·RZ", args: ["φ", "θ", "ω"] },
  U3: { n: 1, a: 3, seq: [r("Z", 2), r("Y", 0), r("Z", 1)], title: "U3(θ, φ, λ)", args: ["θ", "φ", "λ"] },
  U2: { n: 1, a: 2, seq: [r("Z", 1), { p: "Y", v: Math.PI / 2 }, r("Z", 0)], title: "U2(φ, λ)", args: ["φ", "λ"] },
  RXX: { n: 2, a: 1, seq: [r("XX")], title: "Two-qubit rotation XX" },
  RYY: { n: 2, a: 1, seq: [r("YY")], title: "Two-qubit rotation YY" },
  RZZ: { n: 2, a: 1, seq: [r("ZZ")], title: "Two-qubit rotation ZZ" },
  RZX: { n: 2, a: 1, seq: [r("ZX")], title: "Two-qubit rotation ZX" },
  XY: { n: 2, a: 1, seq: [r("XX", 0, -0.5), r("YY", 0, -0.5)], title: "XY interaction" },
  CRX: { n: 2, a: 1, seq: CR("X"), draw: "cR", tl: "RX", title: "Controlled RX" },
  CRY: { n: 2, a: 1, seq: CR("Y"), draw: "cR", tl: "RY", title: "Controlled RY" },
  CRZ: { n: 2, a: 1, seq: CR("Z"), draw: "cR", tl: "RZ", title: "Controlled RZ" },
  CP: { n: 2, a: 1, seq: CP(), draw: "cR", tl: "P", title: "Controlled phase" },
  CRot: { n: 2, a: 3, seq: [...CR("Z"), ...CR("Y").map((s) => ({ ...s, a: 1 })), ...CR("Z").map((s) => ({ ...s, a: 2 }))], draw: "cR", tl: "Rot", title: "Controlled Rot", args: ["φ", "θ", "ω"] },
  CU: {
    n: 2, a: 4, draw: "cR", tl: "U", title: "Controlled U(θ, φ, λ, γ)", args: ["θ", "φ", "λ", "γ"],
    seq: [...CR("Z").map((s) => ({ ...s, a: 2 })), ...CR("Y"), ...CR("Z").map((s) => ({ ...s, a: 1 })), r("ZI", 3, 1), r("ZI", 1, 0.5), r("ZI", 2, 0.5)],
  },
  G1: { n: 2, a: 1, seq: [r("XY", 0, -0.5), r("YX", 0, 0.5)], label: "G", title: "Single excitation" },
  G2: { n: 4, a: 1, seq: DOUBLE.map(([p, s]) => r(p, 0, s / 8)), label: "G²", title: "Double excitation" },
  // gates with their own data: the operation has a field "pauli", "terms" or "mat"
  PAULI: { a: 1, title: "Pauli rotation" },
  EXP: { a: 1, title: "Product of commuting Pauli rotations" },
  MAT: { a: 0, title: "Unitary matrix" },
};

export const isRotation = (g) => (GATES[g].a || 0) > 0;

/** Expand one operation {g, w, a: [expression]} into steps of the internal representation. */
export function expand(op, mulExpr) {
  const G = GATES[op.g];
  if (!G) throw new Error(`The gate ${op.g} is not in the library.`);
  const list = (s) => [...s].map((c, k) => [op.w[k], c]).filter(([, c]) => c !== "I");
  if (op.g === "PAULI") return [{ t: "rot", p: list(op.pauli), e: op.a[0] }];
  if (op.g === "EXP") return op.terms.map(([c, s]) => ({ t: "rot", p: list(s), e: mulExpr(c, op.a[0]) }));
  if (op.g === "MAT") return [{ t: "fix", w: op.w, re: op.mat.re, im: op.mat.im }];
  if (G.mat) return [{ t: "fix", w: op.w, re: G.mat.re, im: G.mat.im }];
  return G.seq.map((s) => ({ t: "rot", p: list(s.p), e: "v" in s ? s.v : mulExpr(s.c, op.a[s.a]) }));
}
