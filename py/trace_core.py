"""Symbolic angles, recorded operations and shared helpers for the PennyLane and Qiskit recorders.

The web page runs this code in the browser with Pyodide.  It does not simulate a circuit.  It only records the gates.
An angle is a JSON expression: a number, ["p", name], ["d", name], ["+", a, b], ["*", a, b], ["/", a, b], ["^", a, b],
or ["f", function, a].
"""
import math
import itertools
import numpy as np


class TraceError(Exception):
    """An error that the page shows to the user."""


class NeedShape(TraceError):
    """The recorder must know the shape of an argument."""

    def __init__(self, name, guess=None):
        super().__init__(f'The shape of the argument "{name}" is not known. Type the shape in the argument table.')
        self.name, self.guess = name, guess


# ------------------------------------------------------------------------------------------------ expressions
def is_number(x):
    return isinstance(x, (int, float, np.integer, np.floating)) and not isinstance(x, bool)


def e_add(a, b):
    if is_number(a) and is_number(b):
        return float(a + b)
    if is_number(a) and a == 0:
        return b
    if is_number(b) and b == 0:
        return a
    return ["+", a, b]


def e_mul(a, b):
    if is_number(a) and is_number(b):
        return float(a * b)
    if is_number(b):
        a, b = b, a
    if is_number(a):
        if a == 0:
            return 0.0
        if a == 1:
            return b
        if b[0] == "*" and is_number(b[1]):
            return e_mul(a * b[1], b[2])
        return ["*", float(a), b]
    return ["*", a, b]


def expr(x):
    """Change a value into an expression."""
    if isinstance(x, Sym):
        return x.e
    if isinstance(x, np.ndarray):
        if x.size == 0:
            raise TraceError("An angle is an empty array.")
        return expr(x.flat[0])                        # a batch of data: the circuit is the same for each sample
    if isinstance(x, (list, tuple)) and len(x):
        return expr(x[0])
    if isinstance(x, complex) and abs(x.imag) < 1e-12:
        x = x.real
    if hasattr(x, "item") and not isinstance(x, Sym):
        x = x.item()
    if isinstance(x, (int, float)):
        return float(x)
    raise TraceError(f"An angle has the type {type(x).__name__}. The recorder cannot use this type.")


