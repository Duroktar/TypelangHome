// ============================================================================
// TypeLang DAP Worker Execution & Shared Session Logic
// Runs inside a Node Worker Thread so synchronous TypeLang execution pauses
// cleanly with Atomics.wait while serving live stack, scope, variable, and
// expression evaluation requests.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { parentPort, receiveMessageOnPort, type MessagePort } from 'node:worker_threads';
import { NodeSystemHost, ProjectWorkspace } from '../lang/workspace';
import { compileAndBundleWorkspace } from '../lang/bundler';
import { findManifestInHost } from '../lang/manifest';
import { Evaluator, createInitialRuntimeEnv } from '../lang/evaluator';
import {
  DebugSessionController,
  DebugBreakpointRequest,
  DebugExceptionFilters,
  DebugStepMode,
  normalizeDebugPath,
} from '../lang/debugger';
import { formatAriadneDiagnostic } from '../lang/diagnostics';

export const CTRL_WAKE = 0;
export const CTRL_PAUSE_REQ = 1;
export const CTRL_TERMINATE = 2;
export const CTRL_CONFIG_PENDING = 3;
export const CTRL_SLOT_COUNT = 4;

export class DebugTerminatedSignal {}

export interface DapLaunchConfig {
  program: string;
  projectRoot?: string;
  cwd?: string;
  stopOnEntry?: boolean;
  noCheck?: boolean;
  args?: string[];
  allowUnsafeEval?: boolean;
  initialBreakpoints?: Array<{ file: string; breakpoints: DebugBreakpointRequest[] }>;
  initialExceptionFilters?: Partial<DebugExceptionFilters>;
}

export interface DapWorkerData {
  __tlDapWorker: true;
  config: DapLaunchConfig;
  controlBuffer: SharedArrayBuffer;
  cmdPort: MessagePort;
}

export type WorkerCommandPayload =
  | { kind: 'setBreakpoints'; file: string; breakpoints: DebugBreakpointRequest[] }
  | { kind: 'setExceptionBreakpoints'; filters: Partial<DebugExceptionFilters> }
  | { kind: 'resume'; mode: DebugStepMode }
  | { kind: 'stackTrace' }
  | { kind: 'scopes'; frameId: number }
  | { kind: 'variables'; variablesReference: number }
  | { kind: 'evaluate'; expression: string; frameId?: number }
  | { kind: 'terminate' };

export type WorkerCommand = WorkerCommandPayload & { id: number };

export type WorkerEventMessage =
  | { type: 'ready'; entryFile: string; executableFiles: string[]; verifiedBreakpoints: Array<{ file: string; breakpoints: any[] }> }
  | { type: 'output'; category: 'stdout' | 'stderr' | 'console'; output: string }
  | { type: 'stopped'; reason: string; description?: string; text?: string; exceptionText?: string }
  | { type: 'continued' }
  | { type: 'reply'; id: number; ok: boolean; data?: any; error?: string }
  | { type: 'terminated'; exitCode: number; error?: string };

function resolveProjectAndEntry(config: DapLaunchConfig): { projectRoot: string; entryFile: string } {
  const host = new NodeSystemHost();
  const baseCwd = path.resolve(config.cwd || process.cwd());
  const absProgram = config.program
    ? path.resolve(baseCwd, config.program)
    : '';

  if (config.projectRoot) {
    const absRoot = path.resolve(baseCwd, config.projectRoot);
    if (absProgram && fs.existsSync(absProgram) && fs.statSync(absProgram).isFile()) {
      return { projectRoot: absRoot, entryFile: absProgram };
    }
    const manifest = findManifestInHost(host, absRoot);
    if (manifest?.manifest.entry) {
      return { projectRoot: absRoot, entryFile: path.resolve(absRoot, manifest.manifest.entry) };
    }
    return { projectRoot: absRoot, entryFile: absProgram || path.join(absRoot, 'src', 'main.tl') };
  }

  if (absProgram && fs.existsSync(absProgram)) {
    const stat = fs.statSync(absProgram);
    if (stat.isDirectory()) {
      const manifest = findManifestInHost(host, absProgram);
      if (manifest?.manifest.entry) {
        return { projectRoot: absProgram, entryFile: path.resolve(absProgram, manifest.manifest.entry) };
      }
      return { projectRoot: absProgram, entryFile: path.join(absProgram, 'src', 'main.tl') };
    }
    return { projectRoot: path.dirname(absProgram), entryFile: absProgram };
  }

  const manifest = findManifestInHost(host, baseCwd);
  if (manifest?.manifest.entry) {
    return { projectRoot: baseCwd, entryFile: path.resolve(baseCwd, manifest.manifest.entry) };
  }
  throw new Error(`Could not resolve TypeLang entry file${absProgram ? `: ${absProgram}` : '.'}`);
}

