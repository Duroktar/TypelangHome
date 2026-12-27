// ============================================================================
// TypeLang CLI - Command: outdated
// ============================================================================

import path from 'path';
import chalk from 'chalk';
import { Command, CommandContext } from '../types';
import { checkOutdatedDependencies } from '../package_manager';
import { icons, formatTime } from '../terminal';

export const outdatedCommand: Command = {
  name: 'outdated',
  description: 'Check remote Git repositories for newer commits compared to typelang.lock',
  usage: 'typelang outdated [--json]',
  examples: [
    'typelang outdated',
    'typelang outdated --json'
  ],
  options: [
    {
      name: 'json',
      type: 'boolean',
      description: 'Output outdated report as machine-readable JSON'
    }
  ],
  async execute(ctx: CommandContext): Promise<number> {
    const startTime = performance.now();
    try {
      const res = await checkOutdatedDependencies({ cwd: ctx.cwd });
      const elapsed = formatTime(performance.now() - startTime);

      if (ctx.flags.json) {
        console.log(JSON.stringify(res.entries, null, 2));
        return res.entries.some(e => e.status === 'outdated' || e.status === 'error') ? 1 : 0;
      }

      if (res.entries.length === 0) {
        console.log(chalk.green(`${icons.success} No dependencies declared (${path.basename(res.manifestPath)})`));
        return 0;
      }

      console.log(chalk.bold.hex('#38bdf8')(`\nDependency Status [${path.basename(res.manifestPath)}]\n`));
      for (const e of res.entries) {
        const badge =
          e.status === 'outdated'
            ? chalk.yellow('[outdated]')
            : e.status === 'unlocked'
            ? chalk.cyan('[unlocked]')
            : e.status === 'error'
            ? chalk.red('[error]')
            : chalk.green('[up-to-date]');
        const lockedStr = e.lockedCommit ? e.lockedCommit.slice(0, 7) : 'none';
        const latestStr = e.latestCommit ? e.latestCommit.slice(0, 7) : 'unknown';
        const refLabel = e.requestedRef ? ` (${e.requestedRef})` : '';
        console.log(`  ${badge} ${chalk.bold(e.alias)} ${chalk.dim(`${e.canonical}${refLabel}`)}  ${lockedStr} -> ${latestStr}`);
        if (e.error) {
          console.log(chalk.red(`             ${e.error}`));
        }
      }

      const outdatedCount = res.entries.filter(e => e.status === 'outdated').length;
      const errCount = res.entries.filter(e => e.status === 'error').length;
      console.log(
        chalk.dim(
          `\nChecked ${res.entries.length} dependency(s) in ${elapsed}: ${outdatedCount} outdated, ${errCount} error(s).`
        )
      );
      return outdatedCount > 0 || errCount > 0 ? 1 : 0;
    } catch (err: any) {
      console.error(chalk.red(`${icons.error} Outdated check failed: ${err?.message || String(err)}`));
      return 1;
    }
  },
};
