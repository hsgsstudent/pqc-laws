"""A recorder with the names of PennyLane.  It records the gates and the measurements of each QNode.  It does not simulate."""
import sys
import types
import math
import re
import inspect
import itertools
import functools
import numpy as np
from trace_core import (TraceError, NeedShape, Sym, Imag, Lazy, Dummy, PauliSum, word, decompose, op, pauli_rot, exp_gate,
                        matrix_gate, gate_matrix, phase, inverse, control, with_shape, sym_array, expr, e_mul, is_number, FIXED)

TAPES = []                     # the stack of open tapes
QNODES = []                    # all QNodes of the user code
NOTES = []


def note(text):
    if text not in NOTES:
        NOTES.append(text)


def _wires(w):
    if w is None:
        return []
    if isinstance(w, Wires):
        return list(w.labels)
    if isinstance(w, (str, int, np.integer)) or not hasattr(w, "__iter__"):
        w = [w]
    return [int(x) if isinstance(x, np.integer) else (x.item() if isinstance(x, np.ndarray) else x) for x in w]


class Wires:
    def __init__(self, w): self.labels = tuple(w)
    def __iter__(self): return iter(self.labels)
    def __len__(self): return len(self.labels)
    def __getitem__(self, i): return Wires(self.labels[i]) if isinstance(i, slice) else self.labels[i]
    def __contains__(self, x): return x in self.labels
    def __add__(self, o): return Wires(list(self.labels) + [x for x in _wires(o) if x not in self.labels])
    __radd__ = lambda self, o: Wires(_wires(o)) + self
    def __eq__(self, o): return list(self.labels) == _wires(o)
    def tolist(self): return list(self.labels)
    toarray = lambda self: np.array(self.labels)
    def index(self, x): return self.labels.index(x)
    def __repr__(self): return f"Wires({list(self.labels)})"


# ------------------------------------------------------------------------------------------------ operators
class Operator:
    """One recorded operator.  `gates` is a list of recorded gates.  `pauli` is its PauliSum, if it is an observable."""

    def __init__(self, name, wires, gates=None, pauli=None, params=()):
        self.name, self._w, self.gates, self._pauli, self.parameters = name, list(wires), gates, pauli, list(params)
        self.data = self.parameters
        if TAPES:
            TAPES[-1].append(self)

    @property
    def wires(self): return Wires(self._w)
    @property
    def num_wires(self): return len(self._w)
    num_params = property(lambda self: len(self.parameters))

    @property
    def pauli(self):
        if self._pauli is None:
            raise TraceError(f"The recorder cannot use {self.name} as an observable.")
        return self._pauli() if callable(self._pauli) else self._pauli

    def _take(self, *others):
        for o in (self,) + others:
            unqueue(o)

    def __matmul__(self, o): return prod(self, o)
    def __add__(self, o):
        if is_number(o):
            return self if o == 0 else self + Identity(self._w[0] if self._w else 0) * o
        if isinstance(o, np.ndarray):
            return NotImplemented
        self._take(o); return Observable(self.pauli + o.pauli)
    __radd__ = __add__
    def __mul__(self, c):
        if isinstance(c, Operator):
            return self @ c
        self._take(); return Observable(self.pauli.scale(c.item() if isinstance(c, np.ndarray) else c))
    __rmul__ = __mul__
    def __truediv__(self, c): return self * (1 / c)
    def __neg__(self): return self * -1.0
    def __sub__(self, o): return self + (-o if isinstance(o, Operator) else -1 * o)
    def __pow__(self, k):
        if self.gates is not None and not float(k).is_integer():
            return _root(self, float(k))
        k = int(k)
        if self.gates is not None and k == -1:
            return adjoint(self)
        if isinstance(k, int) and k >= 0:
            self._take(); return Operator(f"{self.name}^{k}", self._w, (self.gates or []) * k)
        raise TraceError("The recorder cannot use this power of an operator.")

    def adjoint(self): return adjoint(self)
    def simplify(self): return self
    def terms(self):
        t = self.pauli.t
        with Pause():
            return list(t.values()), [Observable(PauliSum({w: 1.0})) for w in t]
    coeffs = property(lambda self: self.terms()[0])
    ops = operands = property(lambda self: self.terms()[1])
    def queue(self, *a, **k):
        if TAPES and self not in TAPES[-1]:
            TAPES[-1].append(self)
        return self
    def label(self, *a, **k): return self.name
    def __repr__(self): return f"{self.name}(wires={self._w})"
    def __eq__(self, o): return self is o
    def __hash__(self): return id(self)


def _root(o, k):
    """A power that is not an integer: permitted for one rotation, or for one fixed gate."""
    unqueue(o)
    if len(o.gates) == 1 and len(o.gates[0]["a"]) == 1:
        g = o.gates[0]
        return Operator(f"{o.name}^{k:g}", o._w, [dict(g, a=[e_mul(k, g["a"][0])])])
    if len(o.gates) == 1 and not o.gates[0]["a"]:
        v, U = np.linalg.eig(gate_matrix(o.gates[0]))
        Q, _ = np.linalg.qr(U)                        # a fixed gate is normal
        v = np.diag(Q.conj().T @ gate_matrix(o.gates[0]) @ Q)
        return Operator(f"{o.name}^{k:g}", o._w, matrix_gate(Q @ np.diag(np.exp(1j * k * np.angle(v))) @ Q.conj().T, o._w, f"{o.gates[0]['g']}^{k:g}"))
    raise TraceError("The recorder cannot use this power of an operator.")


class Pause:
    """Stop the recorder inside this context."""
    def __enter__(self): TAPES.append([])
    def __exit__(self, *a): TAPES.pop()


def unqueue(o):
    if TAPES and o in TAPES[-1]:
        TAPES[-1].remove(o)


def Observable(p):
    return Operator("Observable", list(dict.fromkeys(p.wires())), None, p)


def _split(args, kw, n_params, names):
    """Split the arguments of a gate into angles and wires."""
    args, kw = list(args), dict(kw)
    params, args = args[:n_params], args[n_params:]
    for nm in names[len(params):]:
        if nm in kw:
            params.append(kw.pop(nm))
    w = kw.pop("wires", None)
    if w is None and args:
        w = args.pop(0)
    if len(params) != n_params or w is None:
        raise TraceError(f"A gate must have {n_params} angles and a wire.")
    return params, _wires(w)


def _gate(name, g, n_wires, n_params=0, names=(), pauli=None):
    def init(self, *args, **kw):
        params, w = _split(args, kw, n_params, names)
        if n_wires and len(w) != n_wires:
            raise TraceError(f"{name} operates on {n_wires} wires, but the code gives {len(w)}.")
        if len(set(map(str, w))) != len(w):
            raise TraceError(f"{name} has the same wire more than one time.")
        obs = (lambda: pauli(w)) if pauli else None
        Operator.__init__(self, name, w, [op(g, w, *params)] if g else [], obs, params)
    return type(name, (Operator,), {"__init__": init, "num_wires": n_wires, "num_params": n_params, "n_params": n_params})


