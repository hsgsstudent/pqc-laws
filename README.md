# PQC Laws

**Open the page: <https://hsgsstudent.github.io/pqc-laws/>**

PQC Laws is a web page that finds the conservation laws of a parameterized quantum circuit (PQC). You can draw the
circuit with the mouse, or you can use PennyLane or Qiskit code. All calculations run in the browser. There is no server.

A conservation law is a combination of parameters that training cannot change. The laws also decrease the cost of
training. If a circuit has *p* parameters and *q* laws, *p − q* partial derivatives give the full gradient.

## What you can do with the page

- Drag gates and blocks onto the wires, move them, copy them and delete them.
- Write an expression for each angle, for example `θ1`, `2*θ1 + x1` or `π/4`. Use one name in two gates to share a
  parameter.
- Make the readout from Pauli strings, sums of Pauli strings, more than one output, or the probabilities of the bits.
- Run PennyLane or Qiskit code. The page shows the circuit and its laws.
- See each law as frozen (one angle), tied (two angles) or combination (other sums). The colors in the circuit show the
  type.
- Get the list of the *p − q* necessary partial derivatives. Get also the Python code that makes the full gradient.
- Train the circuit in the browser, and compare the laws with the movement of the parameters.
- Export the circuit to PennyLane, Qiskit, SVG or JSON. Export the laws to LaTeX, CSV or JSON.
- Copy a link that contains the full circuit.

## How to run the page on your computer

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000` in a browser. Do not open `index.html` as a file, because browsers do not load
JavaScript modules from a file.

There is no build step. The page has no JavaScript dependencies.

## How to put the page on GitHub Pages

1. Make a new repository on GitHub. Do not add files to it.
2. Put the contents of this folder at the top level of the repository. The folder `.github` must be at the top level.

   ```bash
   git init -b main
   git add .
   git commit -m "Add the web page"
   git remote add origin https://github.com/<account>/<repository>.git
   git push -u origin main
   ```

3. On GitHub, open **Settings > Pages**. Set **Source** to **GitHub Actions**.
4. Open **Actions > Pages**, and click **Run workflow**.

The page is then at `https://<account>.github.io/<repository>/`. After this, each push to `main` runs the tests and
updates the page. If a test fails, the page does not change.

## Results and their limits

The page shows one of these results:

| Result | Meaning |
|---|---|
| Complete | Each smooth law is a function of the laws in the list. This is a theorem. |
| All linear laws | The list contains all linear laws. Other laws are possible. Click **Details** to see the reason. |
| Correct, but possibly not complete | Each law is correct. The circuit is too large for a full simulation, thus other laws are possible. |

The page has two methods:

| Method | Circuits | Limit |
|---|---|---|
| Classes of Pauli strings | Clifford fixed gates, Pauli rotations and Pauli-string outputs | 64 qubits and 6000 gates |
| Random gradients | All other circuits | 12 qubits |

The menu **Laws for** selects the input:

- **All input states and data:** the laws hold for each input state and for each loss of the readout.
- **Input |0…0⟩, all observables:** the laws hold for one input state and for each observable.
- **Input |0…0⟩, this readout only:** the laws hold for one input state and one readout.

The laws hold for exact expectation values and for unitary circuits. Weight decay, hardware noise and shot noise break
the laws. Adam keeps the frozen laws and the tied laws, but it breaks the combination laws.

## PennyLane and Qiskit code

The page runs the Python code in the browser with [Pyodide](https://pyodide.org). It does not install PennyLane or
Qiskit. Small replacement libraries in `py/` have the same names. They record the gates and do not simulate them.

- **PennyLane:** QNodes, the standard gates, `adjoint`, `ctrl`, `pow`, `exp`, Hamiltonians, and the usual templates.
- **Qiskit:** `QuantumCircuit`, `Parameter`, `ParameterVector`, `compose`, `append`, `control`, the circuit library, and
  `SparsePauliOp`.
- **Arguments:** the page finds the shape of each argument from the code. You can change the shape in a table. You can
  also select if the argument is trainable, is data or is a constant.
- **Training loops:** the code can contain optimizers, `torch`, `jax` or plots. The page replaces them and reads only
  the circuit. The time limit is 60 seconds.

The page cannot use these parts:

- noise channels, measurements in the middle of the circuit and gates that depend on a measurement
- `TwoLocalSwapNetwork`, `ParticleConservingU1` and `ParticleConservingU2` of PennyLane.

If the page cannot use a part of the code, it shows a message with the line number.

## Privacy and external files

- The page does not send the circuit or the code to a server. It has no cookies and no statistics.
- The browser keeps the last circuit in its local storage.
- A link contains the circuit after the sign `#`. Browsers do not send this part to the server.
- When you run Python code for the first time, the browser gets Pyodide and NumPy from `cdn.jsdelivr.net`. The download
  is approximately 12 MB. All other parts of the page operate without this download.

**CAUTION: Run only Python code that you trust. The code runs in a separate thread of your browser.**

## Browsers

Use Chrome or Edge 111, Firefox 114, Safari 16.4, or a later version. The page also operates on a telephone and on a
tablet.

## Folders

```text
index.html, icon.svg     the page and its icon
css/                     styles of the page and of the circuit
fonts/                   fonts and their licenses
js/
├── main.js              the application: state, menus and keyboard
├── model.js             the circuit: layout, changes, undo, and the file format
├── expr.js, gates.js    expressions for angles, and the gate library
├── blocks.js            blocks, readouts and examples
├── codegen.js           PennyLane, Qiskit, LaTeX, CSV and JSON text
├── importer.js, py-worker.js   the connection to Python
├── engine/              Pauli strings, Clifford gates, simulator, law finder and training
└── ui/                  circuit editor, palette, inspector, results and code editor
py/                      replacement libraries that record PennyLane and Qiskit code
tests/
├── run.mjs              tests of the engine, the model and the exports
└── recorders/           comparison with the real PennyLane and Qiskit
.github/workflows/       tests and GitHub Pages
```

## Tests

```bash
node tests/run.mjs
```

This test must have Node 20 or later. It compares 172 law counts with the values in the paper. It also compares the two
methods on random circuits, and the training with *p − q* and with *p* partial derivatives.

```bash
pip install pennylane qiskit scipy networkx
python tests/recorders/run.py
```

This test runs 81 PennyLane and Qiskit scripts with the replacement libraries and with the real libraries. Then it
compares the unitaries and the observables. It also runs the exported code of 60 random circuits.

If you change the small script in the `<head>` of `index.html`, calculate its SHA-256 value again. Then change the value
in the `Content-Security-Policy` line. If the values are different, the browser does not run the script.

## License

You can use the page freely. The source code does not have a license at this time, thus you do not have permission to copy
or change it. A license will come later.

The fonts IBM Plex and STIX Two have the SIL Open Font License. The folder `fonts/` contains the license texts.