class Sym:
    """A scalar expression of the parameters and the data."""
    __array_priority__ = 1000
    shape, ndim, size = (), 0, 1
    lazy = None                                       # the name of an argument with an unknown shape in this expression

    def __init__(self, e, lazy=None):
        self.e = e
        if lazy:
            self.lazy = lazy

    def __iter__(self):
        if self.lazy:
            raise NeedShape(self.lazy)
        raise TypeError("A symbolic angle is one number. It has no entries.")

    @staticmethod
    def _other(o):
        if isinstance(o, Sym):
            return o.e
        if is_number(o):
            return float(o)
        if isinstance(o, np.ndarray) and o.ndim == 0:
            return Sym._other(o.item())
        return None

    def _bin(self, o, f):
        if isinstance(o, np.ndarray) and o.ndim > 0:
            return NotImplemented
        b = Sym._other(o)
        return NotImplemented if b is None else Sym(f(b), self.lazy or getattr(o, "lazy", None))

    def __add__(self, o): return self._bin(o, lambda b: e_add(self.e, b))
    def __radd__(self, o): return self._bin(o, lambda b: e_add(b, self.e))
    def __sub__(self, o): return self._bin(o, lambda b: e_add(self.e, e_mul(-1.0, b)))
    def __rsub__(self, o): return self._bin(o, lambda b: e_add(b, e_mul(-1.0, self.e)))

    def __mul__(self, o):
        if isinstance(o, (complex, np.complexfloating)):
            return Imag(e_mul(float(o.imag), self.e)) if abs(o.real) < 1e-15 else NotImplemented
        return self._bin(o, lambda b: e_mul(self.e, b))

    def __rmul__(self, o):
        if isinstance(o, (complex, np.complexfloating)):
            return self.__mul__(o)
        return self._bin(o, lambda b: e_mul(b, self.e))

    def __truediv__(self, o):
        return self._bin(o, lambda b: e_mul(1.0 / b, self.e) if is_number(b) else ["/", self.e, b])

    def __rtruediv__(self, o): return self._bin(o, lambda b: ["/", b, self.e])
    def __pow__(self, o): return self._bin(o, lambda b: ["^", self.e, b])
    def __rpow__(self, o): return self._bin(o, lambda b: ["^", b, self.e])
    def __neg__(self): return Sym(e_mul(-1.0, self.e), self.lazy)
    def __pos__(self): return self
    def __abs__(self): return self._f("abs")

    def __mod__(self, o):
        if is_number(o) and abs(o / (2 * math.pi) - round(o / (2 * math.pi))) < 1e-9:
            return self                               # a rotation has the period 2 pi up to a global phase
        raise TraceError("The recorder cannot use the operator % with a symbolic angle.")

    def _f(self, name): return Sym(["f", name, self.e], self.lazy)
    def sin(self): return self._f("sin")
    def cos(self): return self._f("cos")
    def tan(self): return self._f("tan")
    def exp(self): return self._f("exp")
    def log(self): return self._f("log")
    def sqrt(self): return self._f("sqrt")
    def tanh(self): return self._f("tanh")
    def arctan(self): return self._f("arctan")
    def arcsin(self): return self._f("arcsin")
    def arccos(self): return self._f("arccos")
    def conjugate(self): return self
    conj = conjugate
    def square(self): return self * self
    def item(self): return self
    def detach(self): return self
    def numpy(self): return self
    def astype(self, *a, **k): return self
    def copy(self): return self
    def flatten(self): return np.array([self], dtype=object)
    def abs(self): return self._f("abs")

    @property
    def real(self): return self
    @property
    def T(self): return self

    @property
    def name(self):
        return self.e[1] if isinstance(self.e, list) and self.e[0] in "pd" else str(self)

    @property
    def parameters(self):
        return {Sym([k, n]) for k, n in variables(self.e)}

    def __eq__(self, o): return isinstance(o, Sym) and self.e == o.e
    def __hash__(self): return hash(repr(self.e))

    def _value(self, *a):
        raise TraceError("The code uses the numeric value of a parameter inside the circuit. The recorder keeps the "
                         "parameters as symbols. Remove the comparison or the conversion to a number.")
    __float__ = __int__ = __index__ = __bool__ = __lt__ = __gt__ = __le__ = __ge__ = __round__ = _value

    def __repr__(self): return show(self.e)
    __str__ = __repr__


class Imag:
    """An imaginary scalar i * e.  It occurs in exp(-1j * theta * H)."""
    __array_priority__ = 1001

    def __init__(self, e): self.e = e
    def __add__(self, o):
        if isinstance(o, (complex, np.complexfloating)) and abs(o.real) < 1e-12:
            o = Imag(float(o.imag))
        return Imag(e_add(self.e, o.e)) if isinstance(o, Imag) else self if is_number(o) and o == 0 else NotImplemented
    __radd__ = __add__
    def __mul__(self, o):
        b = Sym._other(o)
        return NotImplemented if b is None else Imag(e_mul(self.e, b))
    __rmul__ = __mul__
    def __truediv__(self, o): return Imag(e_mul(1.0 / float(o), self.e))
    def __neg__(self): return Imag(e_mul(-1.0, self.e))


def show(e):
    if is_number(e):
        return f"{e:.4g}"
    if e[0] in "pd":
        return e[1]
    if e[0] == "f":
        return f"{e[1]}({show(e[2])})"
    return f"({show(e[1])} {e[0]} {show(e[2])})"


