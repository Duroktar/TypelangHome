// ============================================================================
// TypeLang In-Browser CLI Engine (Isomorphic, Zero Node.js Imports)
// Powers interactive IDE terminal commands against VirtualSystemHost and
// the hardened server Git/Gist resolution proxy (/api/packages/resolve).
// ============================================================================

import { Lexer } from './lexer';
import { Parser } from './parser';
import { Program } from './ast';
import { Diagnostic } from './types';
import { Evaluator } from './evaluator';
import { JSCodeGenerator } from './codegen_js';
import { CoreLowerer } from './core_lower';
import { coreToString } from './core';
import { CoreLLVMCodeGen } from './core_codegen_llvm';
import { LLVMInterpreter } from './llvm_interpreter';
import { Formatter } from './formatter';
import { enrichDiagnostics, createDiagnosticFromError } from './diagnostics';
import { ProjectWorkspace } from './workspace';
import { compileAndBundleWorkspace } from './bundler';
import { VirtualSystemHost } from './vfs';
import { TYPELANG_VERSION } from './version';
import {
  generateProjectAgentsMarkdown,
  generateTypeLangReferenceMarkdown,
} from './agent_reference';
import { EXAMPLES } from './examples';
import { verifyProgramParity, verifyCheckedAstParity, verifyExampleParity, ParityReport } from './parity';
import { STDLIB_MODULES, getRootBuiltinDoc, getStdLibModuleDoc } from './stdlibDocs';
import {
  MANIFEST_FILENAMES,
  LOCKFILE_FILENAME,
  PREVENDORED_DEMO_CANONICAL,
  ManifestFormat,
  TypeLangManifest,
  TypeLangLockfile,
  DependencySpec,
  LockedPackage,
  findManifestInHost,
  parseLockfile,
  stringifyLockfile,
  stringifyTomlManifest,
  stringifyJsoncManifest,
  upsertDependencyInManifestText,
  removeDependencyFromManifestText,
  parseGitDependencySpec,
  validateSafeSubdir,
  computeFilesTreeSha256,
  collectReachableCanonicals,
} from './manifest';

export type CliTone =
  | 'default'
  | 'dim'
  | 'accent'
  | 'success'
  | 'warn'
  | 'error'
  | 'info'
  | 'code'
  | 'magenta';

export interface TerminalSegment {
  text: string;
  tone?: CliTone;
  bold?: boolean;
}

export interface TerminalLine {
  id?: string;
  segments: TerminalSegment[];
}

export interface ResolvedProxyPackage {
  canonical: string;
  url: string;
  requestedRef?: string;
  commit: string;
  subdir?: string;
  integrity: string;
  files: Record<string, string>;
  dependencies?: Record<string, string>;
}

export interface ProxyResolveResponse {
  rootCanonical: string;
  defaultAlias: string;
  packages: ResolvedProxyPackage[];
}

export type PackageResolverFn = (spec: DependencySpec) => Promise<ProxyResolveResponse>;

export interface OutdatedProxyItem {
  alias?: string;
  canonical?: string;
  requestedRef?: string;
  latestCommit?: string;
  error?: string;
}

export type OutdatedCheckerFn = (
  specs: Array<{ alias: string; spec: DependencySpec }>
) => Promise<OutdatedProxyItem[]>;

export interface BrowserCliContext {
  host: VirtualSystemHost;
  projectRoot: string;
  cwd: string;
  fetchPackage?: PackageResolverFn;
  checkOutdated?: OutdatedCheckerFn;
}

export interface BrowserCliDiagnosticItem {
  filePath: string;
  diagnostic: Diagnostic;
}

export interface BrowserCliArtifacts {
  coreIr?: string;
  llvmIr?: string;
  jsCode?: string;
  stdout?: string[];
  activeTarget?: 'core' | 'llvm' | 'js';
}

export interface BrowserCliResult {
  exitCode: number;
  lines: TerminalLine[];
  cwd: string;
  clearTerminal?: boolean;
  fsChanged?: boolean;
  openFile?: string;
  diagnostics?: BrowserCliDiagnosticItem[];
  artifacts?: BrowserCliArtifacts;
  watchMode?: { action: 'check' | 'run' | 'stop'; fileArg?: string };
}

const CLI_SUBCOMMANDS = [
  'help',
  'version',
  'init',
  'install',
  'update',
  'remove',
  'outdated',
  'check',
  'run',
  'watch',
  'build',
  'core',
  'fmt',
  'verify',
  'docs',
  'ls',
  'tree',
  'cat',
  'cd',
  'pwd',
  'mkdir',
  'touch',
  'rm',
  'mv',
  'clear',
];

function seg(text: string, tone: CliTone = 'default', bold = false): TerminalSegment {
  return { text, tone, bold };
}

function line(...segments: TerminalSegment[]): TerminalLine {
  return { segments };
}

function plainLine(text: string, tone: CliTone = 'default', bold = false): TerminalLine {
  return { segments: [{ text, tone, bold }] };
}

/**
 * Safely converts ANSI SGR colored text (such as Ariadne diagnostics) into
 * structured TerminalLine spans without any HTML injection.
 */
function ansiTextToLines(raw: string): TerminalLine[] {
  const result: TerminalLine[] = [];
  const rawLines = raw.replace(/\r\n/g, '\n').split('\n');

  for (const rawLine of rawLines) {
    const segments: TerminalSegment[] = [];
    const ansiRegex = /\x1b\[([0-9;]*)m/g;
    let lastIdx = 0;
    let currentTone: CliTone = 'default';
    let currentBold = false;
    let m: RegExpExecArray | null;

    while ((m = ansiRegex.exec(rawLine)) !== null) {
      if (m.index > lastIdx) {
        segments.push({
          text: rawLine.slice(lastIdx, m.index),
          tone: currentTone,
          bold: currentBold,
        });
      }
      const codes = m[1]
        .split(';')
        .filter(Boolean)
        .map(n => Number(n));
      if (codes.length === 0 || codes.includes(0)) {
        currentTone = 'default';
        currentBold = false;
      } else {
        for (const c of codes) {
          if (c === 1) currentBold = true;
          else if (c === 2 || c === 90) currentTone = 'dim';
          else if (c === 31 || c === 91) currentTone = 'error';
          else if (c === 32 || c === 92) currentTone = 'success';
          else if (c === 33 || c === 93) currentTone = 'warn';
          else if (c === 34 || c === 94) currentTone = 'info';
          else if (c === 35 || c === 95) currentTone = 'magenta';
          else if (c === 36 || c === 96) currentTone = 'accent';
          else if (c === 37 || c === 97 || c === 39) currentTone = 'default';
        }
      }
      lastIdx = ansiRegex.lastIndex;
    }

    if (lastIdx < rawLine.length) {
      segments.push({
        text: rawLine.slice(lastIdx),
        tone: currentTone,
        bold: currentBold,
      });
    }

    if (segments.length === 0) {
      segments.push({ text: '' });
    }
    result.push({ segments });
  }

  return result;
}

/**
 * Splits a shell command line respecting single/double quotes and backslashes.
 */
export function tokenizeShellInput(input: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let hasToken = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }
    if (inDouble) {
      if (ch === '\\' && i + 1 < input.length) {
        i++;
        current += input[i];
      } else if (ch === '"') {
        inDouble = false;
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }

    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      hasToken = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      hasToken = true;
      continue;
    }
    if (ch === '\\' && i + 1 < input.length) {
      i++;
      current += input[i];
      hasToken = true;
      continue;
    }
    current += ch;
    hasToken = true;
  }

  if (inSingle || inDouble) {
    throw new Error('Unterminated quote in shell command.');
  }
  if (hasToken) {
    tokens.push(current);
  }
  return tokens;
}

interface ParsedFlagsAndArgs {
  args: string[];
  flags: Record<string, string | boolean>;
}

const VALUE_FLAG_NAMES = new Set([
  'format',
  'f',
  'name',
  'n',
  'entry',
  'e',
  'eval',
  'alias',
  'a',
  'tag',
  'branch',
  'rev',
  'subdir',
  'target',
  't',
  'output',
  'o',
  'engine',
  'filter',
]);

function parseCliTokens(tokens: string[]): ParsedFlagsAndArgs {
  const args: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === '--') {
      args.push(...tokens.slice(i + 1));
      break;
    }
    if (tok.startsWith('--')) {
      const eqIdx = tok.indexOf('=');
      if (eqIdx !== -1) {
        const key = tok.slice(2, eqIdx);
        const val = tok.slice(eqIdx + 1);
        flags[key] = val;
      } else {
        const key = tok.slice(2);
        if (VALUE_FLAG_NAMES.has(key) && i + 1 < tokens.length && !tokens[i + 1].startsWith('-')) {
          flags[key] = tokens[++i];
        } else {
          flags[key] = true;
        }
      }
      continue;
    }
    if (tok.startsWith('-') && tok.length > 1) {
      const shortKey = tok.slice(1);
      if (VALUE_FLAG_NAMES.has(shortKey) && i + 1 < tokens.length) {
        flags[shortKey] = tokens[++i];
      } else {
        for (const ch of shortKey) {
          flags[ch] = true;
        }
      }
      continue;
    }
    args.push(tok);
  }

  return { args, flags };
}

function getFlagStr(flags: Record<string, string | boolean>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = flags[k];
    if (typeof v === 'string') return v;
  }
  return undefined;
}

function getFlagBool(flags: Record<string, string | boolean>, ...keys: string[]): boolean {
  return keys.some(k => Boolean(flags[k]));
}

function resolveVfsPath(host: VirtualSystemHost, baseDir: string, inputPath: string): string {
  if (!inputPath || inputPath === '.') return host.normalize(baseDir);
  if (inputPath.startsWith('/')) return host.normalize(inputPath);
  return host.resolvePath(baseDir, inputPath);
}

function relativeToRoot(rootDir: string, fullPath: string): string {
  const normRoot = rootDir === '/' ? '' : rootDir.replace(/\/+$/, '');
  if (!normRoot) return fullPath.replace(/^\/+/, '');
  if (fullPath === normRoot) return '.';
  if (fullPath.startsWith(normRoot + '/')) return fullPath.slice(normRoot.length + 1);
  return fullPath;
}

