// ============================================================================
// TypeLang IDE Background Compiler & LSP Worker
// Runs incremental multi-file typechecking, JS preview generation, and LSP
// queries (hover, definition, completion, rename, references, signature help)
// completely off the UI main thread. Zero Node built-in imports.
// ============================================================================

import { VirtualSystemHost } from './vfs';
import { ProjectWorkspace } from './workspace';
import { compileVirtualProject, BrowserCliDiagnosticItem } from './browser_cli';
import { JSCodeGenerator } from './codegen_js';
import {
  createCacheSnapshot,
  IncrementalCacheSnapshot,
} from './incremental_cache';
import {
  getHoverInformation,
  getCompletionInformation,
  getDefinitionLocation,
  getRenameLocations,
  getReferencesLocations,
  getSignatureHelp,
  HoverResult,
  CompletionItem,
  DefinitionLocation,
  RenameResult,
  ReferenceLocation,
  SignatureHelpResult,
} from './lsp';

export interface IdeWorkerSyncRequest {
  id: number;
  kind: 'sync_and_check';
  projectRoot: string;
  cwd: string;
  reset?: boolean;
  fullInvalidation?: boolean;
  files?: Record<string, string>;
  upserts?: Record<string, string>;
  deletes?: string[];
  emitPreview?: boolean;
}

export type IdeWorkerLspMethod =
  | 'hover'
  | 'definition'
  | 'completion'
  | 'rename'
  | 'references'
  | 'signatureHelp';

export interface IdeWorkerLspRequest {
  id: number;
  kind: 'lsp';
  method: IdeWorkerLspMethod;
  filePath: string;
  code: string;
  line: number;
  col: number;
  newName?: string;
  includeDeclaration?: boolean;
}

export interface IdeWorkerResetRequest {
  id: number;
  kind: 'reset';
}

export type IdeWorkerRequest =
  | IdeWorkerSyncRequest
  | IdeWorkerLspRequest
  | IdeWorkerResetRequest;

export interface IdeWorkerSyncResponse {
  id: number;
  kind: 'sync_and_check';
  ok: true;
  entryPath: string;
  diagnostics: BrowserCliDiagnosticItem[];
  cacheSnapshot: IncrementalCacheSnapshot;
  hasErrors: boolean;
  previewJs?: string;
}

export interface IdeWorkerLspResponse {
  id: number;
  kind: 'lsp';
  ok: true;
  method: IdeWorkerLspMethod;
  hover?: HoverResult | null;
  definition?: DefinitionLocation | null;
  completions?: CompletionItem[];
  rename?: RenameResult;
  references?: ReferenceLocation[];
  signatureHelp?: SignatureHelpResult | null;
}

export interface IdeWorkerResetResponse {
  id: number;
  kind: 'reset';
  ok: true;
}

export interface IdeWorkerErrorResponse {
  id: number;
  kind: 'error';
  ok: false;
  error: string;
  manifestFallbackLine?: number;
}

export type IdeWorkerResponse =
  | IdeWorkerSyncResponse
  | IdeWorkerLspResponse
  | IdeWorkerResetResponse
  | IdeWorkerErrorResponse;

let host: VirtualSystemHost = new VirtualSystemHost();
let workspace: ProjectWorkspace = new ProjectWorkspace(host);

function ensureSyncedFileOverlay(filePath: string, code: string): void {
  const norm = host.normalize(filePath);
  const existing = host.readFile(norm);
  if (existing !== code) {
    host.writeFile(norm, code);
    workspace.invalidateIfChanged(norm);
  }
}