def variables(e, out=None):
    out = [] if out is None else out
    if isinstance(e, list):
        if e[0] in "pd" and len(e) == 2:
            if (e[0], e[1]) not in out:
                out.append((e[0], e[1]))
        else:
            for a in e[(2 if e[0] == "f" else 1):]:
                variables(a, out)
    return out


def substitute(e, table):
    """Replace the variables of e.  table[name] is an expression."""
    if not isinstance(e, list):
        return e
    if e[0] in "pd" and len(e) == 2:
        return table.get(e[1], e)
    if e[0] == "f":
        a = substitute(e[2], table)
        return float(getattr(np, e[1])(a)) if is_number(a) else ["f", e[1], a]
    a, b = substitute(e[1], table), substitute(e[2], table)
    if e[0] == "+":
        return e_add(a, b)
    if e[0] == "*":
        return e_mul(a, b)
    if is_number(a) and is_number(b):
        return float(a / b if e[0] == "/" else a ** b)
    return [e[0], a, b]


class Lazy(Sym):
    """An argument with an unknown shape.  It can be a scalar, or the code can read its entries."""

    def __init__(self, kind, name, path=()):
        self.kind, self.base, self.path = kind, name, path
        super().__init__([kind, name + (f"[{','.join(map(str, path))}]" if path else "")], name)

    def __getitem__(self, i):
        idx = i if isinstance(i, tuple) else (i,)
        out = []
        for k in idx:
            if isinstance(k, (slice, type(Ellipsis))) or k is None:
                raise NeedShape(self.base)
            k = int(k)
            if k < 0:
                raise NeedShape(self.base)
            out.append(k)
        return Lazy(self.kind, self.base, self.path + tuple(out))

    def _need(self, *a): raise NeedShape(self.base)
    __iter__ = __len__ = reshape = ravel = flatten = sum = _need
    @property
    def shape(self): raise NeedShape(self.base)
    @property
    def ndim(self): raise NeedShape(self.base)
    @property
    def size(self): raise NeedShape(self.base)


def sym_array(kind, name, shape):
    """Return an array of symbols name[i,j,...] with the given shape.  The shape () gives one symbol."""
    shape = tuple(int(s) for s in shape)
    if shape == ():
        return Sym([kind, name])
    if int(np.prod(shape)) > 20000:
        raise TraceError(f'The argument "{name}" has more than 20000 entries.')
    a = np.empty(shape, dtype=object)
    for i in np.ndindex(*shape):
        a[i] = Sym([kind, f"{name}[{','.join(map(str, i))}]"])
    return a


def with_shape(value, shape, what="weights"):
    """Return value as an array.  If the shape of a lazy argument is not known, ask for it."""
    if isinstance(value, Lazy) and not value.path:
        raise NeedShape(value.base, list(shape))
    if isinstance(value, Lazy):
        raise NeedShape(value.base)
    return np.array(value, dtype=object) if not isinstance(value, np.ndarray) else value


# math.sin(symbol) must also work
def _wrap_math(name, method):
    f = getattr(math, name)
    setattr(math, name, lambda x, *a: getattr(x, method)() if isinstance(x, Sym) else f(x, *a))


if not hasattr(math, "_trace_wrapped"):
    for _n, _m in (("sin", "sin"), ("cos", "cos"), ("tan", "tan"), ("exp", "exp"), ("log", "log"), ("sqrt", "sqrt"),
                   ("tanh", "tanh"), ("atan", "arctan"), ("asin", "arcsin"), ("acos", "arccos")):
        _wrap_math(_n, _m)
    math._trace_wrapped = True


# ------------------------------------------------------------------------------------------------ Pauli algebra
_MUL = {("X", "Y"): ("Z", 1j), ("Y", "X"): ("Z", -1j), ("Y", "Z"): ("X", 1j), ("Z", "Y"): ("X", -1j),
        ("Z", "X"): ("Y", 1j), ("X", "Z"): ("Y", -1j)}


