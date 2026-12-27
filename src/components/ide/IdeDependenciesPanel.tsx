import React, { useMemo, useState } from 'react';
import {
  Package,
  PackagePlus,
  RefreshCw,
  ArrowUpCircle,
  Trash2,
  Lock,
  AlertCircle,
  CheckCircle2,
  FolderCheck,
} from 'lucide-react';
import { VirtualSystemHost } from '../../lang/vfs';
import {
  findManifestInHost,
  parseLockfile,
  parseGitDependencySpec,
  LOCKFILE_FILENAME,
  DependencySpec,
} from '../../lang/manifest';
import { defaultBrowserCheckOutdated, OutdatedProxyItem } from '../../lang/browser_cli';

interface IdeDependenciesPanelProps {
  host: VirtualSystemHost;
  projectRoot: string;
  fsVersion: number;
  isCliBusy: boolean;
  onInstallPrompt: () => void;
  onUpdateDependency: (target?: string) => void;
  onRemoveDependency: (alias: string) => void;
  onOpenManifest: (absPath: string) => void;
}

interface DeclaredDepRow {
  alias: string;
  spec: DependencySpec;
  canonical: string;
  requestedRef?: string;
  lockedCommit?: string;
  integrity?: string;
  isVendored: boolean;
  parseError?: string;
}

