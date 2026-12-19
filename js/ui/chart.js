// A line chart with a crosshair.  It is for the training check only.
import { s, h } from "./dom.js";

const sci = (v) => (v === 0 ? "0" : Math.abs(v) >= 0.01 && Math.abs(v) < 1000 ? String(+v.toPrecision(3)) : v.toExponential(1).replace("e+", "e"));

/** series: [{name, values, cls, dash}].  log: use a logarithmic axis and show values below floor at the floor. */
export function lineChart({ title, series, log = false, floor = 1e-17, unit = "step" }) {
  const W = 340, H = 178, L = 44, R = 12, T = 10, B = 24, n = series[0].values.length;
  const all = series.flatMap((x) => x.values), f = log ? (v) => Math.log10(Math.max(v, floor)) : (v) => v;
  let lo = Math.min(...all.map(f)), hi = Math.max(...all.map(f));
  if (log) { lo = Math.floor(lo); hi = Math.ceil(hi); if (hi === lo) hi++; } else { lo = 0; hi = hi || 1; }
  const x = (i) => L + ((W - L - R) * i) / Math.max(1, n - 1), y = (v) => T + (H - T - B) * (1 - (f(v) - lo) / (hi - lo));
  const ticks = log ? Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).filter((e) => (e - lo) % Math.ceil((hi - lo) / 4) === 0).map((e) => [10 ** e, `1e${e}`]) : [0, 0.5, 1].map((k) => [hi * k, sci(hi * k)]);
  const line = s("line", { y1: T, y2: H - B, class: "cross", visibility: "hidden" }), dots = series.map((q) => s("circle", { r: 3.5, class: `dot ${q.cls}`, visibility: "hidden" }));
  const tip = h("div", { class: "tip", hidden: true });
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart", role: "img", "aria-label": `${title}. ${series.map((q) => `${q.name}: ${sci(q.values[0])} at the start, ${sci(q.values[n - 1])} at the end`).join(". ")}` },
    ticks.map(([v, t]) => [s("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "grid" }), s("text", { x: L - 6, y: y(v) + 4, "text-anchor": "end" }, t)]),
    s("text", { x: L, y: H - 7 }, "0"), s("text", { x: W - R, y: H - 7, "text-anchor": "end" }, `${n - 1} ${unit}s`),
    series.map((q) => s("path", { class: `series ${q.cls}${q.dash ? " dash" : ""}`, d: q.values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join("") })), line, dots);
  const box = h("div", { class: "chart-box" }, svg, tip);
  const show = (e) => {
    const r = svg.getBoundingClientRect(), i = Math.max(0, Math.min(n - 1, Math.round((((e.clientX - r.left) / r.width) * W - L) / ((W - L - R) / Math.max(1, n - 1)))));
    line.setAttribute("x1", x(i)); line.setAttribute("x2", x(i)); line.setAttribute("visibility", "visible");
    series.forEach((q, k) => { dots[k].setAttribute("cx", x(i)); dots[k].setAttribute("cy", y(q.values[i])); dots[k].setAttribute("visibility", "visible"); });
    tip.replaceChildren(h("b", null, `${unit} ${i}`), ...series.map((q) => h("span", null, h("i", { class: `key ${q.cls}` }), `${sci(q.values[i])}  `, h("small", null, q.name))));
    tip.hidden = false;
    const px = (x(i) / W) * r.width;
    tip.style.left = `${px > r.width / 2 ? Math.max(0, px - tip.offsetWidth - 10) : px + 10}px`;
  };
  const hide = () => { tip.hidden = true; line.setAttribute("visibility", "hidden"); dots.forEach((d) => d.setAttribute("visibility", "hidden")); };
  svg.addEventListener("pointermove", show); svg.addEventListener("pointerdown", show); svg.addEventListener("pointerleave", hide);
  return h("figure", { class: "plot" }, h("figcaption", null, title), h("ul", { class: "legend" }, series.map((q) => h("li", null, h("i", { class: `key ${q.cls}${q.dash ? " dash" : ""}` }), q.name))), box);
}
export { sci };
