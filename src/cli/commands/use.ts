// ============================================================================
// TypeLang CLI - Command: use
// List, switch, pin to project, remove, and prune installed TypeLang versions.
// ============================================================================

import path from 'path';
import chalk from 'chalk';
import { Command, CommandContext } from '../types';
import {
  ArtifactId,
  VersionCatalogEntry,
  assertValidVersion,
  buildVersionCatalog,
  fetchRemoteReleases,
  formatBytes,
  getManagedActiveVersion,
  getReleaseRepo,
  installReleaseVersion,
  isVersionInstalled,
  listInstalledVersions,
  pruneVersions,
  removeVersion,
  resolveProjectPin,
  resolveRemoteVersion,
  switchToVersion,
} from '../version_manager';
import {
  analyzeProjectCompatibility,
  applyProjectTypeLangUpdate,
  renderCompatibilityReport,
} from '../project_upgrade';
import { PromptSession, SelectableItem, isInteractiveTerminal } from '../prompts';
import { TYPELANG_VERSION } from '../../lang/version';
import { icons } from '../terminal';

function collectOptionalArtifacts(flags: Record<string, string | boolean | number>): ArtifactId[] {
  if (flags.all) return ['cli', 'native', 'wasm-wasi', 'wasm-js'];
  const set = new Set<ArtifactId>(['cli']);
  if (flags.native) set.add('native');
  if (flags.wasm) {
    set.add('wasm-wasi');
    set.add('wasm-js');
  }
  if (flags['wasm-wasi']) set.add('wasm-wasi');
  if (flags['wasm-js']) set.add('wasm-js');
  return Array.from(set);
}

