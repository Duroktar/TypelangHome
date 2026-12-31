// ============================================================================
// TypeLang LSP - Compiler Engine Selector (TypeScript <-> Native LLVM Binary)
// Pure Node module so LSP server and unit tests share exact resolution,
// JSON diagnostics parsing, and quick-fix generation logic.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

export type CompilerEngine = 'typescript' | 'native';

export interface CompilerEngineConfig {
  engine: CompilerEngine;
  nativePath?: string;
  fallbackToTypeScript?: boolean;
}

export interface EngineResolution {
  requested: CompilerEngine;
  effective: CompilerEngine;
  nativeBinary: string | null;
  nativeAvailable: boolean;
  fallbackReason: string | null;
  checkedAt: number;
}

export interface NativeDiagnostic {
  severity: 'error' | 'warning' | 'info';
  line: number;
  col: number;
  endLine: number;
  endCol: number;
  category: string;
  message: string;
}

export interface NativeCheckResult {
  ran: boolean;
  ok: boolean;
  structured: boolean;
  engineId: string | null;
  diagnostics: NativeDiagnostic[];
  stdout: string;
  stderr: string;
  exitCode: number | null;
  fallbackReason: string | null;
}

export interface ImmutableQuickFixEdit {
  title: string;
  line: number;
  replacementText: string;
}

export function normalizeEngine(value: unknown): CompilerEngine {
  return String(value || '').toLowerCase() === 'native' ? 'native' : 'typescript';
}

