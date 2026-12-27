// Self-Host Pass 3: ADTs, nested pattern matching, guards, switch, and list comprehensions

type Expr =
  | Num(val: number): Expr
  | Add(left: Expr, right: Expr): Expr
  | Mul(left: Expr, right: Expr): Expr;

function evalAst(e: Expr): number {
  match (e) {
    Num(v) => v,
    Add(a, b) => evalAst(a) + evalAst(b),
    Mul(a, b) => evalAst(a) * evalAst(b)
  }
}

function tagLabel(n: number): string {
  switch (n) {
    case 0: "zero"
    case 1: "one"
    default: "many"
  }
}

let ast = Add(Num(4), Mul(Num(3), Num(5)));
let squares = [x * x for x in 1..4];
println("pass3:eval=" + to_string(evalAst(ast)));
println("pass3:switch=" + tagLabel(1) + ":" + tagLabel(9));
println("pass3:comp=" + to_string(squares[0] + squares[1] + squares[2]));
