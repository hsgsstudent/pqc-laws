// The connection to the Python thread, and the change of a recorded circuit into a circuit of the page.
import { deserialise, freshNames } from "./model.js";
import { rename } from "./expr.js";

const LIMIT = 60000;                                    // milliseconds for the user code
let worker = null, next = 1;
const calls = new Map();

export function stopPython() {
  worker?.terminate(); worker = null;
  for (const c of calls.values()) c.reject(new Error("stopped"));
  calls.clear();
}
export function runPython(task, data, say) {
  if (!worker) {
    worker = new Worker(new URL("./py-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data: m }) => {
      const c = calls.get(m.id);
      if (!c) return;
      if (m.status) { if (m.status === "The code runs.") c.timer = setTimeout(() => { stopPython(); c.reject(new Error("The code did not stop in 60 seconds. Remove the training loop, then run the code again.")); }, LIMIT); c.say(m.status); return; }
      clearTimeout(c.timer); calls.delete(m.id);
      if (m.error) c.reject(new Error(m.error)); else c.resolve(m.result);
    };
    worker.onerror = () => { const all = [...calls.values()]; worker = null; calls.clear(); for (const c of all) c.reject(new Error("Python did not start. Use a new version of Chrome, Firefox, Edge or Safari.")); };
  }
  return new Promise((resolve, reject) => { const id = next++; calls.set(id, { resolve, reject, say }); worker.postMessage({ id, task, ...data }); });
}

/** Change a recorded circuit into a state.  If numeric is true, each number in a rotation becomes a parameter. */
export function fromRecorded(c, numeric, setting) {
  const table = new Map(), used = new Set();
  const clean = (s) => {
    if (!table.has(s)) {
      let t = s.replace(/\$|\\/g, "").replace(/[^\p{L}\p{N}_,.[\]-]/gu, "_").slice(0, 50);
      if (!/^[\p{L}_]/u.test(t)) t = `p${t}`;
      while (used.has(t)) t += "_";
      used.add(t); table.set(s, t);
    }
    return table.get(s);
  };
  let ops = c.ops.map((o) => ({ ...o, a: o.a.map((e) => rename(e, (k, s) => [k, clean(s)])) }));
  if (numeric) { const fresh = freshNames(ops); ops = ops.map((o) => ({ ...o, a: o.a.map((e) => (typeof e === "number" ? ["p", fresh()] : e)) })); }
  const readout = c.readout.kind === "pauli" && !c.readout.outputs.length ? { kind: "pauli", outputs: [[[1, Array.from({ length: c.n }, (_, q) => [q, "Z"])]]] } : c.readout;
  const plain = c.wires.every((w, i) => w === String(i));
  return deserialise({ n: c.n, ops, readout, wires: plain ? null : c.wires, setting: c.setting || (setting === "state" ? "operator" : setting) });
}
