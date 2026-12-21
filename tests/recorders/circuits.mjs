// The JavaScript part of run.py.  It reads JSON from the standard input and writes JSON to the standard output.
//   node circuits.mjs unitary   calculate the unitary of each recorded circuit with the gate library of the page
//   node circuits.mjs export    make random circuits, and write their PennyLane and Qiskit code and the correct unitary
import { GATES, expand } from "../../js/gates.js";
import { EXAMPLES } from "../../js/blocks.js";
import { analyse } from "../../js/engine/analyse.js";
import { Sim, rng } from "../../js/engine/sim.js";
import { mul, visit } from "../../js/expr.js";
import { normalise, toIR } from "../../js/model.js";
import { toPennyLane, toQiskit, reducedCode } from "../../js/codegen.js";

/** The columns of the unitary.  Qubit 0 is the most important bit, as in PennyLane. */
function unitary(sim, n) {
  const N = 1 << n, re = [], im = [], all = [...Array(N).keys()];
  const rev = (b) => { let r = 0; for (let q = 0; q < n; q++) if ((b >> q) & 1) r |= 1 << (n - 1 - q); return r; };
  for (const b of all) { const a = new Float64Array(N), c = new Float64Array(N); a[rev(b)] = 1; sim.forward(a, c); re.push(all.map((i) => a[rev(i)])); im.push(all.map((i) => c[rev(i)])); }
  return { re, im };
}

function recorded({ circuits, values }) {
  const out = {};
  for (const [key, { n, ops }] of Object.entries(circuits)) {
    const ir = ops.flatMap((o) => expand(o, mul)), kinds = new Map();
    for (const o of ir) if (o.t === "rot") visit(o.e, (kind, s) => kinds.set(s, kind));
    const params = [...kinds].filter(([, c]) => c === "p").map(([s]) => s), data = [...kinds].filter(([, c]) => c === "d").map(([s]) => s);
    const sim = new Sim({ n, params, data, ops: ir });
    sim.setAngles(params.map((s) => values[s]), data.map((s) => values[s]));
    out[key] = unitary(sim, n);
  }
  return out;
}

function exported() {
  const R = rng(5), names = Object.keys(GATES).filter((g) => GATES[g].n), n = 4, circuits = [], h = Math.SQRT1_2;
  const bell = { re: [h, 0, 0, h, 0, h, h, 0, 0, 0, 0, 0, 0, 0, 0, 0], im: [0, 0, 0, 0, 0, 0, 0, 0, 0, h, -h, 0, h, 0, 0, -h] };
  for (let t = 0; t < 60; t++) {
    const ops = []; let k = 0;
    const angle = () => { const u = R.u(), p = ["p", `θ${++k}`]; return u < 0.5 ? p : u < 0.65 ? ["+", ["*", 2, p], ["d", `x${1 + R.int(2)}`]] : u < 0.75 ? ["*", -0.5, ["p", `w[${k}]`]] : u < 0.85 ? ["f", "sin", p] : u < 0.95 ? Math.PI / 4 : ["/", p, 3.3]; };
    for (let j = 0; j < 12; j++) {
      const u = R.u(), w = [0, 1, 2, 3].sort(() => R.u() - 0.5);
      if (u < 0.08) ops.push({ g: "PAULI", w: w.slice(0, 3), pauli: ["XYZ", "ZZX", "YIX"][R.int(3)], a: [angle()] });
      else if (u < 0.16) ops.push({ g: "EXP", w: w.slice(0, 2), terms: [[0.5, "XX"], [-0.25, "YY"], [1, "ZZ"]], a: [angle()] });
      else if (u < 0.22) ops.push({ g: "MAT", w: w.slice(0, 2), a: [], mat: bell });
      else { const g = names[R.int(names.length)]; ops.push({ g, w: w.slice(0, GATES[g].n), a: Array.from({ length: GATES[g].a || 0 }, angle) }); }
    }
    const readout = [{ kind: "probs", wires: [0, 2] }, { kind: "pauli", outputs: [[[1, [[0, "Z"], [2, "X"]]]]] }, { kind: "pauli", outputs: [[[0.5, [[0, "Z"]]], [-1.25, [[1, "Y"], [3, "X"]]]], [[1, [[2, "Z"]]]]] }][t % 3];
    const s = normalise({ n, ops, wires: null, setting: "operator", readout }), ir = toIR(s), theta = ir.params.map(() => R.angle()), x = ir.data.map(() => R.angle()), sim = new Sim(ir);
    sim.setAngles(theta, x);
    circuits.push({ pennylane: toPennyLane(s), qiskit: toQiskit(s), theta, x, readout, ...unitary(sim, n) });
  }
  const reduced = EXAMPLES.filter((e) => !["qcnn", "large"].includes(e.id)).map((e) => { const s = normalise(e.make()), r = analyse(toIR(s)); return { id: e.id, pennylane: toPennyLane(s), code: reducedCode(s, r), p: r.p, q: r.q }; });
  return { circuits, reduced };
}

let text = "";
if (process.argv[2] === "unitary") for await (const part of process.stdin) text += part;
process.stdout.write(JSON.stringify(process.argv[2] === "unitary" ? recorded(JSON.parse(text)) : exported()));
