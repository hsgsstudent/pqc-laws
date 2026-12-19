"""The entry point of the recorder.  run(code) runs the user code.  describe(options) returns the circuit as JSON."""
import io
import sys
import json
import types
import ast
import traceback
import contextlib
import importlib.abc
import importlib.machinery
import numpy as np
import trace_core as core
from trace_core import TraceError, NeedShape, Dummy
import fake_pennylane as pl
import fake_qiskit as qk

REAL = {"numpy", "scipy", "networkx", "sympy", "pandas", "sklearn"}
SESSION = {}


class StubModule(types.ModuleType):
    """A module that accepts all names."""
    def __init__(self, name):
        super().__init__(name)
        self.__path__ = []
    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        return Dummy()


class StubFinder(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    """The last finder: it makes a stub for each package that is not installed."""
    def find_spec(self, name, path=None, target=None):
        root = name.split(".")[0]
        if root in ("js", "pyodide_js") or root.startswith("_") or root in sys.stdlib_module_names:
            return None
        frame = sys._getframe(1)                      # only the user code gets a stub; a real package gets its usual ImportError
        while frame and "importlib" in frame.f_code.co_filename:
            frame = frame.f_back
        if frame and frame.f_code.co_filename != "<your code>" and root not in SESSION.get("stubs", []):
            return None
        SESSION.setdefault("stubs", [])
        if root not in SESSION["stubs"] and root not in ("pennylane", "qiskit"):
            SESSION["stubs"].append(root)
        return importlib.machinery.ModuleSpec(name, self, is_package=True)
    def create_module(self, spec):
        root = spec.name.split(".")[0]
        if spec.name in ("jax.numpy", "autograd.numpy"):
            return pl.NumpyModule(spec.name, np)
        if root in ("torch", "tensorflow", "jax"):
            return array_module(spec.name)
        return StubModule(spec.name)
    def exec_module(self, module): pass


class ArrayModule(StubModule):
    """torch, tensorflow and jax: array functions use numpy.  All other names are stubs."""
    _NAMES = dict(tensor="array", Tensor="ndarray", rand="rand", randn="randn", cat="concatenate", concat="concatenate", Variable="array",
                  constant="array", convert_to_tensor="array", from_numpy="asarray")
    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        if name in ("rand", "randn"):
            return lambda *s, **k: getattr(np.random, name)(*(s[0] if s and isinstance(s[0], tuple) else s)).view(FloatArray)
        if name in ("random", "nn", "optim", "utils", "autograd", "keras", "data"):
            return StubModule(f"{self.__name__}.{name}")
        if name in ("jit", "vmap", "checkpoint", "compile", "function"):
            return lambda f=None, *a, **k: f if callable(f) else (lambda g: g)
        if name in ("grad", "value_and_grad", "jacobian"):
            return pl.grad
        if name in ("zeros", "ones", "empty", "full"):
            return lambda *s, **k: getattr(np, name)(s[0] if s and isinstance(s[0], (tuple, list)) else s[:1] if name == "full" else tuple(x for x in s if isinstance(x, int)),
                                                     *(s[1:] if name == "full" else ())).view(FloatArray)
        f = getattr(np, self._NAMES.get(name, name), None)
        if f is None or isinstance(f, type) and name not in ("Tensor",):
            return Dummy()
        if not callable(f) or isinstance(f, (type, np.ufunc)):
            return f

        def g(*a, **k):
            k = {x: v for x, v in k.items() if x not in ("requires_grad", "dtype", "device")}
            out = f(*a, **k)
            return out.view(FloatArray) if isinstance(out, np.ndarray) and out.dtype != object else out
        return g


class FloatArray(np.ndarray):
    requires_grad = True
    def detach(self): return self
    def numpy(self): return np.asarray(self)
    def backward(self, *a, **k): pass
    def float(self): return self
    def double(self): return self
    def to(self, *a, **k): return self
    def requires_grad_(self, *a): return self


def array_module(name):
    return ArrayModule(name)


def user_line(tb):
    """Return the last line number of the user code in a traceback."""
    line = None
    while tb:
        if tb.tb_frame.f_code.co_filename == "<your code>":
            line = tb.tb_lineno
        tb = tb.tb_next
    return line


def message(e):
    if isinstance(e, TraceError):
        return str(e)
    if isinstance(e, SyntaxError):
        return f"Syntax error: {e.msg}."
    return f"{type(e).__name__}: {e}"


def run(code):
    """Run the user code.  Return the list of circuits."""
    for m in [m for m in sys.modules if m.split(".")[0] in ("pennylane", "torch", "tensorflow", "jax", "matplotlib") or m.startswith("qiskit") or isinstance(sys.modules[m], StubModule)]:
        del sys.modules[m]
    pl.reset(); qk.reset()
    SESSION.clear()
    SESSION["stubs"] = []
    pl.install(); qk.install()
    if not any(isinstance(f, StubFinder) for f in sys.meta_path):
        sys.meta_path.append(StubFinder())
    np.random.seed(0)
    out, space = io.StringIO(), {"__name__": "__main__"}
    SESSION["space"] = space
    error = None
    lines = [l for l in code.split("\n")]
    code = "\n".join("" if l.lstrip().startswith(("%", "!")) else l for l in lines)       # notebook commands
    try:
        tree = ast.parse(code, "<your code>")
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            exec(compile(tree, "<your code>", "exec"), space)
    except SystemExit:
        pass
    except BaseException as e:
        error = dict(message=message(e), line=e.lineno if isinstance(e, SyntaxError) else user_line(e.__traceback__))
    circuits = []
    for i, q in enumerate(pl.QNODES):
        circuits.append(dict(id=f"pl{i}", name=getattr(q, "__name__", "circuit"), framework="PennyLane", called=bool(q.calls)))
    if not pl.QNODES and "qml." in code and "qiskit" not in code:
        for name, f in list(space.items()):                                                # quantum functions without a QNode
            if isinstance(f, types.FunctionType) and f.__code__.co_filename == "<your code>":
                q = pl.QNode(f)
                try:
                    _pennylane(q, {})
                    circuits.append(dict(id=f"pl{len(pl.QNODES) - 1}", name=name, framework="PennyLane", called=False))
                except Exception:
                    pl.QNODES.pop()
    circuits += qk.find_circuits(space)
    SESSION["circuits"] = circuits
    return json.dumps(dict(error=error, circuits=circuits, stubs=SESSION["stubs"], output=out.getvalue()[-2000:]))


def _try_shapes(n):
    """Shapes to try for an argument with an unknown shape."""
    return [(n,), (2, n), (2, n, 2), (2, n, 3), (2, n - 1), (2 * n,), (3 * n,), (4 * n,), (2, 3), (2, 2 * n), (2, 3 * n), (2,), (2, 2)]


def _pennylane(q, opt):
    shapes = {k: tuple(v) for k, v in (opt.get("shapes") or {}).items()}
    assumed = {}
    dev = q.device._w if isinstance(q.device, pl.Device) and q.device._w else None
    n = len(dev) if dev else int((opt.get("values") or {}).get("wires", 4))
    queue = {}
    for _ in range(60):
        try:
            table, gates, ms = pl.describe_qnode(q, {**assumed, **shapes}, opt.get("roles"), opt.get("values"))
            break
        except NeedShape as e:
            if e.name in shapes or e.name in assumed and e.name not in queue:
                raise
            if e.guess:
                assumed[e.name] = tuple(e.guess)
                continue
            queue.setdefault(e.name, _try_shapes(n))
            assumed[e.name] = queue[e.name].pop(0)
        except (IndexError, ValueError, TypeError, TraceError):
            live = [k for k in queue if queue[k]]
            if not live and queue:
                raise NeedShape(list(queue)[-1]) from None
            if not live:
                raise
            assumed[live[-1]] = queue[live[-1]].pop(0)
    else:
        raise TraceError("The recorder cannot find the shapes of the arguments. Type them in the argument table.")
    for r in table:
        if r["name"] in assumed:
            r["assumed"], r["shape"] = True, list(assumed[r["name"]])
    used = []
    for g in gates:
        used += [w for w in g["w"] if w not in used]
    for m in ms:
        used += [w for w in (m._w or []) + (m.obs._w if m.obs is not None else []) if w not in used]
    wires = list(dev) if dev else sorted(used, key=lambda w: (str(type(w)), w))
    missing = [w for w in used if w not in wires]
    if missing:
        raise TraceError(f"The circuit uses the wire {missing[0]!r}, but the device does not have it.")
    outputs, bits, full = pl.readouts(ms, wires)
    notes = list(pl.NOTES)
    if not ms:
        notes.append("The function returns no measurement. Select a readout in the page.")
    if bits is not None and outputs:
        outputs += [[[1.0, [[w, "Z"]]]] for w in bits]
        notes.append("The circuit returns expectation values and bits. The page uses Z on each measured wire for the bits.")
        bits = None
    return dict(wires=wires, gates=gates, args=table, outputs=outputs, bits=bits, setting="state" if full and not outputs else None, notes=notes)


def describe(options):
    """Return one circuit as JSON.  options: {circuit, shapes, roles, observable}."""
    opt = json.loads(options) if isinstance(options, str) else options
    try:
        cid = opt.get("circuit")
        if cid.startswith("pl"):
            d = _pennylane(pl.QNODES[int(cid[2:])], opt)
        else:
            d = qk.describe_circuit(cid, opt)
        index = {w: i for i, w in enumerate(d["wires"])}
        d["gates"] = [dict(g, w=[index[w] for w in g["w"]]) for g in d["gates"] if g["g"] != "GP"]
        fix = lambda terms: [[c, [[index[w], p] for w, p in l]] for c, l in terms]
        out = dict(n=len(d["wires"]), wires=[str(w) for w in d["wires"]], ops=d["gates"], args=d["args"], notes=d["notes"], setting=d.get("setting"),
                   observables=d.get("observables", []), observable=d.get("observable"),
                   readout=dict(kind="probs", wires=[index[w] for w in d["bits"]]) if d["bits"] is not None
                   else dict(kind="pauli", outputs=[fix(t) for t in d["outputs"]]))
        return json.dumps(dict(ok=True, circuit=out))
    except NeedShape as e:
        return json.dumps(dict(ok=False, error=str(e), need=e.name, guess=e.guess))
    except Exception as e:
        return json.dumps(dict(ok=False, error=message(e), line=user_line(e.__traceback__)))
