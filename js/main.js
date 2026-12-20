// Copyright (c) 2026 hsgsstudent. All rights reserved. See the file LICENSE.
// The application: it connects the circuit model, the panels and the calculation thread.
import { Feedback } from "./ui/feedback.js";
import { showVisitors } from "./ui/visits.js";
import { $, h, icon, toast, download, letter } from "./ui/dom.js";
import { Canvas } from "./ui/canvas.js";
import { Palette } from "./ui/palette.js";
import { Inspector } from "./ui/inspector.js";
import { Results } from "./ui/results.js";
import { CodePanel } from "./ui/code.js";
import { BLOCKS, READOUTS, EXAMPLES } from "./blocks.js";
import { GATES } from "./gates.js";
import { Store, toIR, variablesOf, freshNames, makeOp, insertOps, removeOps, cloneOps, addWire, removeWire, readoutEmpty, serialise, deserialise, range, MAX_WIRES, MAX_OPS } from "./model.js";
import { toPennyLane, toQiskit, lawsToLatex, lawsToCsv, lawsToJson } from "./codegen.js";
import { encodeLink, decodeLink } from "./share.js";
import { fromRecorded } from "./importer.js";

const memory = {
  get(k) { try { return localStorage.getItem(`pqc-laws/${k}`); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(`pqc-laws/${k}`, v); } catch { /* the browser does not permit storage */ } },
};

class App {
  constructor() {
    this.selection = new Set(); this.panel = null; this.armed = null; this.kinds = null; this.groupLetter = new Map();
    this.result = null; this.error = null; this.lit = null; this.training = null; this.request = 0;
    this.store = new Store(EXAMPLES[0].make());
    this.canvas = new Canvas($("#scroller"), this);
    this.palette = new Palette($("#gates"), this);
    this.inspector = new Inspector($("#inspector"), this);
    this.results = new Results($("#results"), this);
    this.code = new CodePanel($("#code"), this);
    this.store.subscribe(() => this.changed());
    this.chrome(); this.keys();
  }
  async start() {
    showVisitors($("#visits"), memory);
    const hash = location.hash.startsWith("#c=") ? location.hash.slice(3) : null;
    let state = null;
    if (hash) { try { state = deserialise(await decodeLink(hash)); } catch { toast("The link does not have a correct circuit.", true); } history.replaceState(null, "", location.pathname + location.search); }
    if (!state) { const saved = memory.get("circuit"); if (saved) { try { state = deserialise(JSON.parse(saved)); } catch { /* the saved circuit is from an old version */ } } }
    if (state) this.store = Object.assign(this.store, { state, past: [], future: [] });
    this.changed(true);
    if (this.canvas.W > this.canvas.scroller.clientWidth) this.canvas.setZoom(Math.max(0.7, (this.canvas.scroller.clientWidth - 24) / this.canvas.W));
  }

