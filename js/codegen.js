// Write the circuit as PennyLane or Qiskit code, and write the laws as LaTeX, CSV, JSON and Python.
import { variablesOf, toIR } from "./model.js";
import { toPython, format, isNum, linear, fmtNum } from "./expr.js";

const PL = {
  H: "Hadamard", X: "PauliX", Y: "PauliY", Z: "PauliZ", S: "S", T: "T", SX: "SX", CNOT: "CNOT", CZ: "CZ", CY: "CY", CH: "CH", SWAP: "SWAP", ISWAP: "ISWAP", SISWAP: "SISWAP", ECR: "ECR",
  CCX: "Toffoli", CCZ: "CCZ", CSWAP: "CSWAP", RX: "RX", RY: "RY", RZ: "RZ", P: "PhaseShift", Rot: "Rot", U3: "U3", U2: "U2", RXX: "IsingXX", RYY: "IsingYY", RZZ: "IsingZZ", XY: "IsingXY",
  CRX: "CRX", CRY: "CRY", CRZ: "CRZ", CP: "ControlledPhaseShift", CRot: "CRot", G1: "SingleExcitation", G2: "DoubleExcitation",
};
const PL_INVERSE = { Sdg: "S", Tdg: "T", SXdg: "SX" };
const QK = {
  H: "h", X: "x", Y: "y", Z: "z", S: "s", Sdg: "sdg", T: "t", Tdg: "tdg", SX: "sx", SXdg: "sxdg", CNOT: "cx", CZ: "cz", CY: "cy", CH: "ch", SWAP: "swap", ISWAP: "iswap", ECR: "ecr",
  CCX: "ccx", CCZ: "ccz", CSWAP: "cswap", RX: "rx", RY: "ry", RZ: "rz", P: "p", U3: "u", RXX: "rxx", RYY: "ryy", RZZ: "rzz", RZX: "rzx", CRX: "crx", CRY: "cry", CRZ: "crz", CP: "cp", CU: "cu",
};
const num = (v) => String(+v.toPrecision(15));
const times = (c, a) => (c === 1 ? a : c === -1 ? `-${/^[\w[\]]+$/.test(a) ? a : `(${a})`}` : `${num(c)} * ${/^[\w[\]]+$/.test(a) ? a : `(${a})`}`);

function matrixText(mat) {
  const d = Math.sqrt(mat.re.length), z = (r, i) => (i === 0 ? num(r) : r === 0 ? `${num(i)}j` : `${num(r)}${i < 0 ? "-" : "+"}${num(Math.abs(i))}j`);
  return `[${Array.from({ length: d }, (_, a) => `[${Array.from({ length: d }, (_, b) => z(mat.re[a * d + b], mat.im[a * d + b])).join(", ")}]`).join(", ")}]`;
}
const DOUBLE = [["XXXY", -1], ["XXYX", -1], ["XYXX", 1], ["XYYY", -1], ["YXXX", 1], ["YXYY", -1], ["YYXY", 1], ["YYYX", 1]].map(([p, c]) => [c / 8, p]);
/** Gates without a name in a library, as Pauli rotations. */
const asTerms = { XY: [[-0.5, "XX"], [-0.5, "YY"]], G1: [[-0.5, "XY"], [0.5, "YX"]], G2: DOUBLE, RZX: [[1, "ZX"]] };

function context(state) {
  const { params, data } = variablesOf(state.ops);
  const pi = new Map(params.map((s, i) => [s, i])), di = new Map(data.map((s, i) => [s, i]));
  return { params, data, py: (e) => toPython(e, (k, s) => (k === "p" ? `theta[${pi.get(s)}]` : `x[${di.get(s)}]`)) };
}
const header = (names, label) => names.map((s, i) => [s, i]).filter(([s, i]) => s !== `θ${i + 1}` && s !== `x${i + 1}`).map(([s, i]) => `${label}[${i}] = ${s}`);
function legend(c) {
  const t = [...header(c.params, "theta"), ...header(c.data, "x")];
  return t.length ? ["# Names in the source circuit:", ...chunk(t, 6).map((r) => `#   ${r.join(", ")}`)] : [];
}
const chunk = (a, k) => Array.from({ length: Math.ceil(a.length / k) }, (_, i) => a.slice(i * k, i * k + k));