function resolveEntryFile(
  host: VirtualSystemHost,
  projectRoot: string,
  cwd: string,
  fileArg?: string
): { entryPath: string; manifestRoot?: string; manifestFormat?: ManifestFormat } {
  if (fileArg) {
    const candidate = resolveVfsPath(host, cwd, fileArg);
    if (!host.fileExists(candidate) || host.isDirectory(candidate)) {
      throw new Error(`Source file not found: '${relativeToRoot(projectRoot, candidate)}'.`);
    }
    const manifestRes = findManifestInHost(host, host.dirname(candidate));
    return {
      entryPath: candidate,
      manifestRoot: manifestRes?.rootDir,
      manifestFormat: manifestRes?.format,
    };
  }

  const manifestRes = findManifestInHost(host, cwd) || findManifestInHost(host, projectRoot);
  if (manifestRes) {
    const candidates = [
      manifestRes.manifest.entry,
      'src/main.tl',
      'main.tl',
      'src/index.tl',
      'index.tl',
    ].filter((c): c is string => Boolean(c));

    for (const rel of candidates) {
      const abs = host.resolvePath(manifestRes.rootDir, rel);
      if (host.fileExists(abs) && !host.isDirectory(abs)) {
        return {
          entryPath: abs,
          manifestRoot: manifestRes.rootDir,
          manifestFormat: manifestRes.format,
        };
      }
    }
    throw new Error(
      `Manifest '${manifestRes.filename}' found, but entry file '${manifestRes.manifest.entry || 'src/main.tl'}' does not exist.`
    );
  }

  for (const rel of ['src/main.tl', 'main.tl', 'src/index.tl', 'index.tl']) {
    const abs = host.resolvePath(cwd, rel);
    if (host.fileExists(abs) && !host.isDirectory(abs)) {
      return { entryPath: abs };
    }
  }

  const files = host.listFiles(projectRoot).filter(f => f.endsWith('.tl') && !f.includes('/vendor/') && !f.includes('/.typelang/'));
  if (files.length === 1) {
    return { entryPath: files[0] };
  }

  throw new Error(`No TypeLang entry file specified or discovered in '${cwd}'. Pass a file path or create typelang.toml / typelang.jsonc.`);
}

const MANIFEST_AND_LOCK_NAMES = new Set<string>([...MANIFEST_FILENAMES, LOCKFILE_FILENAME]);

export interface CompileVirtualProjectOptions {
  workspace?: ProjectWorkspace;
  changedPaths?: string[];
}

export function compileVirtualProject(
  host: VirtualSystemHost,
  projectRoot: string,
  cwd: string,
  fileArg?: string,
  options?: CompileVirtualProjectOptions
): {
  entryPath: string;
  workspace: ProjectWorkspace;
  linkedProgram: Program | null;
  diagnostics: BrowserCliDiagnosticItem[];
  sourceFiles: Record<string, string>;
} {
  const { entryPath } = resolveEntryFile(host, projectRoot, cwd, fileArg);
  const workspace = options?.workspace ?? new ProjectWorkspace(host);

  if (options?.workspace) {
    const manifestChanged = workspace.syncManifestHash(projectRoot);
    if (!manifestChanged) {
      if (options.changedPaths && options.changedPaths.length > 0) {
        let cleared = false;
        for (const rawPath of options.changedPaths) {
          const base = rawPath.split('/').pop() || rawPath;
          if (MANIFEST_AND_LOCK_NAMES.has(base)) {
            workspace.clearCache();
            cleared = true;
            break;
          }
        }
        if (!cleared) {
          for (const rawPath of options.changedPaths) {
            workspace.invalidateIfChanged(host.normalize(rawPath));
          }
        }
      } else {
        for (const rec of workspace.getAllFileRecords()) {
          workspace.invalidateIfChanged(rec.filePath);
        }
      }
    }
  } else {
    workspace.syncManifestHash(projectRoot);
  }

  const bundle = compileAndBundleWorkspace(workspace, entryPath);
  const records = workspace.getAllFileRecords();

  const fileSources = new Map<string, string>();
  for (const rec of records) {
    fileSources.set(rec.filePath, host.readFile(rec.filePath) ?? '');
  }
  if (!fileSources.has(entryPath)) {
    fileSources.set(entryPath, host.readFile(entryPath) ?? '');
  }

  const groupedRaw = new Map<string, Diagnostic[]>();
  for (const diag of bundle.diagnostics) {
    const targetFile = diag.file ? host.normalize(diag.file) : entryPath;
    const list = groupedRaw.get(targetFile) || [];
    list.push(diag);
    groupedRaw.set(targetFile, list);
  }

  const items: BrowserCliDiagnosticItem[] = [];
  for (const [fPath, diags] of groupedRaw.entries()) {
    const src = fileSources.get(fPath) ?? host.readFile(fPath) ?? '';
    const relLabel = relativeToRoot(projectRoot, fPath);
    const enriched = enrichDiagnostics(diags, src, relLabel);
    for (const d of enriched) {
      items.push({ filePath: fPath, diagnostic: d });
    }
  }

  return {
    entryPath,
    workspace,
    linkedProgram: bundle.linkedProgram,
    diagnostics: items,
    sourceFiles: Object.fromEntries(fileSources.entries()),
  };
}

function appendDiagnosticsLines(lines: TerminalLine[], diagnostics: BrowserCliDiagnosticItem[], projectRoot: string): void {
  for (const item of diagnostics) {
    if (item.diagnostic.ariadneReport) {
      lines.push(...ansiTextToLines(item.diagnostic.ariadneReport));
    } else {
      const rel = relativeToRoot(projectRoot, item.filePath);
      const tone: CliTone = item.diagnostic.severity === 'error' ? 'error' : item.diagnostic.severity === 'warning' ? 'warn' : 'info';
      lines.push(
        line(
          seg(`${rel}:${item.diagnostic.line}:${item.diagnostic.col}: `, 'dim'),
          seg(`[${item.diagnostic.severity.toUpperCase()}] `, tone, true),
          seg(item.diagnostic.message, 'default')
        )
      );
    }
  }
}

export async function defaultBrowserFetchPackage(spec: DependencySpec): Promise<ProxyResolveResponse> {
  const resp = await fetch('/api/packages/resolve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ spec }),
  });
  let payload: any;
  try {
    payload = await resp.json();
  } catch {
    throw new Error(`Proxy returned HTTP ${resp.status} with non-JSON body.`);
  }
  if (!resp.ok) {
    throw new Error(payload?.error || `Failed to resolve remote Git repository (HTTP ${resp.status}).`);
  }
  return payload as ProxyResolveResponse;
}

export async function defaultBrowserCheckOutdated(
  specs: Array<{ alias: string; spec: DependencySpec }>
): Promise<OutdatedProxyItem[]> {
  const resp = await fetch('/api/packages/check-outdated', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ specs }),
  });
  let payload: any;
  try {
    payload = await resp.json();
  } catch {
    throw new Error(`Proxy returned HTTP ${resp.status} with non-JSON body.`);
  }
  if (!resp.ok) {
    throw new Error(payload?.error || `Failed to check outdated dependencies (HTTP ${resp.status}).`);
  }
  return Array.isArray(payload?.results) ? (payload.results as OutdatedProxyItem[]) : [];
}

function writePackageTreeToVirtualDir(
  host: VirtualSystemHost,
  targetDir: string,
  files: Record<string, string>
): void {
  if (host.isDirectory(targetDir)) {
    host.deleteFile(targetDir, true);
  }
  host.mkdir(targetDir);
  for (const [relPath, content] of Object.entries(files)) {
    const safeRel = validateSafeSubdir(relPath);
    host.writeFile(host.resolvePath(targetDir, safeRel), content);
  }
}

/**
 * Autocomplete command names and VFS paths for Tab completion in the IDE terminal.
 */
export function completeBrowserCliInput(
  inputLine: string,
  host: VirtualSystemHost,
  cwd: string
): string[] {
  const trimmedLeft = inputLine.replace(/^\s+/, '');
  const parts = trimmedLeft.split(/\s+/);
  const endsWithSpace = /\s$/.test(inputLine);

  if (parts.length <= 1 && !endsWithSpace) {
    const prefix = (parts[0] || '').toLowerCase();
    return CLI_SUBCOMMANDS.filter(cmd => cmd.startsWith(prefix));
  }

  const lastToken = endsWithSpace ? '' : (parts[parts.length - 1] || '');
  if (lastToken.startsWith('-')) return [];

  const slashIdx = lastToken.lastIndexOf('/');
  const dirPart = slashIdx >= 0 ? lastToken.slice(0, slashIdx) : '';
  const namePrefix = slashIdx >= 0 ? lastToken.slice(slashIdx + 1) : lastToken;

  const targetDir = dirPart
    ? resolveVfsPath(host, cwd, dirPart)
    : lastToken.startsWith('/')
      ? '/'
      : cwd;

  if (!host.isDirectory(targetDir)) return [];
  const entries = host.listDir(targetDir);
  return entries
    .filter(e => e.name.startsWith(namePrefix))
    .map(e => {
      const joined = dirPart
        ? `${dirPart}/${e.name}`
        : lastToken.startsWith('/')
          ? `/${e.name}`
          : e.name;
      return e.kind === 'dir' ? `${joined}/` : joined;
    });
}

function executeHelp(): BrowserCliResult {
  const lines: TerminalLine[] = [
    line(seg('TypeLang CLI ', 'accent', true), seg(`v${TYPELANG_VERSION}`, 'dim')),
    plainLine('Usage: typelang <command> [options]', 'default'),
    plainLine(''),
    plainLine('Compiler & Project Commands:', 'info', true),
    line(seg('  init      ', 'accent', true), seg('Initialize typelang.toml or commented typelang.jsonc', 'default')),
    line(seg('  install   ', 'accent', true), seg('Install & lock GitHub / GitHub Gist dependencies into typelang.lock', 'default')),
    line(seg('  update    ', 'accent', true), seg('Refresh locked commits in typelang.lock to latest matching Git refs', 'default')),
    line(seg('  remove    ', 'accent', true), seg('Remove a dependency & prune unused lockfile/vendor entries (uninstall)', 'default')),
    line(seg('  outdated  ', 'accent', true), seg('Check remote Git repos for newer commits vs typelang.lock (--json)', 'default')),
    line(seg('  check     ', 'accent', true), seg('Type-check workspace modules, aliases, export privacy & cycles (--watch)', 'default')),
    line(seg('  run       ', 'accent', true), seg('Compile and execute via LLVM SSA VM (default), JS, or Evaluator (--watch)', 'default')),
    line(seg('  watch     ', 'accent', true), seg('Auto re-run check or run whenever workspace files change (watch stop)', 'default')),
    line(seg('  build     ', 'accent', true), seg('Emit LLVM IR, Core IR, JS, or Node output (optionally -o <file>)', 'default')),
    line(seg('  core      ', 'accent', true), seg('Inspect lowered ANF/SSA Core IR (--stats for node counts)', 'default')),
    line(seg('  fmt       ', 'accent', true), seg('Format .tl files in workspace (--check to verify formatting)', 'default')),
    line(seg('  verify    ', 'accent', true), seg('Run 3-way behavioral parity across Evaluator, JS, and LLVM IR', 'default')),
    line(seg('  docs      ', 'accent', true), seg('Inspect built-in or stdlib module documentation (e.g. docs Array)', 'default')),
    plainLine(''),
    plainLine('Virtual Filesystem Commands:', 'info', true),
    line(seg('  ls [dir]   ', 'dim'), seg('tree [dir]   cat <file>   cd <dir>   pwd   mkdir   touch   rm   mv   clear', 'default')),
    plainLine(''),
    plainLine('Examples:', 'dim'),
    plainLine('  typelang check', 'dim'),
    plainLine('  typelang install gist.github.com/<user>/<gist_id> --alias MyGist --vendor', 'dim'),
    plainLine('  typelang run --engine llvm --time', 'dim'),
    plainLine('  typelang verify --smoke', 'dim'),
  ];
  return { exitCode: 0, lines, cwd: '' };
}