export function runDapWorker(data: DapWorkerData): void {
  const port = parentPort!;
  const ctrl = new Int32Array(data.controlBuffer);
  const cmdPort = data.cmdPort;
  const post = (msg: WorkerEventMessage) => port.postMessage(msg);

  let controller: DebugSessionController | null = null;

  const drainConfigCommands = () => {
    if (!controller) return;
    while (true) {
      const wrapped = receiveMessageOnPort(cmdPort);
      if (!wrapped) break;
      const cmd = wrapped.message as WorkerCommand;
      if (cmd.kind === 'setBreakpoints') {
        const verified = controller.setBreakpoints(cmd.file, cmd.breakpoints);
        post({ type: 'reply', id: cmd.id, ok: true, data: verified });
      } else if (cmd.kind === 'setExceptionBreakpoints') {
        controller.setExceptionFilters(cmd.filters);
        post({ type: 'reply', id: cmd.id, ok: true, data: true });
      } else if (cmd.kind === 'terminate') {
        Atomics.store(ctrl, CTRL_TERMINATE, 1);
        post({ type: 'reply', id: cmd.id, ok: true, data: true });
      } else {
        post({ type: 'reply', id: cmd.id, ok: false, error: 'Program is not paused.' });
      }
    }
    Atomics.store(ctrl, CTRL_CONFIG_PENDING, 0);
  };

  try {
    const { entryFile } = resolveProjectAndEntry(data.config);
    if (!fs.existsSync(entryFile)) {
      post({
        type: 'output',
        category: 'stderr',
        output: `Entry file not found: ${entryFile}\n`,
      });
      post({ type: 'terminated', exitCode: 1, error: `Entry file not found: ${entryFile}` });
      return;
    }

    const host = new NodeSystemHost();
    const workspace = new ProjectWorkspace(host);
    const bundled = compileAndBundleWorkspace(workspace, entryFile);

    const errors = bundled.diagnostics.filter(d => d.severity === 'error');
    if (errors.length > 0 && !data.config.noCheck) {
      for (const diag of errors) {
        const diagFile = diag.file || entryFile;
        const src = host.readFile(diagFile) || '';
        try {
          post({
            type: 'output',
            category: 'stderr',
            output: formatAriadneDiagnostic(diag, src, diagFile).ariadneReportPlain + '\n',
          });
        } catch {
          post({
            type: 'output',
            category: 'stderr',
            output: `${diagFile}:${diag.line}:${diag.col} error: ${diag.message}\n`,
          });
        }
      }
      post({ type: 'terminated', exitCode: 1, error: 'Compilation failed.' });
      return;
    }

    if (!bundled.linkedProgram) {
      post({ type: 'output', category: 'stderr', output: 'Failed to link TypeLang program.\n' });
      post({ type: 'terminated', exitCode: 1, error: 'Failed to link TypeLang program.' });
      return;
    }

    const stdout: string[] = [];
    const rootEnv = createInitialRuntimeEnv(stdout, {
      allowUnsafeEval: Boolean(data.config.allowUnsafeEval),
    });

    const evaluator = new Evaluator({
      allowUnsafeEval: Boolean(data.config.allowUnsafeEval),
    });

    const onPause = (pauseCtx: { reason: string; description?: string; text?: string; exceptionText?: string }) => {
      if (!controller) return;
      Atomics.store(ctrl, CTRL_PAUSE_REQ, 0);
      Atomics.store(ctrl, CTRL_WAKE, 0);
      post({
        type: 'stopped',
        reason: pauseCtx.reason,
        description: pauseCtx.description,
        text: pauseCtx.text,
        exceptionText: pauseCtx.exceptionText,
      });

      while (true) {
        // Drain all queued commands before blocking
        while (true) {
          const wrapped = receiveMessageOnPort(cmdPort);
          if (!wrapped) break;
          const cmd = wrapped.message as WorkerCommand;
          switch (cmd.kind) {
            case 'setBreakpoints': {
              const verified = controller.setBreakpoints(cmd.file, cmd.breakpoints);
              post({ type: 'reply', id: cmd.id, ok: true, data: verified });
              break;
            }
            case 'setExceptionBreakpoints': {
              controller.setExceptionFilters(cmd.filters);
              post({ type: 'reply', id: cmd.id, ok: true, data: true });
              break;
            }
            case 'stackTrace': {
              post({ type: 'reply', id: cmd.id, ok: true, data: controller.getStackTrace() });
              break;
            }
            case 'scopes': {
              post({ type: 'reply', id: cmd.id, ok: true, data: controller.getScopes(cmd.frameId) });
              break;
            }
            case 'variables': {
              post({ type: 'reply', id: cmd.id, ok: true, data: controller.getVariables(cmd.variablesReference) });
              break;
            }
            case 'evaluate': {
              post({ type: 'reply', id: cmd.id, ok: true, data: controller.evaluate(cmd.expression, cmd.frameId) });
              break;
            }
            case 'resume': {
              controller.setStepMode(cmd.mode);
              post({ type: 'reply', id: cmd.id, ok: true, data: true });
              post({ type: 'continued' });
              Atomics.store(ctrl, CTRL_CONFIG_PENDING, 0);
              Atomics.store(ctrl, CTRL_WAKE, 0);
              return;
            }
            case 'terminate': {
              Atomics.store(ctrl, CTRL_TERMINATE, 1);
              post({ type: 'reply', id: cmd.id, ok: true, data: true });
              throw new DebugTerminatedSignal();
            }
          }
        }

        if (Atomics.load(ctrl, CTRL_TERMINATE) === 1) {
          throw new DebugTerminatedSignal();
        }
        Atomics.store(ctrl, CTRL_WAKE, 0);
        Atomics.wait(ctrl, CTRL_WAKE, 0, 100);
      }
    };

    controller = new DebugSessionController({
      program: bundled.linkedProgram,
      entryFile: normalizeDebugPath(entryFile),
      evaluator,
      rootEnv,
      stopOnEntry: data.config.stopOnEntry,
      onPause,
      shouldInterrupt: () => {
        if (Atomics.load(ctrl, CTRL_TERMINATE) === 1) {
          throw new DebugTerminatedSignal();
        }
        if (Atomics.load(ctrl, CTRL_CONFIG_PENDING) === 1) {
          drainConfigCommands();
        }
        return Atomics.load(ctrl, CTRL_PAUSE_REQ) === 1;
      },
      onStdout: chunk => {
        post({ type: 'output', category: 'stdout', output: chunk });
      },
    });

    if (data.config.initialExceptionFilters) {
      controller.setExceptionFilters(data.config.initialExceptionFilters);
    }

    const verifiedBreakpoints: Array<{ file: string; breakpoints: any[] }> = [];
    if (data.config.initialBreakpoints) {
      for (const entry of data.config.initialBreakpoints) {
        verifiedBreakpoints.push({
          file: entry.file,
          breakpoints: controller.setBreakpoints(entry.file, entry.breakpoints),
        });
      }
    }

    evaluator.debugHook = controller.createHook();

    post({
      type: 'ready',
      entryFile: normalizeDebugPath(entryFile),
      executableFiles: bundled.records.map(r => normalizeDebugPath(r.filePath)),
      verifiedBreakpoints,
    });

    evaluator.evalProgram(bundled.linkedProgram, rootEnv, stdout);
    post({ type: 'terminated', exitCode: 0 });
  } catch (err: any) {
    if (err instanceof DebugTerminatedSignal) {
      post({ type: 'terminated', exitCode: 0 });
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    post({ type: 'output', category: 'stderr', output: `${msg}\n` });
    post({ type: 'terminated', exitCode: 1, error: msg });
  }
}
