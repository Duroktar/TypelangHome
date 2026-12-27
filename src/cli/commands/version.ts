// ============================================================================
// TypeLang CLI - Command: version
// ============================================================================

import chalk from 'chalk';
import { Command, CommandContext } from '../types';
import { TYPELANG_VERSION } from '../../lang/version';

export const versionCommand: Command = {
  name: 'version',
  aliases: ['-v', '--version'],
  description: 'Display TypeLang compiler version and environment information',
  usage: 'typelang version',
  async execute(_ctx: CommandContext): Promise<number> {
    console.log(chalk.bold.hex('#38bdf8')('TypeLang Compiler (tlc)'));
    console.log(`  Version:      ${chalk.bold(TYPELANG_VERSION)}`);
    console.log(`  Node:         ${process.version}`);
    console.log(`  Platform:     ${process.platform} (${process.arch})`);
    console.log(`  Pipeline:     Haskell-style Core IR / AST ➜ LLVM SSA & JavaScript`);
    console.log(`  Backends:     ${chalk.cyan('llvm')}, ${chalk.cyan('core')}, ${chalk.cyan('js')}, ${chalk.cyan('node')}`);
    return 0;
  }
};