def word(d):
    return tuple(sorted(((w, c) for w, c in d.items() if c != "I"), key=lambda t: (str(type(t[0])), t[0])))


class PauliSum:
    """A linear combination of Pauli words: {((wire, letter), ...): coefficient}."""

    def __init__(self, terms=None):
        self.t = {}
        for w, c in (terms or {}).items():
            self.t[w] = self.t[w] + c if w in self.t else c

    def __add__(self, o):
        out = dict(self.t)
        for w, c in o.t.items():
            out[w] = out[w] + c if w in out else c
        return PauliSum(out)

    def scale(self, c): return PauliSum({w: c * a for w, a in self.t.items()})

    def __matmul__(self, o):
        out = {}
        for (w1, c1), (w2, c2) in itertools.product(self.t.items(), o.t.items()):
            d, ph = dict(w1), 1
            for w, b in w2:
                a = d.get(w)
                if a is None:
                    d[w] = b
                elif a == b:
                    del d[w]
                else:
                    d[w], f = _MUL[(a, b)]
                    ph *= f
            k = word(d)
            c = c1 * c2 if ph == 1 else ph * c1 * c2
            out[k] = out[k] + c if k in out else c
        return PauliSum(out)

    def real_terms(self, what="The observable"):
        out = []
        for w, c in self.t.items():
            if isinstance(c, (Sym, Imag)):
                raise TraceError(f"{what} has a symbolic coefficient. Use a number.")
            c = complex(c)
            if abs(c.imag) > 1e-10:
                raise TraceError(f"{what} is not Hermitian.")
            if abs(c.real) > 1e-12:
                out.append((float(c.real), w))
        return out

    def wires(self):
        return [w for word_ in self.t for w, _ in word_]


P1 = {"I": np.eye(2), "X": np.array([[0, 1], [1, 0]]), "Y": np.array([[0, -1j], [1j, 0]]), "Z": np.diag([1, -1])}


def decompose(matrix, wires):
    """Write a Hermitian matrix as a PauliSum.  wires[0] is the most significant bit."""
    M = np.asarray(matrix, dtype=complex)
    n = len(wires)
    if M.shape != (2 ** n, 2 ** n):
        raise TraceError(f"A matrix has the shape {M.shape}, but it operates on {n} qubits.")
    if n > 6:
        raise TraceError("A matrix observable can operate on a maximum of 6 qubits.")
    if np.abs(M - M.conj().T).max() > 1e-9:
        raise TraceError("The matrix observable is not Hermitian.")
    out = {}
    for s in itertools.product("IXYZ", repeat=n):
        A = np.array([[1.0]])
        for c in s:
            A = np.kron(A, P1[c])
        v = np.einsum("ij,ji->", A, M) / 2 ** n
        if abs(v) > 1e-12:
            out[word(dict(zip(wires, s)))] = v.real
    return PauliSum(out)


# ------------------------------------------------------------------------------------------------ recorded operations
def op(g, w, *a, **more):
    """Make one recorded gate: gate name of the page, wires, angles."""
    return dict(g=g, w=list(w), a=[expr(x) for x in a], **more)


def phase(angle):
    """Record the global phase exp(-i angle).  It has no effect, but a control changes it into a phase gate."""
    return [op("GP", [], angle)]


def pauli_rot(pauli_word, angle):
    """Record exp(-i angle P / 2)."""
    w = [k for k, _ in pauli_word]
    s = "".join(c for _, c in pauli_word)
    if not w:
        return phase(angle * 0.5)
    named = {"X": "RX", "Y": "RY", "Z": "RZ", "XX": "RXX", "YY": "RYY", "ZZ": "RZZ"}
    return [op(named[s], w, angle)] if s in named else [op("PAULI", w, angle, pauli=s)]


