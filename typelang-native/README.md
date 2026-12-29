# `typelang-native`

A clean-room, modular implementation of the **TypeLang** compiler (Lexer, AST, Recursive-Descent Parser, Unification Typechecker, and Opaque-Pointer LLVM IR Emitter) written entirely in **TypeLang** alongside the canonical TypeScript implementation.

Zero files outside `typelang-native/` are modified.

## Architecture

- `src/types.tl` — Tokens, diagnostics, structured TypeLang type representation (`TLType`), and JSON formatting.
- `src/ast.tl` — Explicit AST nodes (`AstStmt`, `AstExpr`, `AstPat`, `AstTypeExpr`, `AstProgram`) and span constructors.
- `src/lexer.tl` — Span-indexed TypeLang lexer (`///` & `/** */` doc comments, single/double quoted strings, ranges, arrows, keywords, error recovery).
- `src/parser.tl` — Full recursive-descent parser (modules, imports/exports, `extern`, ADTs/GADTs, `match` patterns & guards, `do`, `where`, `if/then/else`, `for`/`while`/`switch`, lambdas, records, tuples).
- `src/checker.tl` — Scoped unification typechecker (multi-pass hoisting, generics & unification, ADT & nested match exhaustiveness checking, return inference, `let` vs `let mut` enforcement, stdlib & `extern` registry).
- `src/llvm_emitter.tl` — Opaque-pointer LLVM IR generator (`native`, `wasm-wasi`, `wasm-js`) with closures, ADTs, `match`, unboxed `number[]`, flat records, `for`/`while`/`switch`, and stdlib runtime ABI.
- `src/main.tl` — Standalone CLI (`--version`, `--check --json`, `--emit-ir`, `--target`, `--build` via `clang`).
- `tests/unit_tests.tl` — Native TypeLang unit tests compiled via `clang`.
- `tests/run_all.ts` — Build script, native unit test runner, differential oracle vs canonical TypeScript compiler, and native-vs-TS benchmark.

## Running Verification

```bash
npx tsx typelang-native/tests/run_all.ts
```
