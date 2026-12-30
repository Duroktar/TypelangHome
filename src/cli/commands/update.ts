// ============================================================================
// TypeLang CLI - Command: update
// ============================================================================

import path from 'path';
import chalk from 'chalk';
import { Command, CommandContext } from '../types';
import { updateProjectDependencies } from '../package_manager';
import { icons, formatTime } from '../terminal';

export const updateCommand: Command = {
  name: 'update',
  aliases: ['up'],
  description: 'Refresh locked dependency commits in typelang.lock to latest matching Git refs',
  usage: 'typelang update [alias|git-url ...] [options]',
  examples: [
    'typelang update',
    'typelang update MathLib',
    'typelang update --vendor --verbose'
  ],
  options: [
    {
      name: 'vendor',
      type: 'boolean',
      description: 'Sync updated dependency snapshots into ./vendor/'
    },
    {
      name: 'verbose',
      type: 'boolean',
      description: 'Print full commit SHAs and SHA-256 integrity hashes'
    }
  ],
  async execute(ctx: CommandContext): Promise<number> {
    const startTime = performance.now();
    try {
      const res = await updateProjectDependencies({
        cwd: ctx.cwd,
        targets: ctx.args.length > 0 ? ctx.args : undefined,
        vendor: Boolean(ctx.flags.vendor),
        verbose: Boolean(ctx.flags.verbose),
      });

      const elapsed = formatTime(performance.now() - startTime);
      const manifestName = path.basename(res.manifestPath);
      const changedCount = res.events.filter(e => e.status === 'updated' || e.status === 'added').length;

      if (res.events.length === 0) {
        console.log(chalk.green(`${icons.success} No dependencies declared (${manifestName}, ${elapsed})`));
        return 0;
      }

      console.log(chalk.bold.hex('#38bdf8')(`\nChecked ${res.events.length} package(s) [${manifestName}]\n`));
      for (const ev of res.events) {
        const badge =
          ev.status === 'updated'
            ? chalk.cyan('[updated]')
            : ev.status === 'added'
            ? chalk.green('[added]')
            : chalk.dim('[up-to-date]');
        const aliasLabel = ev.alias ? chalk.bold(`${ev.alias} -> `) : '';
        const diff = ev.oldCommit && ev.oldCommit !== ev.newCommit
          ? `${ev.oldCommit.slice(0, 7)} -> ${ev.newCommit.slice(0, 7)}`
          : `@${ev.newCommit.slice(0, 7)}`;
        console.log(`  ${badge} ${aliasLabel}${ev.canonical} ${chalk.dim(diff)}`);
        if (ctx.flags.verbose) {
          console.log(chalk.dim(`           commit: ${ev.newCommit}`));
          console.log(chalk.dim(`           integrity: ${ev.integrity}`));
        }
      }

      console.log(
        chalk.green(
          changedCount > 0
            ? `\n${icons.success} Updated ${changedCount} package(s) in typelang.lock`
            : `\n${icons.success} All dependencies already at latest locked commits`
        ) +
        (res.vendored ? chalk.dim(' & synced ./vendor/') : '') +
        chalk.dim(` in ${elapsed}`)
      );
      return 0;
    } catch (err: any) {
      console.error(chalk.red(`${icons.error} Update failed: ${err?.message || String(err)}`));
      return 1;
    }
  },
};
