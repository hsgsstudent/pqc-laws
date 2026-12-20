// The number of visitors.  Each browser counts one time.  The request contains no data about the circuit.
import { h, icon } from "./dom.js";
import { VISITS } from "../config.js";

/** Get the number of visitors.  If add is true, count this browser first. */
export async function visitors(add, { url, name } = VISITS, limit = 8000) {
  const r = await fetch(`${url}/${add ? "hit" : "get"}/${name}`, { cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(limit) });
  const { value } = await r.json();
  if (!r.ok || !Number.isInteger(value) || value < 0) throw new Error("The counter gives no number.");
  return value;
}

/** Show the number in root.  memory keeps the information that this browser is in the number. */
export async function showVisitors(root, memory, place = location.hostname, automatic = navigator.webdriver) {
  if (!VISITS.name || place !== VISITS.host) return;
  const add = !automatic && memory.get("visit") !== "1";
  try {
    const n = await visitors(add);
    if (add) memory.set("visit", "1");
    const text = `${n.toLocaleString("en-US")} visitor${n === 1 ? "" : "s"}`;
    root.replaceChildren(icon("eye", 15), h("span", { "aria-hidden": "true" }, n.toLocaleString("en-US")), h("span", { class: "offscreen" }, text));
    root.title = `${text}. Each browser counts one time.`; root.hidden = false;
  } catch { root.hidden = true; }                             // the page operates without the number
}
