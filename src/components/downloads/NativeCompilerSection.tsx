import React, { useEffect, useState } from 'react';
import { Download, Copy, Check, Cpu, AlertCircle, Terminal, Settings2, ExternalLink } from 'lucide-react';
import { TYPELANG_VERSION } from '../../lang/version';
import {
  GITHUB_RELEASES_URL,
  GitHubReleaseSummary,
  fetchLatestGitHubRelease,
  fetchManifestWithFallback,
  findReleaseAsset,
  getReleaseAssetUrl,
} from '../../lang/releases';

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
const NATIVE_MANIFEST_FILENAME = 'native-manifest.json';

const NATIVE_ASSET_PATTERNS: Record<NativeArtifactId, RegExp> = {
  'linux-x64': /^typelang-native-[^-]+-linux-x64$/,
  'wasm-wasi': /^typelang-native-[^-]+-wasm-wasi\.wasm$/,
  'wasm-js': /^typelang-native-[^-]+-wasm-js\.wasm$/,
};

const WASM_JS_LOADER_PATTERN = /^typelang-native-[^-]+-wasm-js\.mjs$/;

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

function resolveNativeManifest(
  raw: NativeReleaseManifest | null,
  release: GitHubReleaseSummary | null
): NativeReleaseManifest | null {
  if (!raw && !release) return null;

  const version = release?.version || raw?.version || TYPELANG_VERSION;
  const builtAt = release?.publishedAt || raw?.builtAt || '';

  const linuxFilenameDefault = `typelang-native-${version}-linux-x64`;
  const wasiFilenameDefault = `typelang-native-${version}-wasm-wasi.wasm`;
  const jsWasmFilenameDefault = `typelang-native-${version}-wasm-js.wasm`;
  const jsLoaderFilenameDefault = `typelang-native-${version}-wasm-js.mjs`;

  const linuxAsset = findReleaseAsset(release, linuxFilenameDefault, NATIVE_ASSET_PATTERNS['linux-x64']);
  const wasiAsset = findReleaseAsset(release, wasiFilenameDefault, NATIVE_ASSET_PATTERNS['wasm-wasi']);
  const jsWasmAsset = findReleaseAsset(release, jsWasmFilenameDefault, NATIVE_ASSET_PATTERNS['wasm-js']);
  const jsLoaderAsset = findReleaseAsset(release, jsLoaderFilenameDefault, WASM_JS_LOADER_PATTERN);

  if (!raw && !linuxAsset && !wasiAsset && !jsWasmAsset) return null;

  const rawLinux = raw?.artifacts?.['linux-x64'];
  const rawWasi = raw?.artifacts?.['wasm-wasi'];
  const rawJs = raw?.artifacts?.['wasm-js'];

  const linuxName = linuxAsset?.name || rawLinux?.filename || linuxFilenameDefault;
  const wasiName = wasiAsset?.name || rawWasi?.filename || wasiFilenameDefault;
  const jsWasmName = jsWasmAsset?.name || rawJs?.filename || jsWasmFilenameDefault;
  const jsLoaderName = jsLoaderAsset?.name || rawJs?.loaderFilename || jsLoaderFilenameDefault;

  return {
    name: raw?.name || 'typelang-native',
    displayName: raw?.displayName || 'TypeLang Native Compiler (Self-Hosted Pass 7)',
    version,
    sourceEntry: raw?.sourceEntry || 'selfhost/pass7_bootstrap.tl',
    stage:
      raw?.stage ||
      'Pass 7 (self-hosted bootstrap compiler, unboxed arrays, flat records & JSON diagnostics)',
    compiler: raw?.compiler || 'clang',
    builtAt,
    buildFromSourceCommand:
      raw?.buildFromSourceCommand ||
      'typelang build selfhost/pass7_bootstrap.tl --target native -o ~/.local/bin/typelang-native',
    artifacts: {
      'linux-x64': {
        id: 'linux-x64',
        label: rawLinux?.label || 'Linux x64 Executable',
        targetTriple: rawLinux?.targetTriple || 'x86_64-pc-linux-gnu',
        filename: linuxName,
        downloadUrl:
          linuxAsset?.downloadUrl ||
          (rawLinux?.downloadUrl?.startsWith('https://')
            ? rawLinux.downloadUrl
            : getReleaseAssetUrl(linuxName, version)),
        sizeBytes: linuxAsset?.size || rawLinux?.sizeBytes || 0,
        sha256: linuxAsset?.sha256 || rawLinux?.sha256 || '',
        runCommand:
          rawLinux && rawLinux.filename === linuxName
            ? rawLinux.runCommand
            : `chmod +x ${linuxName} && mv ${linuxName} ~/.local/bin/typelang-native`,
        checksumCommand:
          rawLinux && rawLinux.filename === linuxName
            ? rawLinux.checksumCommand
            : `sha256sum ${linuxName}`,
        notes:
          rawLinux?.notes || 'Native ELF binary compiled from TypeLang via Clang opaque-ptr LLVM IR.',
      },
      'wasm-wasi': {
        id: 'wasm-wasi',
        label: rawWasi?.label || 'WASI WebAssembly Module',
        targetTriple: rawWasi?.targetTriple || 'wasm32-wasip1',
        filename: wasiName,
        downloadUrl:
          wasiAsset?.downloadUrl ||
          (rawWasi?.downloadUrl?.startsWith('https://')
            ? rawWasi.downloadUrl
            : getReleaseAssetUrl(wasiName, version)),
        sizeBytes: wasiAsset?.size || rawWasi?.sizeBytes || 0,
        sha256: wasiAsset?.sha256 || rawWasi?.sha256 || '',
        runCommand:
          rawWasi && rawWasi.filename === wasiName
            ? rawWasi.runCommand
            : `wasmtime run ${wasiName}`,
        checksumCommand:
          rawWasi && rawWasi.filename === wasiName
            ? rawWasi.checksumCommand
            : `sha256sum ${wasiName}`,
        notes:
          rawWasi?.notes ||
          'Cross-platform WASI preview1 binary runnable in wasmtime, wasmer, or Node WASI.',
      },
      'wasm-js': {
        id: 'wasm-js',
        label: rawJs?.label || 'Freestanding WASM (Browser/Node)',
        targetTriple: rawJs?.targetTriple || 'wasm32-unknown-unknown',
        filename: jsWasmName,
        downloadUrl:
          jsWasmAsset?.downloadUrl ||
          (rawJs?.downloadUrl?.startsWith('https://')
            ? rawJs.downloadUrl
            : getReleaseAssetUrl(jsWasmName, version)),
        loaderFilename: jsLoaderName,
        loaderUrl:
          jsLoaderAsset?.downloadUrl ||
          (rawJs?.loaderUrl?.startsWith('https://')
            ? rawJs.loaderUrl
            : getReleaseAssetUrl(jsLoaderName, version)),
        sizeBytes: jsWasmAsset?.size || rawJs?.sizeBytes || 0,
        sha256: jsWasmAsset?.sha256 || rawJs?.sha256 || '',
        runCommand:
          rawJs && rawJs.filename === jsWasmName && rawJs.loaderFilename === jsLoaderName
            ? rawJs.runCommand
            : `node -e "import('./${jsLoaderName}').then(m => m.runMain(require('fs').readFileSync('./${jsWasmName}')))"`,
        checksumCommand:
          rawJs && rawJs.filename === jsWasmName
            ? rawJs.checksumCommand
            : `sha256sum ${jsWasmName}`,
        notes:
          rawJs?.notes ||
          'Zero-WASI freestanding module with companion ES module host loader (.mjs).',
      },
    },
  };
}

