// ============================================================================
// TypeLang CLI - Command: install
// ============================================================================

import path from 'path';
import chalk from 'chalk';
import { Command, CommandContext } from '../types';
import { installProjectDependencies } from '../package_manager';
import { icons, formatTime } from '../terminal';

export const installCommand: Command = {
  name: 'install',
  aliases: ['i', 'add'],
  description: 'Install and lock Git URL dependencies in typelang.toml / typelang.jsonc and typelang.lock',
  usage: 'typelang install [git-url[@ref]] [options]',
  examples: [
    'typelang install',
    'typelang install github.com/acme/math@v1.0.0',
    'typelang install https://github.com/acme/math.git --alias MathLib --tag v1.0.0',
    'typelang install --vendor',
    'typelang install --frozen-lockfile --offline'
  ],
  options: [
    {
      name: 'alias',
      short: 'a',
      type: 'string',
      description: 'Manifest module alias for the added dependency (e.g. MathLib)'
    },
    {
      name: 'tag',
      type: 'string',
      description: 'Pin dependency to an exact Git tag'
    },
    {
      name: 'branch',
      type: 'string',
      description: 'Track a specific Git branch when resolving lock commit'
    },
    {
      name: 'rev',
      type: 'string',
      description: 'Pin dependency to a specific Git commit SHA'
    },
    {
      name: 'subdir',
      type: 'string',
      description: 'Subdirectory inside a monorepo Git repository'
    },
    {
      name: 'vendor',
      type: 'boolean',
      description: 'Copy locked dependencies into ./vendor/ for air-gapped builds'
    },
    {
      name: 'offline',
      type: 'boolean',
      description: 'Resolve strictly from ./vendor/ or global cache with zero network access'
    },
    {
      name: 'frozen-lockfile',
      type: 'boolean',
      description: 'Fail if typelang.lock is missing or out of sync with the manifest'
    },
    {
      name: 'verbose',
      type: 'boolean',
      description: 'Print full commit SHAs and SHA-256 integrity hashes'
    }
  ],
  async execute(ctx: CommandContext): Promise<number> {
    const startTime = performance.now();
    const packageSpec = ctx.args[0];

    try {
      const res = await installProjectDependencies({
        cwd: ctx.cwd,
        packageSpec,
        alias: typeof ctx.flags.alias === 'string' ? ctx.flags.alias : undefined,
        tag: typeof ctx.flags.tag === 'string' ? ctx.flags.tag : undefined,
        branch: typeof ctx.flags.branch === 'string' ? ctx.flags.branch : undefined,
        rev: typeof ctx.flags.rev === 'string' ? ctx.flags.rev : undefined,
        subdir: typeof ctx.flags.subdir === 'string' ? ctx.flags.subdir : undefined,
        vendor: Boolean(ctx.flags.vendor),
        offline: Boolean(ctx.flags.offline),
        frozenLockfile: Boolean(ctx.flags['frozen-lockfile']),
        verbose: Boolean(ctx.flags.verbose),
      });

      const elapsed = formatTime(performance.now() - startTime);
      const manifestName = path.basename(res.manifestPath);

      if (res.events.length === 0) {
        console.log(
          chalk.green(`${icons.success} All dependencies up to date`) +
          chalk.dim(` (${manifestName}, ${elapsed})`)
        );
        return 0;
      }

      console.log(chalk.bold.hex('#38bdf8')(`\nResolved ${res.events.length} package(s) [${manifestName}]\n`));
      for (const ev of res.events) {
        const badge =
          ev.status === 'fetched'
            ? chalk.cyan('[fetched]')
            : ev.status === 'vendored'
            ? chalk.magenta('[vendored]')
            : ev.status === 'verified'
            ? chalk.green('[verified]')
            : chalk.dim('[cached]');
        const aliasPart = ev.alias ? chalk.bold(`${ev.alias} -> `) : '';
        const shaShort = ev.commit.slice(0, 7);
        console.log(`  ${badge} ${aliasPart}${ev.canonical} ${chalk.dim(`@${shaShort}`)}`);
        if (ctx.flags.verbose) {
          console.log(chalk.dim(`           commit: ${ev.commit}`));
          console.log(chalk.dim(`           integrity: ${ev.integrity}`));
        }
      }

      console.log(
        chalk.green(`\n${icons.success} Updated typelang.lock`) +
        (res.vendored ? chalk.dim(' & synced ./vendor/') : '') +
        chalk.dim(` in ${elapsed}`)
      );
      return 0;
    } catch (err: any) {
      console.error(chalk.red(`${icons.error} Install failed: ${err?.message || String(err)}`));
      return 1;
    }
  },
};
