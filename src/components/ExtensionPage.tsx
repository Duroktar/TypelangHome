import React, { useState, useEffect } from 'react';
import {
  Download,
  Copy,
  Check,
  Code2,
  Terminal,
  ShieldCheck,
  FileCode,
  GitBranch,
  Zap,
  FolderKanban,
  AlertCircle,
  ArrowRight,
  Monitor,
} from 'lucide-react';
import { TYPELANG_VERSION } from '../lang/version';

interface ReleaseNoteGroup {
  version: string;
  date: string;
  summary: string;
  changes: string[];
}

export interface ExtensionReleaseManifest {
  name: string;
  displayName: string;
  publisher: string;
  version: string;
  description: string;
  license: string;
  vscodeEngine: string;
  filename: string;
  downloadUrl: string;
  sizeBytes: number;
  sha256: string;
  builtAt: string;
  releaseNotes: ReleaseNoteGroup[];
}

interface ExtensionPageProps {
  onNavigateHome: () => void;
  onNavigatePlayground: () => void;
  onNavigateIde: () => void;
  onNavigateDownloads?: () => void;
  onOpenSpec?: () => void;
}

const MANIFEST_URL = '/downloads/extension-manifest.json';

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

export const ExtensionPage: React.FC<ExtensionPageProps> = ({
  onNavigateHome,
  onNavigatePlayground,
  onNavigateIde,
  onNavigateDownloads,
  onOpenSpec,
}) => {
  const [manifest, setManifest] = useState<ExtensionReleaseManifest | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [installMethod, setInstallMethod] = useState<'cli' | 'ui' | 'verify'>('cli');
  const [verifyPlatform, setVerifyPlatform] = useState<'unix' | 'windows'>('unix');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [downloadFeedback, setDownloadFeedback] = useState<boolean>(false);
  const [isDownloading, setIsDownloading] = useState<boolean>(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch(MANIFEST_URL, { cache: 'no-store' })
      .then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<ExtensionReleaseManifest>;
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
    const ok = await copyText(text);
    if (!ok) return;
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey(prev => (prev === key ? null : prev));
    }, 1800);
  };

  const isValidZipBytes = (bytes: Uint8Array): boolean =>
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04;

  const computeSha256Hex = async (bytes: Uint8Array): Promise<string | null> => {
    try {
      if (!window.crypto?.subtle) return null;
      const digest = await window.crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource);
      return Array.from(new Uint8Array(digest))
        .map(b => b.toString(16).padStart(2, '0'))
        .join('');
    } catch {
      return null;
    }
  };

  const fetchVerifiedVsixBytes = async (expectedSha256?: string): Promise<Uint8Array> => {
    const verify = async (bytes: Uint8Array): Promise<boolean> => {
      if (!isValidZipBytes(bytes)) return false;
      if (expectedSha256) {
        const actualSha = await computeSha256Hex(bytes);
        if (actualSha && actualSha !== expectedSha256.toLowerCase()) return false;
      }
      return true;
    };

    // 1. Try direct same-origin binary fetch (avoids anchor-navigation cookie checks)
    const directCandidates = [
      manifest?.downloadUrl || `/downloads/${filename}`,
      '/api/extension/vsix',
    ];
    for (const url of directCandidates) {
      try {
        const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
        if (!res.ok) continue;
        const buf = await res.arrayBuffer();
        const bytes = new Uint8Array(buf);
        if (await verify(bytes)) return bytes;
      } catch {
        // Fall through to next candidate
      }
    }

    // 2. Fallback to JSON base64 API route in case a reverse proxy intercepts binary attachments
    const b64Res = await fetch('/api/extension/vsix?encoding=base64', {
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (!b64Res.ok) {
      throw new Error(`HTTP ${b64Res.status}`);
    }
    const payload = (await b64Res.json()) as { base64?: string };
    if (!payload?.base64) {
      throw new Error('Server returned an empty package payload.');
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

  const handleDownload = async (e?: React.MouseEvent) => {
    if (e) e.preventDefault();
    if (!manifest || isDownloading) return;
    setIsDownloading(true);
    setDownloadError(null);
    setDownloadFeedback(false);
    try {
      const bytes = await fetchVerifiedVsixBytes(manifest.sha256);
      const blob = new Blob([bytes as unknown as BlobPart], { type: 'application/octet-stream' });
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = manifest.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      setDownloadFeedback(true);
      window.setTimeout(() => setDownloadFeedback(false), 3200);
    } catch (err: any) {
      setDownloadError(err?.message || 'Unable to download the verified .vsix archive.');
    } finally {
      setIsDownloading(false);
    }
  };

  const version = manifest?.version || TYPELANG_VERSION;
  const filename = manifest?.filename || `typelang-vscode-ext-${version}.vsix`;
  const cliInstallCmd = `code --install-extension ${filename}`;
  const vscodiumInstallCmd = `codium --install-extension ${filename}`;
  const unixShaCmd = `shasum -a 256 ${filename}\n# or on Linux:\nsha256sum ${filename}`;
  const winShaCmd = `Get-FileHash .\\${filename} -Algorithm SHA256`;

  const scrollToInstall = () => {
    const el = document.getElementById('install-guide');
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 font-sans flex flex-col selection:bg-indigo-500 selection:text-white">
      {/* Three-Zone Top Bar */}
      <header className="sticky top-0 z-50 h-16 bg-slate-950/95 border-b border-slate-800/80 backdrop-blur-sm">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 h-full flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={onNavigateHome}
            className="text-lg font-bold tracking-tight text-white hover:text-indigo-300 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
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
              className="hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
            >
              Home
            </button>
            <button
              type="button"
              onClick={onNavigatePlayground}
              className="hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
            >
              Playground
            </button>
            <button
              type="button"
              onClick={onNavigateIde}
              className="hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
            >
              IDE Workspace
            </button>
            {onNavigateDownloads && (
              <button
                type="button"
                onClick={onNavigateDownloads}
                className="hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
              >
                Downloads
              </button>
            )}
            <span
              aria-current="page"
              className="text-white font-semibold border-b-2 border-indigo-400 py-1 whitespace-nowrap shrink-0"
            >
              Extension
            </span>
          </nav>

          <div className="flex items-center shrink-0">
            {manifest ? (
              <button
                type="button"
                onClick={handleDownload}
                disabled={isDownloading}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:bg-indigo-700 disabled:cursor-wait text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
              >
                <Download className="w-4 h-4 shrink-0" />
                <span>{isDownloading ? 'Downloading…' : 'Download .vsix'}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-800 text-slate-400 text-sm font-semibold whitespace-nowrap shrink-0 cursor-not-allowed"
              >
                <Download className="w-4 h-4 shrink-0" />
                <span>Download .vsix</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero Split */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pt-14 pb-16 lg:pt-20 lg:pb-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            {/* Left Copy Column */}
            <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono tabular-nums text-slate-400">
                <span>VS Code Extension</span>
                <span aria-hidden="true">·</span>
                <span>Version {version}</span>
                <span aria-hidden="true">·</span>
                <span>{manifest ? formatBytes(manifest.sizeBytes) : loadState === 'loading' ? 'Loading…' : 'Unavailable'}</span>
                <span aria-hidden="true">·</span>
                <span>{manifest?.license || 'MIT'}</span>
              </div>

              <h1
                className="font-bold tracking-tight text-white leading-[1.08]"
                style={{
                  fontSize: 'clamp(2.25rem, 4vw, 3.5rem)',
                  textWrap: 'balance',
                }}
              >
                TypeLang language support for VS Code
              </h1>

              <p className="text-base sm:text-lg text-slate-300 leading-relaxed max-w-[60ch]">
                Syntax highlighting, live incremental type checking, refactoring, and a built-in DAP debugger packaged in a single offline-ready <span className="font-mono text-slate-100">.vsix</span> installer.
              </p>

              <div className="flex flex-wrap items-center gap-4 pt-1">
                {manifest ? (
                  <button
                    type="button"
                    onClick={handleDownload}
                    disabled={isDownloading}
                    className="inline-flex items-center gap-2.5 px-6 py-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:bg-indigo-700 disabled:cursor-wait text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
                  >
                    <Download className="w-4 h-4 shrink-0" />
                    <span>{isDownloading ? 'Verifying & downloading…' : `Download ${filename}`}</span>
                  </button>
                ) : loadState === 'loading' ? (
                  <div className="h-11 w-64 rounded-lg bg-slate-800/80 animate-pulse" aria-label="Loading release metadata" />
                ) : (
                  <button
                    type="button"
                    disabled
                    className="inline-flex items-center gap-2.5 px-6 py-3 rounded-lg bg-slate-800 text-slate-400 text-sm font-semibold whitespace-nowrap shrink-0 cursor-not-allowed"
                  >
                    <Download className="w-4 h-4 shrink-0" />
                    <span>Package Unavailable</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={scrollToInstall}
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-300 hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
                >
                  <span>Install guide</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>

              {downloadFeedback && manifest && (
                <p role="status" className="text-sm text-emerald-400">
                  Verified and downloaded <span className="font-mono">{manifest.filename}</span> ({formatBytes(manifest.sizeBytes)}).
                </p>
              )}

              {downloadError && (
                <p role="alert" className="text-sm text-rose-400">
                  {downloadError}
                </p>
              )}

              {loadState === 'error' && (
                <div
                  role="alert"
                  className="p-4 rounded-xl bg-slate-900 border border-slate-800 text-sm text-slate-300 flex items-start gap-3"
                >
                  <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-medium text-white">Release manifest not found</p>
                    <p className="mt-1 text-slate-400">
                      Run <code className="font-mono text-slate-200">npm run build:vsix</code> to generate the local <code className="font-mono text-slate-200">.vsix</code> package and metadata manifest.
                    </p>
                  </div>
                </div>
              )}

              <div className="pt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                <span>Requires VS Code {manifest?.vscodeEngine || '^1.75.0'} or VSCodium</span>
                {manifest?.builtAt && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">Built {formatDate(manifest.builtAt)}</span>
                  </>
                )}
              </div>
            </div>

            {/* Right Editor Showcase Panel */}
            <div className="lg:col-span-6 flex">
              <div className="w-full rounded-xl border border-slate-800 bg-slate-900/70 flex flex-col overflow-hidden">
                {/* Editor Tab Header */}
                <div className="h-10 px-4 bg-slate-950 border-b border-slate-800 flex items-center justify-between text-xs font-mono text-slate-400">
                  <div className="flex items-center gap-2 min-w-0">
                    <Code2 className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                    <span className="text-slate-200 truncate">src/stats.tl</span>
                  </div>
                  <span className="text-slate-500 shrink-0">TypeLang</span>
                </div>

                {/* Syntax-Highlighted TypeLang Snippet + Inline Hover Card */}
                <div className="flex-1 p-5 sm:p-6 font-mono text-[13px] leading-7 text-slate-200 overflow-x-auto relative">
                  <div><span className="text-slate-500 select-none mr-4 inline-block w-4 text-right tabular-nums">1</span><span className="text-indigo-400">import</span> &#123; mean, clamp &#125; <span className="text-indigo-400">from</span> <span className="text-emerald-400">"./math"</span>;</div>
                  <div><span className="text-slate-500 select-none mr-4 inline-block w-4 text-right tabular-nums">2</span></div>
                  <div><span className="text-slate-500 select-none mr-4 inline-block w-4 text-right tabular-nums">3</span><span className="text-indigo-400">export type</span> <span className="text-sky-300">Sample</span> = &#123; label: <span className="text-amber-300">string</span>, total: <span className="text-amber-300">number</span>, count: <span className="text-amber-300">number</span> &#125;;</div>
                  <div><span className="text-slate-500 select-none mr-4 inline-block w-4 text-right tabular-nums">4</span></div>
                  <div><span className="text-slate-500 select-none mr-4 inline-block w-4 text-right tabular-nums">5</span><span className="text-indigo-400">export function</span> <span className="text-sky-200">score</span>(s: <span className="text-sky-300">Sample</span>): <span className="text-amber-300">number</span> &#123;</div>
                  <div><span className="text-slate-500 select-none mr-4 inline-block w-4 text-right tabular-nums">6</span>  <span className="text-indigo-400">let</span> avg = <span className="underline decoration-indigo-400/70 underline-offset-4">mean</span>(s.total, s.count);</div>
                  <div><span className="text-slate-500 select-none mr-4 inline-block w-4 text-right tabular-nums">7</span>  <span className="text-indigo-400">return</span> clamp(avg, <span className="text-amber-300">0</span>, <span className="text-amber-300">100</span>);</div>
                  <div><span className="text-slate-500 select-none mr-4 inline-block w-4 text-right tabular-nums">8</span>&#125;</div>

                  {/* Inline LSP Hover Tooltip Representation */}
                  <div className="mt-5 rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 text-xs leading-relaxed">
                    <div className="text-sky-300 font-mono">
                      function mean(sum: number, count: number): number
                    </div>
                    <div className="text-slate-400 font-sans mt-1">
                      Resolved from <span className="font-mono text-slate-300">src/math.tl</span> · Cached by content hash
                    </div>
                  </div>
                </div>

                {/* Quiet Editor Bottom Strip */}
                <div className="h-9 px-4 bg-slate-950 border-t border-slate-800 flex items-center justify-between text-xs font-mono text-slate-400">
                  <span>0 errors · 0 warnings</span>
                  <span className="tabular-nums">UTF-8 · LF</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Asymmetric Feature Showcase */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-14 border-t border-slate-800/80">
          <div className="max-w-2xl mb-10">
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
              Built for fast local TypeLang editing
            </h2>
            <p className="mt-2.5 text-slate-400 text-base leading-relaxed">
              The extension ships the self-contained TypeLang Language Server alongside TextMate grammars—no separate compiler install required for diagnostics and navigation.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {/* Marquee Card: Incremental LSP */}
            <article className="lg:col-span-2 p-6 sm:p-7 rounded-xl border border-slate-800 bg-slate-900/60 flex flex-col justify-between gap-6">
              <div>
                <Zap className="w-5 h-5 text-indigo-400 mb-4" />
                <h3 className="text-lg font-semibold text-white">
                  Incremental Language Server
                </h3>
                <p className="mt-2 text-sm text-slate-300 leading-relaxed max-w-[60ch]">
                  Single-line edits only recheck affected modules. Untouched files stay cached by SHA-256 content hash, and a 140ms trailing debounce (500ms max-wait cap) prevents wasted CPU during rapid typing or automated edits.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-slate-400 pt-4 border-t border-slate-800/80">
                <span>140ms debounce</span>
                <span aria-hidden="true">·</span>
                <span>500ms max-wait</span>
                <span aria-hidden="true">·</span>
                <span>Content-hash cutoff</span>
              </div>
            </article>

            {/* Cross-File Navigation & Refactoring */}
            <article className="p-6 rounded-xl border border-slate-800 bg-slate-900/60 flex flex-col justify-between gap-6">
              <div>
                <GitBranch className="w-5 h-5 text-indigo-400 mb-4" />
                <h3 className="text-lg font-semibold text-white">
                  Refactoring &amp; quick fixes
                </h3>
                <p className="mt-2 text-sm text-slate-300 leading-relaxed">
                  Rename symbols across files, find all references, inspect parameter signature help, format documents, and apply quick fixes including missing imports.
                </p>
              </div>
              <div className="text-xs font-mono text-slate-400 pt-4 border-t border-slate-800/80">
                Rename · References · Quick Fixes · Format
              </div>
            </article>

            {/* TextMate Syntax */}
            <article className="p-6 rounded-xl border border-slate-800 bg-slate-900/60">
              <FileCode className="w-5 h-5 text-indigo-400 mb-4" />
              <h3 className="text-base font-semibold text-white">
                TextMate grammar
              </h3>
              <p className="mt-2 text-sm text-slate-300 leading-relaxed">
                Theme-adaptive highlighting for <span className="font-mono text-slate-200">.tl</span> files covering GADTs, pattern matching, generics, comments, auto-closing brackets, and code folding.
              </p>
            </article>

            {/* Workspace & Manifests */}
            <article className="p-6 rounded-xl border border-slate-800 bg-slate-900/60">
              <FolderKanban className="w-5 h-5 text-indigo-400 mb-4" />
              <h3 className="text-base font-semibold text-white">
                Manifest aware
              </h3>
              <p className="mt-2 text-sm text-slate-300 leading-relaxed">
                Watches <span className="font-mono text-slate-200">typelang.toml</span>, <span className="font-mono text-slate-200">typelang.jsonc</span>, and <span className="font-mono text-slate-200">typelang.lock</span> so dependency and alias edits refresh cleanly.
              </p>
            </article>

            {/* Integrated DAP Debugger */}
            <article className="p-6 rounded-xl border border-slate-800 bg-slate-900/60">
              <ShieldCheck className="w-5 h-5 text-indigo-400 mb-4" />
              <h3 className="text-base font-semibold text-white">
                Integrated DAP debugger
              </h3>
              <p className="mt-2 text-sm text-slate-300 leading-relaxed">
                Press <span className="font-mono text-slate-200">F5</span> to step through source code with conditional and exception breakpoints, call stacks, scopes, hover evaluation, and Watch expressions.
              </p>
            </article>
          </div>
        </section>

        {/* Interactive Install Guide */}
        <section id="install-guide" className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-14 border-t border-slate-800/80 scroll-mt-20">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-8">
            <div>
              <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
                Install the extension
              </h2>
              <p className="mt-2 text-slate-400 text-base">
                Download <span className="font-mono text-slate-200">{filename}</span> and install using your preferred method.
              </p>
            </div>

            <div
              role="tablist"
              aria-label="Installation method"
              className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-900 border border-slate-800 self-start sm:self-auto"
            >
              {[
                { id: 'cli', label: 'CLI Install', icon: Terminal },
                { id: 'ui', label: 'VS Code UI', icon: Monitor },
                { id: 'verify', label: 'Verify SHA-256', icon: ShieldCheck },
              ].map(({ id, label, icon: Icon }) => {
                const active = installMethod === id;
                return (
                  <button
                    key={id}
                    role="tab"
                    type="button"
                    aria-selected={active}
                    onClick={() => setInstallMethod(id as 'cli' | 'ui' | 'verify')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                      active
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-6 sm:p-7">
            {installMethod === 'cli' && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-sm font-semibold text-white mb-2">
                    Visual Studio Code
                  </h3>
                  <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-lg bg-slate-950 border border-slate-800 font-mono text-sm text-slate-200">
                    <code className="overflow-x-auto whitespace-nowrap">{cliInstallCmd}</code>
                    <button
                      type="button"
                      onClick={() => handleCopy('cli-code', cliInstallCmd)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-sans font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                    >
                      {copiedKey === 'cli-code' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedKey === 'cli-code' ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                </div>

                <div>
                  <h3 className="text-sm font-semibold text-white mb-2">
                    VSCodium
                  </h3>
                  <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-lg bg-slate-950 border border-slate-800 font-mono text-sm text-slate-200">
                    <code className="overflow-x-auto whitespace-nowrap">{vscodiumInstallCmd}</code>
                    <button
                      type="button"
                      onClick={() => handleCopy('cli-codium', vscodiumInstallCmd)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-sans font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                    >
                      {copiedKey === 'cli-codium' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedKey === 'cli-codium' ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                </div>

                <p className="text-sm text-slate-400">
                  Reload your editor window if prompted, then open any <code className="font-mono text-slate-200">.tl</code> file to activate syntax highlighting and the incremental language server.
                </p>
              </div>
            )}

            {installMethod === 'ui' && (
              <ol className="space-y-4 text-sm text-slate-300 leading-relaxed">
                <li className="flex items-start gap-4">
                  <span className="font-mono text-indigo-400 font-semibold tabular-nums shrink-0 mt-0.5">01</span>
                  <div>
                    <p className="font-medium text-white">Download the installer</p>
                    <p className="text-slate-400 mt-0.5">Save <span className="font-mono text-slate-200">{filename}</span> to your computer using the Download .vsix button above.</p>
                  </div>
                </li>
                <li className="flex items-start gap-4">
                  <span className="font-mono text-indigo-400 font-semibold tabular-nums shrink-0 mt-0.5">02</span>
                  <div>
                    <p className="font-medium text-white">Open the Extensions sidebar</p>
                    <p className="text-slate-400 mt-0.5">Press <kbd className="font-mono text-xs px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-200">Ctrl+Shift+X</kbd> (or <kbd className="font-mono text-xs px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-200">Cmd+Shift+X</kbd> on macOS).</p>
                  </div>
                </li>
                <li className="flex items-start gap-4">
                  <span className="font-mono text-indigo-400 font-semibold tabular-nums shrink-0 mt-0.5">03</span>
                  <div>
                    <p className="font-medium text-white">Choose Install from VSIX</p>
                    <p className="text-slate-400 mt-0.5">Open the <span className="font-mono text-slate-200">...</span> overflow menu at the top right of the Extensions panel, select <strong className="text-slate-100 font-medium">Install from VSIX...</strong>, and pick the downloaded file.</p>
                  </div>
                </li>
                <li className="flex items-start gap-4">
                  <span className="font-mono text-indigo-400 font-semibold tabular-nums shrink-0 mt-0.5">04</span>
                  <div>
                    <p className="font-medium text-white">Open a TypeLang project</p>
                    <p className="text-slate-400 mt-0.5">Open any <code className="font-mono text-slate-200">.tl</code> file (or folder with <code className="font-mono text-slate-200">typelang.toml</code>) to activate the TypeLang Language Server.</p>
                  </div>
                </li>
              </ol>
            )}

            {installMethod === 'verify' && (
              <div className="space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm text-slate-300">
                    Compare the downloaded file digest against the release SHA-256 checksum.
                  </p>
                  <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-950 border border-slate-800">
                    <button
                      type="button"
                      onClick={() => setVerifyPlatform('unix')}
                      className={`px-2.5 py-1 rounded text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        verifyPlatform === 'unix' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      macOS / Linux
                    </button>
                    <button
                      type="button"
                      onClick={() => setVerifyPlatform('windows')}
                      className={`px-2.5 py-1 rounded text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        verifyPlatform === 'windows' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Windows PowerShell
                    </button>
                  </div>
                </div>

                <div className="flex items-start justify-between gap-3 px-4 py-3 rounded-lg bg-slate-950 border border-slate-800 font-mono text-sm text-slate-200">
                  <pre className="overflow-x-auto whitespace-pre-wrap break-all">{verifyPlatform === 'unix' ? unixShaCmd : winShaCmd}</pre>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy('verify-cmd', verifyPlatform === 'unix' ? unixShaCmd : winShaCmd)
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-sans font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {copiedKey === 'verify-cmd' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedKey === 'verify-cmd' ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>

                <div>
                  <div className="text-xs text-slate-400 mb-1.5">Expected SHA-256 checksum</div>
                  <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-lg bg-slate-950 border border-slate-800 font-mono text-xs text-slate-200 tabular-nums">
                    <code className="break-all">{manifest?.sha256 || 'Unavailable'}</code>
                    {manifest?.sha256 && (
                      <button
                        type="button"
                        onClick={() => handleCopy('verify-hash', manifest.sha256)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-sans font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                      >
                        {copiedKey === 'verify-hash' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedKey === 'verify-hash' ? 'Copied' : 'Copy'}</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Changelog */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-14 border-t border-slate-800/80">
          <div className="max-w-2xl mb-10">
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
              Changelog
            </h2>
            <p className="mt-2 text-slate-400 text-base">
              Release history for the packaged TypeLang VS Code extension.
            </p>
          </div>

          <div className="space-y-8">
            {(manifest?.releaseNotes || []).map(group => (
              <article
                key={group.version}
                className="grid grid-cols-1 md:grid-cols-12 gap-4 md:gap-8 pb-8 border-b border-slate-800/60 last:border-b-0 last:pb-0"
              >
                <div className="md:col-span-3">
                  <div className="text-lg font-mono font-semibold text-white tabular-nums">
                    v{group.version}
                  </div>
                  <div className="text-xs font-mono text-slate-400 mt-1 tabular-nums">
                    {formatDate(group.date)}
                  </div>
                </div>
                <div className="md:col-span-9 space-y-3">
                  <p className="text-base font-medium text-slate-100 leading-relaxed">
                    {group.summary}
                  </p>
                  <ul className="space-y-2 text-sm text-slate-300 leading-relaxed list-disc pl-5">
                    {group.changes.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
              </article>
            ))}

            {!manifest && loadState === 'loading' && (
              <div className="h-28 rounded-xl bg-slate-900/60 border border-slate-800 animate-pulse" />
            )}
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-800/80 bg-slate-950">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-slate-400">
          <div className="flex items-center gap-3">
            <span className="font-semibold text-slate-200">TypeLang</span>
            <span aria-hidden="true">·</span>
            <span>MIT License</span>
            <span aria-hidden="true">·</span>
            <span>VS Code {manifest?.vscodeEngine || '^1.75.0'}</span>
          </div>
          <div className="flex items-center gap-5">
            <button type="button" onClick={onNavigateHome} className="hover:text-white transition-colors cursor-pointer">
              Home
            </button>
            <button type="button" onClick={onNavigatePlayground} className="hover:text-white transition-colors cursor-pointer">
              Playground
            </button>
            <button type="button" onClick={onNavigateIde} className="hover:text-white transition-colors cursor-pointer">
              IDE Workspace
            </button>
            {onOpenSpec && (
              <button type="button" onClick={onOpenSpec} className="hover:text-white transition-colors cursor-pointer">
                Language Spec
              </button>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
};
