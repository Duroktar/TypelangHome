import React, { useEffect, useState } from 'react';
import { Download, Copy, Check, Cpu, AlertCircle, Terminal, Settings2 } from 'lucide-react';

export type NativeArtifactId = 'linux-x64' | 'wasm-wasi' | 'wasm-js';

export interface NativeArtifactBundle {
  id: NativeArtifactId;
  label: string;
  targetTriple: string;
  filename: string;
  downloadUrl: string;
  loaderFilename?: string;
  loaderUrl?: string;
  sizeBytes: number;
  sha256: string;
  runCommand: string;
  checksumCommand: string;
  notes: string;
}

export interface NativeReleaseManifest {
  name: string;
  displayName: string;
  version: string;
  sourceEntry: string;
  stage: string;
  compiler: string;
  builtAt: string;
  buildFromSourceCommand: string;
  artifacts: Record<NativeArtifactId, NativeArtifactBundle>;
}

const NATIVE_ORDER: NativeArtifactId[] = ['linux-x64', 'wasm-wasi', 'wasm-js'];
const NATIVE_MANIFEST_URL = '/downloads/native-manifest.json';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fallback
  }
  try {
    const el = document.createElement('textarea');
    el.value = value;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

export const NativeCompilerSection: React.FC = () => {
  const [manifest, setManifest] = useState<NativeReleaseManifest | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch(NATIVE_MANIFEST_URL, { cache: 'no-store' })
      .then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<NativeReleaseManifest>;
      })
      .then(data => {
        if (!active) return;
        setManifest(data);
        setLoadState('ready');
      })
      .catch(() => {
        if (!active) return;
        setLoadState('error');
      });
    return () => {
      active = false;
    };
  }, []);

  const handleCopy = async (key: string, text: string) => {
    if (!(await copyText(text))) return;
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey(prev => (prev === key ? null : prev));
    }, 1800);
  };

  const downloadFile = async (apiId: string, directUrl: string, filename: string) => {
    setDownloadingId(apiId);
    setError(null);
    setFeedback(null);
    try {
      let bytes: Uint8Array | null = null;
      for (const url of [directUrl, `/api/compiler/native/${apiId}`]) {
        try {
          const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
          if (res.ok) {
            bytes = new Uint8Array(await res.arrayBuffer());
            break;
          }
        } catch {
          // Try next URL
        }
      }
      if (!bytes) {
        const res = await fetch(`/api/compiler/native/${apiId}?encoding=base64`, {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as { base64?: string };
        if (!data?.base64) throw new Error('Empty payload returned by server.');
        const bin = window.atob(data.base64);
        bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      }
      const mime = filename.endsWith('.wasm')
        ? 'application/wasm'
        : filename.endsWith('.mjs')
          ? 'text/javascript'
          : 'application/octet-stream';
      const blob = new Blob([bytes as unknown as BlobPart], { type: mime });
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      setFeedback(`Downloaded ${filename}`);
      window.setTimeout(() => setFeedback(null), 3200);
    } catch (err: any) {
      setError(err?.message || `Unable to download ${filename}.`);
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <section id="native-compiler" className="scroll-mt-20 mt-16 pt-12 border-t border-slate-800">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="max-w-3xl">
          <div className="flex items-center gap-2 text-indigo-400 text-xs font-semibold uppercase tracking-wider">
            <Cpu className="w-4 h-4 shrink-0" />
            <span>Self-Hosted Native Compiler · Experimental</span>
          </div>
          <h2 className="mt-2 text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Native LLVM &amp; WebAssembly Builds
          </h2>
          <p className="mt-2.5 text-sm sm:text-base text-slate-400 leading-relaxed">
            Prebuilt directly from{' '}
            <code className="font-mono text-slate-200">
              {manifest?.sourceEntry ?? 'selfhost/pass7_bootstrap.tl'}
            </code>{' '}
            via Clang opaque-pointer LLVM IR. These artifacts represent{' '}
            {manifest?.stage ?? 'Pass 7 (self-hosted bootstrap compiler, unboxed arrays, flat records & JSON diagnostics)'} and
            pair with the TypeScript/Native engine switcher in the LSP and VS Code extension.
          </p>
        </div>
        {manifest && (
          <p className="text-xs font-mono text-slate-400 whitespace-nowrap shrink-0">
            v{manifest.version} · {manifest.compiler}
          </p>
        )}
      </div>

      {loadState === 'loading' && (
        <div className="mt-6 rounded-xl border border-slate-800 bg-slate-900 p-6 text-sm text-slate-400 font-mono">
          Loading native compiler artifacts…
        </div>
      )}

      {loadState === 'error' && (
        <div className="mt-6 rounded-xl border border-slate-800 bg-slate-900 p-6 flex items-center gap-3 text-sm text-slate-400">
          <AlertCircle className="w-5 h-5 text-amber-400 shrink-0" />
          <span>
            Native compiler manifest not found. Run{' '}
            <code className="font-mono text-slate-200">npm run build:compiler</code> with Clang
            installed to generate it.
          </span>
        </div>
      )}

      {loadState === 'ready' && manifest && (
        <>
          {feedback && (
            <p className="mt-4 text-sm text-emerald-400 font-medium">{feedback}</p>
          )}
          {error && (
            <p className="mt-4 text-sm text-rose-400 font-medium">{error}</p>
          )}

          <div className="mt-6 grid grid-cols-1 lg:grid-cols-3 gap-6">
            {NATIVE_ORDER.map(id => {
              const art = manifest.artifacts[id];
              if (!art) return null;
              return (
                <article
                  key={id}
                  className="rounded-xl border border-slate-800 bg-slate-900 p-6 flex flex-col"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-base font-semibold text-white">{art.label}</h3>
                      <p className="mt-1 font-mono text-xs text-slate-400">{art.targetTriple}</p>
                    </div>
                    <span className="text-xs font-mono text-slate-300 tabular-nums shrink-0">
                      {formatBytes(art.sizeBytes)}
                    </span>
                  </div>

                  <p className="mt-3 text-xs text-slate-400 leading-relaxed flex-1">
                    {art.notes}
                  </p>

                  <div className="mt-4 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => downloadFile(art.id, art.downloadUrl, art.filename)}
                      disabled={downloadingId !== null}
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-800 disabled:text-slate-400 text-white text-xs font-semibold transition-colors cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 shrink-0" />
                      <span>{downloadingId === art.id ? 'Downloading…' : 'Download binary'}</span>
                    </button>

                    {art.loaderFilename && art.loaderUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          downloadFile('wasm-js-loader', art.loaderUrl!, art.loaderFilename!)
                        }
                        disabled={downloadingId !== null}
                        className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 hover:border-slate-500 text-xs font-medium text-slate-200 hover:text-white transition-colors cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 shrink-0" />
                        <span>.mjs loader</span>
                      </button>
                    )}
                  </div>

                  <div className="mt-5 pt-4 border-t border-slate-800 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        Run / install
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopy(`native-run-${id}`, art.runCommand)}
                        className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-white cursor-pointer"
                        aria-label={`Copy run command for ${art.label}`}
                      >
                        {copiedKey === `native-run-${id}` ? (
                          <Check className="w-3 h-3 text-emerald-400" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        <span>{copiedKey === `native-run-${id}` ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                    <pre className="rounded-lg bg-slate-950 border border-slate-800 px-3 py-2 text-[11px] font-mono text-slate-200 overflow-x-auto">
                      <code>{art.runCommand}</code>
                    </pre>

                    <div className="flex items-center justify-between gap-2">
                      <code className="text-[10px] font-mono text-slate-500 truncate">
                        sha256: {art.sha256}
                      </code>
                      <button
                        type="button"
                        onClick={() => handleCopy(`native-sha-${id}`, art.sha256)}
                        className="text-slate-500 hover:text-white cursor-pointer shrink-0"
                        aria-label={`Copy SHA-256 for ${art.label}`}
                      >
                        {copiedKey === `native-sha-${id}` ? (
                          <Check className="w-3 h-3 text-emerald-400" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          <div className="mt-6 grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Terminal className="w-4 h-4 text-indigo-400 shrink-0" />
                  <span>Build natively on macOS or Windows</span>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy('native-src-cmd', manifest.buildFromSourceCommand)}
                  className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-white cursor-pointer"
                >
                  {copiedKey === 'native-src-cmd' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedKey === 'native-src-cmd' ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <pre className="mt-3 rounded-lg bg-slate-950 border border-slate-800 px-3 py-2 text-xs font-mono text-slate-200 overflow-x-auto">
                <code>{manifest.buildFromSourceCommand}</code>
              </pre>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Settings2 className="w-4 h-4 text-indigo-400 shrink-0" />
                <span>Switch engines in VS Code &amp; LSP</span>
              </div>
              <p className="mt-2 text-xs text-slate-400 leading-relaxed">
                Click <strong className="text-slate-200">TypeLang: TS / Native</strong> in the VS
                Code status bar, run{' '}
                <code className="font-mono text-slate-200">TypeLang: Select Compiler Engine</code>,
                or set{' '}
                <code className="font-mono text-slate-200">
                  &quot;typelang.compiler.engine&quot;: &quot;native&quot;
                </code>{' '}
                (with optional TypeScript fallback).
              </p>
            </div>
          </div>
        </>
      )}
    </section>
  );
};
