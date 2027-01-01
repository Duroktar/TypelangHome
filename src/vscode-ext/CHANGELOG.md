# Changelog

All notable changes to the **TypeLang** VS Code extension are documented in this file.

## [0.12.0] - 2027-01-01

Expanded the `Math` standard library across every backend, added generated agent documentation to `typelang init`, fixed nullary GADT constructors inside modules in Core IR lowering, and shipped the pure TypeLang VoxelCraft project (Milestones 1–3).

- Expanded the `Math` module across checker, evaluator, JS codegen, LLVM IR codegen/interpreter, Core C11 codegen, C runtime headers (`runtime/tl_llvm_runtime.h`), and stdlib docs with `tan`, `asin`, `acos`, `atan`, `hypot`, `clamp`, `lerp`, `sign`, `trunc`, `fract`, `degToRad`, `radToDeg`, and `TAU` (plus wired `Math.E` consistently across backends).
- Added explicit prototypes for all new `Math_*` functions in `runtime/tl_llvm_runtime.h` and verified 3-way parity across JS, LLVM, and native C11 builds.
- Fixed a Core IR lowering bug (`src/lang/core_lower.ts`) where nullary GADT constructors referenced inside modules were lowered as mangled globals instead of `e_con`, backed by the `core-nullary-gadt-in-module` regression test.
- Updated `typelang init` (CLI and browser) to generate concise `AGENTS.md` and full `docs/TYPELANG_REFERENCE.md` documentation sourced from the live stdlib registries (`--no-agent-docs` to opt out).
- Added the `voxelcraft/` project dogfooding `typelang init`, featuring a pure TypeLang 3D software voxel engine over `Raylib` + `ImGui` with terrain presets, starter cottage, ImGui menus/inspector, AABB gravity/jump physics, procedural audio cues, and `FS` + `JSON` save/load with deduplicated block edit deltas.

## [0.11.0] - 2026-12-31

Added CLI and native executable support for `Raylib` + `ImGui`, plus interactive `typelang upgrade` / `use` version picking, install confirmation, project pin updates, compatibility checks, and `--explain` diagnostics.

- Added native C11/LLVM runtime and CLI interactive runner support for `Raylib` and `ImGui` (`typelang run`, `typelang build --target native`, and `typelang examples --graphics`), enabling real-time rendering and ImGui overlays directly from TypeLang projects and compiled binaries.
- Updated `typelang upgrade` to display a full install plan and prompt for confirmation before modifying installs (`--yes`/`-y` to bypass).
- Added `-i` / `--interactive` version selection on `typelang upgrade` (and `-s` / `--interactive` on `typelang use`) with arrow-key navigation and numbered fallback across all available remote releases (including older versions) and locally cached versions.
- Added `--project`, `--pin`, `--sync-pins`, and `--explain` workflows to update project TypeLang pins, detect pin conflicts/downgrades/lockfile drift/compile errors (`TLU001`–`TLU011`), and display remediation steps.

## [0.10.0] - 2026-12-31

Added incremental compilation with module interface early cutoff, per-declaration typecheck caching, incremental ranged LSP document sync, non-blocking native LSP checks, schema v2 disk cache snapshots, and improved parenthesis syntax diagnostics.

- Added canonical module interface hashing (`src/lang/incremental.ts`) and two-phase dirty propagation in `ProjectWorkspace` so edits that preserve exported signatures leave all downstream dependents cached (25-file fan-out private body edit: 27 -> 1 rechecked file, ~17.7ms -> ~0.6ms median).
- Added per-declaration typecheck caching in `TypeChecker` with location-independent streaming 128-bit AST fingerprinting, line-delta symbol relocation on comment/blank-line shifts, and automatic bulk fallback when >50% of declarations change.
- Switched the LSP server to incremental ranged document sync (`TextDocumentSyncKind.Incremental`), made native compiler checks non-blocking and abortable with stale-diagnostic clearing on save, and removed a duplicate `runNativeCompilerCheckAsync` definition in `src/lsp/src/engine.ts`.
- Improved parser diagnostics for unclosed `(` and stray/unmatched `)` to point directly at the opening parenthesis line and column.
- Upgraded persistent incremental cache snapshots to schema v2 with per-file `interfaceHash`, `depInterfaceHashes`, and strict validation (rejecting v1 and corrupt entries cleanly).
- Added strict incremental-vs-cold parity tests and the `scripts/bench_incremental.ts` edit-latency benchmark harness.

## [0.9.1] - 2026-12-31

Updated the native compiler installer to download directly from GitHub Releases by default, added live streaming stdout in the CLI and playground, and fixed the WASI runtime build.