def exp_gate(terms, angle, label=None):
    """Record exp(-i angle sum_j c_j P_j / 2) for commuting words P_j.  terms = [(c, word), ...]."""
    angle = Sym(expr(angle)) if isinstance(expr(angle), list) else expr(angle)
    out = [g for c, w in terms if not w and abs(c) > 1e-14 for g in phase(angle * (0.5 * float(c)))]
    terms = [(float(c), w) for c, w in terms if w and abs(c) > 1e-14]
    if not terms:
        return out
    if len(terms) == 1:
        return out + pauli_rot(terms[0][1], angle * terms[0][0])
    wires = []
    for _, w in terms:
        wires += [k for k, _ in w if k not in wires]
    strings = [[c, "".join(dict(w).get(k, "I") for k in wires)] for c, w in terms]
    return out + [op("EXP", wires, angle, terms=strings, **({"label": label} if label else {}))]


def matrix_gate(M, wires, label="U"):
    M = np.asarray(M, dtype=complex)
    k = len(wires)
    if M.shape != (2 ** k, 2 ** k):
        raise TraceError(f"A unitary matrix has the shape {M.shape}, but it operates on {k} qubits.")
    if k > 5:
        raise TraceError("A unitary matrix can operate on a maximum of 5 qubits.")
    if np.abs(M @ M.conj().T - np.eye(2 ** k)).max() > 1e-7:
        raise TraceError("A gate matrix is not unitary.")
    clean = lambda A: [float(x) if abs(x) > 1e-15 else 0.0 for x in A.ravel()]
    return [dict(g="MAT", w=list(wires), a=[], label=label, mat=dict(re=clean(M.real), im=clean(M.imag)))]


_h = 2 ** -0.5
FIXED = {
    "H": np.array([[_h, _h], [_h, -_h]]), "X": P1["X"], "Y": P1["Y"], "Z": P1["Z"], "S": np.diag([1, 1j]),
    "Sdg": np.diag([1, -1j]), "T": np.diag([1, np.exp(0.25j * np.pi)]), "Tdg": np.diag([1, np.exp(-0.25j * np.pi)]),
    "SX": np.array([[1 + 1j, 1 - 1j], [1 - 1j, 1 + 1j]]) / 2, "SXdg": np.array([[1 - 1j, 1 + 1j], [1 + 1j, 1 - 1j]]) / 2,
    "SWAP": np.eye(4)[[0, 2, 1, 3]], "ISWAP": np.array([[1, 0, 0, 0], [0, 0, 1j, 0], [0, 1j, 0, 0], [0, 0, 0, 1]]),
    "SISWAP": np.array([[1, 0, 0, 0], [0, _h, 1j * _h, 0], [0, 1j * _h, _h, 0], [0, 0, 0, 1]]),
    "ECR": np.array([[0, 0, _h, 1j * _h], [0, 0, 1j * _h, _h], [_h, -1j * _h, 0, 0], [-1j * _h, _h, 0, 0]]),
}


def controlled_matrix(U, c=1, values=None):
    d = U.shape[0]
    M = np.eye(d * 2 ** c, dtype=complex)
    k = int("".join(str(int(v)) for v in (values or [1] * c)), 2)
    M[k * d:(k + 1) * d, k * d:(k + 1) * d] = U
    return M


FIXED["CNOT"] = controlled_matrix(FIXED["X"])
FIXED["CZ"] = controlled_matrix(FIXED["Z"])
FIXED["CY"] = controlled_matrix(FIXED["Y"])
FIXED["CH"] = controlled_matrix(FIXED["H"])
FIXED["CCX"] = controlled_matrix(FIXED["X"], 2)
FIXED["CCZ"] = controlled_matrix(FIXED["Z"], 2)
FIXED["CSWAP"] = controlled_matrix(FIXED["SWAP"])
DOUBLE = [("XXXY", -1), ("XXYX", -1), ("XYXX", 1), ("XYYY", -1), ("YXXX", 1), ("YXYY", -1), ("YYXY", 1), ("YYYX", 1)]
_INVERSE = {"S": "Sdg", "Sdg": "S", "T": "Tdg", "Tdg": "T", "SX": "SXdg", "SXdg": "SX"}
_SELF = {"H", "X", "Y", "Z", "CNOT", "CZ", "CY", "CH", "SWAP", "ECR", "CCX", "CCZ", "CSWAP"}
_CTRL = {"X": "CNOT", "Z": "CZ", "Y": "CY", "H": "CH", "CNOT": "CCX", "CZ": "CCZ", "SWAP": "CSWAP"}


