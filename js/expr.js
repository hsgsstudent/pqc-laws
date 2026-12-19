// Angle expressions.  An expression is a number or an array:
//   ["p", name]  trainable parameter      ["d", name]  data variable
//   ["+", a, b]  ["*", a, b]  ["/", a, b]  ["^", a, b]  ["-", a]  ["f", functionName, a]

export const isNum = (e) => typeof e === "number";
export const P = (name) => ["p", name];
export const D = (name) => ["d", name];

export function add(a, b) {
  if (isNum(a) && isNum(b)) return a + b;
  if (a === 0) return b;
  if (b === 0) return a;
  return ["+", a, b];
}
export function mul(a, b) {
  if (isNum(a) && isNum(b)) return a * b;
  if (a === 0 || b === 0) return 0;
  if (a === 1) return b;
  if (b === 1) return a;
  if (isNum(b)) return mul(b, a);
  if (isNum(a) && Array.isArray(b) && b[0] === "*" && isNum(b[1])) return mul(a * b[1], b[2]);
  return ["*", a, b];
}
export const neg = (a) => mul(-1, a);

const FN = {
  sin: [Math.sin, Math.cos], cos: [Math.cos, (x) => -Math.sin(x)],
  tan: [Math.tan, (x) => 1 / Math.cos(x) ** 2], exp: [Math.exp, Math.exp],
  log: [(x) => Math.log(Math.abs(x)), (x) => 1 / x], sqrt: [(x) => Math.sqrt(Math.abs(x)), (x) => 0.5 / Math.sqrt(Math.abs(x))],
  tanh: [Math.tanh, (x) => 1 - Math.tanh(x) ** 2], arctan: [Math.atan, (x) => 1 / (1 + x * x)],
  arcsin: [(x) => Math.asin(Math.tanh(x)), (x) => 1 / Math.cosh(x)],
  arccos: [(x) => Math.acos(Math.tanh(x)), (x) => -1 / Math.cosh(x)],
  abs: [Math.abs, Math.sign],
};
export const FUNCTIONS = Object.keys(FN);

/** Call fn(kind, name) for each variable of the expression. */
export function visit(e, fn) {
  if (isNum(e)) return;
  if (e[0] === "p" || e[0] === "d") fn(e[0], e[1]);
  else if (e[0] === "f") visit(e[2], fn);
  else for (let i = 1; i < e.length; i++) visit(e[i], fn);
}
export function names(e, kind) {
  const out = new Set();
  visit(e, (k, n) => { if (k === kind) out.add(n); });
  return out;
}
export const hasP = (e) => names(e, "p").size > 0;
export const hasD = (e) => names(e, "d").size > 0;

/** Write e = sum_j c_j(data) * p_j + r(data).  Return {t: Map(name -> expression), r}, or null if e is not linear. */
export function linear(e) {
  if (isNum(e) || e[0] === "d") return { t: new Map(), r: e };
  if (e[0] === "p") return { t: new Map([[e[1], 1]]), r: 0 };
  const scale = (L, c) => ({ t: new Map([...L.t].map(([k, v]) => [k, mul(v, c)])), r: mul(L.r, c) });
  if (e[0] === "+") {
    const a = linear(e[1]), b = linear(e[2]);
    if (!a || !b) return null;
    const t = new Map(a.t);
    for (const [k, v] of b.t) t.set(k, add(t.has(k) ? t.get(k) : 0, v));
    return { t, r: add(a.r, b.r) };
  }
  if (e[0] === "-") { const a = linear(e[1]); return a && scale(a, -1); }
  if (e[0] === "*") {
    const a = linear(e[1]), b = linear(e[2]);
    if (!a || !b) return null;
    if (a.t.size === 0) return scale(b, a.r);
    if (b.t.size === 0) return scale(a, b.r);
    return null;
  }
  if (e[0] === "/") {
    const a = linear(e[1]);
    if (!a || hasP(e[2])) return null;
    return scale(a, isNum(e[2]) ? 1 / e[2] : ["/", 1, e[2]]);
  }
  return hasP(e) ? null : { t: new Map(), r: e };
}

