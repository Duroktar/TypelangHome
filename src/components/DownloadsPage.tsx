import React, { useState, useEffect, useMemo } from 'react';
import {
  Download,
  Copy,
  Check,
  ShieldCheck,
  Terminal,
  Package,
  AlertCircle,
  ArrowRight,
  RotateCcw,
  FileCode2,
  BookOpen,
} from 'lucide-react';
import { TYPELANG_VERSION } from '../lang/version';
import { NativeCompilerSection } from './downloads/NativeCompilerSection';
import { TargetBenchmarksSection } from './downloads/TargetBenchmarksSection';

export type CompilerPlatformId = 'macos' | 'linux' | 'windows';

export interface CompilerPlatformBundle {
  id: CompilerPlatformId;
  label: string;
  format: 'tar.gz' | 'zip';
  filename: string;
  downloadUrl: string;
  sizeBytes: number;
  sha256: string;
  installCommand: string;
  checksumCommand: string;
  extractHint: string;
  launcherNote: string;
}

export interface CompilerReleaseManifest {
  name: string;
  displayName: string;
  version: string;
  license: string;
  nodeEngine: string;
  optionalNativeToolchain: string;
  builtAt: string;
  includedFiles: Array<{
    path: string;
    description: string;
  }>;
  platforms: Record<CompilerPlatformId, CompilerPlatformBundle>;
}

interface DownloadsPageProps {
  onNavigateHome: () => void;
  onNavigatePlayground: () => void;
  onNavigateIde: () => void;
  onNavigateExtension: () => void;
  onOpenSpec?: () => void;
}

const MANIFEST_URL = '/downloads/compiler-manifest.json';
const PLATFORM_ORDER: CompilerPlatformId[] = ['macos', 'linux', 'windows'];

const PLATFORM_META: Record<CompilerPlatformId, { label: string; shortFormat: string }> = {
  macos: { label: 'macOS', shortFormat: '.tar.gz' },
  linux: { label: 'Linux', shortFormat: '.tar.gz' },
  windows: { label: 'Windows', shortFormat: '.zip' },
};