def inverse(o):
    """Return the inverse of one recorded gate (a list in time order)."""
    g, w, a = o["g"], o["w"], o["a"]
    if g in _SELF:
        return [o]
    if g in _INVERSE:
        return [dict(o, g=_INVERSE[g])]
    if g == "MAT" or g in FIXED:
        M = gate_matrix(o)
        return matrix_gate(M.conj().T, w, o.get("label", g) + "†")
    n = [e_mul(-1.0, x) for x in a]
    if g in ("Rot", "CRot"):
        return [dict(o, a=[n[2], n[1], n[0]])]
    if g == "U3":
        return [dict(o, a=[n[0], n[2], n[1]])]
    if g == "CU":
        return [dict(o, a=[n[0], n[2], n[1], n[3]])]
    if g == "U2":
        return [dict(o, g="U3", a=[-math.pi / 2, n[1], n[0]])]
    return [dict(o, a=n)]


def gate_matrix(o):
    if o["g"] == "MAT":
        d = 2 ** len(o["w"])
        return (np.array(o["mat"]["re"]) + 1j * np.array(o["mat"]["im"])).reshape(d, d)
    return np.asarray(FIXED[o["g"]], dtype=complex)


def _exact(o):
    """Write a rotation gate as exact steps (terms, angle): exp(-i angle sum c P / 2).  The identity word keeps the phase."""
    g, w, a = o["g"], o["w"], [Sym(x) if isinstance(x, list) else x for x in o["a"]]
    W = lambda s: word(dict(zip(w, s)))
    one = {"RX": "X", "RY": "Y", "RZ": "Z", "RXX": "XX", "RYY": "YY", "RZZ": "ZZ", "RZX": "ZX"}
    if g in one:
        return [([(1.0, W(one[g]))], a[0])]
    if g == "PAULI":
        return [([(1.0, W(o["pauli"]))], a[0])]
    if g == "EXP":
        return [([(c, W(s)) for c, s in o["terms"]], a[0])]
    if g == "P":
        return [([(1.0, W("Z")), (-1.0, ())], a[0])]
    if g == "Rot":
        return [([(1.0, W("Z"))], a[0]), ([(1.0, W("Y"))], a[1]), ([(1.0, W("Z"))], a[2])]
    if g == "U3":
        return [([(1.0, W("Z"))], a[2]), ([(1.0, W("Y"))], a[0]), ([(1.0, W("Z"))], a[1]), ([(-1.0, ())], a[1] + a[2])]
    if g == "U2":
        return [([(1.0, W("Z"))], a[1]), ([(1.0, W("Y"))], math.pi / 2), ([(1.0, W("Z"))], a[0]), ([(-1.0, ())], a[0] + a[1])]
    if g == "CRot":
        c = lambda k, x: [([(0.5, W("I" + k)), (-0.5, W("Z" + k))], x)]
        return c("Z", a[0]) + c("Y", a[1]) + c("Z", a[2])
    if g == "G2":
        return [([(v / 8, W(p)) for p, v in DOUBLE], a[0])]
    if g == "XY":
        return [([(-0.5, W("XX")), (-0.5, W("YY"))], a[0])]
    if g == "G1":
        return [([(-0.5, W("XY")), (0.5, W("YX"))], a[0])]
    if g in ("CRX", "CRY", "CRZ"):
        return [([(0.5, W("I" + g[2])), (-0.5, W("Z" + g[2]))], a[0])]
    if g == "CP":
        return [([(0.5, W("ZI")), (0.5, W("IZ")), (-0.5, W("ZZ")), (-0.5, ())], a[0])]
    raise TraceError(f"The recorder cannot add controls to the gate {g}.")


