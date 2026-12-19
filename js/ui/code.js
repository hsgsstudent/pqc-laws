// The code panel: an editor for PennyLane and Qiskit code, the circuit list and the argument table.
import { h, button, icon } from "./dom.js";
import { toPennyLane, toQiskit } from "../codegen.js";
import { runPython, stopPython } from "../importer.js";

const SAMPLES = {
  pennylane: `import pennylane as qml
from pennylane import numpy as np

n_qubits, n_layers = 4, 3
dev = qml.device("default.qubit", wires=n_qubits)

@qml.qnode(dev)
def circuit(weights):
    qml.StronglyEntanglingLayers(weights, wires=range(n_qubits))
    return qml.expval(qml.Z(0) @ qml.Z(1) @ qml.Z(2) @ qml.Z(3))

shape = qml.StronglyEntanglingLayers.shape(n_layers, n_qubits)
weights = np.random.uniform(0, 2 * np.pi, shape)
print(circuit(weights))
`,
  qiskit: `from qiskit.circuit.library import efficient_su2, zz_feature_map
from qiskit.quantum_info import SparsePauliOp

n_qubits = 4
feature_map = zz_feature_map(n_qubits, reps=1)
ansatz = efficient_su2(n_qubits, reps=2, entanglement="linear")

circuit = feature_map.compose(ansatz)
observable = SparsePauliOp("IIIZ")
`,
};
const KEYWORDS = /^(?:import|from|as|def|return|for|in|if|elif|else|while|with|class|lambda|not|and|or|is|None|True|False|try|except|finally|raise|pass|break|continue|yield|global|assert|del)$/;
/** Color the Python text.  Return an array of nodes. */
function highlight(text) {
  const out = [], re = /(#[^\n]*)|("""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?)|(\b\d[\d_.]*(?:e[+-]?\d+)?j?\b)|(@?[A-Za-z_]\w*)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    const cls = m[1] ? "c" : m[2] ? "s" : m[3] ? "n" : m[4][0] === "@" ? "d" : KEYWORDS.test(m[4]) ? "k" : null;
    if (!cls) continue;
    out.push(text.slice(last, m.index), h("span", { class: `t${cls}` }, m[0])); last = m.index + m[0].length;
  }
  out.push(text.slice(last), "\n");
  return out;
}

