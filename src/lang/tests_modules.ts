// ============================================================================
// TypeLang Module System, Manifest, Cycle, Privacy & Cross-File LSP Tests
// Strictly browser-safe using virtual in-memory SystemHost.
// ============================================================================

import {
  parseJsonc,
  parseManifestText,
  upsertDependencyInManifestText,
  removeDependencyFromManifestText,
  parseLockfile,
  stringifyLockfile,
  parseGitDependencySpec,
  LOCKFILE_FILENAME,
} from './manifest';
import { ProjectWorkspace, SystemHost } from './workspace';
import { VirtualSystemHost } from './vfs';
import { compileAndBundleWorkspace } from './bundler';
import { verifyCheckedAstParity } from './parity';
import {
  getHoverInformation,
  getCompletionInformation,
  getDefinitionLocation,
  getRenameLocations,
  getReferencesLocations,
  getSignatureHelp,
  getInlineValues,
  getMissingImportQuickFixes,
  clearLspAnalysisCache,
} from './lsp';
import {
  createCacheSnapshot,
  parseCacheSnapshot,
  isSnapshotProjectFresh,
  collectSnapshotDiagnostics,
} from './incremental_cache';
import {
  compileVirtualProject,
  completeBrowserCliInput,
  tokenizeShellInput,
} from './browser_cli';
import { createInitialRuntimeEnv, Evaluator } from './evaluator';
import { Lexer } from './lexer';
import { Parser } from './parser';
import { TypeChecker } from './checker';
import { JSCodeGenerator } from './codegen_js';

export interface ModuleSuiteOptions {
  filter?: string;
  verbose?: boolean;
}

export interface ModuleSuiteResult {
  total: number;
  passed: number;
  failed: number;
  errors: string[];
}

class MemorySystemHost implements SystemHost {
  private files = new Map<string, string>();
  private cacheDir: string | null;

  constructor(initialFiles: Record<string, string>, cacheDir: string | null = '/cache/git') {
    for (const [k, v] of Object.entries(initialFiles)) {
      this.files.set(this.normalize(k), v);
    }
    this.cacheDir = cacheDir;
  }

  private normalize(p: string): string {
    const parts = p.replace(/\\/g, '/').split('/');
    const out: string[] = [];
    for (const seg of parts) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        out.pop();
      } else {
        out.push(seg);
      }
    }
    return '/' + out.join('/');
  }

  public setFile(p: string, content: string): void {
    this.files.set(this.normalize(p), content);
  }

  public readFile(p: string): string | null {
    return this.files.get(this.normalize(p)) ?? null;
  }

  public fileExists(p: string): boolean {
    const norm = this.normalize(p);
    return this.files.has(norm) || this.isDirectory(norm);
  }

  public isDirectory(p: string): boolean {
    const norm = this.normalize(p);
    if (norm === '/') return true;
    const prefix = norm + '/';
    for (const k of this.files.keys()) {
      if (k.startsWith(prefix)) return true;
    }
    return false;
  }

  public resolvePath(basePath: string, relativePath: string): string {
    if (relativePath.startsWith('/')) return this.normalize(relativePath);
    if (relativePath === '.') return this.normalize(basePath);
    const joined = basePath.endsWith('/') ? basePath + relativePath : basePath + '/' + relativePath;
    return this.normalize(joined);
  }

  public dirname(p: string): string {
    const norm = this.normalize(p);
    const idx = norm.lastIndexOf('/');
    if (idx <= 0) return '/';
    return norm.slice(0, idx);
  }

  public getGlobalCacheDir(): string | null {
    return this.cacheDir;
  }

  public listFiles(dirPath: string): string[] {
    const norm = this.normalize(dirPath);
    const prefix = norm === '/' ? '/' : norm + '/';
    return Array.from(this.files.keys())
      .filter(k => k === norm || k.startsWith(prefix))
      .sort();
  }
}

function assert(cond: any, message: string): void {
  if (!cond) throw new Error(message);
}

