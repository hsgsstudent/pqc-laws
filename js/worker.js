// The calculation thread.  The page sends {id, task, ir, ...}.  The worker answers with {id, result} or {id, error}.
import { analyse } from "./engine/analyse.js";
import { train } from "./engine/train.js";

self.onmessage = ({ data }) => {
  const { id, task } = data;
  let last = 0;
  const progress = (value, total) => { const t = performance.now(); if (t - last > 120) { last = t; self.postMessage({ id, progress: [value, total] }); } };
  try {
    const result = task === "train" ? train(data.ir, data.laws, data.options, progress) : analyse(data.ir, { onProgress: progress });
    self.postMessage({ id, result });
  } catch (e) {
    self.postMessage({ id, error: e instanceof RangeError ? "The calculation uses more memory than the browser gives." : e.message });
  }
};