function executeInit(tokens: string[], ctx: BrowserCliContext): BrowserCliResult {
  const { flags } = parseCliTokens(tokens);
  const { host, cwd } = ctx;

  const existingManifest = MANIFEST_FILENAMES.find(f => host.fileExists(host.resolvePath(cwd, f)));
  const force = getFlagBool(flags, 'force');
  if (existingManifest && !force) {
    return {
      exitCode: 1,
      cwd,
      lines: [
        line(seg(`Error: Project already initialized ('${existingManifest}' exists in ${cwd}).`, 'error', true)),
        plainLine('Pass `--force` to regenerate the manifest.', 'dim'),
      ],
    };
  }

  let formatArg = (getFlagStr(flags, 'format', 'f') || 'toml').toLowerCase();
  if (formatArg === 'json') formatArg = 'jsonc';
  if (formatArg !== 'toml' && formatArg !== 'jsonc') {
    return {
      exitCode: 1,
      cwd,
      lines: [plainLine(`Error: Invalid --format '${formatArg}'. Expected 'toml' or 'jsonc'.`, 'error')],
    };
  }
  const format: ManifestFormat = formatArg as ManifestFormat;
  const manifestFilename = format === 'toml' ? 'typelang.toml' : 'typelang.jsonc';

  const baseName = (cwd.split('/').filter(Boolean).pop() || 'typelang-app')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-') || 'typelang-app';
  const pkgName = getFlagStr(flags, 'name', 'n')?.trim() || baseName;

  // Detect existing entry if present
  let detectedEntry: string | null = null;
  for (const rel of ['src/main.tl', 'main.tl', 'src/index.tl', 'index.tl']) {
    if (host.fileExists(host.resolvePath(cwd, rel))) {
      detectedEntry = rel;
      break;
    }
  }
  const entry = getFlagStr(flags, 'entry', 'e')?.trim() || detectedEntry || 'src/main.tl';
  const entryDir = entry.includes('/') ? entry.slice(0, entry.lastIndexOf('/')) : '.';
  const aliasTarget = entryDir === '.' ? '*' : `${entryDir}/*`;

  const manifest: TypeLangManifest = {
    name: pkgName,
    version: '0.1.0',
    entry,
    paths: { '@/*': aliasTarget },
    dependencies: {},
  };

  const manifestPath = host.resolvePath(cwd, manifestFilename);
  const manifestContent =
    format === 'toml' ? stringifyTomlManifest(manifest, true) : stringifyJsoncManifest(manifest, true);
  host.writeFile(manifestPath, manifestContent);

  const createdFiles = [manifestFilename];
  if (!detectedEntry && !host.fileExists(host.resolvePath(cwd, entry))) {
    const helperRel = entryDir === '.' ? 'greet.tl' : `${entryDir}/greet.tl`;
    const helperPath = host.resolvePath(cwd, helperRel);
    if (!host.fileExists(helperPath)) {
      host.writeFile(
        helperPath,
        `/// Greeting helper exported from greet module\nexport function greet(name: string): string {\n  return concat("Hello, ", concat(name, "!"));\n}\n`
      );
      createdFiles.push(helperRel);
    }
    host.writeFile(
      host.resolvePath(cwd, entry),
      `import { greet } from "@/greet";\n\nprintln(greet("${pkgName}"));\n`
    );
    createdFiles.push(entry);
  }

  const skipAgentDocs = getFlagBool(flags, 'no-agent-docs');
  if (!skipAgentDocs) {
    const agentsPath = host.resolvePath(cwd, 'AGENTS.md');
    if (!host.fileExists(agentsPath) || force) {
      host.writeFile(
        agentsPath,
        generateProjectAgentsMarkdown({
          projectName: pkgName,
          entry,
          manifestFilename,
          configureAlias: true,
          aliasTarget,
          version: TYPELANG_VERSION,
        })
      );
      createdFiles.push('AGENTS.md');
    }
    const refPath = host.resolvePath(cwd, 'docs/TYPELANG_REFERENCE.md');
    if (!host.fileExists(refPath) || force) {
      host.writeFile(refPath, generateTypeLangReferenceMarkdown({ version: TYPELANG_VERSION }));
      createdFiles.push('docs/TYPELANG_REFERENCE.md');
    }
  }

  const lines: TerminalLine[] = [
    line(seg('✓ Initialized TypeLang project ', 'success', true), seg(pkgName, 'accent', true)),
    ...createdFiles.map(f => line(seg('  • Created ', 'dim'), seg(f, 'accent'))),
  ];

  return {
    exitCode: 0,
    cwd,
    lines,
    fsChanged: true,
    openFile: manifestPath,
  };
}

async function executeInstall(tokens: string[], ctx: BrowserCliContext): Promise<BrowserCliResult> {
  const startTime = performance.now();
  const { args, flags } = parseCliTokens(tokens);
  const { host, projectRoot, cwd } = ctx;

  const packageSpec = args[0];
  const aliasFlag = getFlagStr(flags, 'alias', 'a');
  const tagFlag = getFlagStr(flags, 'tag');
  const branchFlag = getFlagStr(flags, 'branch');
  const revFlag = getFlagStr(flags, 'rev');
  const subdirFlag = getFlagStr(flags, 'subdir');
  const vendorFlag = getFlagBool(flags, 'vendor');
  const offline = getFlagBool(flags, 'offline');
  const frozenLockfile = getFlagBool(flags, 'frozen-lockfile');
  const verbose = getFlagBool(flags, 'verbose');

  const manifestRes = findManifestInHost(host, cwd) || findManifestInHost(host, projectRoot);
  if (!manifestRes) {
    return {
      exitCode: 1,
      cwd,
      lines: [
        plainLine('Error: No typelang.toml or typelang.jsonc found in project.', 'error'),
        plainLine('Run `typelang init --format jsonc` or `typelang init --format toml` first.', 'dim'),
      ],
    };
  }

  const rootDir = manifestRes.rootDir;
  let manifest = manifestRes.manifest;
  let rawManifestText = manifestRes.rawText;
  const vendorEnabled = vendorFlag || Boolean(manifest.vendor);
  const lockfilePath = host.resolvePath(rootDir, LOCKFILE_FILENAME);
  const globalCacheRoot = host.getGlobalCacheDir() || '/.typelang/cache/git';

  let lockfile: TypeLangLockfile = { version: 1, packages: {} };
  if (host.fileExists(lockfilePath)) {
    const rawLock = host.readFile(lockfilePath);
    if (rawLock) lockfile = parseLockfile(rawLock);
  }

  const fetchPkg = ctx.fetchPackage ?? defaultBrowserFetchPackage;
  const events: Array<{
    alias?: string;
    canonical: string;
    commit: string;
    integrity: string;
    status: 'fetched' | 'cached' | 'vendored' | 'verified';
  }> = [];

  if (packageSpec) {
    if (frozenLockfile) {
      return {
        exitCode: 1,
        cwd,
        lines: [plainLine('Error: Cannot add a new dependency while `--frozen-lockfile` is set.', 'error')],
      };
    }

    const specObj: DependencySpec =
      tagFlag || branchFlag || revFlag || subdirFlag
        ? {
            git: packageSpec,
            ...(tagFlag ? { tag: tagFlag } : {}),
            ...(branchFlag ? { branch: branchFlag } : {}),
            ...(revFlag ? { rev: revFlag } : {}),
            ...(subdirFlag ? { subdir: validateSafeSubdir(subdirFlag) } : {}),
          }
        : packageSpec;

    const parsedSpec = parseGitDependencySpec(specObj);
    const chosenAlias = aliasFlag?.trim() || parsedSpec.defaultAlias;

    if (offline) {
      return {
        exitCode: 1,
        cwd,
        lines: [
          plainLine(
            `Error: Cannot fetch '${parsedSpec.canonicalKey}' while '--offline' is enabled. Remove '--offline' to pull via the Git proxy.`,
            'error'
          ),
        ],
      };
    }

    const resolved = await fetchPkg(specObj);
    for (const pkg of resolved.packages) {
      const localSha = computeFilesTreeSha256(pkg.files);
      if (localSha !== pkg.integrity) {
        throw new Error(
          `Integrity check failed for ${pkg.canonical}: server reported ${pkg.integrity}, computed ${localSha}.`
        );
      }
      const cacheDir = host.resolvePath(globalCacheRoot, `${pkg.canonical}/${pkg.commit}`);
      writePackageTreeToVirtualDir(host, cacheDir, pkg.files);

      if (vendorEnabled) {
        const vendorDir = host.resolvePath(rootDir, `vendor/${pkg.canonical}`);
        writePackageTreeToVirtualDir(host, vendorDir, pkg.files);
      }

      const locked: LockedPackage = {
        canonical: pkg.canonical,
        url: pkg.url,
        ...(pkg.requestedRef ? { requestedRef: pkg.requestedRef } : {}),
        commit: pkg.commit,
        ...(pkg.subdir ? { subdir: pkg.subdir } : {}),
        integrity: pkg.integrity,
        ...(pkg.dependencies && Object.keys(pkg.dependencies).length > 0 ? { dependencies: pkg.dependencies } : {}),
      };
      lockfile.packages[pkg.canonical] = locked;

      events.push({
        alias: pkg.canonical === resolved.rootCanonical ? chosenAlias : undefined,
        canonical: pkg.canonical,
        commit: pkg.commit,
        integrity: pkg.integrity,
        status: vendorEnabled ? 'vendored' : 'fetched',
      });
    }

    rawManifestText = upsertDependencyInManifestText(rawManifestText, manifestRes.format, chosenAlias, specObj);
    host.writeFile(manifestRes.filePath, rawManifestText);
    host.writeFile(lockfilePath, stringifyLockfile(lockfile));
  } else {
    // Reconcile all existing dependencies declared in manifest
    const deps = manifest.dependencies || {};
    const depEntries = Object.entries(deps);
    if (depEntries.length === 0) {
      return {
        exitCode: 0,
        cwd,
        lines: [plainLine(`All dependencies up to date (${manifestRes.filename}, 0 dependencies declared).`, 'success')],
      };
    }

    for (const [alias, spec] of depEntries) {
      const parsedSpec = parseGitDependencySpec(spec);
      const locked = lockfile.packages[parsedSpec.canonicalKey];

      if (frozenLockfile && !locked) {
        throw new Error(
          `Dependency '${alias}' (${parsedSpec.canonicalKey}) is missing from ${LOCKFILE_FILENAME} (--frozen-lockfile).`
        );
      }

      const cacheDir = locked ? host.resolvePath(globalCacheRoot, `${locked.canonical}/${locked.commit}`) : null;
      const vendorDir = host.resolvePath(rootDir, `vendor/${parsedSpec.canonicalKey}`);
      const hasCache = Boolean(cacheDir && host.isDirectory(cacheDir));
      const hasVendor = host.isDirectory(vendorDir);

      if (locked && (hasCache || hasVendor)) {
        const dirToVerify = hasVendor ? vendorDir : cacheDir!;
        const check = host.verifyIntegrity(dirToVerify, locked.integrity);
        if (!check.ok) {
          throw new Error(
            `Integrity mismatch for locked dependency '${alias}' (${locked.canonical}): ${check.reason || 'hash changed'}.`
          );
        }
        if (vendorEnabled && !hasVendor && cacheDir) {
          const cacheFiles: Record<string, string> = {};
          for (const abs of host.listFiles(cacheDir)) {
            const rel = abs.slice(cacheDir.length + 1);
            cacheFiles[rel] = host.readFile(abs) ?? '';
          }
          writePackageTreeToVirtualDir(host, vendorDir, cacheFiles);
        }
        events.push({
          alias,
          canonical: locked.canonical,
          commit: locked.commit,
          integrity: locked.integrity,
          status: vendorEnabled ? 'vendored' : 'verified',
        });
        continue;
      }

      if (offline) {
        throw new Error(
          `Dependency '${alias}' (${parsedSpec.canonicalKey}) is not available locally and '--offline' was set.`
        );
      }

      const resolved = await fetchPkg(spec);
      for (const pkg of resolved.packages) {
        const localSha = computeFilesTreeSha256(pkg.files);
        if (localSha !== pkg.integrity) {
          throw new Error(`Integrity mismatch while downloading ${pkg.canonical}.`);
        }
        const targetCache = host.resolvePath(globalCacheRoot, `${pkg.canonical}/${pkg.commit}`);
        writePackageTreeToVirtualDir(host, targetCache, pkg.files);
        if (vendorEnabled) {
          const targetVendor = host.resolvePath(rootDir, `vendor/${pkg.canonical}`);
          writePackageTreeToVirtualDir(host, targetVendor, pkg.files);
        }
        lockfile.packages[pkg.canonical] = {
          canonical: pkg.canonical,
          url: pkg.url,
          ...(pkg.requestedRef ? { requestedRef: pkg.requestedRef } : {}),
          commit: pkg.commit,
          ...(pkg.subdir ? { subdir: pkg.subdir } : {}),
          integrity: pkg.integrity,
          ...(pkg.dependencies ? { dependencies: pkg.dependencies } : {}),
        };
        events.push({
          alias: pkg.canonical === resolved.rootCanonical ? alias : undefined,
          canonical: pkg.canonical,
          commit: pkg.commit,
          integrity: pkg.integrity,
          status: vendorEnabled ? 'vendored' : 'fetched',
        });
      }
    }

    if (!frozenLockfile) {
      host.writeFile(lockfilePath, stringifyLockfile(lockfile));
    }
  }

  const elapsed = `${Math.round(performance.now() - startTime)}ms`;
  const lines: TerminalLine[] = [
    line(seg(`Resolved ${events.length} package(s) [${manifestRes.filename}]`, 'accent', true)),
  ];

  for (const ev of events) {
    const badgeTone: CliTone =
      ev.status === 'fetched' ? 'accent' : ev.status === 'vendored' ? 'magenta' : ev.status === 'verified' ? 'success' : 'dim';
    lines.push(
      line(
        seg(`  [${ev.status}] `, badgeTone, true),
        ...(ev.alias ? [seg(`${ev.alias} -> `, 'default', true)] : []),
        seg(ev.canonical, 'default'),
        seg(` @${ev.commit.slice(0, 7)}`, 'dim')
      )
    );
    if (verbose) {
      lines.push(plainLine(`           commit:    ${ev.commit}`, 'dim'));
      lines.push(plainLine(`           integrity: ${ev.integrity}`, 'dim'));
    }
  }

  lines.push(
    line(
      seg(`✓ Updated ${LOCKFILE_FILENAME}`, 'success', true),
      ...(vendorEnabled ? [seg(' & synced ./vendor/', 'dim')] : []),
      seg(` in ${elapsed}`, 'dim')
    )
  );

  return {
    exitCode: 0,
    cwd,
    lines,
    fsChanged: true,
  };
}

