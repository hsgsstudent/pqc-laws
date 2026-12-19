// The circuit drawing: wires, gates, the readout grid, drag and drop, selection and zoom.
import { s, h, svgName, exprParts } from "./dom.js";
import { GATES } from "../gates.js";
import { isNum, names, fmtNum, format } from "../expr.js";
import { layout, insertionIndex, insertOps, removeOps, range, variablesOf } from "../model.js";
import { coefText, splitName } from "../codegen.js";

const ROW = 58, TOP = 40, LEFT = 78, BOX = 42, CELL = 26;
const CYCLE = { I: "Z", Z: "X", X: "Y", Y: "I" };
const textWidth = (t, size = 13) => t.length * size * 0.52;

/** Short names for the drawing: weights -> w.  Each short name is the shortest prefix that is different from all others. */
function shortNames(ops) {
  const v = variablesOf(ops), base = [...new Set([...v.params, ...v.data].map((x) => splitName(x).base))], out = new Map();
  for (const b of base) if (b.length > 3) for (let k = 1; k <= b.length; k++) { const t = b.slice(0, k); if (base.every((c) => c === b || !c.startsWith(t))) { out.set(b, t); break; } }
  return out;
}
let short = new Map();
const nameLength = (x) => { const { base, sub } = splitName(x); return (short.get(base) ?? base).length + sub.length * 0.75; };

/** The text of one angle: parts with names, not longer than the space on the gate. */
function chipParts(e) {
  if (isNum(e)) return { parts: [{ text: fmtNum(e) }], width: Math.max(30, textWidth(fmtNum(e)) + 12) };
  let parts = exprParts(e), size = parts.reduce((a, p) => a + (p.name ? nameLength(p.name) : p.text.length), 0);
  if (size > 16) {
    const out = []; let k = 0;
    for (const p of parts) { const l = p.name ? nameLength(p.name) : p.text.length; if (k + l > 13) break; out.push(p); k += l; }
    parts = [...(out.length ? out : [parts[0]]), { text: "…" }]; size = k + 1;
  }
  return { parts, width: Math.max(30, size * 6.3 + 14) };
}

/** Describe the drawing of one gate. */
function shape(o) {
  const G = GATES[o.g], chips = o.a.map(chipParts), label = o.label || G.label || o.g, multi = o.w.length > 1;
  const inner = chips.reduce((a, c) => a + c.width, 0);
  if (!multi) return { nodes: [{ type: "box", text: label, chips }], width: chips.length ? Math.max(44, inner) : Math.max(36, textWidth(label, 13) + 16) };
  if (G.draw) {
    const target = G.draw.indexOf("R");
    const nodes = [...G.draw].map((c) => ({ type: { c: "dot", "+": "plus", x: "cross" }[c] || "box", text: c === "R" ? G.tl : c, chips: c === "R" ? chips : [] }));
    return { nodes, width: target >= 0 ? Math.max(44, inner) : nodes.some((x) => x.type === "box") ? 36 : 28 };
  }
  const pauli = o.pauli || (G.seq && G.seq.length === 1 ? G.seq[0].p : null);
  const nodes = o.w.map((_, k) => (pauli ? { type: pauli[k] === "I" ? "open" : "box", text: pauli[k], chips: [], small: true } : { type: "box", text: label.slice(0, 5), chips: [], small: true }));
  return { nodes, mid: chips, width: Math.max(inner, pauli ? 30 : textWidth(label.slice(0, 5), 12) + 14, 34) };
}

export class Canvas {
  constructor(scroller, app) {
    Object.assign(this, { scroller, app, zoom: 1, preview: null, drag: null });
    this.svg = s("svg", { class: "circuit", role: "group", "aria-label": "Quantum circuit" });
    this.holder = h("div", { class: "circuit-holder" }, this.svg);
    scroller.append(this.holder);
    this.svg.addEventListener("pointerdown", (e) => this.down(e));
    this.svg.addEventListener("pointermove", (e) => this.hoverMove(e));
    this.svg.addEventListener("pointerleave", () => { if (!this.drag && this.preview) { this.preview = null; this.render(); } this.app.highlight(null); });
    this.svg.addEventListener("keydown", (e) => this.key(e));
  }
  get state() { return this.app.store.state; }
  y(q) { return TOP + BOX / 2 + q * ROW; }

