// ============================================================================
// TypeLang CLI - Command: run
// ============================================================================

import chalk from 'chalk';
import { Command, CommandContext } from '../types';
import { Lexer } from '../../lang/lexer';
import { Parser } from '../../lang/parser';
import { TypeChecker } from '../../lang/checker';
import { Program } from '../../lang/ast';
import { CoreLowerer } from '../../lang/core_lower';
import { CoreLLVMCodeGen } from '../../lang/core_codegen_llvm';
import { LLVMInterpreter } from '../../lang/llvm_interpreter';
import { Evaluator } from '../../lang/evaluator';
import { NodeSystemHost, ProjectWorkspace } from '../../lang/workspace';
import { printDiagnostics, icons, formatTime } from '../terminal';
import { compileCliProject, printWorkspaceDiagnostics } from '../project';
import { maybeRunGraphicsProgram } from '../graphics_runner';

export async function executeRunWithWorkspace(
  ctx: CommandContext,
  workspace?: ProjectWorkspace,
  changedPath?: string | null
): Promise<number> {
  const inlineCode = ctx.flags.eval ? String(ctx.flags.eval) : undefined;
  const fileArg = ctx.args[0];

  const engine = String(ctx.flags.engine || 'llvm').toLowerCase();
  const showTiming = Boolean(ctx.flags.time);
  const noCache = Boolean(ctx.flags['no-cache']);
  const totalStart = performance.now();

  try {
    let programAst: Program;

    if (inlineCode) {
      const lexer = new Lexer(inlineCode);
      const tokens = lexer.tokenize();
      const parser = new Parser(tokens);
      programAst = parser.parseProgram();

      const checker = new TypeChecker();
      checker.checkProgram(programAst);
      const errors = checker.diagnostics.filter(d => d.severity === 'error');
      if (errors.length > 0) {
        printDiagnostics(checker.diagnostics, inlineCode, '<eval>');
        console.error(chalk.red(`\n${icons.error} Run aborted due to type errors.`));
        return 1;
      }
    } else {
      const proj = compileCliProject(ctx.cwd, fileArg, {
        workspace,
        useCache: !noCache,
        changedPath,
      });
      const errors = proj.diagnostics.filter(d => d.severity === 'error');
      if (errors.length > 0 || !proj.linkedProgram) {
        if (proj.diagnostics.length > 0) {
          printWorkspaceDiagnostics(proj.diagnostics, proj.host, ctx.cwd, proj.entryPath);
        }
        console.error(chalk.red(`\n${icons.error} Run aborted due to type errors.`));
        return 1;
      }
      programAst = proj.linkedProgram;
    }

    const gfxExit = await maybeRunGraphicsProgram(
      programAst,
      inlineCode ? 'TypeLang App' : (fileArg || 'TypeLang Project'),
      ctx
    );
    if (gfxExit !== null) {
      return gfxExit;
    }

    if (engine === 'js') {
      let streamed = false;
      const evaluator = new Evaluator({
        onStdout: (chunk) => {
          streamed = true;
          process.stdout.write(chunk);
        },
      });
      const evalRes = evaluator.evalProgram(programAst);

      if (!streamed) {
        for (const chunk of evalRes.stdout) {
          process.stdout.write(chunk);
        }
      }

      if (showTiming) {
        console.log(chalk.dim(`\nFinished in ${formatTime(performance.now() - totalStart)}`));
      }
      return 0;
    }

    // Unified Core IR -> LLVM execution
    const lowerer = new CoreLowerer();
    const coreProgram = lowerer.lower(programAst);
    const codegen = new CoreLLVMCodeGen();
    const llvmIR = codegen.generate(coreProgram);

    let streamed = false;
    const interpreter = new LLVMInterpreter();
    const execResult = interpreter.execute(llvmIR, {
      onStdout: (chunk) => {
        streamed = true;
        process.stdout.write(chunk);
      },
    });

    if (!streamed && execResult.stdout && execResult.stdout.length > 0) {
      for (const line of execResult.stdout) {
        process.stdout.write(line + '\n');
      }
    }

    if (execResult.error) {
      console.error(chalk.red(`${icons.error} Runtime error: ${execResult.error}`));
      return execResult.exitCode || 1;
    }

    if (showTiming) {
      console.log(chalk.dim(`\nFinished in ${formatTime(performance.now() - totalStart)} (exit code: ${execResult.exitCode})`));
    }

    return execResult.exitCode || 0;
  } catch (err: any) {
    console.error(chalk.red(`${icons.error} Execution failed: ${err.message || String(err)}`));
    return 1;
  }
}

export const runCommand: Command = {
  name: 'run',
  aliases: ['r', 'exec'],
  description: 'Compile and immediately execute TypeLang project, file, or inline expression',
  usage: 'typelang run [file.tl] [options]',
  examples: [
    'typelang run',
    'typelang run main.tl',
    'typelang run main.tl --engine llvm',
    'typelang run -e "println(21 * 2);"',
    'typelang run main.tl --engine js',
    'typelang run main.tl --web',
    'typelang run main.tl --headless',
    'typelang run --watch'
  ],
  options: [
    {
      name: 'eval',
      short: 'e',
      type: 'string',
      description: 'Evaluate inline TypeLang source code string directly'
    },
    {
      name: 'engine',
      type: 'string',
      default: 'llvm',
      choices: ['llvm', 'js'],
      description: 'Execution engine: "llvm" (Core IR + SSA interpreter) or "js" (tree-walking evaluator)'
    },
    {
      name: 'headless',
      type: 'boolean',
      description: 'Run Raylib/ImGui programs headlessly for 1 frame and exit cleanly'
    },
    {
      name: 'web',
      type: 'boolean',
      description: 'Launch an interactive local HTML5 Canvas preview server for Raylib/ImGui apps'
    },
    {
      name: 'native',
      type: 'boolean',
      description: 'Compile and launch a native graphics window for Raylib/ImGui apps'
    },
    {
      name: 'time',
      type: 'boolean',
      description: 'Print compilation and execution timings'
    },
    {
      name: 'no-cache',
      type: 'boolean',
      description: 'Skip updating the incremental disk cache'
    },
    {
      name: 'watch',
      short: 'w',
      type: 'boolean',
      description: 'Watch project files and re-run on every save'
    }
  ],
  async execute(ctx: CommandContext): Promise<number> {
    if (ctx.flags.watch || ctx.flags.w) {
      const { watchProjectLoop } = await import('./watch');
      const persistentWorkspace = new ProjectWorkspace(new NodeSystemHost());
      return watchProjectLoop({
        watchDir: ctx.cwd,
        label: 'run',
        onTrigger: async (changedRelPath) =>
          executeRunWithWorkspace(
            {
              ...ctx,
              flags: { ...ctx.flags, watch: false, w: false },
            },
            persistentWorkspace,
            changedRelPath
          ),
      });
    }
    return executeRunWithWorkspace(ctx);
  }
};