async function executeUpdate(tokens: string[], ctx: BrowserCliContext): Promise<BrowserCliResult> {
  const startTime = performance.now();
  const { args, flags } = parseCliTokens(tokens);
  const { host, projectRoot, cwd } = ctx;

  const vendorFlag = getFlagBool(flags, 'vendor');
  const verbose = getFlagBool(flags, 'verbose');

  const manifestRes = findManifestInHost(host, cwd) || findManifestInHost(host, projectRoot);
  if (!manifestRes) {
    return {
      exitCode: 1,
      cwd,
      lines: [plainLine('Error: No typelang.toml or typelang.jsonc found in project.', 'error')],
    };
  }

  const rootDir = manifestRes.rootDir;
  const manifest = manifestRes.manifest;
  const vendorEnabled = vendorFlag || Boolean(manifest.vendor);
  const lockfilePath = host.resolvePath(rootDir, LOCKFILE_FILENAME);
  const globalCacheRoot = host.getGlobalCacheDir() || '/.typelang/cache/git';

  let lockfile: TypeLangLockfile = { version: 1, packages: {} };
  if (host.fileExists(lockfilePath)) {
    const rawLock = host.readFile(lockfilePath);
    if (rawLock) lockfile = parseLockfile(rawLock);
  }

  const depEntries = Object.entries(manifest.dependencies || {});
  if (depEntries.length === 0) {
    return {
      exitCode: 0,
      cwd,
      lines: [plainLine(`No dependencies declared (${manifestRes.filename}).`, 'success')],
    };
  }

  const targetFilter = new Set(args.map(a => a.trim()).filter(Boolean));
  const selectedEntries = targetFilter.size > 0
    ? depEntries.filter(([alias, spec]) => {
        if (targetFilter.has(alias)) return true;
        try {
          const parsed = parseGitDependencySpec(spec);
          return targetFilter.has(parsed.canonicalKey) || targetFilter.has(parsed.cloneUrl);
        } catch {
          return false;
        }
      })
    : depEntries;

  if (selectedEntries.length === 0) {
    return {
      exitCode: 1,
      cwd,
      lines: [plainLine(`Error: No matching dependency found for: ${args.join(', ')}`, 'error')],
    };
  }

  const fetchPkg = ctx.fetchPackage ?? defaultBrowserFetchPackage;
  const events: Array<{
    alias?: string;
    canonical: string;
    oldCommit?: string;
    newCommit: string;
    integrity: string;
    status: 'updated' | 'added' | 'up-to-date';
  }> = [];

  for (const [alias, spec] of selectedEntries) {
    const parsedCheck = parseGitDependencySpec(spec);
    if (!ctx.fetchPackage && parsedCheck.canonicalKey === PREVENDORED_DEMO_CANONICAL) {
      const prev = lockfile.packages[parsedCheck.canonicalKey];
      const lines: TerminalLine[] = [
        line(seg(`Note: '${alias}' (${parsedCheck.canonicalKey}) is a pre-vendored showcase snapshot bundled locally.`, 'warn', true)),
        plainLine('To pull live updates, install a real public GitHub repo or GitHub Gist URL via `typelang install <url> --vendor`.', 'dim'),
        ...(prev ? [plainLine(`Current locked snapshot: @${prev.commit.slice(0, 7)} (${prev.integrity.slice(0, 18)}...)`, 'dim')] : []),
      ];
      return { exitCode: 0, cwd, lines };
    }
    const resolved = await fetchPkg(spec);
    for (const pkg of resolved.packages) {
      const localSha = computeFilesTreeSha256(pkg.files);
      if (localSha !== pkg.integrity) {
        throw new Error(
          `Integrity check failed for ${pkg.canonical}: server reported ${pkg.integrity}, computed ${localSha}.`
        );
      }
      const prev = lockfile.packages[pkg.canonical];
      const cacheDir = host.resolvePath(globalCacheRoot, `${pkg.canonical}/${pkg.commit}`);
      writePackageTreeToVirtualDir(host, cacheDir, pkg.files);

      if (vendorEnabled) {
        const vendorDir = host.resolvePath(rootDir, `vendor/${pkg.canonical}`);
        writePackageTreeToVirtualDir(host, vendorDir, pkg.files);
      }

      lockfile.packages[pkg.canonical] = {
        canonical: pkg.canonical,
        url: pkg.url,
        ...(pkg.requestedRef ? { requestedRef: pkg.requestedRef } : {}),
        commit: pkg.commit,
        ...(pkg.subdir ? { subdir: pkg.subdir } : {}),
        integrity: pkg.integrity,
        ...(pkg.dependencies && Object.keys(pkg.dependencies).length > 0 ? { dependencies: pkg.dependencies } : {}),
      };

      const status: 'updated' | 'added' | 'up-to-date' = !prev
        ? 'added'
        : prev.commit !== pkg.commit
        ? 'updated'
        : 'up-to-date';

      events.push({
        alias: pkg.canonical === resolved.rootCanonical ? alias : undefined,
        canonical: pkg.canonical,
        oldCommit: prev?.commit,
        newCommit: pkg.commit,
        integrity: pkg.integrity,
        status,
      });
    }
  }

  host.writeFile(lockfilePath, stringifyLockfile(lockfile));

  const elapsed = `${Math.round(performance.now() - startTime)}ms`;
  const changedCount = events.filter(e => e.status === 'updated' || e.status === 'added').length;
  const lines: TerminalLine[] = [
    line(seg(`Checked ${events.length} package(s) [${manifestRes.filename}]`, 'accent', true)),
  ];

  for (const ev of events) {
    const tone: CliTone = ev.status === 'updated' ? 'accent' : ev.status === 'added' ? 'success' : 'dim';
    const diff = ev.oldCommit && ev.oldCommit !== ev.newCommit
      ? `${ev.oldCommit.slice(0, 7)} -> ${ev.newCommit.slice(0, 7)}`
      : `@${ev.newCommit.slice(0, 7)}`;
    lines.push(
      line(
        seg(`  [${ev.status}] `, tone, true),
        ...(ev.alias ? [seg(`${ev.alias} -> `, 'default', true)] : []),
        seg(ev.canonical, 'default'),
        seg(` ${diff}`, 'dim')
      )
    );
    if (verbose) {
      lines.push(plainLine(`           commit:    ${ev.newCommit}`, 'dim'));
      lines.push(plainLine(`           integrity: ${ev.integrity}`, 'dim'));
    }
  }

  lines.push(
    line(
      seg(
        changedCount > 0
          ? `✓ Updated ${changedCount} package(s) in ${LOCKFILE_FILENAME}`
          : `✓ All dependencies already at latest locked commits`,
        'success',
        true
      ),
      ...(vendorEnabled ? [seg(' & synced ./vendor/', 'dim')] : []),
      seg(` in ${elapsed}`, 'dim')
    )
  );

  return {
    exitCode: 0,
    cwd,
    lines,
    fsChanged: true,
  };
}