export function detectClientOs(): CompilerPlatformId | null {
  if (typeof navigator === 'undefined') return null;
  const uaData = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  const hint = `${uaData?.platform || ''} ${navigator.userAgent || ''} ${navigator.platform || ''}`.toLowerCase();

  if (hint.includes('win')) return 'windows';
  if (hint.includes('mac') || hint.includes('darwin')) return 'macos';
  if (hint.includes('linux') || hint.includes('x11') || hint.includes('cros')) return 'linux';
  return null;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

function formatDate(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fall back to execCommand when clipboard permission is unavailable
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

function isValidArchiveBytes(bytes: Uint8Array, format: 'tar.gz' | 'zip'): boolean {
  if (format === 'zip') {
    return (
      bytes.length >= 4 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      bytes[2] === 0x03 &&
      bytes[3] === 0x04
    );
  }
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string | null> {
  try {
    if (!window.crypto?.subtle) return null;
    const digest = await window.crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource);
    return Array.from(new Uint8Array(digest))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return null;
  }
}

export const DownloadsPage: React.FC<DownloadsPageProps> = ({
  onNavigateHome,
  onNavigatePlayground,
  onNavigateIde,
  onNavigateExtension,
  onOpenSpec,
}) => {
  const detectedOs = useMemo(() => detectClientOs(), []);
  const [selectedOs, setSelectedOs] = useState<CompilerPlatformId>(() => detectedOs || 'linux');
  const [manifest, setManifest] = useState<CompilerReleaseManifest | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [isDownloading, setIsDownloading] = useState<boolean>(false);
  const [downloadFeedback, setDownloadFeedback] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState<number>(0);

  useEffect(() => {
    let active = true;
    setLoadState('loading');
    fetch(MANIFEST_URL, { cache: 'no-store' })
      .then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<CompilerReleaseManifest>;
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
  }, [reloadTick]);

  const activeBundle = manifest?.platforms?.[selectedOs] ?? null;
  const version = manifest?.version || TYPELANG_VERSION;

  const handleCopy = async (key: string, text: string) => {
    const ok = await copyText(text);
    if (!ok) return;
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey(prev => (prev === key ? null : prev));
    }, 1800);
  };

  const fetchVerifiedArchive = async (bundle: CompilerPlatformBundle): Promise<Uint8Array> => {
    const verify = async (bytes: Uint8Array): Promise<boolean> => {
      if (!isValidArchiveBytes(bytes, bundle.format)) return false;
      if (bundle.sha256) {
        const actualSha = await computeSha256Hex(bytes);
        if (actualSha && actualSha !== bundle.sha256.toLowerCase()) return false;
      }
      return true;
    };

    const directCandidates = [bundle.downloadUrl, `/api/compiler/${bundle.id}`];
    for (const url of directCandidates) {
      try {
        const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
        if (!res.ok) continue;
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (await verify(bytes)) return bytes;
      } catch {
        // Fall through to next candidate
      }
    }

    const b64Res = await fetch(`/api/compiler/${bundle.id}?encoding=base64`, {
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (!b64Res.ok) {
      throw new Error(`HTTP ${b64Res.status}`);
    }
    const payload = (await b64Res.json()) as { base64?: string };
    if (!payload?.base64) {
      throw new Error('Server returned an empty archive payload.');
    }
    const binaryStr = window.atob(payload.base64);
    const bytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }
    if (!(await verify(bytes))) {
      throw new Error('Downloaded archive failed integrity verification.');
    }
    return bytes;
  };

  const handleDownload = async (bundleOverride?: CompilerPlatformBundle) => {
    const bundle = bundleOverride || activeBundle;
    if (!bundle || isDownloading) return;

    setIsDownloading(true);
    setDownloadError(null);
    setDownloadFeedback(null);
    try {
      const bytes = await fetchVerifiedArchive(bundle);
      const mimeType = bundle.format === 'zip' ? 'application/zip' : 'application/gzip';
      const blob = new Blob([bytes as unknown as BlobPart], { type: mimeType });
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = bundle.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      setDownloadFeedback(`Downloaded and verified ${bundle.filename}`);
      window.setTimeout(() => setDownloadFeedback(null), 3600);
    } catch (err: any) {
      setDownloadError(err?.message || `Unable to download ${bundle.filename}.`);
    } finally {
      setIsDownloading(false);
    }
  };

  const selectPlatform = (osId: CompilerPlatformId) => {
    setSelectedOs(osId);
    setDownloadError(null);
    setDownloadFeedback(null);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 font-sans flex flex-col selection:bg-indigo-500 selection:text-white">
      <header className="sticky top-0 z-50 h-16 bg-slate-950/95 border-b border-slate-800/80 backdrop-blur-sm">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 h-full flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={onNavigateHome}
            className="text-lg font-bold tracking-tight text-white hover:text-indigo-300 transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
          >
            TypeLang
          </button>

          <nav
            aria-label="Primary Navigation"
            className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400"
          >
            <button
              type="button"
              onClick={onNavigateHome}
              className="hover:text-white transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
            >
              Home
            </button>
            <button
              type="button"
              onClick={onNavigatePlayground}
              className="hover:text-white transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
            >
              Playground
            </button>
            <button
              type="button"
              onClick={onNavigateIde}
              className="hover:text-white transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
            >
              IDE Workspace
            </button>
            <span
              aria-current="page"
              className="text-white font-semibold border-b-2 border-indigo-400 py-1 whitespace-nowrap shrink-0"
            >
              Downloads
            </span>
            <button
              type="button"
              onClick={onNavigateExtension}
              className="hover:text-white transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
            >
              Extension
            </button>
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => handleDownload()}
              disabled={!activeBundle || isDownloading}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-800 disabled:text-slate-400 disabled:cursor-not-allowed text-white text-sm font-semibold transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
            >
              <Download className="w-4 h-4 shrink-0" />
              <span>
                {isDownloading ? 'Downloading…' : `Download ${PLATFORM_META[selectedOs].label}`}
              </span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-12 lg:py-16">
        <div className="max-w-3xl">
          <h1
            className="font-bold tracking-tight text-white leading-[1.08]"
            style={{ fontSize: 'clamp(2rem, 3.6vw, 3.25rem)', textWrap: 'balance' }}
          >
            Download the TypeLang compiler
          </h1>
          <p className="mt-4 text-base sm:text-lg text-slate-400 leading-relaxed">
            Portable, self-contained CLI bundles for macOS, Linux, and Windows. Includes the
            bundled compiler with zero npm dependencies, the native C11/LLVM runtime, launchers,
            and user-directory install scripts.
          </p>

          <p className="mt-5 text-xs font-mono text-slate-400 tabular-nums">
            <span>v{version}</span>
            {manifest?.builtAt && (
              <>
                <span className="mx-2 text-slate-700">·</span>
                <span>Built {formatDate(manifest.builtAt)}</span>
              </>
            )}
            <span className="mx-2 text-slate-700">·</span>
            <span>{manifest?.license || 'MIT'}</span>
            <span className="mx-2 text-slate-700">·</span>
            <span>{manifest?.nodeEngine || 'Node.js 18+'}</span>
          </p>
        </div>

        {/* OS Switcher */}
        <div className="mt-10 flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div
            role="tablist"
            aria-label="Operating System"
            className="inline-flex items-center p-1 rounded-lg bg-slate-900 border border-slate-800"
          >
            {PLATFORM_ORDER.map(osId => {
              const isSelected = selectedOs === osId;
              const isDetected = detectedOs === osId;
              return (
                <button
                  key={osId}
                  role="tab"
                  type="button"
                  aria-selected={isSelected}
                  onClick={() => selectPlatform(osId)}
                  className={`inline-flex items-center gap-2 px-4 py-2 rounded-md text-sm font-medium transition-colors duration-150 cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                    isSelected
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <span>{PLATFORM_META[osId].label}</span>
                  <span
                    className={`text-xs font-mono ${
                      isSelected ? 'text-indigo-100' : 'text-slate-500'
                    }`}
                  >
                    {PLATFORM_META[osId].shortFormat}
                  </span>
                  {isDetected && (
                    <span
                      className={`text-[11px] font-normal ${
                        isSelected ? 'text-indigo-100' : 'text-slate-400'
                      }`}
                    >
                      (Detected)
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-4 text-sm">
            <a
              href="#native-compiler"
              className="text-slate-400 hover:text-white transition-colors duration-150 whitespace-nowrap"
            >
              Native Compiler
            </a>
            <a
              href="#benchmarks"
              className="text-slate-400 hover:text-white transition-colors duration-150 whitespace-nowrap"
            >
              Benchmarks
            </a>
            {onOpenSpec && (
              <button
                type="button"
                onClick={onOpenSpec}
                className="inline-flex items-center gap-1.5 text-sm text-slate-400 hover:text-white transition-colors duration-150 cursor-pointer whitespace-nowrap"
              >
                <BookOpen className="w-4 h-4 shrink-0" />
                <span>Language Specification</span>
              </button>
            )}
          </div>
        </div>

        {/* Loading / Error states */}
        {loadState === 'loading' && (
          <div className="mt-8 rounded-xl border border-slate-800 bg-slate-900 p-8 text-sm text-slate-400 font-mono">
            Loading compiler release manifest…
          </div>
        )}

        {loadState === 'error' && (
          <div className="mt-8 rounded-xl border border-rose-900/60 bg-slate-900 p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3 text-sm text-rose-300">
              <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-rose-400" />
              <div>
                <p className="font-semibold text-white">Unable to load release manifest</p>
                <p className="mt-1 text-slate-400">
                  Check your connection and retry, or rebuild the bundles with{' '}
                  <code className="font-mono text-slate-200">npm run build:compiler</code>.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setReloadTick(t => t + 1)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-white text-sm font-medium transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Retry</span>
            </button>
          </div>
        )}

        {/* Asymmetric two-column content */}
        {loadState === 'ready' && manifest && activeBundle && (
          <div className="mt-8 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            {/* Left primary download & install panel */}
            <section className="lg:col-span-7 space-y-6">
              <div className="rounded-xl border border-slate-800 bg-slate-900 p-6 sm:p-8">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-6">
                  <div className="min-w-0">
                    <h2 className="text-xl font-semibold text-white">
                      TypeLang Compiler for {activeBundle.label}
                    </h2>
                    <p className="mt-1.5 font-mono text-sm text-slate-300 break-all">
                      {activeBundle.filename}
                    </p>
                    <p className="mt-2 text-xs text-slate-400 font-mono tabular-nums">
                      <span>{formatBytes(activeBundle.sizeBytes)}</span>
                      <span className="mx-2 text-slate-700">·</span>
                      <span>.{activeBundle.format}</span>
                      <span className="mx-2 text-slate-700">·</span>
                      <span>SHA-256 verified</span>
                    </p>
                    <p className="mt-3 text-sm text-slate-400">{activeBundle.launcherNote}</p>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleDownload(activeBundle)}
                    disabled={isDownloading}
                    className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:bg-indigo-700 disabled:cursor-wait text-white text-sm font-semibold transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
                  >
                    <Download className="w-4 h-4 shrink-0" />
                    <span>{isDownloading ? 'Verifying…' : `Download for ${activeBundle.label}`}</span>
                  </button>
                </div>

                {downloadFeedback && (
                  <p className="mt-5 flex items-center gap-2 text-sm text-emerald-400">
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    <span>{downloadFeedback}</span>
                  </p>
                )}

                {downloadError && (
                  <p className="mt-5 flex items-center gap-2 text-sm text-rose-400">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{downloadError}</span>
                  </p>
                )}

                <div className="mt-8 border-t border-slate-800 pt-6 space-y-6">
                  <div>
                    <div className="flex items-center justify-between gap-4 mb-2">
                      <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                        Extract &amp; install
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopy(`install-${activeBundle.id}`, activeBundle.installCommand)}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white transition-colors duration-150 cursor-pointer"
                      >
                        {copiedKey === `install-${activeBundle.id}` ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                            <span className="text-emerald-400">Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>
                    <pre className="rounded-lg bg-slate-950 border border-slate-800 px-4 py-3 text-xs sm:text-sm font-mono text-slate-200 overflow-x-auto">
                      <code>{activeBundle.installCommand}</code>
                    </pre>
                    <p className="mt-2 text-xs text-slate-400">{activeBundle.extractHint}</p>
                  </div>

                  <div>
                    <div className="flex items-center justify-between gap-4 mb-2">
                      <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                        Verify SHA-256
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopy(`verify-${activeBundle.id}`, activeBundle.checksumCommand)}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white transition-colors duration-150 cursor-pointer"
                      >
                        {copiedKey === `verify-${activeBundle.id}` ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                            <span className="text-emerald-400">Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>
                    <pre className="rounded-lg bg-slate-950 border border-slate-800 px-4 py-3 text-xs sm:text-sm font-mono text-slate-200 overflow-x-auto">
                      <code>{activeBundle.checksumCommand}</code>
                    </pre>

                    <div className="mt-3 flex items-center justify-between gap-3 rounded-lg bg-slate-950/60 border border-slate-800/80 px-4 py-2.5">
                      <code className="text-[11px] sm:text-xs font-mono text-slate-400 break-all tabular-nums">
                        {activeBundle.sha256}
                      </code>
                      <button
                        type="button"
                        onClick={() => handleCopy(`sha-${activeBundle.id}`, activeBundle.sha256)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-slate-400 hover:text-white transition-colors duration-150 cursor-pointer shrink-0"
                        aria-label="Copy SHA-256 hash"
                      >
                        {copiedKey === `sha-${activeBundle.id}` ? (
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* All platforms quick list */}
              <div className="rounded-xl border border-slate-800 bg-slate-900/60 overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-800">
                  <h3 className="text-sm font-semibold text-white">All platform archives</h3>
                </div>
                <ul className="divide-y divide-slate-800">
                  {PLATFORM_ORDER.map(osId => {
                    const b = manifest.platforms[osId];
                    const isActive = osId === selectedOs;
                    return (
                      <li
                        key={osId}
                        className={`px-6 py-3.5 flex flex-wrap items-center justify-between gap-3 ${
                          isActive ? 'bg-slate-900' : ''
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => selectPlatform(osId)}
                              className="text-sm font-medium text-white hover:text-indigo-300 transition-colors duration-150 cursor-pointer"
                            >
                              {b.label}
                            </button>
                            {detectedOs === osId && (
                              <span className="text-xs text-slate-400">(Detected)</span>
                            )}
                          </div>
                          <p className="font-mono text-xs text-slate-400 tabular-nums mt-0.5">
                            {b.filename} · {formatBytes(b.sizeBytes)}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDownload(b)}
                          disabled={isDownloading}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-700 hover:border-slate-500 text-xs font-medium text-slate-200 hover:text-white transition-colors duration-150 cursor-pointer whitespace-nowrap"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>.{b.format}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </section>

            {/* Right details column */}
            <aside className="lg:col-span-5 space-y-6">
              <div className="rounded-xl border border-slate-800 bg-slate-900 p-6">
                <div className="flex items-center gap-2 text-white">
                  <Package className="w-4 h-4 text-indigo-400 shrink-0" />
                  <h2 className="text-sm font-semibold">What’s inside</h2>
                </div>
                <ul className="mt-4 space-y-3.5">
                  {manifest.includedFiles.map(item => (
                    <li key={item.path} className="text-sm">
                      <code className="font-mono text-xs text-slate-200">{item.path}</code>
                      <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                        {item.description}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-900 p-6">
                <div className="flex items-center gap-2 text-white">
                  <Terminal className="w-4 h-4 text-indigo-400 shrink-0" />
                  <h2 className="text-sm font-semibold">Prerequisites</h2>
                </div>
                <dl className="mt-4 space-y-3 text-sm">
                  <div>
                    <dt className="font-medium text-slate-200">Required: {manifest.nodeEngine}</dt>
                    <dd className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                      Executes the portable compiler CLI for checking, running, formatting, and
                      compiling to JS, Core IR, C11, and LLVM IR.
                    </dd>
                  </div>
                  <div>
                    <dt className="font-medium text-slate-200">
                      Optional: {manifest.optionalNativeToolchain}
                    </dt>
                    <dd className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                      Only needed when producing native executables with{' '}
                      <code className="font-mono text-slate-300">typelang build --target native</code>.
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-900 p-6">
                <div className="flex items-center gap-2 text-white">
                  <FileCode2 className="w-4 h-4 text-indigo-400 shrink-0" />
                  <h2 className="text-sm font-semibold">Pair with VS Code</h2>
                </div>
                <p className="mt-2 text-xs text-slate-400 leading-relaxed">
                  Install the companion VS Code extension for syntax highlighting, live
                  diagnostics, hover types, go-to-definition, and inline debug values.
                </p>
                <button
                  type="button"
                  onClick={onNavigateExtension}
                  className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-indigo-400 hover:text-indigo-300 transition-colors duration-150 cursor-pointer"
                >
                  <span>Go to Extension Download</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </aside>
          </div>
        )}

        <NativeCompilerSection />
        <TargetBenchmarksSection />
      </main>
    </div>
  );
};
