// ============================================================================
// TypeLang CLI - Command: remove
// ============================================================================

import path from 'path';
import chalk from 'chalk';
import { Command, CommandContext } from '../types';
import { removeProjectDependency } from '../package_manager';
import { icons, formatTime } from '../terminal';

export const removeCommand: Command = {
  name: 'remove',
  aliases: ['rm', 'uninstall'],
  description: 'Remove a dependency from typelang.toml / typelang.jsonc and prune unused lockfile/vendor entries',
  usage: 'typelang remove <alias|git-url> [--no-prune]',
  examples: [
    'typelang remove MathLib',
    'typelang remove gist.github.com/octocat/demo123'
  ],
  options: [
    {
      name: 'no-prune',
      type: 'boolean',
      description: 'Keep unreachable entries in typelang.lock and ./vendor/'
    }
  ],
  async execute(ctx: CommandContext): Promise<number> {
    const startTime = performance.now();
    const target = ctx.args[0];
    if (!target) {
      console.error(chalk.red(`${icons.error} Usage: typelang remove <alias|git-url>`));
      return 1;
    }

    try {
      const res = await removeProjectDependency({
        cwd: ctx.cwd,
        target,
        prune: !ctx.flags['no-prune'],
      });

      const elapsed = formatTime(performance.now() - startTime);
      const manifestName = path.basename(res.manifestPath);
      console.log(
        chalk.green(`${icons.success} Removed '${res.removedAlias}'`) +
        (res.removedCanonical ? chalk.dim(` (${res.removedCanonical})`) : '') +
        chalk.dim(` from ${manifestName} in ${elapsed}`)
      );
      if (res.prunedCanonicals.length > 0) {
        console.log(chalk.dim(`  Pruned ${res.prunedCanonicals.length} unreachable package(s): ${res.prunedCanonicals.join(', ')}`));
      }
      return 0;
    } catch (err: any) {
      console.error(chalk.red(`${icons.error} Remove failed: ${err?.message || String(err)}`));
      return 1;
    }
  },
};