function executeRemove(tokens: string[], ctx: BrowserCliContext): BrowserCliResult {
  const startTime = performance.now();
  const { args, flags } = parseCliTokens(tokens);
  const { host, projectRoot, cwd } = ctx;
  const target = args[0]?.trim();

  if (!target) {
    return {
      exitCode: 1,
      cwd,
      lines: [plainLine('Usage: typelang remove <alias|git-url> [--no-prune]', 'error')],
    };
  }

  const manifestRes = findManifestInHost(host, cwd) || findManifestInHost(host, projectRoot);
  if (!manifestRes) {
    return {
      exitCode: 1,
      cwd,
      lines: [plainLine('Error: No typelang.toml or typelang.jsonc found in project.', 'error')],
    };
  }

  const rootDir = manifestRes.rootDir;
  const manifest = manifestRes.manifest;
  const deps = manifest.dependencies || {};

  let removedAlias: string | undefined;
  let removedCanonical: string | undefined;

  if (target in deps) {
    removedAlias = target;
    try {
      removedCanonical = parseGitDependencySpec(deps[target]).canonicalKey;
    } catch {
      removedCanonical = undefined;
    }
  } else {
    let targetCanonical = target;
    try {
      targetCanonical = parseGitDependencySpec(target).canonicalKey;
    } catch {
      // Compare directly against raw key
    }
    for (const [alias, spec] of Object.entries(deps)) {
      try {
        const parsed = parseGitDependencySpec(spec);
        if (parsed.canonicalKey === targetCanonical || parsed.cloneUrl === target) {
          removedAlias = alias;
          removedCanonical = parsed.canonicalKey;
          break;
        }
      } catch {
        // Ignore unparseable entries
      }
    }
  }

  if (!removedAlias) {
    return {
      exitCode: 1,
      cwd,
      lines: [plainLine(`Error: Dependency '${target}' was not found in ${manifestRes.filename}.`, 'error')],
    };
  }

  const removal = removeDependencyFromManifestText(
    manifestRes.rawText,
    manifestRes.format,
    removedAlias
  );
  host.writeFile(manifestRes.filePath, removal.updatedText);

  const prune = !getFlagBool(flags, 'no-prune');
  const prunedCanonicals: string[] = [];
  const lockfilePath = host.resolvePath(rootDir, LOCKFILE_FILENAME);

  if (prune && host.fileExists(lockfilePath)) {
    const rawLock = host.readFile(lockfilePath);
    if (rawLock) {
      const lockfile = parseLockfile(rawLock);
      const updatedDeps = { ...deps };
      delete updatedDeps[removedAlias];
      const updatedManifest: TypeLangManifest = { ...manifest, dependencies: updatedDeps };
      const reachable = collectReachableCanonicals(updatedManifest, lockfile);

      for (const canonical of Object.keys(lockfile.packages)) {
        if (!reachable.has(canonical)) {
          delete lockfile.packages[canonical];
          prunedCanonicals.push(canonical);
          const vendorDir = host.resolvePath(rootDir, `vendor/${canonical}`);
          if (host.isDirectory(vendorDir)) {
            host.deleteFile(vendorDir, true);
          }
        }
      }
      host.writeFile(lockfilePath, stringifyLockfile(lockfile));
    }
  }

  const elapsed = `${Math.round(performance.now() - startTime)}ms`;
  const lines: TerminalLine[] = [
    line(
      seg(`✓ Removed '${removedAlias}'`, 'success', true),
      ...(removedCanonical ? [seg(` (${removedCanonical})`, 'dim')] : []),
      seg(` from ${manifestRes.filename} in ${elapsed}`, 'dim')
    ),
  ];
  if (prunedCanonicals.length > 0) {
    lines.push(
      plainLine(`  Pruned ${prunedCanonicals.length} unreachable package(s): ${prunedCanonicals.join(', ')}`, 'dim')
    );
  }

  return {
    exitCode: 0,
    cwd,
    lines,
    fsChanged: true,
  };
}

async function executeOutdated(tokens: string[], ctx: BrowserCliContext): Promise<BrowserCliResult> {
  const startTime = performance.now();
  const { flags } = parseCliTokens(tokens);
  const { host, projectRoot, cwd } = ctx;
  const isJson = getFlagBool(flags, 'json');

  const manifestRes = findManifestInHost(host, cwd) || findManifestInHost(host, projectRoot);
  if (!manifestRes) {
    return {
      exitCode: 1,
      cwd,
      lines: [plainLine('Error: No typelang.toml or typelang.jsonc found in project.', 'error')],
    };
  }

  const rootDir = manifestRes.rootDir;
  const lockfilePath = host.resolvePath(rootDir, LOCKFILE_FILENAME);
  let lockfile: TypeLangLockfile = { version: 1, packages: {} };
  if (host.fileExists(lockfilePath)) {
    const rawLock = host.readFile(lockfilePath);
    if (rawLock) lockfile = parseLockfile(rawLock);
  }

  const depEntries = Object.entries(manifestRes.manifest.dependencies || {});
  if (depEntries.length === 0) {
    if (isJson) {
      return { exitCode: 0, cwd, lines: [plainLine('[]', 'default')] };
    }
    return {
      exitCode: 0,
      cwd,
      lines: [plainLine(`✓ No dependencies declared (${manifestRes.filename})`, 'success')],
    };
  }

  const checker = ctx.checkOutdated ?? defaultBrowserCheckOutdated;
  const specsToCheck = depEntries
    .filter(([, spec]) => {
      if (ctx.checkOutdated) return true;
      try {
        return parseGitDependencySpec(spec).canonicalKey !== PREVENDORED_DEMO_CANONICAL;
      } catch {
        return true;
      }
    })
    .map(([alias, spec]) => ({ alias, spec }));
  const remoteResults = specsToCheck.length > 0 ? await checker(specsToCheck) : [];

  const report = depEntries.map(([alias, spec]) => {
    const parsed = parseGitDependencySpec(spec);
    const locked = lockfile.packages[parsed.canonicalKey];

    if (!ctx.checkOutdated && parsed.canonicalKey === PREVENDORED_DEMO_CANONICAL) {
      return {
        alias,
        canonical: parsed.canonicalKey,
        requestedRef: parsed.requestedRef?.value,
        lockedCommit: locked?.commit,
        latestCommit: locked?.commit,
        status: 'up-to-date' as const,
        error: undefined as string | undefined,
        note: 'Pre-vendored showcase snapshot (no live remote)',
      };
    }

    const remote = remoteResults.find(r => r.alias === alias || r.canonical === parsed.canonicalKey);

    if (!remote || remote.error || !remote.latestCommit) {
      return {
        alias,
        canonical: parsed.canonicalKey,
        requestedRef: parsed.requestedRef?.value,
        lockedCommit: locked?.commit,
        latestCommit: undefined as string | undefined,
        status: 'error' as const,
        error: remote?.error || 'Could not resolve remote commit.',
      };
    }

    const status = !locked
      ? ('unlocked' as const)
      : locked.commit.toLowerCase() !== remote.latestCommit.toLowerCase()
      ? ('outdated' as const)
      : ('up-to-date' as const);

    return {
      alias,
      canonical: parsed.canonicalKey,
      requestedRef: parsed.requestedRef?.value,
      lockedCommit: locked?.commit,
      latestCommit: remote.latestCommit,
      status,
      error: undefined as string | undefined,
    };
  });

  const hasIssues = report.some(e => e.status === 'outdated' || e.status === 'error');
  if (isJson) {
    return {
      exitCode: hasIssues ? 1 : 0,
      cwd,
      lines: [plainLine(JSON.stringify(report, null, 2), 'default')],
    };
  }

  const lines: TerminalLine[] = [
    plainLine(`Dependency Status [${manifestRes.filename}]`, 'accent', true),
  ];
  for (const e of report) {
    const tone: CliTone =
      e.status === 'outdated' ? 'warn' : e.status === 'unlocked' ? 'accent' : e.status === 'error' ? 'error' : 'success';
    const lockedStr = e.lockedCommit ? e.lockedCommit.slice(0, 7) : 'none';
    const latestStr = e.latestCommit ? e.latestCommit.slice(0, 7) : 'unknown';
    const refLabel = e.requestedRef ? ` (${e.requestedRef})` : '';
    lines.push(
      line(
        seg(`  [${e.status}] `, tone, true),
        seg(`${e.alias} `, 'default', true),
        seg(`${e.canonical}${refLabel}  `, 'dim'),
        seg(`${lockedStr} -> ${latestStr}`, 'default')
      )
    );
    if (e.error) {
      lines.push(plainLine(`             ${e.error}`, 'error'));
    } else if ('note' in e && e.note) {
      lines.push(plainLine(`             ${e.note}`, 'dim'));
    }
  }

  const elapsed = `${Math.round(performance.now() - startTime)}ms`;
  const outdatedCount = report.filter(e => e.status === 'outdated').length;
  const errCount = report.filter(e => e.status === 'error').length;
  lines.push(
    plainLine(
      `Checked ${report.length} dependency(s) in ${elapsed}: ${outdatedCount} outdated, ${errCount} error(s).`,
      'dim'
    )
  );

  return {
    exitCode: hasIssues ? 1 : 0,
    cwd,
    lines,
  };
}

