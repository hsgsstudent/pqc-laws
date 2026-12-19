"""A recorder with the names of Qiskit.  It records the gates of each QuantumCircuit.  It does not simulate."""
import sys
import re
import copy as _copy
import math
import types
import itertools
import numpy as np
from trace_core import (TraceError, Sym, Dummy, phase, PauliSum, word, decompose, op, pauli_rot, exp_gate, matrix_gate, inverse, control, expr,
                        is_number, substitute, variables, e_mul)

CIRCUITS = []                 # all circuits in the order of creation
RUNS = []                     # (circuit, observable) pairs that the code gives to an estimator
NOTES = []


def note(t):
    if t not in NOTES:
        NOTES.append(t)


# ------------------------------------------------------------------------------------------------ parameters
def Parameter(name, *a, **k): return Sym(["p", str(name)])


class ParameterVector:
    def __init__(self, name, length=0):
        self._name, self.params = name, [Sym(["p", f"{name}[{i}]"]) for i in range(int(length))]
    name = property(lambda self: self._name)
    def __getitem__(self, i): return self.params[i]
    def __iter__(self): return iter(self.params)
    def __len__(self): return len(self.params)
    def index(self, v): return self.params.index(v)
    def resize(self, n): self.params = ParameterVector(self._name, n).params
    def __array__(self, *a, **k):
        out = np.empty(len(self.params), dtype=object)
        out[:] = self.params
        return out


def natural(name): return [int(x) if x.isdigit() else x for x in re.split(r"(\d+)", name)]


class ParameterView(list):
    """The parameters of a circuit, in the sequence of Qiskit (sorted by name)."""
    data = property(lambda self: list(self))


# ------------------------------------------------------------------------------------------------ registers
class Bit:
    def __init__(self, reg=None, index=None): self._register, self._index = reg, index
Qubit, Clbit = type("Qubit", (Bit,), {}), type("Clbit", (Bit,), {})


class Register:
    bit = Bit
    def __init__(self, size=1, name=None, bits=None):
        self.name = name or "r"
        self._bits = list(bits) if bits else [self.bit(self, i) for i in range(int(size))]
    size = property(lambda self: len(self._bits))
    def __len__(self): return len(self._bits)
    def __getitem__(self, i): return [self._bits[k] for k in i] if isinstance(i, (list, tuple, range)) else self._bits[i]
    def __iter__(self): return iter(self._bits)
class QuantumRegister(Register): bit = Qubit
class AncillaRegister(QuantumRegister): pass
class ClassicalRegister(Register): bit = Clbit


# ------------------------------------------------------------------------------------------------ gates
class Gate:
    """A gate that the code can append.  make(qubits) returns the recorded gates."""
    def __init__(self, name="gate", num_qubits=1, params=(), make=None, label=None, **k):
        self.name, self.num_qubits, self.params, self._make, self.label = name, num_qubits, list(params), make, label
        self.num_clbits = 0
    def make(self, q):
        if self._make is None:
            raise TraceError(f"The gate {self.name} has no definition.")
        return self._make(list(q))
    def inverse(self, annotated=False):
        return Gate(self.name + "_dg", self.num_qubits, self.params, lambda q: [h for g in reversed(self.make(q)) for h in inverse(g)])
    def control(self, num_ctrl_qubits=1, label=None, ctrl_state=None, annotated=None):
        k = num_ctrl_qubits
        if isinstance(ctrl_state, str):
            ctrl_state = int(ctrl_state, 2)
        v = [1] * k if ctrl_state is None else [(ctrl_state >> i) & 1 for i in range(k)]
        return Gate("c" + self.name, self.num_qubits + k, self.params, lambda q: [h for g in self.make(q[k:]) for h in control(g, q[:k], v)])
    def power(self, k, annotated=False): return self.repeat(k)
    def repeat(self, k): return Gate(f"{self.name}^{k}", self.num_qubits, self.params, lambda q: self.make(q) * int(k))
    def to_mutable(self): return self
    def copy(self, name=None): return self


def _simple(js): return lambda q, *a: [op(js, q, *a)]


def _r(q, theta, phi): return [op("RZ", q, expr_neg(phi)), op("RX", q, theta), op("RZ", q, phi)]
def expr_neg(x): return -x


def _xx(sign):
    """XXPlusYYGate (sign = +1) and XXMinusYYGate (sign = -1)."""
    def f(q, theta, beta=0):
        a = [(0.5, word({q[0]: "X", q[1]: "X"})), (0.5 * sign, word({q[0]: "Y", q[1]: "Y"}))]
        z = q[0] if sign > 0 else q[1]
        if is_number(beta) and beta == 0:
            return exp_gate(a, theta)
        return [op("RZ", [z], beta * (1.0 if sign > 0 else -1.0))] + exp_gate(a, theta) + [op("RZ", [z], beta * (-1.0 if sign > 0 else 1.0))]
    return f


def _mat(M, label): return lambda q: matrix_gate(M, q, label)


