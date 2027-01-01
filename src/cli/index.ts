// ============================================================================
// TypeLang Compiler CLI (tlc / typelang)
// Main CLI Entry Point & Command Dispatcher
// ============================================================================

import chalk from 'chalk';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { cliRegistry } from './registry';
import { parseArgs } from './args';
import { CommandContext } from './types';
import { DapWorkerData, runDapWorker } from '../dap/session';

// Import standard commands
import { checkCommand } from './commands/check';
import { buildCommand } from './commands/build';
import { runCommand } from './commands/run';
import { debugCommand } from './commands/debug';
import { coreCommand } from './commands/core';
import { formatCommand } from './commands/format';
import { replCommand } from './commands/repl';
import { docsCommand } from './commands/docs';
import { examplesCommand } from './commands/examples';
import { verifyCommand } from './commands/verify';
import { initCommand } from './commands/init';
import { installCommand } from './commands/install';
import { updateCommand } from './commands/update';
import { upgradeCommand } from './commands/upgrade';
import { useCommand } from './commands/use';
import { removeCommand } from './commands/remove';
import { outdatedCommand } from './commands/outdated';
import { watchCommand } from './commands/watch';
import { versionCommand } from './commands/version';
import { helpCommand } from './commands/help';
import { completionsCommand } from './commands/completions';
import { checkProjectVersionMismatch } from './version_manager';
import { TYPELANG_VERSION } from '../lang/version';
import { icons } from './terminal';

// Register standard commands
cliRegistry
  .register(initCommand)
  .register(installCommand)
  .register(updateCommand)
  .register(removeCommand)
  .register(outdatedCommand)
  .register(upgradeCommand)
  .register(useCommand)
  .register(checkCommand)
  .register(buildCommand)
  .register(runCommand)
  .register(debugCommand)
  .register(watchCommand)
  .register(coreCommand)
  .register(formatCommand)
  .register(replCommand)
  .register(docsCommand)
  .register(examplesCommand)
  .register(verifyCommand)
  .register(versionCommand)
  .register(completionsCommand)
  .register(helpCommand);

export { cliRegistry };

