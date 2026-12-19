// The result panel: number of laws, parameter strip, law list, saved derivatives, training check and explanation.
import { h, mathName, button, icon, copy, letter } from "./dom.js";
import { lineChart, sci } from "./chart.js";
import { coefText, lawText, lawsToLatex, reducedCode } from "../codegen.js";
import { toIR } from "../model.js";
import { isNum, linear } from "../expr.js";
import { MAX_TRAIN_QUBITS } from "../engine/train.js";

const TABS = [["laws", "Laws"], ["save", "Fewer derivatives"], ["train", "Training check"], ["about", "Method"]];
const LIMIT = 120;

/** An equation such as θ₁ − θ₇ = const. */
export function equation(law, names) {
  return h("span", { class: "eq" }, law.v.map(([i, c], k) => [k ? h("span", { class: "sign" }, c < 0 ? "−" : "+") : c < 0 ? h("span", { class: "sign first" }, "−") : null, coefText(c) ? h("span", { class: "co" }, coefText(c)) : null, mathName(names[i])]), h("span", { class: "eqc" }, " = const"));
}

export function statusText(res, state, data) {
  const inputs = state.setting === "state" ? "the input |0…0⟩ and each observable" : `each input state${data ? " and each data point" : ""}`;
  return {
    complete: ["ok", "Complete", `For ${inputs}, each smooth conservation law is a function of the laws in this list. This is a theorem.`],
    conjecture: ["info", "All linear laws", `The list has all linear laws for ${inputs}. Some parameters are shared, and for this type of sharing the completeness is a conjecture.`],
    nonlinear: ["info", "All linear laws", "The list has all linear laws. An angle is not linear in the parameters, thus laws that are not linear are possible."],
    model: ["info", "All linear laws", "The list has all linear laws of this exact model: input |0…0⟩ and this readout. Laws that are not linear are possible."],
    bound: ["warn", "Correct, but possibly not complete", "Each law in this list is correct. The circuit is too large for a full simulation, thus other laws are possible."],
  }[res.status];
}

export class Results {
  constructor(root, app) {
    this.root = root; this.app = app; this.tab = "laws"; this.all = false;
    this.options = { optimizer: "adam", lr: 0.05, steps: 100 };
    root.addEventListener("pointerover", (e) => this.over(e)); root.addEventListener("pointerleave", () => app.lightLaw(null));
    root.addEventListener("focusin", (e) => this.over(e));
  }
  over(e) {
    const g = e.target.closest?.("[data-g]"), l = e.target.closest?.("[data-l]"), p = e.target.closest?.("[data-p]");
    const r = this.app.result;
    if (!r) return;
    if (l) { const law = r.laws[+l.dataset.l]; this.app.lightLaw({ names: law.v.map(([i]) => r.names[i]), kind: law.kind }); }
    else if (g) this.app.lightLaw({ names: r.groups[+g.dataset.g].map(([i]) => r.names[i]), kind: "tied" });
    else if (p) this.app.highlight(p.dataset.p);
    else this.app.lightLaw(null);
  }
  render() {
    const { result: r, error, busy } = this.app, body = [];
    if (error) body.push(h("div", { class: "note bad", role: "alert" }, icon("warn"), h("p", null, error)));
    else if (!r) body.push(h("div", { class: "note" }, icon("info"), h("p", null, busy || "Add gates with parameters. The laws appear here immediately.")));
    else body.push(this.summary(r), this.strip(r), this.tabs(), this.page(r));
    this.root.replaceChildren(...body);
    this.light(this.app.lit);
  }
  progress(text) { const p = this.root.querySelector(".note p"); if (p && !this.app.result) p.textContent = text; }

