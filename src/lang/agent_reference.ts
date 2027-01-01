// ============================================================================
// TypeLang Project Agent Documentation Generator
// Browser-safe (zero Node imports): shared by Node CLI `init` and Browser CLI.
// Sources stdlib classification and signatures directly from canonical registries.
// ============================================================================

import { STDLIB_MODULES, StdLibModuleDoc } from './stdlibDocs';
import {
  PRELUDE_STDLIB_MODULES,
  EXPLICIT_IMPORT_STDLIB_MODULES,
  PRELUDE_STDLIB_TYPES,
  PRELUDE_STDLIB_CTORS,
  EXPLICIT_STDLIB_TYPES,
  EXPLICIT_STDLIB_CTORS,
} from './stdlibRegistry';
import { TYPELANG_VERSION } from './version';

export interface ProjectAgentDocOptions {
  projectName: string;
  entry: string;
  manifestFilename: string;
  configureAlias: boolean;
  aliasTarget?: string;
  version?: string;
}

const PRELUDE_GLOBAL_FUNCTIONS: ReadonlyArray<{ name: string; signature: string; note: string }> = [
  { name: 'print', signature: '(...args: any) => void', note: 'Write without trailing newline' },
  { name: 'println', signature: '(...args: any) => void', note: 'Write with trailing newline' },
  { name: 'eprintln', signature: '(...args: any) => void', note: 'Write to stderr with newline' },
  { name: 'to_string', signature: '(val: any) => string', note: 'Convert number/boolean/value to string' },
  { name: 'concat', signature: '(a: string, b: string) => string', note: 'Concatenate two strings' },
  { name: 'parse_int', signature: '(s: string) => Option<number>', note: 'Parse base-10 integer safely' },
  { name: 'parse_float', signature: '(s: string) => Option<number>', note: 'Parse floating-point number safely' },
  { name: 'char_code', signature: '(s: string) => number', note: 'Unicode code point of first char' },
  { name: 'from_char_code', signature: '(code: number) => string', note: 'Single-character string from code point' },
  { name: 'time_now', signature: '() => number', note: 'Current timestamp in milliseconds' },
  { name: 'tl_frame_begin', signature: '() => void', note: 'Start runtime arena/frame scope' },
  { name: 'tl_frame_end', signature: '() => void', note: 'Release runtime frame temporaries' },
  { name: 'args', signature: '() => string[]', note: 'CLI arguments array' },
  { name: 'arg_count', signature: '() => number', note: 'Number of CLI arguments' },
  { name: 'exit', signature: '(code: number) => never', note: 'Terminate process with exit code' },
  { name: 'read_file', signature: '(path: string) => string', note: 'Read UTF-8 file (prefer FS module)' },
  { name: 'write_file', signature: '(path: string, content: string) => void', note: 'Write UTF-8 file (prefer FS module)' },
  { name: 'requestAnimationFrame', signature: '(cb: (ts: number) => void) => number', note: 'Schedule next animation frame' },
  { name: 'setInterval', signature: '(cb: () => void, ms: number) => number', note: 'Repeating timer' },
  { name: 'clearInterval', signature: '(id: number) => void', note: 'Cancel repeating timer' },
  { name: 'setTimeout', signature: '(cb: () => void, ms: number) => number', note: 'One-shot timer' },
  { name: 'clearTimeout', signature: '(id: number) => void', note: 'Cancel one-shot timer' },
];

function escapeMdCell(value: string): string {
  return value
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .replace(/\s+/g, ' ')
    .trim();
}

