// ============================================================================
// TypeLang CLI - Command: repl
// ============================================================================

import readline from 'readline';
import chalk from 'chalk';
import { Command, CommandContext } from '../types';
import { Lexer } from '../../lang/lexer';
import { Parser } from '../../lang/parser';
import { Program, Statement } from '../../lang/ast';
import { TypeChecker, createInitialEnv, createScopedEnv } from '../../lang/checker';
import { typeToString, prune } from '../../lang/types';
import { Evaluator, createInitialRuntimeEnv } from '../../lang/evaluator';
import { CoreLowerer } from '../../lang/core_lower';
import { coreToString } from '../../lang/core';
import { CoreLLVMCodeGen } from '../../lang/core_codegen_llvm';
import { LLVMInterpreter } from '../../lang/llvm_interpreter';
import { printDiagnostics } from '../terminal';

function isPersistentSessionStmt(stmt: Statement): boolean {
  switch (stmt.kind) {
    case 's_let':
    case 's_function':
    case 's_gadt':
    case 's_type_alias':
    case 's_module':
    case 's_import':
    case 's_extern_function':
    case 's_extern_type':
    case 's_extern_value':
    case 's_extern_module':
      return true;
    case 's_expr':
      return stmt.expr.kind === 'e_assign';
    default:
      return false;
  }
}

function isPrintOrVoidControlExpr(stmt: Statement): boolean {
  if (stmt.kind !== 's_expr') return true;
  const e = stmt.expr;
  if (e.kind === 'e_assign' || e.kind === 'e_for' || e.kind === 'e_while') return true;
  if (e.kind === 'e_call' && e.callee.kind === 'e_var' && (e.callee.name === 'print' || e.callee.name === 'println')) {
    return true;
  }
  return false;
}