export class CodePanel {
  constructor(root, app) {
    this.app = app; this.view = { circuits: [] };
    this.gutter = h("pre", { class: "gutter", "aria-hidden": "true" }); this.paint = h("pre", { class: "paint", "aria-hidden": "true" });
    this.area = h("textarea", { class: "code", spellcheck: "false", autocapitalize: "off", autocomplete: "off", wrap: "off", "aria-label": "PennyLane or Qiskit code" });
    this.area.addEventListener("input", () => { this.mark = null; this.refresh(); app.saveCode(this.area.value); });
    this.area.addEventListener("scroll", () => this.sync());
    this.area.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); this.run(); }
      else if (e.key === "Tab" && !e.shiftKey && this.tabs) { e.preventDefault(); document.execCommand("insertText", false, "    "); }
      else if (e.key === "Escape") this.tabs = false;
    });
    this.area.addEventListener("focus", () => { this.tabs = true; });
    this.status = h("div", { class: "code-status", "aria-live": "polite" }); this.result = h("div", { class: "code-result" });
    this.go = button("Run and show the circuit", { class: "primary", title: "Ctrl + Enter or ⌘ + Enter", onclick: () => (this.busy ? this.stop() : this.run()) }, "play");
    root.append(
      h("div", { class: "code-bar" }, h("span", null, "Sample"), h("div", { class: "seg" }, h("button", { type: "button", onclick: () => this.write(SAMPLES.pennylane) }, "PennyLane"), h("button", { type: "button", onclick: () => this.write(SAMPLES.qiskit) }, "Qiskit")),
        h("span", null, "Code of my circuit"), h("div", { class: "seg" }, h("button", { type: "button", onclick: () => this.write(toPennyLane(app.store.state)) }, "PennyLane"), h("button", { type: "button", onclick: () => this.write(toQiskit(app.store.state)) }, "Qiskit"))),
      h("div", { class: "editor" }, this.gutter, h("div", { class: "pad" }, this.paint, this.area)),
      h("div", { class: "code-run" }, this.go), this.status, this.result);
    this.write(app.loadCode() || SAMPLES.pennylane, false);
  }
  write(text, save = true) { this.area.value = text; this.mark = null; this.refresh(); this.area.scrollTop = 0; if (save) this.app.saveCode(text); }
  refresh() {
    const text = this.area.value, n = text.split("\n").length;
    this.gutter.replaceChildren(...Array.from({ length: n }, (_, i) => h("span", { class: i + 1 === this.mark ? "bad" : null }, `${i + 1}\n`)));
    this.paint.replaceChildren(...highlight(text)); this.sync();
  }
  sync() { this.paint.style.transform = `translate(${-this.area.scrollLeft}px, ${-this.area.scrollTop}px)`; this.gutter.style.transform = `translateY(${-this.area.scrollTop}px)`; }
  say(text, kind = "") { this.status.replaceChildren(...(text ? [h("p", { class: kind }, kind ? icon(kind === "bad" ? "warn" : "info", 16) : h("i", { class: "spin" }), text)] : [])); }
  setBusy(on) { this.busy = on; this.go.replaceChildren(icon(on ? "stop" : "play"), h("span", null, on ? "Stop" : "Run and show the circuit")); this.go.classList.toggle("running", on); }
  stop() { stopPython(); this.setBusy(false); this.say("You stopped the code.", "info"); }

  async run() {
    if (!this.area.value.trim()) { this.say("Write PennyLane or Qiskit code first.", "info"); return; }
    this.setBusy(true); this.result.replaceChildren(); this.mark = null; this.refresh(); this.say("Python starts.");
    try {
      const r = await runPython("run", { code: this.area.value }, (t) => this.say(t));
      const line = r.error?.line ? ` (line ${r.error.line})` : "";
      if (r.error?.line) { this.mark = r.error.line; this.refresh(); }
      this.view = { circuits: r.circuits, options: {}, stubs: r.stubs };
      if (!r.circuits.length) { this.say(r.error ? `${r.error.message}${line}` : "The code has no circuit. Define a QNode (PennyLane) or a QuantumCircuit (Qiskit).", r.error ? "bad" : "info"); return; }
      this.warn = r.error ? `The code stopped${line}: ${r.error.message} The page uses the circuits before this line.` : "";
      const best = r.circuits.find((c) => c.called) || r.circuits[0];
      await this.show(best.id, {}, true);
    } catch (e) { if (e.message !== "stopped") this.say(e.message, "bad"); } finally { this.setBusy(false); }
  }
  async show(id, options, first = false) {
    this.view.id = id; this.view.options = options;
    const r = await runPython("describe", { options: { circuit: id, ...options } }, () => {});
    if (!r.ok) {
      if (r.line) { this.mark = r.line; this.refresh(); }
      this.say(`${r.error}${r.line ? ` (line ${r.line})` : ""}`, "bad");
      if (r.need && this.view.args) this.table(this.view.args); else if (r.need) this.table([{ name: r.need, shape: r.guess || [], role: "p", need: true }]);
      else this.table([]);
      return;
    }
    const c = r.circuit;
    this.view.args = c.args; this.view.circuit = c;
    this.say(this.warn || "", this.warn ? "info" : "");
    if (first || options.numeric === undefined) options.numeric = !c.args.some((a) => a.role === "p") && c.ops.some((o) => o.a.length);
    try { this.app.importCircuit(c, options.numeric, this.view.circuits.find((x) => x.id === id)?.name || ""); } catch (e) { this.say(e.message, "bad"); }
    this.table(c.args);
  }
  /** The table with the shape and the type of each argument. */
  table(args) {
    const { circuits, id, options, circuit: c } = this.view;
    const change = (patch) => this.show(id, { ...options, ...patch });
    const set = (key, name, v) => change({ [key]: { ...(options[key] || {}), [name]: v } });
    const shape = (text) => { const v = text.trim() ? text.split(/[\s,x×]+/).filter(Boolean).map(Number) : []; return v.every((k) => Number.isInteger(k) && k > 0 && k <= 10000) ? v : null; };
    const notes = [...(c?.notes || [])];
    if (this.view.stubs?.length) notes.push(`The page ignores the packages ${this.view.stubs.join(", ")}. They do not change the circuit.`);
    this.result.replaceChildren(
      ...(circuits.length > 1 ? [h("label", { class: "field" }, h("span", null, `${circuits.length} circuits in the code`), h("select", { onchange: (e) => { this.view.args = null; this.show(e.target.value, {}, true); } }, circuits.map((x) => h("option", { value: x.id, selected: x.id === id }, `${x.name} (${x.framework})`))))] : []),
      ...(c?.observables?.length > 1 ? [h("label", { class: "field" }, h("span", null, "Observable"), h("select", { onchange: (e) => change({ observable: e.target.value }) }, c.observables.map((x) => h("option", { value: x, selected: x === c.observable }, x === "@bits" ? "measured bits" : x))))] : []),
      ...(args.length ? [h("table", { class: "args" }, h("thead", null, h("tr", null, h("th", null, "Argument"), h("th", null, "Shape or value"), h("th", null, "Type"))), h("tbody", null, args.map((a) => h("tr", { class: a.need || a.assumed ? "ask" : null },
        h("td", null, h("code", null, a.name)),
        h("td", null, a.role === "i" ? h("input", { type: "number", value: a.value, "aria-label": `Value of ${a.name}`, onchange: (e) => { const v = Math.round(Number(e.target.value)); if (Number.isFinite(v)) set("values", a.name, v); } })
          : a.nested || a.fixedShape ? h("span", { class: "quiet" }, a.shape ? `${a.shape.join(" × ")}` : "from the code")
            : h("input", { type: "text", value: (a.shape || []).join(", "), placeholder: "one number", "aria-label": `Shape of ${a.name}`, onkeydown: (e) => e.stopPropagation(), onchange: (e) => { const v = shape(e.target.value); if (v) set("shapes", a.name, v); else this.say("Write a shape such as 2, 4, 3. Use an empty field for one number.", "bad"); } })),
        h("td", null, a.role === "i" ? h("span", { class: "quiet" }, "integer") : h("select", { "aria-label": `Type of ${a.name}`, onchange: (e) => set("roles", a.name, e.target.value) }, [["p", "trainable"], ["d", "data"], ...(a.fixedShape ? [] : [["c", "constant"]])].map(([v, t]) => h("option", { value: v, selected: v === a.role }, t))))))))] : []),
      ...(c?.ops.some((o) => o.a.some((e) => typeof e === "number")) ? [h("label", { class: "check" }, h("input", { type: "checkbox", checked: options.numeric, onchange: (e) => change({ numeric: e.target.checked }) }), "Use the numeric angles as trainable parameters")] : []),
      ...(args.some((a) => a.assumed) ? [h("p", { class: "quiet" }, "The code does not give the shape of the marked arguments. Make sure that it is correct.")] : []),
      ...notes.map((t) => h("p", { class: "quiet" }, t)));
  }
}
