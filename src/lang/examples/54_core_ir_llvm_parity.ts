import { ExampleProgram } from './types';

export const example54CoreIrLlvmParity: ExampleProgram = {
  id: 'core_ir_llvm_parity',
  name: '54. Core IR & LLVM SSA Parity Engine',
  category: 'Compiler Pipeline',
  description: 'Executes GADT evaluators, existential packages, guarded pattern matches, and where-scoped closures identically across Evaluator, JS, and LLVM SSA.',
  verificationKind: 'console',
  expectedStdout: [
    '=== Core IR & LLVM SSA Parity ===',
    'Expr result = 28',
    'Tagged guard = exact:28',
    'Existential dispatch = score:99 | rank-2:7',
    'Where-clause accum = 55',
  ],
  code: `// 54. Core IR & LLVM SSA Parity Engine
println("=== Core IR & LLVM SSA Parity ===");

type Arith<T> =
  | Num(value: number): Arith<number>
  | Mul(left: Arith<number>, right: Arith<number>): Arith<number>
  | Add(left: Arith<number>, right: Arith<number>): Arith<number>
  | Check(cond: Arith<boolean>, t: Arith<T>, f: Arith<T>): Arith<T>
  | Flag(flag: boolean): Arith<boolean>

function evalBool(b: Arith<boolean>): boolean {
  match (b) {
    Flag(v) => v
    ... => false
  }
}

function evalNum(expr: Arith<number>): number {
  match (expr) {
    Num(v) => v
    Mul(l, r) => evalNum(l) * evalNum(r)
    Add(l, r) => evalNum(l) + evalNum(r)
    Check(c, t, f) => if (evalBool(c)) { evalNum(t) } else { evalNum(f) }
    ... => 0
  }
}

let tree = Add(Mul(Num(4), Num(5)), Check(Flag(true), Num(8), Num(0)));
let computed = evalNum(tree);
println(concat("Expr result = ", to_string(computed)));

let tag = match (computed) {
  x if x == 28 => concat("exact:", to_string(x))
  other => concat("other:", to_string(other))
};
println(concat("Tagged guard = ", tag));

type ShowBox =
  | Boxed<A>(item: A, render: (v: A) => string): ShowBox

function renderBox(b: ShowBox): string {
  match (b) {
    Boxed(item, render) => render(item)
  }
}

function makeMultiplier(factor: number): (n: number) => number {
  (n: number) => n * factor
}

let scale3 = makeMultiplier(3);
let boxA = Boxed(33, (x: number) => concat("score:", to_string(scale3(x))));
let boxB = Boxed(7, (x: number) => concat("rank-2:", to_string(x)));
println(concat("Existential dispatch = ", concat(renderBox(boxA), concat(" | ", renderBox(boxB)))));

function sumUpTo(limit: number): number {
  step(1, 0)
} where {
  function step(idx: number, acc: number): number {
    if (idx > limit) { acc } else { step(idx + 1, acc + idx) }
  }
}

println(concat("Where-clause accum = ", to_string(sumUpTo(10))));
`,
};
