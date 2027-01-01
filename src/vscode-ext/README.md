# TypeLang for VS Code

Language support and incremental Language Server for **TypeLang** (`.tl`).

## Features

- **Incremental Language Server** — Content-hash cutoff caches untouched modules, reverse-dependency invalidation rechecks only affected files, and trailing debounce (140ms with a 500ms max-wait cap) keeps typing responsive.
- **Cross-File Refactoring & Navigation** — Go to definition, find all references (`Shift+F12`), cross-file rename (`F2`) with prepare validation, hover type signatures, and module-aware autocompletion across local files and project manifests (`typelang.toml`, `typelang.jsonc`, `typelang.json`).
- **Signature Help, Formatting & Quick Fixes** — Parameter hints inside calls, document formatting (`Shift+Alt+F`), and lightbulb quick fixes including missing-import suggestions from sibling workspace exports.
- **Live Diagnostics** — Single-pass workspace type checking and syntax diagnostics without redundant re-checks on valid files.
- **Integrated DAP Debugger** — Step through TypeLang source code in VS Code with line and conditional breakpoints, exception breaks (`all` / `uncaught`), call stacks, `Locals` / `Closure` / `Module` scopes, expandable values, hover evaluation, and Watch expressions.
- **TextMate Syntax Highlighting** — Highlighting and language configuration for `.tl` files including GADTs, pattern matching, generics, module imports, strings, comments, folding, and bracket pairing.

## Debugging

Press `F5` in any open `.tl` file or workspace containing a TypeLang manifest (`typelang.toml`, `typelang.jsonc`, `typelang.json`), or generate `.vscode/launch.json` using the built-in presets:

- **TypeLang: Debug Active File** — Launches the active `.tl` file.
- **TypeLang: Debug Project Entry** — Launches the project entry resolved from the workspace manifest.

You can also debug from the terminal with the CLI:

```bash
typelang debug src/main.tl --break 10
typelang debug src/main.tl --dap
```

## Installation

### From the CLI

```bash
code --install-extension typelang-vscode-ext-0.11.0.vsix
```

### From the VS Code UI

1. Open the **Extensions** sidebar (`Ctrl+Shift+X` / `Cmd+Shift+X`).
2. Click the `...` menu in the top-right corner.
3. Choose **Install from VSIX...** and select `typelang-vscode-ext-0.11.0.vsix`.
4. Reload VS Code if prompted.

## Requirements

- Visual Studio Code `^1.75.0` (or VSCodium / compatible forks).
