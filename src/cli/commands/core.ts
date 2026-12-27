// ============================================================================
// TypeLang CLI - Command: core
// ============================================================================

import fs from 'fs';
import chalk from 'chalk';
import { Command, CommandContext } from '../types';
import { Lexer } from '../../lang/lexer';
import { Parser } from '../../lang/parser';
import { TypeChecker } from '../../lang/checker';
import { Program } from '../../lang/ast';
import { CoreLowerer } from '../../lang/core_lower';
import { coreToString, CoreExpr, CoreProgram } from '../../lang/core';
import { printDiagnostics, icons } from '../terminal';
import { resolveCliEntry, compileCliProject, printWorkspaceDiagnostics } from '../project';

export const coreCommand: Command = {
  name: 'core',
  description: 'Lower TypeLang project or source code to Haskell-style Core Intermediate Representation',
  usage: 'typelang core [file.tl] [options]',
  examples: [
    'typelang core',
    'typelang core main.tl',
    'typelang core -e "let x = 10; x + 5"',
    'typelang core main.tl --stats'
  ],
  options: [
    {
      name: 'eval',
      short: 'e',
      type: 'string',
      description: 'Evaluate inline TypeLang source code string directly'
    },
    {
      name: 'stats',
      type: 'boolean',
      description: 'Display IR node distribution and statistic summary'
    },
    {
      name: 'no-check',
      type: 'boolean',
      description: 'Skip type checking before lowering'
    }
  ],
  async execute(ctx: CommandContext): Promise<number> {
    const inlineCode = ctx.flags.eval ? String(ctx.flags.eval) : undefined;
    const fileArg = ctx.args[0];

    try {
      let ast: Program;

      if (inlineCode) {
        const tokens = new Lexer(inlineCode).tokenize();
        ast = new Parser(tokens).parseProgram();
        if (!ctx.flags['no-check']) {
          const checker = new TypeChecker();
          checker.checkProgram(ast);
          const errors = checker.diagnostics.filter(d => d.severity === 'error');
          if (errors.length > 0) {
            printDiagnostics(checker.diagnostics, inlineCode, '<eval>');
            console.error(chalk.red(`\n${icons.error} Core lowering aborted due to type errors.`));
            return 1;
          }
        }
      } else if (ctx.flags['no-check']) {
        const resolved = resolveCliEntry(ctx.cwd, fileArg);
        const sourceCode = fs.readFileSync(resolved.entryPath, 'utf8');
        ast = new Parser(new Lexer(sourceCode).tokenize()).parseProgram();
      } else {
        const proj = compileCliProject(ctx.cwd, fileArg);
        const errors = proj.diagnostics.filter(d => d.severity === 'error');
        if (errors.length > 0 || !proj.linkedProgram) {
          if (proj.diagnostics.length > 0) {
            printWorkspaceDiagnostics(proj.diagnostics, proj.host, ctx.cwd, proj.entryPath);
          }
          console.error(chalk.red(`\n${icons.error} Core lowering aborted due to type errors.`));
          return 1;
        }
        ast = proj.linkedProgram;
      }

      const lowerer = new CoreLowerer();
      const coreProg = lowerer.lower(ast);
      const formatted = coreToString(coreProg);

      console.log(formatted);

      if (ctx.flags.stats) {
        const stats = computeCoreStats(coreProg);
        console.log(chalk.dim('\n' + '─'.repeat(40)));
        console.log(chalk.bold.cyan('📊 TypeLang Core IR Statistics:'));
        console.log(`  Declarations:     ${stats.decls}`);
        console.log(`  Lambdas (λ):      ${stats.lambdas}`);
        console.log(`  Applications (@): ${stats.apps}`);
        console.log(`  Case / Matches:   ${stats.cases}`);
        console.log(`  Constructors:     ${stats.constructors}`);
        console.log(`  Let bindings:     ${stats.lets}`);
        console.log(chalk.dim('─'.repeat(40)));
      }

      return 0;
    } catch (err: any) {
      console.error(chalk.red(`${icons.error} Core lowering failed: ${err.message || String(err)}`));
      return 1;
    }
  }
};

function computeCoreStats(prog: CoreProgram) {
  let decls = prog.decls.length;
  let lambdas = 0;
  let apps = 0;
  let cases = 0;
  let constructors = 0;
  let lets = 0;

  function walk(expr: CoreExpr) {
    if (!expr) return;
    switch (expr.kind) {
      case 'e_lam':
        lambdas++;
        walk(expr.body);
        break;
      case 'e_app':
        apps++;
        walk(expr.fn);
        walk(expr.arg);
        break;
      case 'e_let':
        lets++;
        walk(expr.val);
        walk(expr.body);
        break;
      case 'e_case':
        cases++;
        walk(expr.scrutinee);
        for (const arm of expr.arms) {
          walk(arm.body);
        }
        break;
      case 'e_con':
        constructors++;
        for (const arg of expr.args) walk(arg);
        break;
      case 'e_prim':
        for (const arg of expr.args) walk(arg);
        break;
      default:
        break;
    }
  }

  for (const d of prog.decls) {
    walk(d.body);
  }
  if (prog.mainExpr) {
    walk(prog.mainExpr);
  }

  return { decls, lambdas, apps, cases, constructors, lets };
}
