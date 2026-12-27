// ============================================================================
// TypeLang Debug Adapter Protocol (DAP) Server
// Supports VS Code Run & Debug (stdio) and `typelang debug --dap`.
// Self-spawns the isolated debuggee worker from the same entry script so it
// works cleanly both under tsx and when bundled into a single CJS/ESM file.
// ============================================================================

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isMainThread, parentPort, workerData, Worker, MessageChannel, type MessagePort } from 'node:worker_threads';
import {
  DapRequest,
  DapResponse,
  DapEvent,
  DapStreamReader,
  encodeDapMessage,
} from './protocol';
import {
  CTRL_WAKE,
  CTRL_PAUSE_REQ,
  CTRL_TERMINATE,
  CTRL_CONFIG_PENDING,
  CTRL_SLOT_COUNT,
  DapLaunchConfig,
  DapWorkerData,
  WorkerCommand,
  WorkerCommandPayload,
  WorkerEventMessage,
  runDapWorker,
} from './session';
import {
  DebugBreakpointRequest,
  DebugExceptionFilters,
  DebugVerifiedBreakpoint,
  normalizeDebugPath,
} from '../lang/debugger';

const THREAD_ID = 1;

function resolveWorkerEntry(): string | URL {
  // In bundled CJS (dist/dap.cjs), __filename points straight to the bundle
  if (typeof __filename === 'string' && __filename.length > 0) {
    return __filename;
  }
  const arg1 = process.argv[1];
  if (arg1) {
    return pathToFileURL(path.resolve(arg1));
  }
  throw new Error('Unable to resolve TypeLang DAP worker entrypoint.');
}

export interface DapSessionHostOptions {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  workerEntry?: string | URL;
}

export class DapDebugAdapterServer {
  private seq = 1;
  private reader: DapStreamReader;
  private worker: Worker | null = null;
  private cmdPort: MessagePort | null = null;
  private ctrl: Int32Array | null = null;
  private nextCmdId = 1;
  private pendingReplies = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

  private queuedBreakpoints = new Map<string, DebugBreakpointRequest[]>();
  private exceptionFilters: DebugExceptionFilters = { all: false, uncaught: true };
  private lastExceptionText: string | undefined;
  private isPaused = false;
  private terminated = false;
  private pendingLaunchConfig: DapLaunchConfig | null = null;
  private configurationDoneReceived = false;

  constructor(private readonly options: DapSessionHostOptions) {
    this.reader = new DapStreamReader(
      options.input,
      req => {
        void this.handleRequest(req);
      },
      err => {
        this.sendEvent('output', {
          category: 'stderr',
          output: `[TypeLang DAP] ${err.message}\n`,
        });
      }
    );
  }

  private sendRaw(msg: DapResponse | DapEvent): void {
    this.options.output.write(encodeDapMessage(msg));
  }

  private sendResponse(req: DapRequest, body?: Record<string, any>, success = true, message?: string): void {
    this.sendRaw({
      seq: this.seq++,
      type: 'response',
      request_seq: req.seq,
      command: req.command,
      success,
      message,
      body,
    });
  }

  private sendEvent(event: string, body?: Record<string, any>): void {
    this.sendRaw({
      seq: this.seq++,
      type: 'event',
      event,
      body,
    });
  }

  private sendWorkerCommand<T = any>(cmd: WorkerCommandPayload): Promise<T> {
    if (!this.cmdPort || !this.ctrl || !this.worker) {
      return Promise.reject(new Error('Debug session is not running.'));
    }
    const id = this.nextCmdId++;
    return new Promise<T>((resolve, reject) => {
      this.pendingReplies.set(id, { resolve, reject });
      this.cmdPort!.postMessage({ ...cmd, id } as WorkerCommand);
      if (this.isPaused) {
        Atomics.store(this.ctrl!, CTRL_WAKE, 1);
        Atomics.notify(this.ctrl!, CTRL_WAKE);
      } else if (cmd.kind === 'setBreakpoints' || cmd.kind === 'setExceptionBreakpoints') {
        Atomics.store(this.ctrl!, CTRL_CONFIG_PENDING, 1);
      } else if (cmd.kind === 'terminate') {
        Atomics.store(this.ctrl!, CTRL_TERMINATE, 1);
        Atomics.store(this.ctrl!, CTRL_WAKE, 1);
        Atomics.notify(this.ctrl!, CTRL_WAKE);
      }
    });
  }

