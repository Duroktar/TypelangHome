// ============================================================================
// TypeLang CLI Automated Test Suite
// ============================================================================

import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import crypto from 'crypto';
import { PassThrough } from 'stream';
import { execFileSync, spawn, spawnSync } from 'child_process';
import { runCli, cliRegistry } from '../src/cli/index';
import { Command, CommandContext } from '../src/cli/types';
import {
  parseManifestText,
  parseLockfile,
  stringifyLockfile,
  upsertTypeLangVersionInManifestText,
} from '../src/lang/manifest';
import { executeBrowserCliCommand } from '../src/lang/browser_cli';
import { VirtualSystemHost } from '../src/lang/vfs';
import { sha256Text } from '../src/lang/sha256';
import { watchProjectLoop } from '../src/cli/commands/watch';
import { NodeSystemHost, ProjectWorkspace } from '../src/lang/workspace';
import { INCREMENTAL_CACHE_FILENAME } from '../src/lang/incremental_cache';
import { compileCliProject } from '../src/cli/project';
import { TYPELANG_VERSION } from '../src/lang/version';
import { checkVersions } from './version';
import { encodeDapMessage } from '../src/dap/protocol';

export interface CliSuiteOptions {
  filter?: string;
  verbose?: boolean;
}

export interface CliSuiteResult {
  total: number;
  passed: number;
  failed: number;
  durationMs: number;
  errors: string[];
}

function captureOutput(action: () => Promise<number | void>) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const origLog = console.log;
  const origErr = console.error;
  const origStdoutWrite = process.stdout.write;
  const origStderrWrite = process.stderr.write;

  console.log = (...args: any[]) => {
    stdout.push(args.map(a => String(a)).join(' '));
  };
  console.error = (...args: any[]) => {
    stderr.push(args.map(a => String(a)).join(' '));
  };
  process.stdout.write = (chunk: any) => {
    stdout.push(String(chunk));
    return true;
  };
  process.stderr.write = (chunk: any) => {
    stderr.push(String(chunk));
    return true;
  };

  return action()
    .finally(() => {
      console.log = origLog;
      console.error = origErr;
      process.stdout.write = origStdoutWrite;
      process.stderr.write = origStderrWrite;
    })
    .then(code => ({ code, stdout: stdout.join(''), stderr: stderr.join('') }));
}