  // ---------------------------------------------------------------------------------------------- drawing
  render() {
    const st = this.preview?.state || this.state, { n, ops } = st, { col, count } = layout(ops, n);
    const focused = document.activeElement?.closest?.("[data-focus]")?.dataset.focus;
    short = shortNames(ops);
    const shapes = ops.map(shape), width = new Array(count).fill(28);
    ops.forEach((o, i) => { width[col[i]] = Math.max(width[col[i]], shapes[i].width); });
    const X = [LEFT + 14];
    for (let c = 0; c < count; c++) X.push(X[c] + width[c] + 14);
    const end = X[count] + 26;
    this.geo = { X, width, count, end, n, col, ops };
    this.spots = new Map();
    const R = this.readout(st, end), W = R.right + 16, H = TOP + n * ROW + 14;
    const wires = range(n).map((q) => {
      const y = this.y(q), name = st.wires?.[q] ?? String(q);
      return s("g", { class: "wire" }, s("line", { x1: LEFT, x2: R.stop, y1: y, y2: y, class: "wire-line" }),
        s("text", { x: LEFT - 10, y: y + 5, "text-anchor": "end", class: "ket" }, st.setting === "operator" ? [s("tspan", { "font-style": "italic" }, "ψ")] : "|0⟩"),
        s("text", { x: 14, y: y + 4, class: "wire-name" }, name.length > 5 ? `${name.slice(0, 4)}…` : name),
        n > 1 && !this.preview ? s("g", { class: "wire-delete", role: "button", tabindex: -1, "aria-label": `Delete qubit ${name}`, data: { wiredel: q } }, s("title", null, `Delete qubit ${name} and its gates`), s("circle", { cx: 16, cy: y, r: 10 }), s("path", { d: `M${12.5} ${y - 3.5}l7 7m0-7l-7 7` })) : null);
    });
    const gates = ops.map((o, i) => this.gate(o, shapes[i], X[col[i]] + width[col[i]] / 2));
    const empty = !ops.length && !this.preview ? s("text", { x: LEFT + 40, y: this.y(Math.min(1, n - 1)) + (n > 1 ? -ROW / 2 : -26) + 5, class: "empty-hint" }, "Drag a gate onto a wire") : null;
    this.arcs = s("g", { class: "arcs" });
    this.box = s("rect", { class: "marquee", visibility: "hidden" });
    this.svg.replaceChildren(s("g", null, wires), empty || "", s("g", null, gates), R.node, this.arcs, this.box);
    this.W = W; this.H = H;
    this.svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    this.svg.setAttribute("width", W * this.zoom); this.svg.setAttribute("height", H * this.zoom);
    this.svg.classList.toggle("armed", !!this.app.armed);
    if (focused) this.svg.querySelector(`[data-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    this.paint();
  }

  chip(c, e, o, k, x, y, last) {
    const g = s("g", { class: "chip", data: { op: o.id, a: k } }), vars = isNum(e) ? [] : [...names(e, "p")];
    if (vars.length) g.dataset.ps = vars.join("\u0001");
    g.append(s("rect", { x: x + 1.5, y, width: c.width - 3, height: 19, rx: 4 }));
    const t = s("text", { x: x + c.width / 2, y: y + 14, "text-anchor": "middle" });
    for (const p of c.parts) t.append(...(p.name ? [s("tspan", { class: p.kind === "p" ? "pv" : "dv", data: { v: p.name } }, svgName(p.name, 13, short))] : [document.createTextNode(p.text)]));
    g.append(t);
    for (const v of vars) { if (!this.spots.has(v)) this.spots.set(v, []); this.spots.get(v).push([x + c.width / 2, y + 9.5]); }
    g.classList.toggle("fixed", isNum(e)); g.classList.toggle("data", !isNum(e) && !vars.length); g.classList.toggle("last", !!last);
    return g;
  }
  gate(o, S, x) {
    const lo = Math.min(...o.w), hi = Math.max(...o.w), sel = this.app.selection.has(o.id), ghost = this.preview?.ids.has(o.id);
    const label = `${GATES[o.g].title}${o.a.length ? `, ${o.a.map((e) => format(e)).join(", ")}` : ""}, qubit ${o.w.join(", ")}`;
    const g = s("g", { class: `op${sel ? " selected" : ""}${ghost ? " ghost" : ""}${o.a.length ? " rotation" : ""}`, data: { id: o.id, focus: o.id }, tabindex: this.state.ops.length <= 400 ? 0 : -1, role: "button", "aria-label": label, "aria-pressed": sel });
    g.append(s("title", null, label));
    if (lo !== hi) g.append(s("line", { x1: x, x2: x, y1: this.y(lo), y2: this.y(hi), class: "link" }), s("line", { x1: x, x2: x, y1: this.y(lo), y2: this.y(hi), class: "link-hit" }));
    S.nodes.forEach((d, k) => {
      const y = this.y(o.w[k]), q = s("g", { class: `node ${d.type}`, data: { k } });
      if (d.type === "dot") q.append(s("circle", { cx: x, cy: y, r: 14, class: "hit" }), s("circle", { cx: x, cy: y, r: 5.5 }));
      else if (d.type === "open") q.append(s("circle", { cx: x, cy: y, r: 14, class: "hit" }), s("circle", { cx: x, cy: y, r: 4 }));
      else if (d.type === "plus") q.append(s("circle", { cx: x, cy: y, r: 12.5 }), s("path", { d: `M${x - 12.5} ${y}h25M${x} ${y - 12.5}v25` }));
      else if (d.type === "cross") q.append(s("circle", { cx: x, cy: y, r: 14, class: "hit" }), s("path", { d: `M${x - 7} ${y - 7}l14 14m0-14l-14 14` }));
      else {
        const w = S.width, tall = d.small ? 28 : d.chips.length ? BOX : 36, inner = d.chips.reduce((a, c) => a + c.width, 0);
        const bw = d.small ? Math.min(w, Math.max(28, textWidth(d.text, 12) + 14)) : w;
        q.append(s("rect", { x: x - bw / 2, y: y - tall / 2, width: bw, height: tall, rx: 6, class: "body" }),
          s("text", { x, y: d.chips.length ? y - 6.5 : y + 4.5, "text-anchor": "middle", class: d.small ? "name small" : "name" }, d.text));
        let cx = x - inner / 2;
        d.chips.forEach((c, j) => { q.append(this.chip(c, o.a[j], o, j, cx, y + 0.5)); cx += c.width; });
      }
      g.append(q);
    });
    if (S.mid?.length) {
      let cx = x - S.mid.reduce((a, c) => a + c.width, 0) / 2;
      const y = (this.y(lo) + this.y(lo + 1)) / 2 - 9.5;
      const m = s("g", { class: "mid" });
      S.mid.forEach((c, j) => { m.append(this.chip(c, o.a[j], o, j, cx, y)); cx += c.width; });
      g.append(m);
    }
    return g;
  }

  /** The readout grid: one column for each Pauli string, aligned with the wires. */
  readout(st, x0) {
    const { n, readout: r } = st, g = s("g", { class: "readout" }), bottom = this.y(n - 1) + BOX / 2;
    g.append(s("line", { x1: x0 - 12, x2: x0 - 12, y1: TOP - 22, y2: bottom, class: "divider" }));
    if (st.setting === "state") {
      range(n).forEach((q) => g.append(s("rect", { x: x0 + 2, y: this.y(q) - 13, width: 92, height: 26, rx: 6, class: "any" })));
      g.append(s("text", { x: x0 + 48, y: TOP - 10, "text-anchor": "middle", class: "coef" }, "any observable"));
      return { node: g, right: x0 + 96, stop: x0 + 2 };
    }
    if (r.kind === "probs") {
      range(n).forEach((q) => {
        const on = r.wires.includes(q), y = this.y(q);
        g.append(s("g", { class: `cell meter${on ? " on" : ""}`, data: { bit: q, focus: `bit${q}` }, tabindex: 0, role: "button", "aria-pressed": on, "aria-label": `Measure qubit ${q}` },
          s("rect", { x: x0, y: y - 15, width: 36, height: 30, rx: 6 }), s("path", { d: `M${x0 + 8} ${y + 6}a10 10 0 0 1 20 0M${x0 + 18} ${y + 6}l7-11` })));
      });
      g.append(s("text", { x: x0 + 18, y: TOP - 10, "text-anchor": "middle", class: "coef" }, "bits"));
      return { node: g, right: x0 + 40, stop: x0 };
    }
    let x = x0;
    r.outputs.forEach((terms, j) => {
      const from = x;
      terms.forEach(([c, l], t) => {
        const map = new Map(l), w = Math.max(CELL, textWidth(coefLabel(c, t), 11) + 6), mid = x + w / 2;
        g.append(s("text", { x: mid, y: TOP - 8, "text-anchor": "middle", class: "coef", data: { coef: `${j}:${t}` } }, coefLabel(c, t)));
        range(n).forEach((q) => {
          const p = map.get(q) || "I", y = this.y(q);
          g.append(s("g", { class: `cell ${p === "I" ? "id" : "on"}`, data: { ro: `${j}:${t}:${q}`, focus: `ro${j}:${t}:${q}` }, tabindex: n * terms.length <= 400 ? 0 : -1, role: "button", "aria-label": `Output ${j + 1}, term ${t + 1}, qubit ${q}: ${p}` },
            s("rect", { x: mid - CELL / 2, y: y - CELL / 2, width: CELL, height: CELL, rx: 6 }), p === "I" ? s("circle", { cx: mid, cy: y, r: 2 }) : s("text", { x: mid, y: y + 5, "text-anchor": "middle" }, p)));
        });
        x += w + 3;
      });
      if (r.outputs.length > 1) g.append(s("text", { x: (from + x - 3) / 2, y: 13, "text-anchor": "middle", class: "out-name" }, `output ${j + 1}`), s("path", { d: `M${from + 2} 20v-3h${x - 3 - from - 4}v3`, class: "bracket" }));
      x += r.outputs.length > 1 ? 10 : 0;
    });
    const my = (this.y(0) + this.y(n - 1)) / 2;
    g.append(s("g", { class: "add-term", role: "button", tabindex: 0, "aria-label": "Add a term to the observable", data: { addterm: "1", focus: "addterm" } }, s("title", null, "Add a term to the observable"), s("rect", { x: x + 3, y: my - 13, width: 24, height: 26, rx: 6 }), s("path", { d: `M${x + 10} ${my}h10m-5-5v10` })));
    return { node: g, right: x + 28, stop: x0 };
  }

  /** Put the law colors on the angles. */
  paint() {
    const kinds = this.app.kinds;
    for (const c of this.svg.querySelectorAll(".chip[data-ps]")) {
      const ks = c.dataset.ps.split("\u0001").map((v) => kinds?.get(v)), same = ks.every((k) => k && k.kind === ks[0]?.kind);
      c.classList.remove("frozen", "tied", "free", "mixed", "combo", "combination");
      if (!ks[0]) continue;
      c.classList.add(same ? ks[0].kind : "mixed");
      if (same && ks.some((k) => k.combo)) c.classList.add("combo");
      if (!same) for (const v of c.querySelectorAll(".pv")) v.setAttribute("class", `pv ${kinds.get(v.dataset.v)?.kind || ""}`);
    }
    this.light(this.app.lit);
  }
  /** Show the parameters of one law, with arcs between them. */
  light(law) {
    this.arcs.replaceChildren();
    this.svg.classList.toggle("dimmed", !!law);
    for (const c of this.svg.querySelectorAll(".chip.lit")) c.classList.remove("lit");
    if (!law) return;
    const set = new Set(law.names);
    for (const c of this.svg.querySelectorAll(".chip[data-ps]")) if (c.dataset.ps.split("\u0001").some((v) => set.has(v))) c.classList.add("lit");
    const pts = law.names.map((v) => this.spots.get(v)?.[0]).filter(Boolean).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (let i = 1; i < pts.length && i < 60; i++) {
      const [x1, y1] = pts[i - 1], [x2, y2] = pts[i], bend = Math.min(30, 10 + Math.abs(x2 - x1) * 0.08);
      if (Math.abs(x2 - x1) < 24) { const a = Math.max(x1, x2) + 14; this.arcs.append(s("path", { class: `arc ${law.kind}`, d: `M${x1 + 14} ${y1}C${a + 16} ${y1 + 4},${a + 16} ${y2 - 4},${x2 + 14} ${y2}` })); continue; }
      this.arcs.append(s("path", { class: `arc ${law.kind}`, d: `M${x1} ${y1 - 9}C${x1 + (x2 - x1) * 0.25} ${y1 - 9 - bend},${x1 + (x2 - x1) * 0.75} ${y2 - 9 - bend},${x2} ${y2 - 9}` }));
    }
  }
  setZoom(z) { this.zoom = Math.max(0.25, Math.min(2, z)); this.render(); }
  fit() { this.setZoom(Math.min(1.1, (this.scroller.clientWidth - 24) / this.W)); this.scroller.scrollLeft = 0; }

  // ---------------------------------------------------------------------------------------------- position of the pointer
  point(e) { const r = this.svg.getBoundingClientRect(); return [(e.clientX - r.left) / this.zoom, (e.clientY - r.top) / this.zoom]; }
  /** Find the column and the wire below the pointer, or null outside the drawing. */
  target(e, geo) {
    const a = this.scroller.getBoundingClientRect();
    if (e.clientX < a.left || e.clientX > a.right || e.clientY < a.top || e.clientY > a.bottom) return null;
    const [x, y] = this.point(e), q = Math.max(0, Math.min(geo.n - 1, Math.round((y - TOP - BOX / 2) / ROW)));
    let c = 0;
    while (c < geo.count && x > geo.X[c] + geo.width[c] / 2) c++;
    const inside = c > 0 && x < geo.X[c - 1] + geo.width[c - 1] ? c - 1 : c;        // the column that contains the pointer
    return { c, inside, q, x };
  }
  /** Wires for a new gate with k qubits at wire q. */
  wiresAt(k, q, n) { const a = Math.max(0, Math.min(q, n - k)); return range(k).map((i) => a + i); }
  /** Insert at a target: an empty place in the column, or before the gate in this place. */
  place(st, ops, t, wires, geo) {
    const lo = Math.min(...wires), hi = Math.max(...wires);
    const busy = geo.ops.some((o, i) => geo.col[i] === t.inside && Math.min(...o.w) <= hi && Math.max(...o.w) >= lo);
    const i = insertionIndex(st.ops, st.n, busy ? t.c : t.inside, wires);
    return { state: insertOps(st, i, ops), ids: new Set(ops.map((o) => o.id)) };
  }

  // ---------------------------------------------------------------------------------------------- drag and drop
  /** Start to drag a palette item: {type: "gate" | "block" | "letter", id, label}. */
  startItem(item, e, onClick) {
    const x0 = e.clientX, y0 = e.clientY;
    const ghost = h("div", { class: `drag-ghost ${item.type}` }, item.label);
    const geo = this.geo, base = this.state;
    let active = false, made = null;
    const move = (ev) => {
      if (!active) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
        active = true; this.drag = item; document.body.append(ghost); document.body.classList.add("dragging");
        this.app.arm(null);
        if (item.type === "gate" || item.type === "block") made = this.app.build(item, base);
      }
      ghost.style.transform = `translate(${ev.clientX}px, ${ev.clientY}px)`;
      this.scrollEdge(ev);
      if (item.type === "letter") { this.letterTarget(ev); return; }
      const t = made && this.target(ev, geo);
      ghost.classList.toggle("over", !!t);
      this.previewAt(t, base, made, geo);
    };
    const stop = (ev, cancel) => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", off); window.removeEventListener("keydown", esc);
      ghost.remove(); document.body.classList.remove("dragging"); this.drag = null;
      if (!active) { if (!cancel) onClick?.(ev); return; }
      const p = this.preview; this.preview = null; this.lastKey = null;
      if (cancel) { this.letterTarget(null); this.render(); return; }
      if (item.type === "letter") { const cell = this.letterTarget(ev); this.letterTarget(null); if (cell) this.setLetter(cell.dataset.ro, item.id); return; }
      if (p) { this.app.store.set(p.state); this.app.select(item.type === "gate" ? p.ids : new Set()); } else this.render();
    };
    const up = (ev) => stop(ev, false), off = (ev) => stop(ev, true), esc = (ev) => { if (ev.key === "Escape") stop(ev, true); };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", off); window.addEventListener("keydown", esc);
  }
  previewAt(t, base, made, geo) {
    const key = t ? `${t.c}:${t.inside}:${t.q}` : "none";
    if (key === this.lastKey) return;
    this.lastKey = key;
    if (!t) { if (this.preview) { this.preview = null; this.render(); } return; }
    const st = made.wires > base.n ? { ...base, n: made.wires } : base;
    const ops = made.block ? made.ops : made.ops.map((o) => ({ ...o, w: this.wiresAt(o.w.length, t.q, st.n) }));
    this.preview = this.place(st, ops, t, made.block ? range(st.n) : ops[0].w, geo);
    this.render();
  }
  letterTarget(ev) {
    for (const x of this.svg.querySelectorAll(".cell.drop")) x.classList.remove("drop");
    if (!ev) return null;
    const c = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.("[data-ro]");
    c?.classList.add("drop");
    return c || null;
  }
  scrollEdge(ev) {
    const a = this.scroller.getBoundingClientRect();
    if (ev.clientY < a.top || ev.clientY > a.bottom) return;
    if (ev.clientX > a.right - 36 && ev.clientX < a.right + 20) this.scroller.scrollLeft += 14;
    if (ev.clientX < a.left + 36 && ev.clientX > a.left - 20) this.scroller.scrollLeft -= 14;
  }

  down(e) {
    if (e.button) return;
    const hit = (sel) => e.target.closest(sel);
    const cell = hit("[data-ro]"), bit = hit("[data-bit]"), del = hit("[data-wiredel]");
    if (cell) { e.preventDefault(); cell.focus?.({ preventScroll: true }); this.setLetter(cell.dataset.ro, this.app.armed?.type === "letter" ? this.app.armed.id : null); return; }
    if (bit) { this.toggleBit(+bit.dataset.bit); return; }
    if (hit("[data-addterm]")) { this.app.addTerm(); return; }
    if (hit("[data-coef]")) { this.app.select(new Set(), "readout"); return; }
    if (del) { this.app.deleteWire(+del.dataset.wiredel); return; }
    const op = hit("[data-id]");
    if (this.app.armed && this.app.armed.type !== "letter") { e.preventDefault(); this.placeArmed(e); return; }
    if (op) this.startMove(op.dataset.id, hit("[data-k]") ? +hit("[data-k]").dataset.k : null, e);
    else if (e.pointerType === "mouse") this.marquee(e);
    else this.app.select(new Set());
  }
  startMove(id, k, e) {
    const st = this.state, op = st.ops.find((o) => o.id === id), x0 = e.clientX, y0 = e.clientY;
    if (!op) return;
    if (e.shiftKey || e.metaKey || e.ctrlKey) { const sel = new Set(this.app.selection); if (sel.has(id)) sel.delete(id); else sel.add(id); this.app.select(sel); return; }
    const many = this.app.selection.has(id) && this.app.selection.size > 1, ids = many ? this.app.selection : new Set([id]);
    const base = removeOps(st, ids), moved = st.ops.filter((o) => ids.has(o.id));
    const grab = k !== null ? op.w[k] : Math.max(0, Math.min(st.n - 1, Math.round((this.point(e)[1] - TOP - BOX / 2) / ROW)));
    let active = false, geo = null;
    const move = (ev) => {
      if (!active) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
        active = true; this.drag = op; document.body.classList.add("dragging");
        const { col, count } = layout(base.ops, st.n), g = this.geo;                   // keep the columns of the full drawing during the drag
        geo = { ...g, ops: base.ops, col: base.ops.map((o) => g.col[g.ops.indexOf(o)]), compact: { col, count } };
      }
      this.scrollEdge(ev);
      const t = this.target(ev, geo), key = t ? `${t.c}:${t.inside}:${t.q}` : "none";
      if (key === this.lastKey) return;
      this.lastKey = key;
      if (!t) { this.preview = { state: base, ids: new Set() }; this.render(); this.svg.classList.add("will-delete"); return; }
      this.svg.classList.remove("will-delete");
      const all = moved.flatMap((o) => o.w), shift = Math.max(-Math.min(...all), Math.min(st.n - 1 - Math.max(...all), t.q - grab));
      const ops = moved.map((o) => {
        if (many || k === null || o.w.length === 1) return { ...o, w: o.w.map((q) => q + shift) };
        const w = [...o.w], j = w.indexOf(t.q);                                       // move one end of the gate; exchange the ends if necessary
        if (j >= 0) w[j] = w[k];
        w[k] = t.q;
        return { ...o, w };
      });
      this.preview = this.place(base, ops, t, ops.flatMap((o) => o.w), geo);
      this.render();
    };
    const stop = (cancel) => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", off); window.removeEventListener("keydown", esc);
      document.body.classList.remove("dragging"); this.svg.classList.remove("will-delete"); this.drag = null; this.lastKey = null;
      const p = this.preview; this.preview = null;
      if (!active) { if (!cancel) this.app.select(new Set([id])); return; }
      if (p && !cancel) { this.app.store.set(p.state); this.app.select(new Set([...ids].filter((i) => p.ids.has(i)))); } else this.render();
    };
    const up = () => stop(false), off = () => stop(true), esc = (ev) => { if (ev.key === "Escape") stop(true); };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", off); window.addEventListener("keydown", esc);
  }
  marquee(e) {
    const [x0, y0] = this.point(e), keep = e.shiftKey ? new Set(this.app.selection) : new Set();
    let active = false, sel = keep;
    const move = (ev) => {
      const [x, y] = this.point(ev), a = Math.min(x, x0), b = Math.min(y, y0), w = Math.abs(x - x0), q = Math.abs(y - y0);
      if (!active && Math.hypot(w, q) < 5) return;
      active = true;
      for (const [k, v] of Object.entries({ x: a, y: b, width: w, height: q, visibility: "visible" })) this.box.setAttribute(k, v);
      sel = new Set(keep);
      this.geo.ops.forEach((o, i) => {
        const cx = this.geo.X[this.geo.col[i]] + this.geo.width[this.geo.col[i]] / 2;
        if (cx >= a && cx <= a + w && o.w.some((z) => this.y(z) >= b && this.y(z) <= b + q)) sel.add(o.id);
      });
      for (const g of this.svg.querySelectorAll(".op")) g.classList.toggle("selected", sel.has(g.dataset.id));
    };
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); this.box.setAttribute("visibility", "hidden"); this.app.select(active ? sel : new Set()); };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
  }

  // ---------------------------------------------------------------------------------------------- click to add, hover
  placeArmed(e) {
    const item = this.app.armed, t = this.target(e, this.geoBase || this.geo), base = this.state;
    if (!t || (item.type !== "gate" && item.type !== "block")) return;
    const made = this.app.build(item, base); this.lastKey = null;
    this.previewAt(t, base, made, this.geoBase || this.geo);
    const p = this.preview; this.preview = null; this.lastKey = null; this.geoBase = null; this.armedOps = null;
    if (p) { this.app.store.set(p.state); this.app.select(p.ids); }
  }
  hoverMove(e) {
    if (this.drag) return;
    const a = this.app.armed;
    if (a && a.type === "gate" && e.pointerType === "mouse") {
      if (!this.preview) { this.geoBase = this.geo; this.armedOps = this.app.build(a, this.state); }
      this.previewAt(this.target(e, this.geoBase), this.state, this.armedOps, this.geoBase);
      return;
    }
    const c = e.target.closest?.(".chip[data-ps]");
    if (c === this.over) return;
    this.over = c;
    this.app.highlight(c ? c.dataset.ps.split("\u0001")[0] : null);
  }

  // ---------------------------------------------------------------------------------------------- readout and keyboard
  setLetter(key, p) {
    const [j, t, q] = key.split(":").map(Number), r = this.state.readout;
    const now = new Map(r.outputs[j][t][1]).get(q) || "I", next = p || CYCLE[now];
    const outputs = r.outputs.map((o, a) => (a !== j ? o : o.map(([c, l], b) => (b !== t ? [c, l] : [c, [...l.filter(([w]) => w !== q), ...(next === "I" ? [] : [[q, next]])]]))));
    this.app.store.set({ ...this.state, readout: { kind: "pauli", outputs } });
  }
  toggleBit(q) {
    const w = this.state.readout.wires;
    this.app.store.set({ ...this.state, readout: { kind: "probs", wires: w.includes(q) ? w.filter((x) => x !== q) : [...w, q] } });
  }
  key(e) {
    const t = e.target.closest("[data-focus]");
    if (!t) return;
    const go = e.key === "Enter" || e.key === " ";
    if (t.dataset.ro) {
      if (go) { e.preventDefault(); this.setLetter(t.dataset.ro, null); }
      const p = e.key.toUpperCase();
      if ("IXYZ".includes(p) && p.length === 1 && !e.metaKey && !e.ctrlKey) { e.preventDefault(); e.stopPropagation(); this.setLetter(t.dataset.ro, p); }
    } else if (t.dataset.bit && go) { e.preventDefault(); this.toggleBit(+t.dataset.bit); }
    else if (t.dataset.addterm && go) { e.preventDefault(); this.app.addTerm(); }
    else if (t.dataset.id && go) { e.preventDefault(); this.app.select(new Set([t.dataset.id])); }
  }
  /** Return the drawing as an SVG file with its own styles. */
  toFile(css) {
    const c = this.svg.cloneNode(true);
    c.setAttribute("xmlns", "http://www.w3.org/2000/svg"); c.setAttribute("width", this.W); c.setAttribute("height", this.H);
    for (const x of c.querySelectorAll(".wire-delete, .add-term, .hit, .link-hit, .marquee, .arcs")) x.remove();
    c.prepend(s("style", null, css));
    return new XMLSerializer().serializeToString(c);
  }
}
export const coefLabel = (c, t) => (t === 0 ? `${c < 0 ? "−" : ""}${coefText(c) || (c < 0 ? "1" : "1")}` : `${c < 0 ? "−" : "+"}${coefText(c) || "1"}`);
