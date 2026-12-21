// Tests of the engine and of the circuit model.  They use only Node 20 or later:  node tests/run.mjs
import { analyse } from "../js/engine/analyse.js";
import { train } from "../js/engine/train.js";
import { rng } from "../js/engine/sim.js";
import { evaluate, parse, toText, add, mul } from "../js/expr.js";
import { GATES } from "../js/gates.js";
import { EXAMPLES, READOUTS, BLOCKS } from "../js/blocks.js";
import { normalise, toIR, serialise, deserialise, variablesOf, range, layout, insertionIndex } from "../js/model.js";
import { toPennyLane, toQiskit, lawsToLatex, lawsToCsv, lawsToJson, reducedCode } from "../js/codegen.js";
import { encodeLink, decodeLink } from "../js/share.js";
import { compose } from "../js/ui/feedback.js";
import { FEEDBACK_EMAIL, VISITS } from "../js/config.js";
import { visitors } from "../js/ui/visits.js";

let failed = 0, total = 0;
function test(name, fn) {
  const t = performance.now();
  return Promise.resolve().then(fn).then((note) => console.log(`ok    ${name}${note ? `: ${note}` : ""} (${Math.round(performance.now() - t)} ms)`), (e) => { failed++; console.log(`FAIL  ${name}: ${e.message}`); }).finally(() => { total++; });
}
const same = (a, b, what) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${what}: ${x}, but the correct value is ${y}`); };

/** The strongly entangling circuit in the internal representation, with an optional data column before each layer. */
function strong(n, L, readout, { data = null, ent = "CNOT" } = {}) {
  const ops = [], params = [], fixed = GATES[ent === "CP" ? "CZ" : ent].mat, c = Math.SQRT1_2;
  const cp = { re: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, c], im: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, c] };
  const M = ent === "CP" ? cp : fixed;
  for (let l = 0; l < L; l++) {
    if (data) for (const q of range(n)) ops.push({ t: "rot", p: [[q, data]], e: ["d", `x${q}`] });
    for (const q of range(n)) for (const P of "ZYZ") { params.push(`θ${params.length + 1}`); ops.push({ t: "rot", p: [[q, P]], e: ["p", params.at(-1)] }); }
    for (const q of range(n)) ops.push({ t: "fix", w: [q, (q + (l % (n - 1)) + 1) % n], re: M.re, im: M.im });
  }
  return { n, params, data: data ? range(n).map((q) => `x${q}`) : [], setting: "operator", ops, readout };
}
const Zn = (n) => ({ kind: "pauli", outputs: [[[1, range(n).map((q) => [q, "Z"])]]] }), Z1 = () => ({ kind: "pauli", outputs: [[[1, [[0, "Z"]]]]] });
const sumZ = (n) => ({ kind: "pauli", outputs: [range(n).map((q) => [1, [[q, "Z"]]])] });
const pairs = (n, s) => range(n - 1).flatMap((q) => [...s].map((c) => [1, [[q, c], [q + 1, c]]]));
const tfim = (n) => ({ kind: "pauli", outputs: [[...pairs(n, "Z"), ...range(n).map((q) => [0.7, [[q, "X"]]])]] }), heisenberg = (n) => ({ kind: "pauli", outputs: [pairs(n, "XYZ")] });
const row = (n, L, readout, o) => range(L).map((l) => analyse(strong(n, l + 1, readout(n), o)).q);

// Known numbers of laws of the strongly entangling circuit.
const Q_ZN = { 2: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13], 3: [7, 8, 7, 8, 7, 8, 7, 8, 7, 8], 4: [8, 9, 17, 10, 11, 19, 12, 13, 21, 14], 5: [11, 15, 12, 21, 11, 15, 12, 21, 11, 15], 6: [12, 19, 13, 22, 29, 15, 22, 16, 25, 32], 7: [15, 17, 17, 16, 25, 34, 15, 17, 17, 16], 8: [16, 18, 23, 17, 27, 32, 46, 20, 22, 27] };
const Q_SUM = { 2: [2, 3, 4, 5, 6, 7], 3: [3, 3, 3, 3, 3, 3], 4: [4, 4, 6, 6, 6, 8], 5: [5, 5, 5, 5, 5, 5] }, Q_TFIM = { 2: [0, 1, 2, 3, 4, 5], 3: [0, 0, 0, 0, 0, 0], 4: [0, 0, 2, 2, 2, 4], 5: [0, 0, 0, 0, 0, 0] };
const Q_HEIS = { 2: [1, 2, 3, 4, 5, 6], 3: [3, 3, 3, 3, 3, 3], 4: [0, 0, 3, 2, 2, 5], 5: [0, 0, 0, 1, 0, 0] };
const Q_DATA = { zn: { 2: [4, 4, 4, 4], 3: [7, 8, 7, 8], 4: [8, 9, 16, 8] }, sum: { 2: [2, 2, 2, 2], 3: [3, 3, 3, 3], 4: [4, 4, 4, 4] } };
const table = (T, readout, o) => { for (const [n, r] of Object.entries(T)) same(row(+n, r.length, readout, o), r, `n = ${n}`); return `${Object.values(T).flat().length} circuits`; };

await test("readout Z on all qubits", () => table(Q_ZN, Zn));
await test("readout sum of Z", () => table(Q_SUM, sumZ));
await test("readout Ising energy", () => table(Q_TFIM, tfim));
await test("readout Heisenberg energy", () => table(Q_HEIS, heisenberg));
await test("data column RY, readout Z on all qubits", () => table(Q_DATA.zn, Zn, { data: "Y" }));
await test("data column RX, readout Z on all qubits", () => table(Q_DATA.zn, Zn, { data: "X" }));
await test("data column RY, readout sum of Z", () => table(Q_DATA.sum, sumZ, { data: "Y" }));
await test("controlled-phase rings give q = n L", () => { for (const n of [2, 3, 4]) same(row(n, 4, Zn, { ent: "CP" }), range(4).map((l) => n * (l + 1)), `n = ${n}`); });
await test("large circuits", () => { for (const [n, a, b] of [[32, 83, 147], [64, 139, 289], [128, 278, 531]]) { same(analyse(strong(n, 10, Zn(n))).q, a, `n = ${n}`); same(analyse(strong(n, 10, Z1())).q, b, `n = ${n}, readout Z on one qubit`); } return "up to 128 qubits and 3840 parameters"; });

// The two methods must give the same law space for random circuits.
function rank(rows, p) {
  const a = rows.map((r) => Float64Array.from(r)); let k = 0;
  for (let c = 0; c < p && k < a.length; c++) {
    let b = k; for (let i = k; i < a.length; i++) if (Math.abs(a[i][c]) > Math.abs(a[b][c])) b = i;
    if (Math.abs(a[b][c]) < 1e-8) continue;
    [a[k], a[b]] = [a[b], a[k]];
    for (let i = 0; i < a.length; i++) if (i !== k) { const f = a[i][c] / a[k][c]; if (f) for (let j = c; j < p; j++) a[i][j] -= f * a[k][j]; }
    k++;
  }
  return k;
}
const dense = (r) => r.laws.map((l) => { const v = new Array(r.p).fill(0); for (const [i, c] of l.v) v[i] = c; return v; });
await test("the two methods agree on random circuits", () => {
  const R = rng(11), one = ["H", "S", "X", "SX", "Sdg"], two = ["CNOT", "CZ", "SWAP", "ISWAP", "CY", "ECR"];
  let laws = 0;
  for (let t = 0; t < 150; t++) {
    const n = 2 + R.int(3), ops = [], m = 4 + R.int(16);
    for (let i = 0; i < m; i++) {
      const w = range(n).sort(() => R.u() - 0.5), u = R.u();
      if (u < 0.6) ops.push({ g: ["RX", "RY", "RZ"][R.int(3)], w: w.slice(0, 1), a: [R.u() < 0.15 ? ["d", "x1"] : R.u() < 0.2 ? ["*", -2, ["p", `a${i}`]] : ["p", `a${i}`]] });
      else if (u < 0.7) ops.push({ g: ["RXX", "RZZ", "RZX"][R.int(3)], w: w.slice(0, 2), a: [["p", `a${i}`]] });
      else if (u < 0.82) ops.push({ g: one[R.int(5)], w: w.slice(0, 1), a: [] });
      else ops.push({ g: two[R.int(6)], w: w.slice(0, 2), a: [] });
    }
    const letters = range(n).map((q) => [q, "IXYZ"[R.int(4)]]).filter(([, c]) => c !== "I");
    const ir = toIR(normalise({ n, ops, wires: null, setting: "operator", readout: t % 4 ? { kind: "pauli", outputs: [[[1, letters.length ? letters : [[0, "Z"]]]]] } : { kind: "probs", wires: [0] } }));
    if (!ir.params.length) continue;
    const a = analyse(ir), b = analyse(ir, { force: "probes" });
    const kinds = (x) => ["frozen", "tied", "combination"].map((k) => x.laws.filter((l) => l.kind === k).length);
    same([a.q, kinds(a)], [b.q, kinds(b)], `circuit ${t}, ${a.method}`); same(rank([...dense(a), ...dense(b)], a.p), a.q, `law space of circuit ${t}`);
    if ((a.residual ?? 0) > 1e-9) throw new Error(`circuit ${t} has the residual ${a.residual}`);
    laws += a.q;
  }
  return `${laws} laws`;
});
await test("p - q derivatives give the same training", () => {
  for (const id of ["strong", "most", "xy", "sqrt", "reupload"]) {
    const ir = toIR(normalise(EXAMPLES.find((e) => e.id === id).make())), r = analyse(ir);
    for (const optimizer of ["sgd", "adam"]) {
      const t = train(ir, r, { optimizer, steps: 40 });
      if (t.gap > 1e-7) throw new Error(`${id} with ${optimizer}: the difference is ${t.gap}`);
      const error = Math.max(...t.error), size = Math.max(...t.size);
      if (error > 1e-12 || size < 1e-3) throw new Error(`${id} with ${optimizer}: the error of the laws is ${error}, and the largest derivative is ${size}`);
      if (optimizer === "sgd" && t.drift.at(-1) > 1e-10) throw new Error(`${id}: a law moves by ${t.drift.at(-1)}`);
    }
  }
});
const solved = new Map();                                // the results of the examples, for two tests
await test("example circuits", () => { const q = Object.fromEntries(EXAMPLES.map((e) => { const r = analyse(toIR(normalise(e.make()))); solved.set(e.id, r); return [e.id, [r.p, r.q, r.status]]; })); same([q.strong, q.most, q.reupload, q.xy, q.qcnn, q.large], [[36, 17, "complete"], [12, 11, "complete"], [36, 8, "complete"], [36, 3, "complete"], [325, 30, "complete"], [600, 41, "complete"]], "p, q and status"); same(Object.values(q).every(([p, n]) => n <= p - 1), true, "maximum p - 1"); });
await test("text of expressions", () => {
  const R = rng(3), leaf = () => [["p", `θ${1 + R.int(3)}`], ["d", "x1"], 1 / 3, -2, Math.PI / 4, 2 * Math.PI, 0.3, 1.7320508][R.int(8)];
  const make = (d) => { const u = R.u(); return d < 1 || u < 0.3 ? leaf() : u < 0.5 ? add(make(d - 1), make(d - 1)) : u < 0.75 ? mul(make(d - 1), make(d - 1)) : u < 0.85 ? ["/", make(d - 1), make(d - 1)] : u < 0.92 ? ["^", make(d - 1), 2] : ["f", "sin", make(d - 1)]; };
  const env = { p: (s) => 0.3 + 0.37 * +s[1], d: () => 1.21 };
  // A division by a number that is almost zero makes the rounding errors large.  The test does not use these expressions.
  const stable = (e) => !Array.isArray(e) || e[0] === "p" || e[0] === "d" || (e.slice(1).every(stable) && (e[0] !== "/" || Math.abs(evaluate(e[2], env)) > 1e-3));
  let used = 0;
  for (let i = 0; i < 4000; i++) { const e = make(4); if (!stable(e)) continue; used++; const a = evaluate(e, env), b = evaluate(parse(toText(e), (s) => (s[0] === "x" ? "d" : "p")), env); if (Number.isFinite(a) && Math.abs(a - b) > 1e-9 * (1 + Math.abs(a))) throw new Error(`${toText(e)}: ${a} and ${b}`); }
  for (const t of ["", "2*(", "θ1 +", "a $ b", "1 2", "sin("]) { let ok = false; try { parse(t, () => "p"); } catch { ok = true; } if (!ok && t !== "1 2") throw new Error(`"${t}" gives no error`); }
  if (used < 3000) throw new Error(`the test used only ${used} expressions`);
  return `${used} expressions`;
});
await test("links and files keep the circuit", async () => {
  for (const e of EXAMPLES) { const s = normalise(e.make()), d = serialise(s); same(serialise(deserialise(await decodeLink(await encodeLink(d)))), JSON.parse(JSON.stringify(d)), e.id); }
});
await test("incorrect files give an error", () => {
  const good = serialise(normalise(EXAMPLES[0].make())), bad = [{}, { ...good, n: 1e9 }, { ...good, ops: [{ g: "constructor", w: [0], a: [] }] }, { ...good, ops: [{ g: "RX", w: [9], a: [1] }] }, { ...good, ops: [{ g: "RX", w: [0], a: [["p", "<img>"]] }] }, { ...good, ops: [{ g: "CNOT", w: [1, 1], a: [] }] }, { ...good, readout: { kind: "pauli", outputs: [[[1, [[0, "Q"]]]]] } }];
  bad.forEach((d, i) => { let ok = false; try { deserialise(d); } catch { ok = true; } if (!ok) throw new Error(`case ${i} gives no error`); });
});
await test("position of a new gate", () => { const s = normalise({ n: 3, wires: null, setting: "operator", readout: Zn(3), ops: [{ g: "H", w: [0], a: [] }, { g: "CNOT", w: [0, 1], a: [] }, { g: "H", w: [2], a: [] }] }); same(layout(s.ops, 3).col, [0, 1, 0], "columns"); same([insertionIndex(s.ops, 3, 1, [0]), insertionIndex(s.ops, 3, 2, [0]), insertionIndex(s.ops, 3, 0, [2])], [1, 3, 2], "positions"); });
await test("exports contain all parts", () => {
  for (const e of EXAMPLES) {
    const s = normalise(e.make()), r = solved.get(e.id), names = variablesOf(s.ops).params;
    for (const t of [toPennyLane(s), toQiskit(s), lawsToLatex(r, names), lawsToCsv(r, names), lawsToJson(r, names), reducedCode(s, r)]) if (/undefined|NaN|\[object/.test(t)) throw new Error(`${e.id}: ${t.match(/.*(undefined|NaN|\[object).*/)[0]}`);
    same(JSON.parse(lawsToJson(r, names)).laws.length, r.q, e.id);
  }
  same(READOUTS.length > 5 && BLOCKS.length > 8, true, "palette");
});
await test("feedback email", () => {
  const to = "a@example.com", mail = compose({ to, type: "Idea", text: "  x & y = 1?\nθ #2 ", link: "https://example.com/#c=z1" }), m = new URL(mail.mailto), g = new URL(mail.gmail);
  same([m.pathname, m.searchParams.get("subject"), m.searchParams.get("body")], [to, "PQC Laws: Idea", "x & y = 1?\r\nθ #2\r\n\r\nCircuit: https://example.com/#c=z1"], "address for an email program");
  same([g.searchParams.get("to"), g.searchParams.get("su"), g.searchParams.get("body")], [to, "PQC Laws: Idea", "x & y = 1?\nθ #2\n\nCircuit: https://example.com/#c=z1"], "address for Gmail");
  const long = compose({ to, type: "Problem", text: "a".repeat(5000), link: "b".repeat(9000) });
  same([long.mailto, long.gmail === null, long.body.length < 5200], [null, false, true], "long message");
  if (!/^[^@\s]+@[^@\s]+\.[a-z]+$/.test(FEEDBACK_EMAIL)) throw new Error("The address for feedback is not correct.");
});
await test("visitor counter", async () => {
  const original = globalThis.fetch, calls = [];
  const attempt = async (add, reply) => { globalThis.fetch = async (u) => { calls.push(u); return reply(); }; try { return await visitors(add); } catch { return "error"; } finally { globalThis.fetch = original; } };
  same([await attempt(true, () => Response.json({ value: 7 })), await attempt(false, () => Response.json({ value: 7 }))], [7, 7], "numbers");
  same(calls, ["hit", "get"].map((v) => `${VISITS.url}/${v}/${VISITS.name}`), "addresses");
  for (const reply of [() => Response.json({ error: "Key not found" }, { status: 404 }), () => Response.json({ value: "<b>" }), () => new Response("x"), () => { throw new TypeError("no connection"); }]) same(await attempt(false, reply), "error", "incorrect answer");
});
console.log(`${total - failed} of ${total} tests are correct.`);
process.exit(failed ? 1 : 0);
