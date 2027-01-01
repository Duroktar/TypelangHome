// ============================================================================
// TypeLang CLI - Command: upgrade
// Check, interactively pick, verify, confirm, install releases, and update
// project TypeLang version pins with compatibility diagnostics & --explain.
// ============================================================================

import path from 'path';
import chalk from 'chalk';
import { Command, CommandContext } from '../types';
import { TYPELANG_VERSION } from '../../lang/version';
import {
  ArtifactId,
  RemoteReleaseInfo,
  VersionCatalogEntry,
  buildVersionCatalog,
  compareSemver,
  formatBytes,
  getManagedActiveVersion,
  getReleaseRepo,
  getVersionsDir,
  installReleaseVersion,
  isVersionInstalled,
  readInstallRecord,
  resolveRemoteVersion,
  switchToVersion,
} from '../version_manager';
import {
  ProjectCompatibilityReport,
  analyzeProjectCompatibility,
  applyProjectTypeLangUpdate,
  lookupExplainTopic,
  renderCompatibilityReport,
  renderExplainReference,
} from '../project_upgrade';
import { PromptSession, SelectableItem, isInteractiveTerminal } from '../prompts';
import { icons, formatTime } from '../terminal';

function collectRequestedArtifacts(flags: Record<string, string | boolean | number>): ArtifactId[] {
  if (flags.all) {
    return ['cli', 'native', 'wasm-wasi', 'wasm-js'];
  }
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

function resolveExplainTopicFromContext(ctx: CommandContext): string | null {
  for (const raw of ctx.rawArgs) {
    if (raw.startsWith('--explain=')) {
      const val = raw.slice('--explain='.length).trim();
      if (val) return val;
    }
  }
  if (ctx.flags.explain && ctx.args[0] && /^(?:tlu\d+|all)$/i.test(ctx.args[0])) {
    return ctx.args[0];
  }
  return null;
}

function resolvePinMode(flags: Record<string, string | boolean | number>): 'auto' | 'dotfile' | 'manifest' | 'sync' {
  if (flags['sync-pins']) return 'sync';
  if (flags.dotfile) return 'dotfile';
  if (flags.manifest) return 'manifest';
  return 'auto';
}

function formatCatalogBadges(entry: VersionCatalogEntry): string[] {
  const badges: string[] = [];
  if (entry.isLatest) badges.push(chalk.green('[latest]'));
  if (entry.isActive) badges.push(chalk.cyan('[active]'));
  if (entry.isInstalled) badges.push(chalk.blue('[installed]'));
  else badges.push(chalk.dim('[remote]'));
  if (entry.isPinned) badges.push(chalk.yellow('[pinned]'));
  if (entry.prerelease) badges.push(chalk.magenta('[pre]'));
  if (entry.source === 'local') badges.push(chalk.dim('[local-only]'));
  else if (entry.relationToActive === 'downgrade') badges.push(chalk.dim('[older]'));
  return badges;
}

function buildCatalogSelectableItems(entries: VersionCatalogEntry[]): SelectableItem<VersionCatalogEntry>[] {
  const maxVerLen = Math.max(8, ...entries.map(e => e.version.length + 1));
  return entries.map(entry => {
    const label = `v${entry.version}`.padEnd(maxVerLen);
    const datePart = entry.publishedAt
      ? entry.publishedAt.slice(0, 10)
      : entry.installedAt
      ? entry.installedAt.slice(0, 10)
      : '';
    const artPart = entry.availableArtifacts.length > 0 ? `(${entry.availableArtifacts.join(', ')})` : '';
    const sizePart = entry.cliSizeBytes ? formatBytes(entry.cliSizeBytes) : '';
    const metaParts = [datePart, artPart, sizePart].filter(Boolean);

    const details: string[] = [];
    const actionLabel = entry.isActive
      ? 'Already active'
      : entry.isInstalled
      ? 'Cached locally — instant switch'
      : entry.relationToActive === 'downgrade'
      ? 'Download older release & switch'
      : 'Download & install release';
    details.push(`${chalk.bold(`v${entry.version}`)} · ${actionLabel} · source: ${entry.source}`);

    if (entry.notes) {
      const snippet = entry.notes
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(Boolean)
        .slice(0, 2)
        .join(' | ');
      if (snippet) {
        details.push(chalk.dim(`Notes: ${snippet.slice(0, 110)}${snippet.length > 110 ? '…' : ''}`));
      }
    }

    return {
      id: entry.version,
      label,
      badges: formatCatalogBadges(entry),
      meta: metaParts.join(' · '),
      details,
      searchText: `${entry.version} ${entry.tag} ${entry.notes || ''} ${entry.source}`,
      value: entry,
    };
  });
}

async function maybeOfferInteractiveExplain(
  session: PromptSession | null,
  report: ProjectCompatibilityReport,
  cwd: string,
  writeLine: (line?: string) => void
): Promise<void> {
  if (!session || report.issues.length === 0) return;
  const wantExplain = await session.confirm(
    `Found ${report.issues.length} potential project issue(s). View detailed explanations (--explain)?`,
    { defaultYes: true }
  );
  if (wantExplain) {
    renderCompatibilityReport(report, { explain: true, cwd, writeLine });
  }
}

export const upgradeCommand: Command = {
  name: 'upgrade',
  aliases: ['self-update'],
  description: 'Check, interactively choose, confirm, and install TypeLang releases, or update project pins',
  usage: 'typelang upgrade [version] [options]',
  examples: [
    'typelang upgrade',
    'typelang upgrade -i',
    'typelang upgrade --check',
    'typelang upgrade 0.8.0 --yes',
    'typelang upgrade --project --explain',
    'typelang upgrade 0.9.0 --pin --sync-pins',
    'typelang upgrade --explain TLU001'
  ],
  options: [
    {
      name: 'interactive',
      short: 'i',
      type: 'boolean',
      description: 'Open an interactive selector listing all available releases (including older versions) and cached installs'
    },
    {
      name: 'yes',
      short: 'y',
      type: 'boolean',
      description: 'Confirm installation and updates without prompting'
    },
    {
      name: 'check',
      type: 'boolean',
      description: 'Check available updates and project compatibility without modifying installs'
    },
    {
      name: 'project',
      type: 'boolean',
      description: 'Update the project TypeLang version pin, run compatibility checks, and report issues'
    },
    {
      name: 'pin',
      type: 'boolean',
      description: 'Update the project TypeLang version pin (manifest and/or .typelang-version) to the target version'
    },
    {
      name: 'dotfile',
      type: 'boolean',
      description: 'When updating project pin, write only to .typelang-version'
    },
    {
      name: 'manifest',
      type: 'boolean',
      description: 'When updating project pin, write only to the project manifest'
    },
    {
      name: 'sync-pins',
      type: 'boolean',
      description: 'Keep both manifest and .typelang-version synchronized on the target version'
    },
    {
      name: 'explain',
      type: 'boolean',
      description: 'Show detailed causes, impact notes, and remediation steps (or pass a TLU code / "all")'
    },
    {
      name: 'native',
      type: 'boolean',
      description: 'Also download the self-hosted Linux x64 native binary (typelang-native)'
    },
    {
      name: 'wasm-wasi',
      type: 'boolean',
      description: 'Also download the WASI WebAssembly module (wasm32-wasip1)'
    },
    {
      name: 'wasm-js',
      type: 'boolean',
      description: 'Also download the freestanding WebAssembly module and ES loader'
    },
    {
      name: 'wasm',
      type: 'boolean',
      description: 'Shorthand for --wasm-wasi --wasm-js'
    },
    {
      name: 'all',
      type: 'boolean',
      description: 'Download CLI bundle plus all optional native and WebAssembly artifacts'
    },
    {
      name: 'force',
      type: 'boolean',
      description: 'Re-download artifacts even if already cached for the target version'
    },
    {
      name: 'no-activate',
      type: 'boolean',
      description: 'Download and store the version without switching the active pointer'
    },
    {
      name: 'prerelease',
      type: 'boolean',
      description: 'Include pre-release tags when resolving or browsing releases'
    },
    {
      name: 'json',
      type: 'boolean',
      description: 'Output machine-readable JSON status'
    }
  ],
  async execute(ctx: CommandContext): Promise<number> {
    const startTime = performance.now();
    const outStream = ctx.stdout ?? process.stdout;
    const inStream = ctx.stdin ?? process.stdin;
    const writeLine = (line = '') => {
      outStream.write(`${line}\n`);
    };

    const wantsJson = Boolean(ctx.flags.json);
    const wantsExplain = Boolean(ctx.flags.explain);
    const wantsInteractive = Boolean(ctx.flags.interactive || ctx.flags.i);
    const autoYes = Boolean(ctx.flags.yes || ctx.flags.y || wantsJson);
    const projectOnlyMode = Boolean(ctx.flags.project);
    const wantsPin = Boolean(ctx.flags.pin || projectOnlyMode);
    const pinMode = resolvePinMode(ctx.flags);

    // 0. Direct diagnostic code explanation (`typelang upgrade --explain TLU001` or `all`)
    const explainTopic = resolveExplainTopicFromContext(ctx);
    if (explainTopic !== null) {
      const docs = lookupExplainTopic(explainTopic);
      if (docs.length === 0) {
        if (wantsJson) {
          writeLine(JSON.stringify({ ok: false, error: `Unknown explain code '${explainTopic}'. Pass 'all' to list all codes.` }, null, 2));
        } else {
          console.error(chalk.red(`${icons.error} Unknown diagnostic code '${explainTopic}'. Pass --explain all to list all codes.`));
        }
        return 1;
      }
      if (wantsJson) {
        writeLine(JSON.stringify({ ok: true, explanations: docs }, null, 2));
      } else {
        renderExplainReference(docs, writeLine);
      }
      return 0;
    }

    const explicitStreamsPassed = ctx.stdin !== undefined;
    const canPromptConfirm =
      !autoYes &&
      isInteractiveTerminal(
        { input: inStream, output: outStream },
        { json: wantsJson, allowPiped: wantsInteractive || explicitStreamsPassed }
      );
    const canRunPicker =
      !wantsJson &&
      wantsInteractive &&
      isInteractiveTerminal(
        { input: inStream, output: outStream },
        { json: wantsJson, allowPiped: true }
      );

    const session = (canPromptConfirm || canRunPicker)
      ? new PromptSession({ input: inStream, output: outStream })
      : null;

    const currentActive = getManagedActiveVersion() || TYPELANG_VERSION;
    const requestedArtifacts = collectRequestedArtifacts(ctx.flags);
    let requestedVersion = ctx.args[0];

    try {
      let chosenEntry: VersionCatalogEntry | null = null;
      let catalogResultFallbackReason: string | undefined;

      // 1. Interactive version picker (-i / --interactive)
      if (wantsInteractive) {
        if (!canRunPicker || !session) {
          throw new Error('Interactive mode requires an input stream (omit --json).');
        }
        const catalog = await buildVersionCatalog(ctx.cwd, {
          includePrerelease: Boolean(ctx.flags.prerelease),
          offlineFallback: true,
        });
        catalogResultFallbackReason = catalog.fallbackReason;
        if (catalog.remoteError) {
          writeLine(chalk.yellow(`  ${icons.warning} Remote fetch failed (${catalog.remoteError}); showing cached local versions.`));
        }
        if (catalog.entries.length === 0) {
          throw new Error('No remote releases or locally installed TypeLang versions were found.');
        }

        const items = buildCatalogSelectableItems(catalog.entries);
        const latestIdx = Math.max(0, catalog.entries.findIndex(e => e.isLatest));
        const picked = await session.select({
          title: `Select a TypeLang Version (${getReleaseRepo()})`,
          subtitle: `Active: v${catalog.activeVersion}` + (catalog.pinnedVersion ? ` · Project pin: v${catalog.pinnedVersion}` : ''),
          items,
          initialIndex: latestIdx,
          pageSize: 12,
          emptyMessage: 'No releases available.',
        });

        if (!picked) {
          writeLine(chalk.dim('Selection cancelled. No changes made.'));
          return 0;
        }
        chosenEntry = picked.value;
        requestedVersion = chosenEntry.version;
      }

      // 2. Resolve target release (remote, or local-only if picked from catalog, or active when --project is offline/unrequested)
      let release: RemoteReleaseInfo | null = null;
      let fallbackReason = catalogResultFallbackReason;

      if (chosenEntry && chosenEntry.source === 'local' && !chosenEntry.release) {
        release = null;
      } else if (projectOnlyMode && requestedVersion && isVersionInstalled(requestedVersion) && !ctx.flags.force) {
        // When only updating project pin to an already-installed version, try remote metadata cleanly or proceed offline
        try {
          const resolved = await resolveRemoteVersion(requestedVersion, {
            includePrerelease: Boolean(ctx.flags.prerelease),
          });
          release = resolved.release;
          fallbackReason = resolved.fallbackReason;
        } catch {
          release = null;
        }
      } else {
        const resolved = await resolveRemoteVersion(requestedVersion, {
          includePrerelease: Boolean(ctx.flags.prerelease),
        });
        release = resolved.release;
        fallbackReason = resolved.fallbackReason;
      }

      const targetVersion = release?.version || chosenEntry?.version || requestedVersion || currentActive;
      const cmp = compareSemver(targetVersion, currentActive);
      const updateAvailable = cmp > 0;
      const availableArtifacts = release ? (Object.keys(release.assets) as ArtifactId[]) : (chosenEntry?.availableArtifacts || ['cli']);

      // 3. --check mode (release check + optional project compatibility check)
      if (ctx.flags.check) {
        const projectReport = analyzeProjectCompatibility(ctx.cwd, {
          targetVersion,
          targetRelease: release ?? undefined,
          checkSources: true,
        });

        if (wantsJson) {
          writeLine(JSON.stringify({
            repo: getReleaseRepo(),
            currentVersion: currentActive,
            latestVersion: targetVersion,
            updateAvailable,
            source: release?.source || 'local',
            fallbackReason,
            publishedAt: release?.publishedAt,
            availableArtifacts,
            project: projectReport.inProject ? projectReport : undefined,
          }, null, 2));
          return 0;
        }

        writeLine(chalk.bold.hex('#38bdf8')(`\nTypeLang Release Check (${getReleaseRepo()})\n`));
        writeLine(`  Current version: ${chalk.bold(`v${currentActive}`)}`);
        writeLine(`  Target version:  ${chalk.bold(`v${targetVersion}`)} ${chalk.dim(`(${release?.source || 'local'})`)}`);
        if (fallbackReason) {
          writeLine(chalk.dim(`  Source note:     ${fallbackReason}`));
        }
        if (availableArtifacts.length > 0) {
          writeLine(`  Artifacts:       ${availableArtifacts.map(a => chalk.cyan(a)).join(', ')}`);
        }
        if (release?.publishedAt) {
          writeLine(`  Published:       ${chalk.dim(release.publishedAt.slice(0, 10))}`);
        }
        if (release?.notes) {
          const snippet = release.notes.split(/\r?\n/).filter(l => l.trim()).slice(0, 3).join('\n    ');
          if (snippet) {
            writeLine(`\n  Release notes:\n    ${chalk.dim(snippet)}`);
          }
        }
        if (updateAvailable) {
          writeLine(chalk.green(`\n${icons.info} Update available! Run `) + chalk.bold(`typelang upgrade ${targetVersion}`));
        } else if (cmp === 0) {
          writeLine(chalk.green(`\n${icons.success} You are already on v${currentActive}.`));
        } else {
          writeLine(chalk.yellow(`\n${icons.info} Local version (v${currentActive}) is newer than v${targetVersion}.`));
        }

        if (projectReport.inProject) {
          renderCompatibilityReport(projectReport, {
            explain: wantsExplain,
            cwd: ctx.cwd,
            writeLine,
          });
          if (!wantsExplain) {
            await maybeOfferInteractiveExplain(session, projectReport, ctx.cwd, writeLine);
          }
        }
        return 0;
      }

      // 4. Dedicated project update & check workflow (`typelang upgrade --project [ver]`)
      if (projectOnlyMode) {
        const preReport = analyzeProjectCompatibility(ctx.cwd, {
          targetVersion,
          targetRelease: release ?? undefined,
          checkSources: true,
        });
        if (!preReport.inProject) {
          throw new Error(
            `No TypeLang project found in ${ctx.cwd} (expected typelang.toml, typelang.jsonc, typelang.json, or .typelang-version).`
          );
        }

        if (!wantsJson) {
          renderCompatibilityReport(preReport, {
            explain: wantsExplain,
            cwd: ctx.cwd,
            writeLine,
          });
          if (!wantsExplain) {
            await maybeOfferInteractiveExplain(session, preReport, ctx.cwd, writeLine);
          }
        }

        if (canPromptConfirm && session) {
          const proceedProj = await session.confirm(
            `Update project TypeLang pin -> v${targetVersion}${preReport.errorCount > 0 ? chalk.yellow(` (${preReport.errorCount} error(s) detected)`) : ''}?`,
            { defaultYes: preReport.errorCount === 0 && cmp >= 0 }
          );
          if (!proceedProj) {
            writeLine(chalk.dim('Project update cancelled. No files modified.'));
            return 0;
          }
        }

        // Offer or install missing target compiler if requested (--all/--native/--wasm) or needed
        let installedCompilerResult: any = null;
        if (!isVersionInstalled(targetVersion) && release && targetVersion !== currentActive) {
          let doInstallCompiler = Boolean(ctx.flags.yes || wantsPin && ctx.flags.install);
          if (canPromptConfirm && session && !doInstallCompiler) {
            doInstallCompiler = await session.confirm(
              `Compiler v${targetVersion} is not installed locally. Download & activate it too?`,
              { defaultYes: true }
            );
          }
          if (doInstallCompiler) {
            installedCompilerResult = await installReleaseVersion(release, {
              artifacts: requestedArtifacts,
              force: Boolean(ctx.flags.force),
              noActivate: Boolean(ctx.flags['no-activate']),
            });
          }
        }

        const pinUpdate = applyProjectTypeLangUpdate(ctx.cwd, targetVersion, pinMode);
        const postReport = analyzeProjectCompatibility(ctx.cwd, {
          targetVersion,
          targetRelease: release ?? undefined,
          checkSources: true,
        });

        if (wantsJson) {
          writeLine(JSON.stringify({
            ok: true,
            mode: 'project-update',
            targetVersion,
            pinUpdate,
            installedCompiler: installedCompilerResult,
            compatibility: postReport,
            elapsedMs: Math.round(performance.now() - startTime),
          }, null, 2));
          return 0;
        }

        for (const updated of pinUpdate.updatedFiles) {
          const rel = path.relative(ctx.cwd, updated.filePath) || path.basename(updated.filePath);
          writeLine(chalk.green(`  ${icons.success} Updated ${chalk.bold(rel)} -> v${updated.version}`));
        }
        if (pinUpdate.resolvedConflict) {
          writeLine(chalk.green(`  ${icons.success} Resolved previous .typelang-version vs manifest conflict.`));
        }
        if (installedCompilerResult) {
          writeLine(chalk.green(`  ${icons.success} Installed & activated TypeLang v${installedCompilerResult.version}`));
        }
        if (postReport.issues.length > 0) {
          writeLine(
            chalk.yellow(`\n  ${icons.warning} ${postReport.issues.length} notice/issue(s) remain after pin update.`)
          );
        } else {
          writeLine(chalk.green(`\n${icons.success} Project is synced on TypeLang v${targetVersion} with no issues.`));
        }
        return 0;
      }

      // 5. Build install plan & prompt for confirmation before modifying installs
      const targetInstalled = isVersionInstalled(targetVersion);
      const localRecord = targetInstalled ? readInstallRecord(path.join(getVersionsDir(), targetVersion)) : null;
      const cachedSet = new Set<ArtifactId>(localRecord?.artifacts || []);
      const isLocalOnlySwitch = Boolean(chosenEntry && chosenEntry.source === 'local' && !release);
      const relationText =
        cmp > 0
          ? chalk.green(`Upgrade v${currentActive} -> v${targetVersion}`)
          : cmp < 0
          ? chalk.yellow(`Downgrade v${currentActive} -> v${targetVersion}`)
          : chalk.cyan(`Reinstall / verify v${targetVersion}`);

      const projectPreCheck = wantsPin || !wantsJson
        ? analyzeProjectCompatibility(ctx.cwd, {
            targetVersion,
            targetRelease: release ?? undefined,
            checkSources: Boolean(wantsPin),
          })
        : null;

      if (!wantsJson) {
        writeLine(
          chalk.bold.hex('#38bdf8')(`\nTypeLang Upgrade Plan`) +
          chalk.dim(` (${release?.source || 'local'})`)
        );
        writeLine(`  Action:      ${isLocalOnlySwitch ? chalk.cyan(`Switch locally v${currentActive} -> v${targetVersion}`) : relationText}`);
        if (fallbackReason) {
          writeLine(chalk.dim(`  Source note: ${fallbackReason}`));
        }
        if (release?.publishedAt) {
          writeLine(`  Published:   ${chalk.dim(release.publishedAt.slice(0, 10))}`);
        }

        if (!isLocalOnlySwitch && release) {
          const artifactSummaries = requestedArtifacts.map(art => {
            const cached = !ctx.flags.force && cachedSet.has(art);
            const size = release!.assets[art]?.sizeBytes;
            const sizeTag = size ? ` ${formatBytes(size)}` : '';
            if (cached) return `${chalk.green(art)} ${chalk.dim('[cached]')}`;
            return release!.assets[art]
              ? `${chalk.cyan(art)} ${chalk.dim(`[download${sizeTag}]`)}`
              : `${chalk.dim(`${art} [unavailable]`)}`;
          });
          writeLine(`  Artifacts:   ${artifactSummaries.join(', ')}`);
        }

        writeLine(`  Activate:    ${ctx.flags['no-activate'] ? chalk.dim('No (cache only)') : chalk.green('Yes')}`);
        if (projectPreCheck?.inProject) {
          const curPinLabel = projectPreCheck.currentProjectPin
            ? `v${projectPreCheck.currentProjectPin}`
            : '(unpinned)';
          const pinNote = wantsPin
            ? chalk.cyan(`Will update -> v${targetVersion}`)
            : projectPreCheck.currentProjectPin === targetVersion
            ? chalk.green(`Matched (${curPinLabel})`)
            : chalk.dim(`Currently ${curPinLabel}`);
          writeLine(`  Project pin: ${pinNote}`);
        }

        if (release?.notes) {
          const snippet = release.notes.split(/\r?\n/).filter(l => l.trim()).slice(0, 2).join('\n               ');
          if (snippet) {
            writeLine(`  Notes:       ${chalk.dim(snippet)}`);
          }
        }
      }

      if (canPromptConfirm && session) {
        const verb = isLocalOnlySwitch ? 'Switch' : cmp < 0 ? 'Proceed with downgrade' : 'Proceed with installation';
        const confirmed = await session.confirm(`${verb} to TypeLang v${targetVersion}?`, {
          defaultYes: cmp >= 0,
        });
        if (!confirmed) {
          writeLine(chalk.dim('Upgrade cancelled. No files were modified.'));
          return 0;
        }
      }

      // 6. Execute local switch or release download/install
      if (isLocalOnlySwitch) {
        const sw = switchToVersion(targetVersion);
        let pinUpdate = null;
        if (wantsPin) {
          pinUpdate = applyProjectTypeLangUpdate(ctx.cwd, targetVersion, pinMode);
        }
        if (wantsJson) {
          writeLine(JSON.stringify({
            version: sw.version,
            versionDir: sw.versionDir,
            source: 'local',
            installedArtifacts: localRecord?.artifacts || [],
            downloadedArtifacts: [],
            skippedArtifacts: localRecord?.artifacts || [],
            activated: true,
            warnings: sw.warnings,
            pinUpdate,
            elapsedMs: Math.round(performance.now() - startTime),
          }, null, 2));
          return 0;
        }
        writeLine(chalk.green(`\n${icons.success} Switched to cached TypeLang v${sw.version}`));
        for (const w of sw.warnings) {
          console.warn(chalk.yellow(`  ${icons.warning} ${w}`));
        }
        if (pinUpdate) {
          for (const updated of pinUpdate.updatedFiles) {
            const rel = path.relative(ctx.cwd, updated.filePath) || path.basename(updated.filePath);
            writeLine(chalk.green(`  ${icons.bullet} Updated ${chalk.bold(rel)} -> v${updated.version}`));
          }
        }
        return 0;
      }

      if (!release) {
        throw new Error(`Could not resolve remote release metadata for v${targetVersion}.`);
      }

      let lastLogAt = 0;
      const result = await installReleaseVersion(release, {
        artifacts: requestedArtifacts,
        force: Boolean(ctx.flags.force),
        noActivate: Boolean(ctx.flags['no-activate']),
        onProgress: wantsJson
          ? undefined
          : (label, received, total) => {
              const now = Date.now();
              if (now - lastLogAt < 120 && (!total || received < total)) return;
              lastLogAt = now;
              const pct = total && total > 0 ? ` (${Math.min(100, Math.round((received / total) * 100))}%)` : '';
              outStream.write(`\r  Downloading ${label}: ${formatBytes(received)}${pct}   `);
            },
      });

      if (!wantsJson && result.downloadedArtifacts.length > 0) {
        outStream.write('\r' + ' '.repeat(72) + '\r');
      }

      // 7. Optional project pin update & compatibility verification
      let pinUpdate = null;
      let postProjectReport: ProjectCompatibilityReport | null = null;

      if (wantsPin) {
        const hostReport = analyzeProjectCompatibility(ctx.cwd, {
          targetVersion: result.version,
          targetRelease: release,
          checkSources: false,
        });
        if (hostReport.inProject || ctx.flags.dotfile) {
          pinUpdate = applyProjectTypeLangUpdate(ctx.cwd, result.version, pinMode);
        }
        postProjectReport = analyzeProjectCompatibility(ctx.cwd, {
          targetVersion: result.version,
          targetRelease: release,
          checkSources: true,
        });
      } else if (projectPreCheck?.inProject && projectPreCheck.currentProjectPin !== result.version && canPromptConfirm && session) {
        const shouldUpdatePin = await session.confirm(
          `Update project TypeLang pin (${projectPreCheck.currentProjectPin ? `v${projectPreCheck.currentProjectPin}` : 'unpinned'}) -> v${result.version} and check project compatibility?`,
          { defaultYes: true }
        );
        if (shouldUpdatePin) {
          pinUpdate = applyProjectTypeLangUpdate(ctx.cwd, result.version, pinMode);
          postProjectReport = analyzeProjectCompatibility(ctx.cwd, {
            targetVersion: result.version,
            targetRelease: release,
            checkSources: true,
          });
        }
      } else if (wantsExplain && projectPreCheck?.inProject) {
        postProjectReport = analyzeProjectCompatibility(ctx.cwd, {
          targetVersion: result.version,
          targetRelease: release,
          checkSources: true,
        });
      }

      const elapsed = formatTime(performance.now() - startTime);

      if (wantsJson) {
        writeLine(JSON.stringify({
          ...result,
          pinUpdate,
          compatibility: postProjectReport ?? undefined,
          elapsedMs: Math.round(performance.now() - startTime),
        }, null, 2));
        return 0;
      }

      if (result.migratedFrom) {
        writeLine(chalk.dim(`  Migrated previous flat install (v${result.migratedFrom}) into versions/${result.migratedFrom}/`));
      }
      if (result.downloadedArtifacts.length > 0) {
        writeLine(`  Downloaded: ${result.downloadedArtifacts.map(a => chalk.cyan(a)).join(', ')}`);
      }
      if (result.skippedArtifacts.length > 0) {
        writeLine(chalk.dim(`  Cached:     ${result.skippedArtifacts.join(', ')} (pass --force to re-download)`));
      }
      for (const w of result.warnings) {
        console.warn(chalk.yellow(`  ${icons.warning} ${w}`));
      }

      if (result.downloadedArtifacts.length === 0 && !result.activated) {
        writeLine(chalk.green(`\n${icons.success} TypeLang v${result.version} is already cached with requested artifacts (${elapsed})`));
      } else if (result.activated) {
        writeLine(chalk.green(`\n${icons.success} Activated TypeLang v${result.version}`) + chalk.dim(` (${result.versionDir}, ${elapsed})`));
      } else {
        writeLine(
          chalk.green(`\n${icons.success} Installed TypeLang v${result.version} without activating`) +
          chalk.dim(` (${elapsed})`)
        );
        writeLine(chalk.dim(`  Switch anytime with: typelang use ${result.version}`));
      }

      if (pinUpdate) {
        for (const updated of pinUpdate.updatedFiles) {
          const rel = path.relative(ctx.cwd, updated.filePath) || path.basename(updated.filePath);
          writeLine(chalk.green(`  ${icons.success} Pinned project (${chalk.bold(rel)}) -> v${updated.version}`));
        }
        if (pinUpdate.resolvedConflict) {
          writeLine(chalk.green(`  ${icons.success} Resolved previous pin conflict between .typelang-version and manifest.`));
        }
      }

      if (postProjectReport && postProjectReport.inProject) {
        renderCompatibilityReport(postProjectReport, {
          explain: wantsExplain,
          cwd: ctx.cwd,
          writeLine,
        });
        if (!wantsExplain) {
          await maybeOfferInteractiveExplain(session, postProjectReport, ctx.cwd, writeLine);
        }
      }

      return 0;
    } catch (err: any) {
      if (wantsJson) {
        writeLine(JSON.stringify({ ok: false, error: err?.message || String(err) }, null, 2));
      } else {
        console.error(chalk.red(`\n${icons.error} Upgrade failed: ${err?.message || String(err)}`));
      }
      return 1;
    } finally {
      session?.close();
    }
  },
};
