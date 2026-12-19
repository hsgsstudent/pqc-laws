// The gate palette: gates, blocks and readout letters that the user drags to the circuit or clicks.
import { h } from "./dom.js";
import { GATES } from "../gates.js";
import { BLOCKS, READOUTS } from "../blocks.js";

const GROUPS = [
  ["Rotations with a parameter", ["RX", "RY", "RZ", "Rot", "P", "RXX", "RYY", "RZZ", "CRX", "CRY", "CRZ", "CP"], ["U3", "RZX", "XY", "G1", "CRot", "CU", "G2"]],
  ["Fixed gates", ["H", "X", "Y", "Z", "S", "T", "SX", "CNOT", "CZ", "SWAP", "ISWAP", "SISWAP"], ["Sdg", "Tdg", "SXdg", "CY", "CH", "ECR", "CCX", "CCZ", "CSWAP"]],
];
const text = (g) => GATES[g].label || g;

export class Palette {
  constructor(root, app) {
    this.app = app; this.root = root;
    const gates = GROUPS.map(([title, main, more]) => {
      const extra = h("div", { class: "tiles", hidden: true }, more.map((g) => this.tile({ type: "gate", id: g, label: text(g) }, GATES[g].title)));
      const open = h("button", { type: "button", class: "more", "aria-expanded": "false", onclick: () => { extra.hidden = !extra.hidden; open.setAttribute("aria-expanded", String(!extra.hidden)); open.textContent = extra.hidden ? "More gates" : "Fewer gates"; } }, "More gates");
      return h("section", null, h("h3", null, title), h("div", { class: "tiles" }, main.map((g) => this.tile({ type: "gate", id: g, label: text(g) }, GATES[g].title))), extra, open);
    });
    const data = h("section", null, h("h3", null, "Rotations with data"), h("div", { class: "tiles" },
      ["RX", "RY", "RZ"].map((g) => this.tile({ type: "gate", id: g, data: true, label: `${g}(x)` }, `${GATES[g].title}. The angle is a data variable.`, "data"))));
    const blocks = h("section", null, h("h3", null, "Blocks"), h("div", { class: "tiles wide" }, BLOCKS.map((b) => this.tile({ type: "block", id: b.id, label: b.label }, b.title))));
    const preset = h("select", { "aria-label": "Readout presets", onchange: (e) => { if (e.target.value) app.setReadout(e.target.value); e.target.value = ""; } },
      h("option", { value: "" }, "Presets"), READOUTS.map((r) => h("option", { value: r.id, title: r.title }, r.label)));
    const readout = h("section", { class: "pinned" }, h("h3", null, "Readout: drag to a wire end"), h("div", { class: "letters" },
      ["X", "Y", "Z"].map((p) => this.tile({ type: "letter", id: p, label: p }, `Pauli ${p} in the observable. Drag it to a cell at the end of a wire.`, "letter")), preset));
    root.append(h("div", { class: "palette" }, gates[0], data, gates[1], blocks), readout);
  }
  tile(item, title, cls = "") {
    const b = h("button", { type: "button", class: `tile ${cls}`, title, "aria-pressed": "false", data: { item: `${item.type}:${item.id}${item.data ? ":x" : ""}` } }, item.label);
    b.addEventListener("pointerdown", (e) => { if (e.button) return; b.setPointerCapture?.(e.pointerId); b.releasePointerCapture?.(e.pointerId); this.app.canvas.startItem(item, e, () => this.click(item)); });
    b.addEventListener("click", (e) => { if (e.detail === 0) this.app.append(item); });             // the keyboard adds the gate immediately
    return b;
  }
  click(item) {
    if (item.type === "block") this.app.append(item);
    else this.app.arm(this.app.armed?.type === item.type && this.app.armed.id === item.id && !!this.app.armed.data === !!item.data ? null : item);
  }
  render() {
    const a = this.app.armed, key = a ? `${a.type}:${a.id}${a.data ? ":x" : ""}` : "";
    for (const b of this.root.querySelectorAll(".tile")) b.setAttribute("aria-pressed", String(b.dataset.item === key));
  }
}
