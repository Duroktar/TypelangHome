// ============================================================================
// typelang-native :: Native Compiler CLI Entrypoint
// Pure TypeLang implementation of lexing, parsing, typechecking, and LLVM IR
// code generation.
// ============================================================================
import String;
import Array;
import FS;
import OS;
import IO;
import "./types".{ Diag, formatDiagnosticsJson };
import "./lexer".{ tokenizeSource };
import "./parser".{ parseTokens };
import "./checker".{ checkProgram };
import "./llvm_emitter".{ emitLLVMIR };

function hasErrorDiag(diags: Diag[]): boolean {
  let mut i = 0;
  while (i < Array.len(diags)) {
    if (diags[i].severity == "error") {
      return true;
    }
    i = i + 1;
  }
  return false;
}

function formatTextDiagnostics(filePath: string, diags: Diag[]): string {
  let mut lines: string[] = [];
  let mut i = 0;
  while (i < Array.len(diags)) {
    let d = diags[i];
    let sev = d.severity == "warning" ? "Warning" : "Error";
    lines.push(filePath + ":" + to_string(d.line) + ":" + to_string(d.col) + ": [" + d.category + "] " + sev + ": " + d.message);
    i = i + 1;
  }
  return Array.join(lines, "\n");
}

function printUsage(): void {
  println("typelang-native 0.1.0 - Self-hosted TypeLang compiler");
  println("Usage: typelang-native <input.tl> [options]");
  println("Options:");
  println("  --check             Typecheck only (no IR output)");
  println("  --emit-ir           Emit opaque-pointer LLVM IR");
  println("  --json              Emit machine-readable JSON diagnostics");
  println("  --target <profile>  Target profile: native | wasm-wasi | wasm-js");
  println("  --triple <triple>   Override LLVM target triple");
  println("  -o, --out <path>    Write LLVM IR (or JSON) to file");
  println("  --version           Print version");
  println("  -h, --help          Show help");
}

function cliMain(): void {
  let argv = OS.args();
  let argc = Array.len(argv);

  let mut checkOnly = false;
  let mut emitIr = false;
  let mut jsonOut = false;
  let mut target = "native";
  let mut triple = "";
  let mut outPath = "";
  let mut inputPath = "";
  let mut showVersion = false;
  let mut showHelp = false;

  let mut i = 0;
  while (i < argc) {
    let arg = argv[i];
    if (arg == "--version" || arg == "-v") {
      showVersion = true;
    } else if (arg == "--help" || arg == "-h") {
      showHelp = true;
    } else if (arg == "--check") {
      checkOnly = true;
    } else if (arg == "--emit-ir") {
      emitIr = true;
    } else if (arg == "--json") {
      jsonOut = true;
    } else if (arg == "--target" && i + 1 < argc) {
      i = i + 1;
      target = argv[i];
    } else if (arg == "--triple" && i + 1 < argc) {
      i = i + 1;
      triple = argv[i];
    } else if ((arg == "-o" || arg == "--out") && i + 1 < argc) {
      i = i + 1;
      outPath = argv[i];
    } else if (!String.startsWith(arg, "-") && inputPath == "") {
      inputPath = arg;
    } else {
      IO.eprintln("Unknown or incomplete argument: " + arg);
      OS.exit(2);
    }
    i = i + 1;
  }

  if (showVersion) {
    println("typelang-native 0.1.0");
    return;
  }
  if (showHelp || inputPath == "") {
    printUsage();
    if (inputPath == "" && !showHelp) {
      OS.exit(2);
    }
    return;
  }

  if (!FS.exists(inputPath)) {
    let errDiag = [{
      severity: "error",
      line: 1,
      col: 1,
      endLine: 1,
      endCol: 2,
      category: "I/O Error",
      message: "Input file not found: " + inputPath
    }];
    if (jsonOut) {
      println(formatDiagnosticsJson("typelang-native", inputPath, target, errDiag, false, 0, 0));
    } else {
      IO.eprintln("Error: Input file not found: " + inputPath);
    }
    OS.exit(1);
  }

  let src = FS.readFile(inputPath);
  let lexRes = tokenizeSource(src);
  let parseRes = parseTokens(lexRes.tokens);
  let mut allDiags: Diag[] = Array.concat(lexRes.diags, parseRes.diags);

  let chkRes = checkProgram(parseRes.program, inputPath);
  allDiags = Array.concat(allDiags, chkRes.diags);

  let failed = hasErrorDiag(allDiags);
  let shouldEmitIr = !failed && (emitIr || !checkOnly);

  if (shouldEmitIr) {
    let irText = emitLLVMIR(parseRes.program, chkRes, target, triple);
    if (outPath != "") {
      FS.writeFile(outPath, irText);
    } else if (!jsonOut) {
      print(irText);
    }
    if (jsonOut) {
      println(formatDiagnosticsJson("typelang-native", inputPath, target, allDiags, true, parseRes.program.tokenCount, Array.len(parseRes.program.statements)));
    }
    return;
  }

  if (jsonOut) {
    let js = formatDiagnosticsJson("typelang-native", inputPath, target, allDiags, false, parseRes.program.tokenCount, Array.len(parseRes.program.statements));
    if (outPath != "" && checkOnly) {
      FS.writeFile(outPath, js);
    } else {
      println(js);
    }
  } else {
    if (failed) {
      IO.eprintln(formatTextDiagnostics(inputPath, allDiags));
    } else {
      println("OK: " + inputPath + " (" + to_string(parseRes.program.tokenCount) + " tokens, " + to_string(Array.len(parseRes.program.statements)) + " statements)");
    }
  }

  if (failed) {
    OS.exit(1);
  }
}

cliMain();