export function toPennyLane(state) {
  const c = context(state), body = [], r = state.readout;
  for (const o of state.ops) {
    const a = o.a.map(c.py), w = o.w.length === 1 ? `${o.w[0]}` : `[${o.w.join(", ")}]`;
    if (PL[o.g]) body.push(`qml.${PL[o.g]}(${[...a, `wires=${w}`].join(", ")})`);
    else if (PL_INVERSE[o.g]) body.push(`qml.adjoint(qml.${PL_INVERSE[o.g]}(wires=${w}))`);
    else if (o.g === "CU") body.push(`qml.ctrl(qml.U3(${a[0]}, ${a[1]}, ${a[2]}, wires=${o.w[1]}), control=${o.w[0]})`, `qml.PhaseShift(${a[3]}, wires=${o.w[0]})`);
    else if (o.g === "PAULI") body.push(`qml.PauliRot(${a[0]}, "${o.pauli}", wires=${w})`);
    else if (o.g === "MAT") body.push(`qml.QubitUnitary(np.array(${matrixText(o.mat)}), wires=${w})`);
    else for (const [k, p] of o.terms || asTerms[o.g]) { const keep = [...p].map((x, i) => [x, o.w[i]]).filter(([x]) => x !== "I"); body.push(`qml.PauliRot(${times(k, a[0])}, "${keep.map(([x]) => x).join("")}", wires=[${keep.map(([, q]) => q).join(", ")}])`); }
  }
  const term = (l) => (l.length ? l.map(([q, p]) => `qml.${p}(${q})`).join(" @ ") : "qml.I(0)");
  const obs = (t) => (t.length === 1 && t[0][0] === 1 ? term(t[0][1]) : t.map(([k, l]) => `${num(k)} * ${l.length > 1 ? `(${term(l)})` : term(l)}`).join(" + "));
  const ret = state.setting === "state" ? "qml.state()" : r.kind === "probs" ? `qml.probs(wires=[${r.wires.join(", ")}])` : r.outputs.length === 1 ? `qml.expval(${obs(r.outputs[0])})` : `[${r.outputs.map((t) => `qml.expval(${obs(t)})`).join(", ")}]`;
  const args = [c.params.length && "theta", c.data.length && "x"].filter(Boolean).join(", ");
  return [
    "import pennylane as qml", "from pennylane import numpy as np", "", ...legend(c), `dev = qml.device("default.qubit", wires=${state.n})`, "", "@qml.qnode(dev)", `def circuit(${args}):`,
    ...(body.length ? body : []).map((l) => `    ${l}`), `    return ${ret}`, "",
    ...(c.params.length ? [`theta = np.random.uniform(-np.pi, np.pi, ${c.params.length}, requires_grad=True)`] : []), ...(c.data.length ? [`x = np.random.uniform(-np.pi, np.pi, ${c.data.length}, requires_grad=False)`] : []),
    `print(circuit(${args}))`, "",
  ].join("\n");
}