  // ---------------------------------------------------------------------------------------------- calculation
  changed(first = false) {
    const st = this.store.state, ids = new Set(st.ops.map((o) => o.id));
    this.selection = new Set([...this.selection].filter((i) => ids.has(i)));
    this.kinds = null; this.lit = null;
    this.canvas.render(); this.inspector.render(); this.toolbar();
    if (!first) memory.set("circuit", JSON.stringify(serialise(st)));
    this.stopTraining(false); this.training = null;
    this.calculate();
  }
  calculate() {
    const st = this.store.state, ir = toIR(st), names = ir.params, id = ++this.request;
    this.result = null; this.error = null; clearTimeout(this.late); clearTimeout(this.wait);
    if (!names.length) { this.busy = null; this.results.render(); return; }
    if (readoutEmpty(st)) { this.busy = "The readout is empty, thus no angle can change it. Click a cell at the end of a wire to add X, Y or Z."; this.results.render(); return; }
    this.late = setTimeout(() => { this.busy = "The calculation runs."; this.results.render(); }, 250);       // short calculations show no message
    if (this.pending) { this.worker.terminate(); this.worker = null; }
    this.worker ??= this.newWorker();
    this.pending = id;
    this.names = names; this.data = ir.data;
    this.wait = setTimeout(() => this.worker.postMessage({ id, task: "laws", ir }), 30);
  }
  newWorker() {
    const w = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    w.onmessage = ({ data: m }) => {
      if (m.id !== this.request) return;
      if (m.progress) { this.busy = `The calculation runs. The gradients span ${m.progress[0]} of at most ${m.progress[1]} directions.`; this.results.progress(this.busy); return; }
      clearTimeout(this.late); this.pending = null; this.busy = null;
      if (m.error) { this.error = m.error; this.results.render(); return; }
      this.result = { ...m.result, names: this.names, data: this.data };
      this.sort(); this.canvas.paint(); this.results.all = false; this.results.render();
    };
    w.onerror = (e) => { clearTimeout(this.late); this.pending = null; this.worker = null; this.error = `The calculation stopped: ${e.message || "the browser cannot start a module worker"}.`; this.results.render(); };
    return w;
  }
  /** Give each parameter its type: frozen, tied or free, and a mark for the combinations. */
  sort() {
    const r = this.result, kinds = new Map(), combo = new Set(r.laws.filter((l) => l.kind === "combination").flatMap((l) => l.v.map(([i]) => i)));
    this.groupLetter = new Map();
    for (const i of r.frozen) kinds.set(r.names[i], { kind: "frozen" });
    r.groups.forEach((g, k) => {
      const tied = g.length > 1, all = g.some(([i]) => combo.has(i));
      if (tied) this.groupLetter.set(k, this.groupLetter.size);
      for (const [i] of g) kinds.set(r.names[i], { kind: tied ? "tied" : all ? "combination" : "free", combo: all, group: k, letter: tied ? letter(this.groupLetter.get(k)) : "" });
    });
    this.kinds = kinds;
  }
  runTraining(options) {
    this.stopTraining(false);
    this.training = { running: true, text: "The training runs." }; this.results.render();
    const ir = toIR(this.store.state), w = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    this.trainer = w;
    const end = (patch) => { w.terminate(); if (this.trainer === w) { this.trainer = null; this.training = patch; this.results.render(); } };
    w.onmessage = ({ data: m }) => {
      if (m.progress) { if (this.training) this.training.text = `Step ${m.progress[0]} of ${m.progress[1]}`; const q = this.results.root.querySelector(".page .quiet"); if (q && this.training?.running) q.textContent = this.training.text; return; }
      end(m.error ? { error: m.error } : { data: m.result });
    };
    w.onerror = () => end({ error: "The training stopped." });
    w.postMessage({ id: 1, task: "train", ir, laws: { laws: this.result.laws, I: this.result.I, R: this.result.R }, options: { ...options } });
  }
  stopTraining(show = true) { this.trainer?.terminate(); this.trainer = null; if (show) { this.training = null; this.results.render(); } }

  // ---------------------------------------------------------------------------------------------- links between the panels
  select(ids, panel = null) { this.selection = ids; this.panel = panel; this.canvas.render(); this.inspector.render(true); }
  highlight(name) {
    const r = this.result;
    if (!name || !r) { this.lightLaw(null); return; }
    const i = r.names.indexOf(name), g = r.groups.find((x) => x.some(([j]) => j === i));
    const kind = this.kinds.get(name)?.kind;
    if (g && g.length > 1) this.lightLaw({ names: g.map(([j]) => r.names[j]), kind: "tied" });
    else if (kind === "combination") { const l = r.laws.find((x) => x.kind === "combination" && x.v.some(([j]) => j === i)); this.lightLaw({ names: l.v.map(([j]) => r.names[j]), kind }); }
    else this.lightLaw({ names: [name], kind: kind || "free" });
  }
  lightLaw(law) {
    const key = law ? law.names.join("\u0001") : "";
    if (key === (this.lit ? this.lit.names.join("\u0001") : "")) return;
    this.lit = law; this.canvas.light(law); this.results.light(law);
  }

