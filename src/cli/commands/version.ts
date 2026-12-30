// ============================================================================
// TypeLang CLI - Command: version
// ============================================================================

import path from 'path';
import chalk from 'chalk';
import { Command, CommandContext } from '../types';
import { TYPELANG_VERSION } from '../../lang/version';
import {
  checkProjectVersionMismatch,
  getManagedActiveVersion,
  getVersionsDir,
  listInstalledVersions,
} from '../version_manager';

export const versionCommand: Command = {
  name: 'version',
  aliases: ['-v', '--version'],
  description: 'Display TypeLang compiler version and environment information',
  usage: 'typelang version',
  async execute(ctx: CommandContext): Promise<number> {
    console.log(chalk.bold.hex('#38bdf8')('TypeLang Compiler (tlc)'));
    console.log(`  Version:      ${chalk.bold(TYPELANG_VERSION)}`);
    console.log(`  Node:         ${process.version}`);
    console.log(`  Platform:     ${process.platform} (${process.arch})`);

    const managed = getManagedActiveVersion();
    if (managed) {
      const entry = listInstalledVersions().find(v => v.version === managed);
      const arts = entry?.artifacts.length ? entry.artifacts.join(', ') : 'cli';
      console.log(`  Managed:      ${chalk.cyan(`v${managed}`)} ${chalk.dim(`(${path.join(getVersionsDir(), managed)})`)}`);
      console.log(`  Artifacts:    ${chalk.cyan(arts)}`);
    }

    const pinCheck = checkProjectVersionMismatch(ctx.cwd, TYPELANG_VERSION);
    if (pinCheck.pin.active) {
      const rel = path.relative(ctx.cwd, pinCheck.pin.active.filePath) || path.basename(pinCheck.pin.active.filePath);
      if (pinCheck.pin.active.version) {
        const status = pinCheck.mismatch
          ? chalk.yellow(`mismatch — run \`${pinCheck.fixCommand}\``)
          : chalk.green('matched');
        console.log(`  Project Pin:  ${chalk.bold(`v${pinCheck.pin.active.version}`)} ${chalk.dim(`(${rel})`)} [${status}]`);
      } else if (pinCheck.pin.warning) {
        console.log(`  Project Pin:  ${chalk.yellow(pinCheck.pin.warning)}`);
      }
      if (pinCheck.pin.conflict && pinCheck.pin.warning) {
        console.log(`  Pin Notice:   ${chalk.yellow(pinCheck.pin.warning)}`);
      }
    }

    console.log(`  Pipeline:     Haskell-style Core IR / AST ➜ LLVM SSA & JavaScript`);
    console.log(`  Backends:     ${chalk.cyan('llvm')}, ${chalk.cyan('core')}, ${chalk.cyan('js')}, ${chalk.cyan('node')}`);
    return 0;
  }
};