export const replCommand: Command = {
  name: 'repl',
  aliases: ['interactive', 'i'],
  description: 'Launch an interactive TypeLang Read-Eval-Print Loop (REPL)',
  usage: 'typelang repl [options]',
  examples: [
    'typelang repl',
    'typelang repl --engine llvm',
    'typelang repl --engine js'
  ],
  options: [
    {
      name: 'engine',
      type: 'string',
      default: 'llvm',
      choices: ['llvm', 'js'],
      description: 'Execution engine: "llvm" (default) or "js"'
    }
  ],
  async execute(ctx: CommandContext): Promise<number> {
    const engine = String(ctx.flags.engine || 'llvm').toLowerCase();

    console.log(chalk.bold.hex('#38bdf8')('TypeLang Interactive REPL'));
    console.log(chalk.dim(`Engine: ${engine} | Type :help for commands, :quit to exit`));
    console.log('');

    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      prompt: chalk.bold.hex('#818cf8')('tl> ')
    });

    let buffer = '';
    let typeEnv = createInitialEnv();
    const replStdout: string[] = [];
    let runtimeEnv = createInitialRuntimeEnv(replStdout);
    let llvmSessionStmts: Statement[] = [];
    const evaluator = new Evaluator();
    const interpreter = new LLVMInterpreter();
    let settled = false;

    rl.prompt();

    return new Promise((resolve) => {
      const finish = () => {
        if (!settled) {
          settled = true;
          resolve(0);
        }
      };

      rl.on('line', (line) => {
        const trimmed = line.trim();

        // Check REPL meta-commands
        if (buffer === '' && trimmed.startsWith(':')) {
          const [cmd, ...args] = trimmed.split(' ');
          const argStr = args.join(' ');

          switch (cmd.toLowerCase()) {
            case ':q':
            case ':quit':
            case ':exit':
              console.log(chalk.dim('Bye!'));
              rl.close();
              finish();
              return;

            case ':help':
            case ':h':
              console.log(chalk.bold('REPL Commands:'));
              console.log('  :t, :type <expr>   Inspect the type of an expression');
              console.log('  :core <expr>       Show desugared Core IR representation');
              console.log('  :ast <expr>        Dump AST structure');
              console.log('  :clear, :reset     Reset the REPL session environment');
              console.log('  :q, :quit          Exit the REPL');
              break;

            case ':clear':
            case ':reset':
              typeEnv = createInitialEnv();
              replStdout.length = 0;
              runtimeEnv = createInitialRuntimeEnv(replStdout);
              llvmSessionStmts = [];
              console.log(chalk.dim('Session reset.'));
              break;

            case ':t':
            case ':type': {
              if (!argStr) {
                console.log(chalk.yellow('Usage: :type <expression>'));
              } else {
                try {
                  const pTokens = new Lexer(`let _it_ = ${argStr};`).tokenize();
                  const pAst = new Parser(pTokens).parseProgram();
                  const chk = new TypeChecker();
                  const scopedEnv = chk.checkProgram(pAst, createScopedEnv(typeEnv));
                  if (chk.diagnostics.filter(d => d.severity === 'error').length > 0) {
                    printDiagnostics(chk.diagnostics, `let _it_ = ${argStr};`, '<repl>');
                  } else {
                    const symType = scopedEnv.vars.get('_it_');
                    if (symType) {
                      console.log(chalk.cyan(argStr) + chalk.dim(' : ') + chalk.bold.green(typeToString(symType)));
                    }
                  }
                } catch (e: any) {
                  console.error(chalk.red(`Error: ${e.message}`));
                }
              }
              break;
            }

            case ':core': {
              if (!argStr) {
                console.log(chalk.yellow('Usage: :core <expression>'));
              } else {
                try {
                  const pTokens = new Lexer(argStr).tokenize();
                  const pAst = new Parser(pTokens).parseProgram();
                  const cProg = new CoreLowerer().lower({
                    statements: [...llvmSessionStmts, ...pAst.statements]
                  });
                  console.log(coreToString(cProg));
                } catch (e: any) {
                  console.error(chalk.red(`Error: ${e.message}`));
                }
              }
              break;
            }

            case ':ast': {
              if (!argStr) {
                console.log(chalk.yellow('Usage: :ast <expression>'));
              } else {
                try {
                  const pTokens = new Lexer(argStr).tokenize();
                  const pAst = new Parser(pTokens).parseProgram();
                  console.log(JSON.stringify(pAst, null, 2));
                } catch (e: any) {
                  console.error(chalk.red(`Error: ${e.message}`));
                }
              }
              break;
            }

            default:
              console.log(chalk.yellow(`Unknown REPL command "${cmd}". Type :help for commands.`));
          }

          rl.prompt();
          return;
        }

        // Multi-line continuation check
        buffer += (buffer ? '\n' : '') + line;

        const openBraces = (buffer.match(/\{/g) || []).length;
        const closeBraces = (buffer.match(/\}/g) || []).length;
        const openParens = (buffer.match(/\(/g) || []).length;
        const closeParens = (buffer.match(/\)/g) || []).length;
        const openBrackets = (buffer.match(/\[/g) || []).length;
        const closeBrackets = (buffer.match(/\]/g) || []).length;
        if (openBraces > closeBraces || openParens > closeParens || openBrackets > closeBrackets) {
          rl.setPrompt(chalk.dim('... '));
          rl.prompt();
          return;
        }

        rl.setPrompt(chalk.bold.hex('#818cf8')('tl> '));

        const codeToRun = buffer.trim();
        buffer = '';

        if (!codeToRun) {
          rl.prompt();
          return;
        }

        try {
          const tokens = new Lexer(codeToRun).tokenize();
          const ast = new Parser(tokens).parseProgram();
          const candidateEnv = createScopedEnv(typeEnv);
          const checker = new TypeChecker();
          checker.checkProgram(ast, candidateEnv);

          const errors = checker.diagnostics.filter(d => d.severity === 'error');
          if (errors.length > 0) {
            printDiagnostics(checker.diagnostics, codeToRun, '<repl>');
            rl.prompt();
            return;
          }

          // Type check passed cleanly: commit bindings into session typeEnv
          typeEnv = candidateEnv;

          if (engine === 'js') {
            const evalRes = evaluator.evalProgram(ast, runtimeEnv, replStdout);
            if (evalRes.stdout && evalRes.stdout.length > 0) {
              for (const chunk of evalRes.stdout) {
                process.stdout.write(chunk);
              }
            } else if (
              ast.statements.length === 1 &&
              !isPrintOrVoidControlExpr(ast.statements[0]) &&
              evalRes.result !== undefined &&
              evalRes.result !== null
            ) {
              const toStr = runtimeEnv.vars.get('to_string');
              const formatted = typeof toStr === 'function' ? toStr(evalRes.result) : String(evalRes.result);
              console.log(chalk.dim('➜ ') + formatted);
            }
          } else {
            let execStmts: Statement[] = ast.statements;
            if (ast.statements.length === 1 && !isPrintOrVoidControlExpr(ast.statements[0])) {
              const exprStmt = ast.statements[0];
              if (exprStmt.kind === 's_expr') {
                const exprChecker = new TypeChecker();
                const inferredType = prune(exprChecker.checkProgram({
                  statements: [
                    ...llvmSessionStmts,
                    { kind: 's_let', name: '__repl_val__', isMut: false, init: exprStmt.expr, loc: exprStmt.loc }
                  ]
                }).vars.get('__repl_val__')!);
                if (!(inferredType.kind === 'prim' && inferredType.name === 'void')) {
                  execStmts = [
                    {
                      kind: 's_expr',
                      expr: {
                        kind: 'e_call',
                        callee: { kind: 'e_var', name: 'println', loc: exprStmt.loc },
                        args: [exprStmt.expr],
                        loc: exprStmt.loc
                      },
                      loc: exprStmt.loc
                    }
                  ];
                }
              }
            }

            const combinedProgram: Program = {
              statements: [...llvmSessionStmts, ...execStmts]
            };
            const lowerer = new CoreLowerer();
            const coreProg = lowerer.lower(combinedProgram);
            const codegen = new CoreLLVMCodeGen();
            const llvmIR = codegen.generate(coreProg);
            const res = interpreter.execute(llvmIR);
            if (res.stdout && res.stdout.length > 0) {
              for (const out of res.stdout) {
                console.log(out);
              }
            }
            if (res.error) {
              console.error(chalk.red(`Error: ${res.error}`));
            } else {
              for (const stmt of ast.statements) {
                if (isPersistentSessionStmt(stmt)) {
                  llvmSessionStmts.push(stmt);
                }
              }
            }
          }
        } catch (err: any) {
          console.error(chalk.red(`Parse error: ${err.message}`));
        }

        rl.prompt();
      });

      rl.on('close', () => {
        finish();
      });
    });
  }
};