def control(o, wires, values=None):
    """Return the controlled form of one recorded gate (a list in time order)."""
    wires = list(wires)
    values = [int(bool(v)) for v in (values if values is not None else [1] * len(wires))]
    if len(values) != len(wires):
        raise TraceError("The number of control values is not equal to the number of control wires.")
    g = o["g"]
    if not wires:
        return [o]
    if g == "GP":                                     # a controlled phase exp(-i a) is a phase gate on the control wires
        flip = [op("X", [w]) for w, v in zip(wires, values) if not v]
        return flip + control(op("P", wires[-1:], Sym(o["a"][0]) * -1.0 if isinstance(o["a"][0], list) else -o["a"][0]), wires[:-1]) + flip
    if g == "MAT" or g in FIXED:
        if all(values) and g in _CTRL:
            out = dict(o, g=_CTRL[g], w=[wires[-1]] + o["w"])
            return control(out, wires[:-1])
        return matrix_gate(controlled_matrix(gate_matrix(o), len(wires), values), wires + o["w"], "c" + o.get("label", g))
    if len(wires) == 1 and values == [1] and g in ("RX", "RY", "RZ", "P", "Rot"):
        return [dict(o, g={"RX": "CRX", "RY": "CRY", "RZ": "CRZ", "P": "CP", "Rot": "CRot"}[g], w=wires + o["w"])]
    out = []
    for terms, angle in _exact(o):
        new = []
        for pick in itertools.product([0, 1], repeat=len(wires)):
            c = 0.5 ** len(wires)
            for bit, v in zip(pick, values):
                c *= (-1 if v else 1) if bit else 1
            z = [(w, "Z") for w, b in zip(wires, pick) if b]
            new += [(c * a, word(dict(list(t) + z))) for a, t in terms]
        out += exp_gate(new, angle, label="c" + o.get("label", g))
    return out


# ------------------------------------------------------------------------------------------------ a stand-in for other packages
class Dummy:
    """An object that accepts each call.  It replaces plots, training data and other parts that do not change the circuit."""

    def __init__(self, *a, **k): pass
    def __getattr__(self, name):
        if name.startswith("__") and name.endswith("__"):
            raise AttributeError(name)
        return Dummy()
    def __call__(self, *a, **k):
        if len(a) == 1 and callable(a[0]) and not k and not isinstance(a[0], Dummy):
            return a[0]                               # a decorator returns the function
        return Dummy()
    def __getitem__(self, i): return Dummy()
    def __setitem__(self, i, v): pass
    def __iter__(self): return iter(())
    def __len__(self): return 0
    def __float__(self): return 0.0
    def __int__(self): return 0
    def __index__(self): return 0
    def __bool__(self): return False
    def __enter__(self): return self
    def __exit__(self, *a): return False
    def __format__(self, spec): return format(0.0, spec) if spec else "0"
    def __repr__(self): return "0"
    def _b(self, *a): return Dummy()
    __add__ = __radd__ = __sub__ = __rsub__ = __mul__ = __rmul__ = __truediv__ = __rtruediv__ = __pow__ = __neg__ = _b
    __matmul__ = __rmatmul__ = _b
    def __lt__(self, o): return False
    __gt__ = __le__ = __ge__ = __lt__
    def __mro_entries__(self, bases): return (DummyBase,)


class DummyBase:
    """The base class for user classes that inherit from a package that is not available."""

    def __init__(self, *a, **k): pass
    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        return Dummy()
    def __call__(self, *a, **k): return self.forward(*a, **k) if hasattr(type(self), "forward") else Dummy()