_hp = 2 ** -0.5
one = lambda c: (lambda w: PauliSum({word({w[0]: c}): 1.0}))
PauliX, PauliY, PauliZ = (_gate(f"Pauli{c}", c, 1, pauli=one(c)) for c in "XYZ")
Identity = type("Identity", (Operator,), {"__init__": lambda self, wires=0, **k: Operator.__init__(self, "Identity", _wires(wires), [], PauliSum({(): 1.0}))})
Hadamard = _gate("Hadamard", "H", 1, pauli=lambda w: PauliSum({word({w[0]: "X"}): _hp, word({w[0]: "Z"}): _hp}))
G = dict(
    PauliX=PauliX, PauliY=PauliY, PauliZ=PauliZ, X=PauliX, Y=PauliY, Z=PauliZ, I=Identity, Identity=Identity, Hadamard=Hadamard, H=Hadamard,
    S=_gate("S", "S", 1), T=_gate("T", "T", 1), SX=_gate("SX", "SX", 1), CNOT=_gate("CNOT", "CNOT", 2), CZ=_gate("CZ", "CZ", 2),
    CY=_gate("CY", "CY", 2), CH=_gate("CH", "CH", 2), SWAP=_gate("SWAP", "SWAP", 2), ISWAP=_gate("ISWAP", "ISWAP", 2),
    SISWAP=_gate("SISWAP", "SISWAP", 2), SQISW=_gate("SQISW", "SISWAP", 2), ECR=_gate("ECR", "ECR", 2), Toffoli=_gate("Toffoli", "CCX", 3), CCZ=_gate("CCZ", "CCZ", 3),
    CSWAP=_gate("CSWAP", "CSWAP", 3),
    RX=_gate("RX", "RX", 1, 1, ("phi",)), RY=_gate("RY", "RY", 1, 1, ("phi",)), RZ=_gate("RZ", "RZ", 1, 1, ("phi",)),
    PhaseShift=_gate("PhaseShift", "P", 1, 1, ("phi",)), U1=_gate("U1", "P", 1, 1, ("phi",)), U2=_gate("U2", "U2", 1, 2, ("phi", "delta")),
    U3=_gate("U3", "U3", 1, 3, ("theta", "phi", "delta")), Rot=_gate("Rot", "Rot", 1, 3, ("phi", "theta", "omega")),
    IsingXX=_gate("IsingXX", "RXX", 2, 1, ("phi",)), IsingYY=_gate("IsingYY", "RYY", 2, 1, ("phi",)), IsingZZ=_gate("IsingZZ", "RZZ", 2, 1, ("phi",)),
    IsingXY=_gate("IsingXY", "XY", 2, 1, ("phi",)), CRX=_gate("CRX", "CRX", 2, 1, ("phi",)), CRY=_gate("CRY", "CRY", 2, 1, ("phi",)),
    CRZ=_gate("CRZ", "CRZ", 2, 1, ("phi",)), CRot=_gate("CRot", "CRot", 2, 3, ("phi", "theta", "omega")),
    ControlledPhaseShift=_gate("ControlledPhaseShift", "CP", 2, 1, ("phi",)), CPhase=_gate("CPhase", "CP", 2, 1, ("phi",)),
    SingleExcitation=_gate("SingleExcitation", "G1", 2, 1, ("phi",)), DoubleExcitation=_gate("DoubleExcitation", "G2", 4, 1, ("phi",)),
)
globals().update(G)


class Group(Operator):
    """An operator that contains other gates (templates, adjoint, control)."""
    def __init__(self, name, gates, wires=None, pauli=None, params=()):
        w = wires if wires is not None else list(dict.fromkeys(x for g in gates for x in g["w"]))
        super().__init__(name, w, gates, pauli, params)


def record(fn, *a, **k):
    """Call fn and return the recorded gates."""
    TAPES.append([])
    try:
        fn(*a, **k)
        return [g for o in TAPES[-1] for g in gates_of(o)]
    finally:
        TAPES.pop()


def gates_of(o):
    if isinstance(o, Measurement):
        return []
    if o.gates is None:
        raise TraceError("The circuit contains an observable that is not in a measurement. Put it in qml.expval(...).")
    return o.gates


def template(name, shape=None):
    """Make an operator class from a function that applies gates."""
    def deco(fn):
        def init(self, *a, **k):
            k.pop("id", None)
            gates = record(fn, *a, **k)
            Group.__init__(self, name, gates)
        d = {"__init__": init}
        if shape:
            d["shape"] = staticmethod(shape)
        return type(name, (Group,), d)
    return deco


class PauliRot(Operator):
    def __init__(self, theta, pauli_word, wires=None, **k):
        w = _wires(wires)
        if len(pauli_word) != len(w):
            raise TraceError("PauliRot has a Pauli word and a wire list with different lengths.")
        super().__init__("PauliRot", w, pauli_rot(word(dict(zip(w, pauli_word))), theta), None, [theta])


class MultiRZ(Operator):
    def __init__(self, theta, wires=None, **k):
        w = _wires(wires)
        super().__init__("MultiRZ", w, pauli_rot(word({x: "Z" for x in w}), theta), None, [theta])


class QubitUnitary(Operator):
    def __init__(self, U, wires=None, **k):
        super().__init__("QubitUnitary", _wires(wires), matrix_gate(U, _wires(wires)))


class DiagonalQubitUnitary(Operator):
    def __init__(self, D, wires=None, **k):
        super().__init__("DiagonalQubitUnitary", _wires(wires), matrix_gate(np.diag(D), _wires(wires), "D"))


def ControlledQubitUnitary(base, control_wires=None, wires=None, control_values=None, **k):
    U = np.asarray(base, dtype=complex)
    w = _wires(control_wires) + _wires(wires)
    m = int(round(math.log2(len(U))))
    return ctrl(QubitUnitary(U, wires=w[-m:]), control=w[:-m], control_values=control_values)


class MultiControlledX(Operator):
    def __init__(self, control_wires=None, wires=None, control_values=None, **k):
        w = _wires(wires if wires is not None else control_wires)
        if wires is not None and control_wires is not None:
            w = _wires(control_wires) + _wires(wires)
        if isinstance(control_values, str):
            control_values = [int(c) for c in control_values]
        super().__init__("MultiControlledX", w, control(op("X", w[-1:]), w[:-1], control_values))


class Hermitian(Operator):
    def __init__(self, A, wires=None, **k):
        super().__init__("Hermitian", _wires(wires), None, decompose(A, _wires(wires)))


class Projector(Operator):
    def __init__(self, state, wires=None, **k):
        w, s = _wires(wires), np.asarray(state)
        if len(s) == len(w) and set(np.unique(s)) <= {0, 1}:
            p = PauliSum({(): 1.0})
            for x, b in zip(w, s):
                p = p @ PauliSum({(): 0.5, word({x: "Z"}): -0.5 if b else 0.5})
        else:
            s = np.asarray(s, dtype=complex)
            p = decompose(np.outer(s, s.conj()), w)
        super().__init__("Projector", w, None, p)


def _none(name):
    return type(name, (Operator,), {"__init__": lambda self, *a, wires=None, **k: Operator.__init__(self, name, [], [])})


Barrier, Snapshot, WireCut = map(_none, ("Barrier", "Snapshot", "WireCut"))


class GlobalPhase(Operator):
    def __init__(self, phi, wires=None, **k): super().__init__("GlobalPhase", _wires(wires), phase(phi), None, [phi])


