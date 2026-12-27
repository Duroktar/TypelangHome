// ============================================================================
// TypeLang CLI - Command: verify
// ============================================================================

import path from 'path';
import chalk from 'chalk';
import { Command, CommandContext } from '../types';
import { EXAMPLES } from '../../lang/examples';
import {
  verifyProgramParity,
  verifyCheckedAstParity,
  verifyExampleParity,
  ParityReport,
  BackendExecutionReport,
} from '../../lang/parity';
import { compileCliProject } from '../project';
import { icons, formatTime } from '../terminal';

const SMOKE_IDS = new Set([
  'gadt_eval',
  'records_methods',
  'pattern_matching',
  'monads_do_where',
  '45_typechecker_stress_test',
]);

function formatBackendBadge(label: string, rep: BackendExecutionReport): string {
  if (rep.status === 'pass') return chalk.green(`${label}:ok(${rep.durationMs}ms)`);
  if (rep.status === 'skipped') return chalk.dim(`${label}:skip`);
  return chalk.red(`${label}:FAIL`);
}

function printReportDiff(report: ParityReport): void {
  const d = report.diff;
  if (!d) return;
  console.log(chalk.red(`    Cause (${d.mismatchKind}): ${d.message}`));
  if (d.lineIndex !== undefined) {
    console.log(chalk.dim(`    Divergence at line ${d.lineIndex + 1}:`));
    if (d.expected !== undefined) {
      console.log(chalk.cyan(`      Expected:  ${JSON.stringify(d.expected)}`));
    }
    if (d.evaluator !== undefined) {
      console.log(chalk.yellow(`      Evaluator: ${JSON.stringify(d.evaluator)}`));
    }
    if (d.js !== undefined) {
      console.log(chalk.blue(`      JS:        ${JSON.stringify(d.js)}`));
    }
    if (d.llvm !== undefined) {
      console.log(chalk.magenta(`      LLVM:      ${JSON.stringify(d.llvm)}`));
    }
  } else {
    const maxPreview = 4;
    if (report.evaluator.lines.length > 0 || report.js.lines.length > 0 || report.llvm.lines.length > 0) {
      console.log(chalk.yellow(`      Evaluator (${report.evaluator.lines.length}L): ${JSON.stringify(report.evaluator.lines.slice(0, maxPreview))}`));
      console.log(chalk.blue(`      JS        (${report.js.lines.length}L): ${JSON.stringify(report.js.lines.slice(0, maxPreview))}`));
      console.log(chalk.magenta(`      LLVM      (${report.llvm.lines.length}L): ${JSON.stringify(report.llvm.lines.slice(0, maxPreview))}`));
    }
  }
}