  private cleanupWorker(exitCode = 0): void {
    for (const entry of this.pendingReplies.values()) {
      entry.reject(new Error('Debug session terminated.'));
    }
    this.pendingReplies.clear();
    if (this.cmdPort) {
      try {
        this.cmdPort.close();
      } catch {}
      this.cmdPort = null;
    }
    if (this.worker) {
      const w = this.worker;
      this.worker = null;
      void w.terminate().catch(() => {});
    }
    this.ctrl = null;
    this.isPaused = false;
    if (!this.terminated) {
      this.terminated = true;
      this.sendEvent('terminated');
      this.sendEvent('exited', { exitCode });
    }
  }

  private startWorker(config: DapLaunchConfig): void {
    const controlBuffer = new SharedArrayBuffer(CTRL_SLOT_COUNT * Int32Array.BYTES_PER_ELEMENT);
    const ctrl = new Int32Array(controlBuffer);
    const { port1, port2 } = new MessageChannel();
    this.ctrl = ctrl;
    this.cmdPort = port1;
    this.terminated = false;
    this.isPaused = false;
    this.lastExceptionText = undefined;

    const initialBreakpoints = Array.from(this.queuedBreakpoints.entries()).map(([file, breakpoints]) => ({
      file,
      breakpoints,
    }));

    const workerDataPayload: DapWorkerData = {
      __tlDapWorker: true,
      config: {
        ...config,
        initialBreakpoints,
        initialExceptionFilters: { ...this.exceptionFilters },
      },
      controlBuffer,
      cmdPort: port2,
    };

    const workerEntry = this.options.workerEntry ?? resolveWorkerEntry();
    const isTsSource = String(workerEntry).endsWith('.ts');
    const worker = new Worker(workerEntry, {
      workerData: workerDataPayload,
      transferList: [port2],
      execArgv: isTsSource ? ['--import', 'tsx'] : undefined,
    });
    this.worker = worker;

    worker.on('message', (msg: WorkerEventMessage) => {
      switch (msg.type) {
        case 'ready': {
          for (const group of msg.verifiedBreakpoints) {
            for (const bp of group.breakpoints as DebugVerifiedBreakpoint[]) {
              this.sendEvent('breakpoint', {
                reason: 'changed',
                breakpoint: {
                  id: bp.id,
                  verified: bp.verified,
                  line: bp.line,
                  message: bp.message,
                  source: { path: bp.file },
                },
              });
            }
          }
          break;
        }
        case 'output': {
          this.sendEvent('output', {
            category: msg.category,
            output: msg.output,
          });
          break;
        }
        case 'stopped': {
          this.isPaused = true;
          this.lastExceptionText = msg.exceptionText;
          this.sendEvent('stopped', {
            reason: msg.reason,
            description: msg.description,
            text: msg.text,
            threadId: THREAD_ID,
            allThreadsStopped: true,
          });
          break;
        }
        case 'continued': {
          this.isPaused = false;
          this.lastExceptionText = undefined;
          this.sendEvent('continued', {
            threadId: THREAD_ID,
            allThreadsContinued: true,
          });
          break;
        }
        case 'reply': {
          const pending = this.pendingReplies.get(msg.id);
          if (!pending) return;
          this.pendingReplies.delete(msg.id);
          if (msg.ok) pending.resolve(msg.data);
          else pending.reject(new Error(msg.error || 'Worker request failed.'));
          break;
        }
        case 'terminated': {
          this.cleanupWorker(msg.exitCode);
          break;
        }
      }
    });

    worker.on('error', err => {
      this.sendEvent('output', {
        category: 'stderr',
        output: `[TypeLang Debugger] Worker error: ${err.message}\n`,
      });
      this.cleanupWorker(1);
    });

    worker.on('exit', code => {
      if (!this.terminated) {
        this.cleanupWorker(code || 0);
      }
    });
  }

