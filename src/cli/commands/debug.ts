// ============================================================================
// CLI Command: typelang debug [file-or-project] [--dap] [--stop-on-entry]
// Supports both raw stdio Debug Adapter Protocol (`--dap`) and an interactive
// terminal debugger backed by the shared TypeLang AST debug worker.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { Worker, MessageChannel, type MessagePort } from 'node:worker_threads';
import chalk from 'chalk';
import { Command, CommandContext } from '../types';
import { startDapStdioServer } from '../../dap/server';
import {
  CTRL_WAKE,
  CTRL_PAUSE_REQ,
  CTRL_TERMINATE,
  CTRL_CONFIG_PENDING,
  CTRL_SLOT_COUNT,
  DapWorkerData,
  WorkerCommand,
  WorkerCommandPayload,
  WorkerEventMessage,
} from '../../dap/session';
import { DebugBreakpointRequest, DebugExceptionFilters, normalizeDebugPath } from '../../lang/debugger';
import { findManifestInHost } from '../../lang/manifest';
import { NodeSystemHost } from '../../lang/workspace';

function resolveCliWorkerEntry(): string | URL {
  if (typeof __filename === 'string' && __filename.length > 0) {
    return __filename;
  }
  const arg1 = process.argv[1];
  if (arg1) {
    return pathToFileURL(path.resolve(arg1));
  }
  return pathToFileURL(path.resolve(process.cwd(), 'src', 'cli', 'index.ts'));
}

function showSourceSnippet(filePath: string, line: number): string {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const lines = raw.split(/\r?\n/);
    const start = Math.max(1, line - 1);
    const end = Math.min(lines.length, line + 1);
    const out: string[] = [];
    for (let i = start; i <= end; i++) {
      const marker = i === line ? chalk.cyan('>') : ' ';
      const num = String(i).padStart(4, ' ');
      const text = i === line ? chalk.white(lines[i - 1] ?? '') : chalk.dim(lines[i - 1] ?? '');
      out.push(`${marker} ${num} | ${text}`);
    }
    return out.join('\n');
  } catch {
    return '';
  }
}