export function toQiskit(state) {
  const c = context(state), body = [], need = new Set(), r = state.readout;
  const py = (e) => c.py(e).replace(/np\.(sin|cos|tan|exp|log|arcsin|arccos|arctan)\(/g, "np.$1(");
  const evolution = (k, p, w, a) => {                   // exp(-i k a P / 2); Qiskit writes the last qubit first
    const keep = [...p].map((x, i) => [x, w[i]]).filter(([x]) => x !== "I");
    need.add("evolution");
    body.push(`qc.append(PauliEvolutionGate(SparsePauliOp("${keep.map(([x]) => x).reverse().join("")}"), time=${times(k / 2, a)}), [${keep.map(([, q]) => q).join(", ")}])`);
  };
  for (const o of state.ops) {
    const a = o.a.map(py), w = o.w.join(", ");
    if (QK[o.g]) body.push(`qc.${QK[o.g]}(${[...a, w].join(", ")})`);
    else if (o.g === "Rot") body.push(`qc.rz(${a[0]}, ${w})`, `qc.ry(${a[1]}, ${w})`, `qc.rz(${a[2]}, ${w})`);
    else if (o.g === "U2") body.push(`qc.u(np.pi / 2, ${a[0]}, ${a[1]}, ${w})`);
    else if (o.g === "CRot") body.push(`qc.crz(${a[0]}, ${w})`, `qc.cry(${a[1]}, ${w})`, `qc.crz(${a[2]}, ${w})`);
    else if (o.g === "SISWAP") { need.add("xxyy"); body.push(`qc.append(XXPlusYYGate(-np.pi / 2), [${w}])`); }
    else if (o.g === "PAULI") evolution(1, o.pauli, o.w, a[0]);
    else if (o.g === "MAT") body.push(`qc.unitary(np.array(${matrixText(o.mat)}), [${[...o.w].reverse().join(", ")}])  # the first qubit is the least significant bit`);
    else for (const [k, p] of o.terms || asTerms[o.g]) evolution(k, p, o.w, a[0]);
  }
  const label = (l) => { const s = new Array(state.n).fill("I"); for (const [q, p] of l) s[state.n - 1 - q] = p; return s.join(""); };
  const probs = r.kind === "probs", any = state.setting === "state";
  const out = [
    "import numpy as np", "from qiskit import QuantumCircuit", ...(c.params.length || c.data.length ? ["from qiskit.circuit import ParameterVector"] : []),
    ...(need.has("evolution") ? ["from qiskit.circuit.library import PauliEvolutionGate"] : []), ...(need.has("xxyy") ? ["from qiskit.circuit.library import XXPlusYYGate"] : []),
    ...(need.has("evolution") || (!probs && !any) ? ["from qiskit.quantum_info import SparsePauliOp"] : []), "", ...legend(c),
    ...(c.params.length ? [`theta = ParameterVector("theta", ${c.params.length})`] : []), ...(c.data.length ? [`x = ParameterVector("x", ${c.data.length})`] : []),
    `qc = QuantumCircuit(${state.n}${probs && !any ? `, ${r.wires.length}` : ""})`, ...body,
  ];
  if (!any && probs) out.push(`qc.measure([${r.wires.join(", ")}], range(${r.wires.length}))`);
  else if (!any) {
    const o = r.outputs.map((t) => `SparsePauliOp([${t.map(([, l]) => `"${label(l)}"`).join(", ")}], [${t.map(([k]) => num(k)).join(", ")}])`);
    out.push("", o.length === 1 ? `observable = ${o[0]}` : `observables = [\n    ${o.join(",\n    ")},\n]`);
  }
  return `${out.join("\n")}\n`;
}

// ------------------------------------------------------------------------------------------------ laws
const LATEX = { θ: "\\theta", φ: "\\phi", ω: "\\omega", β: "\\beta", γ: "\\gamma", α: "\\alpha", λ: "\\lambda", δ: "\\delta", η: "\\eta", μ: "\\mu", ψ: "\\psi" };
export function splitName(s) {
  const m = /^(\p{L}+)_?(\d+(?:[_,]\d+)*)$/u.exec(s) || /^([\p{L}\p{N}_]+)\[(.*)\]$/u.exec(s);
  return m ? { base: m[1], sub: m[2].replaceAll("][", ",") } : { base: s, sub: "" };
}
const texName = (s) => { const { base, sub } = splitName(s), b = LATEX[base] || (base.length > 1 ? `\\mathrm{${base.replaceAll("_", "\\_")}}` : base); return sub ? `${b}_{${sub}}` : b; };
export const coefText = (c) => { const a = Math.abs(c); return Math.abs(a - 1) < 1e-12 ? "" : Number.isInteger(a) ? String(a) : String(+a.toPrecision(5)); };

export const lawText = (law, names, name = (s) => s, sep = " ") => law.v.map(([i, c], k) => `${k ? (c < 0 ? `${sep}-${sep}` : `${sep}+${sep}`) : c < 0 ? "-" : ""}${coefText(c) ? `${coefText(c)}*` : ""}${name(names[i])}`).join("");
export function lawsToLatex(res, names) {
  const line = (l) => `  ${l.v.map(([i, c], k) => `${k ? (c < 0 ? " - " : " + ") : c < 0 ? "-" : ""}${coefText(c)}${coefText(c) ? "\\," : ""}${texName(names[i])}`).join("")} &= \\mathrm{const}`;
  return `% ${res.q} conservation laws for ${res.p} parameters\n\\begin{align*}\n${res.laws.map(line).join(" \\\\\n")}\n\\end{align*}\n`;
}
export const lawsToCsv = (res, names) => `law,kind,expression,holds_with_adam\n${res.laws.map((l, k) => `${k + 1},${l.kind},"${lawText(l, names)}",${l.kind !== "combination"}`).join("\n")}\n`;
export const lawsToJson = (res, names) => JSON.stringify({
  parameters: names, p: res.p, q: res.q, q_adam: res.qAdam, status: res.status, method: res.method,
  laws: res.laws.map((l) => ({ kind: l.kind, coefficients: Object.fromEntries(l.v.map(([i, c]) => [names[i], c])) })),
  measured: res.I.map((i) => names[i]), reconstruction: Object.fromEntries(res.R.map((row, b) => [names[b], Object.fromEntries(row.map(([j, c]) => [names[res.I[j]], c]))])),
}, null, 1);

/** Python code for the training with p - q derivatives. */
export function reducedCode(state, res) {
  const ir = toIR(state), rows = [], cols = [], vals = [];
  res.R.forEach((row, b) => row.forEach(([j, c]) => { rows.push(b); cols.push(j); vals.push(c); }));
  const use = new Map(ir.params.map((s) => [s, []]));
  for (const o of ir.ops) {
    if (o.t !== "rot" || isNum(o.e)) continue;
    const L = linear(o.e);
    if (!L) { for (const u of use.values()) u.push(null); continue; }
    for (const [s, c] of L.t) use.get(s).push(c);
  }
  const single = [...use.values()].every((u) => u.length <= 1 && u.every(isNum)), scale = single ? ir.params.map((s) => Math.abs(use.get(s)[0] ?? 1)) : [];
  const one = single && scale.every((c) => c === 1);
  const wrap = (a) => chunk(a.map((v) => num(v)), 24).map((r) => r.join(", ")).join(",\n     ");
  const rule = single
    ? [
      "def partial(f, theta, k):", '    """The parameter-shift rule: one derivative from two runs of the circuit."""', "    e = np.zeros(p)",
      ...(one ? ["    e[k] = np.pi / 2", "    return (f(theta + e) - f(theta - e)) / 2"] : ["    e[k] = np.pi / (2 * scale[k])", "    return scale[k] * (f(theta + e) - f(theta - e)) / 2"]),
    ]
    : ["def partial(f, theta, k, h=1e-4):", '    """A placeholder.  Use the shift rule of your gates, because a parameter of this circuit is in more than one rotation."""', "    e = np.zeros(p)", "    e[k] = h", "    return (f(theta + e) - f(theta - e)) / (2 * h)"];
  return [
    "import numpy as np", "", `p = ${res.p}`, `I = [${wrap(res.I)}]  # the ${res.I.length} derivatives that you calculate`,
    ...(single && !one ? [`scale = [${wrap(scale)}]`] : []),
    "# g = R @ g_I gives all p derivatives", "R = np.zeros((p, len(I)))", `rows = [${wrap(rows)}]`, `cols = [${wrap(cols)}]`, `vals = [${wrap(vals)}]`, "R[rows, cols] = vals", "", "",
    ...rule, "", "", "def full_gradient(f, theta):", '    """f(theta) is an output of the circuit.  The result is equal to the full gradient of f."""', "    return R @ np.array([partial(f, theta, k) for k in I])", "", "",
    "# Use the result in each optimizer, for example Adam:", "def adam_step(theta, g, m, v, t, lr=0.01):", "    m, v = 0.9 * m + 0.1 * g, 0.999 * v + 0.001 * g**2",
    "    return theta - lr * (m / (1 - 0.9**t)) / (np.sqrt(v / (1 - 0.999**t)) + 1e-8), m, v", "",
  ].join("\n");
}
export { format, fmtNum };