export function normalizeEngineConfig(raw: unknown): CompilerEngineConfig {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const compiler =
    obj.compiler && typeof obj.compiler === 'object'
      ? (obj.compiler as Record<string, unknown>)
      : obj;
  return {
    engine: normalizeEngine(compiler.engine),
    nativePath: typeof compiler.nativePath === 'string' ? compiler.nativePath.trim() : '',
    fallbackToTypeScript:
      typeof compiler.fallbackToTypeScript === 'boolean' ? compiler.fallbackToTypeScript : true,
  };
}

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (process.platform === 'win32') return true;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveNativeCompilerBinary(
  explicitPath?: string,
  env: NodeJS.ProcessEnv = process.env,
  existsCheck: (p: string) => boolean = isExecutableFile
): string | null {
  const candidates: string[] = [];
  const trimmedExplicit = explicitPath?.trim();
  if (trimmedExplicit) {
    candidates.push(trimmedExplicit);
  }
  const envBin = env.TYPELANG_NATIVE_BIN?.trim();
  if (envBin) {
    candidates.push(envBin);
  }

  const binName = process.platform === 'win32' ? 'typelang-native.exe' : 'typelang-native';
  const pathVar = env.PATH || '';
  for (const dir of pathVar.split(path.delimiter)) {
    const cleaned = dir.trim();
    if (cleaned) {
      candidates.push(path.join(cleaned, binName));
    }
  }

  const home = os.homedir();
  if (home) {
    candidates.push(path.join(home, '.local', 'bin', binName));
    candidates.push(path.join(home, '.local', 'share', 'typelang', 'bin', binName));
  }

  for (const candidate of candidates) {
    if (candidate && existsCheck(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function resolveEngineState(
  config: CompilerEngineConfig,
  options?: {
    env?: NodeJS.ProcessEnv;
    existsCheck?: (p: string) => boolean;
    now?: () => number;
  }
): EngineResolution {
  const now = options?.now ? options.now() : Date.now();
  const requested = normalizeEngine(config.engine);
  const nativeBinary = resolveNativeCompilerBinary(
    config.nativePath,
    options?.env,
    options?.existsCheck
  );
  const nativeAvailable = nativeBinary !== null;
  const allowFallback = config.fallbackToTypeScript !== false;

  if (requested === 'typescript') {
    return {
      requested,
      effective: 'typescript',
      nativeBinary,
      nativeAvailable,
      fallbackReason: null,
      checkedAt: now,
    };
  }

  if (nativeAvailable) {
    return {
      requested,
      effective: 'native',
      nativeBinary,
      nativeAvailable: true,
      fallbackReason: null,
      checkedAt: now,
    };
  }

  return {
    requested,
    effective: allowFallback ? 'typescript' : 'native',
    nativeBinary: null,
    nativeAvailable: false,
    fallbackReason: allowFallback
      ? 'Native TypeLang compiler binary not found (set typelang.compiler.nativePath or install typelang-native on PATH); falling back to TypeScript compiler.'
      : 'Native TypeLang compiler binary not found (set typelang.compiler.nativePath or install typelang-native on PATH).',
    checkedAt: now,
  };
}

function normalizeSeverity(raw: unknown): 'error' | 'warning' | 'info' {
  const s = String(raw || '').toLowerCase();
  if (s === 'warning' || s === 'warn') return 'warning';
  if (s === 'info' || s === 'hint') return 'info';
  return 'error';
}

function positiveInt(raw: unknown, fallback: number): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
}

/**
 * Parses `--check --json` output emitted by `typelang-native` (Pass 6+).
 * Returns `{ structured: true, diagnostics }` when valid JSON with a
 * `diagnostics` array is found, or `{ structured: false }` for legacy
 * Pass 5 binaries or non-JSON crashes so callers can fall back cleanly.
 */
export function parseNativeDiagnosticsOutput(
  stdout: string,
  stderr: string,
  exitCode: number | null
): Omit<NativeCheckResult, 'stdout' | 'stderr' | 'exitCode'> {
  const lines = stdout
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);

  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.startsWith('{') || !line.endsWith('}')) continue;
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.diagnostics)) {
        continue;
      }
      const diagnostics: NativeDiagnostic[] = parsed.diagnostics
        .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
        .map(d => {
          const lineNum = positiveInt(d.line, 1);
          const colNum = positiveInt(d.col, 1);
          const endLineNum = positiveInt(d.endLine, lineNum);
          const endColNum = positiveInt(d.endCol, colNum + 1);
          return {
            severity: normalizeSeverity(d.severity),
            line: lineNum,
            col: colNum,
            endLine: endLineNum,
            endCol: endColNum > colNum || endLineNum > lineNum ? endColNum : colNum + 1,
            category: typeof d.category === 'string' ? d.category : 'native',
            message: typeof d.message === 'string' ? d.message : 'Native compiler diagnostic',
          };
        });
      const hasError = diagnostics.some(d => d.severity === 'error');
      const ok = typeof parsed.ok === 'boolean' ? parsed.ok : !hasError;
      return {
        ran: true,
        ok,
        structured: true,
        engineId: typeof parsed.engine === 'string' ? parsed.engine : 'typelang-native',
        diagnostics,
        fallbackReason: null,
      };
    } catch {
      // Keep scanning other lines
    }
  }

  return {
    ran: exitCode !== null,
    ok: exitCode === 0,
    structured: false,
    engineId: null,
    diagnostics: [],
    fallbackReason:
      exitCode === 0
        ? null
        : stderr.trim() ||
          `Native compiler exited with code ${exitCode ?? 'unknown'} without JSON diagnostics.`,
  };
}

/**
 * Pure helper computing a Quick Fix edit that changes `let name = ...`
 * to `let mut name = ...` when a diagnostic reports immutable reassignment.
 */