export async function runCli(
  argv: string[] = process.argv.slice(2),
  options: { cwd?: string; stdin?: NodeJS.ReadableStream; stdout?: NodeJS.WritableStream } = {}
): Promise<number> {
  const cwd = options.cwd ?? process.cwd();
  const stdin = options.stdin;
  const stdout = options.stdout;

  // Check for immediate version or help flags
  if (argv.includes('--version') || argv.includes('-v')) {
    const ctx: CommandContext = {
      args: [],
      flags: {},
      rawArgs: argv,
      cwd,
      log: console.log,
      error: console.error,
      warn: console.warn,
      exit: process.exit
    };
    await versionCommand.execute(ctx);
    return 0;
  }

  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    if (argv.length === 0) {
      // If no arguments and stdout is a terminal, launch REPL or display help
      const ctx: CommandContext = {
        args: [],
        flags: {},
        rawArgs: argv,
        cwd,
        log: console.log,
        error: console.error,
        warn: console.warn,
        exit: process.exit
      };
      await helpCommand.execute(ctx);
      return 0;
    }
  }

  const parsed = parseArgs(argv);
  const commandName = parsed.command;

  // If commandName is not a registered command, but looks like a .tl file, default to 'run'
  if (commandName && !cliRegistry.has(commandName) && (commandName.endsWith('.tl') || commandName.endsWith('.typelang'))) {
    const runCmd = cliRegistry.get('run')!;
    const ctx: CommandContext = {
      args: [commandName, ...parsed.args],
      flags: parsed.flags,
      rawArgs: argv,
      cwd,
      log: console.log,
      error: console.error,
      warn: console.warn,
      exit: process.exit
    };
    const exitCode = await runCmd.execute(ctx);
    return typeof exitCode === 'number' ? exitCode : 0;
  }

  // If -e inline eval is passed without command
  if (!commandName && (parsed.flags.eval || parsed.flags.e)) {
    const runCmd = cliRegistry.get('run')!;
    const ctx: CommandContext = {
      args: parsed.args,
      flags: parsed.flags,
      rawArgs: argv,
      cwd,
      log: console.log,
      error: console.error,
      warn: console.warn,
      exit: process.exit
    };
    const exitCode = await runCmd.execute(ctx);
    return typeof exitCode === 'number' ? exitCode : 0;
  }

  if (!commandName) {
    const ctx: CommandContext = {
      args: [],
      flags: parsed.flags,
      rawArgs: argv,
      cwd,
      log: console.log,
      error: console.error,
      warn: console.warn,
      exit: process.exit
    };
    await helpCommand.execute(ctx);
    return 0;
  }

  const cmd = cliRegistry.get(commandName);
  if (!cmd) {
    console.error(chalk.red(`Unknown command: "${commandName}"`));
    console.log(chalk.dim('Run `typelang help` to see all available commands.'));
    return 1;
  }

  // Check if subcommand requested help (e.g. `typelang build --help`)
  if (parsed.flags.help || parsed.flags.h) {
    const helpCtx: CommandContext = {
      args: [cmd.name],
      flags: {},
      rawArgs: argv,
      cwd,
      log: console.log,
      error: console.error,
      warn: console.warn,
      exit: process.exit
    };
    await helpCommand.execute(helpCtx);
    return 0;
  }

  // Re-parse with command options config to ensure correct flag types
  const specializedParsed = parseArgs(argv.slice(1), cmd.options || []);

  const ctx: CommandContext = {
    args: specializedParsed.positional,
    flags: { ...parsed.flags, ...specializedParsed.flags },
    rawArgs: argv,
    cwd,
    log: console.log,
    error: console.error,
    warn: console.warn,
    exit: process.exit,
    stdin,
    stdout,
  };

  // Pre-flight project version pin check (stderr-only so stdout & --json stay clean)
  const skipPinCheck = new Set(['help', 'version', 'completions', 'upgrade', 'use', 'init']);
  if (!skipPinCheck.has(cmd.name)) {
    const pinCheck = checkProjectVersionMismatch(cwd, TYPELANG_VERSION);
    if (pinCheck.mismatch && pinCheck.message) {
      if (pinCheck.strict) {
        console.error(chalk.red(`${icons.error} ${pinCheck.message}`));
        console.error(chalk.dim('  (Blocked because TYPELANG_STRICT_VERSION=1 is set.)'));
        return 1;
      }
      if (!pinCheck.suppressed) {
        console.error(chalk.yellow(`${icons.warning} ${pinCheck.message}`));
      }
    } else if (!pinCheck.suppressed && pinCheck.message) {
      console.error(chalk.yellow(`${icons.warning} ${pinCheck.message}`));
    }
  }

  try {
    const exitCode = await cmd.execute(ctx);
    return typeof exitCode === 'number' ? exitCode : 0;
  } catch (err: any) {
    console.error(chalk.red(`Command error: ${err.message || String(err)}`));
    return 1;
  }
}

// Dispatch as DAP worker thread when self-spawned by `typelang debug`
if (!isMainThread && workerData && (workerData as DapWorkerData).__tlDapWorker && parentPort) {
  runDapWorker(workerData as DapWorkerData);
} else if (isMainThread && typeof process !== 'undefined' && process.argv && process.argv[1]) {
  const arg1 = process.argv[1];
  const isDirectEntry =
    arg1.endsWith('index.ts') ||
    arg1.endsWith('index.js') ||
    arg1.includes('typelang') ||
    arg1.includes('tlc');

  if (isDirectEntry) {
    runCli().then((code) => {
      if (code !== 0) {
        process.exit(code);
      }
    }).catch((err) => {
      console.error(err);
      process.exit(1);
    });
  }
}