  summary(r) {
    const st = this.app.store.state, [cls, head, text] = statusText(r, st, r.data.length);
    const n = { frozen: 0, tied: 0, combination: 0 };
    for (const l of r.laws) n[l.kind]++;
    return h("section", { class: "summary" },
      h("h2", { "aria-live": "polite" }, r.q ? [h("strong", null, String(r.q)), h("span", null, r.q === 1 ? " conservation law" : " conservation laws", h("br"), `for ${r.p} parameter${r.p === 1 ? "" : "s"}`)] : [h("strong", null, "0"), h("span", null, " conservation laws", h("br"), `for ${r.p} parameter${r.p === 1 ? "" : "s"}`)]),
      h("details", { class: `status ${cls}` }, h("summary", null, icon(cls === "ok" ? "check" : cls === "warn" ? "warn" : "info", 16), head), h("p", null, text),
        r.notes.includes("precision") ? h("p", null, "The numbers are near the limit of the numeric precision. Compare the result with a smaller circuit.") : null),
      r.q ? h("ul", { class: "counts" }, [["frozen", "frozen", n.frozen], ["tied", "tied", n.tied], ["combination", n.combination === 1 ? "combination" : "combinations", n.combination]].map(([k, t, c]) => h("li", { class: c ? k : "none" }, h("i"), h("b", null, String(c)), ` ${t}`))) : null);
  }
  strip(r) {
    const size = r.p <= 60 ? "big" : r.p <= 240 ? "mid" : "small";
    return h("div", { class: `strip ${size}`, role: "img", "aria-label": `Parameters: ${r.names.filter((s) => this.app.kinds.get(s).kind === "frozen").length} frozen, ${r.names.filter((s) => this.app.kinds.get(s).kind === "tied").length} tied` },
      r.names.slice(0, 4000).map((s) => { const k = this.app.kinds.get(s); return h("span", { class: `${k.kind}${k.combo ? " combo" : ""}`, data: { p: s }, title: size === "big" ? null : s }, size === "big" && k.kind === "tied" ? k.letter : ""); }));
  }
  tabs() {
    const pick = (id) => { this.tab = id; this.render(); this.root.querySelector(`[data-tab="${id}"]`)?.focus(); };
    return h("div", { class: "tabs", role: "tablist", onkeydown: (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { const i = TABS.findIndex(([t]) => t === this.tab); pick(TABS[(i + d + TABS.length) % TABS.length][0]); } } },
      TABS.map(([id, t]) => h("button", { type: "button", role: "tab", "aria-selected": String(this.tab === id), tabindex: this.tab === id ? 0 : -1, data: { tab: id }, onclick: () => pick(id) }, t)));
  }
  page(r) { return h("div", { class: "page", role: "tabpanel" }, this[this.tab](r)); }

  // ---------------------------------------------------------------------------------------------- tab 1
  laws(r) {
    const idx = new Map(r.laws.map((l, i) => [l, i])), out = [];
    if (!r.q) return h("p", { class: "lead" }, "Training can change all directions of the parameters. Add a deeper layer, or a readout on fewer qubits, and look at the list again.");
    const frozen = r.laws.filter((l) => l.kind === "frozen"), combos = r.laws.filter((l) => l.kind === "combination"), groups = r.groups.map((g, i) => [g, i]).filter(([g]) => g.length > 1);
    let left = this.all ? Infinity : LIMIT;
    const take = (a) => { const b = a.slice(0, Math.max(0, left)); left -= b.length; return b; };
    const section = (k, title, text, kids) => h("section", { class: `laws ${k}` }, h("h3", null, h("i"), title), h("p", null, text), kids);
    if (combos.length) out.push([combos, () => section("combination", `${combos.length} combination${combos.length === 1 ? "" : "s"}`, "The same sum of the partial derivatives is always zero. Thus gradient descent keeps each sum constant.", h("ul", { class: "rows" }, take(combos).map((l) => h("li", { data: { l: idx.get(l) }, tabindex: 0 }, equation(l, r.names)))))]);
    if (groups.length) out.push([groups, () => section("tied", `${r.laws.length - frozen.length - combos.length} tied`, "The partial derivatives of these angles are always equal or opposite. Thus the angles move together.", h("ul", { class: "rows" }, take(groups).map(([g, i]) => h("li", { data: { g: i }, tabindex: 0 }, h("b", { class: "badge" }, letter(this.app.groupLetter.get(i))), h("span", { class: "eqs" }, g.slice(1).map(([b, s]) => equation({ v: [[g[0][0], 1], [b, -s]] }, r.names)))))))]);
    if (frozen.length) out.push([frozen, () => section("frozen", `${frozen.length} frozen`, "The partial derivatives of these angles are always zero. Thus training never moves the angles.", h("ul", { class: "rows inline" }, take(frozen).map((l) => h("li", { data: { l: idx.get(l) }, tabindex: 0 }, equation(l, r.names)))))]);
    const total = combos.length + groups.length + frozen.length;
    const most = r.q === r.p - 1 && r.p > 1 ? h("p", { class: "lead" }, "This is the maximum. If the readout depends on the parameters, a circuit with p parameters has p − 1 laws or less.") : null;
    return [most, out.map(([, f]) => f()), total > LIMIT && !this.all ? button(`Show all ${total} rows`, { class: "ghosted", onclick: () => { this.all = true; this.render(); } }) : null,
      h("div", { class: "actions" }, button("Copy LaTeX", { onclick: () => copy(lawsToLatex(r, r.names), "The LaTeX text") }, "copy"), button("Copy text", { onclick: () => copy(r.laws.map((l) => `${lawText(l, r.names)} = const`).join("\n"), "The list of laws") }, "copy"))];
  }