function renderModuleSection(mod: StdLibModuleDoc): string {
  const isPrelude = (PRELUDE_STDLIB_MODULES as readonly string[]).includes(mod.id);
  const scopeTag = isPrelude ? 'Global Prelude' : `Explicit \`import ${mod.id}\``;
  const lines: string[] = [];

  lines.push(`### \`${mod.name}\` — ${scopeTag}`);
  lines.push('');
  lines.push(`> **Category:** ${mod.category} — ${escapeMdCell(mod.tagline)}`);
  lines.push('');

  if (mod.typeDefinition && mod.typeDefinition.trim()) {
    const defLines = mod.typeDefinition.trim().split('\n');
    const compactDef = defLines.length > 24 ? [...defLines.slice(0, 24), '// ...'].join('\n') : mod.typeDefinition.trim();
    lines.push('```typelang');
    lines.push(compactDef);
    lines.push('```');
    lines.push('');
  }

  if (mod.functions.length > 0) {
    lines.push('| Function | Signature | Description |');
    lines.push('| --- | --- | --- |');
    for (const fn of mod.functions) {
      const desc = escapeMdCell(fn.description || '');
      const shortDesc = desc.length > 140 ? `${desc.slice(0, 137)}...` : desc;
      lines.push(`| \`${escapeMdCell(fn.name)}\` | \`${escapeMdCell(fn.signature)}\` | ${shortDesc} |`);
    }
    lines.push('');
  } else {
    lines.push('_No documented functions._');
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Generate concise project-level AGENTS.md pointing coding agents to project
 * layout, CLI commands, essential language rules, and the full reference doc.
 */
export function generateProjectAgentsMarkdown(opts: ProjectAgentDocOptions): string {
  const version = opts.version || TYPELANG_VERSION;
  const aliasLine = opts.configureAlias
    ? `- **Path Alias:** \`@/*\` → \`${opts.aliasTarget || 'src/*'}\``
    : '- **Path Alias:** disabled (use relative imports like `./helper`)';

  return `# AGENTS.md — ${opts.projectName}

This is a **TypeLang v${version}** project. **TypeLang is NOT TypeScript or JavaScript** — it is a distinct statically typed functional + imperative language with its own lexer, parser, type checker, Core IR, and native C11 / LLVM / JS backends.

Before writing or modifying \`.tl\` files, read **[docs/TYPELANG_REFERENCE.md](docs/TYPELANG_REFERENCE.md)** for the full syntax, scoping rules, standard library signatures, and runtime/compiler reference.

## Project Layout

- **Manifest:** \`${opts.manifestFilename}\`
- **Entrypoint:** \`${opts.entry}\`
${aliasLine}
- **Language Reference:** \`docs/TYPELANG_REFERENCE.md\`

## Common Commands

\`\`\`bash
typelang check --strict                     # Type-check all imported modules
typelang run                                # Check and execute entrypoint
typelang run --watch                        # Re-run on file changes
typelang build --target native --backend c  # Compile standalone native binary (via C11/gcc)
typelang build --target js -o dist/app.js   # Compile JavaScript bundle
typelang fmt                                # Format .tl source files
typelang docs                               # Inspect documentation / signatures
\`\`\`

## Quick Rules (Read Full Reference for Details)

1. **Explicit imports required** for non-prelude stdlib modules (\`Math\`, \`JSON\`, \`FS\`, \`OS\`, \`Raylib\`, \`ImGui\`, \`Time\`, \`HTTP\`, \`Async\`, etc.). Only \`Array\`, \`String\`, \`Map\`, \`Set\`, \`Option\`/\`Some\`/\`None\`, \`Result\`/\`Ok\`/\`Err\`, and core prelude intrinsics are globally available.
2. **Immutability by default:** use \`let\` for bindings and \`let mut\` only when reassigning.
3. **Exhaustive \`match\`:** sum types (GADTs) require covering every variant.
4. **No Node/TS globals:** do not use \`console.log\`, \`Math.PI\` without \`import Math\`, \`undefined\`, \`null\`, \`interface\`, \`class\`, or \`export default\`.
5. **Raylib & ImGui are 2D rasterizers:** build 3D visuals with camera projection + \`Raylib.drawTriangle\` / \`drawLine\`. Always gate world mouse/key handling behind \`!ImGui.wantCaptureMouse()\` and \`!ImGui.wantCaptureKeyboard()\`.
6. **Headless native testing:** run compiled Raylib/ImGui binaries with \`TL_HEADLESS=1 TL_HEADLESS_FRAMES=3 TL_SAVE_FRAME=frame.ppm ./app\`.
`;
}

/**
 * Generate the complete, canonical TypeLang language & standard library
 * reference for AI coding agents working inside a TypeLang project.
 */
export function generateTypeLangReferenceMarkdown(opts?: { version?: string }): string {
  const version = opts?.version || TYPELANG_VERSION;

  const preludeTypesList = Array.from(PRELUDE_STDLIB_TYPES).map(t => `\`${t}\``).join(', ');
  const preludeCtorsList = Array.from(PRELUDE_STDLIB_CTORS).map(c => `\`${c}\``).join(', ');
  const preludeModsList = PRELUDE_STDLIB_MODULES.map(m => `\`${m}\``).join(', ');
  const explicitModsList = EXPLICIT_IMPORT_STDLIB_MODULES.map(m => `\`${m}\``).join(', ');

  const explicitTypeRows = Array.from(EXPLICIT_STDLIB_TYPES.entries())
    .map(([sym, mod]) => `| \`${sym}\` | \`import ${mod}\` |`)
    .join('\n');
  const explicitCtorRows = Array.from(EXPLICIT_STDLIB_CTORS.entries())
    .map(([sym, mod]) => `| \`${sym}\` | \`import ${mod}\` |`)
    .join('\n');

  const preludeIntrinsicRows = PRELUDE_GLOBAL_FUNCTIONS
    .map(fn => `| \`${fn.name}\` | \`${fn.signature}\` | ${fn.note} |`)
    .join('\n');

  // Group stdlib modules in a deterministic, readable order.
  const categoryOrder: ReadonlyArray<StdLibModuleDoc['category']> = [
    'Core',
    'Monad',
    'Algebraic',
    'Runtime',
    'Concurrency',
  ];

  const groupedSections: string[] = [];
  for (const cat of categoryOrder) {
    const mods = STDLIB_MODULES.filter(m => m.category === cat);
    if (mods.length === 0) continue;
    groupedSections.push(`## Stdlib: ${cat} Modules\n`);
    for (const mod of mods) {
      groupedSections.push(renderModuleSection(mod));
    }
  }

  // Catch any module whose category was not listed above.
  const uncategorized = STDLIB_MODULES.filter(m => !categoryOrder.includes(m.category));
  if (uncategorized.length > 0) {
    groupedSections.push('## Stdlib: Other Modules\n');
    for (const mod of uncategorized) {
      groupedSections.push(renderModuleSection(mod));
    }
  }

  const totalFunctions = STDLIB_MODULES.reduce((acc, m) => acc + m.functions.length, 0);

  return `# TypeLang Language & Standard Library Reference (v${version})

> Auto-generated by \`typelang init\` from the canonical TypeLang stdlib registry (${STDLIB_MODULES.length} modules, ${totalFunctions} documented functions).

---

## 1. Identity — Read This First

**TypeLang is NOT TypeScript and NOT JavaScript.**
It is a distinct statically typed language that supports both functional programming (GADTs, exhaustive \`match\`, Hindley-Milner-style inference, \`do\` notation, algebraic abstractions) and practical systems/app programming (mutable locals, loops, modules, native C11/LLVM compilation, 2D \`Raylib\` + \`ImGui\` graphics).

File extension: \`.tl\` (also accepts \`.typelang\`).

---

## 2. Syntax & Grammar Essentials

### Comments & Doc Comments
- Line comment: \`// comment\`
- Block comment: \`/* comment */\`
- Doc comment: \`/// Attached to next function, type, or export\`

### Bindings & Primitive Types
\`\`\`typelang
let x = 42;                  // immutable (preferred)
let mut count = 0;           // mutable local binding
count = count + 1;

let name: string = "TypeLang";
let active: boolean = true;
let pi: number = 3.14159;    // unified numeric type (float64 / int fast paths)
\`\`\`
Primitive type names: \`number\`, \`string\`, \`boolean\`, \`void\`, \`any\`.

### Records, Tuples, Arrays & Type Aliases
\`\`\`typelang
type Vec3 = { x: number, y: number, z: number };
type Pair<a, b> = (a, b);

let p: Vec3 = { x: 1, y: 2, z: 3 };
let xs: number[] = [1, 2, 3];
xs.push(4);
let first = xs[0];
let len = xs.length;
let pair: (number, string) = (1, "one");
\`\`\`

### Sum Types / GADTs & Generics
\`\`\`typelang
type Expr<a> =
  | Lit(val: number): Expr<number>
  | Add(left: Expr<number>, right: Expr<number>): Expr<number>
  | Flag(on: boolean): Expr<boolean>;

type Mode =
  | Title
  | Playing
  | Paused;
\`\`\`
Zero-payload constructors can be written bare (\`Title\`) or with \`(): Type\`.

### Functions, Lambdas & \`where\` Clauses
\`\`\`typelang
/// Exported pure function
export function add(a: number, b: number): number {
  return a + b;
}

// Generic function with last-expression implicit return
function identity<a>(x: a): a {
  x
}

// Anonymous function expressions (both forms supported)
let double = (x: number) => x * 2;
let step = fn(dt: number) {
  count = count + dt;
};

// Local bindings with where clause
function clamp01(v: number): number {
  return clamped;
} where {
  let lo = if (v < 0) 0 else v;
  let clamped = if (lo > 1) 1 else lo;
}
\`\`\`

### Control Flow
\`\`\`typelang
// if / else works as both statement and expression
let label = if (count > 0) "non-zero" else "zero";

// Standard loops
for (let mut i = 0; i < 10; i = i + 1) {
  if (i == 5) { continue; }
  if (i == 8) { break; }
  println(i);
}

while (count < 10) {
  count = count + 1;
}

// C-style switch
switch (count) {
  case 0:
    println("zero");
  default:
    println("other");
}
\`\`\`

### Exhaustive Pattern Matching (\`match\`)
\`\`\`typelang
let msg = match (mode) {
  Title => "Press Start"
  Playing => "In Game"
  Paused => "Paused"
};

let safeVal = match (opt) {
  Some(v) if v > 0 => v
  Some(_) => 0
  None => -1
};
\`\`\`
- \`match\` checks exhaustiveness over GADTs and sum types.
- Supports literal patterns, tuple patterns, record patterns, nested constructors, rest patterns, wildcard \`_\`, and \`if\` guards.

### Monadic \`do\` Notation
\`\`\`typelang
import Option;

let result = do(Option) {
  a <- Some(10);
  b <- Some(32);
  pure a + b;
};
\`\`\`
Works with any module exporting \`flatMap\` and \`pure\` (\`Option\`, \`Result\`, \`Either\`, \`Validation\`, \`Reader\`, \`Writer\`, \`State\`, \`IO\`, \`Task\`, \`Async\`).

### Modules, Exports, Imports & Extern
\`\`\`typelang
import Math;                        // explicit stdlib module import
import { sin, cos } from "Math";    // named import from stdlib
import Option.{ Some, getOrElse };  // selective dot-brace import
import { vec3 } from "@/math";      // project alias import (@/* -> src/*)
import { clamp } from "./utils";    // relative local module import

export type Color = { r: number, g: number, b: number };
export function rgb(r: number, g: number, b: number): Color {
  return { r: r, g: g, b: b };
}

extern function custom_c_fn(x: number): number;
\`\`\`
- Unexported declarations are private to their file.
- Circular imports are rejected by the module resolver.
- Single-file \`module Name { export ... }\` blocks are also supported.

---

## 3. Manifest & Project Resolution

Supported manifests: \`typelang.toml\` or \`typelang.jsonc\` (JSON with comments).

\`\`\`toml
[package]
name = "my-app"
version = "0.1.0"
typelang = "${version}"
entry = "src/main.tl"

[paths]
"@/*" = "src/*"

[dependencies]
# pkg = { git = "https://github.com/user/repo.git", tag = "v1.0.0" }
\`\`\`

- \`@/*\` resolves relative to the configured target directory (typically \`src/*\`).
- Local imports omit \`.tl\` (e.g., \`@/blocks\` resolves to \`src/blocks.tl\`).

---

## 4. Scoping Rules — Global Prelude vs Explicit Imports

### Always Available (No Import Needed)
- **Prelude stdlib modules:** ${preludeModsList}
- **Prelude sum types:** ${preludeTypesList}
- **Prelude value constructors:** ${preludeCtorsList}

### Global Prelude Intrinsics
| Name | Signature | Purpose |
| --- | --- | --- |
${preludeIntrinsicRows}

### Explicit Import Required
These modules **must** be imported explicitly (e.g., \`import Math;\` or \`import Raylib;\`):
${explicitModsList}

| Symbol | Required Import |
| --- | --- |
${explicitTypeRows}
${explicitCtorRows}

---

## 5. Compiler Pipeline, Backends & Native Runtime

Pipeline stages: **Lexer → Parser → Module Resolver → Type Checker → Core IR → Backend**

| Target | Command | Notes |
| --- | --- | --- |
| Tree-walk Interpreter | \`typelang run\` | Fast edit-check-run loop; Raylib/ImGui run headless stub logs in Node CLI |
| Native C11 Binary | \`typelang build --target native --backend c -o app\` | Compiles Core IR → C11 via \`gcc\` with bundled \`runtime/tl_llvm_runtime.c\` |
| Native LLVM Binary | \`typelang build --target native --backend llvm -o app\` | Requires \`clang\` 15+ installed |
| JavaScript | \`typelang build --target js -o dist/app.js\` | Browser/Node JS bundle |
| Core IR Inspection | \`typelang core <file>\` | Prints lowered Core IR |

### Raylib & ImGui Runtime Rules (Critical)
- **\`Raylib\` is a 2D software rasterizer** (C11/X11 native & HTML5 Canvas in Playground). There is **no built-in 3D API** (\`beginMode3D\`, \`drawCube\`, etc. do not exist). Build 3D engines via software projection, near-plane clipping, backface culling, painter depth sort, and \`Raylib.drawTriangle\` / \`Raylib.drawLine\`.
- **Overlay input gating:** always guard world click/keyboard actions with \`!ImGui.wantCaptureMouse()\` and \`!ImGui.wantCaptureKeyboard()\` when drawing \`ImGui\` windows over a \`Raylib\` scene.
- **Documented \`Raylib\` key/mouse constants:** \`KEY_SPACE\`, \`KEY_ENTER\`, \`KEY_ESCAPE\`, \`KEY_BACKSPACE\`, \`KEY_TAB\`, \`KEY_RIGHT\`, \`KEY_LEFT\`, \`KEY_DOWN\`, \`KEY_UP\`, \`KEY_SHIFT\`, \`KEY_CTRL\`, \`KEY_W\`, \`KEY_A\`, \`KEY_S\`, \`KEY_D\`, \`KEY_Q\`, \`KEY_E\`, \`KEY_R\`, \`KEY_Z\`, \`KEY_X\`, \`KEY_C\`, \`KEY_P\`, \`MOUSE_LEFT\`, \`MOUSE_RIGHT\`, \`MOUSE_MIDDLE\`.
- **Do not reference unmapped keys** (like \`KEY_1\`..\`KEY_9\` or \`KEY_F3\`) — they are not defined on \`Raylib\`.
- **Native headless verification env vars** (supported by compiled C11 binary):
  - \`TL_HEADLESS=1\` — run without opening an X11 window
  - \`TL_HEADLESS_FRAMES=<N>\` — execute \`N\` frames in \`Raylib.runLoop\` (default \`1\`)
  - \`TL_SAVE_FRAME=<path.ppm>\` — write binary P6 PPM screenshot after each frame

---

## 6. CLI Commands

| Command | Purpose |
| --- | --- |
| \`typelang init [--format toml\\|jsonc] [--no-agent-docs]\` | Initialize project manifest, starter files, \`AGENTS.md\`, and \`docs/TYPELANG_REFERENCE.md\` |
| \`typelang check [--strict] [--watch]\` | Type-check project and imported modules |
| \`typelang run [file] [--watch]\` | Type-check and execute entrypoint |
| \`typelang build [--target native\\|js] [--backend c\\|llvm] [-o out]\` | Compile project to native executable or JS |
| \`typelang fmt [file]\` | Format TypeLang source files |
| \`typelang core [file]\` | Inspect lowered Core IR |
| \`typelang docs [module]\` | View stdlib documentation |
| \`typelang install <git-spec>\` | Add & lock a Git dependency |
| \`typelang upgrade [-i] [version]\` | Check/install TypeLang CLI versions interactively |
| \`typelang use [-i] [version]\` | Switch active TypeLang version & check project compatibility |
| \`typelang repl\` | Interactive TypeLang REPL |

---

## 7. Common Agent Gotchas (Checklist)

1. **Forgetting \`import Math;\`, \`import Raylib;\`, or \`import ImGui;\`:** non-prelude modules fail strict type-checking if not explicitly imported.
2. **Writing TypeScript syntax:** avoid \`interface\`, \`class\`, \`enum\`, \`const\`, \`var\`, \`export default\`, \`null\`, \`undefined\`, \`??\`, \`?.\`, \`as\`, or \`console.log\`.
3. **Mutating a \`let\` binding:** reassigning requires \`let mut\`.
4. **Non-exhaustive \`match\`:** every constructor of a sum type / GADT must be handled (or add a trailing \`_\` arm where appropriate).
5. **Non-string in \`concat\` or \`drawText\`:** wrap numbers/booleans with \`to_string(val)\`.
6. **Assuming Node globals in \`.tl\`:** use \`FS\`, \`OS\`, \`Path\`, \`Time\`, \`HTTP\`, \`JSON\` stdlib modules instead of \`process\`, \`Buffer\`, \`fs\`, or \`Date.now()\`.
7. **Passing strings/arrays to \`Raylib\`/\`ImGui\` incorrectly:** \`ImGui.combo\` and \`ImGui.tabBar\` expect \`string[]\`; \`ImGui.plotLines\` / \`plotHistogram\` expect \`number[]\`.
8. **Hot-loop performance in native C:** avoid allocating records/strings inside tight inner loops; prefer flat 1D numeric arrays, numeric IDs, and cached buffers.
9. **Wrong screenshot env var:** use \`TL_SAVE_FRAME=out.ppm\`, not \`TL_SCREENSHOT_PPM\`.
10. **Using unmapped \`Raylib\` keys:** stick to the documented \`KEY_*\` and \`MOUSE_*\` list above.
11. **Trailing commas in imports or record types:** omit trailing commas in \`import { a, b }\` and \`type Rec = { x: number, y: number }\`.
12. **\`switch\` is expression-based:** write \`return switch (x) { case 1: "one" default: "other" }\` without \`return\` or \`;\` inside arms.
13. **Mutable record fields:** declare fields you reassign with \`mut\` (e.g., \`type Cam = { mut x: number, mut y: number }\`).
14. **Avoid shadowing stdlib filenames:** do not name a local file \`math.tl\` (use \`vec.tl\`), and note \`Math.tan\` is not built-in (\`Math.sin(a) / Math.cos(a)\`).

---

${groupedSections.join('\n').trim()}
`;
}