export function computeImmutableToMutFix(
  sourceText: string,
  diagnosticMessage: string,
  beforeLine1Based: number
): ImmutableQuickFixEdit | null {
  const match = diagnosticMessage.match(
    /(?:Cannot reassign immutable (?:binding|variable)|immutable (?:binding|variable))\s+['"`]([A-Za-z_][A-Za-z0-9_]*)['"`]/i
  );
  if (!match) return null;
  const ident = match[1];
  const lines = sourceText.split(/\r?\n/);
  const maxIdx = Math.min(lines.length - 1, Math.max(0, beforeLine1Based - 1));
  const declRe = new RegExp(`^(\\s*)let\\s+(?!mut\\b)(${ident})\\b`);

  for (let i = maxIdx; i >= 0; i--) {
    const lineText = lines[i];
    if (declRe.test(lineText)) {
      return {
        title: `Make '${ident}' mutable (let mut ${ident})`,
        line: i + 1,
        replacementText: lineText.replace(declRe, `$1let mut $2`),
      };
    }
  }
  return null;
}

/**
 * Executes the native self-hosted compiler binary with `--check --json`
 * against a source file. Falls back cleanly when using older Pass 5 binaries
 * or when execution fails.
 */
export function runNativeCompilerCheck(
  binaryPath: string,
  filePath: string,
  cwd?: string
): NativeCheckResult {
  try {
    const res = spawnSync(binaryPath, ['--check', '--json', filePath], {
      cwd: cwd || path.dirname(filePath),
      encoding: 'utf8',
      timeout: 3000,
    });
    const stdout = res.stdout || '';
    const stderr = res.stderr || '';
    if (res.error) {
      return {
        ran: false,
        ok: false,
        structured: false,
        engineId: null,
        diagnostics: [],
        stdout,
        stderr,
        exitCode: res.status,
        fallbackReason: `Failed to invoke native compiler (${binaryPath}): ${res.error.message}`,
      };
    }
    const parsed = parseNativeDiagnosticsOutput(stdout, stderr, res.status);
    return {
      ...parsed,
      stdout,
      stderr,
      exitCode: res.status,
    };
  } catch (err: any) {
    return {
      ran: false,
      ok: false,
      structured: false,
      engineId: null,
      diagnostics: [],
      stdout: '',
      stderr: '',
      exitCode: null,
      fallbackReason: `Native compiler execution error: ${err?.message || String(err)}`,
    };
  }
}

/**
 * Non-blocking async variant of `runNativeCompilerCheck` for the LSP server
 * so native checking never stalls hover/completion/didChange on the event loop.
 */
export function runNativeCompilerCheckAsync(
  binaryPath: string,
  filePath: string,
  cwd?: string,
  timeoutMs = 3000,
  signal?: AbortSignal
): Promise<NativeCheckResult> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({
        ran: false,
        ok: false,
        structured: false,
        engineId: null,
        diagnostics: [],
        stdout: '',
        stderr: '',
        exitCode: null,
        fallbackReason: 'Native compiler check superseded by a newer edit.',
      });
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let child: ReturnType<typeof spawn> | null = null;

    const finish = (result: NativeCheckResult) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      resolve(result);
    };

    const killChild = () => {
      if (child && !child.killed) {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    };

    const onAbort = () => {
      killChild();
      finish({
        ran: false,
        ok: false,
        structured: false,
        engineId: null,
        diagnostics: [],
        stdout,
        stderr,
        exitCode: null,
        fallbackReason: 'Native compiler check superseded by a newer edit.',
      });
    };

    try {
      child = spawn(binaryPath, ['--check', '--json', filePath], {
        cwd: cwd || path.dirname(filePath),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err: any) {
      finish({
        ran: false,
        ok: false,
        structured: false,
        engineId: null,
        diagnostics: [],
        stdout: '',
        stderr: '',
        exitCode: null,
        fallbackReason: `Native compiler execution error: ${err?.message || String(err)}`,
      });
      return;
    }

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    timer = setTimeout(() => {
      killChild();
      finish({
        ran: false,
        ok: false,
        structured: false,
        engineId: null,
        diagnostics: [],
        stdout,
        stderr,
        exitCode: null,
        fallbackReason: `Native compiler timed out after ${timeoutMs}ms.`,
      });
    }, timeoutMs);

    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', (err: Error) => {
      finish({
        ran: false,
        ok: false,
        structured: false,
        engineId: null,
        diagnostics: [],
        stdout,
        stderr,
        exitCode: null,
        fallbackReason: `Failed to invoke native compiler (${binaryPath}): ${err.message}`,
      });
    });
    child.on('close', (code) => {
      const parsed = parseNativeDiagnosticsOutput(stdout, stderr, code);
      finish({
        ...parsed,
        stdout,
        stderr,
        exitCode: code,
      });
    });
  });
}