export const NativeCompilerSection: React.FC = () => {
  const [manifest, setManifest] = useState<NativeReleaseManifest | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetchManifestWithFallback<NativeReleaseManifest>(NATIVE_MANIFEST_FILENAME).catch(() => null),
      fetchLatestGitHubRelease(),
    ]).then(([rawManifest, ghRelease]) => {
      if (!active) return;
      const resolved = resolveNativeManifest(rawManifest, ghRelease);
      if (resolved) {
        setManifest(resolved);
        setLoadState('ready');
      } else {
        setLoadState('error');
      }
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

  const notifyDownload = (filename: string) => {
    setFeedback(`Downloading ${filename} from GitHub Releases.`);
    window.setTimeout(() => setFeedback(null), 3200);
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
        <div className="mt-6 rounded-xl border border-slate-800 bg-slate-900 p-6 flex flex-wrap items-center justify-between gap-4 text-sm text-slate-400">
          <div className="flex items-center gap-3">
            <AlertCircle className="w-5 h-5 text-amber-400 shrink-0" />
            <span>Unable to load native compiler release metadata.</span>
          </div>
          <a
            href={GITHUB_RELEASES_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-indigo-400 hover:text-indigo-300 font-medium whitespace-nowrap"
          >
            <span>Open GitHub Releases</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      )}

      {loadState === 'ready' && manifest && (
        <>
          {feedback && (
            <p className="mt-4 text-sm text-emerald-400 font-medium">{feedback}</p>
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
                    <a
                      href={art.downloadUrl}
                      rel="noopener noreferrer"
                      onClick={() => notifyDownload(art.filename)}
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition-colors"
                    >
                      <Download className="w-3.5 h-3.5 shrink-0" />
                      <span>Download binary</span>
                    </a>

                    {art.loaderFilename && art.loaderUrl && (
                      <a
                        href={art.loaderUrl}
                        rel="noopener noreferrer"
                        onClick={() => notifyDownload(art.loaderFilename!)}
                        className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 hover:border-slate-500 text-xs font-medium text-slate-200 hover:text-white transition-colors"
                      >
                        <Download className="w-3.5 h-3.5 shrink-0" />
                        <span>.mjs loader</span>
                      </a>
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