function handleSyncAndCheck(req: IdeWorkerSyncRequest): IdeWorkerSyncResponse {
  let changedPaths: string[] | undefined;

  if (req.reset) {
    host = new VirtualSystemHost(req.files || {});
    workspace = new ProjectWorkspace(host);
    changedPaths = undefined;
  } else {
    const touched: string[] = [];
    if (req.deletes) {
      for (const delPath of req.deletes) {
        host.deleteFile(delPath, true);
        touched.push(host.normalize(delPath));
      }
    }
    if (req.upserts) {
      for (const [absPath, content] of Object.entries(req.upserts)) {
        const norm = host.normalize(absPath);
        host.writeFile(norm, content);
        touched.push(norm);
      }
    }
    changedPaths = req.fullInvalidation ? undefined : touched;
  }

  const compiled = compileVirtualProject(
    host,
    req.projectRoot,
    req.cwd,
    undefined,
    { workspace, changedPaths }
  );
  workspace = compiled.workspace;

  const hasErrors = compiled.diagnostics.some(d => d.diagnostic.severity === 'error');
  let previewJs: string | undefined;
  if (req.emitPreview) {
    if (!hasErrors && compiled.linkedProgram) {
      try {
        previewJs = new JSCodeGenerator().generate(compiled.linkedProgram);
      } catch {
        previewJs = '';
      }
    } else {
      previewJs = '';
    }
  }

  return {
    id: req.id,
    kind: 'sync_and_check',
    ok: true,
    entryPath: compiled.entryPath,
    diagnostics: compiled.diagnostics,
    cacheSnapshot: createCacheSnapshot(compiled.workspace, compiled.entryPath, req.projectRoot),
    hasErrors,
    previewJs,
  };
}

function handleLsp(req: IdeWorkerLspRequest): IdeWorkerLspResponse {
  const filePath = host.normalize(req.filePath);
  ensureSyncedFileOverlay(filePath, req.code);
  const ctx = { workspace, filePath };

  switch (req.method) {
    case 'hover':
      return {
        id: req.id,
        kind: 'lsp',
        ok: true,
        method: 'hover',
        hover: getHoverInformation(req.code, req.line, req.col, ctx),
      };
    case 'definition':
      return {
        id: req.id,
        kind: 'lsp',
        ok: true,
        method: 'definition',
        definition: getDefinitionLocation(req.code, req.line, req.col, ctx),
      };
    case 'completion':
      return {
        id: req.id,
        kind: 'lsp',
        ok: true,
        method: 'completion',
        completions: getCompletionInformation(req.code, req.line, req.col, ctx),
      };
    case 'rename':
      return {
        id: req.id,
        kind: 'lsp',
        ok: true,
        method: 'rename',
        rename: getRenameLocations(req.code, req.line, req.col, req.newName || '', ctx),
      };
    case 'references':
      return {
        id: req.id,
        kind: 'lsp',
        ok: true,
        method: 'references',
        references: getReferencesLocations(req.code, req.line, req.col, ctx, {
          includeDeclaration: req.includeDeclaration !== false,
        }),
      };
    case 'signatureHelp':
      return {
        id: req.id,
        kind: 'lsp',
        ok: true,
        method: 'signatureHelp',
        signatureHelp: getSignatureHelp(req.code, req.line, req.col, ctx),
      };
  }
}

self.onmessage = (event: MessageEvent<IdeWorkerRequest>) => {
  const req = event.data;
  try {
    if (req.kind === 'reset') {
      host = new VirtualSystemHost();
      workspace = new ProjectWorkspace(host);
      const res: IdeWorkerResetResponse = { id: req.id, kind: 'reset', ok: true };
      self.postMessage(res);
      return;
    }

    if (req.kind === 'sync_and_check') {
      const res = handleSyncAndCheck(req);
      self.postMessage(res);
      return;
    }

    if (req.kind === 'lsp') {
      const res = handleLsp(req);
      self.postMessage(res);
      return;
    }
  } catch (err: any) {
    const msg = err?.message || String(err);
    const lineMatch = msg.match(/line\s+(\d+)/i);
    const res: IdeWorkerErrorResponse = {
      id: req.id,
      kind: 'error',
      ok: false,
      error: msg,
      manifestFallbackLine: lineMatch ? Number(lineMatch[1]) : 1,
    };
    self.postMessage(res);
  }
};