  // ---------------------------------------------------------------------------------------------- edits
  arm(item) {
    this.armed = item; this.canvas.preview = null; this.canvas.geoBase = null; this.canvas.armedOps = null; this.canvas.render(); this.palette.render();
    $("#armed").replaceChildren(...(item ? [item.type === "letter" ? `Click a cell at the end of a wire to write ${item.label}. ` : `Click the circuit to add ${item.label}. `, h("button", { type: "button", onclick: () => this.arm(null) }, "Stop (Esc)")] : []));
    $("#armed").hidden = !item;
  }
  freshData(st) { let k = 0; for (const s of variablesOf(st.ops).data) { const m = /^x(\d+)$/.exec(s); if (m) k = Math.max(k, +m[1]); } return `x${k + 1}`; }
  /** Make the gates of a palette item. */
  build(item, st) {
    const fresh = freshNames(st.ops);
    if (item.type === "block") {
      const layer = Math.floor(st.ops.filter((o) => o.g === "Rot").length / st.n);
      return { block: true, wires: st.n, ops: BLOCKS.find((b) => b.id === item.id).make(st.n, fresh, layer).map((o) => ({ ...o, id: o.id || `b${Math.random().toString(36).slice(2)}` })) };
    }
    const k = GATES[item.id].n;
    return { wires: k, ops: [makeOp(item.id, range(k), fresh, item.data ? () => this.freshData(st) : null)] };
  }
  append(item) {
    const st = this.store.state;
    if (item.type === "letter") { this.arm(item); return; }
    const made = this.build(item, st), base = made.wires > st.n ? { ...st, n: made.wires } : st;
    if (st.ops.length + made.ops.length > MAX_OPS) { toast(`The limit is ${MAX_OPS} gates.`, true); return; }
    const sel = st.ops.find((o) => this.selection.has(o.id));
    const ops = item.type === "block" ? made.ops : made.ops.map((o) => ({ ...o, w: this.canvas.wiresAt(o.w.length, sel ? sel.w[0] : 0, base.n) }));
    this.store.set(insertOps(base, base.ops.length, ops));
    if (item.type === "gate") this.select(new Set(ops.map((o) => o.id)));
    const sc = this.canvas.scroller; sc.scrollTo({ left: sc.scrollWidth, behavior: "smooth" });
  }
  setReadout(id, keepPanel = false) {
    const st = this.store.state;
    this.store.set({ ...st, readout: READOUTS.find((r) => r.id === id).make(st.n), setting: st.setting === "state" ? "operator" : st.setting });
    if (keepPanel) this.inspector.render(true);
    const sc = this.canvas.scroller; sc.scrollTo({ left: sc.scrollWidth, behavior: "smooth" });
  }
  addTerm(j = null) {
    const st = this.store.state, outputs = st.readout.outputs, k = j ?? outputs.length - 1;
    this.store.set({ ...st, readout: { kind: "pauli", outputs: outputs.map((t, a) => (a === k ? [...t, [1, []]] : t)) } });
    this.select(new Set(), "readout");
  }
  deleteWire(q) { this.store.set(removeWire(this.store.state, q)); }
  duplicate() {
    const st = this.store.state, ops = st.ops.filter((o) => this.selection.has(o.id));
    if (!ops.length) return;
    const copies = cloneOps(ops, freshNames(st.ops));
    this.store.set(insertOps(st, st.ops.indexOf(ops[ops.length - 1]) + 1, copies)); this.select(new Set(copies.map((o) => o.id)));
  }
  /** Move the selected gates by one wire or one place in time. */
  nudge(dq, dt) {
    const st = this.store.state, ids = this.selection, ops = st.ops.filter((o) => ids.has(o.id));
    if (!ops.length) return;
    if (dq) {
      const w = ops.flatMap((o) => o.w);
      if (Math.min(...w) + dq < 0 || Math.max(...w) + dq >= st.n) return;
      this.store.set({ ...st, ops: st.ops.map((o) => (ids.has(o.id) ? { ...o, w: o.w.map((q) => q + dq) } : o)) });
      return;
    }
    const meet = (a, b) => Math.min(...a.w) <= Math.max(...b.w) && Math.min(...b.w) <= Math.max(...a.w), list = [...st.ops];
    const edge = dt < 0 ? list.findIndex((o) => ids.has(o.id)) : list.findLastIndex((o) => ids.has(o.id));
    let i = edge + dt;
    while (i >= 0 && i < list.length && !ops.some((o) => meet(o, list[i]))) i += dt;             // skip gates on other wires
    if (i < 0 || i >= list.length) return;
    const [x] = list.splice(i, 1);
    const at = dt < 0 ? list.findLastIndex((o) => ids.has(o.id)) + 1 : list.findIndex((o) => ids.has(o.id));
    list.splice(at, 0, x);
    this.store.set({ ...st, ops: list });
  }
  importCircuit(c, numeric, name) {
    const s = fromRecorded(c, numeric, this.store.state.setting);
    this.selection = new Set(); this.panel = null;
    this.store.set({ ...s, name });
    this.canvas.zoom = 1; this.canvas.render();
    if (this.canvas.W > this.canvas.scroller.clientWidth) this.canvas.setZoom(Math.max(0.55, (this.canvas.scroller.clientWidth - 24) / this.canvas.W));
    this.canvas.scroller.scrollLeft = 0;
  }
  saveCode(text) { memory.set("code", text); }
  loadCode() { return memory.get("code"); }