  // ---------------------------------------------------------------------------------------------- tab 2
  save(r) {
    const k = r.I.length, ir = toIR(this.app.store.state), count = new Map();
    let simple = true;
    for (const o of ir.ops) { if (o.t !== "rot" || isNum(o.e)) continue; const L = linear(o.e); if (!L) simple = false; else for (const s of L.t.keys()) count.set(s, (count.get(s) || 0) + 1); }
    simple &&= [...count.values()].every((c) => c === 1);
    const inI = new Set(r.I), rest = r.R.map((row, b) => [b, row]).filter(([b]) => !inI.has(b)), shown = this.all ? rest : rest.slice(0, 60);
    const g = (i) => [h("span", { class: "fn" }, "∂"), mathName(r.names[i])];
    return [
      h("p", { class: "lead" }, r.q ? ["Calculate only ", h("b", null, `${k} of ${r.p}`), " partial derivatives. The laws give the other ", h("b", null, String(r.p - k)), ". The result is the full gradient. Adam and all other optimizers use it as before."] : ["This circuit has no laws, thus all ", h("b", null, String(r.p)), " partial derivatives are necessary."]),
      r.q && simple ? h("div", { class: "bars" }, [["all derivatives", 2 * r.p + 1, "full"], ["with the laws", 2 * k + 1, "less"]].map(([t, v, c]) => h("div", { class: `bar ${c}` }, h("span", null, t), h("i", { style: `--w:${(100 * v) / (2 * r.p + 1)}%` }), h("b", null, `${v}`))), h("p", null, "Circuit runs for one gradient and one loss value with the parameter-shift rule")) : null,
      h("h3", null, `Calculate these ${k}`), h("p", { class: "names" }, (this.all ? r.I : r.I.slice(0, 200)).map((i) => mathName(r.names[i])), r.I.length > 200 && !this.all ? ` … and ${r.I.length - 200} more` : null),
      rest.length ? [h("h3", null, `Get the other ${rest.length} from them`), h("p", { class: "quiet" }, "∂θ is the partial derivative of the loss with respect to θ."), h("ul", { class: "rows inline" }, shown.map(([b, row]) => h("li", { class: "rec" }, g(b), " = ", row.length ? row.map(([j, c], t) => [t ? (c < 0 ? " − " : " + ") : c < 0 ? "−" : "", coefText(c), coefText(c) ? " " : "", g(r.I[j])]) : "0"))), rest.length > shown.length ? button(`Show all ${rest.length}`, { class: "ghosted", onclick: () => { this.all = true; this.render(); } }) : null] : null,
      h("h3", null, "Python code"), h("p", null, "The code has the list I of these derivatives and the matrix R that gives the full gradient, ", h("span", { class: "eq" }, h("i", null, "g"), " = ", h("i", null, "R g"), h("sub", null, h("i", null, "I"))), ". It also has an example with Adam."),
      h("div", { class: "actions" }, button("Copy Python code", { class: "primary", onclick: () => copy(reducedCode(this.app.store.state, r), "The Python code") }, "copy")),
    ];
  }