/** Calculate the value of e.  env has the functions p(name) and d(name).  If grad is a function, call grad(name, de/dname). */
export function evaluate(e, env, grad = null, w = 1) {
  if (isNum(e)) return e;
  switch (e[0]) {
    case "p": if (grad) grad(e[1], w); return env.p(e[1]);
    case "d": return env.d(e[1]);
    case "+": return evaluate(e[1], env, grad, w) + evaluate(e[2], env, grad, w);
    case "-": return -evaluate(e[1], env, grad, -w);
    case "*": {
      const a = evaluate(e[1], env), b = evaluate(e[2], env);
      if (grad) { evaluate(e[1], env, grad, w * b); evaluate(e[2], env, grad, w * a); }
      return a * b;
    }
    case "/": {
      const a = evaluate(e[1], env), b = evaluate(e[2], env);
      if (grad) { evaluate(e[1], env, grad, w / b); evaluate(e[2], env, grad, -w * a / (b * b)); }
      return a / b;
    }
    case "^": {
      const a = evaluate(e[1], env), b = evaluate(e[2], env), v = Math.pow(a, b);
      if (grad) {
        evaluate(e[1], env, grad, w * b * Math.pow(a, b - 1));
        if (hasP(e[2])) evaluate(e[2], env, grad, w * v * Math.log(Math.abs(a)));
      }
      return v;
    }
    case "f": {
      const a = evaluate(e[2], env);
      if (grad) evaluate(e[2], env, grad, w * FN[e[1]][1](a));
      return FN[e[1]][0](a);
    }
    default: throw new Error(`Unknown expression: ${e[0]}`);
  }
}