_sx = np.array([[1 + 1j, 1 - 1j], [1 - 1j, 1 + 1j]]) / 2
# name: (number of qubits, number of angles, function)
TABLE = {
    "h": (1, 0, _simple("H")), "x": (1, 0, _simple("X")), "y": (1, 0, _simple("Y")), "z": (1, 0, _simple("Z")), "s": (1, 0, _simple("S")),
    "sdg": (1, 0, _simple("Sdg")), "t": (1, 0, _simple("T")), "tdg": (1, 0, _simple("Tdg")), "sx": (1, 0, _simple("SX")), "sxdg": (1, 0, _simple("SXdg")),
    "id": (1, 0, lambda q: []), "rx": (1, 1, _simple("RX")), "ry": (1, 1, _simple("RY")), "rz": (1, 1, _simple("RZ")), "p": (1, 1, _simple("P")),
    "u1": (1, 1, _simple("P")), "u2": (1, 2, _simple("U2")), "u": (1, 3, _simple("U3")), "u3": (1, 3, _simple("U3")), "r": (1, 2, _r),
    "cx": (2, 0, _simple("CNOT")), "cnot": (2, 0, _simple("CNOT")), "cy": (2, 0, _simple("CY")), "cz": (2, 0, _simple("CZ")), "ch": (2, 0, _simple("CH")),
    "cs": (2, 0, _mat(np.diag([1, 1, 1, 1j]), "CS")), "csdg": (2, 0, _mat(np.diag([1, 1, 1, -1j]), "CS†")),
    "csx": (2, 0, _mat(np.block([[np.eye(2), np.zeros((2, 2))], [np.zeros((2, 2)), _sx]]), "C√X")),
    "dcx": (2, 0, lambda q: [op("CNOT", q), op("CNOT", q[::-1])]),
    "swap": (2, 0, _simple("SWAP")), "iswap": (2, 0, _simple("ISWAP")), "ecr": (2, 0, _simple("ECR")),
    "rxx": (2, 1, _simple("RXX")), "ryy": (2, 1, _simple("RYY")), "rzz": (2, 1, _simple("RZZ")), "rzx": (2, 1, _simple("RZX")),
    "cp": (2, 1, _simple("CP")), "cu1": (2, 1, _simple("CP")), "crx": (2, 1, _simple("CRX")), "cry": (2, 1, _simple("CRY")), "crz": (2, 1, _simple("CRZ")),
    "cu": (2, 4, _simple("CU")), "cu3": (2, 3, lambda q, a, b, c: [op("CU", q, a, b, c, 0.0)]),
    "ccx": (3, 0, _simple("CCX")), "toffoli": (3, 0, _simple("CCX")), "ccz": (3, 0, _simple("CCZ")), "cswap": (3, 0, _simple("CSWAP")), "fredkin": (3, 0, _simple("CSWAP")),
}


def make_gate(name, *params):
    n, k, f = TABLE[name]
    if len(params) != k:
        raise TraceError(f"The gate {name} must have {k} angles.")
    return Gate(name, n, params, lambda q: f(q, *params))


def _gate_class(name): return lambda *params, label=None, **k: make_gate(name, *params, *[k[x] for x in ("theta", "phi", "lam", "beta", "gamma") if x in k])


def UnitaryGate(data, label=None, **k):
    M = np.asarray(getattr(data, "data", data), dtype=complex)
    n = int(round(math.log2(len(M))))
    return Gate("unitary", n, [], lambda q: matrix_gate(M, q[::-1], label or "U"))      # Qiskit: the first qubit is the least significant bit


def PauliEvolutionGate(operator, time=1.0, label=None, synthesis=None):
    ops_ = operator if isinstance(operator, (list, tuple)) else [operator]
    terms = [t for o in ops_ for t in as_operator(o).items()]
    n = max(as_operator(o).num_qubits for o in ops_)
    reps = getattr(synthesis, "reps", 1) if synthesis is not None and not isinstance(synthesis, Dummy) else 1

    def make(q):
        out = []
        for _ in range(reps):
            for c, w in terms:
                out += pauli_rot(word({q[i]: p for i, p in w}), time * (2.0 * c / reps))
        return out
    return Gate("PauliEvolution", n, [time], make)


# ------------------------------------------------------------------------------------------------ circuits
class Instruction:
    def __init__(self, gates, qubits, name): self.gates, self.qubits, self.name = gates, qubits, name
    operation = property(lambda self: types.SimpleNamespace(name=self.name, params=[p for g in self.gates for p in g["a"]], num_qubits=len(self.qubits)))