async function runInteractiveDebugger(ctx: CommandContext): Promise<number> {
  const host = new NodeSystemHost();
  const targetArg = ctx.args[0];
  let program = '';
  let projectRoot: string | undefined;

  if (targetArg) {
    const resolved = path.resolve(ctx.cwd, targetArg);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      projectRoot = resolved;
      const manifest = findManifestInHost(host, resolved);
      if (manifest?.manifest.entry) {
        program = path.resolve(resolved, manifest.manifest.entry);
      } else {
        program = path.join(resolved, 'src', 'main.tl');
      }
    } else {
      program = resolved;
    }
  } else {
    const manifest = findManifestInHost(host, ctx.cwd);
    if (manifest?.manifest.entry) {
      projectRoot = ctx.cwd;
      program = path.resolve(ctx.cwd, manifest.manifest.entry);
    } else {
      ctx.error(chalk.red('No target file or project manifest found. Usage: typelang debug <file.tl>'));
      return 1;
    }
  }

  if (!fs.existsSync(program)) {
    ctx.error(chalk.red(`File not found: ${program}`));
    return 1;
  }

  const controlBuffer = new SharedArrayBuffer(CTRL_SLOT_COUNT * Int32Array.BYTES_PER_ELEMENT);
  const ctrl = new Int32Array(controlBuffer);
  const { port1, port2 } = new MessageChannel();

  const initialBpSpecs: Map<string, DebugBreakpointRequest[]> = new Map();
  if (typeof ctx.flags.break === 'string' && ctx.flags.break.trim()) {
    const parts = ctx.flags.break.split(':');
    const lineNum = Number(parts[parts.length - 1]);
    const bpFile = parts.length > 1 ? path.resolve(ctx.cwd, parts.slice(0, -1).join(':')) : program;
    if (!Number.isNaN(lineNum) && lineNum > 0) {
      initialBpSpecs.set(normalizeDebugPath(bpFile), [{ line: lineNum }]);
    }
  }

  const exceptionFilters: DebugExceptionFilters = { all: false, uncaught: true };
  const stopOnEntry = ctx.flags['stop-on-entry'] !== undefined ? Boolean(ctx.flags['stop-on-entry']) : true;

  const workerData: DapWorkerData = {
    __tlDapWorker: true,
    config: {
      program,
      projectRoot,
      cwd: ctx.cwd,
      stopOnEntry,
      noCheck: Boolean(ctx.flags['no-check']),
      initialBreakpoints: Array.from(initialBpSpecs.entries()).map(([file, breakpoints]) => ({
        file,
        breakpoints,
      })),
      initialExceptionFilters: exceptionFilters,
    },
    controlBuffer,
    cmdPort: port2,
  };

  const entry = resolveCliWorkerEntry();
  const isTs = String(entry).endsWith('.ts');
  const worker = new Worker(entry, {
    workerData,
    transferList: [port2],
    execArgv: isTs ? ['--import', 'tsx'] : undefined,
  });

  let cmdSeq = 1;
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  let paused = false;
  let currentFile = normalizeDebugPath(program);
  let activeFrameId = 0;

  const sendCmd = <T = any>(cmd: WorkerCommandPayload): Promise<T> => {
    const id = cmdSeq++;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      (port1 as MessagePort).postMessage({ ...cmd, id } as WorkerCommand);
      if (paused) {
        Atomics.store(ctrl, CTRL_WAKE, 1);
        Atomics.notify(ctrl, CTRL_WAKE);
      } else if (cmd.kind === 'setBreakpoints' || cmd.kind === 'setExceptionBreakpoints') {
        Atomics.store(ctrl, CTRL_CONFIG_PENDING, 1);
      } else if (cmd.kind === 'terminate') {
        Atomics.store(ctrl, CTRL_TERMINATE, 1);
        Atomics.store(ctrl, CTRL_WAKE, 1);
        Atomics.notify(ctrl, CTRL_WAKE);
      }
    });
  };

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: chalk.cyan('tl-dbg> '),
  });

  ctx.log(chalk.bold.cyan('TypeLang Interactive Debugger'));
  ctx.log(chalk.dim('Commands: break <line> | cond <line> <expr> | c | n | s | o | bt | locals | p <expr> | catch <all|uncaught|off> | q\n'));

  const exitPromise = new Promise<number>(resolve => {
    worker.on('message', async (msg: WorkerEventMessage) => {
      switch (msg.type) {
        case 'output': {
          const prefix = msg.category === 'stderr' ? chalk.red('[stderr] ') : '';
          process.stdout.write(prefix + msg.output);
          break;
        }
        case 'stopped': {
          paused = true;
          try {
            const frames = await sendCmd<any[]>({ kind: 'stackTrace' });
            const top = frames[0];
            if (top) {
              currentFile = top.file;
              activeFrameId = top.id;
              ctx.log(
                `\n${chalk.yellow('●')} ${msg.description || msg.reason} at ${chalk.bold(`${path.relative(ctx.cwd, top.file) || top.file}:${top.line}`)} (${top.name})`
              );
              const snippet = showSourceSnippet(top.file, top.line);
              if (snippet) ctx.log(snippet);
            }
            if (msg.text) {
              ctx.log(chalk.red(`  ${msg.text}`));
            }
          } catch {}
          rl.prompt();
          break;
        }
        case 'continued': {
          paused = false;
          break;
        }
        case 'reply': {
          const p = pending.get(msg.id);
          if (!p) return;
          pending.delete(msg.id);
          if (msg.ok) p.resolve(msg.data);
          else p.reject(new Error(msg.error || 'Command failed.'));
          break;
        }
        case 'terminated': {
          paused = false;
          for (const p of pending.values()) p.reject(new Error('Session terminated.'));
          pending.clear();
          rl.close();
          try {
            port1.close();
          } catch {}
          void worker.terminate().catch(() => {});
          ctx.log(chalk.dim(`\nDebug session exited (code ${msg.exitCode}).`));
          resolve(msg.exitCode);
          break;
        }
      }
    });

    worker.on('error', err => {
      ctx.error(chalk.red(`Debugger worker error: ${err.message}`));
      rl.close();
      resolve(1);
    });
  });

  rl.on('line', async lineRaw => {
    const line = lineRaw.trim();
    if (!line) {
      if (paused) rl.prompt();
      return;
    }
    const [cmd, ...rest] = line.split(/\s+/);
    const argStr = rest.join(' ');

    try {
      switch (cmd) {
        case 'c':
        case 'continue':
          if (paused) await sendCmd({ kind: 'resume', mode: 'continue' });
          break;
        case 'n':
        case 'next':
          if (paused) await sendCmd({ kind: 'resume', mode: 'next' });
          break;
        case 's':
        case 'step':
          if (paused) await sendCmd({ kind: 'resume', mode: 'stepIn' });
          break;
        case 'o':
        case 'out':
          if (paused) await sendCmd({ kind: 'resume', mode: 'stepOut' });
          break;
        case 'pause':
          Atomics.store(ctrl, CTRL_PAUSE_REQ, 1);
          break;
        case 'b':
        case 'break': {
          if (!argStr) {
            ctx.log('Usage: break [file:]<line>');
            break;
          }
          const colonIdx = argStr.lastIndexOf(':');
          const bpFile = colonIdx >= 0 ? normalizeDebugPath(path.resolve(ctx.cwd, argStr.slice(0, colonIdx))) : currentFile;
          const bpLine = Number(colonIdx >= 0 ? argStr.slice(colonIdx + 1) : argStr);
          if (!Number.isInteger(bpLine) || bpLine < 1) {
            ctx.log(chalk.red('Invalid line number.'));
            break;
          }
          const existing = initialBpSpecs.get(bpFile) || [];
          const nextList = [...existing.filter(x => x.line !== bpLine), { line: bpLine }];
          initialBpSpecs.set(bpFile, nextList);
          const verified = await sendCmd<any[]>({ kind: 'setBreakpoints', file: bpFile, breakpoints: nextList });
          const match = verified.find(v => v.line === bpLine || v.requestedLine === bpLine);
          ctx.log(
            match?.verified
              ? chalk.green(`Breakpoint set at ${path.relative(ctx.cwd, bpFile)}:${match.line}`)
              : chalk.yellow(match?.message || 'Breakpoint unverified.')
          );
          break;
        }
        case 'cond': {
          const firstSpace = argStr.indexOf(' ');
          if (firstSpace < 0) {
            ctx.log('Usage: cond <line> <expression>');
            break;
          }
          const bpLine = Number(argStr.slice(0, firstSpace));
          const condition = argStr.slice(firstSpace + 1).trim();
          const existing = initialBpSpecs.get(currentFile) || [];
          const nextList = [...existing.filter(x => x.line !== bpLine), { line: bpLine, condition }];
          initialBpSpecs.set(currentFile, nextList);
          const verified = await sendCmd<any[]>({ kind: 'setBreakpoints', file: currentFile, breakpoints: nextList });
          const match = verified.find(v => v.line === bpLine || v.requestedLine === bpLine);
          ctx.log(
            match?.verified
              ? chalk.green(`Conditional breakpoint at line ${match.line}: ${condition}`)
              : chalk.yellow(match?.message || 'Invalid conditional breakpoint.')
          );
          break;
        }
        case 'cb':
        case 'clear':
          initialBpSpecs.clear();
          await sendCmd({ kind: 'setBreakpoints', file: currentFile, breakpoints: [] });
          ctx.log('Cleared breakpoints.');
          break;
        case 'bt':
        case 'stack': {
          const frames = await sendCmd<any[]>({ kind: 'stackTrace' });
          frames.forEach((f, idx) => {
            ctx.log(`  #${idx} ${chalk.bold(f.name)} — ${path.relative(ctx.cwd, f.file) || f.file}:${f.line}`);
          });
          break;
        }
        case 'l':
        case 'locals': {
          const scopes = await sendCmd<any[]>({ kind: 'scopes', frameId: activeFrameId });
          for (const scope of scopes) {
            ctx.log(chalk.cyan(`${scope.name}:`));
            const vars = await sendCmd<any[]>({ kind: 'variables', variablesReference: scope.variablesReference });
            if (vars.length === 0) ctx.log(chalk.dim('  (empty)'));
            for (const v of vars) {
              ctx.log(`  ${v.name} = ${chalk.yellow(v.value)} ${chalk.dim(`(${v.type})`)}`);
            }
          }
          break;
        }
        case 'p':
        case 'print': {
          if (!argStr) {
            ctx.log('Usage: print <expression>');
            break;
          }
          const res = await sendCmd<{ result: string; type: string; error?: string }>({
            kind: 'evaluate',
            expression: argStr,
            frameId: activeFrameId,
          });
          if (res.error) ctx.log(chalk.red(res.error));
          else ctx.log(`${chalk.yellow(res.result)} ${chalk.dim(`(${res.type})`)}`);
          break;
        }
        case 'catch': {
          const mode = argStr || 'uncaught';
          const next: DebugExceptionFilters =
            mode === 'all'
              ? { all: true, uncaught: true }
              : mode === 'off'
              ? { all: false, uncaught: false }
              : { all: false, uncaught: true };
          await sendCmd({ kind: 'setExceptionBreakpoints', filters: next });
          ctx.log(`Exception breaks: ${mode}`);
          break;
        }
        case 'q':
        case 'quit':
        case 'exit':
          if (paused) {
            await sendCmd({ kind: 'terminate' });
          } else {
            Atomics.store(ctrl, CTRL_TERMINATE, 1);
            Atomics.store(ctrl, CTRL_WAKE, 1);
            Atomics.notify(ctrl, CTRL_WAKE);
          }
          return;
        case 'help':
        case 'h':
          ctx.log('Commands: break [file:]<line>, cond <line> <expr>, clear, c, n, s, o, bt, locals, p <expr>, catch <all|uncaught|off>, q');
          break;
        default:
          ctx.log(chalk.dim(`Unknown command "${cmd}". Type "help" for commands.`));
      }
    } catch (err: any) {
      ctx.log(chalk.red(err?.message || String(err)));
    }

    if (paused) rl.prompt();
  });

  return exitPromise;
}

export const debugCommand: Command = {
  name: 'debug',
  description: 'Debug a TypeLang file/project interactively or as a stdio DAP server.',
  usage: 'typelang debug [file-or-dir] [--dap] [--stop-on-entry] [--break <line>]',
  options: [
    { name: 'dap', type: 'boolean', description: 'Run Debug Adapter Protocol (DAP) server over stdio.' },
    { name: 'stop-on-entry', type: 'boolean', description: 'Pause on the first executable statement.' },
    { name: 'break', short: 'b', type: 'string', description: 'Initial breakpoint (e.g. 10 or src/main.tl:10).' },
    { name: 'no-check', type: 'boolean', description: 'Skip static type checking before launching.' },
  ],
  async execute(ctx: CommandContext): Promise<number> {
    if (ctx.flags.dap) {
      const server = startDapStdioServer(resolveCliWorkerEntry());
      await new Promise<void>(resolve => {
        process.stdin.on('end', () => {
          server.dispose();
          resolve();
        });
        process.stdin.on('close', () => {
          server.dispose();
          resolve();
        });
      });
      return 0;
    }

    return runInteractiveDebugger(ctx);
  },
};