export const IdeDependenciesPanel: React.FC<IdeDependenciesPanelProps> = ({
  host,
  projectRoot,
  fsVersion,
  isCliBusy,
  onInstallPrompt,
  onUpdateDependency,
  onRemoveDependency,
  onOpenManifest,
}) => {
  const [isChecking, setIsChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [outdatedMap, setOutdatedMap] = useState<Record<string, OutdatedProxyItem>>({});

  const { manifestPath, manifestFilename, declaredDeps, transitiveDeps } = useMemo(() => {
    const manifestRes = findManifestInHost(host, projectRoot);
    const lockPath = host.resolvePath(projectRoot, LOCKFILE_FILENAME);
    let lockPackages: Record<string, { canonical: string; commit: string; integrity: string; requestedRef?: string }> = {};
    if (host.fileExists(lockPath)) {
      const rawLock = host.readFile(lockPath);
      if (rawLock) {
        try {
          lockPackages = parseLockfile(rawLock).packages || {};
        } catch {
          lockPackages = {};
        }
      }
    }

    const declared: DeclaredDepRow[] = [];
    const directCanonicals = new Set<string>();

    if (manifestRes?.manifest.dependencies) {
      for (const [alias, spec] of Object.entries(manifestRes.manifest.dependencies)) {
        try {
          const parsed = parseGitDependencySpec(spec);
          directCanonicals.add(parsed.canonicalKey);
          const locked = lockPackages[parsed.canonicalKey];
          const vendorDir = host.resolvePath(projectRoot, `vendor/${parsed.canonicalKey}`);
          declared.push({
            alias,
            spec,
            canonical: parsed.canonicalKey,
            requestedRef: parsed.requestedRef?.value,
            lockedCommit: locked?.commit,
            integrity: locked?.integrity,
            isVendored: host.isDirectory(vendorDir),
          });
        } catch (err: any) {
          declared.push({
            alias,
            spec,
            canonical: typeof spec === 'string' ? spec : spec.git,
            isVendored: false,
            parseError: err?.message || 'Invalid dependency spec',
          });
        }
      }
    }

    const transitive = Object.values(lockPackages)
      .filter(pkg => !directCanonicals.has(pkg.canonical))
      .map(pkg => ({
        canonical: pkg.canonical,
        commit: pkg.commit,
        integrity: pkg.integrity,
        isVendored: host.isDirectory(host.resolvePath(projectRoot, `vendor/${pkg.canonical}`)),
      }))
      .sort((a, b) => a.canonical.localeCompare(b.canonical));

    return {
      manifestPath: manifestRes?.filePath ?? null,
      manifestFilename: manifestRes?.filename ?? null,
      declaredDeps: declared.sort((a, b) => a.alias.localeCompare(b.alias)),
      transitiveDeps: transitive,
    };
  }, [host, projectRoot, fsVersion]);

  const handleCheckOutdated = async () => {
    const valid = declaredDeps.filter(d => !d.parseError);
    if (valid.length === 0) return;
    setIsChecking(true);
    setCheckError(null);
    try {
      const results = await defaultBrowserCheckOutdated(
        valid.map(d => ({ alias: d.alias, spec: d.spec }))
      );
      const next: Record<string, OutdatedProxyItem> = {};
      for (const item of results) {
        if (item.alias) next[item.alias] = item;
        else if (item.canonical) next[item.canonical] = item;
      }
      setOutdatedMap(next);
    } catch (err: any) {
      setCheckError(err?.message || 'Failed to check remote updates.');
    } finally {
      setIsChecking(false);
    }
  };

  const outdatedCount = declaredDeps.filter(d => {
    const r = outdatedMap[d.alias] || outdatedMap[d.canonical];
    return Boolean(r?.latestCommit && d.lockedCommit && r.latestCommit.toLowerCase() !== d.lockedCommit.toLowerCase());
  }).length;

  return (
    <div className="h-full flex flex-col bg-[#0b1120] border-r border-slate-800 select-none">
      {/* Toolbar */}
      <div className="p-2.5 border-b border-slate-800 space-y-2 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <Package className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            <span className="text-xs font-semibold text-slate-200 truncate">Dependencies</span>
          </div>
          {manifestFilename && manifestPath && (
            <button
              type="button"
              onClick={() => onOpenManifest(manifestPath)}
              className="text-[10px] font-mono text-slate-400 hover:text-sky-300 cursor-pointer truncate"
              title={`Open ${manifestFilename}`}
            >
              {manifestFilename}
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onInstallPrompt}
            disabled={isCliBusy}
            className="flex-1 h-7 px-2 rounded bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <PackagePlus className="w-3 h-3 shrink-0" />
            <span>Pull Git / Gist</span>
          </button>
          <button
            type="button"
            onClick={handleCheckOutdated}
            disabled={isChecking || isCliBusy || declaredDeps.length === 0}
            title="Check remote Git refs for newer commits"
            className="h-7 px-2 rounded border border-slate-800 bg-[#0f172a] hover:bg-slate-800 text-slate-300 hover:text-white text-[11px] flex items-center gap-1 cursor-pointer disabled:opacity-50 shrink-0"
          >
            <RefreshCw className={`w-3 h-3 ${isChecking ? 'animate-spin' : ''}`} />
            <span>Check</span>
          </button>
        </div>

        {outdatedCount > 0 && (
          <button
            type="button"
            onClick={() => onUpdateDependency()}
            disabled={isCliBusy}
            className="w-full h-7 px-2 rounded border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <ArrowUpCircle className="w-3.5 h-3.5 shrink-0" />
            <span className="tabular-nums">Update {outdatedCount} Outdated</span>
          </button>
        )}

        {checkError && (
          <div className="text-[11px] text-rose-400 font-mono break-words leading-snug">
            {checkError}
          </div>
        )}
      </div>

      {/* Dependency Lists */}
      <div className="flex-1 overflow-y-auto p-2 space-y-3">
        {!manifestPath ? (
          <div className="px-2 py-4 text-xs text-slate-500 leading-relaxed">
            No <span className="font-mono text-slate-400">typelang.toml</span> or{' '}
            <span className="font-mono text-slate-400">typelang.jsonc</span> found. Run{' '}
            <span className="font-mono text-sky-400">typelang init</span> in the terminal first.
          </div>
        ) : declaredDeps.length === 0 ? (
          <div className="px-2 py-4 text-xs text-slate-500 leading-relaxed">
            No external Git or GitHub Gist dependencies declared yet. Click{' '}
            <span className="text-slate-300 font-medium">Pull Git / Gist</span> to add one.
          </div>
        ) : (
          <div className="space-y-1.5">
            <div className="px-1 flex items-center justify-between text-[10px] font-mono uppercase tracking-wide text-slate-500">
              <span>Direct</span>
              <span className="tabular-nums">{declaredDeps.length}</span>
            </div>
            {declaredDeps.map(dep => {
              const remote = outdatedMap[dep.alias] || outdatedMap[dep.canonical];
              const isOutdated = Boolean(
                remote?.latestCommit &&
                  dep.lockedCommit &&
                  remote.latestCommit.toLowerCase() !== dep.lockedCommit.toLowerCase()
              );
              const isUpToDate = Boolean(
                remote?.latestCommit &&
                  dep.lockedCommit &&
                  remote.latestCommit.toLowerCase() === dep.lockedCommit.toLowerCase()
              );

              return (
                <div
                  key={dep.alias}
                  className="p-2 rounded bg-[#0f172a] border border-slate-800 space-y-1.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-100 truncate">
                        {dep.alias}
                      </div>
                      <div className="text-[10px] font-mono text-slate-500 truncate" title={dep.canonical}>
                        {dep.canonical}
                      </div>
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onUpdateDependency(dep.alias)}
                        disabled={isCliBusy}
                        title={`Update ${dep.alias}`}
                        aria-label={`Update ${dep.alias}`}
                        className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-sky-300 cursor-pointer disabled:opacity-40"
                      >
                        <ArrowUpCircle className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemoveDependency(dep.alias)}
                        disabled={isCliBusy}
                        title={`Remove ${dep.alias}`}
                        aria-label={`Remove ${dep.alias}`}
                        className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-rose-400 cursor-pointer disabled:opacity-40"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] font-mono tabular-nums text-slate-400">
                    {dep.requestedRef && (
                      <span className="text-sky-400 truncate max-w-[120px]">
                        {dep.requestedRef}
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1">
                      <Lock className="w-2.5 h-2.5 text-amber-400" />
                      <span>{dep.lockedCommit ? dep.lockedCommit.slice(0, 7) : 'unlocked'}</span>
                    </span>
                    {dep.isVendored && (
                      <span className="inline-flex items-center gap-1 text-emerald-400" title="Vendored in ./vendor/">
                        <FolderCheck className="w-2.5 h-2.5" />
                        <span>vendor</span>
                      </span>
                    )}
                  </div>

                  {dep.parseError && (
                    <div className="text-[10px] font-mono text-rose-400 flex items-center gap-1">
                      <AlertCircle className="w-3 h-3 shrink-0" />
                      <span className="truncate">{dep.parseError}</span>
                    </div>
                  )}
                  {remote?.error && (
                    <div className="text-[10px] font-mono text-rose-400 truncate" title={remote.error}>
                      {remote.error}
                    </div>
                  )}
                  {isOutdated && remote?.latestCommit && (
                    <div className="text-[10px] font-mono text-amber-300 tabular-nums">
                      outdated → {remote.latestCommit.slice(0, 7)}
                    </div>
                  )}
                  {isUpToDate && (
                    <div className="text-[10px] font-mono text-emerald-400 flex items-center gap-1">
                      <CheckCircle2 className="w-2.5 h-2.5" />
                      <span>up to date</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {transitiveDeps.length > 0 && (
          <div className="space-y-1.5 pt-2 border-t border-slate-800/80">
            <div className="px-1 flex items-center justify-between text-[10px] font-mono uppercase tracking-wide text-slate-500">
              <span>Transitive (locked)</span>
              <span className="tabular-nums">{transitiveDeps.length}</span>
            </div>
            {transitiveDeps.map(pkg => (
              <div
                key={pkg.canonical}
                className="px-2 py-1.5 rounded bg-[#0f172a]/70 border border-slate-800/80 space-y-0.5"
              >
                <div className="text-[11px] font-mono text-slate-300 truncate" title={pkg.canonical}>
                  {pkg.canonical}
                </div>
                <div className="flex items-center gap-2 text-[10px] font-mono tabular-nums text-slate-500">
                  <span>@{pkg.commit.slice(0, 7)}</span>
                  {pkg.isVendored && <span className="text-emerald-400/80">vendor</span>}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