export const useCommand: Command = {
  name: 'use',
  aliases: ['versions'],
  description: 'List, switch, pin to project, remove, or prune installed TypeLang versions',
  usage: 'typelang use [version|project] [options]',
  examples: [
    'typelang use',
    'typelang use --remote',
    'typelang use 0.7.0',
    'typelang use 0.7.0 --install --native',
    'typelang use 0.7.0 --pin',
    'typelang use 0.7.0 --pin --dotfile',
    'typelang use project --install',
    'typelang use --remove 0.6.0',
    'typelang use --prune --keep 2'
  ],
  options: [
    {
      name: 'list',
      short: 'l',
      type: 'boolean',
      description: 'List installed TypeLang versions'
    },
    {
      name: 'remote',
      short: 'r',
      type: 'boolean',
      description: 'List available remote releases alongside local install status'
    },
    {
      name: 'install',
      short: 'i',
      type: 'boolean',
      description: 'Download and install the target version if not cached locally'
    },
    {
      name: 'interactive',
      short: 's',
      type: 'boolean',
      description: 'Interactively choose from installed and remote TypeLang versions'
    },
    {
      name: 'pin',
      type: 'boolean',
      description: 'Pin the version in the project manifest (or .typelang-version if none)'
    },
    {
      name: 'dotfile',
      type: 'boolean',
      description: 'When used with --pin, write to .typelang-version'
    },
    {
      name: 'manifest',
      type: 'boolean',
      description: 'When used with --pin, write to typelang.toml / typelang.jsonc / typelang.json'
    },
    {
      name: 'sync-pins',
      type: 'boolean',
      description: 'When used with --pin, keep both manifest and .typelang-version synchronized'
    },
    {
      name: 'explain',
      type: 'boolean',
      description: 'Run project version compatibility checks with detailed explanations'
    },
    {
      name: 'remove',
      type: 'string',
      description: 'Remove a specific inactive installed version'
    },
    {
      name: 'prune',
      type: 'boolean',
      description: 'Remove older inactive versions (never removes the active version)'
    },
    {
      name: 'keep',
      type: 'number',
      description: 'Number of versions to keep when running --prune (default: 1)',
      default: 1
    },
    {
      name: 'native',
      type: 'boolean',
      description: 'Include native Linux x64 binary when used with --install'
    },
    {
      name: 'wasm-wasi',
      type: 'boolean',
      description: 'Include WASI WebAssembly module when used with --install'
    },
    {
      name: 'wasm-js',
      type: 'boolean',
      description: 'Include freestanding WebAssembly module when used with --install'
    },
    {
      name: 'wasm',
      type: 'boolean',
      description: 'Shorthand for --wasm-wasi --wasm-js when used with --install'
    },
    {
      name: 'all',
      type: 'boolean',
      description: 'Include all optional artifacts when used with --install'
    },
    {
      name: 'json',
      type: 'boolean',
      description: 'Output machine-readable JSON'
    }
  ],
  async execute(ctx: CommandContext): Promise<number> {
    const outStream = ctx.stdout ?? process.stdout;
    const inStream = ctx.stdin ?? process.stdin;
    const writeLine = (line = '') => outStream.write(`${line}\n`);
    const wantsJson = Boolean(ctx.flags.json);
    const wantsExplain = Boolean(ctx.flags.explain);
    const wantsInteractive = Boolean(ctx.flags.interactive || ctx.flags.s);
    const projectPin = resolveProjectPin(ctx.cwd);
    const pinnedVer = projectPin.active?.version ?? null;
    let rawTarget = ctx.args[0];

    const session = (!wantsJson && (wantsInteractive || isInteractiveTerminal({ input: inStream, output: outStream })))
      ? new PromptSession({ input: inStream, output: outStream })
      : null;

    try {
      // 1. Remove specific version
      if (typeof ctx.flags.remove === 'string' && ctx.flags.remove.trim()) {
        const res = removeVersion(ctx.flags.remove, { pinnedVersion: pinnedVer });
        if (wantsJson) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(
            chalk.green(`${icons.success} Removed TypeLang v${res.version}`) +
            chalk.dim(` (reclaimed ${formatBytes(res.reclaimedBytes)})`)
          );
          for (const w of res.warnings) {
            console.warn(chalk.yellow(`  ${icons.warning} ${w}`));
          }
        }
        return 0;
      }

      // 2. Prune old inactive versions
      if (ctx.flags.prune) {
        const keep = typeof ctx.flags.keep === 'number' && Number.isFinite(ctx.flags.keep)
          ? ctx.flags.keep
          : 1;
        const res = pruneVersions(keep, { pinnedVersion: pinnedVer });
        if (wantsJson) {
          console.log(JSON.stringify(res, null, 2));
        } else if (res.removed.length === 0) {
          console.log(chalk.green(`${icons.success} Nothing to prune (keeping ${res.kept.length} version(s)).`));
        } else {
          console.log(
            chalk.green(`${icons.success} Pruned ${res.removed.length} version(s): `) +
            res.removed.map(v => `v${v}`).join(', ') +
            chalk.dim(` (reclaimed ${formatBytes(res.reclaimedBytes)})`)
          );
          for (const w of res.warnings) {
            console.warn(chalk.yellow(`  ${icons.warning} ${w}`));
          }
        }
        return 0;
      }

      // 3. List remote releases
      if (ctx.flags.remote) {
        const { releases, source, fallbackReason } = await fetchRemoteReleases();
        const active = getManagedActiveVersion() || TYPELANG_VERSION;
        const rows = releases.map(r => ({
          version: r.version,
          tag: r.tag,
          source: r.source,
          installed: isVersionInstalled(r.version),
          active: active === r.version,
          pinned: pinnedVer === r.version,
          artifacts: Object.keys(r.assets),
          publishedAt: r.publishedAt,
        }));

        if (wantsJson) {
          console.log(JSON.stringify({ repo: getReleaseRepo(), source, fallbackReason, releases: rows }, null, 2));
          return 0;
        }

        console.log(chalk.bold.hex('#38bdf8')(`\nAvailable TypeLang Releases (${getReleaseRepo()} · ${source})\n`));
        if (fallbackReason) {
          console.log(chalk.dim(`  Source note: ${fallbackReason}\n`));
        }
        for (const r of rows) {
          const mark = r.active ? chalk.green('*') : ' ';
          const badges: string[] = [];
          if (r.active) badges.push(chalk.green('[active]'));
          if (r.installed) badges.push(chalk.cyan('[cached]'));
          else badges.push(chalk.dim('[remote]'));
          if (r.pinned) badges.push(chalk.yellow('[pinned]'));
          const dateStr = r.publishedAt ? chalk.dim(r.publishedAt.slice(0, 10)) : '';
          const artStr = r.artifacts.length > 0 ? chalk.dim(`(${r.artifacts.join(', ')})`) : '';
          console.log(`  ${mark} v${r.version.padEnd(10)} ${badges.join(' ')} ${artStr} ${dateStr}`.trimEnd());
        }
        return 0;
      }

      // 3b. Interactive version picker (--interactive / -s)
      if (wantsInteractive && !rawTarget) {
        if (!session) {
          throw new Error('Interactive mode requires a terminal or input stream (omit --json).');
        }
        const catalog = await buildVersionCatalog(ctx.cwd, { offlineFallback: true });
        if (catalog.entries.length === 0) {
          throw new Error('No installed or remote TypeLang versions available.');
        }
        const maxLen = Math.max(8, ...catalog.entries.map(e => e.version.length + 1));
        const items: SelectableItem<VersionCatalogEntry>[] = catalog.entries.map(e => {
          const badges: string[] = [];
          if (e.isLatest) badges.push(chalk.green('[latest]'));
          if (e.isActive) badges.push(chalk.cyan('[active]'));
          if (e.isInstalled) badges.push(chalk.blue('[installed]'));
          else badges.push(chalk.dim('[remote]'));
          if (e.isPinned) badges.push(chalk.yellow('[pinned]'));
          return {
            id: e.version,
            label: `v${e.version}`.padEnd(maxLen),
            badges,
            meta: [e.publishedAt?.slice(0, 10) || e.installedAt?.slice(0, 10) || '', `(${e.availableArtifacts.join(', ')})`].filter(Boolean).join(' · '),
            searchText: `${e.version} ${e.notes || ''}`,
            value: e,
          };
        });
        const picked = await session.select({
          title: `Switch TypeLang Version (${getReleaseRepo()})`,
          subtitle: `Active: v${catalog.activeVersion}` + (catalog.pinnedVersion ? ` · Project pin: v${catalog.pinnedVersion}` : ''),
          items,
          initialIndex: Math.max(0, catalog.entries.findIndex(e => e.isActive)),
        });
        if (!picked) {
          writeLine(chalk.dim('Cancelled.'));
          return 0;
        }
        rawTarget = picked.value.version;
        if (!picked.value.isInstalled && !ctx.flags.install) {
          const confirmInstall = await session.confirm(
            `TypeLang v${rawTarget} is not installed locally. Download & activate it now?`,
            { defaultYes: true }
          );
          if (!confirmInstall) {
            writeLine(chalk.dim('Cancelled.'));
            return 0;
          }
          ctx.flags.install = true;
        }
      }

      // 4. Pin-only (e.g. `typelang use --pin` pins current active version)
      if (!rawTarget && ctx.flags.pin) {
        const activeVer = getManagedActiveVersion() || TYPELANG_VERSION;
        const mode = ctx.flags['sync-pins']
          ? 'sync'
          : ctx.flags.dotfile
          ? 'dotfile'
          : ctx.flags.manifest
          ? 'manifest'
          : 'auto';
        const pinUpdate = applyProjectTypeLangUpdate(ctx.cwd, activeVer, mode);
        const primary = pinUpdate.updatedFiles[0];
        const report = analyzeProjectCompatibility(ctx.cwd, {
          targetVersion: activeVer,
          checkSources: true,
        });
        if (wantsJson) {
          writeLine(JSON.stringify({ ok: true, pinned: primary, pinUpdate, compatibility: report }, null, 2));
        } else {
          for (const updated of pinUpdate.updatedFiles) {
            const rel = path.relative(ctx.cwd, updated.filePath) || path.basename(updated.filePath);
            writeLine(chalk.green(`${icons.success} Pinned project to TypeLang v${updated.version} in ${chalk.bold(rel)}`));
          }
          if (wantsExplain || report.issues.length > 0) {
            renderCompatibilityReport(report, { explain: wantsExplain, cwd: ctx.cwd, writeLine });
          }
        }
        return 0;
      }

      // 4b. Explain-only check (`typelang use --explain`)
      if (!rawTarget && wantsExplain && !ctx.flags.list) {
        const activeVer = getManagedActiveVersion() || TYPELANG_VERSION;
        const report = analyzeProjectCompatibility(ctx.cwd, {
          targetVersion: pinnedVer || activeVer,
          checkSources: true,
        });
        if (wantsJson) {
          writeLine(JSON.stringify({ ok: true, compatibility: report }, null, 2));
        } else {
          renderCompatibilityReport(report, { explain: true, cwd: ctx.cwd, writeLine });
        }
        return 0;
      }

      // 5. List installed versions (no target or --list)
      if (!rawTarget || ctx.flags.list) {
        const versions = listInstalledVersions(pinnedVer);
        const runningActive = getManagedActiveVersion() || TYPELANG_VERSION;

        if (wantsJson) {
          console.log(JSON.stringify({
            activeVersion: runningActive,
            pinnedVersion: pinnedVer,
            pinSource: projectPin.active?.filePath ?? null,
            pinConflict: projectPin.conflict,
            pinWarning: projectPin.warning ?? null,
            versions,
          }, null, 2));
          return 0;
        }

        console.log(chalk.bold.hex('#38bdf8')('\nInstalled TypeLang Versions\n'));
        if (versions.length === 0) {
          console.log(chalk.dim('  No managed versions installed yet in TYPELANG_HOME.'));
          console.log(chalk.dim(`  Currently running bundled/source v${runningActive}.`));
          console.log(chalk.dim('  Run `typelang upgrade` to install a managed release.'));
        } else {
          for (const entry of versions) {
            const mark = entry.active ? chalk.green('*') : ' ';
            const badges: string[] = [];
            if (entry.active) badges.push(chalk.green('[active]'));
            if (entry.pinned) badges.push(chalk.yellow('[pinned]'));
            const arts = entry.artifacts.length > 0 ? chalk.cyan(entry.artifacts.join(', ')) : chalk.dim('cli');
            const size = chalk.dim(formatBytes(entry.sizeBytes));
            const date = entry.installedAt ? chalk.dim(entry.installedAt.slice(0, 10)) : '';
            console.log(`  ${mark} v${entry.version.padEnd(10)} ${arts.padEnd(26)} ${size.padEnd(16)} ${date} ${badges.join(' ')}`.trimEnd());
          }
        }

        if (projectPin.active) {
          const rel = path.relative(ctx.cwd, projectPin.active.filePath) || path.basename(projectPin.active.filePath);
          if (pinnedVer && pinnedVer !== runningActive) {
            console.log(
              chalk.yellow(`\n${icons.warning} Project pins v${pinnedVer} (${rel}), active is v${runningActive}.`)
            );
            const fix = isVersionInstalled(pinnedVer) ? `typelang use ${pinnedVer}` : `typelang use ${pinnedVer} --install`;
            console.log(chalk.dim(`  Run \`${fix}\` to align.`));
          } else if (pinnedVer) {
            console.log(chalk.dim(`\n  Project pin: v${pinnedVer} (${rel}) — matched`));
          }
          if (projectPin.warning) {
            console.log(chalk.yellow(`  ${icons.warning} ${projectPin.warning}`));
          }
        }
        return 0;
      }

      // 6. Switch to target version (or `project`)
      let targetVersion: string;
      if (rawTarget === 'project') {
        if (!projectPin.active?.version) {
          throw new Error(
            projectPin.warning ||
            'No project version pin found (.typelang-version or `typelang` field in manifest).'
          );
        }
        targetVersion = projectPin.active.version;
      } else {
        targetVersion = assertValidVersion(rawTarget, 'version');
      }

      let installedNow = false;
      const warnings: string[] = [];

      if (!isVersionInstalled(targetVersion)) {
        if (!ctx.flags.install) {
          throw new Error(
            `TypeLang v${targetVersion} is not installed locally. ` +
            `Run 'typelang use ${targetVersion} --install' or 'typelang upgrade ${targetVersion}'.`
          );
        }
        const { release } = await resolveRemoteVersion(targetVersion);
        const installRes = await installReleaseVersion(release, {
          artifacts: collectOptionalArtifacts(ctx.flags),
          noActivate: false,
        });
        installedNow = true;
        warnings.push(...installRes.warnings);
      }

      const sw = switchToVersion(targetVersion);
      warnings.push(...sw.warnings);

      let pinnedInfo: { filePath: string; kind: 'dotfile' | 'manifest'; version: string } | null = null;
      let pinUpdate = null;
      if (ctx.flags.pin) {
        const mode = ctx.flags['sync-pins']
          ? 'sync'
          : ctx.flags.dotfile
          ? 'dotfile'
          : ctx.flags.manifest
          ? 'manifest'
          : 'auto';
        pinUpdate = applyProjectTypeLangUpdate(ctx.cwd, targetVersion, mode);
        pinnedInfo = pinUpdate.updatedFiles[0] ?? null;
      }

      const compatReport = (ctx.flags.pin || wantsExplain)
        ? analyzeProjectCompatibility(ctx.cwd, { targetVersion, checkSources: true })
        : null;

      if (wantsJson) {
        writeLine(JSON.stringify({
          ok: true,
          version: sw.version,
          versionDir: sw.versionDir,
          installedNow,
          nativeLinked: sw.nativeLinked,
          pinned: pinnedInfo,
          pinUpdate,
          compatibility: compatReport ?? undefined,
          warnings,
        }, null, 2));
        return 0;
      }

      writeLine(
        chalk.green(`${icons.success} ${installedNow ? 'Installed & switched' : 'Switched'} to TypeLang v${sw.version}`) +
        (sw.nativeLinked ? chalk.dim(' (native linked)') : '')
      );
      if (pinUpdate) {
        for (const updated of pinUpdate.updatedFiles) {
          const rel = path.relative(ctx.cwd, updated.filePath) || path.basename(updated.filePath);
          writeLine(chalk.green(`  ${icons.bullet} Pinned project to v${updated.version} in ${chalk.bold(rel)}`));
        }
      }
      for (const w of warnings) {
        console.warn(chalk.yellow(`  ${icons.warning} ${w}`));
      }
      if (compatReport && compatReport.inProject && (wantsExplain || compatReport.issues.length > 0)) {
        renderCompatibilityReport(compatReport, { explain: wantsExplain, cwd: ctx.cwd, writeLine });
      }
      return 0;
    } catch (err: any) {
      if (wantsJson) {
        writeLine(JSON.stringify({ ok: false, error: err?.message || String(err) }, null, 2));
      } else {
        console.error(chalk.red(`${icons.error} ${err?.message || String(err)}`));
      }
      return 1;
    } finally {
      session?.close();
    }
  },
};