export const verifyCommand: Command = {
  name: 'verify',
  aliases: ['parity'],
  description: 'Verify 3-way behavioral parity across Evaluator, JavaScript, and LLVM backends',
  usage: 'typelang verify [file.tl | -e <code> | --examples] [options]',
  examples: [
    'typelang verify program.tl',
    'typelang verify -e "println(to_string(6 * 7));"',
    'typelang verify --examples',
    'typelang verify --examples --smoke',
    'typelang verify --examples --filter=higher_order_types --json',
  ],
  options: [
    {
      name: 'eval',
      short: 'e',
      type: 'string',
      description: 'Verify inline TypeLang code string',
    },
    {
      name: 'examples',
      type: 'boolean',
      description: 'Run verification across built-in TypeLang examples',
    },
    {
      name: 'smoke',
      type: 'boolean',
      description: 'Verify smoke subset of built-in examples',
    },
    {
      name: 'filter',
      type: 'string',
      description: 'Filter built-in examples by id, name, or category',
    },
    {
      name: 'json',
      type: 'boolean',
      description: 'Output structured parity verification results as JSON',
    },
    {
      name: 'verbose',
      type: 'boolean',
      description: 'Display full stdout output lines for verified programs',
    },
  ],
  async execute(ctx: CommandContext): Promise<number> {
    const isJson = Boolean(ctx.flags.json);
    const isVerbose = Boolean(ctx.flags.verbose);
    const isExamples = Boolean(ctx.flags.examples) || Boolean(ctx.flags.smoke);
    const isSmoke = Boolean(ctx.flags.smoke);
    const filterRaw = typeof ctx.flags.filter === 'string' ? ctx.flags.filter.trim().toLowerCase() : '';

    if (isExamples) {
      const startTime = performance.now();
      const selected = EXAMPLES.filter(ex => {
        if (isSmoke && !SMOKE_IDS.has(ex.id)) return false;
        if (filterRaw) {
          return (
            ex.id.toLowerCase().includes(filterRaw) ||
            ex.name.toLowerCase().includes(filterRaw) ||
            ex.category.toLowerCase().includes(filterRaw)
          );
        }
        return true;
      });

      if (selected.length === 0) {
        if (isJson) {
          console.log(JSON.stringify({ total: 0, passed: 0, failed: 0, durationMs: 0, reports: [] }, null, 2));
        } else {
          console.error(chalk.red(`${icons.error} No examples matched filter "${filterRaw}".`));
        }
        return 1;
      }

      const reports: ParityReport[] = selected.map(ex => verifyExampleParity(ex));
      const passedCount = reports.filter(r => r.passed).length;
      const failedCount = reports.length - passedCount;
      const totalDurationMs = Math.round(performance.now() - startTime);

      if (isJson) {
        console.log(
          JSON.stringify(
            {
              total: reports.length,
              passed: passedCount,
              failed: failedCount,
              durationMs: totalDurationMs,
              reports,
            },
            null,
            2
          )
        );
        return failedCount > 0 ? 1 : 0;
      }

      console.log(chalk.bold.hex('#38bdf8')(`\nTypeLang 3-Way Codegen Parity Verification (${reports.length} examples)\n`));

      for (const r of reports) {
        const icon = r.passed ? chalk.green(icons.success) : chalk.red(icons.error);
        const kindTag = chalk.dim(`[${r.kind}]`);
        const badges = [
          formatBackendBadge('EV', r.evaluator),
          formatBackendBadge('JS', r.js),
          formatBackendBadge('LLVM', r.llvm),
        ].join('  ');
        console.log(`  ${icon} ${kindTag} ${chalk.bold(r.name)}  ${badges}`);
        if (!r.passed) {
          printReportDiff(r);
        } else if (isVerbose && r.kind === 'console' && r.llvm.lines.length > 0) {
          console.log(chalk.dim(`    stdout (${r.llvm.lines.length}L): ${r.llvm.lines.slice(0, 3).join(' | ')}`));
        }
      }

      const consoleCount = reports.filter(r => r.kind === 'console').length;
      const domCount = reports.filter(r => r.kind === 'dom').length;
      const errorCount = reports.filter(r => r.kind === 'error').length;
      const elapsed = formatTime(totalDurationMs);

      if (failedCount > 0) {
        console.log(
          chalk.red(
            `\n${icons.error} Parity verification failed: ${failedCount}/${reports.length} mismatch(es) (${elapsed}).`
          )
        );
        return 1;
      }

      console.log(
        chalk.green(
          `\n${icons.success} All ${passedCount}/${reports.length} examples passed parity (${consoleCount} console 3-way, ${domCount} dom codegen, ${errorCount} error checks) in ${elapsed}.`
        )
      );
      return 0;
    }

    // Project, single file, or inline `-e` verification
    const evalCode = typeof ctx.flags.eval === 'string' ? ctx.flags.eval : undefined;
    const filePath = ctx.args[0];

    let label = 'inline.tl';
    let report: ParityReport;

    if (evalCode !== undefined) {
      if (evalCode.length === 0) {
        console.error(chalk.red(`${icons.error} Error: Empty inline code supplied to -e.`));
        return 1;
      }
      report = verifyProgramParity(evalCode, { id: 'inline', name: label });
    } else {
      let proj;
      try {
        proj = compileCliProject(ctx.cwd, filePath);
      } catch (err: any) {
        console.error(chalk.red(`${icons.error} ${err?.message || String(err)}`));
        return 1;
      }
      label = path.relative(ctx.cwd, proj.entryPath) || path.basename(proj.entryPath);
      const allSources = proj.records.length > 0
        ? proj.records.map(r => proj.host.readFile(r.filePath) ?? '').join('\n')
        : (proj.host.readFile(proj.entryPath) ?? '');
      const errorDiags = proj.diagnostics.filter(d => d.severity === 'error');
      report = verifyCheckedAstParity(
        proj.linkedProgram,
        errorDiags,
        proj.diagnostics.length,
        allSources,
        { id: proj.entryPath, name: label }
      );
    }

    if (isJson) {
      console.log(JSON.stringify(report, null, 2));
      return report.passed ? 0 : 1;
    }

    const elapsed = formatTime(report.durationMs);
    console.log(chalk.bold.hex('#38bdf8')(`\nParity Report: ${label} [${report.kind}] (${elapsed})`));
    console.log(`  Evaluator : ${formatBackendBadge('EV', report.evaluator)} (${report.evaluator.lines.length} lines)`);
    console.log(`  JavaScript: ${formatBackendBadge('JS', report.js)} (${report.js.lines.length} lines)`);
    console.log(`  LLVM IR   : ${formatBackendBadge('LLVM', report.llvm)} (${report.llvm.lines.length} lines)`);

    if (!report.passed) {
      console.log('');
      printReportDiff(report);
      console.log(chalk.red(`\n${icons.error} Parity verification failed for ${label}.`));
      return 1;
    }

    if (report.kind === 'console') {
      const linesToShow = isVerbose ? report.llvm.lines : report.llvm.lines.slice(0, 8);
      if (linesToShow.length > 0) {
        console.log(chalk.dim('\n  Synchronized stdout:'));
        for (const l of linesToShow) {
          console.log(`    ${l}`);
        }
        if (!isVerbose && report.llvm.lines.length > linesToShow.length) {
          console.log(chalk.dim(`    ... (${report.llvm.lines.length - linesToShow.length} more line(s))`));
        }
      }
    }

    console.log(chalk.green(`\n${icons.success} All backends agree for ${label}.`));
    return 0;
  },
};
