// The Python thread.  It loads Pyodide from a public server one time, and then it runs the recorder on the code of the user.
const PYODIDE = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";
const FILES = ["trace_core.py", "fake_pennylane.py", "fake_qiskit.py", "tracer.py"];
const REAL = new Set(["scipy", "networkx", "sympy", "pandas", "sklearn"]);             // all other packages become stand-ins
let ready = null;

async function start(say) {
  say("Python starts. The first time, the browser downloads approximately 12 MB.");
  const { loadPyodide } = await import(`${PYODIDE}pyodide.mjs`);
  const py = await loadPyodide({ indexURL: PYODIDE });
  say("NumPy loads.");
  await py.loadPackage("numpy", { messageCallback: () => {} });
  for (const f of FILES) {
    const r = await fetch(new URL(`../py/${f}`, import.meta.url));
    if (!r.ok) throw new Error(`The file ${f} is not available.`);
    py.FS.writeFile(`/home/pyodide/${f}`, await r.text());
  }
  py.runPython("import sys; sys.path.insert(0, '/home/pyodide'); import tracer");
  return py;
}

self.onmessage = async ({ data }) => {
  const { id, task } = data, say = (text) => self.postMessage({ id, status: text });
  try {
    ready ??= start(say);
    const py = await ready.catch((e) => { ready = null; throw e; });
    if (task === "run") {
      const roots = [...data.code.matchAll(/^\s*(?:from|import)\s+([A-Za-z_]\w*)/gm)].map((m) => m[1]).filter((m) => REAL.has(m));
      if (roots.length) {
        say(`Python loads ${[...new Set(roots)].join(", ")}.`);
        await py.loadPackage([...new Set(roots.map((r) => (r === "sklearn" ? "scikit-learn" : r)))], { messageCallback: () => {} });
      }
      say("The code runs.");
    }
    const tracer = py.pyimport("tracer");
    const text = task === "run" ? tracer.run(data.code) : task === "describe" ? tracer.describe(JSON.stringify(data.options)) : "null";
    tracer.destroy();
    self.postMessage({ id, result: JSON.parse(text) });
  } catch (e) {
    const text = String(e.message || e);
    self.postMessage({ id, error: /import|fetch|network|load/i.test(text) && !/Traceback/.test(text) ? "Python did not load. Make sure that the computer has an Internet connection, then run the code again." : text.split("\n").filter(Boolean).pop() });
  }
};