class QuantumCircuit:
    def __init__(self, *regs, name=None, global_phase=0, metadata=None, **k):
        self.name, self.qregs, self.cregs, self.data, self.measured, self.metadata = name or f"circuit-{len(CIRCUITS)}", [], [], [], None, metadata
        self.global_phase = global_phase
        self.qubits, self.clbits = [], []
        ints = [r for r in regs if is_number(r)]
        if ints:
            self.add_register(QuantumRegister(int(ints[0]), "q"))
            if len(ints) > 1:
                self.add_register(ClassicalRegister(int(ints[1]), "c"))
        for r in regs:
            if not is_number(r):
                self.add_register(r)
        CIRCUITS.append(self)

    def add_register(self, *regs):
        for r in regs:
            if isinstance(r, (list, tuple)):
                r = QuantumRegister(bits=r) if not r or isinstance(r[0], Qubit) else ClassicalRegister(bits=r)
            (self.cregs if isinstance(r, ClassicalRegister) else self.qregs).append(r)
            (self.clbits if isinstance(r, ClassicalRegister) else self.qubits).extend(r)

    num_qubits = width = property(lambda self: len(self.qubits))
    num_clbits = property(lambda self: len(self.clbits))
    layout = None

    def _q(self, q):
        """Return a list of qubit indices."""
        if isinstance(q, Qubit):
            for i, b in enumerate(self.qubits):
                if b is q:
                    return [i]
            raise TraceError("A gate uses a qubit that is not in the circuit.")
        if isinstance(q, slice):
            return list(range(len(self.qubits)))[q]
        if hasattr(q, "__iter__"):
            return [i for x in q for i in self._q(x)]
        q = int(q)
        if not -len(self.qubits) <= q < len(self.qubits):
            raise TraceError(f"A gate uses the qubit {q}, but the circuit has {len(self.qubits)} qubits.")
        return [q % len(self.qubits)]

    def _add(self, gates, q, name):
        if len(set(q)) != len(q):
            raise TraceError(f"The gate {name} has the same qubit more than one time.")
        self.data.append(Instruction(gates, q, name))
        return self

    def _call(self, name, params, qargs):
        n, _, f = TABLE[name]
        groups = [self._q(q) for q in qargs]
        if len(groups) != n:
            raise TraceError(f"The gate {name} must have {n} qubits.")
        m = max(len(g) for g in groups)
        for i in range(m):
            q = [g[i] if len(g) > 1 else g[0] for g in groups]
            self._add(f(q, *params), q, name)
        return self

    def append(self, instruction, qargs=None, cargs=None, copy=True):
        if isinstance(instruction, QuantumCircuit):
            instruction = instruction.to_gate()
        if isinstance(instruction, Dummy):
            raise TraceError("The code appends a gate that the recorder does not know.")
        if not isinstance(instruction, Gate):
            raise TraceError(f"The recorder cannot append an object of the type {type(instruction).__name__}.")
        groups = [self._q(q) for q in (qargs if qargs is not None else range(instruction.num_qubits))]
        if len(groups) == 1 and len(groups[0]) == instruction.num_qubits:
            groups = [[x] for x in groups[0]]
        if len(groups) != instruction.num_qubits:
            raise TraceError(f"The gate {instruction.name} must have {instruction.num_qubits} qubits.")
        for i in range(max(len(g) for g in groups)):
            q = [g[i] if len(g) > 1 else g[0] for g in groups]
            self._add(instruction.make(q), q, instruction.name)
        return self

    def compose(self, other, qubits=None, clbits=None, front=False, inplace=False, wrap=False, **k):
        out = self if inplace else self.copy()
        if isinstance(other, Gate):
            other = other.definition if hasattr(other, "definition") else _gate_circuit(other)
        q = self._q(qubits) if qubits is not None else list(range(other.num_qubits))
        if len(q) < other.num_qubits:
            raise TraceError("compose has fewer qubits than the circuit that it adds.")
        new = [Instruction([dict(g, w=[q[i] for i in g["w"]]) for g in d.gates], [q[i] for i in d.qubits], d.name) for d in other.data]
        out.data = new + out.data if front else out.data + new
        if other.measured and not out.measured:
            out.measured = [q[i] for i in other.measured]
        return None if inplace else out

    def __and__(self, o): return self.compose(o)
    def __iand__(self, o): self.compose(o, inplace=True); return self

    def tensor(self, other, inplace=False):
        out = QuantumCircuit(self.num_qubits + other.num_qubits)
        out.compose(other, range(other.num_qubits), inplace=True)
        out.compose(self, range(other.num_qubits, out.num_qubits), inplace=True)
        return out

    def copy(self, name=None):
        out = _copy.copy(self)
        out.data, out.qubits, out.clbits, out.qregs, out.cregs = list(self.data), list(self.qubits), list(self.clbits), list(self.qregs), list(self.cregs)
        CIRCUITS.append(out)
        return out
    def copy_empty_like(self, name=None): out = self.copy(); out.data = []; return out

    def inverse(self, annotated=False):
        out = self.copy_empty_like()
        out.data = [Instruction([h for g in reversed(d.gates) for h in inverse(g)], d.qubits, d.name + "_dg") for d in reversed(self.data)]
        return out
    def repeat(self, k): out = self.copy(); out.data = self.data * int(k); return out
    power = repeat
    def reverse_ops(self): out = self.copy(); out.data = self.data[::-1]; return out

    def to_gate(self, parameter_map=None, label=None):
        data, a = list(self.data), self.global_phase
        first = [] if is_number(a) and a == 0 else phase(a * -1.0)
        return Gate(self.name, self.num_qubits, [], lambda q: first + [dict(g, w=[q[i] for i in g["w"]]) for d in data for g in d.gates], label)
    def to_instruction(self, *a, **k): return self.to_gate()
    def control(self, num_ctrl_qubits=1, label=None, ctrl_state=None, annotated=False):
        g = self.to_gate().control(num_ctrl_qubits, ctrl_state=ctrl_state)
        return _gate_circuit(g)
    def decompose(self, *a, **k): return self

    def _vars(self):
        out = []
        for d in self.data:
            for g in d.gates:
                for e in g["a"]:
                    variables(e, out)
        return out
    @property
    def parameters(self): return ParameterView([Sym([k, n]) for k, n in sorted(self._vars(), key=lambda t: natural(t[1]))])
    num_parameters = property(lambda self: len(self._vars()))
    ordered_parameters = property(lambda self: list(self.parameters))

    def assign_parameters(self, parameters, inplace=False, flat_input=False, strict=True):
        table = {}
        if isinstance(parameters, dict):
            for k, v in parameters.items():
                if isinstance(k, ParameterVector):
                    table.update({p.name: expr(x) for p, x in zip(k, v)})
                else:
                    table[k if isinstance(k, str) else k.name] = expr(v)
        else:
            values = list(parameters)
            if len(values) == 1 and hasattr(values[0], "__len__") and not isinstance(values[0], Sym):
                values = list(values[0])
            table = {p.name: expr(x) for p, x in zip(self.parameters, values)}
        if table and all(is_number(v) for v in table.values()):
            note("The code gives numbers to the parameters. The page uses the circuit with symbols.")
            BOUND.append(self)
            return None if inplace else _bound_copy(self)
        out = self if inplace else self.copy()
        out.data = [Instruction([dict(g, a=[substitute(e, table) for e in g["a"]]) for g in d.gates], d.qubits, d.name) for d in self.data]
        return None if inplace else out
    bind_parameters = assign_parameters

    # measurements and other methods
    def measure(self, q, c=None): self.measured = list(dict.fromkeys((self.measured or []) + self._q(q))); return self
    def measure_all(self, inplace=True, add_bits=True):
        out = self if inplace else self.copy()
        out.measured = list(range(self.num_qubits))
        return None if inplace else out
    measure_active = measure_all
    def remove_final_measurements(self, inplace=True):
        out = self if inplace else self.copy()
        out.measured = None
        return None if inplace else out
    def barrier(self, *a, **k): return self
    def delay(self, *a, **k): return self
    def reset(self, q):
        if self.data:
            raise TraceError("The circuit has a reset. The method applies only to unitary circuits.")
        return self
    def initialize(self, *a, **k): note("The circuit prepares an input state. The page replaces it with the input that you select."); return self
    prepare_state = initialize
    def draw(self, *a, **k): return f"<circuit {self.name}>"
    def depth(self, *a, **k): return len(self.data)
    def size(self, *a, **k): return len(self.data)
    def count_ops(self):
        out = {}
        for d in self.data:
            out[d.name] = out.get(d.name, 0) + 1
        return out
    def num_nonlocal_gates(self): return sum(len(d.qubits) > 1 for d in self.data)
    def __len__(self): return len(self.data)
    def __iter__(self): return iter(self.data)
    def __getitem__(self, i): return self.data[i]
    def unitary(self, U, qubits, label=None): return self.append(UnitaryGate(U, label), [[i] for i in self._q(qubits)])
    def pauli(self, s, qubits):
        for c, q in zip(reversed(s), self._q(qubits)):
            if c != "I":
                self._call(c.lower(), (), [q])
        return self
    def mcx(self, control_qubits, target_qubit, *a, **k): return self._multi("X", control_qubits, target_qubit)
    mct = mcx
    def mcp(self, lam, control_qubits, target_qubit, **k): return self._multi("P", control_qubits, target_qubit, lam)
    def mcrx(self, theta, c, t, *a, **k): return self._multi("RX", c, t, theta)
    def mcry(self, theta, c, t, *a, **k): return self._multi("RY", c, t, theta)
    def mcrz(self, theta, c, t, *a, **k): return self._multi("RZ", c, t, theta)
    def _multi(self, g, c, t, *a):
        c, t = self._q(c), self._q(t)
        return self._add(control(op(g, t, *a), c), c + t, "mc" + g.lower())
    def if_test(self, *a, **k): raise TraceError("The circuit has a classical condition. The method applies only to unitary circuits.")
    while_loop = for_loop = switch = if_else = if_test

    def __getattr__(self, name):
        if name in TABLE:
            n, k, _ = TABLE[name]

            def call(*a, **kw):
                kw = {x: v for x, v in kw.items() if x not in ("label", "ctrl_state")}
                a = list(a) + [kw[x] for x in ("theta", "phi", "lam", "gamma") if x in kw]
                a += [kw[x] for x in ("qubit", "control_qubit", "control_qubit1", "control_qubit2", "qubit1", "qubit2", "target_qubit", "target_qubit1", "target_qubit2") if x in kw]
                return self._call(name, a[:k], a[k:])
            return call
        raise AttributeError(f"QuantumCircuit has no method {name} in this recorder.")

    def __deepcopy__(self, memo): return self.copy()