export async function runCliTests(options: CliSuiteOptions = {}): Promise<CliSuiteResult> {
  const start = performance.now();
  const filterLower = options.filter?.trim().toLowerCase();
  const verbose = Boolean(options.verbose);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-cli-test-'));

  const tests: { name: string; fn: () => Promise<void> }[] = [
    {
      name: 'CLI displays version info',
      fn: async () => {
        const res = await captureOutput(() => runCli(['--version']));
        if (!res.stdout.includes('TypeLang Compiler') || !res.stdout.includes(TYPELANG_VERSION)) {
          throw new Error(`Unexpected output (expected ${TYPELANG_VERSION}): ${res.stdout}`);
        }
      },
    },
    {
      name: 'Single-source version parity across compiler, LSP, and extension sources',
      fn: async () => {
        const status = checkVersions(process.cwd(), { sourcesOnly: true });
        if (!status.ok) {
          const drifted = status.targets
            .filter(t => !t.matches)
            .map(t => `${t.label}=${t.version ?? '(missing)'}`)
            .join(', ');
          throw new Error(`Expected all source targets to match ${status.canonicalVersion}, drifted: ${drifted}`);
        }
      },
    },
    {
      name: 'CLI displays help banner and command list',
      fn: async () => {
        const res = await captureOutput(() => runCli(['--help']));
        if (!res.stdout.includes('COMMANDS:') || !res.stdout.includes('check') || !res.stdout.includes('build')) {
          throw new Error(`Help output missing commands: ${res.stdout}`);
        }
      },
    },
    {
      name: 'CLI displays subcommand help',
      fn: async () => {
        const res = await captureOutput(() => runCli(['help', 'build']));
        if (!res.stdout.includes('Compile TypeLang source code') || !res.stdout.includes('--target')) {
          throw new Error(`Subcommand help failed: ${res.stdout}`);
        }
      },
    },
    {
      name: 'CLI run executes inline expressions via Core/LLVM SSA pipeline',
      fn: async () => {
        const res = await captureOutput(() => runCli(['run', '-e', 'println(to_string(42 * 2));']));
        if (!res.stdout.includes('84')) {
          throw new Error(`Expected '84' in output, got: ${res.stdout}`);
        }
      },
    },
    {
      name: 'CLI executes inline expressions with top-level -e flag',
      fn: async () => {
        const res = await captureOutput(() => runCli(['-e', 'println(to_string(10 + 32));']));
        if (!res.stdout.includes('42')) {
          throw new Error(`Expected '42' in output, got: ${res.stdout}`);
        }
      },
    },
    {
      name: 'CLI core lowers to Haskell-style Core IR and displays stats',
      fn: async () => {
        const res = await captureOutput(() => runCli(['core', '-e', 'let x = 10; x + 5', '--stats']));
        if (!res.stdout.includes('--- TypeLang Core IR Program ---') || !res.stdout.includes('TypeLang Core IR Statistics:')) {
          throw new Error(`Core IR output missing: ${res.stdout}`);
        }
      },
    },
    {
      name: 'CLI check validates valid TypeLang source files',
      fn: async () => {
        const tmpFile = path.join(tmpDir, 'valid_test.tl');
        fs.writeFileSync(tmpFile, 'function add(a: number, b: number): number { return a + b; } let res = add(1, 2);', 'utf8');
        const res = await captureOutput(() => runCli(['check', tmpFile]));
        if (res.code !== 0 || !res.stdout.includes('Checked')) {
          throw new Error(`Check failed on valid file: ${res.stdout} ${res.stderr}`);
        }
      },
    },
    {
      name: 'CLI check reports type errors with diagnostics',
      fn: async () => {
        const tmpBadFile = path.join(tmpDir, 'bad_test.tl');
        fs.writeFileSync(tmpBadFile, 'let num: number = "not a number";', 'utf8');
        const res = await captureOutput(() => runCli(['check', tmpBadFile]));
        if (res.code !== 1) {
          throw new Error(`Expected check to fail with exit code 1, got: ${res.code}`);
        }
      },
    },
    {
      name: 'CLI build compiles to LLVM IR, Core, JS, and Node',
      fn: async () => {
        const tmpFile = path.join(tmpDir, 'build_test.tl');
        fs.writeFileSync(tmpFile, 'let x = 10; let y = 20;', 'utf8');

        const resLLVM = await captureOutput(() => runCli(['build', tmpFile, '--target', 'llvm']));
        if (!resLLVM.stdout.includes('define i32 @main(') && !resLLVM.stdout.includes('entry:')) {
          throw new Error(`LLVM codegen missing expected IR: ${resLLVM.stdout}`);
        }

        const resCore = await captureOutput(() => runCli(['build', tmpFile, '--target', 'core']));
        if (!resCore.stdout.includes('TypeLang Core IR')) {
          throw new Error(`Core codegen missing expected IR: ${resCore.stdout}`);
        }

        const resJS = await captureOutput(() => runCli(['build', tmpFile, '--target', 'js']));
        if (!resJS.stdout.includes('x = 10')) {
          throw new Error(`JS codegen missing expected code: ${resJS.stdout}`);
        }

        const resNode = await captureOutput(() => runCli(['build', tmpFile, '--target', 'node']));
        if (!resNode.stdout.includes('x = 10')) {
          throw new Error(`Node codegen missing expected code: ${resNode.stdout}`);
        }
      },
    },
    {
      name: 'CLI examples list and run Example 1',
      fn: async () => {
        const listRes = await captureOutput(() => runCli(['examples', 'list']));
        if (!listRes.stdout.includes('[01]') || !listRes.stdout.includes('GADT Expression Evaluator')) {
          throw new Error(`Examples list missing example 1: ${listRes.stdout}`);
        }

        const runRes = await captureOutput(() => runCli(['examples', 'run', '01']));
        if (!runRes.stdout.includes('21 + 21 = 42') || !runRes.stdout.includes('If true then 100 else 0 = 100')) {
          throw new Error(`Examples run failed: ${runRes.stdout}`);
        }
      },
    },
    {
      name: 'CLI run executes inline expressions via JS engine',
      fn: async () => {
        const res = await captureOutput(() => runCli(['run', '--engine', 'js', '-e', 'println(to_string(21 * 2));']));
        if (res.code !== 0 || !res.stdout.includes('42')) {
          throw new Error(`Expected '42' in JS engine output, got: ${res.stdout}`);
        }
      },
    },
    {
      name: 'CLI fmt checks and formats TypeLang files in-place',
      fn: async () => {
        const fmtFile = path.join(tmpDir, 'fmt_test.tl');
        fs.writeFileSync(fmtFile, 'let   x=10+20\nprintln(  to_string(x)  )', 'utf8');

        const checkFail = await captureOutput(() => runCli(['fmt', fmtFile, '--check']));
        if (checkFail.code !== 1) {
          throw new Error(`Expected fmt --check on unformatted file to return 1, got: ${checkFail.code}`);
        }

        const writeRes = await captureOutput(() => runCli(['fmt', fmtFile, '--write']));
        if (writeRes.code !== 0) {
          throw new Error(`Expected fmt --write to return 0, got: ${writeRes.code}`);
        }

        const checkPass = await captureOutput(() => runCli(['fmt', fmtFile, '--check']));
        if (checkPass.code !== 0) {
          throw new Error(`Expected fmt --check after --write to return 0, got: ${checkPass.code}`);
        }
      },
    },
    {
      name: 'CLI docs inspects stdlib modules and functions',
      fn: async () => {
        const modRes = await captureOutput(() => runCli(['docs', 'Option']));
        if (!modRes.stdout.includes('Module: Option') || !modRes.stdout.includes('flatMap')) {
          throw new Error(`Docs Option failed: ${modRes.stdout}`);
        }

        const symRes = await captureOutput(() => runCli(['docs', 'println']));
        if (!symRes.stdout.includes('Built-in: println')) {
          throw new Error(`Docs println failed: ${symRes.stdout}`);
        }
      },
    },
    {
      name: 'CLI verify checks 3-way parity on inline code, files, and smoke examples',
      fn: async () => {
        const inlineRes = await captureOutput(() => runCli(['verify', '-e', 'println(to_string(6 * 7));']));
        if (inlineRes.code !== 0 || !inlineRes.stdout.includes('All backends agree') || !inlineRes.stdout.includes('42')) {
          throw new Error(`verify inline failed: code=${inlineRes.code} out=${inlineRes.stdout} err=${inlineRes.stderr}`);
        }

        const verifyFile = path.join(tmpDir, 'verify_ok.tl');
        fs.writeFileSync(verifyFile, 'type Box<T> = Val(v: T) | Empty;\nlet x = Val("ok");\nmatch (x) { Val(v) => println(v), Empty => println("no") }', 'utf8');
        const jsonRes = await captureOutput(() => runCli(['verify', verifyFile, '--json']));
        if (jsonRes.code !== 0) {
          throw new Error(`verify file --json failed: ${jsonRes.stdout} ${jsonRes.stderr}`);
        }
        const parsed = JSON.parse(jsonRes.stdout);
        if (!parsed.passed || parsed.llvm.lines[0] !== 'ok' || parsed.js.lines[0] !== 'ok' || parsed.evaluator.lines[0] !== 'ok') {
          throw new Error(`verify --json returned unexpected parity report: ${jsonRes.stdout}`);
        }

        const badVerifyFile = path.join(tmpDir, 'verify_bad.tl');
        fs.writeFileSync(badVerifyFile, 'let x: number = "bad";', 'utf8');
        const badRes = await captureOutput(() => runCli(['verify', badVerifyFile]));
        if (badRes.code !== 1 || !badRes.stdout.includes('Parity verification failed')) {
          throw new Error(`Expected verify on invalid program to fail with exit code 1, got code=${badRes.code}: ${badRes.stdout}`);
        }

        const smokeRes = await captureOutput(() => runCli(['verify', '--examples', '--smoke']));
        if (smokeRes.code !== 0 || !smokeRes.stdout.includes('All 5/5 examples passed parity')) {
          throw new Error(`verify --examples --smoke failed: code=${smokeRes.code} out=${smokeRes.stdout}`);
        }
      },
    },
    {
      name: 'CLI is easily extensible with custom commands via cliRegistry',
      fn: async () => {
        const customPluginCommand: Command = {
          name: 'hello-plugin',
          description: 'A custom user-defined compiler plugin command',
          usage: 'typelang hello-plugin [name]',
          execute(ctx: CommandContext) {
            const name = ctx.args[0] || 'TypeLang Developer';
            ctx.log(`Hello from custom plugin, ${name}!`);
            return 0;
          },
        };

        cliRegistry.register(customPluginCommand);
        if (!cliRegistry.has('hello-plugin')) {
          throw new Error('Failed to register custom plugin');
        }

        const pluginRes = await captureOutput(() => runCli(['hello-plugin', 'Alice']));
        if (!pluginRes.stdout.includes('Hello from custom plugin, Alice!')) {
          throw new Error(`Plugin output unexpected: ${pluginRes.stdout}`);
        }
      },
    },
    {
      name: 'CLI init creates TOML or commented JSONC manifests and preserves existing sources',
      fn: async () => {
        // 1. JSONC new project initialization
        const jsoncDir = path.join(tmpDir, 'proj_jsonc');
        fs.mkdirSync(jsoncDir, { recursive: true });
        const initJsoncRes = await captureOutput(() =>
          runCli(['init', '--format', 'jsonc', '--name', 'jsonc-demo', '--yes'], { cwd: jsoncDir })
        );
        if (initJsoncRes.code !== 0) {
          throw new Error(`init jsonc failed: ${initJsoncRes.stdout} ${initJsoncRes.stderr}`);
        }
        const jsoncPath = path.join(jsoncDir, 'typelang.jsonc');
        const jsoncRaw = fs.readFileSync(jsoncPath, 'utf8');
        if (!jsoncRaw.includes('//') || !jsoncRaw.includes('jsonc-demo')) {
          throw new Error(`Expected commented typelang.jsonc, got:\n${jsoncRaw}`);
        }
        const parsedJsonc = parseManifestText(jsoncRaw, 'jsonc', 'typelang.jsonc');
        if (parsedJsonc.entry !== 'src/main.tl' || parsedJsonc.paths?.['@/*'] !== 'src/*') {
          throw new Error(`Unexpected JSONC manifest values: ${JSON.stringify(parsedJsonc)}`);
        }

        // Bare `typelang run` using typelang.jsonc without file arg
        const bareRunRes = await captureOutput(() => runCli(['run'], { cwd: jsoncDir }));
        if (bareRunRes.code !== 0 || !bareRunRes.stdout.includes('Hello, jsonc-demo!')) {
          throw new Error(`Bare project run failed: code=${bareRunRes.code} out=${bareRunRes.stdout} err=${bareRunRes.stderr}`);
        }

        // 2. Existing project TOML init preserves app.tl verbatim
        const existingDir = path.join(tmpDir, 'proj_existing');
        fs.mkdirSync(existingDir, { recursive: true });
        const customCode = 'println("preserved-existing-code");\n';
        fs.writeFileSync(path.join(existingDir, 'app.tl'), customCode, 'utf8');

        const initTomlRes = await captureOutput(() =>
          runCli(['init', '--format', 'toml', '--yes'], { cwd: existingDir })
        );
        if (initTomlRes.code !== 0) {
          throw new Error(`init toml on existing project failed: ${initTomlRes.stdout} ${initTomlRes.stderr}`);
        }
        if (fs.readFileSync(path.join(existingDir, 'app.tl'), 'utf8') !== customCode) {
          throw new Error('Expected init on existing project not to overwrite app.tl');
        }
        const checkExistingRes = await captureOutput(() => runCli(['check'], { cwd: existingDir }));
        if (checkExistingRes.code !== 0 || !checkExistingRes.stdout.includes('Checked')) {
          throw new Error(`Bare check on existing project failed: ${checkExistingRes.stdout} ${checkExistingRes.stderr}`);
        }

        // 3. Agent docs generated by default with complete language/stdlib reference
        const agentsPath = path.join(jsoncDir, 'AGENTS.md');
        const refPath = path.join(jsoncDir, 'docs', 'TYPELANG_REFERENCE.md');
        if (!fs.existsSync(agentsPath) || !fs.existsSync(refPath)) {
          throw new Error('Expected typelang init to generate AGENTS.md and docs/TYPELANG_REFERENCE.md');
        }
        const agentsContent = fs.readFileSync(agentsPath, 'utf8');
        const refContent = fs.readFileSync(refPath, 'utf8');
        if (!agentsContent.includes('docs/TYPELANG_REFERENCE.md') || !agentsContent.includes('jsonc-demo')) {
          throw new Error('AGENTS.md missing project name or reference link');
        }
        for (const marker of ['Raylib', 'ImGui', 'Explicit Import Required', 'TL_SAVE_FRAME', 'Option', 'match']) {
          if (!refContent.includes(marker)) {
            throw new Error(`docs/TYPELANG_REFERENCE.md missing expected section/marker: ${marker}`);
          }
        }

        // 4. --no-agent-docs skips generating AGENTS.md and docs/TYPELANG_REFERENCE.md
        const noDocsDir = path.join(tmpDir, 'proj_no_agent_docs');
        fs.mkdirSync(noDocsDir, { recursive: true });
        const noDocsRes = await captureOutput(() =>
          runCli(['init', '--yes', '--no-agent-docs'], { cwd: noDocsDir })
        );
        if (noDocsRes.code !== 0) {
          throw new Error(`init --no-agent-docs failed: ${noDocsRes.stdout} ${noDocsRes.stderr}`);
        }
        if (fs.existsSync(path.join(noDocsDir, 'AGENTS.md')) || fs.existsSync(path.join(noDocsDir, 'docs', 'TYPELANG_REFERENCE.md'))) {
          throw new Error('Expected --no-agent-docs to skip generating AGENTS.md and docs/TYPELANG_REFERENCE.md');
        }
      },
    },
    {
      name: 'CLI install resolves local Git URLs + transitive deps into typelang.lock, supports --vendor/--offline/--frozen-lockfile and detects tampering',
      fn: async () => {
        const origTypeLangHome = process.env.TYPELANG_HOME;
        const isolatedHome = path.join(tmpDir, 'typelang_home');
        process.env.TYPELANG_HOME = isolatedHome;

        const gitExec = (cwd: string, args: string[]) =>
          execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

        const initCommittedRepo = (dir: string, files: Record<string, string>, tag?: string) => {
          fs.mkdirSync(dir, { recursive: true });
          for (const [rel, content] of Object.entries(files)) {
            const full = path.join(dir, rel);
            fs.mkdirSync(path.dirname(full), { recursive: true });
            fs.writeFileSync(full, content, 'utf8');
          }
          gitExec(dir, ['init']);
          gitExec(dir, ['config', 'user.email', 'test@typelang.local']);
          gitExec(dir, ['config', 'user.name', 'TypeLang CI']);
          gitExec(dir, ['add', '.']);
          gitExec(dir, ['commit', '-m', 'Initial release']);
          if (tag) {
            gitExec(dir, ['tag', tag]);
          }
          return gitExec(dir, ['rev-parse', 'HEAD']);
        };

        try {
          // Create transitive dependency repo (CoreRepo)
          const coreRepoDir = path.join(tmpDir, 'repos', 'core_repo');
          const coreCommit = initCommittedRepo(
            coreRepoDir,
            {
              'typelang.toml': `name = "core-repo"\nversion = "1.0.0"\nentry = "src/lib.tl"\n`,
              'src/lib.tl': `export function doubleNum(x: number): number {\n  return x * 2;\n}\n`,
            },
            'v1.0.0'
          );

          // Create direct dependency repo (MathRepo) depending on CoreRepo
          const mathRepoDir = path.join(tmpDir, 'repos', 'math_repo');
          const mathCommit = initCommittedRepo(
            mathRepoDir,
            {
              'typelang.jsonc': `{\n  // Math dependency manifest\n  "name": "math-repo",\n  "version": "1.2.0",\n  "entry": "src/main.tl",\n  "dependencies": {\n    "CoreLib": { "git": "file://${coreRepoDir}", "tag": "v1.0.0" }\n  }\n}\n`,
              'src/main.tl': `import CoreLib.{ doubleNum }\n\nexport function quadNum(x: number): number {\n  return doubleNum(doubleNum(x));\n}\n`,
            },
            'v1.2.0'
          );

          // Consumer app using commented typelang.jsonc
          const consumerDir = path.join(tmpDir, 'consumer_app');
          fs.mkdirSync(path.join(consumerDir, 'src'), { recursive: true });
          fs.writeFileSync(
            path.join(consumerDir, 'typelang.jsonc'),
            `{\n  // User manifest header comment\n  "name": "consumer-app",\n  "version": "0.1.0",\n  "entry": "src/main.tl",\n  "paths": { "@/*": "src/*" },\n  "dependencies": {}\n}\n`,
            'utf8'
          );
          fs.writeFileSync(
            path.join(consumerDir, 'src', 'local.tl'),
            `export function inc(x: number): number { return x + 1; }\n`,
            'utf8'
          );
          fs.writeFileSync(
            path.join(consumerDir, 'src', 'main.tl'),
            `import MathExt.{ quadNum }\nimport { inc } from "@/local"\n\nprintln(to_string(inc(quadNum(5))));\n`,
            'utf8'
          );

          // 1. Install direct + transitive dependency via CLI
          const installRes = await captureOutput(() =>
            runCli(['install', `file://${mathRepoDir}`, '--alias', 'MathExt', '--tag', 'v1.2.0'], { cwd: consumerDir })
          );
          if (installRes.code !== 0) {
            throw new Error(`typelang install failed: code=${installRes.code} out=${installRes.stdout} err=${installRes.stderr}`);
          }

          // Manifest comment preserved & MathExt recorded
          const updatedJsonc = fs.readFileSync(path.join(consumerDir, 'typelang.jsonc'), 'utf8');
          if (!updatedJsonc.includes('// User manifest header comment')) {
            throw new Error('Expected comment in typelang.jsonc to be preserved after install');
          }
          const manifestAfter = parseManifestText(updatedJsonc, 'jsonc', 'typelang.jsonc');
          if (!(manifestAfter.dependencies?.MathExt as any)?.git?.includes('math_repo')) {
            throw new Error(`MathExt dependency missing from manifest: ${updatedJsonc}`);
          }

          // Lockfile contains both direct and transitive locked commits & integrity hashes
          const lockRaw = fs.readFileSync(path.join(consumerDir, 'typelang.lock'), 'utf8');
          const lock = parseLockfile(lockRaw);
          const lockedVals = Object.values(lock.packages);
          if (lockedVals.length !== 2) {
            throw new Error(`Expected 2 locked packages (direct + transitive), got ${lockedVals.length}: ${lockRaw}`);
          }
          const lockedMath = lockedVals.find(p => p.commit === mathCommit);
          const lockedCore = lockedVals.find(p => p.commit === coreCommit);
          if (!lockedMath || !lockedCore || !lockedMath.integrity.startsWith('sha256-')) {
            throw new Error(`Unexpected lockfile entries: ${lockRaw}`);
          }

          // 2. Run multi-file CLI commands (check, run llvm, run js, build, verify)
          const checkRes = await captureOutput(() => runCli(['check'], { cwd: consumerDir }));
          if (checkRes.code !== 0 || !checkRes.stdout.includes('4 files')) {
            throw new Error(`Multi-file check failed: out=${checkRes.stdout} err=${checkRes.stderr}`);
          }

          const runLlvmRes = await captureOutput(() => runCli(['run', '--engine', 'llvm'], { cwd: consumerDir }));
          if (runLlvmRes.code !== 0 || runLlvmRes.stdout.trim() !== '21') {
            throw new Error(`Multi-file LLVM run expected '21', got: '${runLlvmRes.stdout}' err=${runLlvmRes.stderr}`);
          }

          const runJsRes = await captureOutput(() => runCli(['run', '--engine', 'js'], { cwd: consumerDir }));
          if (runJsRes.code !== 0 || runJsRes.stdout.trim() !== '21') {
            throw new Error(`Multi-file JS run expected '21', got: '${runJsRes.stdout}' err=${runJsRes.stderr}`);
          }

          const verifyRes = await captureOutput(() => runCli(['verify'], { cwd: consumerDir }));
          if (verifyRes.code !== 0 || !verifyRes.stdout.includes('All backends agree')) {
            throw new Error(`Multi-file verify failed: ${verifyRes.stdout} ${verifyRes.stderr}`);
          }

          // 3. Frozen lockfile succeeds when synced and fails when manifest diverges
          const frozenOk = await captureOutput(() => runCli(['install', '--frozen-lockfile'], { cwd: consumerDir }));
          if (frozenOk.code !== 0) {
            throw new Error(`Expected --frozen-lockfile to pass when synced: ${frozenOk.stderr}`);
          }

          // 4. Vendor & delete global cache -> offline mode must succeed from ./vendor/
          const vendorRes = await captureOutput(() => runCli(['install', '--vendor'], { cwd: consumerDir }));
          if (vendorRes.code !== 0 || !fs.existsSync(path.join(consumerDir, 'vendor'))) {
            throw new Error(`--vendor failed: ${vendorRes.stdout} ${vendorRes.stderr}`);
          }
          fs.rmSync(isolatedHome, { recursive: true, force: true });

          const offlineRes = await captureOutput(() => runCli(['install', '--offline', '--frozen-lockfile'], { cwd: consumerDir }));
          if (offlineRes.code !== 0) {
            throw new Error(`Offline + frozen install from vendor/ failed: ${offlineRes.stdout} ${offlineRes.stderr}`);
          }

          const runVendoredRes = await captureOutput(() => runCli(['run'], { cwd: consumerDir }));
          if (runVendoredRes.code !== 0 || runVendoredRes.stdout.trim() !== '21') {
            throw new Error(`Run purely from vendor/ expected '21', got: ${runVendoredRes.stdout} ${runVendoredRes.stderr}`);
          }

          // 5. Integrity tamper detection: mutate vendored source file -> compiler MUST reject it
          const vendorMathLib = path.join(consumerDir, 'vendor', lockedMath.canonical, 'src', 'main.tl');
          fs.appendFileSync(vendorMathLib, '\n// tampered!\n', 'utf8');
          const tamperedCheck = await captureOutput(() => runCli(['check'], { cwd: consumerDir }));
          if (tamperedCheck.code !== 1 || !(tamperedCheck.stdout + tamperedCheck.stderr).includes('Integrity verification failed')) {
            throw new Error(`Expected tamper check to fail with Integrity verification failed, got code=${tamperedCheck.code}: ${tamperedCheck.stdout} ${tamperedCheck.stderr}`);
          }
        } finally {
          if (origTypeLangHome === undefined) {
            delete process.env.TYPELANG_HOME;
          } else {
            process.env.TYPELANG_HOME = origTypeLangHome;
          }
        }
      },
    },
    {
      name: 'CLI outdated, update, and remove manage tracking branch updates, JSONC comments, and transitive pruning',
      fn: async () => {
        const origTypeLangHome = process.env.TYPELANG_HOME;
        const isolatedHome = path.join(tmpDir, 'typelang_home_pkg_lifecycle');
        process.env.TYPELANG_HOME = isolatedHome;

        const gitExec = (cwd: string, args: string[]) =>
          execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

        const initRepo = (dir: string, files: Record<string, string>) => {
          fs.mkdirSync(dir, { recursive: true });
          for (const [rel, content] of Object.entries(files)) {
            const full = path.join(dir, rel);
            fs.mkdirSync(path.dirname(full), { recursive: true });
            fs.writeFileSync(full, content, 'utf8');
          }
          gitExec(dir, ['init', '-b', 'main']);
          gitExec(dir, ['config', 'user.email', 'test@typelang.local']);
          gitExec(dir, ['config', 'user.name', 'TypeLang CI']);
          gitExec(dir, ['add', '.']);
          gitExec(dir, ['commit', '-m', 'Initial commit']);
          return gitExec(dir, ['rev-parse', 'HEAD']);
        };

        try {
          const leafDir = path.join(tmpDir, 'lifecycle_leaf_repo');
          initRepo(leafDir, {
            'typelang.toml': `name = "leaf"\nversion = "1.0.0"\nentry = "src/lib.tl"\n`,
            'src/lib.tl': `export function leafVal(): number { return 7; }\n`,
          });

          const appLibDir = path.join(tmpDir, 'lifecycle_lib_repo');
          const v1Commit = initRepo(appLibDir, {
            'typelang.jsonc': `{\n  "name": "lib",\n  "version": "1.0.0",\n  "entry": "src/main.tl",\n  "dependencies": { "Leaf": { "git": "file://${leafDir}", "branch": "main" } }\n}\n`,
            'src/main.tl': `import Leaf.{ leafVal }\nexport function compute(): number { return leafVal() * 2; }\n`,
          });

          const consumerDir = path.join(tmpDir, 'lifecycle_consumer');
          fs.mkdirSync(path.join(consumerDir, 'src'), { recursive: true });
          fs.writeFileSync(
            path.join(consumerDir, 'typelang.jsonc'),
            `{\n  // Keep this comment intact\n  "name": "lifecycle-app",\n  "version": "0.1.0",\n  "entry": "src/main.tl",\n  "dependencies": {}\n}\n`,
            'utf8'
          );
          fs.writeFileSync(
            path.join(consumerDir, 'src', 'main.tl'),
            `println("ok");\n`,
            'utf8'
          );

          const inst = await captureOutput(() =>
            runCli(['install', `file://${appLibDir}`, '--alias', 'MyLib', '--branch', 'main', '--vendor'], { cwd: consumerDir })
          );
          if (inst.code !== 0) {
            throw new Error(`install failed: ${inst.stdout} ${inst.stderr}`);
          }

          // Initially up-to-date
          const outFresh = await captureOutput(() => runCli(['outdated', '--json'], { cwd: consumerDir }));
          if (outFresh.code !== 0) {
            throw new Error(`expected outdated --json to exit 0 initially, got ${outFresh.code}: ${outFresh.stdout} ${outFresh.stderr}`);
          }
          const freshArr = JSON.parse(outFresh.stdout);
          if (freshArr[0]?.status !== 'up-to-date' || freshArr[0]?.lockedCommit !== v1Commit) {
            throw new Error(`unexpected initial outdated report: ${outFresh.stdout}`);
          }

          // Push a new commit on the tracking branch
          fs.writeFileSync(
            path.join(appLibDir, 'src', 'main.tl'),
            `import Leaf.{ leafVal }\nexport function compute(): number { return leafVal() * 3; }\n`,
            'utf8'
          );
          gitExec(appLibDir, ['add', '.']);
          gitExec(appLibDir, ['commit', '-m', 'Bump multiplier']);
          const v2Commit = gitExec(appLibDir, ['rev-parse', 'HEAD']);

          // outdated --json should detect the new commit
          const outStale = await captureOutput(() => runCli(['outdated', '--json'], { cwd: consumerDir }));
          if (outStale.code !== 1) {
            throw new Error(`expected outdated --json to exit 1 when stale, got ${outStale.code}: ${outStale.stdout}`);
          }
          const staleArr = JSON.parse(outStale.stdout);
          if (staleArr[0]?.status !== 'outdated' || staleArr[0]?.latestCommit !== v2Commit) {
            throw new Error(`unexpected stale outdated report: ${outStale.stdout}`);
          }

          // update --vendor should advance typelang.lock and ./vendor/
          const upd = await captureOutput(() => runCli(['update', 'MyLib', '--vendor'], { cwd: consumerDir }));
          if (upd.code !== 0) {
            throw new Error(`update failed: ${upd.stdout} ${upd.stderr}`);
          }
          const lockAfterUpd = parseLockfile(fs.readFileSync(path.join(consumerDir, 'typelang.lock'), 'utf8'));
          const libEntry = Object.values(lockAfterUpd.packages).find(p => p.url.includes('lifecycle_lib_repo'));
          if (!libEntry || libEntry.commit !== v2Commit) {
            throw new Error(`expected lockfile commit ${v2Commit}, got ${JSON.stringify(libEntry)}`);
          }

          // remove should preserve JSONC comment and prune orphaned transitive Leaf entry + vendor dir
          const rem = await captureOutput(() => runCli(['remove', 'MyLib'], { cwd: consumerDir }));
          if (rem.code !== 0) {
            throw new Error(`remove failed: ${rem.stdout} ${rem.stderr}`);
          }
          const jsoncAfter = fs.readFileSync(path.join(consumerDir, 'typelang.jsonc'), 'utf8');
          if (!jsoncAfter.includes('// Keep this comment intact')) {
            throw new Error('JSONC comment was lost after typelang remove');
          }
          const parsedAfter = parseManifestText(jsoncAfter, 'jsonc', 'typelang.jsonc');
          if (parsedAfter.dependencies && 'MyLib' in parsedAfter.dependencies) {
            throw new Error(`MyLib still present in manifest after remove: ${jsoncAfter}`);
          }
          const lockAfterRem = parseLockfile(fs.readFileSync(path.join(consumerDir, 'typelang.lock'), 'utf8'));
          if (Object.keys(lockAfterRem.packages).length !== 0) {
            throw new Error(`Expected orphaned transitive lock entries to be pruned, got: ${JSON.stringify(lockAfterRem.packages)}`);
          }
          if (fs.existsSync(path.join(consumerDir, 'vendor', libEntry.canonical))) {
            throw new Error('Expected vendor directory for removed dependency to be pruned');
          }
        } finally {
          if (origTypeLangHome === undefined) {
            delete process.env.TYPELANG_HOME;
          } else {
            process.env.TYPELANG_HOME = origTypeLangHome;
          }
        }
      },
    },
    {
      name: 'Browser CLI outdated, update, and remove work end-to-end on VirtualSystemHost with injected hooks',
      fn: async () => {
        const makeIntegrity = (files: Record<string, string>) => {
          const sorted = Object.keys(files).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
          let stream = '';
          for (const rel of sorted) stream += `file:${rel}\0${files[rel]}\0`;
          return `sha256-${sha256Text(stream)}`;
        };

        const v1Files = { 'src/lib.tl': 'export function v(): number { return 1; }\n' };
        const v2Files = { 'src/lib.tl': 'export function v(): number { return 2; }\n' };
        const c1 = '1'.repeat(40);
        const c2 = '2'.repeat(40);

        const host = new VirtualSystemHost({
          '/project/typelang.jsonc': `{\n  // Keep browser comment\n  "name": "browser-pkg",\n  "version": "0.1.0",\n  "entry": "src/main.tl",\n  "dependencies": { "GistLib": "gist.github.com/octocat/demo123" }\n}\n`,
          '/project/typelang.lock': stringifyLockfile({
            version: 1,
            packages: {
              'gist.github.com/octocat/demo123': {
                canonical: 'gist.github.com/octocat/demo123',
                url: 'https://gist.github.com/octocat/demo123.git',
                commit: c1,
                integrity: makeIntegrity(v1Files),
                dependencies: { Leaf: 'github.com/acme/orphan' },
              },
              'github.com/acme/orphan': {
                canonical: 'github.com/acme/orphan',
                url: 'https://github.com/acme/orphan.git',
                commit: '3'.repeat(40),
                integrity: makeIntegrity(v1Files),
              },
            },
          }),
          '/project/vendor/gist.github.com/octocat/demo123/src/lib.tl': v1Files['src/lib.tl'],
          '/project/vendor/github.com/acme/orphan/src/lib.tl': v1Files['src/lib.tl'],
          '/project/src/main.tl': 'println("hi");\n',
        });

        const baseCtx = {
          host,
          projectRoot: '/project',
          cwd: '/project',
          checkOutdated: async () => [
            { alias: 'GistLib', canonical: 'gist.github.com/octocat/demo123', latestCommit: c2 },
          ],
          fetchPackage: async () => ({
            rootCanonical: 'gist.github.com/octocat/demo123',
            defaultAlias: 'GistLib',
            packages: [
              {
                canonical: 'gist.github.com/octocat/demo123',
                url: 'https://gist.github.com/octocat/demo123.git',
                commit: c2,
                integrity: makeIntegrity(v2Files),
                files: v2Files,
                dependencies: { Leaf: 'github.com/acme/orphan' },
              },
            ],
          }),
        };

        const outRes = await executeBrowserCliCommand('typelang outdated --json', baseCtx);
        if (outRes.exitCode !== 1) throw new Error(`Expected browser outdated exitCode 1, got ${outRes.exitCode}`);
        const parsedOut = JSON.parse(outRes.lines.map(l => l.segments.map(s => s.text).join('')).join('\n'));
        if (parsedOut[0]?.status !== 'outdated' || parsedOut[0]?.latestCommit !== c2) {
          throw new Error(`Unexpected browser outdated JSON: ${JSON.stringify(parsedOut)}`);
        }

        const updRes = await executeBrowserCliCommand('typelang update GistLib --vendor', baseCtx);
        if (updRes.exitCode !== 0) throw new Error(`Expected browser update exitCode 0, got ${updRes.exitCode}`);
        const lockAfterUpd = parseLockfile(host.readFile('/project/typelang.lock') || '');
        if (lockAfterUpd.packages['gist.github.com/octocat/demo123']?.commit !== c2) {
          throw new Error('Browser update did not advance lockfile commit');
        }

        const remRes = await executeBrowserCliCommand('typelang remove GistLib', baseCtx);
        if (remRes.exitCode !== 0) throw new Error(`Expected browser remove exitCode 0, got ${remRes.exitCode}`);
        const manifestAfterRem = host.readFile('/project/typelang.jsonc') || '';
        if (!manifestAfterRem.includes('// Keep browser comment')) {
          throw new Error('Browser remove did not preserve JSONC comment');
        }
        const lockAfterRem = parseLockfile(host.readFile('/project/typelang.lock') || '');
        if (Object.keys(lockAfterRem.packages).length !== 0) {
          throw new Error(`Browser remove did not prune transitive lock entries: ${JSON.stringify(lockAfterRem.packages)}`);
        }
        if (host.isDirectory('/project/vendor/github.com/acme/orphan')) {
          throw new Error('Browser remove did not prune orphan vendor directory');
        }
      },
    },
    {
      name: 'CLI watchProjectLoop triggers initial check and debounced re-run on .tl edits, and browser CLI supports watch/stop',
      fn: async () => {
        // 1. Node watch loop test
        const watchDir = path.join(tmpDir, 'watch_demo');
        fs.mkdirSync(path.join(watchDir, 'src'), { recursive: true });
        const mainFile = path.join(watchDir, 'src', 'main.tl');
        fs.writeFileSync(mainFile, 'println("v1");\n', 'utf8');

        const controller = new AbortController();
        const triggers: Array<string | null> = [];
        let readyResolve!: () => void;
        const readyPromise = new Promise<void>(r => { readyResolve = r; });

        const loopPromise = watchProjectLoop({
          watchDir,
          debounceMs: 60,
          label: 'check',
          signal: controller.signal,
          onReady: () => readyResolve(),
          onTrigger: async (rel) => {
            triggers.push(rel);
            if (triggers.length >= 2) {
              controller.abort();
            }
            return 0;
          },
        });

        await readyPromise;
        // Wait briefly for OS watcher registration then touch the file
        await new Promise(r => setTimeout(r, 80));
        fs.writeFileSync(mainFile, 'println("v2");\n', 'utf8');

        const safetyTimer = setTimeout(() => controller.abort(), 3000);
        try {
          await loopPromise;
        } finally {
          clearTimeout(safetyTimer);
        }

        if (triggers.length < 2 || triggers[0] !== null) {
          throw new Error(`Expected initial + edit triggers from watchProjectLoop, got: ${JSON.stringify(triggers)}`);
        }

        // 2. Browser CLI watch / stop test
        const host = new VirtualSystemHost({
          '/project/typelang.toml': 'name = "w"\nversion = "0.1.0"\nentry = "src/main.tl"\n',
          '/project/src/main.tl': 'println("hi");\n',
        });
        const wStart = await executeBrowserCliCommand('typelang watch run', { host, projectRoot: '/project', cwd: '/project' });
        if (wStart.exitCode !== 0 || wStart.watchMode?.action !== 'run') {
          throw new Error(`Expected browser watch run to return watchMode.action='run', got: ${JSON.stringify(wStart.watchMode)}`);
        }
        const wCheckFlag = await executeBrowserCliCommand('typelang check --watch', { host, projectRoot: '/project', cwd: '/project' });
        if (wCheckFlag.exitCode !== 0 || wCheckFlag.watchMode?.action !== 'check') {
          throw new Error(`Expected browser check --watch to return watchMode.action='check', got: ${JSON.stringify(wCheckFlag.watchMode)}`);
        }
        const wStop = await executeBrowserCliCommand('typelang watch stop', { host, projectRoot: '/project', cwd: '/project' });
        if (wStop.exitCode !== 0 || wStop.watchMode?.action !== 'stop') {
          throw new Error(`Expected browser watch stop to return watchMode.action='stop', got: ${JSON.stringify(wStop.watchMode)}`);
        }
      },
    },
    {
      name: 'CLI incremental disk cache hits on clean check, invalidates on edit, honors --no-cache, and reuses persistent workspace',
      fn: async () => {
        const projDir = path.join(tmpDir, 'inc_cli_proj');
        fs.mkdirSync(path.join(projDir, 'src'), { recursive: true });
        fs.writeFileSync(
          path.join(projDir, 'typelang.toml'),
          'name = "inc-cli"\nversion = "0.1.0"\nentry = "src/main.tl"\n',
          'utf8'
        );
        fs.writeFileSync(
          path.join(projDir, 'src', 'sibling.tl'),
          'export function sib(): number { return 7; }\n',
          'utf8'
        );
        fs.writeFileSync(
          path.join(projDir, 'src', 'math.tl'),
          'export function incVal(x: number): number { return x + 1; }\n',
          'utf8'
        );
        fs.writeFileSync(
          path.join(projDir, 'src', 'main.tl'),
          'import { incVal } from "./math";\nimport { sib } from "./sibling";\nprintln(to_string(incVal(sib())));\n',
          'utf8'
        );

        const cacheFile = path.join(projDir, '.cache', INCREMENTAL_CACHE_FILENAME);

        // 1. Cold check creates disk cache snapshot
        const cold = await captureOutput(() => runCli(['check', '--json'], { cwd: projDir }));
        if (cold.code !== 0) {
          throw new Error(`Cold check failed: ${cold.stdout} ${cold.stderr}`);
        }
        const coldJson = JSON.parse(cold.stdout);
        if (coldJson.cached === true) {
          throw new Error('Expected cold check not to be served from cache');
        }
        if (!fs.existsSync(cacheFile)) {
          throw new Error(`Expected incremental cache file to exist at ${cacheFile}`);
        }

        // 2. Second identical check MUST hit disk cache
        const warm = await captureOutput(() => runCli(['check', '--json'], { cwd: projDir }));
        if (warm.code !== 0) {
          throw new Error(`Warm check failed: ${warm.stdout} ${warm.stderr}`);
        }
        const warmJson = JSON.parse(warm.stdout);
        if (warmJson.cached !== true) {
          throw new Error(`Expected second check to hit disk cache, got: ${warm.stdout}`);
        }

        // 3. --no-cache MUST bypass disk cache
        const bypass = await captureOutput(() => runCli(['check', '--json', '--no-cache'], { cwd: projDir }));
        if (bypass.code !== 0) {
          throw new Error(`--no-cache check failed: ${bypass.stdout} ${bypass.stderr}`);
        }
        const bypassJson = JSON.parse(bypass.stdout);
        if (bypassJson.cached === true) {
          throw new Error('Expected --no-cache to bypass disk cache');
        }

        // 4. Editing a dependency MUST invalidate disk cache
        fs.writeFileSync(
          path.join(projDir, 'src', 'math.tl'),
          'export function incVal(x: number): number { return x + 2; }\n',
          'utf8'
        );
        const afterEdit = await captureOutput(() => runCli(['check', '--json'], { cwd: projDir }));
        if (afterEdit.code !== 0) {
          throw new Error(`Check after edit failed: ${afterEdit.stdout} ${afterEdit.stderr}`);
        }
        const afterEditJson = JSON.parse(afterEdit.stdout);
        if (afterEditJson.cached === true) {
          throw new Error('Expected edit to invalidate disk cache');
        }

        // 5. Persistent workspace reuse skips untouched sibling.tl on edit to math.tl
        const ws = new ProjectWorkspace(new NodeSystemHost());
        compileCliProject(projDir, undefined, { workspace: ws });
        ws.resetCacheStats();
        fs.writeFileSync(
          path.join(projDir, 'src', 'math.tl'),
          'export function incVal(x: number): number { return x + 3; }\n',
          'utf8'
        );
        compileCliProject(projDir, undefined, { workspace: ws, changedPath: 'src/math.tl' });
        const stats = ws.getCacheStats();
        if (stats.hits < 1) {
          throw new Error(`Expected persistent workspace to reuse untouched sibling.tl, stats=${JSON.stringify(stats)}`);
        }
      },
    },
    {
      name: 'Bundled DAP adapter (dist/dap.cjs) runs full stdio debug session end-to-end',
      fn: async () => {
        const dapBundle = path.resolve(process.cwd(), 'src', 'vscode-ext', 'dist', 'dap.cjs');
        if (!fs.existsSync(dapBundle)) {
          throw new Error(`Missing bundled DAP adapter at ${dapBundle}. Run npm run build:vsix first.`);
        }

        const dbgFile = path.join(tmpDir, 'dap_demo.tl');
        fs.writeFileSync(
          dbgFile,
          [
            'function doubleIt(x: number): number {',
            '  let doubled = x * 2;',
            '  return doubled;',
            '}',
            'let ans = doubleIt(21);',
            'println(ans);',
          ].join('\n'),
          'utf8'
        );

        const proc = spawn(process.execPath, [dapBundle], {
          stdio: ['pipe', 'pipe', 'pipe'],
        });

        let seq = 1;
        let rawBuf = Buffer.alloc(0);
        const events: any[] = [];
        const waiters: Array<{ pred: (m: any) => boolean; resolve: (m: any) => void; reject: (e: Error) => void }> = [];

        const pushMsg = (msg: any) => {
          if (msg.type === 'event') events.push(msg);
          for (let i = waiters.length - 1; i >= 0; i--) {
            if (waiters[i].pred(msg)) {
              const w = waiters.splice(i, 1)[0];
              w.resolve(msg);
            }
          }
        };

        proc.stdout.on('data', (chunk: Buffer) => {
          rawBuf = Buffer.concat([rawBuf, chunk]);
          while (true) {
            const headerEnd = rawBuf.indexOf('\r\n\r\n');
            if (headerEnd === -1) break;
            const headerText = rawBuf.slice(0, headerEnd).toString('utf8');
            const m = headerText.match(/Content-Length:\s*(\d+)/i);
            if (!m) break;
            const len = Number(m[1]);
            const total = headerEnd + 4 + len;
            if (rawBuf.length < total) break;
            const body = rawBuf.slice(headerEnd + 4, total).toString('utf8');
            rawBuf = rawBuf.slice(total);
            pushMsg(JSON.parse(body));
          }
        });

        const waitFor = (pred: (m: any) => boolean, label: string, timeoutMs = 8000) =>
          new Promise<any>((resolve, reject) => {
            const existing = events.find(pred);
            if (existing) {
              resolve(existing);
              return;
            }
            const timer = setTimeout(() => {
              const idx = waiters.findIndex(w => w.resolve === resolve);
              if (idx >= 0) waiters.splice(idx, 1);
              reject(new Error(`Timed out waiting for DAP message: ${label}`));
            }, timeoutMs);
            waiters.push({
              pred,
              resolve: msg => {
                clearTimeout(timer);
                resolve(msg);
              },
              reject: err => {
                clearTimeout(timer);
                reject(err);
              },
            });
          });

        const sendReq = (command: string, args?: Record<string, any>) => {
          const reqSeq = seq++;
          const respPromise = waitFor(
            m => m.type === 'response' && m.request_seq === reqSeq,
            `response:${command}`
          );
          proc.stdin.write(encodeDapMessage({ seq: reqSeq, type: 'request', command, arguments: args }));
          return respPromise;
        };

        try {
          const initResp = await sendReq('initialize', { adapterID: 'typelang' });
          if (!initResp.success || !initResp.body?.supportsConditionalBreakpoints || !initResp.body?.supportsExceptionInfoRequest) {
            throw new Error(`Unexpected initialize capabilities: ${JSON.stringify(initResp)}`);
          }
          await waitFor(m => m.type === 'event' && m.event === 'initialized', 'initialized');

          // Standard VS Code sequence: launch -> setBreakpoints -> configurationDone
          const launchResp = await sendReq('launch', { program: dbgFile, cwd: tmpDir, stopOnEntry: false });
          if (!launchResp.success) {
            throw new Error(`launch failed: ${JSON.stringify(launchResp)}`);
          }
          const bpResp = await sendReq('setBreakpoints', {
            source: { path: dbgFile },
            breakpoints: [{ line: 2, condition: 'x == 21' }],
          });
          if (!bpResp.success || bpResp.body?.breakpoints?.[0]?.line !== 2) {
            throw new Error(`setBreakpoints failed: ${JSON.stringify(bpResp)}`);
          }
          await sendReq('configurationDone');

          const stopped = await waitFor(m => m.type === 'event' && m.event === 'stopped', 'stopped');
          if (stopped.body?.reason !== 'breakpoint') {
            throw new Error(`Expected stop reason "breakpoint", got ${JSON.stringify(stopped)}`);
          }

          const stackResp = await sendReq('stackTrace', { threadId: 1 });
          const topFrame = stackResp.body?.stackFrames?.[0];
          if (!topFrame || topFrame.name !== 'doubleIt' || topFrame.line !== 2) {
            throw new Error(`Unexpected stackTrace: ${JSON.stringify(stackResp)}`);
          }

          const scopesResp = await sendReq('scopes', { frameId: topFrame.id });
          const localsScope = scopesResp.body?.scopes?.find((s: any) => s.name === 'Locals');
          if (!localsScope) {
            throw new Error(`Expected Locals scope: ${JSON.stringify(scopesResp)}`);
          }

          const varsResp = await sendReq('variables', { variablesReference: localsScope.variablesReference });
          if (!varsResp.body?.variables?.some((v: any) => v.name === 'x' && v.value === '21')) {
            throw new Error(`Expected local variable x = 21, got ${JSON.stringify(varsResp)}`);
          }

          const evalResp = await sendReq('evaluate', { expression: 'x * 2 + 1', frameId: topFrame.id });
          if (!evalResp.success || evalResp.body?.result !== '43') {
            throw new Error(`Unexpected evaluate result: ${JSON.stringify(evalResp)}`);
          }

          await sendReq('continue', { threadId: 1 });
          await waitFor(m => m.type === 'event' && m.event === 'terminated', 'terminated');

          const stdoutCombined = events
            .filter(e => e.event === 'output' && e.body?.category === 'stdout')
            .map(e => e.body.output)
            .join('');
          if (!stdoutCombined.includes('42')) {
            throw new Error(`Expected Debug Console stdout to include "42", got ${JSON.stringify(stdoutCombined)}`);
          }

          await sendReq('disconnect');
        } finally {
          proc.kill();
        }
      },
    },
    {
      name: 'build --target native --emit-ir emits typed extern LLVM IR',
      fn: async () => {
        const nativeDir = path.join(tmpDir, 'native-emit-ir');
        fs.mkdirSync(nativeDir, { recursive: true });
        const srcFile = path.join(nativeDir, 'main.tl');
        const outBin = path.join(nativeDir, 'app');
        const expectedIrFile = `${outBin}.ll`;

        fs.writeFileSync(
          srcFile,
          `
extern function host_add(a: i32, b: i32): i32 as "host_add_i32";
tl_frame_begin();
let total = host_add(20.0, 22.0);
println(total);
tl_frame_end();
`.trimStart(),
          'utf-8'
        );

        const res = await captureOutput(() =>
          runCli(['build', srcFile, '--target', 'native', '--backend', 'llvm', '--emit-ir', '-o', outBin])
        );

        if (!fs.existsSync(expectedIrFile)) {
          throw new Error(`Expected emitted LLVM IR file at ${expectedIrFile}`);
        }
        const irText = fs.readFileSync(expectedIrFile, 'utf-8');
        if (!irText.includes('declare i32 @host_add_i32(i32, i32)')) {
          throw new Error(`Emitted IR missing typed extern declaration:\n${irText.slice(0, 600)}`);
        }
        if (!irText.includes('call void @tl_frame_begin()') || !irText.includes('call void @tl_frame_end()')) {
          throw new Error('Emitted IR missing frame arena lifecycle calls');
        }

        // In environments without clang, ensure build fails cleanly with an actionable hint
        const hasClang = (() => {
          try {
            execFileSync('clang', ['--version'], { stdio: 'ignore' });
            return true;
          } catch {
            return false;
          }
        })();

        if (hasClang) {
          // Linking host_add_i32 without a --c-file fails at link time, which is expected here
          return;
        }
        if (res.code === 0) {
          throw new Error('Expected non-zero exit when clang is unavailable');
        }
        const combined = res.stdout + '\n' + res.stderr;
        if (!combined.toLowerCase().includes('clang')) {
          throw new Error(`Expected helpful clang installation message, got: ${combined}`);
        }
      },
    },
    {
      name: 'runtime/tl_llvm_runtime.c compiles cleanly with gcc -Wall -Wextra -Werror and passes harness',
      fn: async () => {
        const hasGcc = (() => {
          try {
            execFileSync('gcc', ['--version'], { stdio: 'ignore' });
            return true;
          } catch {
            return false;
          }
        })();
        if (!hasGcc) {
          return;
        }

        const rtDir = path.join(tmpDir, 'native-runtime-test');
        fs.mkdirSync(rtDir, { recursive: true });
        const harnessPath = path.join(rtDir, 'harness.c');
        const binPath = path.join(rtDir, 'harness');
        const runtimeC = path.resolve(process.cwd(), 'runtime/tl_llvm_runtime.c');
        const runtimeHDir = path.resolve(process.cwd(), 'runtime');

        const harnessSource = `
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include "tl_llvm_runtime.h"

static void* add_with_env(void* env, void* x_box) {
  void* base_box = _tl_env_get(env, 0);
  double base = _tl_unbox_double(base_box);
  double x = _tl_unbox_double(x_box);
  return _tl_box_double(base + x);
}

static void* is_even(void* env, void* x_box) {
  (void)env;
  int v = (int)_tl_unbox_double(x_box);
  return _tl_box_bool((v % 2) == 0);
}

static void* expand_pair(void* env, void* x_box) {
  (void)env;
  double x = _tl_unbox_double(x_box);
  void* arr = _tl_record_new();
  _tl_record_set(arr, "0", _tl_box_double(x));
  _tl_record_set(arr, "1", _tl_box_double(x * 10.0));
  _tl_record_set(arr, "length", _tl_box_double(2.0));
  return arr;
}

static void* method_add(void* env, void* self, void* delta_box) {
  (void)env;
  double cur = _tl_unbox_double(_tl_record_get(self, "val"));
  double delta = _tl_unbox_double(delta_box);
  return _tl_box_double(cur + delta);
}

static void* plain_double(void* x_box) {
  return _tl_box_double(_tl_unbox_double(x_box) * 2.0);
}

static void* sum_acc(void* env, void* acc_box, void* x_box) {
  (void)env;
  return _tl_box_double(_tl_unbox_double(acc_box) + _tl_unbox_double(x_box));
}

int main(void) {
  /* Boxing / unboxing / equality */
  void* bn = _tl_box_double(42.5);
  void* bn2 = _tl_box_double(42.5);
  void* bb = _tl_box_bool(true);
  void* bf = _tl_box_bool(false);
  assert(fabs(_tl_unbox_double(bn) - 42.5) < 1e-9);
  assert(_tl_unbox_bool(bb) == true);
  assert(_tl_unbox_bool(bf) == false);
  assert(_tl_eq_any(bn, bn2) == true);
  assert(_tl_eq_any(bb, bf) == false);
  assert(_tl_eq_any("abc", "abc") == true);
  assert(_tl_eq_any("abc", "def") == false);

  /* _tl_any_to_string on boxed values and raw C strings including empty "" */
  assert(strcmp(_tl_any_to_string(bn), "42.5") == 0);
  assert(strcmp(_tl_any_to_string(bb), "true") == 0);
  assert(strcmp(_tl_any_to_string(bf), "false") == 0);
  assert(strcmp(_tl_any_to_string(""), "") == 0);
  assert(strcmp(_tl_any_to_string("typelang"), "typelang") == 0);
  assert(strcmp(_tl_bool_to_string(true), "true") == 0);
  assert(strcmp(_tl_bool_to_string(false), "false") == 0);

  /* Persistent records survive frame resets */
  void* persist = _tl_record_new();
  _tl_record_set(persist, "name", "hero");
  _tl_record_set(persist, "val", _tl_box_double(100.0));
  void* copy = _tl_record_new();
  _tl_record_copy(copy, persist);
  assert(strcmp((char*)_tl_record_get(copy, "name"), "hero") == 0);
  assert(fabs(_tl_unbox_double(_tl_record_get(copy, "val")) - 100.0) < 1e-9);

  /* Env, mutable cell, closure, fn_ref, mark_method + _tl_call_member */
  void* env = _tl_env_alloc(1);
  _tl_env_set(env, 0, _tl_box_double(10.0));
  void* clos = _tl_make_closure((void*)add_with_env, env);
  assert(fabs(_tl_unbox_double(_tl_call_closure_p(clos, 1, _tl_box_double(32.0))) - 42.0) < 1e-9);

  void* fn_ref = _tl_make_fn_ref((void*)plain_double);
  assert(fabs(_tl_unbox_double(_tl_call_closure_p(fn_ref, 1, _tl_box_double(21.0))) - 42.0) < 1e-9);

  void* cell = _tl_cell_new(_tl_box_double(1.0));
  assert(fabs(_tl_unbox_double(_tl_cell_get(cell)) - 1.0) < 1e-9);
  _tl_cell_set(cell, _tl_box_double(9.0));
  assert(fabs(_tl_unbox_double(_tl_cell_get(cell)) - 9.0) < 1e-9);

  void* meth = _tl_mark_method(_tl_make_closure((void*)method_add, NULL));
  _tl_record_set(persist, "inc", meth);
  void* mres = _tl_call_member(persist, "inc", 1, _tl_box_double(5.0));
  assert(fabs(_tl_unbox_double(mres) - 105.0) < 1e-9);

  /* Range, map, filter, flatMap */
  void* rng = _tl_range(1.0, 4.0, true);
  assert(fabs(len(rng) - 4.0) < 1e-9);
  void* mapped = map(rng, clos);
  assert(fabs(len(mapped) - 4.0) < 1e-9);
  assert(fabs(_tl_unbox_double(_tl_record_get(mapped, "0")) - 11.0) < 1e-9);
  assert(fabs(_tl_unbox_double(_tl_record_get(mapped, "3")) - 14.0) < 1e-9);

  void* even_fn = _tl_make_closure((void*)is_even, NULL);
  void* filtered = filter(rng, even_fn);
  assert(fabs(len(filtered) - 2.0) < 1e-9);
  assert(fabs(_tl_unbox_double(_tl_record_get(filtered, "0")) - 2.0) < 1e-9);
  assert(fabs(_tl_unbox_double(_tl_record_get(filtered, "1")) - 4.0) < 1e-9);

  void* exp_fn = _tl_make_closure((void*)expand_pair, NULL);
  void* flat = flatMap(filtered, exp_fn);
  assert(fabs(len(flat) - 4.0) < 1e-9);
  assert(fabs(_tl_unbox_double(_tl_record_get(flat, "1")) - 20.0) < 1e-9);
  assert(fabs(_tl_unbox_double(_tl_record_get(flat, "3")) - 40.0) < 1e-9);

  /* Stdlib helpers */
  assert(strcmp(concat("type", "lang"), "typelang") == 0);
  assert(fabs(len("hello") - 5.0) < 1e-9);
  assert(fabs(parse_int("123") - 123.0) < 1e-9);
  assert(fabs(parse_float("3.5") - 3.5) < 1e-9);
  assert(fabs(Math_min(3.0, 7.0) - 3.0) < 1e-9);
  assert(fabs(Math_max(3.0, 7.0) - 7.0) < 1e-9);
  assert(fabs(Math_log(1.0)) < 1e-9);
  assert(Math_atan2(1.0, 1.0) > 0.7 && Math_atan2(1.0, 1.0) < 0.8);
  double r = Math_random();
  assert(r >= 0.0 && r < 1.0);
  assert(time_now() > 0.0);

  /* Frame arena: 1,000 sequential + nested frames reset cleanly to 0 bytes */
  for (int i = 0; i < 1000; i++) {
    tl_frame_begin();
    void* tmp_rec = _tl_record_new();
    _tl_record_set(tmp_rec, "k", _tl_box_double((double)i));
    tl_frame_begin();
    char* s = concat("frame-", to_string((double)i));
    assert(strlen(s) >= 7);
    assert(strcmp(String_toUpperCase(String_trim("  ok  ")), "OK") == 0);
    assert(tl_frame_bytes_used() > 0);
    tl_frame_end();
    assert(tl_frame_bytes_used() > 0);
    tl_frame_end();
    assert(tl_frame_bytes_used() == 0);
  }

  /* Array stdlib helpers */
  void* base_arr = _tl_range(1.0, 3.0, true);
  void* pushed = Array_push(base_arr, _tl_box_double(4.0));
  assert(fabs(len(base_arr) - 3.0) < 1e-9);
  assert(fabs(len(pushed) - 4.0) < 1e-9);
  assert(fabs(_tl_unbox_double(_tl_record_get(pushed, "3")) - 4.0) < 1e-9);

  void* popped = Array_pop(pushed);
  assert(fabs(_tl_unbox_double(popped) - 4.0) < 1e-9);
  assert(fabs(len(pushed) - 3.0) < 1e-9);

  void* sliced = Array_slice(base_arr, 1.0, 3.0);
  assert(fabs(len(sliced) - 2.0) < 1e-9);
  assert(fabs(_tl_unbox_double(_tl_record_get(sliced, "0")) - 2.0) < 1e-9);
  void* neg_sliced = Array_slice(base_arr, -1.0, 3.0);
  assert(fabs(len(neg_sliced) - 1.0) < 1e-9);
  assert(fabs(_tl_unbox_double(_tl_record_get(neg_sliced, "0")) - 3.0) < 1e-9);

  void* joined_arr = Array_concat(sliced, neg_sliced);
  assert(fabs(len(joined_arr) - 3.0) < 1e-9);
  assert(strcmp(Array_join(joined_arr, "-"), "2-3-3") == 0);
  assert(strcmp(Array_join(Array_map(base_arr, clos), ","), "11,12,13") == 0);
  assert(strcmp(Array_join(Array_filter(base_arr, even_fn), ","), "2") == 0);
  void* sum_fn = _tl_make_closure((void*)sum_acc, NULL);
  void* reduced = Array_reduce(base_arr, sum_fn, _tl_box_double(0.0));
  assert(fabs(_tl_unbox_double(reduced) - 6.0) < 1e-9);

  /* String stdlib helpers */
  assert(strcmp(String_concat("foo", "bar"), "foobar") == 0);
  assert(strcmp(String_trim("  hello\\t\\n "), "hello") == 0);
  assert(strcmp(String_toUpperCase("TypeLang"), "TYPELANG") == 0);
  assert(strcmp(String_toLowerCase("TypeLang"), "typelang") == 0);
  void* sp = String_split("a,b,c", ",");
  assert(fabs(len(sp) - 3.0) < 1e-9);
  assert(strcmp((char*)_tl_record_get(sp, "1"), "b") == 0);
  void* chars = String_split("hi", "");
  assert(fabs(len(chars) - 2.0) < 1e-9);
  assert(strcmp((char*)_tl_record_get(chars, "0"), "h") == 0);
  assert(strcmp(String_slice("abcdef", 1.0, 4.0), "bcd") == 0);
  assert(strcmp(String_slice("abcdef", -2.0, 6.0), "ef") == 0);
  assert(strcmp(String_substring("abcdef", 4.0, 1.0), "bcd") == 0);
  assert(strcmp(String_substring("abcdef", -5.0, 2.0), "ab") == 0);
  assert(String_contains("typelang", "lang") == true);
  assert(String_contains("typelang", "rust") == false);
  assert(String_startsWith("typelang", "type") == true);
  assert(String_startsWith("typelang", "lang") == false);
  assert(String_endsWith("typelang", "lang") == true);
  assert(String_endsWith("typelang", "type") == false);
  assert(fabs(String_indexOf("typelang", "lang") - 4.0) < 1e-9);
  assert(fabs(String_indexOf("typelang", "nope") - (-1.0)) < 1e-9);
  assert(strcmp(String_replace("foo bar foo", "foo", "baz"), "baz bar foo") == 0);
  assert(strcmp(String_replace("abc", "z", "x"), "abc") == 0);
  assert(strcmp(String_replace("abc", "", "!"), "!abc") == 0);

  /* Math & bitwise stdlib helpers */
  assert(fabs(Math_sqrt(16.0) - 4.0) < 1e-9);
  assert(fabs(Math_pow(2.0, 10.0) - 1024.0) < 1e-9);
  assert(fabs(Math_abs(-9.5) - 9.5) < 1e-9);
  assert(fabs(Math_floor(3.9) - 3.0) < 1e-9);
  assert(fabs(Math_ceil(3.1) - 4.0) < 1e-9);
  assert(fabs(Math_sin(0.0)) < 1e-9);
  assert(fabs(Math_cos(0.0) - 1.0) < 1e-9);
  assert(fabs(Math_round(3.6) - 4.0) < 1e-9);
  assert(fabs(Math_bitwise_and(6.0, 3.0) - 2.0) < 1e-9);
  assert(fabs(Math_bitwise_or(6.0, 3.0) - 7.0) < 1e-9);
  assert(fabs(Math_bitwise_xor(6.0, 3.0) - 5.0) < 1e-9);
  assert(fabs(Math_bitwise_not(0.0) - (-1.0)) < 1e-9);
  assert(fabs(Math_bitwise_shl(1.0, 4.0) - 16.0) < 1e-9);
  assert(fabs(Math_bitwise_shr(16.0, 2.0) - 4.0) < 1e-9);

  /* Persistent record still intact after 1,000 frame resets */
  assert(strcmp((char*)_tl_record_get(persist, "name"), "hero") == 0);
  assert(fabs(_tl_unbox_double(_tl_record_get(persist, "val")) - 100.0) < 1e-9);
  printf("OK\\n");
  return 0;
}
`;
        fs.writeFileSync(harnessPath, harnessSource, 'utf-8');

        execFileSync(
          'gcc',
          ['-std=c11', '-Wall', '-Wextra', '-Werror', `-I${runtimeHDir}`, runtimeC, harnessPath, '-lm', '-o', binPath],
          { encoding: 'utf-8' }
        );
        const out = execFileSync(binPath, [], { encoding: 'utf-8' }).trim();
        if (out !== 'OK') {
          throw new Error(`Unexpected C runtime harness output: ${JSON.stringify(out)}`);
        }
      },
    },
    {
      name: 'build --target c emits warning-free ISO C11 and --target native compiles & runs end-to-end with gcc',
      fn: async () => {
        const hasGcc = (() => {
          try {
            execFileSync('gcc', ['--version'], { stdio: 'ignore' });
            return true;
          } catch {
            return false;
          }
        })();
        if (!hasGcc) return;

        const cDir = path.join(tmpDir, 'native-c-e2e');
        fs.mkdirSync(cDir, { recursive: true });
        const bridgeC = path.join(cDir, 'bridge.c');
        const srcFile = path.join(cDir, 'main.tl');
        const outC = path.join(cDir, 'main.c');
        const outBin = path.join(cDir, 'app');

        fs.writeFileSync(
          bridgeC,
          `
#include <stdint.h>
#include <stdbool.h>
int32_t host_add_i32(int32_t a, int32_t b) { return a + b; }
float host_mix_f32(float x, bool negate) { return negate ? -x : x * 2.0f; }
void host_noop(void) {}
`.trimStart(),
          'utf-8'
        );

        fs.writeFileSync(
          srcFile,
          `
import Math
extern function host_add(a: i32, b: i32): i32 as "host_add_i32";
extern function host_mix(x: f32, neg: boolean): f32 as "host_mix_f32";
extern function host_noop(): void;

type Expr =
  | Num(v: number): Expr
  | Add(l: Expr, r: Expr): Expr;

function evalExpr(e: Expr): number {
  match (e) {
    Num(v) => v,
    Add(l, r) => evalExpr(l) + evalExpr(r)
  }
}

function makeCounter(start: number): () => number {
  let mut count = start;
  return () => {
    count = count + 1.0;
    return count;
  };
}

let tree = Add(Num(20.0), Add(Num(12.0), Num(10.0)));
println(evalExpr(tree));

let next = makeCounter(9.0);
println(next() + next());

let nums = [1.0, 2.0, 3.0, 4.0];
let doubled = Array.map(nums, (x: number) => x * 2.0);
let big = Array.filter(doubled, (x: number) => x >= 4.0);
let total = Array.reduce(big, 0.0, (acc: number, x: number) => acc + x);
println(total);
println(Array.join(Array.push([1.0, 2.0], 3.0), "-"));

let label = String.replace(String.toUpperCase(String.trim("  hi core  ")), "CORE", "C11");
println(label);
println(String.contains(label, "C11"));

let bits = Math.bitwise_and(Math.bitwise_or(6.0, 3.0), 5.0);
let sh = Math.bitwise_shr(Math.bitwise_shl(1.0, 4.0), 2.0);
println(bits + sh + Math.sqrt(9.0));

host_noop();
println(host_add(19.0, 23.0));
println(host_mix(5.0, false));

let mut i = 0.0;
let mut acc = 0.0;
while (i < 1000.0) {
  tl_frame_begin();
  let rec = { n: i };
  let _tmp = String.toUpperCase(String.trim("  frame  "));
  let _sum = host_add(rec.n, 1.0);
  tl_frame_end();
  acc = acc + i;
  i = i + 1.0;
}
println(acc);
`.trimStart(),
          'utf-8'
        );

        // 1. Emit standalone ISO C11 via --target c
        const emitRes = await captureOutput(() =>
          runCli(['build', srcFile, '--target', 'c', '-o', outC])
        );
        if (emitRes.code !== 0 || !fs.existsSync(outC)) {
          throw new Error(`--target c failed (exit ${emitRes.code}): ${emitRes.stderr}\n${emitRes.stdout}`);
        }

        // Verify strict ISO C11 compilation with -Wall -Wextra -Werror
        const runtimeC = path.resolve(process.cwd(), 'runtime/tl_llvm_runtime.c');
        const runtimeHDir = path.resolve(process.cwd(), 'runtime');
        const strictBin = path.join(cDir, 'app_strict');
        execFileSync(
          'gcc',
          ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', `-I${runtimeHDir}`, outC, runtimeC, bridgeC, '-lm', '-o', strictBin],
          { encoding: 'utf-8' }
        );

        // 2. Build via --target native (auto-selects C11+gcc when clang is absent)
        const nativeRes = await captureOutput(() =>
          runCli(['build', srcFile, '--target', 'native', '--backend', 'c', '--c-file', bridgeC, '-o', outBin])
        );
        if (nativeRes.code !== 0 || !fs.existsSync(outBin)) {
          throw new Error(`--target native --backend c failed (exit ${nativeRes.code}): ${nativeRes.stderr}\n${nativeRes.stdout}`);
        }

        const runOut = execFileSync(outBin, [], { encoding: 'utf-8', timeout: 5000 })
          .trim()
          .split(/\r?\n/);
        const expected = ['42', '21', '18', '1-2-3', 'HI C11', 'true', '12', '42', '10', '499500'];
        if (JSON.stringify(runOut) !== JSON.stringify(expected)) {
          throw new Error(`Unexpected native C11 output.\nExpected: ${JSON.stringify(expected)}\nGot:      ${JSON.stringify(runOut)}`);
        }
      },
    },
    {
      name: 'CLI build --target native --backend c bundles multi-file modules, submodules, globals, and imported C FFI',
      fn: async () => {
        try {
          execFileSync('gcc', ['--version'], { stdio: 'ignore' });
        } catch {
          return;
        }

        const projDir = path.join(tmpDir, 'multi_c11_proj');
        const srcDir = path.join(projDir, 'src');
        fs.mkdirSync(srcDir, { recursive: true });

        fs.writeFileSync(
          path.join(projDir, 'typelang.toml'),
          `name = "multi-c11"\nversion = "0.4.1"\nentry = "src/main.tl"\n`,
          'utf-8'
        );

        const bridgeC = path.join(projDir, 'bridge.c');
        fs.writeFileSync(
          bridgeC,
          `
#include <stdint.h>
int32_t multi_mul_add_i32(int32_t a, int32_t b, int32_t c) { return a * b + c; }
int32_t multi_double_i32(int32_t x) { return x * 2; }
`.trimStart(),
          'utf-8'
        );

        fs.writeFileSync(
          path.join(srcDir, 'ffi.tl'),
          `
extern function c_mul_add(a: i32, b: i32, c: i32): i32 as "multi_mul_add_i32";
extern module NativeOps {
  fn dbl(x: i32): i32 as "multi_double_i32";
}
export function mul_add(a: number, b: number, c: number): number {
  return c_mul_add(a, b, c);
}
export function dbl(x: number): number {
  return NativeOps.dbl(x);
}
`.trimStart(),
          'utf-8'
        );

        fs.writeFileSync(
          path.join(srcDir, 'state.tl'),
          `
export let mut total: number = 99.0;
export function reset(): void {
  total = 0.0;
}
export function add(n: number): number {
  total = total + n;
  return total;
}
export function current(): number {
  return total;
}
`.trimStart(),
          'utf-8'
        );

        fs.writeFileSync(
          path.join(srcDir, 'pkg.tl'),
          `
import { mul_add } from "./ffi"

export function pkgId(): number {
  return 1.0;
}

export module MathSub {
  export function compute(x: number): number {
    return mul_add(x, 3.0, 4.0);
  }
}
`.trimStart(),
          'utf-8'
        );

        fs.writeFileSync(
          path.join(srcDir, 'main.tl'),
          `
import { MathSub } from "./pkg"
import { * } from "./ffi"
import { reset, add, current } from "./state"

reset();
let a = MathSub.compute(10.0);
let b = dbl(4.0);
let c = add(a);
let d = add(b);
println(to_string(a));
println(to_string(b));
println(to_string(c));
println(to_string(d));
println(to_string(current()));
`.trimStart(),
          'utf-8'
        );

        const outC = path.join(projDir, 'bundle.c');
        const outBin = path.join(projDir, 'app');

        const cRes = await captureOutput(() =>
          runCli(['build', '--target', 'c', '-o', outC], { cwd: projDir })
        );
        if (cRes.code !== 0 || !fs.existsSync(outC)) {
          throw new Error(`Multi-file --target c failed (exit ${cRes.code}): ${cRes.stderr}\n${cRes.stdout}`);
        }

        const runtimeC = path.resolve(process.cwd(), 'runtime/tl_llvm_runtime.c');
        const runtimeHDir = path.resolve(process.cwd(), 'runtime');
        const strictBin = path.join(projDir, 'app_strict');
        execFileSync(
          'gcc',
          ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', `-I${runtimeHDir}`, outC, runtimeC, bridgeC, '-lm', '-o', strictBin],
          { encoding: 'utf-8' }
        );

        const nativeRes = await captureOutput(() =>
          runCli(['build', '--target', 'native', '--backend', 'c', '--c-file', 'bridge.c', '-o', 'app'], { cwd: projDir })
        );
        if (nativeRes.code !== 0 || !fs.existsSync(outBin)) {
          throw new Error(`Multi-file --target native --backend c failed (exit ${nativeRes.code}): ${nativeRes.stderr}\n${nativeRes.stdout}`);
        }

        const runOut = execFileSync(outBin, [], { encoding: 'utf-8', timeout: 5000 })
          .trim()
          .split(/\r?\n/);
        const expected = ['34', '8', '34', '42', '42'];
        if (JSON.stringify(runOut) !== JSON.stringify(expected)) {
          throw new Error(`Unexpected multi-file native C11 output.\nExpected: ${JSON.stringify(expected)}\nGot:      ${JSON.stringify(runOut)}`);
        }
      },
    },
    {
      name: 'Native C11 binary executes OS pthreads, Channel, Sync, concurrent HTTP.serveAsync & Async.all(HTTP.fetch)',
      fn: async () => {
        const gccCheck = spawnSync('gcc', ['--version'], { encoding: 'utf-8' });
        if (gccCheck.status !== 0) {
          return;
        }
        const appPath = path.join(tmpDir, 'concurrent_http_demo.tl');
        const binPath = path.join(tmpDir, 'concurrent_http_demo');
        fs.writeFileSync(
          appPath,
          `
import HTTP
import Async
import Thread
import Channel
import Sync
import String
import Array

let hits = Sync.newAtomic(0)
let logCh = Channel.unbounded()
let baseBox = Sync.newMutex("")

let srv = HTTP.serveAsync(0, (req: HttpRequest) => {
  let n = Sync.add(hits, 1)
  let _ok = Channel.send(logCh, req.path)
  if (req.path == "/quote") {
    HTTP.json(200, "{\\"quote\\":\\"native-pthread\\"}")
  } else if (req.path == "/aggregate") {
    let baseUrl = Sync.get(baseBox)
    let up = Async.await(HTTP.fetch(String.concat(baseUrl, "/quote")))
    HTTP.json(200, String.concat("{\\"n\\":", String.concat(to_string(n), String.concat(",\\"up\\":", String.concat(up.body, "}")))))
  } else {
    HTTP.text(200, String.concat("ok:", to_string(n)))
  }
})

let port = HTTP.serverPort(srv)
let baseUrl = String.concat("http://127.0.0.1:", to_string(port))
Sync.set(baseBox, baseUrl)

let responses = Async.await(Async.all([
  HTTP.fetch(String.concat(baseUrl, "/ping")),
  HTTP.fetch(String.concat(baseUrl, "/aggregate"))
]))

let worker = Thread.spawn(() => {
  let _sent = Channel.send(logCh, "/worker-done")
  19 + 23
})
let wRes = Thread.join(worker)
let workerVal = match (wRes) {
  Ok(v) => v
  Err(_) => -1
}

Channel.close(logCh)
println(String.concat("portOk=", to_string(port > 0)))
println(String.concat("respCount=", to_string(Array.len(responses))))
println(String.concat("upOk=", to_string(String.contains(responses[1].body, "native-pthread"))))
println(String.concat("hits=", to_string(Sync.load(hits))))
println(String.concat("worker=", to_string(workerVal)))
println(String.concat("chLen=", to_string(Channel.len(logCh))))
HTTP.stopServer(srv)
          `.trimStart(),
          'utf-8'
        );

        const buildRes = await captureOutput(() =>
          runCli(['build', appPath, '--target', 'native', '--backend', 'c', '-o', binPath])
        );
        if (buildRes.code !== 0 || !fs.existsSync(binPath)) {
          throw new Error(`Concurrent native build failed (exit ${buildRes.code}): ${buildRes.stderr}\n${buildRes.stdout}`);
        }

        const runOut = execFileSync(binPath, [], { encoding: 'utf-8', timeout: 15000 })
          .trim()
          .split(/\r?\n/);
        const expected = ['portOk=true', 'respCount=2', 'upOk=true', 'hits=3', 'worker=42', 'chLen=4'];
        if (JSON.stringify(runOut) !== JSON.stringify(expected)) {
          throw new Error(
            `Unexpected concurrent native HTTP/pthread output.\nExpected: ${JSON.stringify(expected)}\nGot:      ${JSON.stringify(runOut)}`
          );
        }
      },
    },
    {
      name: 'C-ABI pluggable runtime (tl_runtime_register) overrides Thread.cpuCount in native binary',
      fn: async () => {
        const gccCheck = spawnSync('gcc', ['--version'], { encoding: 'utf-8' });
        if (gccCheck.status !== 0) {
          return;
        }
        const harnessC = path.join(tmpDir, 'custom_vtable_test.c');
        const binPath = path.join(tmpDir, 'custom_vtable_bin');
        fs.writeFileSync(
          harnessC,
          `
#include <stdio.h>
#include <assert.h>
#include "tl_llvm_runtime.h"

static double custom_cpu_count(void) { return 77.0; }

int main(void) {
  TLRuntimeVTable custom = *tl_runtime_default_pthreads();
  custom.name = "test-custom-vtable";
  custom.thread_cpu_count = custom_cpu_count;
  tl_runtime_register(&custom);
  printf("cpus=%.0f\\n", Thread_cpuCount());
  printf("vtable=%s\\n", tl_runtime_get()->name);
  return 0;
}
          `.trimStart(),
          'utf-8'
        );
        const runtimeC = path.resolve(process.cwd(), 'runtime/tl_llvm_runtime.c');
        const runtimeHDir = path.resolve(process.cwd(), 'runtime');
        execFileSync(
          'gcc',
          ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', `-I${runtimeHDir}`, harnessC, runtimeC, '-lm', '-lpthread', '-o', binPath],
          { encoding: 'utf-8' }
        );
        const out = execFileSync(binPath, [], { encoding: 'utf-8', timeout: 5000 }).trim().split(/\r?\n/);
        if (out[0] !== 'cpus=77' || out[1] !== 'vtable=test-custom-vtable') {
          throw new Error(`Custom vtable test failed: ${JSON.stringify(out)}`);
        }
      },
    },
    {
      name: 'IO stdin (readLine, prompt, readAll) works identically on Node JS, native C11, and native LLVM',
      fn: async () => {
        const ioDir = path.join(tmpDir, 'io_stdin_parity');
        fs.mkdirSync(ioDir, { recursive: true });
        const srcFile = path.join(ioDir, 'echo.tl');
        fs.writeFileSync(
          srcFile,
          `
import IO

let name = IO.prompt("Name> ");
let second = IO.readLine();
let rest = IO.readAll();
println("HELLO:" + name);
println("LINE2:" + second);
println("REST_LEN:" + to_string(String.len(rest)));
`.trimStart(),
          'utf-8'
        );

        const stdinPayload = 'Alice\r\nBob\nline3\nline4';
        const expectedOut = 'Name> HELLO:Alice\nLINE2:Bob\nREST_LEN:11';

        const jsOut = path.join(ioDir, 'echo.mjs');
        const buildJs = await captureOutput(() =>
          runCli(['build', srcFile, '--target', 'node', '-o', jsOut])
        );
        if (buildJs.code !== 0) {
          throw new Error(`Node build failed: ${buildJs.stdout} ${buildJs.stderr}`);
        }
        const runJs = execFileSync(process.execPath, [jsOut], {
          input: stdinPayload,
          encoding: 'utf-8',
          timeout: 10000,
        }).trim();
        if (runJs !== expectedOut) {
          throw new Error(`Node IO stdin mismatch.\nExpected:\n${expectedOut}\nActual:\n${runJs}`);
        }

        const binC = path.join(ioDir, 'echo-c');
        const buildC = await captureOutput(() =>
          runCli(['build', srcFile, '--target', 'native', '--backend', 'c', '-o', binC])
        );
        if (buildC.code !== 0) {
          throw new Error(`Native C11 build failed: ${buildC.stdout} ${buildC.stderr}`);
        }
        const runC = execFileSync(binC, [], {
          input: stdinPayload,
          encoding: 'utf-8',
          timeout: 10000,
        }).trim();
        if (runC !== expectedOut) {
          throw new Error(`Native C11 IO stdin mismatch.\nExpected:\n${expectedOut}\nActual:\n${runC}`);
        }

        const binLlvm = path.join(ioDir, 'echo-llvm');
        const buildLlvm = await captureOutput(() =>
          runCli(['build', srcFile, '--target', 'native', '--backend', 'llvm', '-o', binLlvm])
        );
        if (buildLlvm.code !== 0) {
          throw new Error(`Native LLVM build failed: ${buildLlvm.stdout} ${buildLlvm.stderr}`);
        }
        const runLlvm = execFileSync(binLlvm, [], {
          input: stdinPayload,
          encoding: 'utf-8',
          timeout: 10000,
        }).trim();
        if (runLlvm !== expectedOut) {
          throw new Error(`Native LLVM IO stdin mismatch.\nExpected:\n${expectedOut}\nActual:\n${runLlvm}`);
        }
      },
    },
    {
      name: 'Extern module interop works on native LLVM and C11 backends (direct, aliased, zero-arg, string/bool/void, first-class)',
      fn: async () => {
        const extDir = path.join(tmpDir, 'extern_module_native');
        fs.mkdirSync(extDir, { recursive: true });
        const libC = path.join(extDir, 'nativelib.c');
        fs.writeFileSync(
          libC,
          `
#include <stdint.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int32_t g_pings = 0;
int32_t nl_mul(int32_t a, int32_t b) { return a * b; }
int32_t nl_dbl(int32_t x) { return x * 2; }
bool nl_is_even(int32_t n) { return (n % 2) == 0; }
double nl_zero_arg(void) { return 42.5; }
void nl_ping(void) { g_pings++; }
int32_t nl_ping_count(void) { return g_pings; }
const char* nl_greet(const char* name) {
  static char buf[128];
  snprintf(buf, sizeof(buf), "Hi, %s!", name ? name : "");
  return buf;
}
`.trimStart(),
          'utf-8'
        );

        const srcFile = path.join(extDir, 'main.tl');
        fs.writeFileSync(
          srcFile,
          `
extern module NativeLib {
  fn mul(a: i32, b: i32): i32 as "nl_mul";
  fn dbl(x: i32): i32 as "nl_dbl";
  fn is_even(n: i32): boolean as "nl_is_even";
  fn magic(): f64 as "nl_zero_arg";
  fn ping(): void as "nl_ping";
  fn ping_count(): i32 as "nl_ping_count";
  fn greet(name: string): string as "nl_greet";
}

let direct = NativeLib.mul(6, 7);
let fnRef = NativeLib.mul;
let viaRef = fnRef(5, 9);
let pingRef = NativeLib.ping;
NativeLib.ping();
pingRef();
let msg = NativeLib.greet("TypeLang");
let mapped = Array.map([2, 3, 4], NativeLib.dbl);
println(direct);
println(viaRef);
println(NativeLib.is_even(4));
println(NativeLib.is_even(5));
println(NativeLib.magic());
println(NativeLib.ping_count());
println(msg);
println(String.len(msg));
println(Array.join(Array.map(mapped, (n: number) => to_string(n)), ","));
`.trimStart(),
          'utf-8'
        );

        const expected = ['42', '45', 'true', 'false', '42.5', '2', 'Hi, TypeLang!', '13', '4,6,8'].join('\n');

        for (const backend of ['llvm', 'c'] as const) {
          const outBin = path.join(extDir, `ext-${backend}`);
          const buildRes = await captureOutput(() =>
            runCli(['build', srcFile, '--target', 'native', '--backend', backend, '--c-file', libC, '-o', outBin])
          );
          if (buildRes.code !== 0) {
            throw new Error(`Extern module native ${backend} build failed: ${buildRes.stdout} ${buildRes.stderr}`);
          }
          const out = execFileSync(outBin, [], { encoding: 'utf-8', timeout: 10000 }).trim();
          if (out !== expected) {
            throw new Error(`Extern module native ${backend} output mismatch.\nExpected:\n${expected}\nActual:\n${out}`);
          }
        }
      },
    },
    {
      name: 'Curried closures, chained calls, and mixed parameter groups match across JS and native C11',
      fn: async () => {
        const dir = path.join(tmpDir, 'curried_closures');
        fs.mkdirSync(dir, { recursive: true });
        const srcFile = path.join(dir, 'curried.tl');
        fs.writeFileSync(
          srcFile,
          `
function makeAdder(a: number): (number) => (number) => number {
  return (b: number) => (c: number) => a + b + c;
}
let f = makeAdder(100)(20);
println(f(3));
let curry3 = (a: number) => (b: number) => (c: number) => a * 100 + b * 10 + c;
println(curry3(4)(5)(6));
let f1 = curry3(7);
let f2 = f1(8);
println(f2(9));
let mix = (a: number, b: number) => (c: number) => (d: number, e: number) => a + b * 10 + c * 100 + d * 1000 + e * 10000;
println(mix(1, 2)(3)(4, 5));
let partial = mix(2, 3);
println(partial(4)(5, 6));
`.trimStart(),
          'utf-8'
        );
        const expected = ['123', '456', '789', '54321', '65432'].join('\n');

        const jsRun = await captureOutput(() => runCli(['run', srcFile, '--target', 'js']));
        if (jsRun.code !== 0 || jsRun.stdout.trim() !== expected) {
          throw new Error(`JS curried output mismatch: code=${jsRun.code} out=${JSON.stringify(jsRun.stdout.trim())}`);
        }

        const binC = path.join(dir, 'curried-c');
        const buildC = await captureOutput(() =>
          runCli(['build', srcFile, '--target', 'native', '--backend', 'c', '-o', binC])
        );
        if (buildC.code !== 0) {
          throw new Error(`C11 curried build failed: ${buildC.stdout} ${buildC.stderr}`);
        }
        const outC = execFileSync(binC, [], { encoding: 'utf-8', timeout: 10000 }).trim();
        if (outC !== expected) {
          throw new Error(`C11 curried output mismatch.\nExpected:\n${expected}\nActual:\n${outC}`);
        }
      },
    },
    {
      name: 'String/Array stdlib helpers and empty-search replaceAll match across JS and native C11',
      fn: async () => {
        const dir = path.join(tmpDir, 'stdlib_parity');
        fs.mkdirSync(dir, { recursive: true });
        const srcFile = path.join(dir, 'parity.tl');
        fs.writeFileSync(
          srcFile,
          `
import String;
import Array;
println(String.replaceAll("a-b-c-d", "-", ":"));
println("[" + String.replaceAll("", "", "-") + "]");
println("[" + String.replaceAll("a", "", "-") + "]");
println("[" + String.replaceAll("abc", "", "-") + "]");
println(String.replaceAll("aaa", "a", "aa"));
println(String.lastIndexOf("a-b-c-d", "-"));
println(String.isEmpty(""));
println(String.isEmpty("x"));
println(String.repeat("ab", 3));
println("[" + String.repeat("ab", 0) + "]");
println(String.padStart("7", 3, "0"));
println(String.padEnd("7", 3, "."));
println(String.charCodeAt("A", 0));
println(String.fromCharCode(66));
let nums = [3, 1, 4, 1, 5];
println(Array.find(nums, (n: number) => n > 3));
println(Array.some(nums, (n: number) => n == 5));
println(Array.every(nums, (n: number) => n > 0));
println(Array.every(nums, (n: number) => n > 2));
println(Array.indexOf(nums, 4));
println(Array.includes(nums, 99));
let fm = Array.flatMap([1, 2, 3], (n: number) => [n, n * 10]);
println(Array.join(Array.map(fm, (n: number) => to_string(n)), ","));
println(Array.join(Array.map(Array.reverse([1, 2, 3]), (n: number) => to_string(n)), ","));
println(Array.join(Array.map(Array.sort([3, 1, 4, 2]), (n: number) => to_string(n)), ","));
println(Array.join(Array.map(Array.range(2, 5), (n: number) => to_string(n)), ","));
`.trimStart(),
          'utf-8'
        );
        const expected = [
          'a:b:c:d',
          '[]',
          '[a]',
          '[a-b-c]',
          'aaaaaa',
          '5',
          'true',
          'false',
          'ababab',
          '[]',
          '007',
          '7..',
          '65',
          'B',
          '4',
          'true',
          'true',
          'false',
          '2',
          'false',
          '1,10,2,20,3,30',
          '3,2,1',
          '1,2,3,4',
          '2,3,4',
        ].join('\n');

        const jsRun = await captureOutput(() => runCli(['run', srcFile, '--target', 'js']));
        if (jsRun.code !== 0 || jsRun.stdout.trim() !== expected) {
          throw new Error(`JS stdlib parity mismatch: code=${jsRun.code}\nExpected:\n${expected}\nActual:\n${jsRun.stdout.trim()}`);
        }

        const binC = path.join(dir, 'parity-c');
        const buildC = await captureOutput(() =>
          runCli(['build', srcFile, '--target', 'native', '--backend', 'c', '-o', binC])
        );
        if (buildC.code !== 0) {
          throw new Error(`C11 stdlib parity build failed: ${buildC.stdout} ${buildC.stderr}`);
        }
        const outC = execFileSync(binC, [], { encoding: 'utf-8', timeout: 10000 }).trim();
        if (outC !== expected) {
          throw new Error(`C11 stdlib parity mismatch.\nExpected:\n${expected}\nActual:\n${outC}`);
        }
      },
    },
    {
      name: 'First-class IO and stdlib function references work on native C11 with piped stdin',
      fn: async () => {
        const dir = path.join(tmpDir, 'first_class_io_stdlib');
        fs.mkdirSync(dir, { recursive: true });
        const srcFile = path.join(dir, 'refs.tl');
        fs.writeFileSync(
          srcFile,
          `
import IO;
import String;
import Math;
import Array;
let rl = IO.readLine;
let pr = IO.prompt;
let ra = IO.readAll;
let a = rl();
let b = pr("p>");
let c = ra();
println("A=" + a);
println("B=" + b);
println("C=" + c);
let tr = String.trim;
let ab = Math.abs;
let up = String.toUpperCase;
println(tr("  hi  "));
println(ab(-7));
println(Array.join(Array.map([" a ", " b "], tr), "|"));
println(Array.join(Array.map(["x", "y"], up), "|"));
`.trimStart(),
          'utf-8'
        );
        const stdinPayload = 'hello\nworld\nrest\nline2';
        const expected = ['p>A=hello', 'B=world', 'C=rest', 'line2', 'hi', '7', 'a|b', 'X|Y'].join('\n');

        const binC = path.join(dir, 'refs-c');
        const buildC = await captureOutput(() =>
          runCli(['build', srcFile, '--target', 'native', '--backend', 'c', '-o', binC])
        );
        if (buildC.code !== 0) {
          throw new Error(`C11 first-class refs build failed: ${buildC.stdout} ${buildC.stderr}`);
        }
        const outC = execFileSync(binC, [], { input: stdinPayload, encoding: 'utf-8', timeout: 10000 }).trim();
        if (outC !== expected) {
          throw new Error(`C11 first-class refs mismatch.\nExpected:\n${expected}\nActual:\n${outC}`);
        }
      },
    },
    {
      name: 'Return inference, Option/Result fold/convert/ctors, and nested match match across JS and native C11',
      fn: async () => {
        const dir = path.join(tmpDir, 'opt_res_ret_match');
        fs.mkdirSync(dir, { recursive: true });
        const srcFile = path.join(dir, 'parity.tl');
        fs.writeFileSync(
          srcFile,
          `
import Option;
import Result;
import Array;

function makeCounter(start: number) {
  let mut n = start;
  return {
    inc: () => { n = n + 1; return n; },
    get: () => n
  };
}
function classify(n: number) {
  if (n > 0) {
    return "pos";
  } else {
    return "nonpos";
  }
}
function describeRes(r: Result<Option<number>, string>): string {
  return match (r) {
    Ok(Some(v)) => "ok:" + to_string(v),
    Ok(None) => "ok_none",
    Err(e) => "err:" + e
  };
}

let c = makeCounter(10);
println(c.inc());
println(c.get());
println(classify(5));
println(classify(-1));
println(Option.fold(Some(10), 0, (x: number) => x * 3));
println(Option.fold(None, -1, (x: number) => x * 3));
println(Result.getOrElse(Option.toResult(Some(12), "missing"), 0));
println(describeRes(Option.toResult(None, "missing")));
println(Result.fold(Ok(21), (e: string) => -1, (x: number) => x * 2));
println(Result.fold(Err("boom"), (e: string) => -99, (x: number) => x * 2));
println(Option.getOrElse(Result.toOption(Ok(7)), 0));
println(Option.isNone(Result.toOption(Err("boom"))));
let xs = Array.map([1, 2, 3], Some);
let rs = Array.map([10, 20], Ok);
println(Option.getOrElse(xs[1], 0));
println(Result.getOrElse(rs[0], 0));
println(describeRes(Ok(Some(9))));
println(describeRes(Ok(None)));
`.trimStart(),
          'utf-8'
        );
        const expected = [
          '11',
          '11',
          'pos',
          'nonpos',
          '30',
          '-1',
          '12',
          'err:missing',
          '42',
          '-99',
          '7',
          'true',
          '2',
          '10',
          'ok:9',
          'ok_none',
        ].join('\n');

        const jsRun = await captureOutput(() => runCli(['run', srcFile, '--target', 'js']));
        if (jsRun.code !== 0 || jsRun.stdout.trim() !== expected) {
          throw new Error(`JS parity mismatch: code=${jsRun.code}\nExpected:\n${expected}\nActual:\n${jsRun.stdout.trim()}`);
        }

        const binC = path.join(dir, 'parity-c');
        const buildC = await captureOutput(() =>
          runCli(['build', srcFile, '--target', 'native', '--backend', 'c', '-o', binC])
        );
        if (buildC.code !== 0) {
          throw new Error(`C11 build failed: ${buildC.stdout} ${buildC.stderr}`);
        }
        const outC = execFileSync(binC, [], { encoding: 'utf-8', timeout: 10000 }).trim();
        if (outC !== expected) {
          throw new Error(`C11 parity mismatch.\nExpected:\n${expected}\nActual:\n${outC}`);
        }
      },
    },
    {
      name: 'cli: upgrade/use command registration & detached update alias',
      fn: async () => {
        if (cliRegistry.get('upgrade')?.name !== 'upgrade') {
          throw new Error('Expected `upgrade` to resolve to upgrade command');
        }
        if (cliRegistry.get('self-update')?.name !== 'upgrade') {
          throw new Error('Expected `self-update` alias to resolve to upgrade command');
        }
        if (cliRegistry.get('update')?.name !== 'update') {
          throw new Error('Expected `update` to remain registered for dependencies');
        }
        if (cliRegistry.get('up')?.name !== 'update') {
          throw new Error('Expected `up` alias to remain on update command');
        }
        if (cliRegistry.get('use')?.name !== 'use' || cliRegistry.get('versions')?.name !== 'use') {
          throw new Error('Expected `use` and `versions` alias to resolve to use command');
        }
      },
    },
    {
      name: 'cli: upgrade & use (releases API, manifest fallback, SHA-256, additive artifacts, migration, switch, prune)',
      fn: async () => {
        const sandbox = path.join(tmpDir, 'ver-mgr-e2e');
        const tlHome = path.join(sandbox, 'home');
        const binDir = path.join(sandbox, 'bin');
        const fixtureDir = path.join(sandbox, 'fixtures');
        fs.mkdirSync(fixtureDir, { recursive: true });

        // Helper to build a tiny valid .tar.gz bundle for a mock version
        const makeMockTarGz = (ver: string): { path: string; bytes: Buffer; sha256: string } => {
          const stage = path.join(fixtureDir, `stage-${ver}`);
          const folder = `typelang-${ver}-linux`;
          const root = path.join(stage, folder);
          fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
          fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
          fs.mkdirSync(path.join(root, 'runtime'), { recursive: true });
          fs.writeFileSync(
            path.join(root, 'lib', 'typelang.cjs'),
            `console.log('Version: ${ver}');\n`,
            'utf8'
          );
          const launcher = `#!/usr/bin/env sh\nnode "$(dirname "$0")/../lib/typelang.cjs" "$@"\n`;
          fs.writeFileSync(path.join(root, 'bin', 'typelang'), launcher, { mode: 0o755 });
          fs.writeFileSync(path.join(root, 'bin', 'tlc'), launcher, { mode: 0o755 });
          fs.writeFileSync(path.join(root, 'README.md'), `# Mock v${ver}\n`, 'utf8');
          const outTar = path.join(fixtureDir, `${folder}.tar.gz`);
          execFileSync('tar', ['-czf', outTar, '-C', stage, folder]);
          const bytes = fs.readFileSync(outTar);
          const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
          return { path: outTar, bytes, sha256 };
        };

        const pkg080 = makeMockTarGz('0.8.0');
        const pkg090 = makeMockTarGz('0.9.0');
        const nativeBytes = Buffer.from('#!/usr/bin/env sh\necho native-0.8.0\n', 'utf8');
        const nativeSha = crypto.createHash('sha256').update(nativeBytes).digest('hex');
        const wasiBytes = Buffer.from('mock-wasi-binary');
        const wasiSha = crypto.createHash('sha256').update(wasiBytes).digest('hex');
        const wasmJsBytes = Buffer.from('mock-wasm-js-binary');
        const wasmJsSha = crypto.createHash('sha256').update(wasmJsBytes).digest('hex');
        const loaderBytes = Buffer.from('export function runMain() {}\n');
        const loaderSha = crypto.createHash('sha256').update(loaderBytes).digest('hex');

        let mode: 'releases' | 'fallback' | 'bad-sha' = 'releases';
        let baseUrl = '';

        const server = http.createServer((req, res) => {
          const urlPath = (req.url || '').split('?')[0];

          if (urlPath === '/api/repos/Duroktar/TypelangHome/releases') {
            if (mode === 'fallback') {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end('[]');
              return;
            }
            const badSha = mode === 'bad-sha';
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify([
              {
                tag_name: 'v0.9.0',
                published_at: '2026-12-20T00:00:00Z',
                body: 'Release 0.9.0 notes',
                assets: [
                  {
                    name: 'typelang-0.9.0-linux.tar.gz',
                    browser_download_url: `${baseUrl}/dl/typelang-0.9.0-linux.tar.gz`,
                    size: pkg090.bytes.length,
                    digest: `sha256:${badSha ? '0'.repeat(64) : pkg090.sha256}`,
                  },
                ],
              },
              {
                tag_name: 'v0.8.0',
                published_at: '2026-12-10T00:00:00Z',
                body: 'Release 0.8.0 notes',
                assets: [
                  {
                    name: 'typelang-0.8.0-linux.tar.gz',
                    browser_download_url: `${baseUrl}/dl/typelang-0.8.0-linux.tar.gz`,
                    size: pkg080.bytes.length,
                    digest: `sha256:${pkg080.sha256}`,
                  },
                  {
                    name: 'typelang-native-0.8.0-linux-x64',
                    browser_download_url: `${baseUrl}/dl/typelang-native-0.8.0-linux-x64`,
                    size: nativeBytes.length,
                    digest: `sha256:${nativeSha}`,
                  },
                  {
                    name: 'typelang-native-0.8.0-wasm-wasi.wasm',
                    browser_download_url: `${baseUrl}/dl/typelang-native-0.8.0-wasm-wasi.wasm`,
                    size: wasiBytes.length,
                    digest: `sha256:${wasiSha}`,
                  },
                  {
                    name: 'typelang-native-0.8.0-wasm-js.wasm',
                    browser_download_url: `${baseUrl}/dl/typelang-native-0.8.0-wasm-js.wasm`,
                    size: wasmJsBytes.length,
                    digest: `sha256:${wasmJsSha}`,
                  },
                  {
                    name: 'typelang-native-0.8.0-wasm-js.mjs',
                    browser_download_url: `${baseUrl}/dl/typelang-native-0.8.0-wasm-js.mjs`,
                    size: loaderBytes.length,
                    digest: `sha256:${loaderSha}`,
                  },
                ],
              },
            ]));
            return;
          }

          if (urlPath === '/raw/compiler-manifest.json') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              version: '0.8.0',
              platforms: {
                linux: {
                  id: 'linux',
                  format: 'tar.gz',
                  filename: 'typelang-0.8.0-linux.tar.gz',
                  sizeBytes: pkg080.bytes.length,
                  sha256: pkg080.sha256,
                },
              },
            }));
            return;
          }
          if (urlPath === '/raw/native-manifest.json') {
            res.writeHead(404);
            res.end('not found');
            return;
          }
          if (urlPath === '/dl/typelang-0.8.0-linux.tar.gz' || urlPath === '/raw/typelang-0.8.0-linux.tar.gz') {
            res.writeHead(200, { 'Content-Type': 'application/gzip' });
            res.end(pkg080.bytes);
            return;
          }
          if (urlPath === '/dl/typelang-0.9.0-linux.tar.gz') {
            res.writeHead(200, { 'Content-Type': 'application/gzip' });
            res.end(pkg090.bytes);
            return;
          }
          if (urlPath === '/dl/typelang-native-0.8.0-linux-x64') {
            res.writeHead(200);
            res.end(nativeBytes);
            return;
          }
          if (urlPath === '/dl/typelang-native-0.8.0-wasm-wasi.wasm') {
            res.writeHead(200);
            res.end(wasiBytes);
            return;
          }
          if (urlPath === '/dl/typelang-native-0.8.0-wasm-js.wasm') {
            res.writeHead(200);
            res.end(wasmJsBytes);
            return;
          }
          if (urlPath === '/dl/typelang-native-0.8.0-wasm-js.mjs') {
            res.writeHead(200);
            res.end(loaderBytes);
            return;
          }
          res.writeHead(404);
          res.end('nope');
        });

        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const addr = server.address() as any;
        baseUrl = `http://127.0.0.1:${addr.port}`;

        const savedEnv = {
          TYPELANG_HOME: process.env.TYPELANG_HOME,
          TYPELANG_BIN_DIR: process.env.TYPELANG_BIN_DIR,
          TYPELANG_RELEASE_API_BASE: process.env.TYPELANG_RELEASE_API_BASE,
          TYPELANG_RAW_BASE: process.env.TYPELANG_RAW_BASE,
        };
        process.env.TYPELANG_HOME = tlHome;
        process.env.TYPELANG_BIN_DIR = binDir;
        process.env.TYPELANG_RELEASE_API_BASE = `${baseUrl}/api`;
        process.env.TYPELANG_RAW_BASE = `${baseUrl}/raw`;

        try {
          // Seed a legacy flat install to verify migration preserves it
          fs.mkdirSync(path.join(tlHome, 'lib'), { recursive: true });
          fs.mkdirSync(path.join(tlHome, 'bin'), { recursive: true });
          fs.writeFileSync(path.join(tlHome, 'lib', 'typelang.cjs'), `console.log('Version: 0.6.0');\n`, 'utf8');

          // 1. Check via GitHub Releases API
          const checkRel = await captureOutput(() => runCli(['upgrade', '--check', '--json'], { cwd: sandbox }));
          if (checkRel.code !== 0) throw new Error(`upgrade --check failed: ${checkRel.stderr}`);
          const checkJson = JSON.parse(checkRel.stdout);
          if (checkJson.source !== 'github-release' || checkJson.latestVersion !== '0.9.0') {
            throw new Error(`Unexpected release check payload: ${checkRel.stdout}`);
          }

          // 2. Check manifest fallback when releases API returns []
          mode = 'fallback';
          const checkFb = await captureOutput(() => runCli(['upgrade', '--check', '--json'], { cwd: sandbox }));
          if (checkFb.code !== 0) throw new Error(`fallback check failed: ${checkFb.stderr}`);
          const fbJson = JSON.parse(checkFb.stdout);
          if (fbJson.source !== 'manifest' || fbJson.latestVersion !== '0.8.0') {
            throw new Error(`Unexpected fallback check payload: ${checkFb.stdout}`);
          }

          // 3. Install 0.8.0 CLI bundle (also migrates flat 0.6.0)
          mode = 'releases';
          const inst080 = await captureOutput(() => runCli(['upgrade', '0.8.0', '--json'], { cwd: sandbox }));
          if (inst080.code !== 0) throw new Error(`upgrade 0.8.0 failed: ${inst080.stdout} ${inst080.stderr}`);
          const inst080Json = JSON.parse(inst080.stdout);
          if (inst080Json.migratedFrom !== '0.6.0') {
            throw new Error(`Expected flat install migration from 0.6.0, got ${inst080Json.migratedFrom}`);
          }
          if (!fs.existsSync(path.join(tlHome, 'versions', '0.6.0', 'lib', 'typelang.cjs'))) {
            throw new Error('Migrated v0.6.0 was not preserved');
          }

          // 4. Additive --native --wasm install reuses cached cli bundle
          const addArts = await captureOutput(() => runCli(['upgrade', '0.8.0', '--native', '--wasm', '--json'], { cwd: sandbox }));
          if (addArts.code !== 0) throw new Error(`additive upgrade failed: ${addArts.stdout} ${addArts.stderr}`);
          const addJson = JSON.parse(addArts.stdout);
          if (!addJson.skippedArtifacts.includes('cli')) {
            throw new Error(`Expected cli to be reused from cache: ${addArts.stdout}`);
          }
          if (!fs.existsSync(path.join(binDir, 'typelang-native'))) {
            throw new Error('Expected typelang-native symlink in binDir');
          }
          if (!fs.existsSync(path.join(tlHome, 'versions', '0.8.0', 'native', 'typelang-native-wasm-js.mjs'))) {
            throw new Error('Expected wasm-js loader to be installed');
          }

          // 5. Reject bad SHA-256 without disturbing active v0.8.0
          mode = 'bad-sha';
          const badRes = await captureOutput(() => runCli(['upgrade', '0.9.0', '--json'], { cwd: sandbox }));
          if (badRes.code === 0 || !badRes.stdout.includes('SHA-256')) {
            throw new Error(`Expected SHA-256 failure for corrupted 0.9.0, got code=${badRes.code} out=${badRes.stdout}`);
          }
          if (fs.existsSync(path.join(tlHome, 'versions', '0.9.0'))) {
            throw new Error('Corrupted 0.9.0 should not be promoted into versions/');
          }

          // 6. Install valid 0.9.0 & verify typelang-native unlink on switch
          mode = 'releases';
          const inst090 = await captureOutput(() => runCli(['upgrade', '0.9.0', '--json'], { cwd: sandbox }));
          if (inst090.code !== 0) throw new Error(`upgrade 0.9.0 failed: ${inst090.stdout}`);
          if (fs.existsSync(path.join(binDir, 'typelang-native'))) {
            throw new Error('typelang-native link should be removed when switching to version without native binary');
          }

          // 7. Refuse removing active version 0.9.0
          const rmActive = await captureOutput(() => runCli(['use', '--remove', '0.9.0'], { cwd: sandbox }));
          if (rmActive.code === 0) throw new Error('Expected removing active version to fail');

          // 8. Switch back to 0.8.0 (native re-links) and prune keeping 1
          const sw080 = await captureOutput(() => runCli(['use', '0.8.0', '--json'], { cwd: sandbox }));
          if (sw080.code !== 0) throw new Error(`use 0.8.0 failed: ${sw080.stdout}`);
          if (!JSON.parse(sw080.stdout).nativeLinked) {
            throw new Error('Expected nativeLinked=true when switching back to 0.8.0');
          }

          const pruneRes = await captureOutput(() => runCli(['use', '--prune', '--keep', '1', '--json'], { cwd: sandbox }));
          if (pruneRes.code !== 0) throw new Error(`prune failed: ${pruneRes.stdout}`);
          const pruneJson = JSON.parse(pruneRes.stdout);
          if (!pruneJson.removed.includes('0.6.0') || !pruneJson.removed.includes('0.9.0')) {
            throw new Error(`Expected 0.6.0 and 0.9.0 pruned, got: ${pruneRes.stdout}`);
          }
          if (!fs.existsSync(path.join(tlHome, 'versions', '0.8.0'))) {
            throw new Error('Active version 0.8.0 must survive prune');
          }
        } finally {
          for (const [k, v] of Object.entries(savedEnv)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
          }
          await new Promise<void>(resolve => server.close(() => resolve()));
        }
      },
    },
    {
      name: 'cli: upgrade confirmation prompt & interactive version selector (-i, older releases, raw TTY)',
      fn: async () => {
        const sandbox = path.join(tmpDir, 'upgrade-interactive');
        const tlHome = path.join(sandbox, 'home');
        const binDir = path.join(sandbox, 'bin');
        const fixtureDir = path.join(sandbox, 'fixtures');
        fs.mkdirSync(fixtureDir, { recursive: true });

        const makeMockTarGz = (ver: string): { bytes: Buffer; sha256: string } => {
          const stage = path.join(fixtureDir, `stage-${ver}`);
          const folder = `typelang-${ver}-linux`;
          const root = path.join(stage, folder);
          fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
          fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
          fs.writeFileSync(path.join(root, 'lib', 'typelang.cjs'), `console.log('${ver}');\n`, 'utf8');
          const launcher = `#!/usr/bin/env sh\nnode "$(dirname "$0")/../lib/typelang.cjs" "$@"\n`;
          fs.writeFileSync(path.join(root, 'bin', 'typelang'), launcher, { mode: 0o755 });
          fs.writeFileSync(path.join(root, 'bin', 'tlc'), launcher, { mode: 0o755 });
          const outTar = path.join(fixtureDir, `${folder}.tar.gz`);
          execFileSync('tar', ['-czf', outTar, '-C', stage, folder]);
          const bytes = fs.readFileSync(outTar);
          const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
          return { bytes, sha256 };
        };

        const pkg070 = makeMockTarGz('0.7.0');
        const pkg080 = makeMockTarGz('0.8.0');
        const pkg090 = makeMockTarGz('0.9.0');

        let baseUrl = '';
        const server = http.createServer((req, res) => {
          const urlPath = (req.url || '').split('?')[0];
          if (urlPath === '/api/repos/Duroktar/TypelangHome/releases') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify([
              {
                tag_name: 'v0.9.0',
                published_at: '2026-12-20T00:00:00Z',
                body: 'Latest 0.9.0 with interactive CLI improvements',
                assets: [{ name: 'typelang-0.9.0-linux.tar.gz', browser_download_url: `${baseUrl}/dl/0.9.0`, size: pkg090.bytes.length, digest: `sha256:${pkg090.sha256}` }],
              },
              {
                tag_name: 'v0.8.0',
                published_at: '2026-12-10T00:00:00Z',
                body: 'Release 0.8.0 notes',
                assets: [{ name: 'typelang-0.8.0-linux.tar.gz', browser_download_url: `${baseUrl}/dl/0.8.0`, size: pkg080.bytes.length, digest: `sha256:${pkg080.sha256}` }],
              },
              {
                tag_name: 'v0.7.0',
                published_at: '2026-11-01T00:00:00Z',
                body: 'Legacy 0.7.0 release',
                assets: [{ name: 'typelang-0.7.0-linux.tar.gz', browser_download_url: `${baseUrl}/dl/0.7.0`, size: pkg070.bytes.length, digest: `sha256:${pkg070.sha256}` }],
              },
            ]));
            return;
          }
          if (urlPath === '/dl/0.9.0') { res.writeHead(200); res.end(pkg090.bytes); return; }
          if (urlPath === '/dl/0.8.0') { res.writeHead(200); res.end(pkg080.bytes); return; }
          if (urlPath === '/dl/0.7.0') { res.writeHead(200); res.end(pkg070.bytes); return; }
          res.writeHead(404);
          res.end('not found');
        });

        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const addr = server.address() as any;
        baseUrl = `http://127.0.0.1:${addr.port}`;

        const savedEnv = {
          TYPELANG_HOME: process.env.TYPELANG_HOME,
          TYPELANG_BIN_DIR: process.env.TYPELANG_BIN_DIR,
          TYPELANG_RELEASE_API_BASE: process.env.TYPELANG_RELEASE_API_BASE,
          TYPELANG_RAW_BASE: process.env.TYPELANG_RAW_BASE,
        };
        process.env.TYPELANG_HOME = tlHome;
        process.env.TYPELANG_BIN_DIR = binDir;
        process.env.TYPELANG_RELEASE_API_BASE = `${baseUrl}/api`;
        process.env.TYPELANG_RAW_BASE = `${baseUrl}/raw`;

        const collectOut = () => {
          const out = new PassThrough();
          let text = '';
          out.on('data', chunk => { text += chunk.toString('utf8'); });
          return { out, getText: () => text };
        };

        try {
          // Seed a local-only older 0.6.0 install so catalog shows both remote AND local versions
          const local060Dir = path.join(tlHome, 'versions', '0.6.0');
          fs.mkdirSync(path.join(local060Dir, 'bin'), { recursive: true });
          fs.mkdirSync(path.join(local060Dir, 'lib'), { recursive: true });
          fs.writeFileSync(path.join(local060Dir, 'lib', 'typelang.cjs'), `console.log('0.6.0');\n`, 'utf8');
          fs.writeFileSync(path.join(local060Dir, 'bin', 'typelang'), '#!/usr/bin/env sh\nexit 0\n', { mode: 0o755 });
          fs.writeFileSync(
            path.join(local060Dir, 'install-manifest.json'),
            JSON.stringify({ version: '0.6.0', installedAt: '2026-10-01T00:00:00Z', source: 'local', artifacts: ['cli'], digests: {} }),
            'utf8'
          );

          // 1. Declining confirmation prompt leaves versions/ untouched
          const inDecline = new PassThrough();
          const outDecline = collectOut();
          inDecline.end('n\n');
          const declineCode = await runCli(['upgrade', '0.9.0'], {
            cwd: sandbox,
            stdin: inDecline,
            stdout: outDecline.out,
          });
          if (declineCode !== 0) throw new Error(`Expected cancelled upgrade to exit 0, got ${declineCode}`);
          if (!/Proceed with (?:installation|downgrade) to TypeLang v0\.9\.0\?/.test(outDecline.getText())) {
            throw new Error(`Expected confirmation prompt, got:\n${outDecline.getText()}`);
          }
          if (fs.existsSync(path.join(tlHome, 'versions', '0.9.0'))) {
            throw new Error('Cancelled upgrade must NOT install 0.9.0');
          }

          // 2. Accepting confirmation prompt installs 0.9.0
          const inAccept = new PassThrough();
          const outAccept = collectOut();
          inAccept.end('y\n');
          const acceptCode = await runCli(['upgrade', '0.9.0'], {
            cwd: sandbox,
            stdin: inAccept,
            stdout: outAccept.out,
          });
          if (acceptCode !== 0 || !fs.existsSync(path.join(tlHome, 'versions', '0.9.0'))) {
            throw new Error(`Confirmed upgrade failed:\n${outAccept.getText()}`);
          }

          // 3. `-i` numbered fallback lists ALL versions (including older 0.7.0 & local-only 0.6.0) and lets user pick older 0.7.0
          const inPick070 = new PassThrough();
          const outPick070 = collectOut();
          // Items ordered newest-first: [1] 0.9.0, [2] 0.8.0, [3] 0.7.0, [4] 0.6.0 -> pick 3, confirm downgrade 'y'
          inPick070.end('3\ny\n');
          const pick070Code = await runCli(['upgrade', '-i'], {
            cwd: sandbox,
            stdin: inPick070,
            stdout: outPick070.out,
          });
          const pick070Text = outPick070.getText();
          if (pick070Code !== 0 || !fs.existsSync(path.join(tlHome, 'versions', '0.7.0'))) {
            throw new Error(`Interactive pick of older 0.7.0 failed (code=${pick070Code}):\n${pick070Text}`);
          }
          if (!pick070Text.includes('v0.9.0') || !pick070Text.includes('v0.7.0') || !pick070Text.includes('v0.6.0')) {
            throw new Error(`Expected all remote + local versions listed in picker:\n${pick070Text}`);
          }

          // 4. Raw TTY arrow-key navigation in `-i`: move down once from 0.9.0 -> 0.8.0, press Enter, confirm 'y'
          const rawIn = new PassThrough() as PassThrough & { isTTY?: boolean; isRaw?: boolean; setRawMode?: (m: boolean) => void };
          rawIn.isTTY = true;
          rawIn.isRaw = false;
          rawIn.setRawMode = (mode: boolean) => { rawIn.isRaw = mode; };
          const rawOutStream = new PassThrough() as PassThrough & { isTTY?: boolean };
          rawOutStream.isTTY = true;
          let rawOutText = '';
          rawOutStream.on('data', c => { rawOutText += c.toString('utf8'); });

          const rawPromise = runCli(['upgrade', '-i'], {
            cwd: sandbox,
            stdin: rawIn,
            stdout: rawOutStream,
          });
          // Wait briefly for picker to enter raw mode, send Down arrow, Enter, then confirmation 'y\n'
          await new Promise(r => setTimeout(r, 40));
          rawIn.write('\x1b[B');
          await new Promise(r => setTimeout(r, 20));
          rawIn.write('\r');
          await new Promise(r => setTimeout(r, 30));
          rawIn.end('y\n');

          const rawCode = await rawPromise;
          if (rawCode !== 0 || !fs.existsSync(path.join(tlHome, 'versions', '0.8.0'))) {
            throw new Error(`Raw TTY interactive pick of 0.8.0 failed (code=${rawCode}):\n${rawOutText}`);
          }
        } finally {
          for (const [k, v] of Object.entries(savedEnv)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
          }
          await new Promise<void>(resolve => server.close(() => resolve()));
        }
      },
    },
    {
      name: 'cli: project version update, compatibility checks & --explain diagnostics',
      fn: async () => {
        const proj = path.join(tmpDir, 'upgrade-project-compat');
        fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
        fs.writeFileSync(
          path.join(proj, 'typelang.toml'),
          `name = "compat-demo"\nversion = "0.1.0"\ntypelang = "0.8.0"\nentry = "src/main.tl"\n`,
          'utf8'
        );
        // Intentional conflicting .typelang-version + type error + missing lockfile dep
        fs.writeFileSync(path.join(proj, '.typelang-version'), '0.2.0\n', 'utf8');
        fs.writeFileSync(
          path.join(proj, 'src', 'main.tl'),
          `let x: number = "not a number"\nprintln(x)\n`,
          'utf8'
        );

        // 1. Direct `--explain TLU001` reference works cleanly
        const explainOut = new PassThrough();
        let explainText = '';
        explainOut.on('data', c => { explainText += c.toString('utf8'); });
        const explainCode = await runCli(['upgrade', '--explain', 'TLU001'], {
          cwd: proj,
          stdout: explainOut,
        });
        if (explainCode !== 0 || !explainText.includes('TLU001') || !explainText.includes('--sync-pins')) {
          throw new Error(`Expected TLU001 reference explanation, got (code=${explainCode}):\n${explainText}`);
        }

        // 2. `--project --check --explain` or `--check --explain` JSON reports pin conflict + compile diagnostic
        const mockServer = http.createServer((req, res) => {
          const urlPath = (req.url || '').split('?')[0];
          if (urlPath === '/api/repos/Duroktar/TypelangHome/releases') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify([
              {
                tag_name: `v${TYPELANG_VERSION}`,
                published_at: '2026-12-25T00:00:00Z',
                body: '- Added interactive upgrade diagnostics\n- Improved Raylib/ImGui support',
                assets: [
                  { name: `typelang-${TYPELANG_VERSION}-linux.tar.gz`, browser_download_url: 'http://127.0.0.1/noop.tar.gz', size: 1024 },
                ],
              },
            ]));
            return;
          }
          res.writeHead(404);
          res.end('none');
        });
        await new Promise<void>(resolve => mockServer.listen(0, '127.0.0.1', resolve));
        const port = (mockServer.address() as any).port;
        const prevApi = process.env.TYPELANG_RELEASE_API_BASE;
        process.env.TYPELANG_RELEASE_API_BASE = `http://127.0.0.1:${port}/api`;

        try {
          const checkOut = new PassThrough();
          let checkJsonRaw = '';
          checkOut.on('data', c => { checkJsonRaw += c.toString('utf8'); });
          const checkCode = await runCli(['upgrade', '--check', '--json'], {
            cwd: proj,
            stdout: checkOut,
          });
          if (checkCode !== 0) throw new Error(`upgrade --check --json failed (${checkCode})`);
          const parsedCheck = JSON.parse(checkJsonRaw);
          const codes = (parsedCheck.project?.issues || []).map((i: any) => i.code);
          if (!codes.includes('TLU001') || !codes.includes('TLU011')) {
            throw new Error(`Expected TLU001 and TLU011 in project issues, got: ${JSON.stringify(codes)}`);
          }

          // Human-readable `--explain` output contains Why / Details / Steps
          const checkHumanOut = new PassThrough();
          let checkHumanText = '';
          checkHumanOut.on('data', c => { checkHumanText += c.toString('utf8'); });
          await runCli(['upgrade', '--check', '--explain'], {
            cwd: proj,
            stdout: checkHumanOut,
          });
          if (!checkHumanText.includes('Why:') || !checkHumanText.includes('TLU011')) {
            throw new Error(`Expected detailed --explain sections, got:\n${checkHumanText}`);
          }

          // 3. Fix source file and run `upgrade <TYPELANG_VERSION> --project --sync-pins --yes --json`
          fs.writeFileSync(path.join(proj, 'src', 'main.tl'), `let x: number = 42\nprintln(to_string(x))\n`, 'utf8');
          const projUpOut = new PassThrough();
          let projUpJsonRaw = '';
          projUpOut.on('data', c => { projUpJsonRaw += c.toString('utf8'); });
          const projUpCode = await runCli(
            ['upgrade', TYPELANG_VERSION, '--project', '--sync-pins', '--yes', '--json'],
            { cwd: proj, stdout: projUpOut }
          );
          if (projUpCode !== 0) {
            throw new Error(`upgrade --project failed (${projUpCode}):\n${projUpJsonRaw}`);
          }
          const projUpJson = JSON.parse(projUpJsonRaw);
          if (!projUpJson.pinUpdate?.resolvedConflict || projUpJson.pinUpdate.version !== TYPELANG_VERSION) {
            throw new Error(`Expected conflict resolved & pinned to ${TYPELANG_VERSION}, got:\n${projUpJsonRaw}`);
          }
          const updatedToml = parseManifestText(fs.readFileSync(path.join(proj, 'typelang.toml'), 'utf8'), 'toml');
          const updatedDot = fs.readFileSync(path.join(proj, '.typelang-version'), 'utf8').trim();
          if (updatedToml.typelang !== TYPELANG_VERSION || updatedDot !== TYPELANG_VERSION) {
            throw new Error(`Expected both pins synced to ${TYPELANG_VERSION}, got toml=${updatedToml.typelang}, dot=${updatedDot}`);
          }
        } finally {
          if (prevApi === undefined) delete process.env.TYPELANG_RELEASE_API_BASE;
          else process.env.TYPELANG_RELEASE_API_BASE = prevApi;
          await new Promise<void>(resolve => mockServer.close(() => resolve()));
        }
      },
    },
    {
      name: 'cli: project version pinning (dotfile, manifest, comments, mismatch stderr, strict mode)',
      fn: async () => {
        const proj = path.join(tmpDir, 'pin-project');
        fs.mkdirSync(proj, { recursive: true });

        // 1. Comment-preserving TOML & JSONC updaters
        const tomlRaw = `# header comment\nname = "demo"\nversion = "0.1.0"\n\n[dependencies]\n`;
        const tomlUpd = upsertTypeLangVersionInManifestText(tomlRaw, 'toml', 'v0.6.0');
        if (!tomlUpd.includes('# header comment') || !tomlUpd.includes('typelang = "0.6.0"')) {
          throw new Error(`TOML pin insert failed:\n${tomlUpd}`);
        }
        const tomlUpd2 = upsertTypeLangVersionInManifestText(tomlUpd, 'toml', '0.7.0');
        if (!tomlUpd2.includes('typelang = "0.7.0"') || tomlUpd2.includes('0.6.0')) {
          throw new Error(`TOML pin update failed:\n${tomlUpd2}`);
        }

        const jsoncRaw = `// keep me\n{\n  "name": "demo",\n  "version": "0.1.0",\n  "paths": {}\n}\n`;
        const jsoncUpd = upsertTypeLangVersionInManifestText(jsoncRaw, 'jsonc', '0.6.0');
        if (!jsoncUpd.includes('// keep me') || parseManifestText(jsoncUpd, 'jsonc').typelang !== '0.6.0') {
          throw new Error(`JSONC pin insert failed:\n${jsoncUpd}`);
        }

        // 2. `typelang init --yes` stamps current TYPELANG_VERSION
        const initRes = await captureOutput(() => runCli(['init', '--yes', '--name', 'pin-demo'], { cwd: proj }));
        if (initRes.code !== 0) throw new Error(`init failed: ${initRes.stderr}`);
        const initManifest = parseManifestText(fs.readFileSync(path.join(proj, 'typelang.toml'), 'utf8'), 'toml');
        if (initManifest.typelang !== TYPELANG_VERSION) {
          throw new Error(`Expected init to stamp typelang=${TYPELANG_VERSION}, got ${initManifest.typelang}`);
        }

        // 3. Pin mismatch emits warning on stderr while leaving stdout clean
        const updatedToml = upsertTypeLangVersionInManifestText(
          fs.readFileSync(path.join(proj, 'typelang.toml'), 'utf8'),
          'toml',
          '0.1.0'
        );
        fs.writeFileSync(path.join(proj, 'typelang.toml'), updatedToml, 'utf8');
        const checkFile = path.join(proj, 'src', 'greet.tl');
        const warnRun = await captureOutput(() => runCli(['check', checkFile, '--json'], { cwd: proj }));
        if (warnRun.code !== 0) throw new Error(`check should still succeed without strict mode: ${warnRun.stderr}`);
        if (!warnRun.stderr.includes('v0.1.0')) {
          throw new Error(`Expected stderr warning mentioning v0.1.0, got: ${warnRun.stderr}`);
        }
        // Verify stdout stays pure JSON
        JSON.parse(warnRun.stdout);

        // 4. Dotfile takes precedence over manifest and warns about conflict
        fs.writeFileSync(path.join(proj, '.typelang-version'), '# local override\n0.2.0\n', 'utf8');
        const conflictRun = await captureOutput(() => runCli(['check', checkFile], { cwd: proj }));
        if (!conflictRun.stderr.includes('v0.2.0') || !conflictRun.stderr.includes('conflict')) {
          throw new Error(`Expected dotfile precedence + conflict warning, got: ${conflictRun.stderr}`);
        }

        // 5. TYPELANG_STRICT_VERSION=1 fails with exit code 1
        process.env.TYPELANG_STRICT_VERSION = '1';
        try {
          const strictRun = await captureOutput(() => runCli(['check', checkFile], { cwd: proj }));
          if (strictRun.code !== 1) throw new Error(`Expected strict mismatch exit code 1, got ${strictRun.code}`);
        } finally {
          delete process.env.TYPELANG_STRICT_VERSION;
        }

        // 6. TYPELANG_NO_VERSION_WARN=1 suppresses warning
        process.env.TYPELANG_NO_VERSION_WARN = '1';
        try {
          const quietRun = await captureOutput(() => runCli(['check', checkFile], { cwd: proj }));
          if (quietRun.stderr.includes('v0.2.0')) {
            throw new Error(`Expected warning to be suppressed, got: ${quietRun.stderr}`);
          }
        } finally {
          delete process.env.TYPELANG_NO_VERSION_WARN;
        }

        // 7. `use --pin` writes manifest / dotfile cleanly
        const pinOnly = await captureOutput(() => runCli(['use', '--pin', '--manifest', '--json'], { cwd: proj }));
        if (pinOnly.code !== 0) throw new Error(`use --pin --manifest failed: ${pinOnly.stdout} ${pinOnly.stderr}`);
        const reParsed = parseManifestText(fs.readFileSync(path.join(proj, 'typelang.toml'), 'utf8'), 'toml');
        if (!reParsed.typelang) throw new Error('Expected typelang field written to typelang.toml');
      },
    },
    {
      name: 'CLI completions generates valid scripts for bash, zsh, fish, powershell, nushell, and elvish',
      fn: async () => {
        const pinnedDir = path.join(tmpDir, 'completions_pinned');
        fs.mkdirSync(pinnedDir, { recursive: true });
        fs.writeFileSync(path.join(pinnedDir, '.typelang-version'), '0.1.0\n', 'utf-8');

        const captureStdout = async (args: string[]) => {
          const chunks: string[] = [];
          const errChunks: string[] = [];
          const origWrite = process.stdout.write.bind(process.stdout);
          const origErrWrite = process.stderr.write.bind(process.stderr);
          const origLog = console.log;
          const origErr = console.error;
          let code = 0;
          process.stdout.write = ((chunk: any) => {
            chunks.push(String(chunk));
            return true;
          }) as typeof process.stdout.write;
          process.stderr.write = ((chunk: any) => {
            errChunks.push(String(chunk));
            return true;
          }) as typeof process.stderr.write;
          console.log = (...a: any[]) => chunks.push(a.map(String).join(' ') + '\n');
          console.error = (...a: any[]) => errChunks.push(a.map(String).join(' ') + '\n');
          try {
            code = await runCli(args, { cwd: pinnedDir });
          } finally {
            process.stdout.write = origWrite;
            process.stderr.write = origErrWrite;
            console.log = origLog;
            console.error = origErr;
          }
          return { code, stdout: chunks.join(''), stderr: errChunks.join('') };
        };

        // No-args prints supported shells & setup hints
        const listRes = await captureStdout(['completions']);
        if (listRes.code !== 0 || !listRes.stdout.includes('zsh') || !listRes.stdout.includes('fish')) {
          throw new Error(`Expected completions overview, got (${listRes.code}): ${listRes.stdout}`);
        }

        // Unsupported shell returns exit code 1
        const badRes = await captureStdout(['completions', 'tcsh']);
        if (badRes.code !== 1 || !badRes.stderr.includes('Unsupported shell')) {
          throw new Error(`Expected unsupported shell error, got (${badRes.code}): ${badRes.stderr}`);
        }

        const shellChecks: Array<[string, string[]]> = [
          ['bash', ['complete -F _typelang_completions typelang', 'complete -F _typelang_completions tlc', 'upgrade', 'Path', 'Base64']],
          ['zsh', ['#compdef typelang tlc', 'compdef _typelang typelang tlc', 'upgrade', 'Path', 'Base64']],
          ['fish', ['for __tl_bin in typelang tlc', '__fish_use_subcommand', 'upgrade', 'Path', 'Base64']],
          ['powershell', ['Register-ArgumentCompleter', "'typelang', 'tlc'", 'upgrade', 'Path', 'Base64']],
          ['pwsh', ['Register-ArgumentCompleter', "'typelang', 'tlc'"]],
          ['nushell', ['export extern "typelang"', 'export extern "tlc"', 'upgrade', 'Path', 'Base64']],
          ['nu', ['export extern "typelang"', 'export extern "tlc"']],
          ['elvish', ['edit:completion:arg-completer[typelang]', 'edit:completion:arg-completer[tlc]', 'upgrade', 'Path', 'Base64']],
        ];

        for (const [shell, markers] of shellChecks) {
          const res = await captureStdout(['completion', shell]);
          if (res.code !== 0) {
            throw new Error(`completions ${shell} exited ${res.code}: ${res.stderr}`);
          }
          if (res.stderr.trim().length > 0) {
            throw new Error(`Expected clean stderr for completions ${shell} even in pinned dir, got: ${res.stderr}`);
          }
          for (const marker of markers) {
            if (!res.stdout.includes(marker)) {
              throw new Error(`completions ${shell} output missing expected marker: ${marker}`);
            }
          }
          if (shell === 'bash') {
            const bashFile = path.join(tmpDir, 'typelang.bash');
            fs.writeFileSync(bashFile, res.stdout, 'utf-8');
            execFileSync('bash', ['-n', bashFile], { stdio: 'pipe' });
          }
        }
      },
    },
    {
      name: 'CLI examples run 56/57/58 and typelang run --headless work with Raylib + ImGui',
      fn: async () => {
        const gfxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-cli-gfx-run-'));
        try {
          for (const exNum of ['56', '57', '58']) {
            const exRes = await captureOutput(() => runCli(['examples', 'run', exNum, '--headless']));
            if (exRes.code !== 0) {
              throw new Error(`examples run ${exNum} --headless failed (${exRes.code}): ${exRes.stderr}\n${exRes.stdout}`);
            }
            if (!exRes.stdout.includes('[Raylib] initWindow(') && !exRes.stdout.includes('[ImGui] init(')) {
              throw new Error(`examples run ${exNum} missing init output:\n${exRes.stdout}`);
            }
          }

          // Write Example 58 snippet (matching user report) and run with both llvm & js engines
          const mainFile = path.join(gfxDir, 'orbit_lab.tl');
          fs.writeFileSync(
            mainFile,
            `import Raylib
import ImGui
import Math

let W = 740
let H = 440
Raylib.initWindow(W, H, "Raylib + ImGui Orbit Lab")
Raylib.setTargetFPS(60)
let mut fpsHistory: number[] = []
let mut angle = 0.0
Raylib.runLoop(fn() {
  angle = angle + Raylib.getFrameTime()
  fpsHistory.push(Raylib.getFPS())
  if (fpsHistory.length > 2) { fpsHistory.splice(0, 1) }
  Raylib.beginDrawing()
  Raylib.drawRectangleGradientV(0, 0, W, H, "#050914", "#0f172a")
  Raylib.drawCircleGradient(200, 200, 48, Raylib.fade("#22d3ee", 0.45), Raylib.BLANK)
  Raylib.drawCircle(200, 200, 10, Raylib.WHITE)
  ImGui.newFrame()
  if (ImGui.begin("Scene Inspector", 18, 18, 250, 380)) {
    ImGui.plotLines("FPS History", fpsHistory, 0, 75, 44)
    ImGui.textDisabled(concat("Hovering UI: ", to_string(ImGui.wantCaptureMouse())))
  }
  ImGui.end()
  ImGui.render()
  Raylib.endDrawing()
})
`,
            'utf8'
          );

          for (const engine of ['llvm', 'js']) {
            const runRes = await captureOutput(() => runCli(['run', mainFile, '--headless', '--engine', engine]));
            if (runRes.code !== 0) {
              throw new Error(`typelang run --engine ${engine} --headless failed (${runRes.code}): ${runRes.stderr}\n${runRes.stdout}`);
            }
            if (!runRes.stdout.includes('[Raylib] initWindow(740, 440, "Raylib + ImGui Orbit Lab")')) {
              throw new Error(`typelang run --engine ${engine} missing expected init output:\n${runRes.stdout}`);
            }
          }
        } finally {
          fs.rmSync(gfxDir, { recursive: true, force: true });
        }
      },
    },
    {
      name: 'CLI build compiles Raylib + ImGui Examples 56/57/58 to native executables and renders frames headlessly',
      fn: async () => {
        const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-cli-gfx-build-'));
        try {
          for (const exNum of ['56', '57', '58']) {
            const catRes = await captureOutput(() => runCli(['examples', 'cat', exNum]));
            if (catRes.code !== 0) {
              throw new Error(`examples cat ${exNum} failed`);
            }
            const cleanSrc = catRes.stdout.replace(/\x1b\[[0-9;]*m/g, '');
            const srcFile = path.join(buildDir, `ex${exNum}.tl`);
            fs.writeFileSync(srcFile, cleanSrc, 'utf8');

            // 1. Verify LLVM IR includes typed declarations for every @Raylib_* / @ImGui_* call
            const llFile = path.join(buildDir, `ex${exNum}.ll`);
            const llRes = await captureOutput(() =>
              runCli(['build', srcFile, '--target', 'llvm', '-o', llFile])
            );
            if (llRes.code !== 0 || !fs.existsSync(llFile)) {
              throw new Error(`build --target llvm for ex${exNum} failed: ${llRes.stderr}`);
            }
            const ir = fs.readFileSync(llFile, 'utf8');
            const callRe = /call\s+[^\s]+\s+@(Raylib_[A-Za-z0-9_]+|ImGui_[A-Za-z0-9_]+)\(/g;
            let m: RegExpExecArray | null;
            const syms = new Set<string>();
            while ((m = callRe.exec(ir)) !== null) syms.add(m[1]);
            for (const s of syms) {
              if (!new RegExp(`declare\\s+[^\\n]*@${s}\\(`).test(ir)) {
                throw new Error(`ex${exNum} LLVM IR missing declare for @${s}`);
              }
            }

            // 2. Build native binary via C11 backend (works with gcc & clang) and render 3 frames headlessly
            const outBin = path.join(buildDir, `ex${exNum}_bin`);
            const natRes = await captureOutput(() =>
              runCli(['build', srcFile, '--target', 'native', '--backend', 'c', '-o', outBin])
            );
            if (natRes.code !== 0 || !fs.existsSync(outBin)) {
              throw new Error(`build --target native --backend c for ex${exNum} failed: ${natRes.stderr}\n${natRes.stdout}`);
            }

            const ppmFile = path.join(buildDir, `ex${exNum}_frame.ppm`);
            const execOut = execFileSync(outBin, [], {
              encoding: 'utf8',
              timeout: 10000,
              env: {
                ...process.env,
                TL_HEADLESS: '1',
                TL_HEADLESS_FRAMES: '3',
                TL_SAVE_FRAME: ppmFile,
              },
            });
            if (!execOut.includes('[Raylib] initWindow(') && !execOut.includes('[ImGui] init(')) {
              throw new Error(`Native binary ex${exNum} produced unexpected stdout: ${execOut}`);
            }
            if (!fs.existsSync(ppmFile)) {
              throw new Error(`Native binary ex${exNum} did not write TL_SAVE_FRAME PPM image`);
            }
            const ppmHeader = fs.readFileSync(ppmFile).subarray(0, 3).toString('ascii');
            if (ppmHeader !== 'P6\n') {
              throw new Error(`Native binary ex${exNum} wrote invalid PPM header: ${JSON.stringify(ppmHeader)}`);
            }
          }
        } finally {
          fs.rmSync(buildDir, { recursive: true, force: true });
        }
      },
    },
  ];

  const selected = filterLower
    ? tests.filter(t => t.name.toLowerCase().includes(filterLower))
    : tests;

  let passed = 0;
  let failed = 0;
  const errors: string[] = [];

  try {
    for (const tc of selected) {
      try {
        await tc.fn();
        passed++;
        if (verbose) {
          console.log(`  ✓ ${tc.name}`);
        }
      } catch (err: any) {
        failed++;
        errors.push(`${tc.name}: ${err?.message || String(err)}`);
      }
    }
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }

  return {
    total: selected.length,
    passed,
    failed,
    durationMs: Math.round(performance.now() - start),
    errors,
  };
}

if (process.argv[1]?.endsWith('test_cli.ts')) {
  const verbose = !process.argv.includes('--quiet');
  const filter = process.argv.find(a => a.startsWith('--filter='))?.slice(9);

  if (verbose) {
    console.log('🚀 Running TypeLang CLI Comprehensive Test Suite...\n');
  }

  runCliTests({ verbose, filter })
    .then(res => {
      if (res.failed > 0) {
        console.error(`❌ ${res.failed}/${res.total} CLI tests failed:`);
        res.errors.forEach(e => console.error(`  - ${e}`));
        process.exit(1);
      }
      console.log(`\n🎉 All ${res.passed}/${res.total} CLI tests passed successfully (${res.durationMs}ms)!\n`);
      process.exit(0);
    })
    .catch(err => {
      console.error('Fatal CLI test suite error:', err);
      process.exit(1);
    });
}