- Defaulted `TypeLang: Install Native Compiler` to fetch `native-manifest.json` from GitHub Releases latest when `typelang.compiler.downloadBaseUrl` is empty, updated the setting description, and pointed non-`linux-x64` build instructions to `selfhost/pass7_bootstrap.tl` with an **Open Releases** button.
- Fixed WASI compilation in `runtime/tl_llvm_runtime.c` by exposing `tl_trim_ascii_span` when `__wasi__` is defined.
- Added live stdout streaming to `typelang run` (LLVM VM and `--engine=js`) and the web playground worker, plus a mock sleep override enabled automatically in the test runner (opt out with `TYPELANG_REAL_SLEEP=1`).
- Updated `.github/workflows/pages.yml` to sync the latest release manifests before building and trigger manually via `workflow_dispatch` only.

## [0.9.0] - 2026-12-31

Added a complete Standard Library Reference page on the website and a GitHub Pages deployment workflow with subpath-safe asset and manifest loading.

- Added the dedicated Standard Library Reference page (`?view=stdlib` / `#stdlib`) covering all 42 modules (298 APIs, including newly documented `Map`, `Set`, `JSON`, `OS`, `FS`, and full `Array`, `String`, and `Math` surfaces), built-in types/constructors, and 22 global prelude functions with search (`/`), scope filtering, deep links, and Playground snippets.
- Added `.github/workflows/pages.yml` to type-check, build, and deploy the static site to GitHub Pages on pushes to `main` (and manual dispatch) with `.nojekyll` and `404.html` SPA fallback.
- Updated `vite.config.ts`, `src/lang/releases.ts`, and `TargetBenchmarksSection.tsx` to respect `BASE_URL` / `VITE_BASE_PATH` on GitHub Pages subpath deployments.

## [0.8.0] - 2026-12-30

Added `Path`, `Base64`, `URL`, and `Time` standard library modules with full multi-target parity (TypeScript evaluator, ES2022 JS, LLVM IR / SSA VM, strict ISO C11, WASI, and freestanding Browser WASM), upgraded tuple/record exhaustiveness and switch diagnostics, added CLI shell completions, and pointed website downloads directly to GitHub Releases.

- Implemented `Path`, `Base64`, `URL`, and `Time` natively across `runtime/tl_llvm_runtime.{h,c}` (strict ISO C11 & WASI), `runtime/tl_wasm_freestanding.c`, `core_codegen_llvm.ts`, `core_codegen_c.ts`, `llvm_interpreter.ts`, `extra_runtime_js.ts`, `extra_stdlib.ts`, and `stdlib/*.tl` with cross-backend parity tests.
- Upgraded `TypeChecker` pattern-matrix exhaustiveness and usefulness checking for fixed tuples (`(a, b)` and `[a, b]`), records (`{ field: pat }`), nested subsumption warnings, and `switch` duplicate-case / boolean-coverage warnings.
- Fixed explicit stdlib import requirements in `stdlib_parity.test.ts` and `tests_modules.ts`.
- Added `typelang completions <bash|zsh|fish|powershell|nushell|elvish>` generating dynamic completion scripts for both `typelang` and `tlc`.
- Updated Downloads, Native/WASM, and VS Code Extension pages (and manifest generators) to link directly to GitHub Releases.

## [0.7.0] - 2026-12-27

Added standard input capture (`IO.readLine`, `IO.prompt`, `IO.readAll`) across all execution targets and fixed native `extern module` / `extern function` C interop on both the LLVM and C11 backends.

- Added `IO.readLine(): string`, `IO.prompt(msg: string): string`, and `IO.readAll(): string` across the type checker, evaluator, JS/Node codegen, LLVM IR and SSA interpreter, native C11/LLVM runtimes, freestanding WASM runtime + companion `.mjs` host loader, and stdlib docs.
- Fixed `extern module` and `extern function` native interop on both LLVM and C11 backends: added exact return-type inference for extern calls in `CoreLLVMCodeGen`, emitted boxed closure trampolines/wrappers for first-class extern function references and higher-order callbacks (e.g. `let f = NativeLib.mul;`, `Array.map(xs, NativeLib.dbl)`), and verified `as "symbol"` aliasing, zero-arg calls, and `string`/`bool`/`void`/numeric marshaling.
- Added non-blocking `EAGAIN` handling on stdin reads and end-to-end CLI tests covering piped stdin parity (Node, C11, LLVM) and linked native `.c` extern modules (LLVM and C11).

## [0.6.0] - 2026-12-27

Enforced explicit standard library imports, added the target-pluggable concurrency and async HTTP runtime across all backends, hoisted non-local imports in the type checker, and added the Express-alike REST API IDE workspace example.

