// ============================================================================
// Typed RPC client for src/lang/ide.worker.ts
// Manages worker lifecycle, request correlation, crash recovery, and clean
// async LSP helpers for the browser IDE.
// ============================================================================

import type {
  IdeWorkerRequest,
  IdeWorkerResponse,
  IdeWorkerSyncRequest,
  IdeWorkerSyncResponse,
  IdeWorkerLspResponse,
} from '../../lang/ide.worker';
import type {
  HoverResult,
  CompletionItem,
  DefinitionLocation,
  RenameResult,
  ReferenceLocation,
  SignatureHelpResult,
} from '../../lang/lsp';

type PendingEntry = {
  resolve: (res: IdeWorkerResponse) => void;
  reject: (err: Error) => void;
};

type IdeWorkerRequestPayload =
  | Omit<IdeWorkerSyncRequest, 'id'>
  | Omit<import('../../lang/ide.worker').IdeWorkerLspRequest, 'id'>
  | Omit<import('../../lang/ide.worker').IdeWorkerResetRequest, 'id'>;

export interface IdeAsyncLspClient {
  getHover: (filePath: string, code: string, line: number, col: number) => Promise<HoverResult | null>;
  getDefinition: (filePath: string, code: string, line: number, col: number) => Promise<DefinitionLocation | null>;
  getCompletions: (filePath: string, code: string, line: number, col: number) => Promise<CompletionItem[]>;
  getRename: (filePath: string, code: string, line: number, col: number, newName: string) => Promise<RenameResult>;
  getReferences: (
    filePath: string,
    code: string,
    line: number,
    col: number,
    includeDeclaration?: boolean
  ) => Promise<ReferenceLocation[]>;
  getSignatureHelp: (filePath: string, code: string, line: number, col: number) => Promise<SignatureHelpResult | null>;
}

export class IdeWorkerClient implements IdeAsyncLspClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingEntry>();
  private needsFullSyncFlag = true;
  private disposed = false;

  private ensureWorker(): Worker {
    if (this.disposed) {
      throw new Error('IDE compiler worker has been disposed.');
    }
    if (!this.worker) {
      const worker = new Worker(
        new URL('../../lang/ide.worker.ts', import.meta.url),
        { type: 'module' }
      );
      worker.onmessage = (event: MessageEvent<IdeWorkerResponse>) => {
        const res = event.data;
        const entry = this.pending.get(res.id);
        if (!entry) return;
        this.pending.delete(res.id);
        entry.resolve(res);
      };
      worker.onerror = (event: ErrorEvent) => {
        const err = new Error(event.message || 'IDE compiler worker crashed.');
        this.failAllPending(err);
        try {
          worker.terminate();
        } catch {
          // ignore
        }
        this.worker = null;
        this.needsFullSyncFlag = true;
      };
      this.worker = worker;
      this.needsFullSyncFlag = true;
    }
    return this.worker;
  }

  private failAllPending(err: Error): void {
    for (const entry of this.pending.values()) {
      entry.reject(err);
    }
    this.pending.clear();
  }

  private send<T extends IdeWorkerResponse>(payload: IdeWorkerRequestPayload): Promise<T> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: res => resolve(res as T),
        reject,
      });
      worker.postMessage({ ...payload, id } as IdeWorkerRequest);
    });
  }

  public get needsFullSync(): boolean {
    return this.needsFullSyncFlag;
  }

  public async syncAndCheck(
    params: Omit<IdeWorkerSyncRequest, 'id' | 'kind'>
  ): Promise<IdeWorkerSyncResponse> {
    const isReset = Boolean(params.reset || this.needsFullSyncFlag);
    const res = await this.send<IdeWorkerResponse>({
      kind: 'sync_and_check',
      ...params,
      reset: isReset,
    });
    if (res.kind === 'error') {
      const err = new Error(res.error);
      (err as any).manifestFallbackLine = res.manifestFallbackLine;
      throw err;
    }
    if (isReset) {
      this.needsFullSyncFlag = false;
    }
    return res as IdeWorkerSyncResponse;
  }

  public async reset(): Promise<void> {
    this.needsFullSyncFlag = true;
    if (!this.worker) return;
    try {
      await this.send<IdeWorkerResponse>({ kind: 'reset' });
    } catch {
      // Worker may already be resetting
    }
  }

  public async getHover(filePath: string, code: string, line: number, col: number): Promise<HoverResult | null> {
    const res = await this.send<IdeWorkerResponse>({
      kind: 'lsp',
      method: 'hover',
      filePath,
      code,
      line,
      col,
    });
    if (!res.ok) return null;
    return (res as IdeWorkerLspResponse).hover ?? null;
  }

  public async getDefinition(
    filePath: string,
    code: string,
    line: number,
    col: number
  ): Promise<DefinitionLocation | null> {
    const res = await this.send<IdeWorkerResponse>({
      kind: 'lsp',
      method: 'definition',
      filePath,
      code,
      line,
      col,
    });
    if (!res.ok) return null;
    return (res as IdeWorkerLspResponse).definition ?? null;
  }

  public async getCompletions(
    filePath: string,
    code: string,
    line: number,
    col: number
  ): Promise<CompletionItem[]> {
    const res = await this.send<IdeWorkerResponse>({
      kind: 'lsp',
      method: 'completion',
      filePath,
      code,
      line,
      col,
    });
    if (!res.ok) return [];
    return (res as IdeWorkerLspResponse).completions ?? [];
  }

  public async getRename(
    filePath: string,
    code: string,
    line: number,
    col: number,
    newName: string
  ): Promise<RenameResult> {
    const res = await this.send<IdeWorkerResponse>({
      kind: 'lsp',
      method: 'rename',
      filePath,
      code,
      line,
      col,
      newName,
    });
    if (res.kind === 'error') {
      return { oldName: '', newName, edits: [], affectedFiles: [], error: res.error };
    }
    return (
      (res as IdeWorkerLspResponse).rename ?? {
        oldName: '',
        newName,
        edits: [],
        affectedFiles: [],
      }
    );
  }

  public async getReferences(
    filePath: string,
    code: string,
    line: number,
    col: number,
    includeDeclaration = true
  ): Promise<ReferenceLocation[]> {
    const res = await this.send<IdeWorkerResponse>({
      kind: 'lsp',
      method: 'references',
      filePath,
      code,
      line,
      col,
      includeDeclaration,
    });
    if (!res.ok) return [];
    return (res as IdeWorkerLspResponse).references ?? [];
  }

  public async getSignatureHelp(
    filePath: string,
    code: string,
    line: number,
    col: number
  ): Promise<SignatureHelpResult | null> {
    const res = await this.send<IdeWorkerResponse>({
      kind: 'lsp',
      method: 'signatureHelp',
      filePath,
      code,
      line,
      col,
    });
    if (!res.ok) return null;
    return (res as IdeWorkerLspResponse).signatureHelp ?? null;
  }

  public dispose(): void {
    this.disposed = true;
    this.failAllPending(new Error('IDE compiler worker disposed.'));
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker = null;
    }
  }
}