function executeCheck(tokens: string[], ctx: BrowserCliContext): BrowserCliResult {
  const startTime = performance.now();
  const { args, flags } = parseCliTokens(tokens);
  const { host, projectRoot, cwd } = ctx;
  const strict = getFlagBool(flags, 'strict');
  const isJson = getFlagBool(flags, 'json');

  const compiled = compileVirtualProject(host, projectRoot, cwd, args[0]);
  const errorDiags = compiled.diagnostics.filter(d => d.diagnostic.severity === 'error');
  const warningDiags = compiled.diagnostics.filter(d => d.diagnostic.severity === 'warning');
  const hasFailed = errorDiags.length > 0 || (strict && warningDiags.length > 0);
  const elapsed = `${Math.round(performance.now() - startTime)}ms`;

  if (isJson) {
    return {
      exitCode: hasFailed ? 1 : 0,
      cwd,
      diagnostics: compiled.diagnostics,
      lines: [
        plainLine(
          JSON.stringify(
            {
              file: relativeToRoot(projectRoot, compiled.entryPath),
              ok: !hasFailed,
              errors: errorDiags.length,
              warnings: warningDiags.length,
              diagnostics: compiled.diagnostics.map(item => ({
                file: relativeToRoot(projectRoot, item.filePath),
                severity: item.diagnostic.severity,
                line: item.diagnostic.line,
                col: item.diagnostic.col,
                message: item.diagnostic.message,
                category: item.diagnostic.category,
              })),
            },
            null,
            2
          ),
          'code'
        ),
      ],
    };
  }

  const lines: TerminalLine[] = [];
  if (compiled.diagnostics.length > 0) {
    appendDiagnosticsLines(lines, compiled.diagnostics, projectRoot);
  }

  const relEntry = relativeToRoot(projectRoot, compiled.entryPath);
  const fileCount = Object.keys(compiled.sourceFiles).length;
  if (hasFailed) {
    lines.push(
      line(
        seg(`✗ Check failed for ${relEntry}`, 'error', true),
        seg(` (${errorDiags.length} error(s), ${warningDiags.length} warning(s), ${elapsed})`, 'dim')
      )
    );
  } else {
    lines.push(
      line(
        seg(`✓ Type-checked ${relEntry}`, 'success', true),
        seg(` across ${fileCount} module(s) with 0 errors (${elapsed})`, 'dim')
      )
    );
  }

  return {
    exitCode: hasFailed ? 1 : 0,
    cwd,
    lines,
    diagnostics: compiled.diagnostics,
  };
}

function executeRun(tokens: string[], ctx: BrowserCliContext): BrowserCliResult {
  const startTime = performance.now();
  const { args, flags } = parseCliTokens(tokens);
  const { host, projectRoot, cwd } = ctx;
  const evalCode = getFlagStr(flags, 'eval', 'e');
  const engine = (getFlagStr(flags, 'engine') || 'llvm').toLowerCase();
  const showTime = getFlagBool(flags, 'time');

  let ast: Program;
  let diagnostics: BrowserCliDiagnosticItem[] = [];
  let entryLabel = 'inline.tl';

  if (evalCode !== undefined) {
    const tokensLex = new Lexer(evalCode).tokenize();
    ast = new Parser(tokensLex).parseProgram();
    const projWs = new ProjectWorkspace(new VirtualSystemHost({ '/inline.tl': evalCode }));
    const res = compileAndBundleWorkspace(projWs, '/inline.tl');
    const errs = res.diagnostics.filter(d => d.severity === 'error');
    diagnostics = enrichDiagnostics(res.diagnostics, evalCode, 'inline.tl').map(d => ({
      filePath: '/inline.tl',
      diagnostic: d,
    }));
    if (errs.length > 0 || !res.linkedProgram) {
      const lines: TerminalLine[] = [];
      appendDiagnosticsLines(lines, diagnostics, projectRoot);
      return { exitCode: 1, cwd, lines, diagnostics };
    }
    ast = res.linkedProgram;
  } else {
    const compiled = compileVirtualProject(host, projectRoot, cwd, args[0]);
    diagnostics = compiled.diagnostics;
    entryLabel = relativeToRoot(projectRoot, compiled.entryPath);
    const errs = diagnostics.filter(d => d.diagnostic.severity === 'error');
    if (errs.length > 0 || !compiled.linkedProgram) {
      const lines: TerminalLine[] = [];
      appendDiagnosticsLines(lines, diagnostics, projectRoot);
      return { exitCode: 1, cwd, lines, diagnostics };
    }
    ast = compiled.linkedProgram;
  }

  const coreProgram = new CoreLowerer().lower(ast);
  const coreIr = coreToString(coreProgram);
  const llvmIr = new CoreLLVMCodeGen().generate(coreProgram);
  const jsCode = new JSCodeGenerator().generate(ast, { target: 'node', includePrelude: true });

  const lines: TerminalLine[] = [];
  const stdoutLines: string[] = [];

  if (engine === 'llvm') {
    const interp = new LLVMInterpreter();
    const res = interp.execute(llvmIr);
    for (const chunk of res.stdout || []) {
      const cleaned = chunk.replace(/\r?\n$/, '');
      stdoutLines.push(cleaned);
      lines.push(plainLine(cleaned, 'default'));
    }
    if (res.error) {
      lines.push(plainLine(`LLVM Runtime Error: ${res.error}`, 'error', true));
      return {
        exitCode: 1,
        cwd,
        lines,
        diagnostics,
        artifacts: { coreIr, llvmIr, jsCode, stdout: stdoutLines, activeTarget: 'llvm' },
      };
    }
  } else if (engine === 'eval' || engine === 'evaluator') {
    const evaluator = new Evaluator();
    try {
      const res = evaluator.evalProgram(ast);
      for (const chunk of res.stdout || []) {
        const cleaned = chunk.replace(/\r?\n$/, '');
        stdoutLines.push(cleaned);
        lines.push(plainLine(cleaned, 'default'));
      }
    } catch (evErr: any) {
      lines.push(plainLine(`Evaluator Error: ${evErr?.message || String(evErr)}`, 'error', true));
      return {
        exitCode: 1,
        cwd,
        lines,
        diagnostics,
        artifacts: { coreIr, llvmIr, jsCode, stdout: stdoutLines, activeTarget: 'core' },
      };
    }
  } else if (engine === 'js') {
    const logs: string[] = [];
    const customConsole = {
      log: (...vals: any[]) => logs.push(vals.map(v => String(v)).join(' ')),
      info: (...vals: any[]) => logs.push(vals.map(v => String(v)).join(' ')),
      warn: (...vals: any[]) => logs.push(vals.map(v => String(v)).join(' ')),
      error: (...vals: any[]) => logs.push(vals.map(v => String(v)).join(' ')),
    };
    const fn = new Function('console', jsCode);
    fn(customConsole);
    for (const l of logs) {
      stdoutLines.push(l);
      lines.push(plainLine(l, 'default'));
    }
  } else {
    return {
      exitCode: 1,
      cwd,
      lines: [plainLine(`Unknown engine '${engine}'. Supported: llvm, eval, js`, 'error')],
      diagnostics,
    };
  }

  if (showTime) {
    const elapsed = `${Math.round(performance.now() - startTime)}ms`;
    lines.push(plainLine(`[run ${entryLabel} (${engine}) finished in ${elapsed}]`, 'dim'));
  }

  return {
    exitCode: 0,
    cwd,
    lines,
    diagnostics,
    artifacts: { coreIr, llvmIr, jsCode, stdout: stdoutLines, activeTarget: engine === 'js' ? 'js' : 'llvm' },
  };
}

function executeBuild(tokens: string[], ctx: BrowserCliContext): BrowserCliResult {
  const startTime = performance.now();
  const { args, flags } = parseCliTokens(tokens);
  const { host, projectRoot, cwd } = ctx;

  const target = (getFlagStr(flags, 'target', 't') || 'llvm').toLowerCase();
  const outputRel = getFlagStr(flags, 'output', 'o');
  const emitCore = getFlagBool(flags, 'emit-core');
  const noCheck = getFlagBool(flags, 'no-check');

  const compiled = compileVirtualProject(host, projectRoot, cwd, args[0]);
  const errs = compiled.diagnostics.filter(d => d.diagnostic.severity === 'error');
  if (!noCheck && (errs.length > 0 || !compiled.linkedProgram)) {
    const lines: TerminalLine[] = [];
    appendDiagnosticsLines(lines, compiled.diagnostics, projectRoot);
    lines.push(plainLine('✗ Build aborted due to type errors.', 'error', true));
    return { exitCode: 1, cwd, lines, diagnostics: compiled.diagnostics };
  }

  const ast = compiled.linkedProgram || new Parser(new Lexer(host.readFile(compiled.entryPath) || '').tokenize()).parseProgram();
  const coreProgram = new CoreLowerer().lower(ast);
  const coreIr = coreToString(coreProgram);
  const llvmIr = new CoreLLVMCodeGen().generate(coreProgram);
  const jsCode = new JSCodeGenerator().generate(
    ast,
    target === 'node' ? { target: 'node', includePrelude: true } : undefined
  );

  let emitted = '';
  let activeTarget: 'core' | 'llvm' | 'js' = 'llvm';
  if (target === 'core') {
    emitted = coreIr;
    activeTarget = 'core';
  } else if (target === 'llvm') {
    emitted = llvmIr;
    activeTarget = 'llvm';
  } else if (target === 'js' || target === 'node') {
    emitted = jsCode;
    activeTarget = 'js';
  } else {
    return {
      exitCode: 1,
      cwd,
      lines: [plainLine(`Unknown build target '${target}'. Valid targets: llvm, core, js, node`, 'error')],
    };
  }

  const lines: TerminalLine[] = [];
  if (emitCore && target !== 'core') {
    lines.push(plainLine('--- Core IR ---', 'accent', true));
    for (const l of coreIr.split('\n').slice(0, 60)) {
      lines.push(plainLine(l, 'code'));
    }
    lines.push(plainLine('---------------', 'accent'));
  }

  const elapsed = `${Math.round(performance.now() - startTime)}ms`;
  const relEntry = relativeToRoot(projectRoot, compiled.entryPath);
  let fsChanged = false;
  let openFile: string | undefined;

  if (outputRel) {
    const dest = resolveVfsPath(host, cwd, outputRel);
    host.writeFile(dest, emitted);
    fsChanged = true;
    openFile = dest;
    lines.push(
      line(
        seg('✓ Compiled ', 'success', true),
        seg(relEntry, 'default', true),
        seg(' -> ', 'dim'),
        seg(relativeToRoot(projectRoot, dest), 'accent', true),
        seg(` [target: ${target}, ${elapsed}]`, 'dim')
      )
    );
  } else {
    for (const l of emitted.split('\n')) {
      lines.push(plainLine(l, 'code'));
    }
    lines.push(plainLine(`[built ${relEntry} -> ${target} in ${elapsed}]`, 'dim'));
  }

  return {
    exitCode: 0,
    cwd,
    lines,
    fsChanged,
    openFile,
    diagnostics: compiled.diagnostics,
    artifacts: { coreIr, llvmIr, jsCode, activeTarget },
  };
}

function executeCore(tokens: string[], ctx: BrowserCliContext): BrowserCliResult {
  const { args, flags } = parseCliTokens(tokens);
  const { host, projectRoot, cwd } = ctx;
  const evalCode = getFlagStr(flags, 'eval', 'e');
  const showStats = getFlagBool(flags, 'stats');

  let ast: Program;
  if (evalCode !== undefined) {
    ast = new Parser(new Lexer(evalCode).tokenize()).parseProgram();
  } else {
    const compiled = compileVirtualProject(host, projectRoot, cwd, args[0]);
    const errs = compiled.diagnostics.filter(d => d.diagnostic.severity === 'error');
    if (errs.length > 0 || !compiled.linkedProgram) {
      const lines: TerminalLine[] = [];
      appendDiagnosticsLines(lines, compiled.diagnostics, projectRoot);
      return { exitCode: 1, cwd, lines, diagnostics: compiled.diagnostics };
    }
    ast = compiled.linkedProgram;
  }

  const coreProg = new CoreLowerer().lower(ast);
  const coreText = coreToString(coreProg);
  const lines = coreText.split('\n').map(l => plainLine(l, 'code'));
  if (showStats) {
    lines.push(plainLine(''));
    lines.push(
      line(
        seg('Core IR Stats: ', 'accent', true),
        seg(`${coreProg.decls.length} declarations${coreProg.mainExpr ? ', 1 main expression' : ''}`, 'dim')
      )
    );
  }

  return {
    exitCode: 0,
    cwd,
    lines,
    artifacts: { coreIr: coreText, activeTarget: 'core' },
  };
}