- Enforced explicit imports for system, I/O, networking, JSON, DOM, Node, and concurrency stdlib modules (`HTTP`, `Net`, `OS`, `FS`, `IO`, `DOM`, `Node`, `JSON`, `Async`, `Thread`, `Channel`, `Sync`, etc.) while keeping container modules (`Array`, `String`, `Map`, `Set`) and `Option`/`Result` constructors global.
- Added the target-pluggable concurrency and async HTTP runtime (`Async`, `Thread`, `Channel`, `Sync`, `HTTP.serveAsync`, `HTTP.serverPort`, `HTTP.stopServer`, `HTTP.fetch`, `HTTP.fetchWith`) with C11 `TLRuntimeVTable` + pthreads, freestanding WASM + `.mjs` host loader, and parity across Evaluator, JS/Node, and LLVM IR.
- Fixed the type checker to hoist non-local `s_import` statements before type alias, GADT, and function signature passes so imported stdlib and module types resolve cleanly in declarations.
- Added the `express-rest-api` IDE starter workspace featuring a reusable Express-alike framework (`packages/express/`) and the 16-scenario PulseBoard REST API server demo.

## [0.5.0] - 2026-12-24

Added the opaque-pointer LLVM/Clang native & WebAssembly toolchain, prebuilt native self-hosted compiler artifacts, target benchmarks, and live TypeScript/Native compiler switching in the LSP and VS Code extension.

- Added `typelang.compiler.engine` (`typescript` | `native`), `typelang.compiler.nativePath`, and `typelang.compiler.fallbackToTypeScript` VS Code settings with a live status bar indicator and QuickPick commands (`TypeLang: Select Compiler Engine`, `TypeLang: Toggle Compiler Engine`).
- Added the engine resolver module (`engine.ts`) in the TypeLang LSP server with `typelang/getEngineStatus` and `typelang/setEngine` custom requests, automatic native binary discovery, and graceful TypeScript fallback.
- Migrated the LLVM IR pipeline and SSA VM to modern opaque pointers (`ptr`) for Clang 15+, adding both `wasm32-wasip1` (WASI) and freestanding `wasm32-unknown-unknown` (`wasm-js`) targets with generated `.mjs` host loaders.
- Fixed edge cases uncovered by TDD across short-circuiting `&&`/`||`, dynamic `+=`, `switch` early `return`/`continue` typing, negative numeric patterns, guarded `match` fallback ordering, high-arity closures, nested WASM frame arenas, and C99 `Math.round` parity.
- Added prebuilt self-hosted native compiler downloads (`linux-x64`, `wasm-wasi`, `wasm-js`) and cross-target performance benchmarks to the Downloads page.

## [0.4.2] - 2026-12-21

Added inline variable value display while debugging TypeLang in VS Code.

- Added `getInlineValues` in the TypeLang LSP analyzer (scope-aware AST/token lookup for parameters, local/captured variables, `match` pattern bindings, `for` loop variables, and field-access expressions up to the stopped line, skipping sibling functions, unexecuted lines, callees, strings, and duplicates per line).
- Added the `typelang/inlineValues` custom LSP request and `experimental.inlineValuesProvider` capability in the language server.
- Registered `vscode.languages.registerInlineValuesProvider` in the VS Code extension client to resolve variable lookups and evaluatable expressions against active DAP debug sessions.

## [0.4.1] - 2026-12-21

Hardened multi-file Core IR bundling and native C11 module compilation across submodules, wildcard imports, cross-module mutable globals, and imported C FFI wrappers.

- Fixed `CoreLowerer` to register nested `module` and `extern module` declarations as parent module members and bind imported submodules via `modAliases` for named and wildcard (`{ * }`) imports.
- Fixed `CoreCCodeGen.collectFreeVars` to track write-only `assign` targets so functions and closures that mutate module-level `let mut` globals or captured variables without reading them always emit the shared global/cell.
- Extended `npm run test:c-examples` to bundle multi-file canonical examples via `compileAndBundleWorkspace` (49/49 passing under `-std=c11 -O2 -Wall -Wextra -Werror` with exact `LLVMInterpreter` stdout parity) and added multi-file Core IR and native C11 CLI integration tests.

## [0.4.0] - 2026-12-21

Added the strict ISO C11 native backend (`--target c` / `--backend auto|llvm|c`) with typed `extern` C FFI, frame arena runtime, and full single-file canonical example parity.

