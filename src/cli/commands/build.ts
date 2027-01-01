// ============================================================================
// TypeLang CLI - Command: build
// ============================================================================

import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawnSync } from 'child_process';
import chalk from 'chalk';
import { Command, CommandContext } from '../types';
import { Lexer } from '../../lang/lexer';
import { Parser } from '../../lang/parser';
import { Program } from '../../lang/ast';
import { CoreLowerer } from '../../lang/core_lower';
import { coreToString } from '../../lang/core';
import { CoreLLVMCodeGen, LLVMTargetProfile } from '../../lang/core_codegen_llvm';
import { CoreCCodeGen } from '../../lang/core_codegen_c';
import { JSCodeGenerator } from '../../lang/codegen_js';
import { generateWasmJsLoader } from '../../lang/wasm_loader';
import { icons, formatTime } from '../terminal';
import { resolveCliEntry, compileCliProject, printWorkspaceDiagnostics } from '../project';

function splitListFlag(val: string | boolean | number | undefined): string[] {
  if (typeof val !== 'string' || !val.trim()) return [];
  return val
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}

function findRuntimeFile(fileName: string): string {
  const candidates = [
    path.resolve(process.cwd(), 'runtime', fileName),
    path.resolve(path.dirname(process.argv[1] || ''), '..', 'runtime', fileName),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}

function findDefaultRuntimePath(): string {
  return findRuntimeFile('tl_llvm_runtime.c');
}

function findLlvmCompiler(explicitCc?: string): string | null {
  const localClang = path.join(os.homedir(), '.local', 'bin', 'clang');
  const candidates = explicitCc
    ? [explicitCc]
    : ['clang', localClang, '/usr/bin/clang', '/usr/local/bin/clang', '/opt/homebrew/bin/clang'];
  for (const cmd of candidates) {
    try {
      const res = spawnSync(cmd, ['--version'], { encoding: 'utf8', timeout: 3000 });
      if (res.status === 0) return cmd;
    } catch {
      // keep probing
    }
  }
  return null;
}

function findWasiSysroot(): string | null {
  const candidates = [
    process.env.WASI_SYSROOT,
    path.join(os.homedir(), '.local', 'wasi-sdk', 'share', 'wasi-sysroot'),
    '/opt/wasi-sdk/share/wasi-sysroot',
  ].filter((p): p is string => Boolean(p && p.trim()));
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  return null;
}

function findWasiClang(): string | null {
  const candidates = [
    process.env.WASI_CLANG,
    path.join(os.homedir(), '.local', 'wasi-sdk', 'bin', 'clang'),
    '/opt/wasi-sdk/bin/clang',
    'wasm32-wasip1-clang',
    'wasm32-wasi-clang',
  ].filter((p): p is string => Boolean(p && p.trim()));
  for (const cmd of candidates) {
    try {
      const res = spawnSync(cmd, ['--version'], { encoding: 'utf8', timeout: 3000 });
      if (res.status === 0) return cmd;
    } catch {
      // keep probing
    }
  }
  return null;
}

function findCCompiler(explicitCc?: string): string | null {
  const candidates = explicitCc
    ? [explicitCc]
    : ['gcc', 'clang', 'cc', '/usr/bin/gcc', '/usr/bin/clang', '/usr/local/bin/gcc', '/opt/homebrew/bin/clang'];
  for (const cmd of candidates) {
    try {
      const res = spawnSync(cmd, ['--version'], { encoding: 'utf8', timeout: 3000 });
      if (res.status === 0) return cmd;
    } catch {
      // keep probing
    }
  }
  return null;
}

export const buildCommand: Command = {
  name: 'build',
  aliases: ['compile', 'b'],
  description: 'Compile TypeLang source code or projects to native binary (clang+LLVM), WebAssembly (WASI / JS-hosted), C11, LLVM IR, Core IR, Node.js, or JavaScript',
  usage: 'typelang build [file.tl] [options]',
  examples: [
    'typelang build -o main.ll',
    'typelang build main.tl --target native -o ./app',
    'typelang build main.tl --target wasm -o app.wasm',
    'typelang build main.tl --target wasm-wasi --emit-ir -o app.wasm',
    'typelang build main.tl --target wasm-js --emit-ir -o app.wasm',
    'typelang build main.tl --target native --backend c -o ./app',
    'typelang build main.tl --target c -o main.c',
    'typelang build main.tl --target core',
    'typelang build main.tl --target node -o main.mjs',
    'typelang build main.tl --target js -o main.js',
    'typelang build main.tl --emit-core'
  ],
  options: [
    {
      name: 'target',
      short: 't',
      type: 'string',
      default: 'llvm',
      choices: ['llvm', 'c', 'native', 'wasm', 'wasm-wasi', 'wasm-js', 'core', 'js', 'node'],
      description: 'Compilation target backend (llvm, c, native, wasm, wasm-wasi, wasm-js, core, js, node)'
    },
    {
      name: 'backend',
      type: 'string',
      default: 'llvm',
      choices: ['auto', 'llvm', 'c'],
      description: 'Native codegen backend for --target native (defaults to clang+LLVM; pass --backend c explicitly for C11)'
    },
    {
      name: 'wasm-runtime',
      type: 'string',
      choices: ['wasi', 'js'],
      description: 'WebAssembly runtime profile when using --target wasm or --target llvm (wasi or js)'
    },
    {
      name: 'emit-loader',
      type: 'boolean',
      description: 'Emit companion .mjs JS host loader alongside wasm-js output'
    },
    {
      name: 'output',
      short: 'o',
      type: 'string',
      description: 'Output file path (defaults to stdout if not specified)'
    },
    {
      name: 'cc',
      type: 'string',
      description: 'C/LLVM compiler driver for native/wasm targets (defaults to clang for llvm/wasm, gcc for explicit --backend c)'
    },
    {
      name: 'runtime',
      type: 'string',
      description: 'Path to tl_llvm_runtime.c (or tl_wasm_freestanding.c for wasm-js)'
    },
    {
      name: 'c-file',
      type: 'string',
      description: 'Extra C source file(s) to compile and link (comma-separated)'
    },
    {
      name: 'link-lib',
      short: 'l',
      type: 'string',
      description: 'Extra library name(s) to link with -l<name> (comma-separated)'
    },
    {
      name: 'emit-ir',
      type: 'boolean',
      description: 'Keep generated .ll LLVM IR file alongside native/wasm output'
    },
    {
      name: 'emit-c',
      type: 'boolean',
      description: 'Keep generated .c C11 file alongside native output'
    },
    {
      name: 'emit-core',
      type: 'boolean',
      description: 'Emit intermediate Core IR alongside output'
    },
    {
      name: 'emit-tokens',
      type: 'boolean',
      description: 'Print token stream and exit'
    },
    {
      name: 'no-check',
      type: 'boolean',
      description: 'Skip type checking phase'
    },
    {
      name: 'no-cache',
      type: 'boolean',
      description: 'Skip updating the incremental disk cache'
    }
  ],
  async execute(ctx: CommandContext): Promise<number> {
    const fileArg = ctx.args[0];
    const target = String(ctx.flags.target || 'llvm').toLowerCase();
    const outputPath = ctx.flags.output ? String(ctx.flags.output) : undefined;
    const emitCore = Boolean(ctx.flags['emit-core']);
    const emitIr = Boolean(ctx.flags['emit-ir']);
    const emitC = Boolean(ctx.flags['emit-c']);
    const emitLoader = Boolean(ctx.flags['emit-loader']);
    const wasmRuntime = String(ctx.flags['wasm-runtime'] || 'wasi').toLowerCase();
    const backend = String(ctx.flags.backend || 'llvm').toLowerCase();
    const emitTokens = Boolean(ctx.flags['emit-tokens']);
    const noCheck = Boolean(ctx.flags['no-check']);
    const noCache = Boolean(ctx.flags['no-cache']);

    const startTime = performance.now();

    try {
      const resolved = resolveCliEntry(ctx.cwd, fileArg);
      const filename = path.relative(ctx.cwd, resolved.entryPath) || path.basename(resolved.entryPath);
      const sourceCode = fs.readFileSync(resolved.entryPath, 'utf8');

      if (emitTokens) {
        const tokens = new Lexer(sourceCode).tokenize();
        console.log(JSON.stringify(tokens, null, 2));
        return 0;
      }

      let ast: Program;
      if (noCheck) {
        const tokens = new Lexer(sourceCode).tokenize();
        ast = new Parser(tokens).parseProgram();
      } else {
        const proj = compileCliProject(ctx.cwd, fileArg, { useCache: !noCache });
        const errors = proj.diagnostics.filter(d => d.severity === 'error');
        if (errors.length > 0 || !proj.linkedProgram) {
          if (proj.diagnostics.length > 0) {
            printWorkspaceDiagnostics(proj.diagnostics, proj.host, ctx.cwd, proj.entryPath);
          }
          console.error(chalk.red(`\n${icons.error} Compilation aborted due to type errors.`));
          return 1;
        }
        ast = proj.linkedProgram;
      }

      let generatedCode = '';

      switch (target) {
        case 'core': {
          const lowerer = new CoreLowerer();
          const coreProgram = lowerer.lower(ast);
          generatedCode = coreToString(coreProgram);
          break;
        }

        case 'llvm': {
          const lowerer = new CoreLowerer();
          const coreProgram = lowerer.lower(ast);
          if (emitCore) {
            console.log(chalk.cyan('--- Core IR ---'));
            console.log(coreToString(coreProgram));
            console.log(chalk.cyan('---------------\n'));
          }
          const irProfile: LLVMTargetProfile =
            ctx.flags['wasm-runtime'] === 'js'
              ? 'wasm-js'
              : ctx.flags['wasm-runtime'] === 'wasi'
              ? 'wasm-wasi'
              : 'native';
          const codegen = new CoreLLVMCodeGen();
          generatedCode = codegen.generate(coreProgram, { target: irProfile });
          break;
        }

        case 'wasm':
        case 'wasm-wasi':
        case 'wasm-js': {
          const effectiveProfile: 'wasm-wasi' | 'wasm-js' =
            target === 'wasm-js' || (target === 'wasm' && wasmRuntime === 'js')
              ? 'wasm-js'
              : 'wasm-wasi';
          const triple = effectiveProfile === 'wasm-wasi' ? 'wasm32-wasip1' : 'wasm32-unknown-unknown';
          const lowerer = new CoreLowerer();
          const coreProgram = lowerer.lower(ast);
          if (emitCore) {
            console.log(chalk.cyan('--- Core IR ---'));
            console.log(coreToString(coreProgram));
            console.log(chalk.cyan('---------------\n'));
          }

          const baseOut = path.resolve(
            ctx.cwd,
            outputPath || `${path.basename(resolved.entryPath, path.extname(resolved.entryPath))}.wasm`
          );
          fs.mkdirSync(path.dirname(baseOut), { recursive: true });
          const irOnlyOut = baseOut.endsWith('.ll');
          const irOutPath = irOnlyOut
            ? baseOut
            : baseOut.endsWith('.wasm')
            ? baseOut.slice(0, -5) + '.ll'
            : `${baseOut}.ll`;
          const loaderOutPath = irOnlyOut
            ? baseOut.slice(0, -3) + '.mjs'
            : baseOut.endsWith('.wasm')
            ? baseOut.slice(0, -5) + '.mjs'
            : `${baseOut}.mjs`;

          const runtimePath = ctx.flags.runtime
            ? path.resolve(ctx.cwd, String(ctx.flags.runtime))
            : effectiveProfile === 'wasm-js'
            ? findRuntimeFile('tl_wasm_freestanding.c')
            : findDefaultRuntimePath();

          const llvmIr = new CoreLLVMCodeGen().generate(coreProgram, { target: effectiveProfile });
          const keepIr = emitIr || irOnlyOut;
          const tmpDir = keepIr ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-wasm-'));
          const irPath = keepIr ? irOutPath : path.join(tmpDir!, 'program.ll');
          fs.writeFileSync(irPath, llvmIr, 'utf8');

          const explicitCc = typeof ctx.flags.cc === 'string' && ctx.flags.cc.trim() ? ctx.flags.cc.trim() : undefined;
          const clangCc = explicitCc
            ? findLlvmCompiler(explicitCc)
            : effectiveProfile === 'wasm-wasi'
            ? findWasiClang() || findLlvmCompiler()
            : findLlvmCompiler();
          const wasiSysroot = effectiveProfile === 'wasm-wasi' ? findWasiSysroot() : null;
          const extraCFiles = splitListFlag(ctx.flags['c-file']).map(f => path.resolve(ctx.cwd, f));
          const linkLibs = splitListFlag(ctx.flags['link-lib']);

          const clangArgs =
            effectiveProfile === 'wasm-js'
              ? [
                  `--target=${triple}`,
                  '-O2',
                  '-ffreestanding',
                  '-nostdlib',
                  '-Wno-override-module',
                  '-Wl,--no-entry',
                  '-Wl,--export-all',
                  '-Wl,--allow-undefined',
                  irPath,
                  runtimePath,
                  ...extraCFiles,
                  '-o',
                  baseOut,
                ]
              : [
                  `--target=${triple}`,
                  ...(wasiSysroot && (!clangCc || !clangCc.includes('wasi-sdk')) ? [`--sysroot=${wasiSysroot}`] : []),
                  '-O2',
                  '-Wno-override-module',
                  irPath,
                  runtimePath,
                  ...extraCFiles,
                  '-lm',
                  ...linkLibs.map(l => `-l${l}`),
                  '-o',
                  baseOut,
                ];

          if (effectiveProfile === 'wasm-js' || emitLoader) {
            fs.writeFileSync(loaderOutPath, generateWasmJsLoader(path.basename(baseOut.endsWith('.ll') ? baseOut.slice(0, -3) + '.wasm' : baseOut)), 'utf8');
          }

          if (irOnlyOut) {
            const elapsed = formatTime(performance.now() - startTime);
            console.log(
              chalk.green(`${icons.success} Emitted WebAssembly LLVM IR `) +
              chalk.bold(filename) +
              chalk.gray(' ➜ ') +
              chalk.bold.cyan(path.relative(ctx.cwd, irOutPath) || irOutPath) +
              chalk.dim(` [target: ${effectiveProfile}, triple: ${triple}, ${elapsed}]`)
            );
            if (effectiveProfile === 'wasm-js' || emitLoader) {
              console.log(chalk.dim(`  JS loader: ${path.relative(ctx.cwd, loaderOutPath) || loaderOutPath}`));
            }
            return 0;
          }

          if (!clangCc) {
            if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
            const printableCmd = ['clang', ...clangArgs.map(a => (a === irPath ? (emitIr ? path.relative(ctx.cwd, irOutPath) : '<program.ll>') : a))].join(' ');
            console.error(
              chalk.red(
                `${icons.error} Clang/LLVM toolchain not found (${explicitCc || 'clang'}). Cannot emit ${path.basename(baseOut)} for ${triple}.\n` +
                `  Install Clang + lld (and WASI sysroot for wasm-wasi), then run:\n  ${printableCmd}` +
                (emitIr ? `\n  Emitted LLVM IR to ${path.relative(ctx.cwd, irOutPath)}.` : '\n  Tip: pass --emit-ir to keep the .ll file.')
              )
            );
            return 1;
          }

          const ccRes = spawnSync(clangCc, clangArgs, { encoding: 'utf8' });
          if (tmpDir) {
            try {
              fs.rmSync(tmpDir, { recursive: true, force: true });
            } catch {}
          }
          if (ccRes.status !== 0) {
            console.error(chalk.red(`${icons.error} WebAssembly link failed (${clangCc} --target=${triple}):`));
            if (ccRes.stderr) console.error(ccRes.stderr);
            return 1;
          }

          const elapsed = formatTime(performance.now() - startTime);
          console.log(
            chalk.green(`${icons.success} Built WebAssembly module `) +
            chalk.bold(filename) +
            chalk.gray(' ➜ ') +
            chalk.bold.cyan(path.relative(ctx.cwd, baseOut) || baseOut) +
            chalk.dim(` [target: ${effectiveProfile}, triple: ${triple}, cc: ${path.basename(clangCc)}, ${elapsed}]`)
          );
          if (emitIr) {
            console.log(chalk.dim(`  LLVM IR: ${path.relative(ctx.cwd, irOutPath) || irOutPath}`));
          }
          if (effectiveProfile === 'wasm-js' || emitLoader) {
            console.log(chalk.dim(`  JS loader: ${path.relative(ctx.cwd, loaderOutPath) || loaderOutPath}`));
          }
          return 0;
        }

        case 'c': {
          const lowerer = new CoreLowerer();
          const coreProgram = lowerer.lower(ast);
          if (emitCore) {
            console.log(chalk.cyan('--- Core IR ---'));
            console.log(coreToString(coreProgram));
            console.log(chalk.cyan('---------------\n'));
          }
          generatedCode = new CoreCCodeGen().generate(coreProgram);
          break;
        }

        case 'native': {
          const lowerer = new CoreLowerer();
          const coreProgram = lowerer.lower(ast);
          if (emitCore) {
            console.log(chalk.cyan('--- Core IR ---'));
            console.log(coreToString(coreProgram));
            console.log(chalk.cyan('---------------\n'));
          }
          const outBin = path.resolve(
            ctx.cwd,
            outputPath || path.basename(resolved.entryPath, path.extname(resolved.entryPath))
          );
          fs.mkdirSync(path.dirname(outBin), { recursive: true });

          const runtimePath = ctx.flags.runtime
            ? path.resolve(ctx.cwd, String(ctx.flags.runtime))
            : findDefaultRuntimePath();
          if (!fs.existsSync(runtimePath)) {
            console.error(chalk.red(`${icons.error} Native runtime not found: ${runtimePath}`));
            return 1;
          }

          const explicitCc = typeof ctx.flags.cc === 'string' && ctx.flags.cc.trim() ? ctx.flags.cc.trim() : undefined;
          const clangCc = backend === 'c' ? null : findLlvmCompiler(explicitCc);
          const useCBackend = backend === 'c';

          const extraCFiles = splitListFlag(ctx.flags['c-file']).map(f => path.resolve(ctx.cwd, f));
          const linkLibs = splitListFlag(ctx.flags['link-lib']);

          if (useCBackend) {
            const cCode = new CoreCCodeGen().generate(coreProgram);
            const tmpDir = emitC ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-native-c-'));
            const cPath = emitC ? `${outBin}.c` : path.join(tmpDir!, 'program.c');
            fs.writeFileSync(cPath, cCode, 'utf8');
            if (emitIr) {
              fs.writeFileSync(`${outBin}.ll`, new CoreLLVMCodeGen().generate(coreProgram), 'utf8');
            }

            const cCompiler = findCCompiler(explicitCc);
            if (!cCompiler) {
              if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
              console.error(
                chalk.red(
                  `${icons.error} No native C compiler found (${explicitCc || 'gcc/clang'}). ` +
                  `Install gcc or clang` +
                  (emitC ? `. Emitted C11 source to ${path.relative(ctx.cwd, cPath)}.` : ' or pass --emit-c to keep the .c output.')
                )
              );
              return 1;
            }

            const args = [
              '-std=c11',
              '-O2',
              `-I${path.dirname(runtimePath)}`,
              cPath,
              runtimePath,
              ...extraCFiles,
              '-lm',
              ...(process.platform !== 'win32' && !linkLibs.includes('pthread') ? ['-lpthread'] : []),
              ...(process.platform === 'linux' && !linkLibs.includes('dl') ? ['-ldl'] : []),
              ...linkLibs.map(l => `-l${l}`),
              '-o',
              outBin,
            ];
            const ccRes = spawnSync(cCompiler, args, { encoding: 'utf8' });
            if (tmpDir) {
              try {
                fs.rmSync(tmpDir, { recursive: true, force: true });
              } catch {}
            }
            if (ccRes.status !== 0) {
              console.error(chalk.red(`${icons.error} Native C11 link failed (${cCompiler}):`));
              if (ccRes.stderr) console.error(ccRes.stderr);
              return 1;
            }

            const elapsed = formatTime(performance.now() - startTime);
            console.log(
              chalk.green(`${icons.success} Built native binary `) +
              chalk.bold(filename) +
              chalk.gray(' ➜ ') +
              chalk.bold.cyan(path.relative(ctx.cwd, outBin) || outBin) +
              chalk.dim(` [backend: c, cc: ${path.basename(cCompiler)}, ${elapsed}]`)
            );
            if (emitC) {
              console.log(chalk.dim(`  C11: ${path.relative(ctx.cwd, cPath) || cPath}`));
            }
            if (emitIr) {
              console.log(chalk.dim(`  LLVM IR: ${path.relative(ctx.cwd, `${outBin}.ll`) || `${outBin}.ll`}`));
            }
            return 0;
          }

          const llvmIr = new CoreLLVMCodeGen().generate(coreProgram);
          const tmpDir = emitIr ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-native-'));
          const irPath = emitIr ? `${outBin}.ll` : path.join(tmpDir!, 'program.ll');
          fs.writeFileSync(irPath, llvmIr, 'utf8');

          if (!clangCc) {
            if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
            console.error(
              chalk.red(
                `${icons.error} Native LLVM compiler not found (${explicitCc || 'clang'}). ` +
                `Install LLVM/Clang (e.g. "apt install clang" or "brew install llvm"), use --backend c with gcc` +
                (emitIr ? `. Emitted LLVM IR to ${path.relative(ctx.cwd, irPath)}.` : ' or pass --emit-ir to keep the .ll output.')
              )
            );
            return 1;
          }

          const args = [
            '-O2',
            '-Wno-override-module',
            irPath,
            runtimePath,
            ...extraCFiles,
            '-lm',
            ...(process.platform !== 'win32' && !linkLibs.includes('pthread') ? ['-lpthread'] : []),
            ...(process.platform === 'linux' && !linkLibs.includes('dl') ? ['-ldl'] : []),
            ...linkLibs.map(l => `-l${l}`),
            '-o',
            outBin,
          ];

          const ccRes = spawnSync(clangCc, args, { encoding: 'utf8' });
          if (tmpDir) {
            try {
              fs.rmSync(tmpDir, { recursive: true, force: true });
            } catch {}
          }

          if (ccRes.status !== 0) {
            console.error(chalk.red(`${icons.error} Native link failed (${clangCc}):`));
            if (ccRes.stderr) console.error(ccRes.stderr);
            return 1;
          }

          const elapsed = formatTime(performance.now() - startTime);
          console.log(
            chalk.green(`${icons.success} Built native binary `) +
            chalk.bold(filename) +
            chalk.gray(' ➜ ') +
            chalk.bold.cyan(path.relative(ctx.cwd, outBin) || outBin) +
            chalk.dim(` [backend: llvm, cc: ${path.basename(clangCc)}, ${elapsed}]`)
          );
          if (emitIr) {
            console.log(chalk.dim(`  LLVM IR: ${path.relative(ctx.cwd, irPath) || irPath}`));
          }
          return 0;
        }

        case 'js': {
          const generator = new JSCodeGenerator();
          generatedCode = generator.generate(ast);
          break;
        }

        case 'node': {
          const generator = new JSCodeGenerator();
          generatedCode = generator.generate(ast, { target: 'node', includePrelude: true });
          break;
        }

        default:
          console.error(chalk.red(`${icons.error} Unknown target: "${target}". Valid targets: llvm, c, native, wasm, wasm-wasi, wasm-js, core, js, node`));
          return 1;
      }

      const elapsed = formatTime(performance.now() - startTime);

      if (outputPath) {
        const dest = path.resolve(ctx.cwd, outputPath);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, generatedCode, 'utf8');
        console.log(
          chalk.green(`${icons.success} Compiled `) +
          chalk.bold(filename) +
          chalk.gray(' ➜ ') +
          chalk.bold.cyan(outputPath) +
          chalk.dim(` [target: ${target}, ${elapsed}]`)
        );
      } else {
        process.stdout.write(generatedCode + '\n');
      }

      return 0;
    } catch (err: any) {
      console.error(chalk.red(`${icons.error} Compilation failed: ${err.message || String(err)}`));
      return 1;
    }
  }
};