BOUND = []


def _bound_copy(qc):
    out = qc.copy()
    out._bound_from = qc
    return out


def _gate_circuit(g):
    out = QuantumCircuit(g.num_qubits)
    return out.append(g, range(g.num_qubits))


# ------------------------------------------------------------------------------------------------ Pauli operators
class Operator_:
    """A linear combination of Pauli strings.  t = {((qubit, letter), ...): coefficient}."""
    def __init__(self, t, n): self.t, self.num_qubits = t, n
    def items(self): return PauliSum(self.t).real_terms()
    def _new(self, p, n=None): return SparsePauliOp._make(p.t, n or self.num_qubits)
    def __add__(self, o): return self if is_number(o) and o == 0 else self._new(PauliSum(self.t) + PauliSum(as_operator(o).t), max(self.num_qubits, as_operator(o).num_qubits))
    __radd__ = __add__
    def __mul__(self, c): return self._new(PauliSum(self.t).scale(c))
    __rmul__ = __mul__
    def __truediv__(self, c): return self * (1 / c)
    def __neg__(self): return self * -1.0
    def __sub__(self, o): return self + as_operator(o) * -1.0
    def __matmul__(self, o): return self._new(PauliSum(self.t) @ PauliSum(as_operator(o).t))
    compose = dot = __matmul__
    def __xor__(self, o): return self.tensor(o)
    def tensor(self, o):
        o = as_operator(o)
        m = o.num_qubits
        a = {tuple((q + m, c) for q, c in w): v for w, v in self.t.items()}
        return self._new(PauliSum(a) @ PauliSum(o.t), self.num_qubits + m)
    def expand(self, o): return as_operator(o).tensor(self)
    def simplify(self, *a, **k): return self._new(PauliSum({w: c for w, c in self.t.items() if abs(c) > 1e-12}))
    chop = simplify
    def apply_layout(self, *a, **k): return self
    def to_list(self): return [("".join(dict(w).get(q, "I") for q in reversed(range(self.num_qubits))), c) for w, c in self.t.items()]
    coeffs = property(lambda self: np.array(list(self.t.values())))
    paulis = property(lambda self: [Pauli(s) for s, _ in self.to_list()])
    size = property(lambda self: len(self.t))
    def __len__(self): return len(self.t)
    def __iter__(self): return iter([SparsePauliOp._make({w: c}, self.num_qubits) for w, c in self.t.items()])
    def to_label(self): return self.to_list()[0][0]
    def __repr__(self): return f"SparsePauliOp({self.to_list()})"


def _label(s):
    m = re.fullmatch(r"([+-]?)([IXYZ]+)", s)
    if not m:
        raise TraceError(f'"{s}" is not a Pauli label.')
    s = m[2]
    return word({i: c for i, c in enumerate(reversed(s))}), (-1.0 if m[1] == "-" else 1.0), len(s)


class SparsePauliOp(Operator_):
    def __init__(self, data, coeffs=None, **k):
        if isinstance(data, Operator_):
            super().__init__({w: c * (1.0 if coeffs is None else np.ravel(coeffs)[0]) for w, c in data.t.items()}, data.num_qubits)
            return
        data = [data] if isinstance(data, (str, Operator_)) else list(data)
        coeffs = [1.0] * len(data) if coeffs is None else list(np.ravel(np.array(coeffs, dtype=object)))
        t, n = PauliSum(), 0
        for d, c in zip(data, coeffs):
            if isinstance(d, Operator_):
                t, n = t + PauliSum(d.t).scale(c), d.num_qubits
            else:
                w, s, n = _label(d)
                t = t + PauliSum({w: s * c})
        super().__init__(t.t, n)
    @classmethod
    def _make(cls, t, n): out = cls.__new__(cls); Operator_.__init__(out, t, n); return out
    @classmethod
    def from_list(cls, items, num_qubits=None, **k): return cls([a for a, _ in items], [c for _, c in items])
    @classmethod
    def from_sparse_list(cls, items, num_qubits, **k):
        t = PauliSum()
        for s, idx, c in items:
            t = t + PauliSum({word(dict(zip(idx, s))): c})
        return cls._make(t.t, num_qubits)
    @classmethod
    def from_operator(cls, M, **k):
        M = np.asarray(getattr(M, "data", M))
        n = int(round(math.log2(len(M))))
        return cls._make(decompose(M, list(reversed(range(n)))).t, n)


class Pauli(Operator_):
    def __init__(self, label):
        if isinstance(label, Operator_):
            super().__init__(dict(label.t), label.num_qubits); return
        w, s, n = _label(label)
        super().__init__({w: s}, n)