- Added `CoreCCodeGen` emitting strict ISO C11 (`-std=c11 -O2 -Wall -Wextra -Werror`) backed by `runtime/tl_llvm_runtime.{h,c}` and typed C ABI `extern` marshaling.
- Added `TL_MAYBE_UNUSED`, self/mutually-recursive local closure chains, `switch` fallthrough (`continue`) lowering, named ADT tags, deep record/array equality, and exact JS-matching double formatting.
- Added in-place `arr.push()` / built-in Array & String method dispatch in `_tl_call_member`, dual `(arr, fn)` / `(fn, arr)` order support for `map` / `filter` / `flatMap`, and monadic/algebraic/Node stdlib runtime helpers (`Option`, `Result`, `Either`, `Reader`, `Writer`, `State`, `Task`, `Setoid`, `Ord`, `Semigroup`, `Monoid`, `Group`, `Functor`, `Applicative`, `Validation`, `Bifunctor`, `Foldable`).
- Added `npm run test:c-examples` verifying 47/47 single-file non-extern canonical examples with exact stdout parity against `LLVMInterpreter`.

## [0.3.2] - 2026-12-20

Fixed breakpoints on the last (returning) line of functions, blocks, and branches.

- Added executable line tracking and `onStepExpr` debug hooks for implicit trailing block return expressions (`e_block.result`), `if` / `else` branches, `match` arms, `switch` cases, and `where` bodies so breakpoints verify and pause right before returning.

## [0.3.1] - 2026-12-20

Fixed missing red breakpoint dots in the VS Code editor gutter for `.tl` files.

- Added `contributes.breakpoints` for language `typelang` in the extension manifest so line breakpoints and conditional breakpoints can be toggled directly in the editor gutter (`F9` or click).

## [0.3.0] - 2026-12-20

Integrated **Debug Adapter Protocol (DAP)** support backed by the TypeLang AST evaluator for exact source stepping across single-file and multi-module projects.

- Added bundled **TypeLang DAP Adapter** (`dist/dap.cjs`) running the debuggee inside an isolated worker thread with `Atomics`-synchronized pausing and live inspection.
- Added **Line Breakpoints & Conditional Breakpoints** with executable-line snapping across entry files and imported modules.
- Added **Exception Breakpoints** (`All Exceptions` and `Uncaught Exceptions`) with stack frame capture and `exceptionInfo` reporting.
- Added **Step Over, Step Into, Step Out, Continue & Pause** with call stack inspection, `Locals` / `Closure` / `Module` scopes, expandable arrays/records/GADT values, Debug Console stdout, hover evaluation, and live Watch expressions.
- Added **VS Code Launch Presets** (`TypeLang: Debug Active File` and `TypeLang: Debug Project Entry`) plus a `DebugConfigurationProvider` supporting F5 debugging without a `launch.json`.
- Added the **`typelang debug`** CLI command supporting both an interactive terminal debugger and raw stdio `--dap` mode.

## [0.2.0] - 2026-12-19

Full LSP refactoring & quick-fix support plus single-source versioning synced with the TypeLang compiler and CLI.

- Added cross-file **Rename Symbol** (`F2`) with `prepareRename` validation and multi-file `WorkspaceEdit` support.
- Added **Find All References** (`Shift+F12`) respecting lexical scoping and strict `export` boundaries across workspace files.
- Added **Signature Help** triggered on `(` and `,` for functions, module methods, and constructors.
- Added **Document Formatting** (`Shift+Alt+F` / Format Document) powered by `formatTypeLangCode`.
- Added **Code Actions & Quick Fixes** (`Ctrl+.` / `Cmd+.`) for compiler diagnostic quick fixes and missing-import suggestions from workspace exports.
- Adopted a single-source-of-truth versioning workflow syncing root `package.json`, `src/lang/version.ts`, `src/lsp/package.json`, `src/vscode-ext/package.json`, and extension manifest metadata.
- Updated `CHANGELOG.md` parsing so `.vsix` release manifests stay automatically synchronized with changelog entries.

## [0.1.0] - 2026-12-19

Incremental Language Server, responsive typing debounce, and version parity with the TypeLang compiler.

- Synced extension version to `0.1.0` to match the TypeLang compiler and CLI.
- Bundled the optimized incremental Language Server with SHA-256 content-hash caching and targeted reverse-dependency invalidation.
- Added trailing edit debounce (140ms) with a 500ms max-wait cap for smooth typing under rapid or automated edits.
- Removed the redundant standalone double-check on valid files during workspace validation.
- Added bounded `(filePath, contentHash)` analysis caching for repeated hover, definition, and completion requests.
- Updated workspace file watcher to track `**/*.{tl,toml,jsonc,lock}` instead of boilerplate `.clientrc`.
- Added bundled `README.md` and `CHANGELOG.md` for VS Code's Extensions panel.

## [0.0.1] - 2026-01-15

Initial extension scaffold with TextMate highlighting and LSP entrypoint.

- Initial VS Code extension scaffold with TextMate grammar (`source.tl`), language configuration, and LSP client/server entrypoint.