  // ---------------------------------------------------------------------------------------------- header, toolbar and keyboard
  toolbar() {
    const st = this.store.state;
    $("#qubits").textContent = String(st.n); $("#fewer").disabled = st.n <= 1; $("#more").disabled = st.n >= MAX_WIRES;
    $("#setting").value = st.setting; $("#undo").disabled = !this.store.past.length; $("#redo").disabled = !this.store.future.length;
  }
  chrome() {
    const on = (id, f) => $(id).addEventListener("click", f);
    on("#undo", () => this.store.undo()); on("#redo", () => this.store.redo());
    on("#more", () => this.store.set(addWire(this.store.state))); on("#fewer", () => this.store.set(removeWire(this.store.state, this.store.state.n - 1)));
    on("#zoom-in", () => this.canvas.setZoom(this.canvas.zoom * 1.2)); on("#zoom-out", () => this.canvas.setZoom(this.canvas.zoom / 1.2)); on("#zoom-fit", () => this.canvas.fit());
    on("#edit-readout", () => this.select(new Set(), "readout"));
    on("#clear", () => { const st = this.store.state; this.store.set({ ...st, ops: [], name: "" }); toast("The circuit is empty. Use Undo to get the gates again."); });
    $("#setting").addEventListener("change", (e) => this.store.set({ ...this.store.state, setting: e.target.value }));
    const tab = (id) => { for (const t of ["gates", "code"]) { $(`#tab-${t}`).setAttribute("aria-selected", String(t === id)); $(`#${t}`).hidden = t !== id; } document.body.classList.toggle("with-code", id === "code"); if (id === "code") { this.arm(null); this.code.refresh(); } };
    on("#tab-gates", () => tab("gates")); on("#tab-code", () => tab("code")); this.showTab = tab;
    // menus
    $("#menu-examples .menu").append(...EXAMPLES.map((x) => h("button", { type: "button", onclick: () => { this.store.set({ ...x.make(), name: x.name }); this.selection = new Set(); this.panel = null; this.inspector.render(true); this.canvas.zoom = 1; this.canvas.render(); if (this.canvas.W > this.canvas.scroller.clientWidth) this.canvas.setZoom(Math.max(0.55, (this.canvas.scroller.clientWidth - 24) / this.canvas.W)); this.canvas.scroller.scrollLeft = 0; } }, h("b", null, x.name), h("small", null, x.note))));
    const need = (f) => () => { if (this.result) f(this.result); else toast("This circuit has no result at this time.", true); };
    const item = (name, note, f) => h("button", { type: "button", onclick: f }, h("b", null, name), h("small", null, note));
    $("#menu-export .menu").append(
      item("PennyLane code", "circuit.py", () => download("circuit_pennylane.py", toPennyLane(this.store.state), "text/x-python")),
      item("Qiskit code", "circuit.py", () => download("circuit_qiskit.py", toQiskit(this.store.state), "text/x-python")),
      item("Drawing", "SVG with the law colors", async () => download("circuit.svg", this.canvas.toFile(await drawingCss()), "image/svg+xml")),
      item("Laws as LaTeX", "align environment", need((r) => download("laws.tex", lawsToLatex(r, r.names)))),
      item("Laws as CSV", "one row for each law", need((r) => download("laws.csv", lawsToCsv(r, r.names), "text/csv"))),
      item("Laws as JSON", "with the reconstruction matrix", need((r) => download("laws.json", lawsToJson(r, r.names), "application/json"))),
      item("Circuit file", "JSON, to open again later", () => download("circuit.json", JSON.stringify(serialise(this.store.state)), "application/json")),
      item("Open a circuit file", "JSON", () => $("#file").click()));
    $("#file").addEventListener("change", async (e) => { const f = e.target.files[0]; e.target.value = ""; if (!f) return; try { this.store.set(deserialise(JSON.parse(await f.text()))); } catch { toast("The file does not have a correct circuit.", true); } });
    for (const d of document.querySelectorAll("details.drop")) d.addEventListener("click", (e) => { if (e.target.closest(".menu button")) d.open = false; });
    document.addEventListener("pointerdown", (e) => { for (const d of document.querySelectorAll("details.drop[open]")) if (!d.contains(e.target)) d.open = false; });
    const link = async () => `${location.origin}${location.pathname}#c=${await encodeLink(serialise(this.store.state))}`;
    this.feedback = new Feedback(link);
    on("#share", async () => {
      const url = await link();
      if (url.length > 30000) { toast("This circuit is too large for a link. Use Export, then Circuit file.", true); return; }
      try { await navigator.clipboard.writeText(url); toast("The link to this circuit is on the clipboard."); } catch { prompt("Copy this link:", url); }
    });
    const dark = () => document.documentElement.dataset.theme === "dark" || (!document.documentElement.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);
    const theme = (t) => { document.documentElement.dataset.theme = t; memory.set("theme", t); $("#theme").replaceChildren(icon(t === "dark" ? "sun" : "moon")); };
    $("#theme").replaceChildren(icon(dark() ? "sun" : "moon")); on("#theme", () => theme(dark() ? "light" : "dark"));
    on("#help", () => $("#help-dialog").showModal()); on("#help-close", () => $("#help-dialog").close());
    $("#help-dialog").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
  }
  keys() {
    document.addEventListener("keydown", (e) => {
      if (e.target.matches?.("input, textarea, select") || $("dialog[open]")) return;
      const cmd = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
      if (cmd && k === "z") { e.preventDefault(); if (e.shiftKey) this.store.redo(); else this.store.undo(); return; }
      if (cmd && k === "y") { e.preventDefault(); this.store.redo(); return; }
      if (cmd && k === "a") { e.preventDefault(); this.select(new Set(this.store.state.ops.map((o) => o.id))); return; }
      if (cmd) return;
      if (k === "escape") { if (this.armed) this.arm(null); else this.select(new Set()); for (const d of document.querySelectorAll("details.drop[open]")) d.open = false; return; }
      if (!this.selection.size) return;
      if (k === "delete" || k === "backspace") { e.preventDefault(); this.store.set(removeOps(this.store.state, this.selection)); this.select(new Set()); }
      else if (k === "d") { e.preventDefault(); this.duplicate(); }
      else { const m = { arrowup: [-1, 0], arrowdown: [1, 0], arrowleft: [0, -1], arrowright: [0, 1] }[k]; if (m) { e.preventDefault(); this.nudge(...m); } }
    });
  }
}

/** The style of the exported drawing: the rules for the circuit with the colors of the theme that is active. */
async function drawingCss() {
  const css = await (await fetch(new URL("../css/circuit.css", import.meta.url))).text(), style = getComputedStyle(document.documentElement);
  return css.replace(/var\((--[\w-]+)\)/g, (_, v) => style.getPropertyValue(v).trim() || "#000").replace(/url\([^)]*\)/g, "none");
}

const app = new App();
app.start();
window.pqcLaws = app;                                   // for tests