def _exp_class(name, n_wires, parts):
    """A gate that is a product of exponentials.  parts = [[(coefficient, Pauli string), ...], ...]."""
    def init(self, phi, wires=None, **k):
        w = _wires(wires)
        if len(w) != n_wires:
            raise TraceError(f"{name} operates on {n_wires} wires, but the code gives {len(w)}.")
        gates = [g for p in parts for g in exp_gate([(c, word(dict(zip(w, q)))) for c, q in p], phi)]
        Operator.__init__(self, name, w, gates, None, [phi])
    return type(name, (Operator,), {"__init__": init, "num_wires": n_wires, "num_params": 1})


SingleExcitationPlus = _exp_class("SingleExcitationPlus", 2, [[(-0.5, "XY"), (0.5, "YX"), (-0.5, "ZZ")]])
SingleExcitationMinus = _exp_class("SingleExcitationMinus", 2, [[(-0.5, "XY"), (0.5, "YX"), (0.5, "ZZ")]])
FermionicSWAP = _exp_class("FermionicSWAP", 2, [[(0.5, "XX"), (0.5, "YY")], [(0.5, "ZI"), (0.5, "IZ")]])


class PSWAP(Operator):
    def __init__(self, phi, wires=None, **k):
        w = _wires(wires)
        super().__init__("PSWAP", w, [op("SWAP", w), op("RZZ", w, phi)], None, [phi])


def _prep(name):
    def init(self, *a, wires=None, **k):
        if len(a) > 1 and wires is None:
            wires = a[1]
        note("The circuit prepares an input state. The page replaces it with the input that you select.")
        Operator.__init__(self, name, [], [])
    return type(name, (Operator,), {"__init__": init})


StatePrep, AmplitudeEmbedding, BasisState, BasisEmbedding, QubitStateVector, MottonenStatePreparation = map(
    _prep, ("StatePrep", "AmplitudeEmbedding", "BasisState", "BasisEmbedding", "QubitStateVector", "MottonenStatePreparation"))


# ------------------------------------------------------------------------------------------------ operator functions
def adjoint(fn, lazy=True):
    if isinstance(fn, Operator):
        unqueue(fn)
        return Group(f"Adjoint({fn.name})", [h for g in reversed(gates_of(fn)) for h in inverse(g)], fn._w)

    def wrapped(*a, **k):
        gates = record(fn, *a, **k)
        return Group("Adjoint", [h for g in reversed(gates) for h in inverse(g)])
    return wrapped


def ctrl(fn, control=None, control_values=None, work_wires=None, **kw):
    c = _wires(control)
    if control_values is not None and not hasattr(control_values, "__iter__"):
        control_values = [control_values]
    if isinstance(fn, Operator):
        unqueue(fn)
        return Group(f"C({fn.name})", [h for g in gates_of(fn) for h in _control(g, c, control_values)])

    def wrapped(*a, **k):
        return Group("Controlled", [h for g in record(fn, *a, **k) for h in _control(g, c, control_values)])
    return wrapped


_control = control


def _angle_of(coeff):
    """exp(coeff * H) with coeff = -i t:  return t."""
    if isinstance(coeff, Imag):
        return Sym(e_mul(-1.0, coeff.e))
    if isinstance(coeff, (complex, np.complexfloating)) and abs(coeff.real) < 1e-12:
        return -float(coeff.imag)
    raise TraceError("qml.exp must have an imaginary coefficient, for example -1j * theta.")


def _commute(w1, w2):
    d = dict(w2)
    return sum(1 for w, c in w1 if w in d and d[w] != c) % 2 == 0


def _evolve(H, t, name, trotter=1, order=1):
    """exp(-i t H).  If the terms do not commute, use the product formula."""
    unqueue(H)
    terms = [(c, w) for w, c in H.pauli.t.items() if w]
    phase_terms = [c for w, c in H.pauli.t.items() if not w]
    if trotter == 1 and order == 1 or all(_commute(a[1], b[1]) for a, b in itertools.combinations(terms, 2)):
        steps = [terms]
        trotter = 1
    elif order == 1:
        steps = [terms]
    elif order == 2:
        steps = [[(0.5 * c, w) for c, w in terms], [(0.5 * c, w) for c, w in reversed(terms)]]
    else:
        raise TraceError("The recorder knows the Trotter orders 1 and 2.")
    gates = [g for c in phase_terms if not isinstance(c, Sym) for g in phase(t * float(np.real(c)))]
    for _ in range(int(trotter)):
        for s in steps:
            for c, w in s:
                gates += pauli_rot(w, t * (2.0 * float(np.real(c)) / trotter) if not isinstance(c, Sym) else t * c * (2.0 / trotter))
    return Group(name, gates, H._w, None, [t])


def exp(op_, coeff=1.0, num_steps=None, **k):
    if any(isinstance(c, Imag) or isinstance(c, complex) and abs(c.imag) > 1e-12 for c in op_.pauli.t.values()):
        if len(op_.pauli.t) != 1:                     # exp(-1j * theta * (A + B)): all terms have the same imaginary factor
            terms = list(op_.pauli.t.items())
            gates = [g for w, c in terms for g in pauli_rot(w, _angle_of(c * coeff) * 2.0)]
            if not all(_commute(a[0], b[0]) for a, b in itertools.combinations(terms, 2)):
                raise TraceError("qml.exp has terms that do not commute. Use qml.ApproxTimeEvolution or qml.TrotterProduct.")
            unqueue(op_)
            return Group("Exp", gates, op_._w)
        (w, c), = op_.pauli.t.items()
        unqueue(op_)
        return Group("Exp", pauli_rot(w, _angle_of(c * coeff) * 2.0), op_._w)
    t = _angle_of(coeff)
    terms = [w for w in op_.pauli.t if w]
    if num_steps is None and not all(_commute(a, b) for a, b in itertools.combinations(terms, 2)):
        raise TraceError("qml.exp has terms that do not commute. Use qml.ApproxTimeEvolution or qml.TrotterProduct.")
    return _evolve(op_, t, "Exp", num_steps or 1)


def evolve(op_, coeff=None, **k):
    return exp(op_, -1j * coeff if coeff is not None else -1j)


def ApproxTimeEvolution(hamiltonian, time, n, **k): return _evolve(hamiltonian, time, "ApproxTimeEvolution", n)
def CommutingEvolution(hamiltonian, time, *a, **k): return _evolve(hamiltonian, time, "CommutingEvolution")


def TrotterProduct(hamiltonian, time, n=1, order=1, **k):
    """The product formula of PennyLane for exp(+i t H).  The last factor of the product operates first."""
    unqueue(hamiltonian)
    terms = [(float(np.real(c)), w) for w, c in hamiltonian.pauli.t.items()]

    def formula(x, m):
        if m == 1:
            return [(x * c, w) for c, w in terms]
        if m == 2:
            return [(0.5 * x * c, w) for c, w in terms + terms[::-1]]
        if m < 1 or m % 2:
            raise TraceError("The order of a Trotter product is 1 or an even number.")
        a = 1 / (4 - 4 ** (1 / (m - 1)))
        s1, s2 = formula(a * x, m - 2), formula((1 - 4 * a) * x, m - 2)
        return 2 * s1 + s2 + 2 * s1
    step = formula(1.0, order)[::-1]
    return Group("TrotterProduct", [g for _ in range(n) for c, w in step for g in pauli_rot(w, time * (-2.0 * c / n))], hamiltonian._w)


def Hamiltonian(coeffs, observables, *a, **k): return dot(coeffs, observables)


