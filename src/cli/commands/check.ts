// ============================================================================
// TypeLang CLI - Command: check
// ============================================================================

import path from 'path';
import chalk from 'chalk';
import { Command, CommandContext } from '../types';
import { Lexer } from '../../lang/lexer';
import { NodeSystemHost, ProjectWorkspace } from '../../lang/workspace';
import { icons, formatTime } from '../terminal';
import { compileCliProject, printWorkspaceDiagnostics, tryFastCheckFromDiskCache } from '../project';

export async function executeCheckWithWorkspace(
  ctx: CommandContext,
  workspace?: ProjectWorkspace,
  changedPath?: string | null
): Promise<number> {
  const fileArg = ctx.args[0];
  const startTime = performance.now();
  const isStrict = Boolean(ctx.flags.strict);
  const isJson = Boolean(ctx.flags.json);
  const dumpAst = Boolean(ctx.flags['dump-ast']);
  const noCache = Boolean(ctx.flags['no-cache']);

  try {
    // Fast-path: cold CLI check skips full lex/parse/typecheck when disk cache is fresh
    if (!workspace && !dumpAst && !noCache) {
      const hit = tryFastCheckFromDiskCache(ctx.cwd, fileArg);
      if (hit) {
        const entryName = path.relative(ctx.cwd, hit.entryPath) || path.basename(hit.entryPath);
        const errors = hit.diagnostics.filter(d => d.severity === 'error');
        const warnings = hit.diagnostics.filter(d => d.severity === 'warning');
        const elapsed = formatTime(performance.now() - startTime);

        if (isJson) {
          console.log(JSON.stringify({
            file: hit.entryPath,
            filesChecked: hit.filesChecked,
            cached: true,
            passed: errors.length === 0 && (!isStrict || warnings.length === 0),
            diagnostics: hit.diagnostics
          }, null, 2));
          return errors.length > 0 || (isStrict && warnings.length > 0) ? 1 : 0;
        }

        if (hit.diagnostics.length > 0) {
          printWorkspaceDiagnostics(hit.diagnostics, hit.host, ctx.cwd, hit.entryPath);
        }

        if (errors.length > 0 || (isStrict && warnings.length > 0)) {
          console.log(
            chalk.red(`\n${icons.error} Check failed with ${errors.length} error(s) and ${warnings.length} warning(s) [${elapsed}] `) +
            chalk.dim('(cached)')
          );
          return 1;
        }

        const fileCountNote = hit.filesChecked > 1 ? `${hit.filesChecked} files, ` : '';
        const warnNotice = warnings.length > 0 ? chalk.yellow(` (${warnings.length} warning${warnings.length > 1 ? 's' : ''})`) : '';
        console.log(
          chalk.green(`${icons.success} Checked `) +
          chalk.bold(entryName) +
          chalk.dim(` (${fileCountNote}cached) in ${elapsed}${warnNotice}`)
        );
        return 0;
      }
    }

    const proj = compileCliProject(ctx.cwd, fileArg, {
      workspace,
      useCache: !noCache,
      changedPath,
    });
    const entryName = path.relative(ctx.cwd, proj.entryPath) || path.basename(proj.entryPath);

    const errors = proj.diagnostics.filter(d => d.severity === 'error');
    const warnings = proj.diagnostics.filter(d => d.severity === 'warning');

    if (isJson) {
      console.log(JSON.stringify({
        file: proj.entryPath,
        filesChecked: proj.records.length || 1,
        passed: errors.length === 0 && (!isStrict || warnings.length === 0),
        diagnostics: proj.diagnostics
      }, null, 2));
      return errors.length > 0 || (isStrict && warnings.length > 0) ? 1 : 0;
    }

    if (dumpAst && proj.linkedProgram) {
      console.log(JSON.stringify(proj.linkedProgram, null, 2));
    }

    if (proj.diagnostics.length > 0) {
      printWorkspaceDiagnostics(proj.diagnostics, proj.host, ctx.cwd, proj.entryPath);
    }

    const elapsed = formatTime(performance.now() - startTime);

    if (errors.length > 0 || (isStrict && warnings.length > 0)) {
      console.log(
        chalk.red(`\n${icons.error} Check failed with ${errors.length} error(s) and ${warnings.length} warning(s) [${elapsed}].`)
      );
      return 1;
    }

    const entrySource = proj.host.readFile(proj.entryPath) || '';
    const tokenCount = new Lexer(entrySource).tokenize().length;
    const declCount = proj.linkedProgram?.statements.length ?? 0;
    const fileCountNote = proj.records.length > 1 ? `, ${proj.records.length} files` : '';
    const warnNotice = warnings.length > 0 ? chalk.yellow(` (${warnings.length} warning${warnings.length > 1 ? 's' : ''})`) : '';
    console.log(
      chalk.green(`${icons.success} Checked `) +
      chalk.bold(entryName) +
      chalk.dim(` (${tokenCount} tokens, ${declCount} top-level decls${fileCountNote}) in ${elapsed}${warnNotice}`)
    );
    return 0;
  } catch (err: any) {
    console.error(chalk.red(`${icons.error} Check error: ${err.message || String(err)}`));
    return 1;
  }
}

export const checkCommand: Command = {
  name: 'check',
  aliases: ['c'],
  description: 'Type-check and validate TypeLang source files or project manifest without generating code',
  usage: 'typelang check [file.tl] [options]',
  examples: [
    'typelang check',
    'typelang check src/main.tl',
    'typelang check src/main.tl --strict',
    'typelang check src/main.tl --json',
    'typelang check --no-cache',
    'typelang check --watch'
  ],
  options: [
    {
      name: 'strict',
      short: 's',
      type: 'boolean',
      description: 'Treat warnings as errors'
    },
    {
      name: 'json',
      type: 'boolean',
      description: 'Output diagnostics in JSON format for IDE/CI tooling'
    },
    {
      name: 'dump-ast',
      type: 'boolean',
      description: 'Print AST structure on successful parse'
    },
    {
      name: 'no-cache',
      type: 'boolean',
      description: 'Bypass incremental disk cache for a clean full check'
    },
    {
      name: 'watch',
      short: 'w',
      type: 'boolean',
      description: 'Watch project files and re-check on every save'
    }
  ],
  async execute(ctx: CommandContext): Promise<number> {
    if (ctx.flags.watch || ctx.flags.w) {
      const { watchProjectLoop } = await import('./watch');
      const persistentWorkspace = new ProjectWorkspace(new NodeSystemHost());
      return watchProjectLoop({
        watchDir: ctx.cwd,
        label: 'check',
        onTrigger: async (changedRelPath) =>
          executeCheckWithWorkspace(
            {
              ...ctx,
              flags: { ...ctx.flags, watch: false, w: false },
            },
            persistentWorkspace,
            changedRelPath
          ),
      });
    }
    return executeCheckWithWorkspace(ctx);
  }
};