class Operator(Operator_):
    """A matrix operator.  For a circuit it keeps the circuit, and it is not an observable."""
    def __init__(self, data, *a, **k):
        self.data = None
        if isinstance(data, Operator_):
            super().__init__(dict(data.t), data.num_qubits)
        elif isinstance(data, (QuantumCircuit, Gate)):
            super().__init__({}, data.num_qubits)
        else:
            self.data = np.asarray(data, dtype=complex)
            n = int(round(math.log2(len(self.data))))
            herm = np.abs(self.data - self.data.conj().T).max() < 1e-9
            super().__init__(decompose(self.data, list(reversed(range(n)))).t if herm and n <= 6 else {}, n)


def as_operator(o):
    if isinstance(o, Operator_):
        return o
    if isinstance(o, str):
        return Pauli(o)
    if isinstance(o, np.ndarray):
        return Operator(o)
    if isinstance(o, dict):
        return SparsePauliOp(list(o), list(o.values()))
    raise TraceError(f"The recorder cannot use the type {type(o).__name__} as an observable.")


# ------------------------------------------------------------------------------------------------ circuit library
def entangler_map(kind, k, n, rep=0):
    """The qubit groups of an entanglement layer, with the conventions of Qiskit."""
    if callable(kind):
        kind = kind(rep)
    if not isinstance(kind, str):
        kind = list(kind)
        if kind and isinstance(kind[0], str):
            return entangler_map(kind[rep % len(kind)], k, n, rep)
        if kind and hasattr(kind[0], "__len__") and kind[0] and hasattr(kind[0][0], "__len__"):
            return [tuple(x) for x in kind[rep % len(kind)]]
        return [tuple(x) for x in kind]
    if k > n:
        return []
    if k == 1:
        return [(i,) for i in range(n)]
    linear = [tuple(range(i, i + k)) for i in range(n - k + 1)]
    if kind == "full":
        return list(itertools.combinations(range(n), k))
    if kind == "linear":
        return linear
    if kind == "reverse_linear":
        return linear[::-1]
    if kind == "pairwise":
        if k != 2:
            raise TraceError("The entanglement 'pairwise' is for two-qubit gates.")
        return linear[::2] + linear[1::2]
    circular = ([tuple(range(n - k + 1, n)) + (0,)] if n > k else []) + linear
    if kind == "circular":
        return circular
    if kind == "sca":
        s = rep % len(circular)
        out = circular[-s:] + circular[:-s] if s else circular
        return [x[::-1] for x in out] if rep % 2 else out
    raise TraceError(f'The recorder does not know the entanglement "{kind}".')


def _blocks(b):
    """Return a list of (number of qubits, number of angles, function(qubits, angles))."""
    if b is None:
        return []
    out = []
    for x in (b if isinstance(b, (list, tuple)) else [b]):
        if isinstance(x, type) or callable(x) and not isinstance(x, (Gate, QuantumCircuit)):
            try:
                x = x()
            except TypeError:
                x = next(n for n, c in LIBRARY_GATES.items() if c is x)
        if isinstance(x, str):
            n, k, f = TABLE[x]
            out.append((n, k, (lambda f: lambda q, a: f(list(q), *a))(f)))
        else:
            g = x.to_gate() if isinstance(x, QuantumCircuit) else x
            free = []
            for e in (e for h in g.make(list(range(g.num_qubits))) for e in h["a"]):
                variables(e, free)
            free.sort(key=lambda t: natural(t[1]))
            def make(q, a, g=g, free=free):
                table = {nm: expr(v) for (_, nm), v in zip(free, a)}
                return [dict(h, a=[substitute(e, table) for e in h["a"]]) for h in g.make(list(q))]
            out.append((g.num_qubits, len(free), make))
    return out