// ------------------------------------------------------------------------------------------------ text -> expression
/** Parse text such as "2*theta1 + pi/4".  kindOf(name) returns "p" or "d". */
export function parse(text, kindOf) {
  const tok = [];
  const re = /\s*(?:(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|([\p{L}_][\p{L}\p{N}_₀-₉]*(?:\[[\d,\s]*\])*)|(\*\*|[-+*/^()]))/uy;
  let pos = 0;
  while (pos < text.length) {
    if (/^\s*$/.test(text.slice(pos))) break;
    re.lastIndex = pos;
    const m = re.exec(text);
    if (!m) throw new Error(`The character "${text.slice(pos).trim()[0]}" is not permitted.`);
    pos = re.lastIndex;
    if (m[1]) tok.push(Number(m[1])); else if (m[2]) tok.push({ id: m[2].replace(/\s/g, "") }); else tok.push(m[3] === "**" ? "^" : m[3]);
  }
  if (!tok.length) throw new Error("The expression is empty.");
  let i = 0;
  const sum = () => {
    let a = prod();
    while (tok[i] === "+" || tok[i] === "-") a = tok[i++] === "+" ? add(a, prod()) : add(a, neg(prod()));
    return a;
  };
  const prod = () => {
    let a = unary();
    while (tok[i] === "*" || tok[i] === "/" || tok[i] === "(" || tok[i]?.id) {       // 2θ1 means 2*θ1
      const op = tok[i] === "*" || tok[i] === "/" ? tok[i++] : "*", b = unary();
      a = op === "*" ? mul(a, b) : isNum(b) ? mul(a, 1 / b) : ["/", a, b];
    }
    return a;
  };
  const unary = () => {
    if (tok[i] === "-") { i++; return neg(unary()); }
    if (tok[i] === "+") { i++; return unary(); }
    const a = atom();
    if (tok[i] === "^") {
      i++; const b = unary();
      return isNum(a) && isNum(b) ? Math.pow(a, b) : ["^", a, b];
    }
    return a;
  };
  const atom = () => {
    const t = tok[i++];
    if (typeof t === "number") return t;
    if (t === "(") {
      const a = sum();
      if (tok[i++] !== ")") throw new Error("A closing parenthesis is missing.");
      return a;
    }
    if (t && t.id) {
      if (t.id === "pi" || t.id === "π") return Math.PI;
      if (tok[i] === "(" && FN[t.id]) {
        i++; const a = sum();
        if (tok[i++] !== ")") throw new Error("A closing parenthesis is missing.");
        return isNum(a) ? FN[t.id][0](a) : ["f", t.id, a];
      }
      return [kindOf(t.id), t.id];
    }
    throw new Error("The expression is not complete.");
  };
  const out = sum();
  if (i < tok.length) throw new Error("The expression has an unexpected part at the end.");
  return out;
}

// ------------------------------------------------------------------------------------------------ expression -> text
export const GREEK = { theta: "θ", phi: "φ", omega: "ω", beta: "β", gamma: "γ", alpha: "α", lambda: "λ", lam: "λ", delta: "δ", eta: "η", mu: "μ", psi: "ψ" };
const SUB = "₀₁₂₃₄₅₆₇₈₉";
/** Use the Greek letter for a name that starts with its English word: theta1 -> θ1. */
export function canonical(name) {
  const m = /^([a-zA-Z]+)(_?\d.*|\[.*|_.*|)$/.exec(name);
  return m && GREEK[m[1]] ? GREEK[m[1]] + m[2].replace(/^_(?=\d)/, "") : name;
}
/** Return a short display name: theta12 -> θ₁₂. */
export function prettyName(name) {
  const m = /^(\p{L}+)_?(\d+)$/u.exec(name);
  const g = (s) => GREEK[s] || s;
  if (m) return g(m[1]) + [...m[2]].map((c) => SUB[+c]).join("");
  const b = /^(\p{L}+)(\[.*\])$/u.exec(name);
  if (b) return g(b[1]) + b[2];
  return g(name);
}
export function fmtNum(v) {
  if (Number.isInteger(v)) return String(v);
  const r = v / Math.PI;
  for (const den of [1, 2, 3, 4, 6, 8, 12, 16]) {
    const num = r * den;
    if (Math.abs(num - Math.round(num)) < 1e-12 && Math.round(num) !== 0) {
      const k = Math.round(num);
      return `${k === 1 ? "" : k === -1 ? "-" : k}π${den === 1 ? "" : "/" + den}`;
    }
  }
  return String(+v.toPrecision(4));
}
/** Format an expression.  name(kind, id) returns the display name.  prec is the precedence of the parent. */
export function format(e, name = (k, id) => prettyName(id), prec = 0, num = fmtNum) {
  if (isNum(e)) { const s = num(e); return (e < 0 && prec > 0) || (prec > 2 && /\/|.π/.test(s)) ? `(${s})` : s; }
  const par = (s, p) => (prec > p ? `(${s})` : s), f = (x, p = 0) => format(x, name, p, num);
  switch (e[0]) {
    case "p": case "d": return name(e[0], e[1]);
    case "+": {
      const b = e[2], negative = isNum(b) ? b < 0 : b[0] === "*" && isNum(b[1]) && b[1] < 0;
      return par(negative ? `${f(e[1], 1)} − ${f(isNum(b) ? -b : mul(-1, b), 2)}` : `${f(e[1], 1)} + ${f(b, 1)}`, 1);
    }
    case "-": return par(`−${f(e[1], 2)}`, 1);
    case "*": return e[1] === -1 ? par(`−${f(e[2], 2)}`, 1) : par(`${f(e[1], 2)}·${f(e[2], 2)}`, 2);
    case "/": return par(`${f(e[1], 2)}/${f(e[2], 3)}`, 2);
    case "^": return par(`${f(e[1], 4)}^${f(e[2], 3)}`, 3);
    case "f": return `${e[1]}(${f(e[2])})`;
    default: return "?";
  }
}
/** Replace the variables of an expression.  fn(kind, name) returns an expression. */
export function rename(e, fn) {
  if (isNum(e)) return e;
  if (e[0] === "p" || e[0] === "d") return fn(e[0], e[1]);
  if (e[0] === "f") return ["f", e[1], rename(e[2], fn)];
  return [e[0], ...e.slice(1).map((a) => rename(a, fn))];
}
/** Write an expression as text that parse() can read again. */
export const toText = (e) => format(e, (k, id) => id, 0, (v) => {
  const s = fmtNum(v);
  if (s.includes("π") || Number(s) === v) return s;
  return v !== 0 && Math.abs(v) < 1 && Number.isInteger(1 / v) && Math.abs(1 / v) < 1000 ? `1/${1 / v}` : String(v);
}).replaceAll("−", "-").replaceAll("·", "*");

/** Write an expression as Python code.  name(kind, id) returns the Python name. */
export function toPython(e, name, prec = 0) {
  if (isNum(e)) {
    const s = fmtNum(e);
    const t = s.includes("π") ? s.replace(/^(-?)(\d*)π/, (_, g, k) => `${g}${k ? k + " * " : ""}np.pi`).replace("/", " / ") : String(e);
    return prec > 0 && (e < 0 || t.includes(" ")) ? `(${t})` : t;
  }
  const par = (s, p) => (prec > p ? `(${s})` : s);
  const f = (x, p) => toPython(x, name, p);
  switch (e[0]) {
    case "p": case "d": return name(e[0], e[1]);
    case "+": return par(`${f(e[1], 1)} + ${f(e[2], 1)}`, 1);
    case "-": return par(`-${f(e[1], 2)}`, 1);
    case "*": return e[1] === -1 ? par(`-${f(e[2], 2)}`, 1) : par(`${f(e[1], 2)} * ${f(e[2], 2)}`, 2);
    case "/": return par(`${f(e[1], 2)} / ${f(e[2], 3)}`, 2);
    case "^": return par(`${f(e[1], 4)} ** ${f(e[2], 3)}`, 3);
    case "f": return `np.${e[1]}(${f(e[2], 0)})`;
    default: return "?";
  }
}