function executeFmt(tokens: string[], ctx: BrowserCliContext): BrowserCliResult {
  const { args, flags } = parseCliTokens(tokens);
  const { host, projectRoot, cwd } = ctx;
  const checkOnly = getFlagBool(flags, 'check');
  const formatter = new Formatter();

  const targets: string[] = [];
  if (args[0]) {
    const resolved = resolveVfsPath(host, cwd, args[0]);
    if (!host.fileExists(resolved) || host.isDirectory(resolved)) {
      return { exitCode: 1, cwd, lines: [plainLine(`File not found: '${args[0]}'`, 'error')] };
    }
    targets.push(resolved);
  } else {
    const all = host.listFiles(cwd).filter(
      f => f.endsWith('.tl') && !f.includes('/vendor/') && !f.includes('/.typelang/')
    );
    targets.push(...all);
  }

  if (targets.length === 0) {
    return { exitCode: 0, cwd, lines: [plainLine('No .tl files found to format.', 'dim')] };
  }

  const lines: TerminalLine[] = [];
  let changed = 0;
  let needsFormatting = 0;

  for (const filePath of targets) {
    const original = host.readFile(filePath) ?? '';
    const formatted = formatter.format(original);
    const rel = relativeToRoot(projectRoot, filePath);
    if (formatted !== original) {
      if (checkOnly) {
        needsFormatting++;
        lines.push(line(seg('✗ Needs formatting: ', 'warn'), seg(rel, 'default')));
      } else {
        host.writeFile(filePath, formatted);
        changed++;
        lines.push(line(seg('✓ Formatted ', 'success'), seg(rel, 'accent')));
      }
    }
  }

  if (checkOnly) {
    if (needsFormatting > 0) {
      lines.push(plainLine(`${needsFormatting} file(s) need formatting. Run \`typelang fmt\` to fix.`, 'warn'));
      return { exitCode: 1, cwd, lines };
    }
    lines.push(plainLine(`All ${targets.length} file(s) match canonical TypeLang formatting.`, 'success'));
    return { exitCode: 0, cwd, lines };
  }

  if (changed === 0) {
    lines.push(plainLine(`All ${targets.length} file(s) already formatted.`, 'success'));
  }

  return { exitCode: 0, cwd, lines, fsChanged: changed > 0 };
}

function executeVerify(tokens: string[], ctx: BrowserCliContext): BrowserCliResult {
  const { args, flags } = parseCliTokens(tokens);
  const { host, projectRoot, cwd } = ctx;
  const isExamples = getFlagBool(flags, 'examples', 'smoke');
  const isSmoke = getFlagBool(flags, 'smoke');
  const filterRaw = (getFlagStr(flags, 'filter') || '').toLowerCase();
  const evalCode = getFlagStr(flags, 'eval', 'e');
  const isJson = getFlagBool(flags, 'json');

  const SMOKE_IDS = new Set([
    'gadt_eval',
    'records_methods',
    'pattern_matching',
    'monads_do_where',
    'manifest_aliases_and_gist',
  ]);

  if (isExamples) {
    const selected = EXAMPLES.filter(ex => {
      if (isSmoke && !SMOKE_IDS.has(ex.id)) return false;
      if (filterRaw) {
        return (
          ex.id.toLowerCase().includes(filterRaw) ||
          ex.name.toLowerCase().includes(filterRaw) ||
          ex.category.toLowerCase().includes(filterRaw)
        );
      }
      return true;
    });
    const reports: ParityReport[] = selected.map(ex => verifyExampleParity(ex));
    const passed = reports.filter(r => r.passed).length;
    const failed = reports.length - passed;

    if (isJson) {
      return {
        exitCode: failed > 0 ? 1 : 0,
        cwd,
        lines: [plainLine(JSON.stringify({ total: reports.length, passed, failed, reports }, null, 2), 'code')],
      };
    }

    const lines: TerminalLine[] = [
      plainLine(`TypeLang 3-Way Codegen Parity Verification (${reports.length} example(s))`, 'accent', true),
    ];
    for (const r of reports) {
      lines.push(
        line(
          seg(r.passed ? '  ✓ ' : '  ✗ ', r.passed ? 'success' : 'error', true),
          seg(`[${r.kind}] `, 'dim'),
          seg(r.name, 'default', true),
          seg(`  EV:${r.evaluator.status} JS:${r.js.status} LLVM:${r.llvm.status}`, 'dim')
        )
      );
      if (!r.passed && r.diff) {
        lines.push(plainLine(`      Cause: ${r.diff.message}`, 'error'));
      }
    }
    lines.push(
      plainLine(
        failed > 0
          ? `✗ Parity failed: ${failed}/${reports.length} mismatch(es).`
          : `✓ All ${passed}/${reports.length} examples passed 3-way parity.`,
        failed > 0 ? 'error' : 'success',
        true
      )
    );
    return { exitCode: failed > 0 ? 1 : 0, cwd, lines };
  }

  let report: ParityReport;
  let label = 'inline.tl';

  if (evalCode !== undefined) {
    report = verifyProgramParity(evalCode, { id: 'inline', name: 'inline.tl' });
  } else {
    const compiled = compileVirtualProject(host, projectRoot, cwd, args[0]);
    label = relativeToRoot(projectRoot, compiled.entryPath);
    const allSources = Object.values(compiled.sourceFiles).join('\n');
    const errs = compiled.diagnostics.filter(d => d.diagnostic.severity === 'error').map(d => d.diagnostic);
    report = verifyCheckedAstParity(
      compiled.linkedProgram,
      errs,
      compiled.diagnostics.length,
      allSources,
      { id: compiled.entryPath, name: label }
    );
  }

  if (isJson) {
    return {
      exitCode: report.passed ? 0 : 1,
      cwd,
      lines: [plainLine(JSON.stringify(report, null, 2), 'code')],
    };
  }

  const lines: TerminalLine[] = [
    plainLine(`Parity Report: ${label} [${report.kind}] (${report.durationMs}ms)`, 'accent', true),
    line(seg('  Evaluator : ', 'dim'), seg(report.evaluator.status, report.evaluator.status === 'pass' ? 'success' : 'error')),
    line(seg('  JavaScript: ', 'dim'), seg(report.js.status, report.js.status === 'pass' ? 'success' : 'error')),
    line(seg('  LLVM IR   : ', 'dim'), seg(report.llvm.status, report.llvm.status === 'pass' ? 'success' : 'error')),
  ];

  if (!report.passed && report.diff) {
    lines.push(plainLine(`  Divergence: ${report.diff.message}`, 'error'));
  } else if (report.kind === 'console' && report.llvm.lines.length > 0) {
    lines.push(plainLine('  Synchronized stdout:', 'dim'));
    for (const outLine of report.llvm.lines.slice(0, 12)) {
      lines.push(plainLine(`    ${outLine}`, 'default'));
    }
  }

  lines.push(
    plainLine(
      report.passed ? `✓ All backends agree for ${label}.` : `✗ Parity failed for ${label}.`,
      report.passed ? 'success' : 'error',
      true
    )
  );
  return { exitCode: report.passed ? 0 : 1, cwd, lines };
}

function executeDocs(tokens: string[], cwd: string): BrowserCliResult {
  const { args } = parseCliTokens(tokens);
  const query = args[0];

  if (!query) {
    const lines: TerminalLine[] = [
      plainLine('TypeLang Standard Library Modules:', 'accent', true),
      ...STDLIB_MODULES.map(m =>
        line(seg(`  ${m.name.padEnd(10)} `, 'info', true), seg(m.description, 'default'))
      ),
      plainLine('Run `typelang docs Array` or `typelang docs println` for details.', 'dim'),
    ];
    return { exitCode: 0, cwd, lines };
  }

  const mod = STDLIB_MODULES.find(m => m.name.toLowerCase() === query.toLowerCase());
  if (mod) {
    const lines: TerminalLine[] = [
      line(seg(`module ${mod.name}`, 'accent', true), seg(` — ${mod.description}`, 'default')),
      ...mod.functions.map(fn =>
        line(seg(`  ${fn.signature}`, 'code'), seg(`  // ${fn.description}`, 'dim'))
      ),
    ];
    return { exitCode: 0, cwd, lines };
  }

  const modDocStr = getStdLibModuleDoc(query);
  if (modDocStr) {
    return {
      exitCode: 0,
      cwd,
      lines: modDocStr.split('\n').map(l => plainLine(l, 'default')),
    };
  }

  const rootFnDoc = getRootBuiltinDoc(query);
  if (rootFnDoc) {
    return {
      exitCode: 0,
      cwd,
      lines: rootFnDoc.split('\n').map(l => plainLine(l, 'default')),
    };
  }

  return { exitCode: 1, cwd, lines: [plainLine(`No documentation found for '${query}'.`, 'error')] };
}

// ============================================================================
// Virtual Filesystem Shell Helpers
// ============================================================================

function executeLs(tokens: string[], ctx: BrowserCliContext): BrowserCliResult {
  const { args, flags } = parseCliTokens(tokens);
  const showAll = getFlagBool(flags, 'a', 'all');
  const target = resolveVfsPath(ctx.host, ctx.cwd, args[0] || '.');

  if (!ctx.host.fileExists(target)) {
    return { exitCode: 1, cwd: ctx.cwd, lines: [plainLine(`ls: '${args[0] || target}': No such file or directory`, 'error')] };
  }
  if (!ctx.host.isDirectory(target)) {
    return { exitCode: 0, cwd: ctx.cwd, lines: [plainLine(target.split('/').pop() || target, 'default')] };
  }

  const entries = ctx.host.listDir(target).filter(e => showAll || !e.name.startsWith('.'));
  if (entries.length === 0) {
    return { exitCode: 0, cwd: ctx.cwd, lines: [plainLine('(empty directory)', 'dim')] };
  }

  const lines: TerminalLine[] = entries.map(e =>
    e.kind === 'dir'
      ? line(seg(`${e.name}/`, 'info', true))
      : line(seg(e.name.padEnd(28), 'default'), seg(`${e.size} B`, 'dim'))
  );
  return { exitCode: 0, cwd: ctx.cwd, lines };
}