def n_local(num_qubits, rotation_blocks=None, entanglement_blocks=None, entanglement="full", reps=3, insert_barriers=False, parameter_prefix="θ",
            overwrite_block_parameters=True, skip_final_rotation_layer=False, skip_unentangled_qubits=False, name="nlocal", flatten=None, **k):
    n = int(num_qubits)
    rot, ent = _blocks(rotation_blocks), _blocks(entanglement_blocks)
    names = iter(itertools.count())
    qc = QuantumCircuit(n, name=name)
    take = lambda m: [Sym(["p", f"{parameter_prefix}[{next(names)}]"]) for _ in range(m)]

    def rotation(used):
        for m, a, f in rot:
            for i in range(n // m):
                q = list(range(i * m, i * m + m))
                if not skip_unentangled_qubits or set(q) & used:
                    qc._add(f(q, take(a)), q, "rotation")
    used = {x for r in range(reps) for m, _, _ in ent for g in entangler_map(entanglement, m, n, r) for x in g}
    for r in range(reps):
        rotation(used)
        for m, a, f in ent:
            for q in entangler_map(entanglement, m, n, r):
                qc._add(f(q, take(a)), list(q), "entangler")
    if not skip_final_rotation_layer:
        rotation(used)
    return qc


def TwoLocal(num_qubits=None, rotation_blocks=None, entanglement_blocks=None, entanglement="full", reps=3, skip_unentangled_qubits=False,
             skip_final_rotation_layer=False, parameter_prefix="θ", insert_barriers=False, **k):
    return n_local(num_qubits, rotation_blocks, entanglement_blocks, entanglement, reps, insert_barriers, parameter_prefix,
                   skip_final_rotation_layer=skip_final_rotation_layer, skip_unentangled_qubits=skip_unentangled_qubits, name="TwoLocal")


def NLocal(num_qubits=None, rotation_blocks=None, entanglement_blocks=None, entanglement="full", reps=1, **k):
    return n_local(num_qubits, rotation_blocks, entanglement_blocks, entanglement, reps, **{x: v for x, v in k.items() if x in ("parameter_prefix", "skip_final_rotation_layer", "skip_unentangled_qubits")})


def real_amplitudes(num_qubits, entanglement="reverse_linear", reps=3, skip_unentangled_qubits=False, skip_final_rotation_layer=False, parameter_prefix="θ", **k):
    return n_local(num_qubits, ["ry"], ["cx"], entanglement, reps, parameter_prefix=parameter_prefix, skip_final_rotation_layer=skip_final_rotation_layer,
                   skip_unentangled_qubits=skip_unentangled_qubits, name="RealAmplitudes")


def efficient_su2(num_qubits, su2_gates=None, entanglement="reverse_linear", reps=3, skip_unentangled_qubits=False, skip_final_rotation_layer=False, parameter_prefix="θ", **k):
    return n_local(num_qubits, su2_gates or ["ry", "rz"], ["cx"], entanglement, reps, parameter_prefix=parameter_prefix, skip_final_rotation_layer=skip_final_rotation_layer,
                   skip_unentangled_qubits=skip_unentangled_qubits, name="EfficientSU2")


def pauli_feature_map(feature_dimension, reps=2, entanglement="full", alpha=2.0, paulis=None, data_map_func=None, parameter_prefix="x", insert_barriers=False, name="PauliFeatureMap", **k):
    n, paulis = int(feature_dimension), paulis or ["Z", "ZZ"]
    x = [Sym(["d", f"{parameter_prefix}[{i}]"]) for i in range(n)]

    def phi(v):
        if data_map_func is not None:
            a = np.empty(len(v), dtype=object)
            a[:] = v
            return data_map_func(a)
        if len(v) == 1:
            return v[0]
        out = math.pi - v[0]
        for y in v[1:]:
            out = out * (math.pi - y)
        return out
    qc = QuantumCircuit(n, name=name)
    for r in range(reps):
        for i in range(n):
            qc.h(i)
        for s in paulis:
            for q in entangler_map(entanglement, len(s), n, r):
                w = word({a: c for a, c in zip(q, reversed(s))})
                if w:
                    angle = phi([x[a] for a in q]) * float(alpha)
                    qc._add([op("P", [w[0][0]], angle)] if len(w) == 1 and w[0][1] == "Z" else pauli_rot(w, angle), list(q), "feature")
    return qc


def z_feature_map(feature_dimension, reps=2, entanglement="full", alpha=2.0, data_map_func=None, parameter_prefix="x", **k):
    return pauli_feature_map(feature_dimension, reps, entanglement, alpha, ["Z"], data_map_func, parameter_prefix, name="ZFeatureMap")


def zz_feature_map(feature_dimension, reps=2, entanglement="full", alpha=2.0, data_map_func=None, parameter_prefix="x", **k):
    return pauli_feature_map(feature_dimension, reps, entanglement, alpha, ["Z", "ZZ"], data_map_func, parameter_prefix, name="ZZFeatureMap")


def qaoa_ansatz(cost_operator=None, reps=1, initial_state=None, mixer_operator=None, name="QAOA", **k):
    H = as_operator(cost_operator)
    n = H.num_qubits
    qc = QuantumCircuit(n, name=name)
    if initial_state is None:
        qc.h(range(n))
    elif isinstance(initial_state, QuantumCircuit):
        qc.compose(initial_state, inplace=True)
    for r in range(reps):
        qc.append(PauliEvolutionGate(H, Sym(["p", f"γ[{r}]"])), range(n))
        if mixer_operator is None:
            for q in range(n):
                qc.rx(2.0 * Sym(["p", f"β[{r}]"]), q)
        elif isinstance(mixer_operator, QuantumCircuit):
            raise TraceError("The recorder knows QAOA mixers only as operators.")
        else:
            qc.append(PauliEvolutionGate(mixer_operator, Sym(["p", f"β[{r}]"])), range(n))
    return qc


def QFT(num_qubits=None, approximation_degree=0, do_swaps=True, inverse=False, **k):
    qc = QuantumCircuit(num_qubits, name="QFT")
    for j in reversed(range(num_qubits)):
        qc.h(j)
        for i in reversed(range(max(0, j - (num_qubits - 1) + approximation_degree if approximation_degree else 0), j)):
            qc.cp(math.pi / 2 ** (j - i), i, j)
    if do_swaps:
        for i in range(num_qubits // 2):
            qc.swap(i, num_qubits - 1 - i)
    return qc.inverse() if inverse else qc


LIBRARY_GATES = {}


# ------------------------------------------------------------------------------------------------ primitives
class _Estimator:
    def __init__(self, *a, **k): pass
    def run(self, circuits, observables=None, *a, **k):
        if observables is not None:
            pairs = zip(circuits if isinstance(circuits, (list, tuple)) else [circuits], observables if isinstance(observables, (list, tuple)) else [observables])
        else:
            pairs = [(p[0], p[1]) for p in circuits if isinstance(p, (list, tuple)) and len(p) > 1]
        for c, o in pairs:
            for x in (np.ravel(np.array(o, dtype=object)) if isinstance(o, (list, tuple, np.ndarray)) else [o]):
                if isinstance(c, QuantumCircuit) and isinstance(x, (Operator_, str)):
                    RUNS.append((c, as_operator(x)))
        return Dummy()


class _Sampler:
    def __init__(self, *a, **k): pass
    def run(self, *a, **k): return Dummy()


class Statevector:
    """It keeps the circuit, and it records the observable of expectation_value."""
    def __init__(self, data=None, *a, **k): self._qc = data if isinstance(data, QuantumCircuit) else None
    @classmethod
    def from_instruction(cls, qc): return cls(qc)
    @classmethod
    def from_label(cls, s): return cls()
    @classmethod
    def from_int(cls, *a): return cls()
    def evolve(self, qc, *a): return Statevector(qc)
    def expectation_value(self, o, qargs=None):
        if self._qc is not None:
            RUNS.append((self._qc, as_operator(o)))
        return 0.0
    def __getattr__(self, n):
        if n.startswith("__"):
            raise AttributeError(n)
        return Dummy()


class _PassManager:
    def run(self, c, *a, **k): return c
    def __getattr__(self, n):
        if n.startswith("__"):
            raise AttributeError(n)
        return Dummy()


class Module(types.ModuleType):
    def __init__(self, name, **items):
        super().__init__(name)
        self.__path__ = []
        self.__dict__.update(items)
    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        if self.__name__.startswith("qiskit.circuit.library"):
            def missing(*a, **k):
                raise TraceError(f"{name} of the circuit library is not available in this page. Replace it with basic gates.")
            return missing
        return Dummy()


ROLES = {}                    # parameter name -> "d" or "p", from the networks of Qiskit Machine Learning


def _network(bits):
    def make(*a, circuit=None, observables=None, input_params=None, weight_params=None, **k):
        circuit = circuit if circuit is not None else next((x for x in a if isinstance(x, QuantumCircuit)), None)
        for group, role in ((input_params, "d"), (weight_params, "p")):
            for x in (group if group is not None else []):
                ROLES[x.name] = role
        if circuit is not None and not bits:
            obs = observables if observables is not None else SparsePauliOp("Z" * circuit.num_qubits)
            for o in (obs if isinstance(obs, (list, tuple)) else [obs]):
                RUNS.append((circuit, as_operator(o)))
        elif circuit is not None:
            circuit.measured = circuit.measured or list(range(circuit.num_qubits))
        return Dummy()
    return make


def _classifier(*a, feature_map=None, ansatz=None, **k):
    if isinstance(feature_map, QuantumCircuit) and isinstance(ansatz, QuantumCircuit):
        qc = feature_map.compose(ansatz)
        qc.name = "classifier"
        for x, role in ((feature_map, "d"), (ansatz, "p")):
            for p in x.parameters:
                ROLES[p.name] = role
        qc.measured = list(range(qc.num_qubits))
        RUNS.append((qc, None))
    return Dummy()


class _Eigensolver:
    """VQE and QAOA of qiskit_algorithms."""
    def __init__(self, *a, ansatz=None, reps=1, mixer=None, qaoa=False, **k):
        self._ansatz, self._reps, self._qaoa, self._mixer = ansatz or next((x for x in a if isinstance(x, QuantumCircuit)), None), reps, qaoa, mixer
    def compute_minimum_eigenvalue(self, operator, *a, **k):
        qc = qaoa_ansatz(operator, self._reps, mixer_operator=self._mixer) if self._qaoa else self._ansatz
        if qc is not None:
            RUNS.append((qc, as_operator(operator)))
        return Dummy()
    def __getattr__(self, n):
        if n.startswith("__"):
            raise AttributeError(n)
        return Dummy()


def install():
    cls = {"HGate": "h", "XGate": "x", "YGate": "y", "ZGate": "z", "SGate": "s", "SdgGate": "sdg", "TGate": "t", "TdgGate": "tdg", "SXGate": "sx", "SXdgGate": "sxdg",
           "IGate": "id", "RXGate": "rx", "RYGate": "ry", "RZGate": "rz", "PhaseGate": "p", "U1Gate": "u1", "U2Gate": "u2", "U3Gate": "u3", "UGate": "u", "RGate": "r",
           "CXGate": "cx", "CYGate": "cy", "CZGate": "cz", "CHGate": "ch", "CSGate": "cs", "CSdgGate": "csdg", "CSXGate": "csx", "DCXGate": "dcx", "SwapGate": "swap", "iSwapGate": "iswap", "ECRGate": "ecr",
           "RXXGate": "rxx", "RYYGate": "ryy", "RZZGate": "rzz", "RZXGate": "rzx", "CPhaseGate": "cp", "CRXGate": "crx", "CRYGate": "cry", "CRZGate": "crz",
           "CUGate": "cu", "CCXGate": "ccx", "CCZGate": "ccz", "CSwapGate": "cswap"}
    LIBRARY_GATES.update({v: _gate_class(v) for v in cls.values()})
    gates = {k: LIBRARY_GATES[v] for k, v in cls.items()}
    gates["XXPlusYYGate"] = lambda theta, beta=0, **k: Gate("xx_plus_yy", 2, [theta, beta], lambda q: _xx(1)(q, theta, beta))
    gates["XXMinusYYGate"] = lambda theta, beta=0, **k: Gate("xx_minus_yy", 2, [theta, beta], lambda q: _xx(-1)(q, theta, beta))
    gates["MCXGate"] = lambda num_ctrl_qubits, **k: Gate("mcx", num_ctrl_qubits + 1, [], lambda q: control(op("X", q[-1:]), q[:-1]))
    gates["MCPhaseGate"] = lambda lam, num_ctrl_qubits, **k: Gate("mcp", num_ctrl_qubits + 1, [lam], lambda q: control(op("P", q[-1:], lam), q[:-1]))
    qc = dict(QuantumCircuit=QuantumCircuit, QuantumRegister=QuantumRegister, ClassicalRegister=ClassicalRegister, AncillaRegister=AncillaRegister)
    par = dict(Parameter=Parameter, ParameterVector=ParameterVector, ParameterExpression=Sym, Gate=Gate, Instruction=Gate, Qubit=Qubit, Clbit=Clbit)
    lib = dict(TwoLocal=TwoLocal, NLocal=NLocal, RealAmplitudes=real_amplitudes, EfficientSU2=efficient_su2, n_local=n_local, real_amplitudes=real_amplitudes,
               efficient_su2=efficient_su2, PauliFeatureMap=pauli_feature_map, ZFeatureMap=z_feature_map, ZZFeatureMap=zz_feature_map, pauli_feature_map=pauli_feature_map,
               z_feature_map=z_feature_map, zz_feature_map=zz_feature_map, QAOAAnsatz=qaoa_ansatz, qaoa_ansatz=qaoa_ansatz, QFT=QFT, QFTGate=lambda n: QFT(n).to_gate(), UnitaryGate=UnitaryGate,
               PauliEvolutionGate=PauliEvolutionGate, **gates)
    info = dict(SparsePauliOp=SparsePauliOp, Pauli=Pauli, Operator=Operator, Statevector=Statevector, PauliList=lambda x: [Pauli(s) for s in x])
    prim = dict(Estimator=_Estimator, StatevectorEstimator=_Estimator, BackendEstimator=_Estimator, BackendEstimatorV2=_Estimator, EstimatorV2=_Estimator,
                Sampler=_Sampler, StatevectorSampler=_Sampler, BackendSampler=_Sampler, BackendSamplerV2=_Sampler, SamplerV2=_Sampler)
    same = lambda c, *a, **k: c
    pm = lambda *a, **k: _PassManager()

    class Trotter:
        def __init__(self, reps=1, **k):
            self.reps = reps

    class Suzuki:
        def __init__(self, *a, **k):
            raise TraceError("The recorder knows only the Lie-Trotter synthesis.")
    mods = {
        "qiskit": Module("qiskit", transpile=same, generate_preset_pass_manager=pm, __version__="recorder", **qc),
        "qiskit.circuit": Module("qiskit.circuit", **qc, **par), "qiskit.circuit.library": Module("qiskit.circuit.library", **lib),
        "qiskit.circuit.parameter": Module("qiskit.circuit.parameter", **par), "qiskit.circuit.parametervector": Module("qiskit.circuit.parametervector", **par),
        "qiskit.quantum_info": Module("qiskit.quantum_info", **info), "qiskit.primitives": Module("qiskit.primitives", **prim),
        "qiskit.compiler": Module("qiskit.compiler", transpile=same), "qiskit.transpiler": Module("qiskit.transpiler", generate_preset_pass_manager=pm, PassManager=pm),
        "qiskit.transpiler.preset_passmanagers": Module("qiskit.transpiler.preset_passmanagers", generate_preset_pass_manager=pm),
        "qiskit.synthesis": Module("qiskit.synthesis", LieTrotter=Trotter, SuzukiTrotter=Suzuki),
    }
    for name, m in mods.items():
        if "." in name:
            parent, child = name.rsplit(".", 1)
            setattr(mods[parent], child, m)
    sys.modules.update(mods)
    ml = dict(EstimatorQNN=_network(False), SamplerQNN=_network(True), VQC=_classifier, VQR=_classifier)
    for name in ("qiskit_machine_learning", "qiskit_machine_learning.neural_networks", "qiskit_machine_learning.algorithms", "qiskit_machine_learning.algorithms.classifiers",
                 "qiskit_machine_learning.connectors", "qiskit_machine_learning.circuit", "qiskit_machine_learning.optimizers", "qiskit_machine_learning.utils"):
        sys.modules[name] = Module(name, **ml)
    algorithms = dict(VQE=_Eigensolver, SamplingVQE=_Eigensolver, QAOA=lambda *a, **k: _Eigensolver(*a, qaoa=True, **k))
    for name in ("qiskit_algorithms", "qiskit_algorithms.minimum_eigensolvers", "qiskit_algorithms.optimizers", "qiskit_algorithms.utils"):
        sys.modules[name] = Module(name, **algorithms)
    for name in ("qiskit_ibm_runtime", "qiskit_aer.primitives", "qiskit_aer"):
        sys.modules[name] = Module(name, **prim)


def reset():
    for x in (CIRCUITS, RUNS, NOTES, BOUND, ROLES):
        x.clear()


# ------------------------------------------------------------------------------------------------ results
FOUND = {}


def _origin(c):
    while hasattr(c, "_bound_from"):
        c = c._bound_from
    return c


def find_circuits(space):
    FOUND.clear()
    names, objs = {}, []
    for k, v in space.items():
        items = v if isinstance(v, (list, tuple)) and len(v) < 50 else [v]
        for i, c in enumerate(items):
            if isinstance(c, QuantumCircuit) and c.data:
                c = _origin(c)
                names.setdefault(id(c), k if items[0] is v else f"{k}[{i}]")
                if c not in objs:
                    objs.append(c)
    for c, _ in RUNS:
        c = _origin(c)
        if c.data and not any(c is x for x in objs):
            objs.append(c)
            names[id(c)] = c.name
    if not objs and CIRCUITS:                                   # circuits that exist only in a function
        c = max(CIRCUITS, key=lambda x: (x.num_parameters, len(x.data)))
        if c.data:
            objs.append(_origin(c))
            names[id(_origin(c))] = c.name
    run = [_origin(c) for c, _ in RUNS]
    objs.sort(key=lambda c: (any(c is r for r in run), c.num_parameters, len(c.data)), reverse=True)
    out = []
    for i, c in enumerate(objs[:40]):
        FOUND[f"qk{i}"] = c
        out.append(dict(id=f"qk{i}", name=names[id(c)], framework="Qiskit", called=True))
    obs = []
    for k, v in space.items():
        items = v if isinstance(v, (list, tuple)) and len(v) < 50 else [v]
        for i, o in enumerate(items):
            if isinstance(o, Operator_) and o.t:
                obs.append((k if items[0] is v else f"{k}[{i}]", o))
    FOUND["observables"] = obs
    return out


_DATA = re.compile(r"^(x|xs|input|inputs|data|feature|features|phi_x)(\[|_?\d|$)", re.I)


def _base(name):
    """Parameters with the same name and different numbers are one group: theta[3], theta_3 and theta3 -> theta."""
    return re.sub(r"(\[.*\]|(_?\d+)+)$", "", name) or name


def describe_circuit(cid, opt):
    c = FOUND[cid]
    roles, n = opt.get("roles") or {}, c.num_qubits
    table, seen = [], {}
    for kind, name in sorted(c._vars(), key=lambda t: natural(t[1])):
        base = _base(name)
        if base not in seen:
            auto = ROLES.get(name) or ("d" if kind == "d" or _DATA.match(base) else "p")
            seen[base] = dict(name=base, shape=None, role=roles.get(base) or auto, size=0)
            table.append(seen[base])
        seen[base]["size"] += 1
    for r in table:
        r["fixedShape"] = True
        r["shape"] = [r.pop("size")]

    def role(e):
        if not isinstance(e, list):
            return e
        if e[0] in "pd" and len(e) == 2:
            r = seen[_base(e[1])]["role"]
            return ["p" if r == "p" else "d", e[1]]
        return [e[0]] + [role(a) for a in e[1:]] if e[0] != "f" else ["f", e[1], role(e[2])]
    gates = [dict(g, a=[role(e) for e in g["a"]]) for d in c.data for g in d.gates]
    options = [(f"estimator run {i + 1}", o) for i, (r, o) in enumerate(RUNS) if _origin(r) is c and o is not None] + FOUND["observables"]
    options = [(k, o) for k, o in options if o.num_qubits == n]
    unique = []
    for k, o in options:
        if not any(o.t == p.t for _, p in unique):
            unique.append((k, o))
    notes = list(NOTES)
    pick = opt.get("observable")
    chosen = next((o for k, o in unique if k == pick), None) or (unique[0][1] if unique else None)
    outputs, bits = [], None
    if pick == "@bits" or chosen is None and c.measured:
        bits = list(c.measured or range(n))
    elif chosen is not None:
        outputs = [[[a, [list(x) for x in w]] for a, w in chosen.items() if w]]
    else:
        notes.append("The code has no observable for this circuit. Select a readout in the page.")
    names = [k for k, _ in unique] + (["@bits"] if c.measured else [])
    return dict(wires=list(range(n)), gates=gates, args=table, outputs=outputs, bits=bits, setting=None, notes=notes, observables=names,
                observable=("@bits" if bits is not None else next((k for k, o in unique if o is chosen), None)))
