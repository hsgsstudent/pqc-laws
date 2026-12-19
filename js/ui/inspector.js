// The panel below the circuit.  It changes the selected gate, the selected group of gates, or the readout.
import { h, button, icon } from "./dom.js";
import { GATES } from "../gates.js";
import { isNum, hasP, parse, toText, canonical, names } from "../expr.js";
import { variablesOf, updateOp, removeOps, insertOps, cloneOps, freshNames, layout, range } from "../model.js";

const ROLE = { C: "control", "+": "target", c: "control", R: "target", x: "swap", Y: "target", H: "target" };

export class Inspector {
  constructor(root, app) { this.root = root; this.app = app; }
  get state() { return this.app.store.state; }
  render(force = false) {
    if (!force && this.root.contains(document.activeElement) && document.activeElement.matches("input")) return;
    const key = document.activeElement?.closest?.("[data-keep]")?.dataset.keep;
    const ops = this.state.ops.filter((o) => this.app.selection.has(o.id));
    this.root.replaceChildren(...(this.app.panel === "readout" ? this.readout() : ops.length === 1 ? this.gate(ops[0]) : ops.length ? this.group(ops) : this.nothing()));
    if (key) this.root.querySelector(`[data-keep="${key}"]`)?.focus();
  }
  nothing() {
    const { ops, n } = this.state, { params, data } = variablesOf(ops);
    return [h("p", { class: "hint" }, ops.length
      ? [h("b", null, `${ops.length} gates, depth ${layout(ops, n).count}, ${params.length} parameters${data.length ? `, ${data.length} data variables` : ""}. `), "Select a gate to change its angle or its qubits. Drag a frame around gates to copy or repeat them."]
      : [h("b", null, `${n} empty qubits. `), "Drag a gate onto a wire, or click a gate and then click the circuit. You can also add a block, open an example, or run your PennyLane or Qiskit code."])];
  }
  actions(ops) {
    const ids = new Set(ops.map((o) => o.id)), last = Math.max(...ops.map((o) => this.state.ops.indexOf(o)));
    return h("div", { class: "actions" },
      button("Copy", { title: "Copy with new parameters (D)", onclick: () => this.app.duplicate() }, "copy"),
      h("div", { class: "join" }, button("Repeat", { title: "Repeat the selected gates with new parameters", onclick: () => {
        const k = Math.max(1, Math.min(50, Math.round(+this.times.value) || 1)), fresh = freshNames(this.state.ops);
        this.app.store.set(insertOps(this.state, last + 1, range(k).flatMap(() => cloneOps(ops, fresh))));
      } }, "repeat"), this.times = h("input", { type: "number", min: 1, max: 50, value: 1, "aria-label": "Number of copies" }), h("span", null, "×")),
      button("Delete", { title: "Delete (Delete key)", onclick: () => { this.app.store.set(removeOps(this.state, ids)); this.app.select(new Set()); } }, "trash"));
  }
  group(ops) {
    const p = new Set(ops.flatMap((o) => o.a.flatMap((e) => [...names(e, "p")])));
    return [h("div", { class: "insp-head" }, h("h2", null, `${ops.length} gates`), h("p", null, `${p.size} parameters`)), this.actions(ops)];
  }
  gate(o) {
    const G = GATES[o.g], st = this.state, draw = G.draw || "";
    const qubits = o.w.map((q, k) => h("label", { class: "field small" }, h("span", null, o.w.length === 1 ? "Qubit" : ROLE[draw[k]] ? ROLE[draw[k]] : `Qubit ${k + 1}`),
      h("select", { data: { keep: `w${k}` }, onchange: (e) => {
        const t = +e.target.value, w = [...o.w], j = w.indexOf(t);
        if (j >= 0) w[j] = w[k];
        w[k] = t;
        this.app.store.set(updateOp(st, o.id, { w }));
      } }, range(st.n).map((i) => h("option", { value: i, selected: i === q }, st.wires?.[i] ?? String(i))))));
    return [
      h("div", { class: "insp-head" }, h("h2", null, o.label || G.label || o.g), h("p", null, G.title)),
      h("div", { class: "fields" }, qubits, o.a.map((e, k) => this.angle(o, e, k, G.args?.[k] || (G.a > 1 ? `Angle ${k + 1}` : "Angle")))),
      this.actions([o]),
    ];
  }
  angle(o, e, k, label) {
    const st = this.state, role = isNum(e) ? "fixed" : e[0] === "p" ? "p" : hasP(e) ? "expression" : "d", err = h("span", { class: "err", role: "alert" });
    const write = (next) => { const a = [...this.state.ops.find((x) => x.id === o.id).a]; a[k] = next; this.app.store.set(updateOp(this.state, o.id, { a })); };
    const read = (text) => {
      const v = variablesOf(st.ops), P = new Set(v.params), D = new Set(v.data);
      const tidy = (x) => (Array.isArray(x) ? (x[0] === "p" || x[0] === "d" ? [x[0], canonical(x[1])] : [x[0], ...x.slice(1).map((y, i) => (x[0] === "f" && i === 0 ? y : tidy(y)))]) : x);
      return tidy(parse(text, (s) => { const c = canonical(s); return P.has(c) ? "p" : D.has(c) ? "d" : /^(x|data|input|feature)/i.test(c) ? "d" : "p"; }));
    };
    const commit = (ev) => {
      try { const next = read(ev.target.value); err.textContent = ""; if (JSON.stringify(next) !== JSON.stringify(e)) { ev.target.blur(); write(next); } } catch (x) { err.textContent = x.message; }
    };
    const seg = (id, text, title, make) => h("button", { type: "button", "aria-pressed": String(role === id), title, data: { keep: `s${k}${id}` }, onclick: () => { if (role !== id) write(make()); } }, text);
    return h("div", { class: "field angle" }, h("label", null, h("span", null, label), h("input", {
      type: "text", value: toText(e), spellcheck: "false", autocomplete: "off", data: { keep: `a${k}` }, title: "Type a number, a parameter (θ1), a data variable (x1), or an expression such as 2*θ1 + x1",
      onchange: commit, onkeydown: (ev) => { if (ev.key === "Enter") commit(ev); if (ev.key === "Escape") { ev.target.value = toText(e); ev.target.blur(); } ev.stopPropagation(); },
      oninput: (ev) => { try { read(ev.target.value); err.textContent = ""; } catch { /* the text is not complete */ } }, onblur: () => setTimeout(() => this.render(), 0),
    })),
    h("div", { class: "seg", role: "group", "aria-label": "Type of the angle" },
      seg("p", "Trainable", "A new trainable parameter", () => ["p", freshNames(st.ops)()]),
      seg("d", "Data", "A data variable", () => ["d", this.app.freshData(st)]),
      seg("fixed", "Fixed", "A number", () => Math.PI / 2)), err);
  }
  readout() {
    const st = this.state, r = st.readout, set = (readout, tag) => this.app.store.set({ ...st, readout }, tag);
    const close = h("button", { type: "button", class: "icon-btn", "aria-label": "Close the readout panel", onclick: () => this.app.select(new Set()) }, icon("close"));
    const kind = h("div", { class: "seg", role: "group", "aria-label": "Type of the readout" },
      h("button", { type: "button", "aria-pressed": String(r.kind === "pauli"), onclick: () => r.kind !== "pauli" && this.app.setReadout("zz", true) }, "Observables"),
      h("button", { type: "button", "aria-pressed": String(r.kind === "probs"), onclick: () => r.kind !== "probs" && this.app.setReadout("bits", true) }, "Bits"));
    const head = h("div", { class: "insp-head" }, h("h2", null, "Readout"), kind);
    if (r.kind === "probs") return [head, h("p", { class: "hint" }, "Click the meters to select the qubits that you measure. The laws hold for each function of these bits."), close];
    const change = (j, t, c) => set({ kind: "pauli", outputs: r.outputs.map((o, a) => o.map(([x, l], b) => (a === j && b === t ? [c, l] : [x, l]))) }, `coef${j}:${t}`);
    const drop = (j, t) => { const outputs = r.outputs.map((o, a) => (a === j ? o.filter((_, b) => b !== t) : o)).filter((o) => o.length); set({ kind: "pauli", outputs }); };
    const word = (l) => (l.length ? l.map(([q, p]) => h("span", { class: "pw" }, p, h("sub", null, String(q)))) : h("span", { class: "pw none" }, "empty"));
    return [head, h("div", { class: "outputs" },
      r.outputs.map((o, j) => h("div", { class: "output" }, h("b", null, `Output ${j + 1}`), o.map(([c, l], t) => h("span", { class: "term" },
        h("input", { type: "number", step: "any", value: c, "aria-label": `Coefficient of term ${t + 1} of output ${j + 1}`, data: { keep: `c${j}:${t}` }, onkeydown: (e) => e.stopPropagation(), onchange: (e) => { const v = Number(e.target.value); if (Number.isFinite(v)) change(j, t, v); } }),
        word(l), r.outputs.length + o.length > 2 ? h("button", { type: "button", class: "tiny", "aria-label": "Delete this term", onclick: () => drop(j, t) }, icon("close", 13)) : null)),
      button("Term", { class: "ghosted", onclick: () => this.app.addTerm(j) }, "plus"))),
      button("Output", { class: "ghosted", title: "Add an output. The laws must hold for each loss of all outputs.", onclick: () => set({ kind: "pauli", outputs: [...r.outputs, [[1, [[0, "Z"]]]]] }) }, "plus")), close];
  }
}
