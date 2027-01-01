// ============================================================================
// TypeLang CLI - Graphics Runtime Runner (Native Window / Web Preview / Headless)
// ============================================================================

import fs from 'fs';
import path from 'path';
import os from 'os';
import http from 'http';
import { spawnSync, spawn } from 'child_process';
import chalk from 'chalk';
import { Program } from '../lang/ast';
import { CoreLowerer } from '../lang/core_lower';
import { CoreLLVMCodeGen } from '../lang/core_codegen_llvm';
import { CoreCCodeGen } from '../lang/core_codegen_c';
import { JSCodeGenerator } from '../lang/codegen_js';
import { CommandContext } from './types';
import { icons } from './terminal';

function nodeUsesGraphics(node: unknown, seen = new Set<unknown>()): boolean {
  if (!node || typeof node !== 'object') return false;
  if (seen.has(node)) return false;
  seen.add(node);

  if (Array.isArray(node)) {
    return node.some(item => nodeUsesGraphics(item, seen));
  }

  const rec = node as Record<string, unknown>;
  if (rec.kind === 's_import' && Array.isArray(rec.modulePath)) {
    if (rec.modulePath.some(seg => seg === 'Raylib' || seg === 'ImGui')) {
      return true;
    }
  }
  if (rec.kind === 'e_var' && typeof rec.name === 'string') {
    if (
      rec.name === 'Raylib' ||
      rec.name === 'ImGui' ||
      rec.name.startsWith('Raylib_') ||
      rec.name.startsWith('ImGui_')
    ) {
      return true;
    }
  }

  for (const [k, v] of Object.entries(rec)) {
    if (k === 'loc' || k === 'resolvedType') continue;
    if (nodeUsesGraphics(v, seen)) return true;
  }
  return false;
}

export function programUsesGraphics(ast: Program): boolean {
  return nodeUsesGraphics(ast.statements);
}

