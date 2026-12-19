"""Compare the recorders and the code export of the page with the real PennyLane and Qiskit libraries.

    pip install pennylane qiskit scipy networkx
    python tests/recorders/run.py

The page runs the code of the user with small replacement libraries (`py/`).  This script runs the same code two times:
with the replacement libraries and with the real libraries.  Then it compares the unitaries and the observables.  It also
runs the exported code of random circuits, and compares `full_gradient` with finite differences.
"""
import functools
import inspect
import json
import pickle
import subprocess
import sys
import tempfile
import warnings
import zlib
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
PAULI = {"I": np.eye(2), "X": np.array([[0, 1], [1, 0]]), "Y": np.array([[0, -1j], [1j, 0]]), "Z": np.diag([1, -1])}
# The page does not support these templates.  It must show a message, not an incorrect circuit.
NOT_SUPPORTED = {"pennylane:swap_network", "pennylane:particle_u1", "pennylane:particle_u2"}


def value(name):
    """The value of a parameter.  It depends only on the name, thus the two libraries get equal values."""
    return float(np.random.default_rng(zlib.crc32(name.encode())).uniform(-2, 2))


def array(name, shape):
    if shape == ():
        return value(name)
    a = np.zeros(shape)
    for i in np.ndindex(*shape):
        a[i] = value(f"{name}[{','.join(map(str, i))}]")
    return a


def pauli_matrix(terms, n, little_endian=False):
    total = np.zeros((2 ** n, 2 ** n), complex)
    for c, letters in terms:
        d = dict(map(tuple, letters))
        m = np.eye(1)
        for q in range(n):
            p = PAULI[d.get(q, "I")]
            m = np.kron(p, m) if little_endian else np.kron(m, p)
        total += c * m
    return total


def overlap(u, v):
    return abs(np.trace(u.conj().T @ v)) / len(u) if u.shape == v.shape else 0.0


# --- The parts.  Each part is one process, because the replacement libraries and the real libraries have equal names. ---

def part_record():
    """Run the scripts with the replacement libraries."""
    sys.path.insert(0, str(HERE.parents[1] / "py"))
    import tracer
    import corpus_pennylane
    import corpus_qiskit
    out = {}
    for lib, corpus in (("pennylane", corpus_pennylane.C), ("qiskit", corpus_qiskit.C)):
        for k, item in corpus.items():
            code, shapes = item if lib == "pennylane" else (item, {})
            r = json.loads(tracer.run(code))
            found = [c for c in r["circuits"] if lib == "pennylane" or c["name"] == "qc"]
            if r["error"] or not found:
                out[f"{lib}:{k}"] = dict(error=str(r["error"] or "The script has no circuit."))
                continue
            options = dict(circuit=found[0]["id"], shapes={a: list(s) for a, s in shapes.items()})
            d = json.loads(tracer.describe(json.dumps(options)))
            out[f"{lib}:{k}"] = dict(circuit=d["circuit"]) if d["ok"] else dict(error=str(d["error"]))
    return out


def part_pennylane():
    """Run the PennyLane scripts with the real library."""
    import pennylane as qml
    import corpus_pennylane
    templates = ("GateFabric", "AllSinglesDoubles", "UCCSD")
    out = {}
    for k, (code, shapes) in corpus_pennylane.C.items():
        if f"pennylane:{k}" in NOT_SUPPORTED:
            continue
        space = {"__name__": "__main__"}
        exec(code, space)
        node = space["circuit"]
        tape = qml.tape.make_qscript(node.func)(*[qml.numpy.array(array(a, s)) for a, s in shapes.items()])
        wires = list(node.device.wires) if node.device.wires is not None else sorted(tape.wires)
        ops = [x for o in tape.operations for x in (o.decomposition() if type(o).__name__ in templates else [o])]
        u = np.eye(2 ** len(wires), dtype=complex)
        for o in ops:
            if type(o).__name__ not in ("BasisState", "BasisEmbedding", "StatePrep", "Barrier"):
                u = qml.matrix(o, wire_order=wires) @ u
        out[f"pennylane:{k}"] = dict(u=u, obs=[qml.matrix(m.obs, wire_order=wires) for m in tape.measurements if m.obs is not None])
    return out


def part_qiskit():
    """Run the Qiskit scripts with the real library."""
    import corpus_qiskit
    from qiskit.quantum_info import Operator, SparsePauliOp
    out = {}
    for k, code in corpus_qiskit.C.items():
        space = {"__name__": "__main__"}
        exec(code, space)
        qc = space["qc"]
        qc = qc.remove_final_measurements(inplace=False) if qc.num_clbits else qc
        qc = qc.assign_parameters({p: value(p.name) for p in qc.parameters})
        obs = [SparsePauliOp(space["obs"]).to_matrix()] if "obs" in space else []
        out[f"qiskit:{k}"] = dict(u=Operator(qc).reverse_qargs().data, obs=obs)
    return out


