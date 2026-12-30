// ============================================================================
// TypeLang CLI - Command: upgrade
// Check, download, verify, and activate TypeLang releases from GitHub.
// ============================================================================

import chalk from 'chalk';
import { Command, CommandContext } from '../types';
import { TYPELANG_VERSION } from '../../lang/version';
import {
  ArtifactId,
  compareSemver,
  formatBytes,
  getManagedActiveVersion,
  getReleaseRepo,
  installReleaseVersion,
  resolveRemoteVersion,
} from '../version_manager';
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

export const upgradeCommand: Command = {
  name: 'upgrade',
  aliases: ['self-update'],
  description: 'Check, download, and switch TypeLang compiler releases from GitHub',
  usage: 'typelang upgrade [version] [options]',
  examples: [
    'typelang upgrade --check',
    'typelang upgrade',
    'typelang upgrade 0.7.0 --native',
    'typelang upgrade --wasm --all',
    'typelang upgrade 0.7.0 --no-activate'
  ],
  options: [
    {
      name: 'check',
      type: 'boolean',
      description: 'Check for a newer release without downloading or modifying installs'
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
      description: 'Include pre-release tags when resolving the latest version'
    },
    {
      name: 'json',
      type: 'boolean',
      description: 'Output machine-readable JSON status'
    }
  ],
  async execute(ctx: CommandContext): Promise<number> {
    const startTime = performance.now();
    const requestedVersion = ctx.args[0];
    const wantsJson = Boolean(ctx.flags.json);
    const currentActive = getManagedActiveVersion() || TYPELANG_VERSION;
    const requestedArtifacts = collectRequestedArtifacts(ctx.flags);

    try {
      const { release, fallbackReason } = await resolveRemoteVersion(requestedVersion, {
        includePrerelease: Boolean(ctx.flags.prerelease),
      });

      const cmp = compareSemver(release.version, currentActive);
      const updateAvailable = cmp > 0;
      const availableArtifacts = (Object.keys(release.assets) as ArtifactId[]);

      if (ctx.flags.check) {
        if (wantsJson) {
          console.log(JSON.stringify({
            repo: getReleaseRepo(),
            currentVersion: currentActive,
            latestVersion: release.version,
            updateAvailable,
            source: release.source,
            fallbackReason,
            publishedAt: release.publishedAt,
            availableArtifacts,
          }, null, 2));
          return 0;
        }

        console.log(chalk.bold.hex('#38bdf8')(`\nTypeLang Release Check (${getReleaseRepo()})\n`));
        console.log(`  Current version: ${chalk.bold(`v${currentActive}`)}`);
        console.log(`  Target version:  ${chalk.bold(`v${release.version}`)} ${chalk.dim(`(${release.source})`)}`);
        if (fallbackReason) {
          console.log(chalk.dim(`  Source note:     ${fallbackReason}`));
        }
        if (availableArtifacts.length > 0) {
          console.log(`  Artifacts:       ${availableArtifacts.map(a => chalk.cyan(a)).join(', ')}`);
        }
        if (release.publishedAt) {
          console.log(`  Published:       ${chalk.dim(release.publishedAt.slice(0, 10))}`);
        }
        if (release.notes) {
          const snippet = release.notes.split(/\r?\n/).filter(l => l.trim()).slice(0, 3).join('\n    ');
          if (snippet) {
            console.log(`\n  Release notes:\n    ${chalk.dim(snippet)}`);
          }
        }
        if (updateAvailable) {
          console.log(chalk.green(`\n${icons.info} Update available! Run `) + chalk.bold(`typelang upgrade ${release.version}`));
        } else if (cmp === 0) {
          console.log(chalk.green(`\n${icons.success} You are already on v${currentActive}.`));
        } else {
          console.log(chalk.yellow(`\n${icons.info} Local version (v${currentActive}) is newer than v${release.version}.`));
        }
        return 0;
      }

      if (!wantsJson) {
        console.log(
          chalk.bold.hex('#38bdf8')(`\nTypeLang Upgrade -> v${release.version}`) +
          chalk.dim(` (${release.source})`)
        );
        if (fallbackReason) {
          console.log(chalk.dim(`  Using manifest fallback: ${fallbackReason}`));
        }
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
              process.stdout.write(`\r  Downloading ${label}: ${formatBytes(received)}${pct}   `);
            },
      });

      if (!wantsJson && result.downloadedArtifacts.length > 0) {
        process.stdout.write('\r' + ' '.repeat(72) + '\r');
      }

      const elapsed = formatTime(performance.now() - startTime);

      if (wantsJson) {
        console.log(JSON.stringify({
          ...result,
          elapsedMs: Math.round(performance.now() - startTime),
        }, null, 2));
        return 0;
      }

      if (result.migratedFrom) {
        console.log(chalk.dim(`  Migrated previous flat install (v${result.migratedFrom}) into versions/${result.migratedFrom}/`));
      }
      if (result.downloadedArtifacts.length > 0) {
        console.log(`  Downloaded: ${result.downloadedArtifacts.map(a => chalk.cyan(a)).join(', ')}`);
      }
      if (result.skippedArtifacts.length > 0) {
        console.log(chalk.dim(`  Cached:     ${result.skippedArtifacts.join(', ')} (pass --force to re-download)`));
      }
      for (const w of result.warnings) {
        console.warn(chalk.yellow(`  ${icons.warning} ${w}`));
      }

      if (result.downloadedArtifacts.length === 0 && !result.activated) {
        console.log(chalk.green(`\n${icons.success} TypeLang v${result.version} is already cached with requested artifacts (${elapsed})`));
      } else if (result.activated) {
        console.log(chalk.green(`\n${icons.success} Activated TypeLang v${result.version}`) + chalk.dim(` (${result.versionDir}, ${elapsed})`));
      } else {
        console.log(
          chalk.green(`\n${icons.success} Installed TypeLang v${result.version} without activating`) +
          chalk.dim(` (${elapsed})`)
        );
        console.log(chalk.dim(`  Switch anytime with: typelang use ${result.version}`));
      }
      return 0;
    } catch (err: any) {
      if (wantsJson) {
        console.log(JSON.stringify({ ok: false, error: err?.message || String(err) }, null, 2));
      } else {
        console.error(chalk.red(`\n${icons.error} Upgrade failed: ${err?.message || String(err)}`));
      }
      return 1;
    }
  },
};