export function runModuleSystemTests(options: ModuleSuiteOptions = {}): ModuleSuiteResult {
  const filterLower = options.filter?.trim().toLowerCase();

  const cases: Array<{ name: string; fn: () => void }> = [
    {
      name: 'JSONC manifest parser handles comments, trailing commas, and preserves string URLs',
      fn: () => {
        const jsonc = `{
          // Primary package info
          "name": "demo-app",
          "version": "0.1.0",
          "entry": "src/main.tl", /* block comment */
          "paths": {
            "@/*": "src/*", // trailing comma next
          },
          "dependencies": {
            // Note: URLs with // inside quotes MUST NOT be stripped
            "MathLib": {
              "git": "https://github.com/acme/math.git",
              "tag": "v1.2.0",
            },
          },
        }`;

        const parsed = parseJsonc(jsonc);
        assert(parsed.name === 'demo-app', 'Expected name demo-app');
        assert(parsed.paths['@/*'] === 'src/*', 'Expected @/* alias');
        assert(parsed.dependencies.MathLib.git === 'https://github.com/acme/math.git', 'Expected intact git URL');

        const manifest = parseManifestText(jsonc, 'jsonc', 'typelang.jsonc');
        assert(manifest.entry === 'src/main.tl', 'Expected entry src/main.tl');

        // Verify comment-preserving dependency upsert
        const updatedJsonc = upsertDependencyInManifestText(jsonc, 'jsonc', 'CoreUtil', {
          git: 'https://github.com/acme/core.git',
          branch: 'main',
        });
        assert(updatedJsonc.includes('// Primary package info'), 'Expected header comment preserved');
        assert(updatedJsonc.includes('// Note: URLs with // inside quotes MUST NOT be stripped'), 'Expected inline comment preserved');
        const reparsed = parseManifestText(updatedJsonc, 'jsonc', 'typelang.jsonc');
        assert((reparsed.dependencies?.['CoreUtil'] as any)?.git === 'https://github.com/acme/core.git', 'Expected inserted dep');
      },
    },
    {
      name: 'TOML manifest and typelang.lock codec round-trip cleanly',
      fn: () => {
        const toml = `# TypeLang Manifest
name = "toml-app"
version = "0.2.0"
entry = "src/main.tl"

[paths]
"@/*" = "src/*"

[dependencies]
Helper = { git = "https://github.com/acme/helper.git", tag = "v0.3.1", subdir = "pkg" }
`;
        const manifest = parseManifestText(toml, 'toml', 'typelang.toml');
        assert(manifest.paths?.['@/*'] === 'src/*', 'Expected @/* path alias');
        const dep = manifest.dependencies?.Helper as any;
        assert(dep?.tag === 'v0.3.1' && dep?.subdir === 'pkg', 'Expected TOML inline dependency table');

        const updatedToml = upsertDependencyInManifestText(toml, 'toml', 'Net', 'github.com/acme/net@v1.0.0');
        assert(updatedToml.includes('# TypeLang Manifest'), 'Expected TOML comment preserved');
        const reparsed = parseManifestText(updatedToml, 'toml', 'typelang.toml');
        assert(reparsed.dependencies?.Net === 'github.com/acme/net@v1.0.0', 'Expected string dependency added');

        const lockText = stringifyLockfile({
          version: 1,
          packages: {
            'github.com/acme/helper': {
              canonical: 'github.com/acme/helper',
              url: 'https://github.com/acme/helper.git',
              commit: 'a'.repeat(40),
              integrity: 'sha256-' + 'b'.repeat(64),
              subdir: 'pkg',
              requestedRef: 'v0.3.1',
              dependencies: { CoreLib: 'github.com/acme/core' },
            },
          },
        });
        const lock = parseLockfile(lockText);
        assert(lock.version === 1 && Object.keys(lock.packages).length === 1, 'Expected 1 locked package');
        assert(lock.packages['github.com/acme/helper'].commit === 'a'.repeat(40), 'Expected commit preserved');
        assert(lock.packages['github.com/acme/helper'].dependencies?.CoreLib === 'github.com/acme/core', 'Expected transitive deps record preserved');

        const gitSpec = parseGitDependencySpec('github.com/acme/math@v2.0.0//sub/pkg');
        assert(gitSpec.canonicalKey === 'github.com/acme/math', 'Expected canonical path');
        assert(gitSpec.cloneUrl === 'https://github.com/acme/math.git', 'Expected HTTPS clone URL');
        assert(gitSpec.requestedRef?.value === 'v2.0.0' && gitSpec.subdir === 'sub/pkg', 'Expected ref and subdir');
      },
    },
    {
      name: 'Workspace resolves relative paths, @/* aliases, index.tl, and wildcard/namespace imports across all 3 backends',
      fn: () => {
        const host = new MemorySystemHost({
          '/proj/typelang.jsonc': `{
            // App manifest
            "name": "multi-app",
            "version": "0.1.0",
            "entry": "src/main.tl",
            "paths": {
              "@/*": "src/*",
            },
          }`,
          '/proj/src/core/base.tl': `
export function square(n: number): number {
  return n * n;
}
`,
          '/proj/src/utils/math.tl': `
import { square } from "../core/base";

export function sumSquares(a: number, b: number): number {
  return square(a) + square(b);
}
`,
          '/proj/src/models/index.tl': `
export type Box<T> = Wrap(v: T);
export function unwrapNum(b: Box<number>): number {
  return match (b) {
    Wrap(v) => v
  };
}
`,
          '/proj/src/main.tl': `
import * as MathMod from "@/utils/math";
import { Wrap, unwrapNum } from "@/models";

let total = MathMod.sumSquares(3, 4);
let boxed = Wrap(total);
println(to_string(unwrapNum(boxed)));
`,
        });

        const ws = new ProjectWorkspace(host);
        const bundled = compileAndBundleWorkspace(ws, '/proj/src/main.tl');
        const errs = bundled.diagnostics.filter(d => d.severity === 'error');
        assert(errs.length === 0, `Expected 0 errors, got: ${errs.map(e => e.message).join('; ')}`);
        assert(bundled.records.length === 4, `Expected 4 compiled files, got ${bundled.records.length}`);

        const parity = verifyCheckedAstParity(
          bundled.linkedProgram,
          errs,
          bundled.diagnostics.length,
          host.readFile('/proj/src/main.tl') || '',
          { expectedStdout: ['25'] }
        );
        assert(parity.passed, `Expected 3-way parity pass: ${parity.diff?.message || ''}`);
      },
    },
    {
      name: 'Workspace detects 3-file circular dependencies with readable cycle chain',
      fn: () => {
        const host = new MemorySystemHost({
          '/proj/typelang.toml': `name = "cycle-app"\nversion = "0.1.0"\nentry = "src/a.tl"\n`,
          '/proj/src/a.tl': `import { bFn } from "./b";\nexport function aFn(): number { bFn(); }\nprintln(to_string(aFn()));`,
          '/proj/src/b.tl': `import { cFn } from "./c";\nexport function bFn(): number { cFn(); }`,
          '/proj/src/c.tl': `import { aFn } from "./a";\nexport function cFn(): number { aFn(); }`,
        });

        const ws = new ProjectWorkspace(host);
        const bundled = compileAndBundleWorkspace(ws, '/proj/src/a.tl');
        const cycleErr = bundled.diagnostics.find(d => d.message.includes('Circular dependency detected'));
        assert(Boolean(cycleErr), `Expected circular dependency error, got: ${bundled.diagnostics.map(d => d.message).join(' | ')}`);
        assert(
          cycleErr!.message.includes('src/a.tl -> src/b.tl -> src/c.tl -> src/a.tl'),
          `Expected exact cycle chain, got: ${cycleErr!.message}`
        );
      },
    },
    {
      name: 'Strict per-file export privacy blocks unexported functions, types, aliases, values, and submodules across files',
      fn: () => {
        const makeHost = (mainCode: string) =>
          new MemorySystemHost({
            '/proj/typelang.toml': `name = "priv"\nversion = "0.1.0"\nentry = "src/main.tl"\n`,
            '/proj/src/lib.tl': `
let secretVal = 99;
function secretFn(x: number): number { return x + 1; }
type SecretType = Hidden(v: number);
type SecretAlias = number;
module SecretMod {
  export function nested(): number { return 7; }
}
export function publicFn(x: number): number { return secretFn(x); }
export module PublicMod {
  export function visible(): number { return 123; }
}
`,
            '/proj/src/main.tl': mainCode,
          });

        const badCases = [
          `import { secretFn } from "./lib";\nprintln(to_string(secretFn(1)));`,
          `import { secretVal } from "./lib";\nprintln(to_string(secretVal));`,
          `import { SecretType } from "./lib";\nlet x: number = 1;`,
          `import { SecretAlias } from "./lib";\nlet x: number = 1;`,
          `import * as L from "./lib";\nprintln(to_string(L.secretFn(1)));`,
          `import { SecretMod } from "./lib";\nprintln(to_string(SecretMod.nested()));`,
        ];

        for (const code of badCases) {
          const ws = new ProjectWorkspace(makeHost(code));
          ws.checkFile('/proj/src/main.tl');
          const privErr = ws.diagnostics.find(d => d.message.includes('Privacy error'));
          assert(
            Boolean(privErr),
            `Expected Privacy error for:\n${code}\nGot diagnostics: ${ws.diagnostics.map(d => d.message).join(' | ')}`
          );
        }

        // Valid exported accesses must pass cleanly across all 3 engines
        const goodWs = new ProjectWorkspace(
          makeHost(`
import { publicFn, PublicMod } from "./lib";
import * as L from "./lib";
println(to_string(publicFn(4) + PublicMod.visible() + L.PublicMod.visible()));
`)
        );
        const bundled = compileAndBundleWorkspace(goodWs, '/proj/src/main.tl');
        const errs = bundled.diagnostics.filter(d => d.severity === 'error');
        assert(errs.length === 0, `Expected valid exported import to succeed, got: ${errs.map(e => e.message).join(' | ')}`);
        const parity = verifyCheckedAstParity(bundled.linkedProgram, errs, bundled.diagnostics.length, 'println(...)');
        assert(parity.passed && parity.llvm.lines[0] === '251', `Expected 251 across all engines, got ${parity.llvm.lines[0]}`);
      },
    },
    {
      name: 'Manifest path aliases and locked vendor/cache package imports resolve deterministically',
      fn: () => {
        const fakeIntegrity = 'sha256-' + '0'.repeat(64);
        const host = new MemorySystemHost(
          {
            '/app/typelang.toml': `
name = "pkg-consumer"
version = "0.1.0"
entry = "src/main.tl"

[dependencies]
AcmeMath = { git = "https://github.com/acme/math.git", tag = "v1.0.0" }
`,
            [`/app/${LOCKFILE_FILENAME}`]: stringifyLockfile({
              version: 1,
              packages: {
                'github.com/acme/math': {
                  canonical: 'github.com/acme/math',
                  url: 'https://github.com/acme/math.git',
                  commit: '1234567890abcdef1234567890abcdef12345678',
                  integrity: fakeIntegrity,
                  requestedRef: 'v1.0.0',
                },
              },
            }),
            // Vendored copy takes precedence over global cache even if global cache is empty
            '/app/vendor/github.com/acme/math/typelang.toml': `name = "acme-math"\nversion = "1.0.0"\nentry = "src/lib.tl"\n`,
            '/app/vendor/github.com/acme/math/src/lib.tl': `
export function triple(n: number): number { return n * 3; }
`,
            '/app/vendor/github.com/acme/math/src/extra.tl': `
export function addTen(n: number): number { return n + 10; }
`,
            '/app/src/main.tl': `
import AcmeMath.{ triple }
import { addTen } from "github.com/acme/math/extra";

println(to_string(addTen(triple(5))));
`,
          },
          null
        );

        const ws = new ProjectWorkspace(host);
        const bundled = compileAndBundleWorkspace(ws, '/app/src/main.tl');
        const errs = bundled.diagnostics.filter(d => d.severity === 'error');
        assert(errs.length === 0, `Expected vendored dep resolution to pass, got: ${errs.map(e => e.message).join(' | ')}`);
        const parity = verifyCheckedAstParity(bundled.linkedProgram, errs, bundled.diagnostics.length, 'println(...)');
        assert(parity.passed && parity.llvm.lines[0] === '25', `Expected 25, got ${parity.llvm.lines[0]}`);
      },
    },
    {
      name: 'Cross-file LSP provides go-to-definition, hover docs, and privacy-filtered completions',
      fn: () => {
        const helperCode = `/// Adds two numbers together.
export function addNums(a: number, b: number): number {
  return a + b;
}

function hiddenHelper(): number {
  return 42;
}
`;
        const mainCode = `import * as H from "./helper";

let res = H.addNums(20, 22);
println(to_string(res));
`;
        const host = new MemorySystemHost({
          '/proj/typelang.toml': `name = "lsp-demo"\nversion = "0.1.0"\nentry = "src/main.tl"\n`,
          '/proj/src/helper.tl': helperCode,
          '/proj/src/main.tl': mainCode,
        });
        const ws = new ProjectWorkspace(host);
        ws.checkFile('/proj/src/main.tl');
        const ctx = { workspace: ws, filePath: '/proj/src/main.tl' };

        // Hover on `addNums` at line 3 ("let res = H.addNums(20, 22);")
        const addCol = 'let res = H.'.length + 2;
        const hover = getHoverInformation(mainCode, 3, addCol, ctx);
        assert(hover !== null, 'Expected hover result on H.addNums');
        const hoverText = hover!.contents.join('\n');
        assert(hoverText.includes('Adds two numbers together'), `Expected doc comment in hover, got:\n${hoverText}`);

        // Go-to-definition on `addNums` must jump to /proj/src/helper.tl line 2
        const def = getDefinitionLocation(mainCode, 3, addCol, ctx);
        assert(def !== null, 'Expected definition location for H.addNums');
        assert(def!.file === '/proj/src/helper.tl', `Expected def file /proj/src/helper.tl, got ${def!.file}`);
        assert(def!.line === 2, `Expected def line 2, got ${def!.line}`);

        // Completion after `H.` must include addNums and exclude hiddenHelper
        const dotCol = 'let res = H.'.length + 1;
        const comps = getCompletionInformation(mainCode, 3, dotCol, ctx);
        const labels = comps.map(c => c.label);
        assert(labels.includes('addNums'), `Expected addNums in H. completions, got: ${labels.join(', ')}`);
        assert(!labels.includes('hiddenHelper'), 'Expected private hiddenHelper to be excluded from H. completions');
      },
    },
    {
      name: 'GitHub Gist shorthand and HTTPS URLs normalize and resolve cleanly in VirtualSystemHost',
      fn: () => {
        const g1 = parseGitDependencySpec('gist.github.com/octocat/0123456789abcdef01234567');
        assert(g1.canonicalKey === 'gist.github.com/octocat/0123456789abcdef01234567', `Unexpected canonicalKey: ${g1.canonicalKey}`);
        assert(g1.cloneUrl === 'https://gist.github.com/octocat/0123456789abcdef01234567.git', `Unexpected cloneUrl: ${g1.cloneUrl}`);
        assert(g1.defaultAlias === 'gist_01234567', `Unexpected alias: ${g1.defaultAlias}`);

        const g2 = parseGitDependencySpec('gist.github.com/aa11bb22cc33dd44ee55@v1.0.0');
        assert(g2.canonicalKey === 'gist.github.com/aa11bb22cc33dd44ee55', `Unexpected 2-part canonical: ${g2.canonicalKey}`);
        assert(g2.requestedRef?.value === 'v1.0.0', 'Expected ref v1.0.0');

        const vfs = new VirtualSystemHost({}, '/.typelang/cache/git');
        const gistLibCode = `export function doubleVal(x: number): number { return x * 2; }\n`;
        vfs.writeFile('/app/vendor/gist.github.com/octocat/demo123/lib.tl', gistLibCode);
        const integrity = vfs.computeDirectorySha256('/app/vendor/gist.github.com/octocat/demo123');
        vfs.writeFile('/app/typelang.jsonc', `{\n  // Demo Gist dependency\n  "name": "gist-consumer",\n  "version": "0.1.0",\n  "entry": "src/main.tl",\n  "dependencies": { "GistUtils": "gist.github.com/octocat/demo123" }\n}\n`);
        vfs.writeFile('/app/typelang.lock', stringifyLockfile({
          version: 1,
          packages: {
            'gist.github.com/octocat/demo123': {
              canonical: 'gist.github.com/octocat/demo123',
              url: 'https://gist.github.com/octocat/demo123.git',
              commit: 'abcdef1234567890abcdef1234567890abcdef12',
              integrity,
            },
          },
        }));
        vfs.writeFile('/app/src/main.tl', `import GistUtils.{ doubleVal }\nprintln(to_string(doubleVal(21)));\n`);

        const ws = new ProjectWorkspace(vfs);
        const bundled = compileAndBundleWorkspace(ws, '/app/src/main.tl');
        const errs = bundled.diagnostics.filter((d: any) => d.severity === 'error');
        assert(errs.length === 0, `Expected Gist VFS build to pass, got: ${errs.map((e: any) => e.message).join('; ')}`);
        const parity = verifyCheckedAstParity(bundled.linkedProgram, errs, bundled.diagnostics.length, 'println(...)');
        assert(parity.passed && parity.llvm.lines[0] === '42', `Expected 42 from vendored Gist module, got ${parity.llvm.lines[0]}`);
      },
    },
    {
      name: 'Browser CLI shell tokenizer, tab completion, and compileVirtualProject work on VirtualSystemHost',
      fn: () => {
        const toks = tokenizeShellInput('typelang install "gist.github.com/octocat/demo123" --alias VecUtils --vendor');
        assert(toks.length === 6 && toks[2] === 'gist.github.com/octocat/demo123', `Unexpected tokens: ${JSON.stringify(toks)}`);

        const vfs = new VirtualSystemHost({
          '/project/typelang.jsonc': `// Commented JSONC\n{\n  "name": "cli-test",\n  "version": "0.1.0",\n  "entry": "src/main.tl",\n  "paths": { "@/*": "src/*" }\n}\n`,
          '/project/src/math.tl': `export function triple(n: number): number { return n * 3; }\n`,
          '/project/src/main.tl': `import { triple } from "@/math";\nprintln(to_string(triple(14)));\n`,
        });

        const cmdCompletions = completeBrowserCliInput('ch', vfs, '/project');
        assert(cmdCompletions.includes('check'), `Expected 'check' completion, got ${cmdCompletions.join(', ')}`);

        const pathCompletions = completeBrowserCliInput('cat src/ma', vfs, '/project');
        assert(pathCompletions.includes('src/math.tl') && pathCompletions.includes('src/main.tl'), `Unexpected path completions: ${pathCompletions.join(', ')}`);

        const compiled = compileVirtualProject(vfs, '/project', '/project');
        const errors = compiled.diagnostics.filter(d => d.diagnostic.severity === 'error');
        assert(errors.length === 0 && compiled.linkedProgram !== null, 'Expected compileVirtualProject to succeed with 0 errors');
      },
    },
    {
      name: 'Import path & @/* alias autocomplete and missing-import quick-fixes work across workspace files',
      fn: () => {
        const host = new MemorySystemHost({
          '/proj/typelang.jsonc': `{\n  "name": "ac-demo",\n  "version": "0.1.0",\n  "entry": "src/main.tl",\n  "paths": { "@/*": "src/*" },\n  "dependencies": { "ExtPkg": "github.com/acme/ext" }\n}\n`,
          '/proj/src/utils/math.tl': `export function doubleVal(n: number): number { return n * 2; }\nfunction secret(): number { return 0; }\n`,
          '/proj/src/main.tl': `import { doubleVal } from "@/"\n`,
        });
        const ws = new ProjectWorkspace(host);
        const ctx = { workspace: ws, filePath: '/proj/src/main.tl' };

        const lineText = `import { doubleVal } from "@/`;
        const comps = getCompletionInformation(lineText + '"\n', 1, lineText.length + 1, ctx);
        const labels = comps.map(c => c.label);
        assert(labels.includes('@/utils/math'), `Expected '@/utils/math' in import autocomplete, got: ${labels.join(', ')}`);

        // Missing-import quick-fix when referencing doubleVal without importing
        const brokenMain = `let x = doubleVal(10);\nprintln(to_string(x));\n`;
        host.setFile('/proj/src/main.tl', brokenMain);
        ws.invalidateFile('/proj/src/main.tl');
        ws.checkFile('/proj/src/main.tl');
        const undefDiag = ws.diagnostics.find(d => d.message.includes('doubleVal'));
        assert(Boolean(undefDiag?.quickFixes?.some(f => f.actionKind === 'insert_import' && f.replacementText?.includes('@/utils/math'))),
          `Expected insert_import quick-fix for doubleVal, got: ${JSON.stringify(undefDiag?.quickFixes)}`);

        const directFixes = getMissingImportQuickFixes('doubleVal', ctx);
        assert(directFixes.length === 1 && directFixes[0].moduleSpecifier === '@/utils/math', 'Expected getMissingImportQuickFixes to return @/utils/math');
        assert(getMissingImportQuickFixes('secret', ctx).length === 0, 'Private symbol must not appear in missing-import quick-fixes');
      },
    },
    {
      name: 'Cross-file symbol rename updates exported declaration, imports, and member usages while respecting scope privacy',
      fn: () => {
        const mathCode = `export function computeScore(x: number): number {\n  return x * 10;\n}\n`;
        const mainCode = `import { computeScore } from "./math";\nlet res = computeScore(4);\nprintln(to_string(res));\n`;
        const otherCode = `function computeScore(x: number): number {\n  return x + 1;\n}\nlet y = computeScore(9);\n`;
        const host = new MemorySystemHost({
          '/proj/typelang.toml': `name = "rename-demo"\nversion = "0.1.0"\nentry = "src/main.tl"\n`,
          '/proj/src/math.tl': mathCode,
          '/proj/src/main.tl': mainCode,
          '/proj/src/other.tl': otherCode,
        });
        const ws = new ProjectWorkspace(host);
        const ctx = { workspace: ws, filePath: '/proj/src/main.tl' };

        // Rename `computeScore` at call site on line 2 of main.tl
        const callCol = mainCode.split('\n')[1].indexOf('computeScore') + 2;
        const rename = getRenameLocations(mainCode, 2, callCol, 'calcPoints', ctx);
        assert(!rename.error, `Unexpected rename error: ${rename.error}`);
        assert(rename.affectedFiles.includes('/proj/src/math.tl'), 'Expected math.tl to be renamed');
        assert(rename.affectedFiles.includes('/proj/src/main.tl'), 'Expected main.tl to be renamed');
        assert(!rename.affectedFiles.includes('/proj/src/other.tl'), 'Unrelated local computeScore in other.tl MUST NOT be renamed');

        const mainEdits = rename.edits.filter(e => e.filePath === '/proj/src/main.tl');
        const mathEdits = rename.edits.filter(e => e.filePath === '/proj/src/math.tl');
        assert(mainEdits.length === 2, `Expected 2 edits in main.tl (import + call), got ${mainEdits.length}`);
        assert(mathEdits.length === 1, `Expected 1 edit in math.tl (declaration), got ${mathEdits.length}`);
      },
    },
    {
      name: 'Manifest removal preserves TOML/JSONC comments and browser CLI supports outdated, update, and remove',
      fn: () => {
        // 1. TOML comment preservation
        const tomlRaw = `# Project header\nname = "demo"\nversion = "0.1.0"\n\n[dependencies]\n# Keep note\nKeepLib = "github.com/acme/keep"\nDropLib = { git = "https://github.com/acme/drop.git", branch = "main" }\n`;
        const tomlRemoved = removeDependencyFromManifestText(tomlRaw, 'toml', 'DropLib');
        assert(tomlRemoved.removedAlias === 'DropLib', 'Expected TOML DropLib to be removed');
        assert(tomlRemoved.updatedText.includes('# Project header') && tomlRemoved.updatedText.includes('# Keep note'), 'Expected TOML comments to be preserved');
        const parsedToml = parseManifestText(tomlRemoved.updatedText, 'toml', 'typelang.toml');
        assert(Boolean(parsedToml.dependencies?.KeepLib) && !parsedToml.dependencies?.DropLib, 'Unexpected TOML deps after removal');

        // 2. JSONC comment preservation
        const jsoncRaw = `{\n  // JSONC header\n  "name": "demo",\n  "version": "0.1.0",\n  "dependencies": {\n    "KeepLib": "github.com/acme/keep",\n    "DropLib": "github.com/acme/drop"\n  }\n}\n`;
        const jsoncRemoved = removeDependencyFromManifestText(jsoncRaw, 'jsonc', 'DropLib');
        assert(jsoncRemoved.removedAlias === 'DropLib', 'Expected JSONC DropLib to be removed');
        assert(jsoncRemoved.updatedText.includes('// JSONC header'), 'Expected JSONC comment to be preserved');
        const parsedJsonc = parseManifestText(jsoncRemoved.updatedText, 'jsonc', 'typelang.jsonc');
        assert(Boolean(parsedJsonc.dependencies?.KeepLib) && !parsedJsonc.dependencies?.DropLib, 'Unexpected JSONC deps after removal');
      },
    },
    {
      name: 'Browser CLI tab-completion includes update, remove, and outdated commands',
      fn: () => {
        const vfs = new VirtualSystemHost({ '/project/typelang.toml': `name = "p"\nversion = "0.1.0"\n` });
        assert(completeBrowserCliInput('up', vfs, '/project').includes('update'), 'Expected tab-completion for update');
        assert(completeBrowserCliInput('rem', vfs, '/project').includes('remove'), 'Expected tab-completion for remove');
        assert(completeBrowserCliInput('out', vfs, '/project').includes('outdated'), 'Expected tab-completion for outdated');
        assert(completeBrowserCliInput('wa', vfs, '/project').includes('watch'), 'Expected tab-completion for watch');
      },
    },
    {
      name: 'Cross-file Find All References respects scope privacy and includeDeclaration flag',
      fn: () => {
        const mathCode = `export function calcTotal(a: number, b: number): number {\n  return a + b;\n}\n`;
        const mainCode = `import { calcTotal } from "./math";\nlet total = calcTotal(2, 3);\nprintln(to_string(total));\n`;
        const otherCode = `function calcTotal(x: number): number {\n  return x * 2;\n}\nlet z = calcTotal(5);\n`;
        const host = new MemorySystemHost({
          '/proj/typelang.toml': `name = "refs-demo"\nversion = "0.1.0"\nentry = "src/main.tl"\n`,
          '/proj/src/math.tl': mathCode,
          '/proj/src/main.tl': mainCode,
          '/proj/src/other.tl': otherCode,
        });
        const ws = new ProjectWorkspace(host);
        const ctx = { workspace: ws, filePath: '/proj/src/main.tl' };
        const callCol = mainCode.split('\n')[1].indexOf('calcTotal') + 2;

        const refsWithDecl = getReferencesLocations(mainCode, 2, callCol, ctx, { includeDeclaration: true });
        assert(refsWithDecl.some(r => r.filePath === '/proj/src/math.tl' && r.isDeclaration), 'Expected declaration in math.tl');
        assert(refsWithDecl.some(r => r.filePath === '/proj/src/main.tl' && r.line === 2), 'Expected call site in main.tl');
        assert(!refsWithDecl.some(r => r.filePath === '/proj/src/other.tl'), 'Unrelated local calcTotal in other.tl MUST NOT appear');

        const refsNoDecl = getReferencesLocations(mainCode, 2, callCol, ctx, { includeDeclaration: false });
        assert(!refsNoDecl.some(r => r.isDeclaration), 'Expected declarations to be excluded when includeDeclaration is false');
      },
    },
    {
      name: 'Signature help resolves user functions, nested call arguments, and module members',
      fn: () => {
        const code = `function formatPair(label: string, value: number, pad: boolean): string {\n  return label;\n}\nlet s = formatPair("x", formatPair("y", 1, true).length, true);\n`;
        // Cursor right after the comma before `true` (3rd param => activeParameter 2)
        const targetLine = `let s = formatPair("x", formatPair("y", 1, true).length, `;
        const help = getSignatureHelp(code, 4, targetLine.length + 1);
        assert(help !== null && help.signatures.length > 0, 'Expected signature help for formatPair');
        assert(help!.signatures[0].parameters.length === 3, `Expected 3 parameters, got ${help!.signatures[0].parameters.length}`);
        assert(help!.activeParameter === 2, `Expected activeParameter 2 (skipping nested call comma), got ${help!.activeParameter}`);

        const builtinHelp = getSignatureHelp(`concat("a", `, 1, `concat("a", `.length + 1);
        assert(builtinHelp !== null && builtinHelp.activeParameter === 1, 'Expected builtin concat signature help at parameter 1');
      },
    },
    {
      name: 'DOM.eval is gated behind explicit allowUnsafeEval opt-in',
      fn: () => {
        const defaultEnv = createInitialRuntimeEnv([]);
        assert(!defaultEnv.modules.has('DOM'), 'Expected DOM not to be globally preloaded');
        const defaultDomEval = defaultEnv.stdlibModules?.get('DOM')?.vars.get('eval');
        assert(typeof defaultDomEval === 'function', 'Expected DOM.eval binding to exist in stdlibModules');

        let threw = false;
        try {
          defaultDomEval('1 + 1');
        } catch (err: unknown) {
          threw = err instanceof Error && /allowUnsafeEval|disabled by default/i.test(err.message);
        }
        assert(threw, 'Expected DOM.eval to throw when allowUnsafeEval is not enabled');

        const optedInEnv = createInitialRuntimeEnv([], { allowUnsafeEval: true });
        const optedInDomEval = optedInEnv.stdlibModules?.get('DOM')?.vars.get('eval');
        assert(optedInDomEval('20 + 22') === 42, 'Expected DOM.eval to evaluate expressions when explicitly opted in');
      },
    },
    {
      name: 'Incremental ProjectWorkspace: content-hash cutoff, reverse-dependency invalidation, and manifest sync',
      fn: () => {
        const host = new MemorySystemHost({
          '/inc/typelang.toml': `name = "inc-demo"\nversion = "0.1.0"\nentry = "src/main.tl"\n`,
          '/inc/src/leaf.tl': `export function leaf(): number { return 10; }\n`,
          '/inc/src/mid.tl': `import { leaf } from "./leaf";\nexport function mid(): number { return leaf() + 1; }\n`,
          '/inc/src/sibling.tl': `export function sibling(): number { return 99; }\n`,
          '/inc/src/main.tl': `import { mid } from "./mid";\nimport { sibling } from "./sibling";\nprintln(to_string(mid() + sibling()));\n`,
        });

        const ws = new ProjectWorkspace(host);
        ws.syncManifestHash('/inc');
        ws.checkFile('/inc/src/main.tl');
        assert(ws.diagnostics.filter(d => d.severity === 'error').length === 0, 'Initial check should have 0 errors');

        const afterCold = ws.getCacheStats();
        assert(afterCold.misses >= 4, `Expected at least 4 cold misses, got ${JSON.stringify(afterCold)}`);

        // Identical save must NOT invalidate anything
        ws.resetCacheStats();
        const didInvalidateSame = ws.invalidateIfChanged('/inc/src/leaf.tl');
        assert(didInvalidateSame === false, 'Expected invalidateIfChanged to return false for unchanged content');
        ws.checkFile('/inc/src/main.tl');
        const afterNoop = ws.getCacheStats();
        assert(afterNoop.hits >= 1 && afterNoop.misses === 0, `Expected cache hit with 0 misses on unchanged re-check, got ${JSON.stringify(afterNoop)}`);

        // Body-only edit to leaf.tl keeps mid.tl, main.tl, and sibling.tl cached via early cutoff
        host.setFile('/inc/src/leaf.tl', `export function leaf(): number { return 20; }\n`);
        ws.resetCacheStats();
        const didInvalidateLeaf = ws.invalidateIfChanged('/inc/src/leaf.tl');
        assert(didInvalidateLeaf === true, 'Expected invalidateIfChanged to return true when leaf.tl changes');
        assert(ws.getFileRecord('/inc/src/sibling.tl') !== undefined, 'Unrelated sibling.tl MUST remain cached');

        ws.checkFile('/inc/src/main.tl');
        assert(ws.diagnostics.filter(d => d.severity === 'error').length === 0, 'Incremental re-check should succeed');
        const afterLeafBodyEdit = ws.getCacheStats();
        assert(afterLeafBodyEdit.earlyCutoffs === 1 && afterLeafBodyEdit.misses === 1, `Expected early cutoff with only leaf.tl rechecked, got ${JSON.stringify(afterLeafBodyEdit)}`);

        // Interface change to leaf.tl MUST invalidate mid.tl and main.tl while keeping sibling.tl cached
        host.setFile('/inc/src/leaf.tl', `export function leaf(): string { return "twenty"; }\n`);
        ws.resetCacheStats();
        ws.invalidateIfChanged('/inc/src/leaf.tl');
        ws.checkFile('/inc/src/main.tl');
        const afterLeafSigEdit = ws.getCacheStats();
        assert(afterLeafSigEdit.earlyCutoffs === 0 && afterLeafSigEdit.misses >= 3, `Expected signature change to propagate to mid.tl and main.tl, got ${JSON.stringify(afterLeafSigEdit)}`);
        assert(afterLeafSigEdit.hits >= 1, `Expected sibling.tl cache hit after leaf interface edit, got ${JSON.stringify(afterLeafSigEdit)}`);
        assert(ws.diagnostics.filter(d => d.severity === 'error').length > 0, 'Expected type error in mid.tl after leaf changed to string');

        // Changing manifest triggers full cache clear
        host.setFile('/inc/typelang.toml', `name = "inc-demo"\nversion = "0.2.0"\nentry = "src/main.tl"\n`);
        const cleared = ws.syncManifestHash('/inc');
        assert(cleared === true, 'Expected syncManifestHash to return true when manifest changes');
        assert(ws.getCacheStats().fullClears === 1, 'Expected fullClears to increment to 1');
        assert(ws.getAllFileRecords().length === 0, 'Expected all cached file records to be cleared on manifest change');
      },
    },
    {
      name: 'Incremental cache snapshot round-trips, validates freshness, and rejects mismatched versions',
      fn: () => {
        const host = new MemorySystemHost({
          '/snap/typelang.toml': `name = "snap-demo"\nversion = "0.1.0"\nentry = "src/main.tl"\n`,
          '/snap/src/lib.tl': `export function double(n: number): number { return n * 2; }\n`,
          '/snap/src/main.tl': `import { double } from "./lib";\nprintln(to_string(double(21)));\n`,
        });
        const ws = new ProjectWorkspace(host);
        ws.checkFile('/snap/src/main.tl');

        const snap = createCacheSnapshot(ws, '/snap/src/main.tl', '/snap');
        const raw = JSON.stringify(snap);
        const parsed = parseCacheSnapshot(raw);
        assert(parsed !== null, 'Expected valid v2 snapshot to parse cleanly');
        assert(parsed!.schemaVersion === 2, `Expected schemaVersion 2, got ${parsed!.schemaVersion}`);
        assert(Boolean(parsed!.files['/snap/src/lib.tl']?.interfaceHash), 'Expected interfaceHash on lib entry');
        assert(isSnapshotProjectFresh(parsed, host, '/snap/src/main.tl', '/snap') === true, 'Expected snapshot to be fresh');
        assert(collectSnapshotDiagnostics(parsed!).length === 0, 'Expected 0 cached diagnostics');

        // Schema v1 snapshot and corrupt entries MUST be rejected
        const v1Snap = JSON.stringify({ ...snap, schemaVersion: 1 });
        assert(parseCacheSnapshot(v1Snap) === null, 'Expected schema v1 snapshot to be rejected');
        const corruptDepHash = JSON.stringify({
          ...snap,
          files: {
            ...snap.files,
            '/snap/src/main.tl': {
              ...snap.files['/snap/src/main.tl'],
              depInterfaceHashes: { '/snap/src/lib.tl': 'deadbeef' },
            },
          },
        });
        const parsedCorrupt = parseCacheSnapshot(corruptDepHash);
        assert(isSnapshotProjectFresh(parsedCorrupt, host, '/snap/src/main.tl', '/snap') === false, 'Expected mismatched depInterfaceHash to invalidate snapshot freshness');

        // Compiler version mismatch MUST be rejected
        const wrongVersion = JSON.stringify({ ...snap, compilerVersion: '99.99.99' });
        assert(parseCacheSnapshot(wrongVersion) === null, 'Expected snapshot with mismatched compilerVersion to be rejected');

        // Mutating a dependency invalidates freshness
        host.setFile('/snap/src/lib.tl', `export function double(n: number): number { return n * 3; }\n`);
        assert(isSnapshotProjectFresh(parsed, host, '/snap/src/main.tl', '/snap') === false, 'Expected mutated file to invalidate snapshot freshness');
      },
    },
    {
      name: 'Standalone LSP analysis cache serves repeated queries cleanly on identical buffers',
      fn: () => {
        clearLspAnalysisCache();
        const code = `function greet(name: string): string {\n  return concat("hi ", name);\n}\nlet msg = greet("TypeLang");\n`;
        const h1 = getHoverInformation(code, 4, 12);
        const h2 = getHoverInformation(code, 4, 12);
        assert(h1 !== null && h2 !== null, 'Expected hover results for greet');
        assert(h1!.contents.join('\n') === h2!.contents.join('\n'), 'Expected identical cached hover result');
        const d1 = getDefinitionLocation(code, 4, 12);
        assert(d1 !== null && d1.line === 1, 'Expected definition lookup to reuse analysis cache and locate greet on line 1');
      },
    },
    {
      name: 'LSP getInlineValues scopes to enclosing function, clamps to stoppedLine, deduplicates, and emits field expressions',
      fn: () => {
        const code = [
          'function unusedSibling(secret: number): number {',
          '  let hidden = secret * 2;',
          '  return hidden;',
          '}',
          'let topBias = 5;',
          'function compute(x: number, rec: { score: number }): number {',
          '  let doubled = x + x + topBias;',
          '  let total = doubled + rec.score;',
          '  let after = total + 100;',
          '  println("x and total");',
          '  return after;',
          '}',
        ].join('\n');

        const values = getInlineValues(code, { startLine: 1, endLine: 12 }, { stoppedLine: 8 });
        const summary = values.map(v => `${v.line}:${v.kind}:${v.variableName ?? v.expression}`);

        // Must NOT leak sibling function vars or lines after stoppedLine
        assert(!values.some(v => v.variableName === 'secret' || v.variableName === 'hidden'), `Leaked sibling vars: ${summary.join(', ')}`);
        assert(!values.some(v => v.line > 8), `Included lines after stoppedLine: ${summary.join(', ')}`);
        assert(!values.some(v => v.variableName === 'total'), `Included unexecuted LHS 'total' on stoppedLine: ${summary.join(', ')}`);
        assert(!values.some(v => v.variableName === 'println' || v.variableName === 'compute'), `Included function callee/name: ${summary.join(', ')}`);

        // Must include params, deduplicated x on line 7, topBias, doubled, and rec.score expression on line 8
        assert(values.some(v => v.line === 6 && v.variableName === 'x'), `Missing param x on line 6: ${summary.join(', ')}`);
        assert(values.some(v => v.line === 6 && v.variableName === 'rec'), `Missing param rec on line 6: ${summary.join(', ')}`);
        const line7Xs = values.filter(v => v.line === 7 && v.variableName === 'x');
        assert(line7Xs.length === 1, `Expected deduplicated x on line 7, got ${line7Xs.length}`);
        assert(values.some(v => v.line === 7 && v.variableName === 'topBias'), `Missing outer topBias on line 7: ${summary.join(', ')}`);
        assert(values.some(v => v.line === 7 && v.variableName === 'doubled'), `Missing let doubled on line 7: ${summary.join(', ')}`);
        assert(values.some(v => v.line === 8 && v.variableName === 'doubled'), `Missing doubled ref on line 8: ${summary.join(', ')}`);
        assert(
          values.some(v => v.line === 8 && v.kind === 'evaluatableExpression' && v.expression === 'rec.score'),
          `Missing evaluatableExpression rec.score on line 8: ${summary.join(', ')}`
        );

        // Verify tight column range on `rec.score`
        const recScoreItem = values.find(v => v.line === 8 && v.expression === 'rec.score')!;
        const line8Text = code.split('\n')[7];
        assert(
          line8Text.slice(recScoreItem.startCol - 1, recScoreItem.endCol - 1) === 'rec.score',
          `Expected exact token slice 'rec.score', got '${line8Text.slice(recScoreItem.startCol - 1, recScoreItem.endCol - 1)}'`
        );
      },
    },
    {
      name: 'LSP getInlineValues tracks match pattern bindings, for loop vars, and captured closure vars',
      fn: () => {
        const code = [
          'function makeAcc(base: number): (n: number) => number {',
          '  return (n: number) => {',
          '    let mut sum = base + n;',
          '    for (let mut i = 0; i < 3; i = i + 1) {',
          '      sum = sum + i;',
          '    }',
          '    match (Some(sum)) {',
          '      Some(v) => v + 1,',
          '      None => 0',
          '    }',
          '  };',
          '}',
        ].join('\n');

        const loopVals = getInlineValues(code, { startLine: 1, endLine: 12 }, { stoppedLine: 5 });
        assert(loopVals.some(v => v.line === 2 && v.variableName === 'n'), 'Expected lambda param n');
        assert(loopVals.some(v => v.line === 3 && v.variableName === 'base'), 'Expected captured outer param base');
        assert(loopVals.some(v => v.line === 4 && v.variableName === 'i'), 'Expected for-loop var i on line 4');
        assert(loopVals.some(v => v.line === 5 && v.variableName === 'sum'), 'Expected sum on line 5');
        assert(loopVals.some(v => v.line === 5 && v.variableName === 'i'), 'Expected i on line 5');

        const matchVals = getInlineValues(code, { startLine: 1, endLine: 12 }, { stoppedLine: 8 });
        assert(matchVals.some(v => v.line === 8 && v.variableName === 'v'), 'Expected match pattern binding v on line 8');
      },
    },
    {
      name: 'Explicit stdlib imports: prelude containers and Option/Result constructors stay global; non-prelude modules require import',
      fn: () => {
        const check = (src: string) => {
          const ast = new Parser(new Lexer(src).tokenize()).parseProgram();
          const checker = new TypeChecker();
          checker.checkProgram(ast);
          return checker;
        };
        const evalSrc = (src: string) => {
          const ast = new Parser(new Lexer(src).tokenize()).parseProgram();
          return new Evaluator().evalProgram(ast);
        };

        // Prelude containers + Option/Result types and constructors work without imports
        const preludeRes = check(`
          let a = Array.map([1, 2, 3], fn(x) { x * 2 })
          let s = String.toUpperCase("ok")
          let m = Map.set(Map.new(), "k", 1)
          let st = Set.add(Set.new(), 1)
          function wrap(flag: boolean): Option<number> {
            return if (flag) { Some(1) } else { None }
          }
          function checkRes(flag: boolean): Result<number, string> {
            return if (flag) { Ok(1) } else { Err("no") }
          }
          let r = match (wrap(true)) {
            Some(v) => v
            None => 0
          }
          let r2 = match (checkRes(true)) {
            Ok(v) => v
            Err(_) => 0
          }
          println(to_string(r + r2 + Array.len(a) + String.len(s) + Map.size(m) + Set.size(st)))
        `);
        const preludeErrs = preludeRes.diagnostics.filter(d => d.severity === 'error');
        assert(preludeErrs.length === 0, `Expected prelude code to pass with 0 errors, got: ${JSON.stringify(preludeErrs)}`);

        // Every non-prelude module must error without an import and emit insert_import quick fix
        const forbiddenSamples: Array<[string, string]> = [
          ['HTTP', 'let u = HTTP.urlEncode("a b")'],
          ['Net', 'let u = Net.parseUrl("http://localhost:8080")'],
          ['OS', 'let a = OS.args()'],
          ['FS', 'let e = FS.exists("x")'],
          ['DOM', 'let t = DOM.now()'],
          ['Raylib', 'let w = Raylib.getScreenWidth()'],
          ['ImGui', 'let b = ImGui.button("Go")'],
          ['Node', 'let t = Node.now()'],
          ['Math', 'let x = Math.sqrt(9)'],
          ['JSON', 'let s = JSON.stringify(1)'],
          ['Path', 'let p = Path.join("a", "b")'],
          ['Base64', 'let b = Base64.encode("hi")'],
          ['URL', 'let u = URL.encode("a b")'],
          ['Time', 'let t = Time.now()'],
          ['Option', 'let x = Option.map(Some(1), fn(n) { n + 1 })'],
          ['Result', 'let x = Result.unwrap(Ok(1))'],
          ['State', 'let s = State.get()'],
          ['Task', 'let t = Task.succeed(1)'],
          ['IO', 'let i = IO.pure(1)'],
          ['Functor', 'let f = Functor.map(Some(1), fn(x) { x + 1 })'],
          ['Either', 'let e = Either.Right(1)'],
          ['Either', 'let e = Right(1)'],
          ['Either', 'let e = Left("err")'],
          ['Either', 'function f(x: Either<string, number>): number { return 1 }'],
        ];

        for (const [owner, snippet] of forbiddenSamples) {
          const res = check(snippet);
          const errs = res.diagnostics.filter(d => d.severity === 'error');
          assert(errs.length > 0, `Expected unimported '${snippet}' to fail type checking`);
          const matching = errs.find(d => d.message.includes('not imported') && d.message.includes(owner));
          assert(Boolean(matching), `Expected actionable not-imported diagnostic for '${owner}' in '${snippet}', got: ${JSON.stringify(errs.map(e => e.message))}`);
          assert(Boolean(matching?.quickFixes?.some(f => f.actionKind === 'insert_import' && f.replacementText?.includes(owner))),
            `Expected insert_import quick fix for '${owner}' in '${snippet}', got: ${JSON.stringify(matching?.quickFixes)}`);
        }

        // Runtime (--no-check) also throws cleanly on unimported stdlib modules and Either ctors
        for (const bad of ['let x = Math.sqrt(9)', 'let x = HTTP.urlEncode("a")', 'let e = Left("x")']) {
          let threw = false;
          try {
            evalSrc(bad);
          } catch (err: any) {
            threw = /not imported/i.test(err?.message || String(err));
          }
          assert(threw, `Expected runtime error mentioning 'not imported' for '${bad}'`);
        }

        // Explicit import forms work in Checker, Evaluator, and JSCodeGenerator
        const explicitSrc = `
          import Math.{ sqrt }
          import JSON as J
          import Option
          import Either.{ * }
          let a = sqrt(16)
          let b = J.stringify(a)
          let c = Option.getOrElse(Option.map(Some(2), fn(x) { x * 3 }), 0)
          let e: Either<string, number> = Right(4)
          let d = match (e) {
            Right(v) => v
            Left(_) => 0
          }
          println(b + ":" + to_string(c + d))
        `;
        const explicitCheck = check(explicitSrc);
        assert(explicitCheck.diagnostics.filter(d => d.severity === 'error').length === 0,
          `Expected explicit imports to pass checking, got: ${JSON.stringify(explicitCheck.diagnostics)}`);
        const explicitEval = evalSrc(explicitSrc);
        assert(explicitEval.stdout.join('').trim() === '4:10',
          `Expected evaluator stdout '4:10', got '${explicitEval.stdout.join('').trim()}'`);
        const explicitAst = new Parser(new Lexer(explicitSrc).tokenize()).parseProgram();
        const jsOut = new JSCodeGenerator().generate(explicitAst);
        assert(jsOut.includes('const { sqrt } = $Math;') && jsOut.includes('const J = $JSON;'),
          `Expected JS codegen to emit scoped stdlib import bindings`);

        // Unimported module access must NOT leak across separate files in a workspace
        const wsHost = new MemorySystemHost({
          '/iso/typelang.jsonc': '{ "name": "iso", "entry": "src/main.tl" }',
          '/iso/src/helper.tl': 'import Math\nexport function root(x: number): number { return Math.sqrt(x) }\n',
          '/iso/src/main.tl': 'import { root } from "./helper"\nlet bad = Math.sqrt(4)\nprintln(to_string(root(9) + bad))\n',
        });
        const ws = new ProjectWorkspace(wsHost);
        ws.checkFile('/iso/src/main.tl');
        const mainErrs = ws.diagnostics.filter(d => d.severity === 'error' && d.file?.endsWith('main.tl'));
        assert(mainErrs.some(d => d.message.includes("Standard library module 'Math' is not imported")),
          `Expected Math import in helper.tl NOT to leak into main.tl, got: ${JSON.stringify(mainErrs)}`);
      },
    },
    {
      name: 'Path and Base64 stdlib modules: Evaluator and JSCodeGenerator parity',
      fn: () => {
        const src = `
          import Path
          import Base64

          let p = Path.join("src\\\\lang", "./sub/../main.tl")
          println("sep=" + Path.sep)
          println("join=" + p)
          println("joinAll=" + Path.joinAll(["", "app", "src", "..", "bin", "tlc"]))
          println("norm=" + Path.normalize("/a/b/../c//d"))
          println("dir=" + Path.dirname(p))
          println("base=" + Path.basename(p))
          println("ext=" + Path.extname(p))
          println("dotExt=" + Path.extname(".gitignore"))
          println("stem=" + Path.stem(p))
          println("withExt=" + Path.withExt(p, "js"))
          println("stripExt=" + Path.withExt(p, ""))
          println("abs=" + to_string(Path.isAbsolute("/usr/bin")) + "," + to_string(Path.isAbsolute("src/a.tl")))
          println("split=" + Array.join(Path.split("/a/b/c.tl"), "|"))

          let enc = Base64.encode("Hello, TypeLang! 🚀")
          let url = Base64.encodeUrl("a+b/c?x=1&y=2")
          println("enc=" + enc)
          println("dec=" + Base64.decode(enc))
          println("url=" + url)
          println("udec=" + Base64.decodeUrl(url))
          println("valid=" + to_string(Base64.isValid(enc)) + "," + to_string(Base64.isValid(url)) + "," + to_string(Base64.isValid("not!valid")))
        `;

        const ast = new Parser(new Lexer(src).tokenize()).parseProgram();
        const checker = new TypeChecker();
        checker.checkProgram(ast);
        const errs = checker.diagnostics.filter(d => d.severity === 'error');
        assert(errs.length === 0, `Expected 0 type errors, got: ${JSON.stringify(errs)}`);

        const evalRes = new Evaluator().evalProgram(ast);
        const evalOut = evalRes.stdout.join('').trim();

        const jsCode = new JSCodeGenerator().generate(new Parser(new Lexer(src).tokenize()).parseProgram());
        const jsLines: string[] = [];
        const origLog = console.log;
        try {
          console.log = (...args: any[]) => jsLines.push(args.map(String).join(' '));
          new Function(jsCode)();
        } finally {
          console.log = origLog;
        }
        const jsOut = jsLines.join('\n').trim();

        assert(evalOut === jsOut, `Evaluator vs JSCodeGenerator mismatch:\nEVAL:\n${evalOut}\nJS:\n${jsOut}`);
        assert(evalOut.includes('join=src/lang/main.tl'), `Unexpected join output: ${evalOut}`);
        assert(evalOut.includes('dec=Hello, TypeLang! 🚀'), `UTF-8 Base64 roundtrip failed: ${evalOut}`);
        assert(evalOut.includes('udec=a+b/c?x=1&y=2'), `Base64URL roundtrip failed: ${evalOut}`);
        assert(evalOut.includes('valid=true,true,false'), `Base64.isValid failed: ${evalOut}`);
      },
    },
    {
      name: 'Parser reports pinpoint line/col for stray or unclosed parentheses inside functions',
      fn: () => {
        const checkSyntaxErr = (code: string, expectedLine: number, expectedCol: number, expectedSub: string) => {
          let err: any = null;
          try {
            new Parser(new Lexer(code).tokenize()).parseProgram();
          } catch (e) {
            err = e;
          }
          assert(err !== null, `Expected syntax error for:\n${code}`);
          assert(err.loc && err.loc.line === expectedLine && err.loc.col === expectedCol,
            `Expected error loc ${expectedLine}:${expectedCol}, got ${JSON.stringify(err.loc)} (${err.message})`);
          assert(String(err.message).includes(expectedSub),
            `Expected message to include "${expectedSub}", got "${err.message}"`);
        };

        checkSyntaxErr(
          `function foo(x: number): number {\n  (\n  let y = x + 1;\n  return y;\n}`,
          2, 3, "Unclosed '(' opened at line 2, col 3"
        );
        checkSyntaxErr(
          `function foo(x: number): number {\n  let y = (x + 1;\n  return y;\n}`,
          2, 17, "Unclosed '(' opened at line 2, col 11: Expected ')' after expression"
        );
        checkSyntaxErr(
          `function foo(x: number): number {\n  let y = x);\n  return y;\n}`,
          2, 12, "Unmatched ')'"
        );
      },
    },
    {
      name: 'ProjectWorkspace clears stale syntax error diagnostics once file is edited and fixed',
      fn: () => {
        const filePath = '/project/main.tl';
        const host = new VirtualSystemHost({
          [filePath]: `function foo(): number {\n  (\n  return 1;\n}\n`,
        });
        const ws = new ProjectWorkspace(host);

        ws.checkFile(filePath);
        assert(ws.diagnostics.length === 1, `Expected 1 syntax diagnostic, got ${ws.diagnostics.length}`);
        assert(
          ws.diagnostics[0].line === 3 &&
            ws.diagnostics[0].col === 11 &&
            ws.diagnostics[0].message.includes("Unclosed '(' opened at line 2, col 3"),
          `Expected diagnostic at 3:11 pointing to unclosed '(' at 2:3, got ${ws.diagnostics[0].line}:${ws.diagnostics[0].col} (${ws.diagnostics[0].message})`
        );

        // Edit to a different syntax error — old error must not accumulate
        host.setOverlay(filePath, `function foo(): number {\n  let x = (1 + 2;\n  return x;\n}\n`);
        ws.invalidateIfChanged(filePath);
        ws.checkFile(filePath);
        assert(ws.diagnostics.length === 1, `Expected exactly 1 diagnostic after edit, got ${ws.diagnostics.length}`);
        assert(ws.diagnostics[0].col === 17, `Expected updated col 17, got ${ws.diagnostics[0].col}`);

        // Fix the syntax error — diagnostics must clear to 0
        host.setOverlay(filePath, `function foo(): number {\n  let x = (1 + 2);\n  return x;\n}\n`);
        ws.invalidateIfChanged(filePath);
        ws.checkFile(filePath);
        assert(ws.diagnostics.length === 0, `Expected 0 diagnostics after fix, got ${JSON.stringify(ws.diagnostics)}`);
      },
    },
    {
      name: 'Incremental parity: private body edit triggers early cutoff and per-declaration hits',
      fn: () => {
        const files = (v: number) => ({
          '/inc/core.tl': [
            `function helper(x: number): number { return x + ${v}; }`,
            `export function compute(x: number): number { return helper(x) * 2; }`,
            `export function triple(x: number): number { return x * 3; }`,
          ].join('\n') + '\n',
          '/inc/mid.tl': `import { compute } from "./core.tl";\nexport function wrap(x: number): number { return compute(x) + 1; }\n`,
          '/inc/app.tl': `import { wrap } from "./mid.tl";\nexport function run(x: number): number { return wrap(x); }\n`,
        });

        const host = new VirtualSystemHost(files(1));
        const ws = new ProjectWorkspace(host);
        ws.checkFile('/inc/app.tl');
        assert(ws.diagnostics.length === 0, 'Expected clean initial compile');

        ws.resetCacheStats();
        host.setOverlay('/inc/core.tl', files(99)['/inc/core.tl']);
        ws.invalidateIfChanged('/inc/core.tl');
        ws.checkFile('/inc/app.tl');
        const stats = ws.getCacheStats();
        assert(stats.earlyCutoffs === 1, `Expected 1 early cutoff, got ${stats.earlyCutoffs}`);
        assert(stats.misses === 1, `Expected only 1 file rechecked (core.tl), got ${stats.misses}`);
        assert(stats.declCacheHits >= 2, `Expected compute & triple to hit decl cache, got ${stats.declCacheHits}`);
        assert(stats.declCacheMisses === 1, `Expected only helper to miss decl cache, got ${stats.declCacheMisses}`);

        // Compare diagnostics parity against cold workspace
        const cold = new ProjectWorkspace(new VirtualSystemHost(files(99)));
        cold.checkFile('/inc/app.tl');
        assert(
          JSON.stringify(ws.diagnostics) === JSON.stringify(cold.diagnostics),
          'Expected incremental diagnostics to match cold compile'
        );
      },
    },
    {
      name: 'Incremental parity: inferred return type change invalidates downstream importers',
      fn: () => {
        const coreNum = `export function val(x: number) {\n  return x + 1;\n}\n`;
        const coreStr = `export function val(x: number) {\n  return "oops";\n}\n`;
        const app = `import { val } from "./core.tl";\nexport function main(x: number): number {\n  return val(x) + 5;\n}\n`;

        const host = new VirtualSystemHost({ '/inf/core.tl': coreNum, '/inf/app.tl': app });
        const ws = new ProjectWorkspace(host);
        ws.checkFile('/inf/app.tl');
        assert(ws.diagnostics.length === 0, 'Expected clean compile when val returns number');

        ws.resetCacheStats();
        host.setOverlay('/inf/core.tl', coreStr);
        ws.invalidateIfChanged('/inf/core.tl');
        ws.checkFile('/inf/app.tl');
        const stats = ws.getCacheStats();
        assert(stats.earlyCutoffs === 0, `Expected NO early cutoff on inferred return type change, got ${stats.earlyCutoffs}`);

        const cold = new ProjectWorkspace(new VirtualSystemHost({ '/inf/core.tl': coreStr, '/inf/app.tl': app }));
        cold.checkFile('/inf/app.tl');
        const norm = (ds: typeof ws.diagnostics) => ds.map(d => `${d.file}:${d.line}:${d.severity}:${d.message}`).sort();
        assert(
          JSON.stringify(norm(ws.diagnostics)) === JSON.stringify(norm(cold.diagnostics)) && ws.diagnostics.length > 0,
          `Expected parity error diagnostics after inferred return change. Inc=${JSON.stringify(norm(ws.diagnostics))} Cold=${JSON.stringify(norm(cold.diagnostics))}`
        );
      },
    },
    {
      name: 'Incremental parity: comment shift hits decl cache and relocates symbols accurately',
      fn: () => {
        const build = (blanks: number) =>
          [
            ...Array.from({ length: blanks }, (_, i) => `// comment ${i}`),
            `export function alpha(x: number): number {`,
            `  return x + 1;`,
            `}`,
            `export function beta(y: number): number {`,
            `  return alpha(y) * 2;`,
            `}`,
          ].join('\n') + '\n';

        const file = '/shift/main.tl';
        const host = new VirtualSystemHost({ [file]: build(0) });
        const ws = new ProjectWorkspace(host);
        ws.checkFile(file);

        ws.resetCacheStats();
        host.setOverlay(file, build(4));
        ws.invalidateIfChanged(file);
        ws.checkFile(file);
        const stats = ws.getCacheStats();
        assert(stats.declCacheHits === 2 && stats.declCacheMisses === 0, `Expected 2 hits / 0 misses on comment shift, got ${stats.declCacheHits}/${stats.declCacheMisses}`);

        const shiftedCode = build(4);
        const defInc = getDefinitionLocation(shiftedCode, 9, 10, { workspace: ws, filePath: file });
        const cold = new ProjectWorkspace(new VirtualSystemHost({ [file]: shiftedCode }));
        cold.checkFile(file);
        const defCold = getDefinitionLocation(shiftedCode, 9, 10, { workspace: cold, filePath: file });
        assert(
          defInc !== null && defCold !== null && defInc.line === 5 && defInc.line === defCold.line,
          `Expected relocated definition on line 5 matching cold compile, got inc=${defInc?.line} cold=${defCold?.line}`
        );
      },
    },
    {
      name: 'Incremental parity: bulk rewrite (>50% decls) uses bulk fallback with exact parity',
      fn: () => {
        const build = (offset: number, changeCount: number) => {
          const lines: string[] = [];
          for (let i = 0; i < 6; i++) {
            const v = i < changeCount ? i + offset : i + 1;
            lines.push(`function f${i}(x: number): number { return x + ${v}; }`);
          }
          return lines.join('\n') + '\n';
        };

        const file = '/bulk/main.tl';
        const host = new VirtualSystemHost({ [file]: build(1, 0) });
        const ws = new ProjectWorkspace(host);
        ws.checkFile(file);

        ws.resetCacheStats();
        host.setOverlay(file, build(100, 5));
        ws.invalidateIfChanged(file);
        ws.checkFile(file);
        const stats = ws.getCacheStats();
        assert(stats.bulkFallbacks === 1, `Expected 1 bulk fallback when 5/6 decls changed, got ${stats.bulkFallbacks}`);

        const cold = new ProjectWorkspace(new VirtualSystemHost({ [file]: build(100, 5) }));
        cold.checkFile(file);
        assert(JSON.stringify(ws.diagnostics) === JSON.stringify(cold.diagnostics), 'Expected exact parity after bulk fallback');
      },
    },
    {
      name: 'Incremental parity: errored declarations are never served from cache and clear cleanly when fixed',
      fn: () => {
        const make = (aVal: number, bBody: string) =>
          [
            `function fnA(x: number): number { return x + ${aVal}; }`,
            `function fnB(x: number): number { return ${bBody}; }`,
            `function fnC(x: number): number { return fnA(x) + 1; }`,
          ].join('\n') + '\n';

        const file = '/err/main.tl';
        const host = new VirtualSystemHost({ [file]: make(1, '"bad"') });
        const ws = new ProjectWorkspace(host);
        ws.checkFile(file);
        assert(ws.diagnostics.length > 0, 'Expected type error in fnB');

        // Edit unrelated fnA — fnB must re-check and still report the exact same error
        host.setOverlay(file, make(2, '"bad"'));
        ws.invalidateIfChanged(file);
        ws.checkFile(file);
        const coldErr = new ProjectWorkspace(new VirtualSystemHost({ [file]: make(2, '"bad"') }));
        coldErr.checkFile(file);
        const norm = (ds: typeof ws.diagnostics) => ds.map(d => `${d.line}:${d.severity}:${d.message}`).sort();
        assert(
          JSON.stringify(norm(ws.diagnostics)) === JSON.stringify(norm(coldErr.diagnostics)) && ws.diagnostics.length > 0,
          'Expected errored fnB diagnostic parity after unrelated edit'
        );

        // Fix fnB — diagnostics must clear to 0
        host.setOverlay(file, make(2, 'x + 1'));
        ws.invalidateIfChanged(file);
        ws.checkFile(file);
        assert(ws.diagnostics.length === 0, `Expected 0 diagnostics after fixing fnB, got ${JSON.stringify(ws.diagnostics)}`);
      },
    },
    {
      name: 'Incremental parity: caller of inferred-return function re-checks when return type changes while unrelated decls stay cached',
      fn: () => {
        const make = (retExpr: string) =>
          [
            `function unrelated(a: number): number { return a * 2; }`,
            `function helper(x: number) {`,
            `  return ${retExpr};`,
            `}`,
            `export function caller(x: number): number {`,
            `  return helper(x) + 1;`,
            `}`,
          ].join('\n') + '\n';

        const file = '/fwd/main.tl';
        const host = new VirtualSystemHost({ [file]: make('x + 2') });
        const ws = new ProjectWorkspace(host);
        ws.checkFile(file);
        assert(ws.diagnostics.length === 0, 'Expected clean compile when helper returns number');

        ws.resetCacheStats();
        host.setOverlay(file, make('"str"'));
        ws.invalidateIfChanged(file);
        ws.checkFile(file);
        const stats = ws.getCacheStats();
        assert(stats.declCacheHits >= 1, `Expected unrelated() to hit decl cache, got ${stats.declCacheHits}`);

        const cold = new ProjectWorkspace(new VirtualSystemHost({ [file]: make('"str"') }));
        cold.checkFile(file);
        const norm = (ds: typeof ws.diagnostics) => ds.map(d => `${d.line}:${d.severity}:${d.message}`).sort();
        assert(
          JSON.stringify(norm(ws.diagnostics)) === JSON.stringify(norm(cold.diagnostics)) && ws.diagnostics.length > 0,
          `Expected caller to report error matching cold compile. Inc=${JSON.stringify(norm(ws.diagnostics))} Cold=${JSON.stringify(norm(cold.diagnostics))}`
        );
      },
    },
  ];

  const selected = filterLower
    ? cases.filter(c => c.name.toLowerCase().includes(filterLower))
    : cases;

  let passed = 0;
  let failed = 0;
  const errors: string[] = [];

  for (const tc of selected) {
    try {
      tc.fn();
      passed++;
      if (options.verbose) {
        console.log(`  ✓ [modules] ${tc.name}`);
      }
    } catch (err: any) {
      failed++;
      errors.push(`[modules] ${tc.name}: ${err?.message || String(err)}`);
    }
  }

  return {
    total: selected.length,
    passed,
    failed,
    errors,
  };
}
