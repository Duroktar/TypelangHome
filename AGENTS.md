# AGENTS.md

This repository is TypeLang: a TypeScript-based language compiler, CLI, and IDE playground with a React front end. Most work should stay in the compiler pipeline under `src/lang/` and CLI under `src/cli/`, keeping the UI in `src/components/` isolated from language-core changes.

## Project map

- `src/lang/`: lexer, parser, type checker, evaluator, Core IR, JS/LLVM code generators, examples, LSP, and unit tests.
- `src/cli/`: standalone `typelang` / `tlc` CLI commands (`check`, `run`, `build`, `core`, `fmt`, `repl`, `docs`, `lsp`).
- `src/components/`: IDE panels, editor, preview, output rendering, and app shell.
- `scripts/`: unified test runner (`scripts/test_runner.ts`), suite entrypoints, and native toolchain harnesses (`scripts/lib/native_utils.ts`).
- `docs/`: design notes, language/grammar summaries, Core IR spec, and bootstrap roadmap.

## Language architecture

This repo is a TypeScript host implementation of a custom language called TypeLang. The language itself is not TypeScript; it is a distinct typed language with its own lexer, parser, AST, Core IR, and example programs.

The best way to understand the language is to read:

- `src/lang/lexer.ts` for tokens and lexical structure
- `src/lang/parser.ts` for grammar and expression precedence
- `src/lang/ast.ts` for the AST and type representations
- `src/lang/core.ts` & `src/lang/core_lower.ts` for Core IR and lowering
- `src/lang/examples/` for real syntax and semantic usage
- `src/lang/textmateGrammar.ts` for editor syntax highlighting

## Relevant docs

- [docs/TYPELANG_LANGUAGE_SUMMARY.md](docs/TYPELANG_LANGUAGE_SUMMARY.md)
- [docs/TYPELANG_GRAMMAR_SUMMARY.md](docs/TYPELANG_GRAMMAR_SUMMARY.md)
- [docs/TYPELANG_CORE_SPEC.md](docs/TYPELANG_CORE_SPEC.md)
- [docs/TYPELANG_CANONICAL_EXAMPLES.md](docs/TYPELANG_CANONICAL_EXAMPLES.md)
- [docs/TYPELANG_SPEC_CHECKLIST.md](docs/TYPELANG_SPEC_CHECKLIST.md)
- [docs/BOOTSTRAP_AND_WASM_ROADMAP.md](docs/BOOTSTRAP_AND_WASM_ROADMAP.md)

## Build and validation

Use the tiered project scripts rather than running everything indiscriminately:

- `npm run lint` — incremental TypeScript check (`tsc --noEmit`, cached in `.cache/tsconfig.tsbuildinfo`).
- `npm test` — fast core tier (`unit` + `llvm-unit` + `core`) via `scripts/test_runner.ts`.
- `npm run test:smoke` — fast core tier plus 5 curated end-to-end smoke examples.
- `npm run test:cli` — CLI integration tests (`check`, `run`, `build`, `core`, `fmt`, `docs`).
- `npm run test:core` — Core IR & lowering tests.
- `npm run test:codegen` — LLVM IR generation & SSA VM output tests.
- `npm run test:examples` — parallel single-pass sweep of all 50 canonical examples.
- `npm run test:all` — full sweep (`unit-full`, `llvm-unit`, `core`, `cli`, `codegen`, `examples`).
- `npm run build:web` / `npm run build:cli` / `npm run build` — Vite production bundle and/or CLI binary bundle (does **not** run tests).
- `npm run dev` — local Vite app for interactive work.

Targeted runner flags can narrow scope further:
`npx tsx scripts/test_runner.ts --suite=unit --filter=<substring>` or `--smoke` or `--verbose`.

## Release artifacts & native toolchain

Before bumping a release or regenerating website downloads in `public/downloads/`:

- **Verify `clang` is installed** (checked at `~/.local/bin/clang`, `/usr/bin/clang`, `/usr/local/bin/clang`, or on `PATH`). `npm run build:compiler` silently skips building `typelang-native-<ver>-{linux-x64,wasm-wasi.wasm,wasm-js.wasm}` and updating `public/downloads/native-manifest.json` when `clang` is missing — install Clang 15+ (with `wasm32` / WASI targets) first so native and WASM artifacts are built in the same pass.
- **Keep version targets in sync**: run `npm run version:bump <major|minor|patch|x.y.z>` (and update the generated stub in `src/vscode-ext/CHANGELOG.md`), then verify with `npm run version:check`.
- **Rebuild all downloadable artifacts**:
  - `npm run build:cli` — updates `bin/typelang.js`.
  - `npm run build:compiler` — builds `public/downloads/typelang-<ver>-{macos,linux}.tar.gz`, `typelang-<ver>-windows.zip`, `compiler-manifest.json`, and (when `clang` is available) the `typelang-native-<ver>-*` binaries and `native-manifest.json`.
  - `npm run build:vsix` — builds `public/downloads/typelang-vscode-ext-<ver>.vsix` and `extension-manifest.json` (requires dependencies installed in `src/vscode-ext/` first: `npm --prefix src/vscode-ext install`).
- **Keep manifests honest**: if `clang` or `src/vscode-ext/node_modules` is unavailable in the current environment, leave the previous `.vsix` / `typelang-native-*` files and their manifests at their real built version and explicitly report what was skipped.

## Agent Verification Policy (Minimal by Default)

Do **not** run `npm run test:all` after every small edit. Match verification strictly to the files you touched:

| Touched Area | Required Verification |
| --- | --- |
| UI only (`src/components/**`, `index.html`, CSS) | `npm run lint` and `npm run build:web` |
| CLI (`src/cli/**`) | `npm run lint` and `npm run test:cli` (plus `npm run build:cli` if binary/entry changed) |
| Core IR (`src/lang/core*.ts`) | `npm run lint` and `npm run test:core` |
| Lexer / Parser / Checker / Evaluator / LSP (`src/lang/{lexer,parser,checker,evaluator,lsp,formatter}.ts`) | `npm run lint` and `npm test` (add `--smoke` if AST/stdlib semantics changed) |
| Codegen (`core_codegen_llvm`, `codegen_js`, `codegen`) | `npm run lint` and `--suite=llvm-unit,codegen,core` |
| Cross-cutting compiler refactor or explicit full verification request | `npm run lint` and `npm run test:all` |

Always check that `npm run lint` passes with 0 errors before finishing a turn. For compiler bugs, add or update a focused regression test in the matching suite before fixing the implementation.

## Engineering conventions

- Favor minimal, test-backed changes over broad refactors.
- Keep semantics stable, improve diagnostics, and strengthen the compiler pipeline cleanly.
- If a fix touches the language core, inspect the relevant pipeline stage (lexer/parser/checker/evaluator/codegen) before patching.
- Keep UI changes (`src/components/`) and CLI changes (`src/cli/`) separate from compiler logic (`src/lang/`) unless the feature intentionally crosses layers.
- Never introduce Node-only imports (`fs`, `path`, `crypto`, `child_process`) into browser-imported compiler modules (`src/lang/*` used by `src/components/*`).

## Working style for agents

- Be surgical: narrow reads, narrow edits, and targeted verification.
- Never claim success without running the matching verification command and checking its actual output.
- Avoid leaving untracked temporary files behind; CLI and script tests should use `os.tmpdir()` and clean up in `finally` blocks.