  private async handleRequest(req: DapRequest): Promise<void> {
    const args = req.arguments || {};

    try {
      switch (req.command) {
        case 'initialize': {
          this.sendResponse(req, {
            supportsConfigurationDoneRequest: true,
            supportsConditionalBreakpoints: true,
            supportsEvaluateForHovers: true,
            supportsTerminateRequest: true,
            supportsExceptionInfoRequest: true,
            exceptionBreakpointFilters: [
              {
                filter: 'all',
                label: 'All Exceptions',
                description: 'Break on every runtime exception thrown in TypeLang code.',
                default: false,
              },
              {
                filter: 'uncaught',
                label: 'Uncaught Exceptions',
                description: 'Break on uncaught runtime errors.',
                default: true,
              },
            ],
          });
          this.sendEvent('initialized');
          break;
        }

        case 'launch': {
          const launchConfig: DapLaunchConfig = {
            program: String(args.program || ''),
            projectRoot: args.projectRoot ? String(args.projectRoot) : undefined,
            cwd: args.cwd ? String(args.cwd) : process.cwd(),
            stopOnEntry: Boolean(args.stopOnEntry),
            noCheck: Boolean(args.noCheck),
            args: Array.isArray(args.args) ? args.args.map(String) : undefined,
            allowUnsafeEval: Boolean(args.allowUnsafeEval),
          };
          this.pendingLaunchConfig = launchConfig;
          this.sendResponse(req);
          if (this.configurationDoneReceived && !this.worker) {
            this.pendingLaunchConfig = null;
            this.startWorker(launchConfig);
          }
          break;
        }

        case 'configurationDone': {
          this.configurationDoneReceived = true;
          this.sendResponse(req);
          if (this.pendingLaunchConfig && !this.worker) {
            const cfg = this.pendingLaunchConfig;
            this.pendingLaunchConfig = null;
            this.startWorker(cfg);
          }
          break;
        }

        case 'setBreakpoints': {
          const rawPath = String(args.source?.path || '');
          const normPath = normalizeDebugPath(rawPath);
          const requested: DebugBreakpointRequest[] = Array.isArray(args.breakpoints)
            ? args.breakpoints.map((bp: any) => ({
                line: Number(bp.line || 1),
                condition: typeof bp.condition === 'string' && bp.condition.trim() ? bp.condition.trim() : undefined,
              }))
            : [];
          this.queuedBreakpoints.set(normPath, requested);

          if (this.worker && !this.terminated) {
            const verified = await this.sendWorkerCommand<DebugVerifiedBreakpoint[]>({
              kind: 'setBreakpoints',
              file: normPath,
              breakpoints: requested,
            });
            this.sendResponse(req, {
              breakpoints: verified.map(bp => ({
                id: bp.id,
                verified: bp.verified,
                line: bp.line,
                message: bp.message,
                source: { path: bp.file },
              })),
            });
          } else {
            this.sendResponse(req, {
              breakpoints: requested.map((bp, idx) => ({
                id: idx + 1,
                verified: true,
                line: bp.line,
              })),
            });
          }
          break;
        }

        case 'setExceptionBreakpoints': {
          const filters: string[] = Array.isArray(args.filters) ? args.filters.map(String) : [];
          this.exceptionFilters = {
            all: filters.includes('all'),
            uncaught: filters.includes('uncaught'),
          };
          if (this.worker && !this.terminated) {
            await this.sendWorkerCommand({
              kind: 'setExceptionBreakpoints',
              filters: this.exceptionFilters,
            });
          }
          this.sendResponse(req, {
            breakpoints: filters.map(() => ({ verified: true })),
          });
          break;
        }

        case 'threads': {
          this.sendResponse(req, {
            threads: [{ id: THREAD_ID, name: 'TypeLang Main Thread' }],
          });
          break;
        }

        case 'stackTrace': {
          if (!this.isPaused) {
            this.sendResponse(req, { stackFrames: [], totalFrames: 0 });
            break;
          }
          const frames = await this.sendWorkerCommand<any[]>({ kind: 'stackTrace' });
          const startFrame = Number(args.startFrame || 0);
          const levels = Number(args.levels || frames.length || 20);
          const slice = frames.slice(startFrame, startFrame + levels).map(f => ({
            id: f.id,
            name: f.name,
            line: f.line,
            column: f.col || 1,
            source: {
              name: path.basename(f.file),
              path: f.file,
            },
          }));
          this.sendResponse(req, { stackFrames: slice, totalFrames: frames.length });
          break;
        }

        case 'scopes': {
          if (!this.isPaused) {
            this.sendResponse(req, { scopes: [] });
            break;
          }
          const scopes = await this.sendWorkerCommand<any[]>({
            kind: 'scopes',
            frameId: Number(args.frameId || 0),
          });
          this.sendResponse(req, { scopes });
          break;
        }

        case 'variables': {
          if (!this.isPaused) {
            this.sendResponse(req, { variables: [] });
            break;
          }
          const variables = await this.sendWorkerCommand<any[]>({
            kind: 'variables',
            variablesReference: Number(args.variablesReference || 0),
          });
          this.sendResponse(req, { variables });
          break;
        }

        case 'evaluate': {
          const expression = String(args.expression || '');
          if (!this.isPaused) {
            this.sendResponse(req, undefined, false, 'Program is not paused.');
            break;
          }
          const evalRes = await this.sendWorkerCommand<{
            result: string;
            type: string;
            variablesReference: number;
            error?: string;
          }>({
            kind: 'evaluate',
            expression,
            frameId: args.frameId !== undefined ? Number(args.frameId) : undefined,
          });
          if (evalRes.error) {
            this.sendResponse(req, undefined, false, evalRes.error);
          } else {
            this.sendResponse(req, {
              result: evalRes.result,
              type: evalRes.type,
              variablesReference: evalRes.variablesReference,
            });
          }
          break;
        }

        case 'exceptionInfo': {
          this.sendResponse(req, {
            exceptionId: 'TypeLangRuntimeError',
            description: this.lastExceptionText || 'Runtime exception',
            breakMode: this.exceptionFilters.all ? 'always' : 'unhandled',
          });
          break;
        }

        case 'continue': {
          if (this.isPaused) {
            await this.sendWorkerCommand({ kind: 'resume', mode: 'continue' });
          }
          this.sendResponse(req, { allThreadsContinued: true });
          break;
        }

        case 'next': {
          if (this.isPaused) {
            await this.sendWorkerCommand({ kind: 'resume', mode: 'next' });
          }
          this.sendResponse(req);
          break;
        }

        case 'stepIn': {
          if (this.isPaused) {
            await this.sendWorkerCommand({ kind: 'resume', mode: 'stepIn' });
          }
          this.sendResponse(req);
          break;
        }

        case 'stepOut': {
          if (this.isPaused) {
            await this.sendWorkerCommand({ kind: 'resume', mode: 'stepOut' });
          }
          this.sendResponse(req);
          break;
        }

        case 'pause': {
          if (this.ctrl) {
            Atomics.store(this.ctrl, CTRL_PAUSE_REQ, 1);
          }
          this.sendResponse(req);
          break;
        }

        case 'terminate':
        case 'disconnect': {
          if (this.ctrl) {
            Atomics.store(this.ctrl, CTRL_TERMINATE, 1);
            Atomics.store(this.ctrl, CTRL_WAKE, 1);
            Atomics.notify(this.ctrl, CTRL_WAKE);
          }
          this.sendResponse(req);
          this.cleanupWorker(0);
          if (req.command === 'disconnect') {
            this.dispose();
          }
          break;
        }

        default: {
          this.sendResponse(req, undefined, false, `Unsupported DAP command: ${req.command}`);
          break;
        }
      }
    } catch (err: any) {
      this.sendResponse(req, undefined, false, err?.message || String(err));
    }
  }

  public dispose(): void {
    this.reader.dispose();
    this.cleanupWorker(0);
  }
}

export function startDapStdioServer(workerEntry?: string | URL): DapDebugAdapterServer {
  return new DapDebugAdapterServer({
    input: process.stdin,
    output: process.stdout,
    workerEntry,
  });
}

// Auto-dispatch when executed directly as VS Code's debug adapter binary or worker
if (!isMainThread && workerData && (workerData as DapWorkerData).__tlDapWorker && parentPort) {
  runDapWorker(workerData as DapWorkerData);
} else if (
  isMainThread &&
  typeof process !== 'undefined' &&
  process.argv[1] &&
  /(?:dap\.(?:cjs|js)|server\.ts)$/.test(process.argv[1].replace(/\\/g, '/')) &&
  process.argv[1].includes('dap')
) {
  startDapStdioServer();
}