  // ---------------------------------------------------------------------------------------------- tab 3
  train(r) {
    const st = this.app.store.state, o = this.options, t = this.app.training;
    if (st.n > MAX_TRAIN_QUBITS) return h("p", { class: "lead" }, `The training check simulates the circuit. Its limit is ${MAX_TRAIN_QUBITS} qubits.`);
    const seg = (key, id, text) => h("button", { type: "button", "aria-pressed": String(o[key] === id), onclick: () => { o[key] = id; this.app.runTraining(o); } }, text);
    const out = [h("p", { class: "lead" }, "Train this circuit in the browser on a random teacher task.", r.q ? ` One run calculates all ${r.p} derivatives. The other run calculates ${r.p - r.q}, and the laws give the rest.` : ""),
      h("div", { class: "controls" }, h("div", { class: "seg", role: "group", "aria-label": "Optimizer" }, seg("optimizer", "sgd", "Gradient descent"), seg("optimizer", "adam", "Adam")),
        h("label", { class: "field small" }, h("span", null, "Learning rate"), h("input", { type: "number", step: "any", min: 0.0001, max: 5, value: o.lr, onkeydown: (e) => e.stopPropagation(), onchange: (e) => { const v = Number(e.target.value); if (v > 0 && v <= 5) o.lr = v; } })),
        button(t?.running ? "Stop" : "Train", { class: "primary", onclick: () => (t?.running ? this.app.stopTraining() : this.app.runTraining(o)) }, t?.running ? "stop" : "play"))];
    if (t?.running) out.push(h("p", { class: "quiet" }, t.text || "The training runs."));
    else if (t?.error) out.push(h("div", { class: "note bad" }, icon("warn"), h("p", null, t.error)));
    else if (t?.data) {
      const d = t.data, last = (a) => a[a.length - 1], max = (a) => a.reduce((x, y) => Math.max(x, y), 1e-17), k = r.p - r.q;
      const name = d.optimizer === "adam" ? "Adam" : "Gradient descent";
      const start = `${name}, ${d.steps} steps: `;
      if (!r.q) out.push(h("p", { class: "verdict" }, `${start}the parameters move by up to ${sci(last(d.move))}. This circuit has no law.`));
      else out.push(h("p", { class: "verdict" }, start, "the training with ", h("b", null, `${k} of ${r.p}`), " derivatives is equal to the training with all derivatives. The largest difference between the parameters is ", h("b", null, sci(d.gap)), ", which is numeric noise."),
        h("p", { class: "quiet" }, `The parameters move by up to ${sci(last(d.move))}.`, d.optimizer === "sgd" ? ` The laws move by less than ${sci(max(d.drift))}.` : ""));
      out.push(lineChart({ title: "Loss", log: Math.min(...d.loss) > 0 && Math.max(...d.loss) / Math.min(...d.loss) > 50, floor: 1e-20, series: [{ name: `all ${r.p} derivatives`, values: d.loss, cls: r.q ? "wide" : "move" }, ...(r.q ? [{ name: `${k} derivative${k === 1 ? "" : "s"} and the laws`, values: d.lossFew, cls: "move", dash: true }] : [])] }));
      if (r.q) out.push(lineChart({ title: "Partial derivatives", log: true, series: [{ name: "largest derivative", values: d.size, cls: "move" }, { name: "error of the laws", values: d.error, cls: "wide" }] }));
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------- tab 4
  about(r) {
    return h("div", { class: "about" },
      h("p", null, "A conservation law is a combination of parameters that training cannot change. Gradient flow keeps it constant for each initial point and for each differentiable loss of the readout."),
      h("h3", null, "How the page finds the laws"),
      h("p", null, r.method === "classes"
        ? "The fixed gates of this circuit are Clifford and each output is a Pauli string. The page moves all fixed gates to the end of the circuit. Then each rotation has one Pauli string. Two equal strings without an anticommuting string between them belong to one class. One class gives tied angles, and a class that the readout cannot see gives frozen angles. The time is polynomial in the number of qubits."
        : `The page calculates the gradients of random losses at random parameters. With probability one, these gradients span all directions in which training can move the parameters. The laws are the directions that are perpendicular to all of them. This result used ${r.samples} random gradients.`),
      r.residual !== null ? h("p", null, "Independent check: the page projects new random gradients on the laws. The largest relative value is ", h("b", null, sci(r.residual)), ".") : null,
      h("h3", null, "Three types of laws"),
      h("ul", { class: "kinds" }, h("li", { class: "frozen" }, h("b", null, "Frozen. "), "One angle never moves."), h("li", { class: "tied" }, h("b", null, "Tied. "), "Two angles move together, with equal or opposite sign."), h("li", { class: "combination" }, h("b", null, "Combination. "), "A sum of three or more angles, or a sum with different weights, stays constant.")),
      h("h3", null, "Adam and other optimizers"),
      h("p", null, "Each law is also a relation between the partial derivatives: the same combination of derivatives is zero at each point. Calculate p − q derivatives, and the laws give the full gradient. Adam and all other optimizers get the same gradient, thus the training does not change."),
      h("h3", null, "Limits"),
      h("p", null, "The circuit must be unitary until the measurement, and the model must have exact expectation values. Hardware noise and shot noise break the laws. Weight decay moves the angles, but the laws continue to give the full gradient of the loss."),
      h("p", { class: "quiet" }, `This calculation used ${r.ms < 1 ? "less than 1" : Math.round(r.ms)} ms in your browser. The page does not send your circuit to a server.`));
  }
  /** Show the parameters of one law in the strip and in the list. */
  light(law) {
    const set = law ? new Set(law.names) : null;
    this.root.classList.toggle("dimmed", !!law);
    for (const x of this.root.querySelectorAll(".strip [data-p]")) x.classList.toggle("lit", !!set?.has(x.dataset.p));
    for (const x of this.root.querySelectorAll(".rows li")) x.classList.toggle("lit", !!set && [...x.querySelectorAll("[data-p]")].some((m) => set.has(m.dataset.p)));
  }
}