def part_export():
    """Run the exported code of random circuits, and compare the reduced gradient with finite differences."""
    import pennylane as qml
    from qiskit.quantum_info import Operator
    d = json.loads(subprocess.run(["node", "circuits.mjs", "export"], cwd=HERE, check=True, capture_output=True).stdout)
    errors = []
    for i, c in enumerate(d["circuits"]):
        v = (np.array(c["re"]) + 1j * np.array(c["im"])).T
        outputs = c["readout"].get("outputs", [])
        space = {"print": lambda *a: None}
        exec(c["pennylane"], space)
        tape = qml.tape.make_qscript(space["circuit"].func)(*[np.array(a) for a in (c["theta"], c["x"]) if a])
        u = functools.reduce(lambda a, o: qml.matrix(o, wire_order=range(4)) @ a, tape.operations, np.eye(16))
        good = overlap(u, v) > 1 - 1e-9
        if outputs:
            good &= all(np.allclose(qml.matrix(m.obs, wire_order=range(4)), pauli_matrix(t, 4)) for m, t in zip(tape.measurements, outputs, strict=True))
        if not good:
            errors.append(f"PennyLane code of the random circuit {i}")
        space = {"print": lambda *a: None}
        exec(c["qiskit"], space)
        qc = space["qc"].remove_final_measurements(inplace=False)
        b = {p: a for name, key in (("theta", "theta"), ("x", "x")) if c[key] for p, a in zip(space[name], c[key]) if p in qc.parameters}
        good = overlap(Operator(qc.assign_parameters(b)).reverse_qargs().data, v) > 1 - 1e-9
        if outputs:
            obs = space.get("observables") or [space["observable"]]
            good &= all(np.allclose(Operator(o.to_operator()).reverse_qargs().data, pauli_matrix(t, 4)) for o, t in zip(obs, outputs, strict=True))
        if not good:
            errors.append(f"Qiskit code of the random circuit {i}")
    worst = 0.0
    for r in d["reduced"]:
        space = {"print": lambda *a: None}
        exec(r["pennylane"], space)
        reduced = {}
        exec(r["code"], reduced)
        rng = np.random.default_rng(0)
        fn = space["circuit"].func
        n = len(space["dev"].wires)
        x = [rng.uniform(-3, 3, 3)] if len(inspect.signature(fn).parameters) > 1 else []
        psi = np.eye(1, 2 ** n)[0] if "state()" in r["pennylane"] else rng.normal(size=2 ** n) + 1j * rng.normal(size=2 ** n)
        psi = psi / np.linalg.norm(psi)

        def loss(theta):
            tape = qml.tape.make_qscript(fn)(theta, *x)
            v = functools.reduce(lambda a, o: qml.matrix(o, wire_order=range(n)) @ a, tape.operations, psi)
            m = tape.measurements[0]
            return float(np.real(v.conj() @ qml.matrix(m.obs, wire_order=range(n)) @ v)) if m.obs is not None else float(abs(v[1]) ** 2)

        theta = rng.uniform(-3, 3, r["p"])
        exact = np.array([(loss(theta + e) - loss(theta - e)) / 2e-5 for e in 1e-5 * np.eye(r["p"])])
        difference = abs(reduced["full_gradient"](loss, theta) - exact).max()
        worst = max(worst, difference)
        if len(reduced["I"]) != r["p"] - r["q"] or difference > 1e-6:
            errors.append(f"reduced gradient of the example {r['id']}: {len(reduced['I'])} derivatives, difference {difference:.1e}")
    return dict(errors=errors, note=f"{len(d['circuits'])} random circuits and {len(d['reduced'])} reduced gradients, maximum difference {worst:.1e}")


PARTS = dict(record=part_record, pennylane=part_pennylane, qiskit=part_qiskit, export=part_export)


def main():
    with tempfile.TemporaryDirectory() as folder:
        files = {k: Path(folder) / k for k in PARTS}
        jobs = {k: subprocess.Popen([sys.executable, "-B", __file__, k, str(files[k])]) for k in PARTS}
        codes = {k: job.wait() for k, job in jobs.items()}
        if any(codes.values()):
            sys.exit(f"FAIL  These parts stopped with an error: {', '.join(k for k, c in codes.items() if c)}")
        record, pennylane, qiskit, export = (pickle.loads(files[k].read_bytes()) for k in PARTS)
    errors = list(export["errors"])
    for k in NOT_SUPPORTED:
        if "circuit" in record[k]:
            errors.append(f"{k} gives a circuit, but the list NOT_SUPPORTED contains it")
    circuits = {k: r["circuit"] for k, r in record.items() if "circuit" in r}
    names = set()

    def visit(e):
        if isinstance(e, list):
            if e[0] in ("p", "d"):
                names.add(e[1])
            else:
                for a in e[1:]:
                    visit(a)

    for c in circuits.values():
        for o in c["ops"]:
            for a in o["a"]:
                visit(a)
    data = json.dumps(dict(circuits=circuits, values={s: value(s) for s in names}))
    unitaries = json.loads(subprocess.run(["node", "circuits.mjs", "unitary"], cwd=HERE, input=data.encode(), check=True, capture_output=True).stdout)
    real = {**pennylane, **qiskit}
    for k, r in real.items():
        if k not in circuits:
            errors.append(f"{k}: {record[k]['error']}")
            continue
        v = (np.array(unitaries[k]["re"]) + 1j * np.array(unitaries[k]["im"])).T
        f = overlap(r["u"], v)
        if f < 1 - 1e-9:
            errors.append(f"{k}: the overlap of the unitaries is {f:.4f}")
        n, outputs = circuits[k]["n"], circuits[k]["readout"].get("outputs", [])
        if r["obs"] and len(outputs) != len(r["obs"]):
            errors.append(f"{k}: {len(outputs)} outputs, but the correct number is {len(r['obs'])}")
            continue
        for o, t in zip(r["obs"], outputs):
            o = o - np.trace(o) / 2 ** n * np.eye(2 ** n)   # the recorder deletes the identity term
            if abs(o - pauli_matrix(t, n, k.startswith("qiskit"))).max() > 1e-9:
                errors.append(f"{k}: the observables are different")
    for e in errors:
        print("FAIL ", e)
    print(f"{len(real)} scripts and {export['note']}: {len(errors)} errors. {len(NOT_SUPPORTED)} templates are not supported.")
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    if len(sys.argv) == 3:
        warnings.filterwarnings("ignore")
        Path(sys.argv[2]).write_bytes(pickle.dumps(PARTS[sys.argv[1]]()))
    else:
        main()
