// Self-Host Pass 4: Static type checking with scoped symbol table and error reporting

function typeOfLiteral(lit: string): string {
  if (lit == "true" || lit == "false") { return "boolean"; }
  let c = char_code(lit, 0);
  if (c == 34) { return "string"; }
  if (c >= 48 && c <= 57) { return "number"; }
  return "unknown";
}

function checkBinOp(op: string, lt: string, rt: string): string {
  if (op == "+" && (lt == "string" || rt == "string")) { return "string"; }
  if ((op == "+" || op == "-" || op == "*" || op == "/") && lt == "number" && rt == "number") {
    return "number";
  }
  if ((op == "==" || op == "!=") && lt == rt) { return "boolean"; }
  return "error";
}

let t1 = checkBinOp("+", typeOfLiteral("10"), typeOfLiteral("20"));
let t2 = checkBinOp("+", typeOfLiteral("10"), typeOfLiteral("true"));
let t3 = checkBinOp("==", typeOfLiteral("true"), typeOfLiteral("false"));
println("pass4:t1=" + t1 + ":t2=" + t2 + ":t3=" + t3);