def dot(coeffs, ops_, **k):
    for o in ops_:
        unqueue(o)
    p = PauliSum()
    for c, o in zip(coeffs, ops_):
        p = p + o.pauli.scale(c.item() if isinstance(c, np.ndarray) else c)
    return Observable(p)


def op_sum(*ops_, **k): return dot([1.0] * len(ops_), ops_)
def s_prod(c, o, **k): return dot([c], [o])


def prod(*ops_, **k):
    if len(ops_) == 1 and callable(ops_[0]) and not isinstance(ops_[0], Operator):
        return lambda *a, **kk: Group("Prod", record(ops_[0], *a, **kk))
    for o in ops_:
        unqueue(o)
    if all(o._pauli is not None for o in ops_):
        p = PauliSum({(): 1.0})
        for o in ops_:
            p = p @ o.pauli
        out = Observable(p)
        out.gates = [g for o in reversed(ops_) for g in (o.gates or [])] if all(o.gates is not None for o in ops_) else None
        return out
    return Group("Prod", [g for o in reversed(ops_) for g in gates_of(o)])


def power(base, z=1, **k): return base ** z


def layer(fn, depth, *args, **kw):
    for k in range(depth):
        fn(*[a[k] for a in args], **kw)


def broadcast(unitary, wires, pattern, parameters=None, kwargs=None):
    w, kwargs = _wires(wires), kwargs or {}
    n = len(w)
    seq = {"single": [[x] for x in w], "double": [[w[i], w[i + 1]] for i in range(0, n - 1, 2)], "double_odd": [[w[i], w[i + 1]] for i in range(1, n - 1, 2)],
           "chain": [[w[i], w[i + 1]] for i in range(n - 1)], "ring": [[w[i], w[(i + 1) % n]] for i in range(n if n > 2 else n - 1)],
           "pyramid": [[w[i], w[i + 1]] for s in range(n // 2) for i in range(s, n - 1 - s, 2)],
           "all_to_all": [[w[i], w[j]] for i in range(n) for j in range(i + 1, n)]}.get(pattern, pattern)
    for k, s in enumerate(seq):
        s = s if len(s) > 1 else s[0]
        if parameters is None:
            unitary(wires=s, **kwargs)
        else:
            q = parameters[k]
            unitary(*(q if hasattr(q, "__len__") and not isinstance(q, Sym) else [q]), wires=s, **kwargs)


def for_loop(start, stop=None, step=1, **k):
    a, b = (0, start) if stop is None else (start, stop)

    def deco(body):
        def run(*state):
            for i in range(a, b, step):
                out = body(i, *state)
                state = out if isinstance(out, tuple) else (() if out is None else (out,))
            return state[0] if len(state) == 1 else (state or None)
        return run
    return deco


def cond(pred, true_fn, false_fn=None, **k):
    return true_fn if pred else (false_fn or (lambda *a, **kk: None))


# ------------------------------------------------------------------------------------------------ templates
@template("StronglyEntanglingLayers", shape=lambda n_layers, n_wires: (n_layers, n_wires, 3))
def StronglyEntanglingLayers(weights, wires, ranges=None, imprimitive=None):
    w = _wires(wires)
    n = len(w)
    weights = with_shape(weights, (2, n, 3))
    if weights.ndim != 3 or weights.shape[1:] != (n, 3):
        raise TraceError(f"StronglyEntanglingLayers on {n} wires must have weights with the shape (layers, {n}, 3), not {tuple(weights.shape)}.")
    for l in range(weights.shape[0]):
        for j in range(n):
            Rot(*weights[l, j], wires=w[j])
        if n > 1:
            r = ranges[l] if ranges is not None else (l % (n - 1)) + 1
            for j in range(n):
                (imprimitive or CNOT)(wires=[w[j], w[(j + r) % n]])


@template("BasicEntanglerLayers", shape=lambda n_layers, n_wires: (n_layers, n_wires))
def BasicEntanglerLayers(weights, wires, rotation=None, **k):
    w = _wires(wires)
    n = len(w)
    weights = with_shape(weights, (2, n))
    if weights.ndim != 2 or weights.shape[1] != n:
        raise TraceError(f"BasicEntanglerLayers on {n} wires must have weights with the shape (layers, {n}), not {tuple(weights.shape)}.")
    for l in range(weights.shape[0]):
        for j in range(n):
            (rotation or RX)(weights[l, j], wires=w[j])
        if n == 2:
            CNOT(wires=w)
        elif n > 2:
            for j in range(n):
                CNOT(wires=[w[j], w[(j + 1) % n]])


def _features(f, n):
    f = with_shape(f, (n,))
    f = f[0] if f.ndim > 1 else f
    if len(f) > n:
        raise TraceError(f"An embedding has {len(f)} features, but it operates on {n} wires.")
    return f


@template("AngleEmbedding")
def AngleEmbedding(features, wires, rotation="X"):
    w = _wires(wires)
    for x, q in zip(_features(features, len(w)), w):
        {"X": RX, "Y": RY, "Z": RZ}[rotation](x, wires=q)


@template("IQPEmbedding")
def IQPEmbedding(features, wires, n_repeats=1, pattern=None):
    w = _wires(wires)
    f = _features(features, len(w))
    pattern = pattern or [[w[i], w[j]] for i in range(len(w)) for j in range(i + 1, len(w))]
    pos = {x: i for i, x in enumerate(w)}
    for _ in range(n_repeats):
        for x, q in zip(f, w):
            Hadamard(wires=q)
            RZ(x, wires=q)
        for a, b in pattern:
            MultiRZ(f[pos[a]] * f[pos[b]], wires=[a, b])


@template("QAOAEmbedding", shape=lambda n_layers, n_wires: (n_layers, 1) if n_wires == 1 else (n_layers, 3) if n_wires == 2 else (n_layers, 2 * n_wires))
def QAOAEmbedding(features, weights, wires, local_field="Y"):
    w = _wires(wires)
    n = len(w)
    f = _features(features, n)
    weights = with_shape(weights, QAOAEmbedding.shape(2, n))
    field = {"X": RX, "Y": RY, "Z": RZ}[local_field] if isinstance(local_field, str) else local_field

    def enc():
        for i, q in enumerate(w):
            RX(f[i], wires=q) if i < len(f) else Hadamard(wires=q)
    for l in range(weights.shape[0]):
        enc()
        if n == 1:
            field(weights[l, 0], wires=w[0])
        elif n == 2:
            MultiRZ(weights[l, 0], wires=w)
            field(weights[l, 1], wires=w[0])
            field(weights[l, 2], wires=w[1])
        else:
            for i in range(n):
                MultiRZ(weights[l, i], wires=[w[i], w[(i + 1) % n]])
            for i in range(n):
                field(weights[l, n + i], wires=w[i])
    enc()


@template("SimplifiedTwoDesign", shape=lambda n_layers, n_wires: [(n_wires,), (n_layers, n_wires - 1, 2)])
def SimplifiedTwoDesign(initial_layer_weights, weights, wires):
    w = _wires(wires)
    n = len(w)
    a, b = with_shape(initial_layer_weights, (n,)), with_shape(weights, (2, n - 1, 2))
    for i, q in enumerate(w):
        RY(a[i], wires=q)
    for l in range(b.shape[0]):
        pairs = [[w[i], w[i + 1]] for i in range(0, n - 1, 2)] + [[w[i], w[i + 1]] for i in range(1, n - 1, 2)]
        for k, (s, t) in enumerate(pairs):
            CZ(wires=[s, t])
            RY(b[l, k, 0], wires=s)
            RY(b[l, k, 1], wires=t)


@template("RandomLayers", shape=lambda n_layers, n_rotations: (n_layers, n_rotations))
def RandomLayers(weights, wires, ratio_imprim=0.3, imprimitive=None, rotations=None, seed=42, **k):
    w = _wires(wires)
    weights = with_shape(weights, (2, len(w)))
    R, rot = np.random.default_rng(seed), list(rotations or (RX, RY, RZ))
    for l in range(weights.shape[0]):
        i = 0
        while i < weights.shape[1]:
            if R.random() > ratio_imprim:
                g = rot[int(R.choice(len(rot)))]
                g(weights[l, i], wires=w[int(R.choice(len(w), size=1, replace=False)[0])])
                i += 1
            elif len(w) > 1:
                (imprimitive or CNOT)(wires=[w[int(x)] for x in R.choice(len(w), size=2, replace=False)])


@template("AllSinglesDoubles")
def AllSinglesDoubles(weights, wires, hf_state, singles=None, doubles=None):
    singles, doubles = singles or [], doubles or []
    weights = with_shape(weights, (len(singles) + len(doubles),))
    note("The circuit prepares an input state. The page replaces it with the input that you select.")
    for i, d in enumerate(doubles):
        DoubleExcitation(weights[i], wires=d)
    for j, s in enumerate(singles):
        SingleExcitation(weights[len(doubles) + j], wires=s)


@template("QFT")
def QFT(wires):
    w = _wires(wires)
    n = len(w)
    for i in range(n):
        Hadamard(wires=w[i])
        for j in range(i + 1, n):
            ControlledPhaseShift(2 * math.pi / 2 ** (j - i + 1), wires=[w[j], w[i]])
    for i in range(n // 2):
        SWAP(wires=[w[i], w[n - 1 - i]])


def _blocks_template(name, indices):
    """MPS, TTN and MERA: apply the block of the user to each group of wires."""
    def init(self, wires, n_block_wires, block, n_params_block=0, template_weights=None, offset=None, **k):
        groups = indices(_wires(wires), n_block_wires, offset)
        t = template_weights
        if t is not None:
            t = with_shape(t, (len(groups), n_params_block))

        def run():
            for i, g in enumerate(groups):
                block(weights=t[i][0] if n_params_block == 1 and np.ndim(t[i]) and "weights" not in inspect.signature(block).parameters else t[i], wires=g, **k) if t is not None else block(wires=g, **k)
        Group.__init__(self, name, record(run))
    return type(name, (Group,), {"__init__": init, "get_n_blocks": staticmethod(lambda wires, n_block_wires, offset=None: len(indices(_wires(wires), n_block_wires, offset)))})


def _mps(w, m, offset=None):
    step = offset or m // 2
    return [w[j:j + m] for j in range(0, len(w) - len(w) % max(1, m // 2) - step, step) if j + m <= len(w)]


def _ttn(w, m, offset=None):
    n, h_, out = 2 ** int(math.log2(len(w) // m)) * m, m // 2, []
    for l in range(int(math.log2(n // m)) + 1):
        a, b = (2 ** l - 1) * h_, (2 ** (l + 1) - 1) * h_
        out += [w[o + a:o + a + h_] + w[o + b:o + b + h_] for o in range(0, n - h_, 2 ** l * m)]
    return out


def _mera(w, m, offset=None):
    h_, groups, top = m // 2, [list(w[:m])], m
    for i in range(int(math.log2(len(w) // m)) * 2):
        last = groups[-(2 ** ((i + 1) // 2)):]
        if i % 2 == 0:
            for g in last:
                groups += [g[:h_] + w[top:top + h_], w[top + h_:top + m] + g[h_:]]
                top += m
        else:
            groups += [a[h_:] + b[:h_] for a, b in zip(last, last[1:] + last[:1])]
    return groups[::-1]


MPS, TTN, MERA = _blocks_template("MPS", _mps), _blocks_template("TTN", _ttn), _blocks_template("MERA", _mera)


@template("ArbitraryUnitary", shape=lambda n_wires: (4 ** n_wires - 1,))
def ArbitraryUnitary(weights, wires):
    w = _wires(wires)
    n = len(w)
    weights = with_shape(weights, (4 ** n - 1,))
    for i in range(1, 4 ** n):
        digits, shift, v = [0] * n, 0, i
        base = [(v // 4 ** j) % 4 for j in range(n)]
        for j in reversed(range(n)):
            digits[j] = (base[j] + shift) % 4
            shift += 4 - digits[j]
        PauliRot(weights[i - 1], "".join("IXYZ"[d] for d in digits), wires=w)


@template("OrbitalRotation")
def OrbitalRotation(phi, wires):
    w = _wires(wires)
    FermionicSWAP(math.pi, wires=w[1:3])
    SingleExcitation(phi, wires=w[:2])
    SingleExcitation(phi, wires=w[2:])
    FermionicSWAP(math.pi, wires=w[1:3])


@template("GateFabric", shape=lambda n_layers, n_wires: (n_layers, n_wires // 2 - 1, 2))
def GateFabric(weights, wires, init_state=None, include_pi=False):
    w = _wires(wires)
    weights = with_shape(weights, (2, len(w) // 2 - 1, 2))
    note("The circuit prepares an input state. The page replaces it with the input that you select.")
    groups = [w[i:i + 4] for i in range(0, len(w), 4) if len(w[i:i + 4]) == 4]
    if len(w) > 4:
        groups += [w[i:i + 4] for i in range(2, len(w), 4) if len(w[i:i + 4]) == 4]
    for l in range(weights.shape[0]):
        for i, g in enumerate(groups):
            if include_pi:
                OrbitalRotation(math.pi, wires=g)
            DoubleExcitation(weights[l, i, 0], wires=g)
            OrbitalRotation(weights[l, i, 1], wires=g)


class FermionicSingleExcitation(Operator):
    def __init__(self, weight, wires=None, **k):
        w = _wires(wires)
        z = {q: "Z" for q in w[1:-1]}
        t = [(-0.5, word({**z, w[0]: "Y", w[-1]: "X"})), (0.5, word({**z, w[0]: "X", w[-1]: "Y"}))]
        super().__init__("FermionicSingleExcitation", w, exp_gate(t, weight), None, [weight])


class FermionicDoubleExcitation(Operator):
    def __init__(self, weight, wires1=None, wires2=None, **k):
        a, b = _wires(wires1), _wires(wires2)
        s, r, q, p = a[0], a[-1], b[0], b[-1]
        z = {x: "Z" for x in a[1:-1] + b[1:-1]}
        signs = {"XXXY": -1, "XXYX": -1, "YXYY": -1, "XYYY": -1, "YXXX": 1, "XYXX": 1, "YYXY": 1, "YYYX": 1}
        t = [(c / 8, word({**z, **dict(zip((s, r, q, p), x))})) for x, c in signs.items()]
        super().__init__("FermionicDoubleExcitation", a + b, exp_gate(t, weight), None, [weight])


@template("UCCSD")
def UCCSD(weights, wires, s_wires=None, d_wires=None, init_state=None, n_repeats=1):
    s_wires, d_wires = s_wires or [], d_wires or []
    weights = with_shape(weights, (len(s_wires) + len(d_wires),))
    weights = weights.reshape(n_repeats, -1)
    note("The circuit prepares an input state. The page replaces it with the input that you select.")
    for l in range(n_repeats):
        for i, (a, b) in enumerate(d_wires):
            FermionicDoubleExcitation(weights[l, len(s_wires) + i], wires1=a, wires2=b)
        for j, g in enumerate(s_wires):
            FermionicSingleExcitation(weights[l, j], wires=g)


@template("FlipSign")
def FlipSign(n, wires):
    w = _wires(wires)
    bits = [int(b) for b in (format(n, f"0{len(w)}b") if isinstance(n, int) else n)]
    flip = [x for x, b in zip(w, bits) if not b]
    for x in flip:
        PauliX(wires=x)
    ctrl(PauliZ(wires=w[-1]), control=w[:-1])
    for x in flip:
        PauliX(wires=x)


@template("GroverOperator")
def GroverOperator(wires, work_wires=None, **k):
    w = _wires(wires)
    for x in w[:-1]:
        Hadamard(wires=x)
    PauliZ(wires=w[-1])
    MultiControlledX(wires=w, control_values=[0] * (len(w) - 1))
    PauliZ(wires=w[-1])
    for x in w[:-1]:
        Hadamard(wires=x)


@template("Permute")
def Permute(permutation, wires):
    w, now = _wires(wires), _wires(wires)
    for i, x in enumerate(permutation):
        j = now.index(x)
        if i != j:
            SWAP(wires=[w[i], w[j]])
            now[i], now[j] = now[j], now[i]


# ------------------------------------------------------------------------------------------------ measurements
class Measurement:
    def __init__(self, kind, obs=None, wires=None):
        self.kind, self.obs, self._w = kind, obs, wires
        if obs is not None:
            unqueue(obs)
        if TAPES:
            TAPES[-1].append(self)
    def __eq__(self, o): return self is o
    def __hash__(self): return id(self)
    def _bad(self, *a): raise TraceError("The circuit does arithmetic with a measurement. Return the measurement, or put the sum in one observable.")
    __add__ = __radd__ = __mul__ = __rmul__ = __matmul__ = _bad


def expval(o): return Measurement("expval", o)
def var(o): return Measurement("var", o)


def _bits(kind):
    def f(op=None, wires=None, **k):
        if isinstance(op, Operator):
            return Measurement("eigen", op)
        return Measurement("bits", None, _wires(wires if wires is not None else op))
    f.__name__ = kind
    return f


probs, sample, counts = _bits("probs"), _bits("sample"), _bits("counts")
def state(): return Measurement("state")
def density_matrix(wires=None, **k): return Measurement("state")


def measure(*a, **k): raise TraceError("The circuit has a measurement before the end. The method applies only to unitary circuits.")


# ------------------------------------------------------------------------------------------------ devices and QNodes
class Device:
    def __init__(self, name="default.qubit", wires=None, shots=None, **k):
        self.name = self.short_name = name
        self._w = None if wires is None else (list(range(wires)) if isinstance(wires, (int, np.integer)) else _wires(wires))
        self.shots = shots
    @property
    def wires(self): return Wires(self._w or [])
    num_wires = property(lambda self: len(self._w or []))
    def __getattr__(self, n):
        if n.startswith("__"):
            raise AttributeError(n)
        return Dummy()


def device(name="default.qubit", wires=None, *a, **k):
    k.pop("shots", None)
    return Device(name, wires)


class QNode:
    def __init__(self, func, device=None, interface=None, diff_method=None, **k):
        self.func, self.device, self.calls, self.weight_shapes, self.result = func, device, [], None, None
        self.interface = interface
        functools.update_wrapper(self, func, updated=())
        QNODES.append(self)

    def __call__(self, *a, **k):
        if len(TAPES):                                # a QNode inside a different QNode
            return self.func(*a, **k)
        k = {x: v for x, v in k.items() if x != "shots" or "shots" in inspect.signature(self.func).parameters}
        if not self.calls:
            self.calls.append((a, k))
            try:
                TAPES.append([])
                out = self.func(*a, **k)
            except Exception:
                out = None
            finally:
                TAPES.pop()
            self.result = [fake_value(m) for m in out] if isinstance(out, (list, tuple)) else fake_value(out)
        return self.result

    def __get__(self, obj, cls=None):
        return self if obj is None else functools.partial(self, obj)

    construct = lambda self, args, kwargs: self(*args, **kwargs)


class Result(np.ndarray):
    """The fake result of a QNode."""
    requires_grad = True
    def backward(self, *a, **k): pass
    def detach(self): return self
    def numpy(self): return np.asarray(self)
    def unwrap(self): return np.asarray(self)
    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        return Dummy()


def fake_value(m):
    n = 2 ** min(len(m._w or [0]), 10) if isinstance(m, Measurement) and m.kind == "bits" else None
    return (np.zeros(()) if n is None else np.full(n, 1.0 / n)).view(Result)


def qnode(dev=None, **k):
    if callable(dev) and not isinstance(dev, (Device, Dummy)):
        return QNode(dev)
    return lambda f: QNode(f, dev)


def _first_call(q, *a, **k):
    return lambda *args, **kw: (q(*args, **kw), "")[1]


draw = specs = matrix = _first_call
def draw_mpl(q, *a, **k): return lambda *args, **kw: (q(*args, **kw), (Dummy(), Dummy()))[1]


def _zero_grad(fn, argnum=None, **k):
    def g(*a, **kw):
        fn(*a, **kw)
        out = []
        for i, x in enumerate(a):
            if argnum is None or i in (argnum if hasattr(argnum, "__iter__") else [argnum]):
                if getattr(x, "requires_grad", True) is not False and not isinstance(x, (str, bool, int)):
                    out.append(np.zeros_like(np.asarray(x, dtype=float)))
        return out[0] if len(out) == 1 else tuple(out)
    return g


grad = jacobian = _zero_grad


class _Optimizer:
    def __init__(self, *a, **k): pass
    def step(self, f, *a, grad_fn=None, **k):
        f(*a, **k)
        return a[0] if len(a) == 1 else list(a)
    def step_and_cost(self, f, *a, grad_fn=None, **k):
        return self.step(f, *a, **k), np.zeros(())
    def apply_grad(self, g, args): return args
    def reset(self): pass


# ------------------------------------------------------------------------------------------------ modules
class Tensor(np.ndarray):
    requires_grad = True
    def __array_finalize__(self, o): self.requires_grad = getattr(o, "requires_grad", True)
    def numpy(self): return np.asarray(self)
    def unwrap(self): return np.asarray(self)


class NumpyModule(types.ModuleType):
    """pennylane.numpy: numpy functions that accept requires_grad."""
    def __init__(self, name, base):
        super().__init__(name)
        self.__dict__["_base"] = base
        self.__path__ = []

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        if name == "tensor":
            name = "array"
        if name == "random" and self._base is np:
            return RANDOM
        v = getattr(self._base, name)
        if isinstance(v, type) or not callable(v) or isinstance(v, np.ufunc):
            return v

        def f(*a, requires_grad=None, **k):
            out = v(*a, **k)
            if isinstance(out, np.ndarray) and out.dtype != object:
                out = out.view(Tensor)
                if requires_grad is not None:
                    out.requires_grad = requires_grad
            return out
        return f


RANDOM = NumpyModule("pennylane.numpy.random", np.random)


class PennyLane(types.ModuleType):
    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        if name.endswith("Optimizer"):
            return _Optimizer
        if name in ("DepolarizingChannel", "AmplitudeDamping", "PhaseDamping", "BitFlip", "PhaseFlip", "QubitChannel", "GeneralizedAmplitudeDamping",
                    "ResetError", "PauliError", "ThermalRelaxationError"):
            raise TraceError(f"The circuit uses the noise channel {name}. The method applies only to unitary circuits.")
        if name in ("transforms", "workflow", "devices", "gradients", "drawer", "logging", "data", "io", "fourier", "kernels", "compile", "simplify",
                    "transform", "about", "version", "interfaces", "noise", "debugging", "decomposition", "capture", "utils", "qcut"):
            return Dummy()
        raise TraceError(f"qml.{name} is not available in this page. Replace it with basic gates.")


def _hamiltonian_from(terms):
    return Observable(PauliSum({word(w): c for c, w in terms}))


def install():
    """Put the recorder into sys.modules with the names of PennyLane."""
    qml = PennyLane("pennylane")
    qml.__path__, qml.__version__ = [], "recorder"
    here = {k: v for k, v in globals().items() if not k.startswith("_")}
    names = ["adjoint", "ctrl", "exp", "evolve", "ApproxTimeEvolution", "CommutingEvolution", "TrotterProduct", "Hamiltonian", "dot", "s_prod", "prod",
             "layer", "broadcast", "for_loop", "cond", "StronglyEntanglingLayers", "BasicEntanglerLayers", "AngleEmbedding", "IQPEmbedding", "QAOAEmbedding",
             "SimplifiedTwoDesign", "RandomLayers", "AllSinglesDoubles", "QFT", "expval", "var", "probs", "sample", "counts", "state", "density_matrix", "measure",
             "device", "QNode", "qnode", "draw", "draw_mpl", "specs", "matrix", "grad", "jacobian", "PauliRot", "MultiRZ", "QubitUnitary", "DiagonalQubitUnitary",
             "MultiControlledX", "Hermitian", "Projector", "Barrier", "Snapshot", "WireCut", "GlobalPhase", "StatePrep", "AmplitudeEmbedding", "BasisState",
             "BasisEmbedding", "QubitStateVector", "MottonenStatePreparation", "SingleExcitationPlus", "SingleExcitationMinus", "FermionicSWAP", "PSWAP",
             "MPS", "TTN", "MERA", "ArbitraryUnitary", "OrbitalRotation", "GateFabric", "FermionicSingleExcitation", "FermionicDoubleExcitation", "UCCSD",
             "FlipSign", "GroverOperator", "Permute"]
    for k in names:
        setattr(qml, k, here[k])
    for k, v in G.items():
        setattr(qml, k, v)
    qml.sum, qml.SparseHamiltonian, qml.pow, qml.ControlledQubitUnitary = op_sum, Hermitian, power, ControlledQubitUnitary
    qml.numpy = NumpyModule("pennylane.numpy", np)
    qml.math = types.SimpleNamespace(**{k: getattr(np, k) for k in dir(np) if not k.startswith("_")})
    qml.math.shape = lambda x: tuple(x.shape) if hasattr(x, "shape") else np.shape(x)
    qml.pi = math.pi
    qml.wires = types.SimpleNamespace(Wires=lambda w: Wires(_wires(w)))
    qml.operation = types.SimpleNamespace(Operator=Operator, Operation=Operator, Observable=Operator)
    qml.measurements = types.SimpleNamespace()
    qml.enable_return = qml.disable_return = qml.active_return = lambda *a, **k: None
    qml.set_shots = lambda *a, **k: (a[0] if a and isinstance(a[0], QNode) else (lambda f: f))
    qml.qjit = lambda f=None, **k: f if f is not None else (lambda g: g)
    qml.pauli_decompose = lambda H, wire_order=None, **k: Observable(decompose(H, _wires(wire_order) or list(range(int(np.log2(len(H)))))))

    class Layer(Dummy):
        """TorchLayer and KerasLayer give the shapes of the weights."""
        def __init__(self, q, weight_shapes=None, *a, **k):
            q.weight_shapes = {n: (s,) if isinstance(s, int) else tuple(s) for n, s in (weight_shapes or {}).items()}
    qml.qnn = types.SimpleNamespace(TorchLayer=Layer, KerasLayer=Layer)

    def cost_layer(gamma, H): return _evolve(H, gamma, "cost_layer")
    def x_mixer(wires): return _hamiltonian_from([(1.0, {w: "X"}) for w in _wires(wires)])
    def xy_mixer(graph): return _hamiltonian_from([(0.5, {a: c, b: c}) for a, b in graph.edges for c in "XY"])

    def maxcut(graph):
        edges = list(graph.edges)
        return _hamiltonian_from([(0.5, {a: "Z", b: "Z"}) for a, b in edges] + [(-0.5 * len(edges), {})]), x_mixer(list(graph.nodes))
    qml.qaoa = types.ModuleType("pennylane.qaoa")
    for k, f in dict(cost_layer=cost_layer, mixer_layer=cost_layer, x_mixer=x_mixer, xy_mixer=xy_mixer, maxcut=maxcut).items():
        setattr(qml.qaoa, k, f)

    def chain(n, periodic): return [(i, i + 1) for i in range(n - 1)] + ([(n - 1, 0)] if periodic and n > 2 else [])
    def transverse_ising(lattice, n_cells, coupling=1.0, h=1.0, boundary_condition=False, **k):
        n = _chain_size(lattice, n_cells)
        return _hamiltonian_from([(-float(coupling), {a: "Z", b: "Z"}) for a, b in chain(n, boundary_condition)] + [(-float(h), {i: "X"}) for i in range(n)])
    def heisenberg(lattice, n_cells, coupling=None, boundary_condition=False, **k):
        n, J = _chain_size(lattice, n_cells), np.ravel(coupling if coupling is not None else [1, 1, 1])
        return _hamiltonian_from([(float(J[i]), {a: c, b: c}) for i, c in enumerate("XYZ") for a, b in chain(n, boundary_condition)])
    def _chain_size(lattice, n_cells):
        if str(lattice).lower() != "chain":
            raise TraceError("The recorder knows qml.spin models only for a chain.")
        return int(np.ravel(n_cells)[0])
    qml.spin = types.SimpleNamespace(transverse_ising=transverse_ising, heisenberg=heisenberg)
    qml.pauli = types.SimpleNamespace(string_to_pauli_word=lambda s, wire_map=None: _hamiltonian_from([(1.0, dict(zip(wire_map or range(len(s)), s)))]),
                                      pauli_decompose=qml.pauli_decompose)
    qml.templates = types.ModuleType("pennylane.templates")
    qml.templates.__path__ = []
    for k in ("StronglyEntanglingLayers", "BasicEntanglerLayers", "AngleEmbedding", "IQPEmbedding", "QAOAEmbedding", "SimplifiedTwoDesign", "RandomLayers",
              "AmplitudeEmbedding", "BasisEmbedding", "AllSinglesDoubles", "QFT", "ApproxTimeEvolution", "broadcast", "layer"):
        setattr(qml.templates, k, getattr(qml, k))
    opt = types.ModuleType("pennylane.optimize")
    opt.__getattr__ = lambda n: _Optimizer
    mods = {"pennylane": qml, "pennylane.numpy": qml.numpy, "pennylane.numpy.random": RANDOM, "pennylane.qaoa": qml.qaoa, "pennylane.optimize": opt,
            "pennylane.templates": qml.templates, "pennylane.templates.layers": qml.templates, "pennylane.templates.embeddings": qml.templates}
    sys.modules.update(mods)


def reset():
    TAPES.clear(); QNODES.clear(); NOTES.clear()


# ------------------------------------------------------------------------------------------------ record one QNode with symbols
def is_float_like(v):
    if isinstance(v, (bool, str, bytes, int)) or v is None:
        return False
    if isinstance(v, (float, np.floating)):
        return True
    if isinstance(v, np.ndarray):
        return v.dtype.kind in "fc" and v.size > 0
    if isinstance(v, (list, tuple)) and len(v):
        return all(is_float_like(x) or isinstance(x, int) and not isinstance(x, bool) for x in v) and any(is_float_like(x) for x in v)
    return False


DATA_NAMES = {"x", "xs", "xi", "input", "inputs", "data", "feature", "features", "sample", "datapoint", "image", "xdata"}


def symbolic(value, kind, name):
    """Replace the numbers in value by symbols.  Keep the structure."""
    if is_float_like(value):
        return sym_array(kind, name, np.shape(value))
    if isinstance(value, dict):
        return {k: symbolic(v, kind, f"{name}[{k}]") for k, v in value.items()}
    if isinstance(value, (list, tuple)) and any(is_float_like(v) or isinstance(v, (dict, list, tuple)) for v in value):
        return type(value)(symbolic(v, kind, f"{name}[{i}]") for i, v in enumerate(value))
    return value


_COUNTS = {"n_wires": 4, "num_wires": 4, "n_qubits": 4, "num_qubits": 4, "nqubits": 4, "n_layers": 2, "num_layers": 2, "layers": 2, "depth": 2, "reps": 2, "n": 4, "L": 2, "p": 2}


def used_shape(name, gates):
    """Find the shape of a lazy argument from the entries that the gates use."""
    found = []

    def walk(e):
        if isinstance(e, list):
            if e[0] in ("p", "d") and len(e) == 2:
                m = re.fullmatch(re.escape(name) + r"\[([\d,]+)\]", e[1])
                if m:
                    found.append([int(x) for x in m[1].split(",")])
            else:
                for a in e[1:]:
                    walk(a)
    for g in gates:
        for a in g["a"]:
            walk(a)
    if not found or len({len(x) for x in found}) != 1:
        return None
    return [max(c) + 1 for c in zip(*found)]


def describe_qnode(q, shapes=None, roles=None, values=None):
    """Run the function of a QNode with symbolic arguments.  Return the argument table, the gates and the measurements."""
    shapes, roles, values = dict(shapes or {}), roles or {}, values or {}
    sig = inspect.signature(q.func)
    given, extra = {}, {}
    if q.calls:
        a, k = q.calls[0]
        try:
            b = sig.bind(*a, **k)
            given = dict(b.arguments)
        except TypeError:
            given = dict(k)
    table, args, kwargs = [], [], {}
    for name, p in sig.parameters.items():
        if p.kind == p.VAR_KEYWORD:
            for k2, v in given.get(name, {}).items():
                role = roles.get(k2) or "p"
                kwargs[k2] = symbolic(v, role, k2) if role != "c" else v
            continue
        if p.kind == p.VAR_POSITIONAL:
            vals = given.get(name, ())
            role = roles.get(name) or "p"
            args += [symbolic(v, role, f"{name}[{i}]") if role != "c" else v for i, v in enumerate(vals)]
            if vals:
                table.append(dict(name=name, shape=None, role=role))
            continue
        has = name in given
        value = given.get(name, None if p.default is p.empty else p.default)
        row = None
        if has and isinstance(value, (Dummy, Result)):
            has = False
        if not has and p.default is p.empty and name == "wires":
            value = list(range(int(values.get("wires", 4))))
            table.append(dict(name=name, shape=None, role="i", value=len(value)))
            (kwargs.__setitem__(name, value) if p.kind == p.KEYWORD_ONLY else args.append(value))
            continue
        if isinstance(value, (int, np.integer)) and not isinstance(value, bool) or not has and p.default is p.empty and name in _COUNTS:
            value = int(values.get(name, value if value is not None else _COUNTS[name]))
            table.append(dict(name=name, shape=None, role="i", value=value))
            (kwargs.__setitem__(name, value) if p.kind == p.KEYWORD_ONLY else args.append(value))
            continue
        numeric = is_float_like(value)
        nested = isinstance(value, (dict, list, tuple)) and symbolic(value, "p", "t") != value if not numeric and value is not None and isinstance(value, (dict, list, tuple)) else False
        guess = "d" if name.lower() in DATA_NAMES or getattr(value, "requires_grad", True) is False else "p"
        if numeric or nested or (not has and (p.default is p.empty or name in shapes or name in (q.weight_shapes or {}))):
            role = roles.get(name) or guess
            shape = shapes.get(name) or (q.weight_shapes or {}).get(name)
            if numeric and name not in shapes:
                shape = np.shape(value)
            if role == "c":
                if not has and p.default is p.empty:
                    raise TraceError(f'The argument "{name}" has no value in the code. It cannot be a constant.')
                v = value
            elif nested:
                v = symbolic(value, role, name)
            elif shape is not None:
                v = sym_array(role, name, shape)
            else:
                v = Lazy(role, name)
            row = dict(name=name, shape=None if nested or shape is None else list(shape), role=role, assumed=name in shapes and name not in given)
            if nested:
                row["nested"] = True
            table.append(row)
        else:
            v = value
        if p.kind == p.KEYWORD_ONLY:
            kwargs[name] = v
        else:
            args.append(v)
    TAPES.append([])
    try:
        out = q.func(*args, **kwargs)
        tape = TAPES[-1]
        gates = [g for o in tape for g in gates_of(o)]
    finally:
        TAPES.pop()
    for row in table:
        if row["role"] != "i" and row["shape"] is None and not row.get("nested"):
            row["shape"] = used_shape(row["name"], gates) or []
            row["used"] = True
    ms = [m for m in (out if isinstance(out, (list, tuple)) else [out]) if isinstance(m, Measurement)]
    if isinstance(out, np.ndarray):
        ms = [m for m in out.ravel() if isinstance(m, Measurement)]
    return table, gates, ms


def readouts(ms, wires):
    """Change the measurements into the readout of the page."""
    outputs, bits, full = [], None, False
    for m in ms:
        if m.kind in ("expval", "var", "eigen"):
            obs = [m.obs.pauli]
            if m.kind == "var":
                obs.append(m.obs.pauli @ m.obs.pauli)
            if m.kind == "eigen" and len(m.obs.pauli.t) > 1:
                raise TraceError("The page cannot use qml.probs or qml.sample with this observable. Use qml.expval.")
            outputs += [[[c, [list(x) for x in w]] for c, w in o.real_terms() if w] for o in obs]
        elif m.kind == "bits":
            bits = list(dict.fromkeys((bits or []) + (m._w or list(wires))))
        elif m.kind == "state":
            full = True
    return [o for o in outputs if o], bits, full