function findRuntimeC(): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'runtime', 'tl_llvm_runtime.c'),
    path.resolve(path.dirname(process.argv[1] || ''), '..', 'runtime', 'tl_llvm_runtime.c'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function findCompilerBin(names: string[]): string | null {
  for (const cmd of names) {
    try {
      const res = spawnSync(cmd, ['--version'], { encoding: 'utf8', timeout: 3000 });
      if (res.status === 0) return cmd;
    } catch {
      // keep probing
    }
  }
  return null;
}

function hasDesktopDisplay(): boolean {
  if (process.platform === 'darwin' || process.platform === 'win32') return true;
  return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export async function runGraphicsWebPreview(ast: Program, title: string): Promise<number> {
  const jsCode = new JSCodeGenerator().generate(ast, { target: 'browser', includePrelude: true });
  const safeScript = jsCode.replace(/<\/script>/gi, '<\\/script>');
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — TypeLang Preview</title>
  <style>
    html, body {
      margin: 0;
      min-height: 100%;
      background: radial-gradient(circle at top, #0f172a 0%, #050914 70%);
      color: #e2e8f0;
      font-family: Inter, system-ui, -apple-system, sans-serif;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
    }
    #app-root { width: 100%; display: flex; justify-content: center; }
    #tl-error-banner {
      display: none;
      margin-top: 12px;
      padding: 10px 14px;
      border-radius: 8px;
      background: rgba(239, 68, 68, 0.16);
      border: 1px solid rgba(239, 68, 68, 0.45);
      color: #fecaca;
      font-family: monospace;
      font-size: 13px;
      max-width: 780px;
      white-space: pre-wrap;
    }
  </style>
</head>
<body>
  <div id="app-root"></div>
  <pre id="tl-error-banner"></pre>
  <script>
    window.addEventListener("error", function(ev) {
      var el = document.getElementById("tl-error-banner");
      if (el) {
        el.style.display = "block";
        el.textContent = "Runtime error: " + (ev.message || String(ev.error || ev));
      }
    });
  </script>
  <script>
${safeScript}
  </script>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0];
    if (reqPath === '/' || reqPath === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const url = `http://127.0.0.1:${port}/`;
  console.log(chalk.cyan(`${icons.info} TypeLang Canvas/ImGui live preview running at `) + chalk.bold.underline(url));
  console.log(chalk.dim('  Press Ctrl+C to stop the preview server.'));

  return await new Promise<number>((resolve) => {
    let closed = false;
    const shutdown = () => {
      if (closed) return;
      closed = true;
      process.off('SIGINT', onSig);
      process.off('SIGTERM', onSig);
      server.close(() => resolve(0));
    };
    const onSig = () => {
      console.log(chalk.dim('\nStopping preview server...'));
      shutdown();
    };
    process.on('SIGINT', onSig);
    process.on('SIGTERM', onSig);
  });
}

export async function runGraphicsNativeWindow(ast: Program, forceNative: boolean): Promise<number | null> {
  const runtimePath = findRuntimeC();
  if (!runtimePath) {
    if (forceNative) {
      console.error(chalk.red(`${icons.error} Native runtime file tl_llvm_runtime.c not found.`));
      return 1;
    }
    return null;
  }

  const localClang = path.join(os.homedir(), '.local', 'bin', 'clang');
  const clangCc = findCompilerBin(['clang', localClang, '/usr/bin/clang', '/usr/local/bin/clang', '/opt/homebrew/bin/clang']);
  const gccCc = findCompilerBin(['gcc', 'cc', '/usr/bin/gcc', '/usr/local/bin/gcc']);

  if (!clangCc && !gccCc) {
    if (forceNative) {
      console.error(chalk.red(`${icons.error} No native C compiler (clang or gcc) found.`));
      return 1;
    }
    return null;
  }

  const coreProgram = new CoreLowerer().lower(ast);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-gfx-'));
  const binPath = path.join(tmpDir, process.platform === 'win32' ? 'app.exe' : 'app');

  try {
    if (clangCc) {
      const irPath = path.join(tmpDir, 'program.ll');
      fs.writeFileSync(irPath, new CoreLLVMCodeGen().generate(coreProgram, { target: 'native' }), 'utf8');
      const args = [
        '-O2',
        '-Wno-override-module',
        irPath,
        runtimePath,
        '-lm',
        ...(process.platform !== 'win32' ? ['-lpthread'] : []),
        ...(process.platform === 'linux' ? ['-ldl'] : []),
        '-o',
        binPath,
      ];
      const ccRes = spawnSync(clangCc, args, { encoding: 'utf8' });
      if (ccRes.status !== 0) {
        if (forceNative) {
          console.error(chalk.red(`${icons.error} Native LLVM link failed (${clangCc}):\n${ccRes.stderr || ''}`));
          return 1;
        }
        return null;
      }
    } else if (gccCc) {
      const cPath = path.join(tmpDir, 'program.c');
      fs.writeFileSync(cPath, new CoreCCodeGen().generate(coreProgram), 'utf8');
      const args = [
        '-std=c11',
        '-O2',
        `-I${path.dirname(runtimePath)}`,
        cPath,
        runtimePath,
        '-lm',
        ...(process.platform !== 'win32' ? ['-lpthread'] : []),
        ...(process.platform === 'linux' ? ['-ldl'] : []),
        '-o',
        binPath,
      ];
      const ccRes = spawnSync(gccCc, args, { encoding: 'utf8' });
      if (ccRes.status !== 0) {
        if (forceNative) {
          console.error(chalk.red(`${icons.error} Native C11 link failed (${gccCc}):\n${ccRes.stderr || ''}`));
          return 1;
        }
        return null;
      }
    }

    return await new Promise<number>((resolve) => {
      const child = spawn(binPath, [], { stdio: 'inherit', env: process.env });
      child.on('exit', (code, signal) => {
        if (signal === 'SIGINT' || signal === 'SIGTERM') {
          resolve(0);
          return;
        }
        resolve(code ?? 0);
      });
      child.on('error', (err) => {
        console.error(chalk.red(`${icons.error} Failed to launch native window: ${err.message}`));
        resolve(1);
      });
    });
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  }
}

/**
 * Resolves interactive/headless execution mode for programs importing Raylib or ImGui.
 * Returns a process exit code if handled natively or via web preview, or `null` to run
 * via the caller's selected headless interpreter/evaluator engine.
 */
export async function maybeRunGraphicsProgram(
  ast: Program,
  title: string,
  ctx: CommandContext
): Promise<number | null> {
  if (!programUsesGraphics(ast)) return null;

  const forceHeadless =
    Boolean(ctx.flags.headless) ||
    process.env.TYPELANG_HEADLESS === '1' ||
    process.env.TL_HEADLESS === '1' ||
    Boolean(process.env.CI) ||
    !process.stdout.isTTY;

  const forceWeb = Boolean(ctx.flags.web);
  const forceNative = Boolean(ctx.flags.native);

  if (forceWeb) {
    return runGraphicsWebPreview(ast, title);
  }

  if (forceNative) {
    return runGraphicsNativeWindow(ast, true);
  }

  if (forceHeadless) {
    return null;
  }

  if (hasDesktopDisplay()) {
    const nativeRes = await runGraphicsNativeWindow(ast, false);
    if (nativeRes !== null) return nativeRes;
  }

  return runGraphicsWebPreview(ast, title);
}