function executeTree(tokens: string[], ctx: BrowserCliContext): BrowserCliResult {
  const { args } = parseCliTokens(tokens);
  const target = resolveVfsPath(ctx.host, ctx.cwd, args[0] || '.');
  if (!ctx.host.isDirectory(target)) {
    return { exitCode: 1, cwd: ctx.cwd, lines: [plainLine(`tree: '${args[0] || target}' is not a directory`, 'error')] };
  }

  const lines: TerminalLine[] = [plainLine(relativeToRoot(ctx.projectRoot, target) || '/', 'info', true)];
  const walk = (dir: string, prefix: string, depth: number) => {
    if (depth > 6) return;
    const entries = ctx.host.listDir(dir);
    entries.forEach((entry, idx) => {
      const isLast = idx === entries.length - 1;
      const connector = isLast ? '└── ' : '├── ';
      lines.push(
        line(
          seg(prefix + connector, 'dim'),
          seg(entry.name + (entry.kind === 'dir' ? '/' : ''), entry.kind === 'dir' ? 'info' : 'default', entry.kind === 'dir')
        )
      );
      if (entry.kind === 'dir') {
        walk(entry.path, prefix + (isLast ? '    ' : '│   '), depth + 1);
      }
    });
  };
  walk(target, '', 0);
  return { exitCode: 0, cwd: ctx.cwd, lines };
}

function executeCat(tokens: string[], ctx: BrowserCliContext): BrowserCliResult {
  const { args } = parseCliTokens(tokens);
  if (!args[0]) {
    return { exitCode: 1, cwd: ctx.cwd, lines: [plainLine('Usage: cat <file>', 'error')] };
  }
  const target = resolveVfsPath(ctx.host, ctx.cwd, args[0]);
  const content = ctx.host.readFile(target);
  if (content === null || ctx.host.isDirectory(target)) {
    return { exitCode: 1, cwd: ctx.cwd, lines: [plainLine(`cat: '${args[0]}': File not found`, 'error')] };
  }
  return {
    exitCode: 0,
    cwd: ctx.cwd,
    lines: content.replace(/\r\n/g, '\n').split('\n').map(l => plainLine(l, 'code')),
  };
}

function executeCd(tokens: string[], ctx: BrowserCliContext): BrowserCliResult {
  const { args } = parseCliTokens(tokens);
  const dest = resolveVfsPath(ctx.host, ctx.cwd, args[0] || ctx.projectRoot);
  if (!ctx.host.isDirectory(dest)) {
    return { exitCode: 1, cwd: ctx.cwd, lines: [plainLine(`cd: '${args[0]}': Directory not found`, 'error')] };
  }
  return { exitCode: 0, cwd: dest, lines: [] };
}

function executeMkdir(tokens: string[], ctx: BrowserCliContext): BrowserCliResult {
  const { args } = parseCliTokens(tokens);
  if (!args[0]) return { exitCode: 1, cwd: ctx.cwd, lines: [plainLine('Usage: mkdir <dir>', 'error')] };
  const dest = resolveVfsPath(ctx.host, ctx.cwd, args[0]);
  ctx.host.mkdir(dest);
  return { exitCode: 0, cwd: ctx.cwd, lines: [], fsChanged: true };
}

function executeTouch(tokens: string[], ctx: BrowserCliContext): BrowserCliResult {
  const { args } = parseCliTokens(tokens);
  if (!args[0]) return { exitCode: 1, cwd: ctx.cwd, lines: [plainLine('Usage: touch <file>', 'error')] };
  const dest = resolveVfsPath(ctx.host, ctx.cwd, args[0]);
  if (!ctx.host.fileExists(dest)) {
    ctx.host.writeFile(dest, '');
  }
  return { exitCode: 0, cwd: ctx.cwd, lines: [], fsChanged: true, openFile: dest };
}

function executeRm(tokens: string[], ctx: BrowserCliContext): BrowserCliResult {
  const { args, flags } = parseCliTokens(tokens);
  const recursive = getFlagBool(flags, 'r', 'R', 'f', 'rf');
  if (!args[0]) return { exitCode: 1, cwd: ctx.cwd, lines: [plainLine('Usage: rm [-r] <path>', 'error')] };
  const target = resolveVfsPath(ctx.host, ctx.cwd, args[0]);
  if (target === '/' || target === ctx.projectRoot) {
    return { exitCode: 1, cwd: ctx.cwd, lines: [plainLine(`Refusing to delete protected directory '${target}'.`, 'error')] };
  }
  const ok = ctx.host.deleteFile(target, recursive);
  if (!ok) {
    return { exitCode: 1, cwd: ctx.cwd, lines: [plainLine(`rm: '${args[0]}': No such file or directory`, 'error')] };
  }
  return { exitCode: 0, cwd: ctx.cwd, lines: [], fsChanged: true };
}

function executeMv(tokens: string[], ctx: BrowserCliContext): BrowserCliResult {
  const { args } = parseCliTokens(tokens);
  if (args.length < 2) return { exitCode: 1, cwd: ctx.cwd, lines: [plainLine('Usage: mv <src> <dst>', 'error')] };
  const src = resolveVfsPath(ctx.host, ctx.cwd, args[0]);
  const dst = resolveVfsPath(ctx.host, ctx.cwd, args[1]);
  ctx.host.renamePath(src, dst);
  return { exitCode: 0, cwd: ctx.cwd, lines: [], fsChanged: true };
}

/**
 * Executes a shell command in the browser against VirtualSystemHost.
 */
export async function executeBrowserCliCommand(
  rawInput: string,
  ctx: BrowserCliContext
): Promise<BrowserCliResult> {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { exitCode: 0, lines: [], cwd: ctx.cwd };
  }

  let tokens: string[];
  try {
    tokens = tokenizeShellInput(trimmed);
  } catch (err: any) {
    return {
      exitCode: 1,
      cwd: ctx.cwd,
      lines: [plainLine(err?.message || String(err), 'error')],
    };
  }

  if (tokens.length === 0) {
    return { exitCode: 0, lines: [], cwd: ctx.cwd };
  }

  // Strip optional leading `typelang` or `tlc` binary name
  if (tokens[0] === 'typelang' || tokens[0] === 'tlc') {
    tokens = tokens.slice(1);
    if (tokens.length === 0) {
      return { ...executeHelp(), cwd: ctx.cwd };
    }
  }

  const cmd = tokens[0].toLowerCase();
  const rest = tokens.slice(1);

  try {
    switch (cmd) {
      case 'help':
      case '-h':
      case '--help':
        return { ...executeHelp(), cwd: ctx.cwd };

      case 'version':
      case '-v':
      case '--version':
        return { exitCode: 0, cwd: ctx.cwd, lines: [plainLine(`typelang ${TYPELANG_VERSION}`, 'accent', true)] };

      case 'init':
        return executeInit(rest, ctx);

      case 'install':
      case 'i':
      case 'add':
        return await executeInstall(rest, ctx);

      case 'update':
      case 'up':
      case 'upgrade':
        return await executeUpdate(rest, ctx);

      case 'remove':
      case 'uninstall':
        return executeRemove(rest, ctx);

      case 'outdated':
        return await executeOutdated(rest, ctx);

      case 'check':
      case 'c': {
        const res = executeCheck(rest, ctx);
        const parsed = parseCliTokens(rest);
        if (getFlagBool(parsed.flags, 'watch', 'w')) {
          res.watchMode = { action: 'check', fileArg: parsed.args[0] };
          res.lines.push(plainLine('Watching workspace files for changes (check). Type `watch stop` to disable.', 'accent'));
        }
        return res;
      }

      case 'run':
      case 'r': {
        const res = executeRun(rest, ctx);
        const parsed = parseCliTokens(rest);
        if (getFlagBool(parsed.flags, 'watch', 'w')) {
          res.watchMode = { action: 'run', fileArg: parsed.args[0] };
          res.lines.push(plainLine('Watching workspace files for changes (run). Type `watch stop` to disable.', 'accent'));
        }
        return res;
      }

      case 'watch':
      case 'w': {
        const parsed = parseCliTokens(rest);
        const sub = (parsed.args[0] || 'check').toLowerCase();
        if (sub === 'stop' || sub === 'off') {
          return {
            exitCode: 0,
            cwd: ctx.cwd,
            watchMode: { action: 'stop' },
            lines: [plainLine('Stopped watching workspace files.', 'dim')],
          };
        }
        const isRun = sub === 'run' || sub === 'r';
        const isCheck = sub === 'check' || sub === 'c';
        const fileArg = isRun || isCheck ? parsed.args[1] : parsed.args[0];
        const forwarded = fileArg ? [fileArg] : [];
        const res = isRun ? executeRun(forwarded, ctx) : executeCheck(forwarded, ctx);
        res.watchMode = { action: isRun ? 'run' : 'check', fileArg };
        res.lines.push(
          plainLine(
            `Watching workspace files for changes (${isRun ? 'run' : 'check'}). Type \`watch stop\` to disable.`,
            'accent'
          )
        );
        return res;
      }

      case 'build':
      case 'compile':
      case 'b':
        return executeBuild(rest, ctx);

      case 'core':
        return executeCore(rest, ctx);

      case 'fmt':
      case 'format':
      case 'f':
        return executeFmt(rest, ctx);

      case 'verify':
      case 'parity':
        return executeVerify(rest, ctx);

      case 'docs':
      case 'doc':
        return executeDocs(rest, ctx.cwd);

      case 'ls':
      case 'dir':
        return executeLs(rest, ctx);

      case 'tree':
        return executeTree(rest, ctx);

      case 'cat':
      case 'type':
        return executeCat(rest, ctx);

      case 'cd':
        return executeCd(rest, ctx);

      case 'pwd':
        return { exitCode: 0, cwd: ctx.cwd, lines: [plainLine(ctx.cwd, 'default')] };

      case 'mkdir':
        return executeMkdir(rest, ctx);

      case 'touch':
        return executeTouch(rest, ctx);

      case 'rm':
        return executeRm(rest, ctx);

      case 'mv':
        return executeMv(rest, ctx);

      case 'clear':
      case 'cls':
        return { exitCode: 0, cwd: ctx.cwd, lines: [], clearTerminal: true };

      default:
        return {
          exitCode: 1,
          cwd: ctx.cwd,
          lines: [
            line(seg(`Unknown command '${cmd}'. `, 'error'), seg('Run `help` to list available commands.', 'dim')),
          ],
        };
    }
  } catch (err: any) {
    const msg = err?.message || String(err);
    const diag = createDiagnosticFromError(err, '');
    return {
      exitCode: 1,
      cwd: ctx.cwd,
      lines: [
        plainLine(`Error: ${msg}`, 'error', true),
      ],
      diagnostics: msg.includes('line')
        ? [{ filePath: ctx.projectRoot + '/src/main.tl', diagnostic: diag }]
        : undefined,
    };
  }
}
