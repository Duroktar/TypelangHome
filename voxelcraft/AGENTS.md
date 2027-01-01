# AGENTS.md — voxelcraft

This is a **TypeLang v0.11.0** project. **TypeLang is NOT TypeScript or JavaScript** — it is a distinct statically typed functional + imperative language with its own lexer, parser, type checker, Core IR, and native C11 / LLVM / JS backends.

Before writing or modifying `.tl` files, read **[docs/TYPELANG_REFERENCE.md](docs/TYPELANG_REFERENCE.md)** for the full syntax, scoping rules, standard library signatures, and runtime/compiler reference.

## Project Layout

- **Manifest:** `typelang.toml`
- **Entrypoint:** `src/main.tl`
- **Path Alias:** `@/*` → `src/*`
- **Language Reference:** `docs/TYPELANG_REFERENCE.md`

## Common Commands

```bash
typelang check --strict                     # Type-check all imported modules
typelang run                                # Check and execute entrypoint
typelang run --watch                        # Re-run on file changes
typelang build --target native --backend c  # Compile standalone native binary (via C11/gcc)
typelang build --target js -o dist/app.js   # Compile JavaScript bundle
typelang fmt                                # Format .tl source files
typelang docs                               # Inspect documentation / signatures
```

## Quick Rules (Read Full Reference for Details)

1. **Explicit imports required** for non-prelude stdlib modules (`Math`, `JSON`, `FS`, `OS`, `Raylib`, `ImGui`, `Time`, `HTTP`, `Async`, etc.). Only `Array`, `String`, `Map`, `Set`, `Option`/`Some`/`None`, `Result`/`Ok`/`Err`, and core prelude intrinsics are globally available.
2. **Immutability by default:** use `let` for bindings and `let mut` only when reassigning.
3. **Exhaustive `match`:** sum types (GADTs) require covering every variant.
4. **No Node/TS globals:** do not use `console.log`, `Math.PI` without `import Math`, `undefined`, `null`, `interface`, `class`, or `export default`.
5. **Raylib & ImGui are 2D rasterizers:** build 3D visuals with camera projection + `Raylib.drawTriangle` / `drawLine`. Always gate world mouse/key handling behind `!ImGui.wantCaptureMouse()` and `!ImGui.wantCaptureKeyboard()`.
6. **Headless native testing:** run compiled Raylib/ImGui binaries with `TL_HEADLESS=1 TL_HEADLESS_FRAMES=3 TL_SAVE_FRAME=frame.ppm ./app`.
