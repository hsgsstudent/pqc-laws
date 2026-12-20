// Small helpers for HTML and SVG.  Text goes into text nodes, thus names from links or files cannot add markup.
import { splitName } from "../codegen.js";
import { format } from "../expr.js";

const SVG = "http://www.w3.org/2000/svg";
function fill(el, attrs, kids) {
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.setAttribute("class", v);
    else if (k === "value" && "value" in el) el.value = v;
    else if (k === "data") Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}
export const h = (tag, attrs, ...kids) => fill(document.createElement(tag), attrs, kids);
export const s = (tag, attrs, ...kids) => fill(document.createElementNS(SVG, tag), attrs, kids);
export const $ = (sel, root = document) => root.querySelector(sel);

/** A parameter name in mathematical type: θ with a subscript. */
export function mathName(name) {
  const { base, sub } = splitName(name);
  return h("span", { class: base.length > 1 ? "mv word" : "mv", data: { p: name } }, h("i", null, base), sub ? h("sub", null, sub) : null);
}
/** The same name for SVG text.  short is a map of long base names to short names. */
export function svgName(name, size = 13, short = null) {
  const { base: full, sub } = splitName(name), base = short?.get(full) ?? full;
  return [s("tspan", { "font-style": "italic" }, base), sub ? s("tspan", { dy: "3", "font-size": size * 0.72 }, sub) : null, sub ? s("tspan", { dy: "-3" }, "\u200b") : null];
}
/** Cut an expression into names and other text. */
export const exprParts = (e) => format(e, (k, id) => `\u0001${k}${id}\u0002`).split(/[\u0001\u0002]/).map((t, i) => (i % 2 ? { kind: t[0], name: t.slice(1) } : { text: t })).filter((t) => t.name || t.text);
export const mathExpr = (e) => exprParts(e).map((t) => (t.name ? mathName(t.name) : t.text));

const PATHS = {
  eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12ZM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
  undo: "M8 5 4 9l4 4M4 9h9a5 5 0 0 1 0 10h-2", redo: "m16 5 4 4-4 4m4-4h-9a5 5 0 0 0 0 10h2", trash: "M5 7h14M10 7V5h4v2m-7 0 1 12h8l1-12M10.5 10.5v5m3-5v5", copy: "M9 9h10v10H9zM5 15V5h10",
  plus: "M12 5v14M5 12h14", minus: "M5 12h14", close: "m6 6 12 12M18 6 6 18", play: "M8 5.5v13l10.5-6.5z", stop: "M7 7h10v10H7z", link: "M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 3v2m0 14v2M3 12h2m14 0h2M5.6 5.6 7 7m10 10 1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4", moon: "M19 14.5A7.5 7.5 0 0 1 9.5 5 7.5 7.5 0 1 0 19 14.5Z",
  help: "M9.2 9.2a2.9 2.9 0 1 1 4.2 2.6c-.900.5-1.4 1-1.4 2.1M12 17v.2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z", check: "m5 12.5 4.5 4.5L19 7.5", info: "M12 11v6M12 7.5v.2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z", warn: "M12 4 3 19.5h18L12 4ZM12 10v4.5M12 17v.2", down: "M12 4v11m-4.5-4.5L12 15l4.5-4.5M5 19.5h14",
  code: "m8.5 7-5 5 5 5m7-10 5 5-5 5", repeat: "M5 11V9a2 2 0 0 1 2-2h11l-3-3m4 9v2a2 2 0 0 1-2 2H6l3 3", grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
};
export const icon = (name, size = 18) => s("svg", { viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor", "stroke-width": 1.7, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }, s("path", { d: PATHS[name] }));
export const button = (text, attrs = {}, ic = null) => h("button", { type: "button", ...attrs, class: `btn ${attrs.class || ""}` }, ic ? icon(ic) : null, text ? h("span", null, text) : null);

let toastTimer;
export function toast(text, bad = false) {
  const t = $("#toast");
  t.textContent = text; t.className = bad ? "show bad" : "show";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ""; }, bad ? 5000 : 2200);
}
export async function copy(text, what = "The text") {
  try { await navigator.clipboard.writeText(text); } catch {
    const a = h("textarea", { class: "offscreen" }); a.value = text; document.body.append(a); a.select(); document.execCommand("copy"); a.remove();
  }
  toast(`${what} is on the clipboard.`);
}
export function download(name, text, type = "text/plain") {
  const a = h("a", { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
/** The letter of a tied group: A, B, ..., Z, AA, AB, ... */
export const letter = (k) => { let t = ""; for (k += 1; k > 0; k = Math.floor((k - 1) / 26)) t = String.fromCharCode(65 + ((k - 1) % 26)) + t; return t; };
