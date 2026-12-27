// ============================================================================
// TypeLang CLI - Command: watch (reusable watcher for check & run)
// ============================================================================

import fs from 'fs';
import path from 'path';
import chalk from 'chalk';
import { Command, CommandContext } from '../types';
import { icons } from '../terminal';

export interface WatchProjectOptions {
  watchDir: string;
  debounceMs?: number;
  signal?: AbortSignal;
  label: string;
  onTrigger: (changedRelPath: string | null) => Promise<number | void>;
  onReady?: () => void;
}

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  '.cache',
  'vendor',
  '.typelang',
]);

const WATCHED_EXTENSIONS = new Set(['.tl', '.typelang', '.toml', '.jsonc', '.lock']);

function shouldTriggerForFile(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/');
  const parts = normalized.split('/');
  for (const part of parts) {
    if (IGNORED_DIRS.has(part)) return false;
  }
  const base = parts[parts.length - 1] || '';
  if (base.startsWith('.')) return false;
  const ext = path.extname(base).toLowerCase();
  return WATCHED_EXTENSIONS.has(ext);
}

function collectWatchDirs(rootDir: string): string[] {
  const dirs: string[] = [];
  const walk = (dir: string) => {
    dirs.push(dir);
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
      walk(path.join(dir, entry.name));
    }
  };
  walk(rootDir);
  return dirs;
}

function formatClock(): string {
  const now = new Date();
  return now.toTimeString().slice(0, 8);
}

/**
 * Watches a TypeLang project directory for source/manifest changes and re-runs
 * `onTrigger` with debouncing until `signal` aborts or SIGINT/SIGTERM arrives.
 */
export async function watchProjectLoop(options: WatchProjectOptions): Promise<number> {
  const rootDir = path.resolve(options.watchDir);
  const debounceMs = Math.max(40, options.debounceMs ?? 160);

  let isRunning = false;
  let pendingFile: string | null = null;
  let hasPending = false;
  let debounceTimer: NodeJS.Timeout | null = null;
  const watchers: fs.FSWatcher[] = [];
  let closed = false;

  let resolveExit!: (code: number) => void;
  const exitPromise = new Promise<number>(resolve => {
    resolveExit = resolve;
  });

  const cleanup = (code = 0) => {
    if (closed) return;
    closed = true;
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    for (const w of watchers) {
      try {
        w.close();
      } catch {
        // Watcher handle may already be closed during teardown
      }
    }
    watchers.length = 0;
    process.off('SIGINT', onSig);
    process.off('SIGTERM', onSig);
    if (options.signal) {
      options.signal.removeEventListener('abort', onAbort);
    }
    resolveExit(code);
  };

  const onSig = () => {
    console.log(chalk.dim('\nStopped watching.'));
    cleanup(0);
  };
  const onAbort = () => cleanup(0);

  process.on('SIGINT', onSig);
  process.on('SIGTERM', onSig);
  if (options.signal) {
    if (options.signal.aborted) {
      cleanup(0);
      return exitPromise;
    }
    options.signal.addEventListener('abort', onAbort, { once: true });
  }

  const runOnce = async (changedRel: string | null) => {
    if (closed) return;
    if (isRunning) {
      hasPending = true;
      pendingFile = changedRel;
      return;
    }
    isRunning = true;
    try {
      if (changedRel !== null) {
        console.log(chalk.dim(`\n[${formatClock()}] File changed: ${changedRel} — re-running ${options.label}...`));
      }
      await options.onTrigger(changedRel);
    } catch (err: any) {
      console.error(chalk.red(`${icons.error} Watch execution error: ${err?.message || String(err)}`));
    } finally {
      isRunning = false;
      if (hasPending && !closed) {
        const nextFile = pendingFile;
        hasPending = false;
        pendingFile = null;
        void runOnce(nextFile);
      }
    }
  };

  const scheduleTrigger = (changedRel: string) => {
    if (closed) return;
    pendingFile = changedRel;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      const target = pendingFile;
      pendingFile = null;
      void runOnce(target);
    }, debounceMs);
  };

  // Run immediately once on start
  console.log(chalk.cyan(`Watching ${rootDir} for changes (${options.label}). Press Ctrl+C to stop.\n`));
  await runOnce(null);

  // Register per-directory watchers (portable across Linux/macOS/Windows)
  const watchedSet = new Set<string>();
  const registerDirWatcher = (dir: string) => {
    if (watchedSet.has(dir) || closed) return;
    watchedSet.add(dir);
    try {
      const watcher = fs.watch(dir, (_event, filename) => {
        if (closed || !filename) return;
        const nameStr = filename.toString();
        const abs = path.join(dir, nameStr);
        const rel = path.relative(rootDir, abs);
        try {
          if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
            if (!IGNORED_DIRS.has(nameStr) && !nameStr.startsWith('.')) {
              registerDirWatcher(abs);
            }
            return;
          }
        } catch {
          // Deleted file — still trigger check if relevant extension
        }
        if (shouldTriggerForFile(rel)) {
          scheduleTrigger(rel);
        }
      });
      watcher.on('error', () => {
        // Ignore transient OS watch errors (e.g. removed subdirectory)
      });
      watchers.push(watcher);
    } catch {
      // Directory may have vanished during watch setup
    }
  };

  for (const dir of collectWatchDirs(rootDir)) {
    registerDirWatcher(dir);
  }

  options.onReady?.();
  return exitPromise;
}

export const watchCommand: Command = {
  name: 'watch',
  aliases: ['w'],
  description: 'Watch TypeLang project files and automatically re-run check or run on changes',
  usage: 'typelang watch [check|run] [file.tl] [options]',
  examples: [
    'typelang watch',
    'typelang watch check',
    'typelang watch run --engine llvm',
    'typelang watch run src/main.tl --time'
  ],
  options: [
    {
      name: 'strict',
      short: 's',
      type: 'boolean',
      description: 'Treat warnings as errors (check mode)'
    },
    {
      name: 'engine',
      type: 'string',
      default: 'llvm',
      choices: ['llvm', 'js'],
      description: 'Execution engine when watching run'
    },
    {
      name: 'time',
      type: 'boolean',
      description: 'Print compilation and execution timings'
    },
    {
      name: 'no-cache',
      type: 'boolean',
      description: 'Skip updating the incremental disk cache'
    }
  ],
  async execute(ctx: CommandContext): Promise<number> {
    const first = (ctx.args[0] || 'check').toLowerCase();
    const isModeArg = first === 'check' || first === 'run' || first === 'c' || first === 'r';
    const mode: 'check' | 'run' = first === 'run' || first === 'r' ? 'run' : 'check';
    const fileArg = isModeArg ? ctx.args[1] : ctx.args[0];

    const { executeCheckWithWorkspace } = await import('./check');
    const { executeRunWithWorkspace } = await import('./run');
    const { NodeSystemHost, ProjectWorkspace } = await import('../../lang/workspace');
    const persistentWorkspace = new ProjectWorkspace(new NodeSystemHost());

    return watchProjectLoop({
      watchDir: ctx.cwd,
      label: mode === 'run' ? 'run' : 'check',
      onTrigger: async (changedRelPath) => {
        const subCtx: CommandContext = {
          ...ctx,
          args: fileArg ? [fileArg] : [],
          flags: { ...ctx.flags, watch: false, w: false },
        };
        return mode === 'run'
          ? executeRunWithWorkspace(subCtx, persistentWorkspace, changedRelPath)
          : executeCheckWithWorkspace(subCtx, persistentWorkspace, changedRelPath);
      },
    });
  },
};
