// The feedback form.  It writes an email to the author of the page, and the user sends it from their own mailbox.
// The page itself sends no data.
import { h, copy } from "./dom.js";
import { FEEDBACK_EMAIL } from "../config.js";

const TYPES = ["Problem", "Idea", "Question"], MAX_TEXT = 5000;
const MAX_LINK = 4000, MAX_MAILTO = 2000, MAX_GMAIL = 7500;    // characters; longer addresses do not operate in all programs

/** The text of one email, and the two addresses that open it. */
export function compose({ to, type, text, link = "" }) {
  const subject = `PQC Laws: ${type}`;
  const circuit = !link ? "" : link.length <= MAX_LINK ? `\n\nCircuit: ${link}` : "\n\nCircuit: too large for a link. Attach the file from Export > Circuit file.";
  const body = text.trim() + circuit, q = encodeURIComponent;
  const mailto = `mailto:${to}?subject=${q(subject)}&body=${q(body.replace(/\r?\n/g, "\r\n"))}`;
  const gmail = `https://mail.google.com/mail/?view=cm&fs=1&to=${q(to)}&su=${q(subject)}&body=${q(body)}`;
  return { subject, body, mailto: mailto.length <= MAX_MAILTO ? mailto : null, gmail: gmail.length <= MAX_GMAIL ? gmail : null };
}

export class Feedback {
  /** getLink gives the link to the circuit that the page shows. */
  constructor(getLink, to = FEEDBACK_EMAIL) {
    this.to = to; this.getLink = getLink; this.link = "";
    for (const b of document.querySelectorAll("[data-feedback]")) { b.hidden = !to; b.addEventListener("click", () => this.open()); }
    if (!to) return;
    const change = () => this.update();
    this.type = h("select", { name: "type", onchange: change }, TYPES.map((t) => h("option", { value: t }, t)));
    this.text = h("textarea", { name: "message", rows: 6, maxlength: MAX_TEXT, oninput: change });
    this.circuit = h("input", { type: "checkbox", name: "circuit", onchange: change });
    this.note = h("p", { class: "result", role: "status", hidden: true });
    this.app = h("a", { class: "btn primary", onclick: (e) => this.go(e, "mailto", "Your email program opens now. If it does not open, use Gmail or copy the message.") }, "Open email program");
    this.gmail = h("a", { class: "btn", target: "_blank", rel: "noopener", onclick: (e) => this.go(e, "gmail", "") }, "Open Gmail");
    this.dialog = h("dialog", { id: "feedback-dialog", "aria-labelledby": "feedback-title" }, h("div", { class: "help feedback" },
      h("h2", { id: "feedback-title" }, "Send feedback"),
      h("p", { class: "lead" }, "Write your message here. Then send it as an email to ", h("a", { href: `mailto:${to}` }, to), "."),
      h("label", { class: "stack" }, h("span", null, "Type"), this.type),
      h("label", { class: "stack" }, h("span", null, "Message"), this.text),
      h("label", { class: "check" }, this.circuit, "Add a link to my circuit"),
      this.note,
      h("div", { class: "actions" },
        h("button", { type: "button", class: "btn", onclick: () => this.dialog.close() }, "Close"),
        h("button", { type: "button", class: "btn", onclick: () => this.copy() }, "Copy message"), this.gmail, this.app)));
    this.dialog.addEventListener("click", (e) => { if (e.target === this.dialog) this.dialog.close(); });
    document.body.append(this.dialog);
    this.update();
  }
  async open() {
    for (const d of document.querySelectorAll("dialog[open]")) d.close();
    this.say(""); this.dialog.showModal(); this.text.focus();
    this.link = await this.getLink(); this.update();
  }
  say(text) { this.note.textContent = text; this.note.hidden = !text; }
  update() {
    this.mail = compose({ to: this.to, type: this.type.value, text: this.text.value, link: this.circuit.checked ? this.link : "" });
    this.app.href = this.mail.mailto || `mailto:${this.to}`; this.gmail.href = this.mail.gmail || "https://mail.google.com/";
  }
  ready() { if (this.text.value.trim()) return true; this.say("Write a message first."); this.text.focus(); return false; }
  async copy() {
    if (!this.ready()) return;
    await copy(`To: ${this.to}\nSubject: ${this.mail.subject}\n\n${this.mail.body}`, "The message");
    this.say(`The message is on the clipboard. Send it to ${this.to}.`);
  }
  go(e, kind, text) {
    if (!this.ready()) { e.preventDefault(); return; }
    if (this.mail[kind]) { this.say(text); return; }
    e.preventDefault(); this.copy();                          // the message is too long for this method
  }
}
