// Train the circuit on a small teacher task.  The check compares the training with p partial derivatives and the training
// with p - q partial derivatives.  It also calculates how well the laws agree with the partial derivatives at each step.
import { Probe, rng } from "./sim.js";

export const MAX_TRAIN_QUBITS = 10;

/** options: {optimizer: "sgd" | "adam", lr, steps, seed}.  laws, I and R come from analyse(). */
export function train(ir, res, { optimizer = "adam", lr = 0.05, steps = 100, seed = 1, batch = 6 } = {}, onProgress) {
  const R = rng(1000 + seed), probe = new Probe(ir, 77 + seed), { sim } = probe, p = sim.p;
  const inputs = Array.from({ length: ir.setting === "operator" ? batch : ir.data.length ? batch : 1 }, () => ({ psi: probe.input(), x: Float64Array.from(ir.data, R.angle) }));
  const outs = ir.setting !== "state" && probe.sums ? probe.sums : Array.from({ length: 3 }, () => probe.observable());
  const value = (obs) => {                              // <psi| O |psi> for the state in sim.re, sim.im
    obs(sim.re, sim.im, sim.lr, sim.li);
    let f = 0;
    for (let b = 0; b < sim.N; b++) f += sim.re[b] * sim.lr[b] + sim.im[b] * sim.li[b];
    return f;
  };
  const outputs = (theta, s) => { sim.setAngles(theta, s.x); sim.re.set(s.psi.re); sim.im.set(s.psi.im); sim.forward(sim.re, sim.im); return outs.map(value); };
  const random = () => Float64Array.from({ length: p }, R.angle);
  const teacher = random(), targets = inputs.map((s) => outputs(teacher, s)), start = random();
  const scale = 1 / (inputs.length * outs.length), ar = new Float64Array(sim.N), ai = new Float64Array(sim.N);

  function lossAndGradient(theta) {
    const g = new Float64Array(p);
    let loss = 0;
    inputs.forEach((s, b) => {
      const d = outputs(theta, s).map((f, j) => f - targets[b][j]);
      for (const x of d) loss += scale * x * x;
      const combined = (re, im, lr, li) => {            // the observable sum_j 2 d_j O_j
        ar.fill(0); ai.fill(0);
        outs.forEach((o, j) => { o(re, im, lr, li); const c = 2 * scale * d[j]; for (let k = 0; k < sim.N; k++) { ar[k] += c * lr[k]; ai[k] += c * li[k]; } });
        lr.set(ar); li.set(ai);
      };
      sim.gradient(s.psi, combined, g);
    });
    return { loss, g };
  }
  const runner = (reduced) => {
    const theta = Float64Array.from(start), m = new Float64Array(p), v = new Float64Array(p), loss = [], drift = [], move = [], size = [], error = [];
    return {
      loss, drift, move, size, error, theta,
      step(t) {
        const L = lossAndGradient(theta);
        let g = L.g;
        if (reduced) {                                  // use only the derivatives in I, then calculate g = R g_I
          const gI = res.I.map((i) => g[i]);
          g = Float64Array.from(res.R, (row) => row.reduce((a, [j, c]) => a + c * gI[j], 0));
        }
        loss.push(L.loss);
        let far = 0;
        for (let i = 0; i < p; i++) far = Math.max(far, Math.abs(theta[i] - start[i]));
        move.push(far);
        let moved = 0, wrong = 0;                       // each law is constant, and the same sum of derivatives is zero
        for (const l of res.laws) {
          let d = 0, s = 0, n = 0;
          for (const [i, c] of l.v) { d += c * (theta[i] - start[i]); s += c * L.g[i]; n += c * c; }
          moved = Math.max(moved, Math.abs(d) / Math.sqrt(n)); wrong = Math.max(wrong, Math.abs(s) / Math.sqrt(n));
        }
        drift.push(moved); error.push(wrong); size.push(L.g.reduce((a, x) => Math.max(a, Math.abs(x)), 0));
        for (let i = 0; i < p; i++) {
          if (optimizer === "sgd") { theta[i] -= lr * g[i]; continue; }
          m[i] = 0.9 * m[i] + 0.1 * g[i]; v[i] = 0.999 * v[i] + 0.001 * g[i] * g[i];
          theta[i] -= (lr * (m[i] / (1 - 0.9 ** (t + 1)))) / (Math.sqrt(v[i] / (1 - 0.999 ** (t + 1))) + 1e-8);
        }
      },
    };
  };
  const full = runner(false), few = runner(true), t0 = performance.now();
  let done = 0;
  for (let t = 0; t <= steps; t++) {
    full.step(t); few.step(t); done = t;
    if (onProgress && t % 5 === 0) onProgress(t, steps);
    if (performance.now() - t0 > 30000) break;
  }
  let gap = 0;
  for (let i = 0; i < p; i++) gap = Math.max(gap, Math.abs(full.theta[i] - few.theta[i]));
  return { steps: done, loss: full.loss, lossFew: few.loss, move: full.move, drift: full.drift, size: full.size, error: full.error, gap, optimizer, lr, outputs: outs.length, inputs: inputs.length };
}
