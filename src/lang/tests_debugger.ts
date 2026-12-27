// ============================================================================
// TypeLang Debugger Session Controller Unit Tests
// Covers breakpoints, cross-file module breakpoints, conditional breakpoints,
// exception breaks, stepping (next/stepIn/stepOut/continue), pause requests,
// call stack, Locals/Closure/Module scopes, expandable values, and evaluate().
// ============================================================================

import { Lexer } from './lexer';
import { Parser } from './parser';
import { Evaluator, createInitialRuntimeEnv } from './evaluator';
import { DebugSessionController, normalizeDebugPath } from './debugger';
import { VirtualSystemHost } from './vfs';
import { ProjectWorkspace } from './workspace';
import { compileAndBundleWorkspace } from './bundler';

export interface DebuggerTestResult {
  total: number;
  passed: number;
  failed: number;
  errors: string[];
}

function stampFile(node: any, file: string): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) stampFile(item, file);
    return;
  }
  if (node.loc && typeof node.loc === 'object' && !node.loc.file) {
    node.loc = { ...node.loc, file };
  }
  for (const key of Object.keys(node)) {
    if (key === 'loc') continue;
    stampFile(node[key], file);
  }
}

function parseSingle(code: string, file: string) {
  const tokens = new Lexer(code).tokenize();
  const parser = new Parser(tokens);
  const program = parser.parseProgram();
  stampFile(program, file);
  return program;
}

export function runDebuggerTests(options: { filter?: string; verbose?: boolean } = {}): DebuggerTestResult {
  const filterLower = options.filter?.toLowerCase();
  const verbose = Boolean(options.verbose);

  const cases: Array<{ name: string; fn: () => void }> = [
    {
      name: 'Line breakpoint stops at exact line, inspects Locals/expandable values, and evaluates expressions',
      fn: () => {
        const file = '/tmp/dbg_single.tl';
        const code = [
          'let nums = [10, 20, 30];',
          'let rec = { name: "ada", score: 42 };',
          'let total = rec.score + nums[1];',
          'println(total);',
        ].join('\n');
        const program = parseSingle(code, file);
        const stdout: string[] = [];
        const env = createInitialRuntimeEnv(stdout);
        const evaluator = new Evaluator();

        let capturedVars: Array<{ name: string; value: string; ref: number }> = [];
        let expandedArray: string[] = [];
        let evalResult = '';

        const controller = new DebugSessionController({
          program,
          entryFile: file,
          evaluator,
          rootEnv: env,
          onPause: () => {
            const frames = controller.getStackTrace();
            if (frames.length === 0 || frames[0].line !== 3) {
              throw new Error(`Expected stop on line 3, got ${JSON.stringify(frames)}`);
            }
            const scopes = controller.getScopes(frames[0].id);
            const localsScope = scopes.find(s => s.name === 'Locals');
            if (!localsScope) {
              throw new Error(`Expected Locals scope, got ${scopes.map(s => s.name).join(', ')}`);
            }
            const vars = controller.getVariables(localsScope.variablesReference);
            capturedVars = vars.map(v => ({ name: v.name, value: v.value, ref: v.variablesReference }));
            const numsVar = vars.find(v => v.name === 'nums');
            if (!numsVar || numsVar.variablesReference === 0) {
              throw new Error(`Expected expandable nums array variable, got ${JSON.stringify(numsVar)}`);
            }
            expandedArray = controller.getVariables(numsVar.variablesReference).map(v => v.value);
            const evalRes = controller.evaluate('rec.score + nums[0]', frames[0].id);
            if (evalRes.error) throw new Error(`evaluate failed: ${evalRes.error}`);
            evalResult = evalRes.result;
            controller.setStepMode('continue');
          },
        });

        const verified = controller.setBreakpoints(file, [{ line: 3 }]);
        if (!verified[0]?.verified || verified[0].line !== 3) {
          throw new Error(`Expected verified breakpoint on line 3, got ${JSON.stringify(verified)}`);
        }

        evaluator.debugHook = controller.createHook();
        evaluator.evalProgram(program, env, stdout);

        if (!capturedVars.some(v => v.name === 'rec')) {
          throw new Error(`Missing variable "rec" in ${JSON.stringify(capturedVars)}`);
        }
        if (expandedArray.join(',') !== '10,20,30') {
          throw new Error(`Unexpected expanded array: ${expandedArray.join(',')}`);
        }
        if (evalResult !== '52') {
          throw new Error(`Expected evaluate("rec.score + nums[0]") === "52", got "${evalResult}"`);
        }
        if (stdout.join('') !== '62\n') {
          throw new Error(`Expected stdout "62\\n", got ${JSON.stringify(stdout.join(''))}`);
        }
      },
    },
    {
      name: 'Conditional breakpoint skips when false, stops when true, and handles invalid condition safely',
      fn: () => {
        const file = '/tmp/dbg_cond.tl';
        const code = [
          'let mut sum = 0;',
          'for (let mut i = 0; i < 5; i = i + 1) {',
          '  sum = sum + i;',
          '}',
          'println(sum);',
        ].join('\n');
        const program = parseSingle(code, file);
        const stdout: string[] = [];
        const env = createInitialRuntimeEnv(stdout);
        const evaluator = new Evaluator();

        const hitValues: string[] = [];
        const controller = new DebugSessionController({
          program,
          entryFile: file,
          evaluator,
          rootEnv: env,
          onPause: () => {
            const frames = controller.getStackTrace();
            const res = controller.evaluate('i', frames[0].id);
            hitValues.push(res.result);
            controller.setStepMode('continue');
          },
        });

        const bpRes = controller.setBreakpoints(file, [
          { line: 3, condition: 'i == 3' },
        ]);
        if (!bpRes[0]?.verified) {
          throw new Error(`Expected conditional breakpoint to verify: ${JSON.stringify(bpRes)}`);
        }

        // Invalid syntax condition must report unverified instead of crashing
        const badRes = controller.setBreakpoints(file, [
          { line: 3, condition: 'i == 3' },
          { line: 4, condition: 'if (' },
        ]);
        if (!badRes[0]?.verified || badRes[1]?.verified) {
          throw new Error(`Expected valid+invalid condition results, got ${JSON.stringify(badRes)}`);
        }

        evaluator.debugHook = controller.createHook();
        evaluator.evalProgram(program, env, stdout);

        if (hitValues.length !== 1 || hitValues[0] !== '3') {
          throw new Error(`Expected conditional breakpoint to hit only when i == 3, got ${JSON.stringify(hitValues)}`);
        }
        if (stdout.join('') !== '10\n') {
          throw new Error(`Expected stdout "10\\n", got ${JSON.stringify(stdout.join(''))}`);
        }
      },
    },
    {
      name: 'Step Into, Step Over, and Step Out track call frames and Closure/Locals scopes',
      fn: () => {
        const file = '/tmp/dbg_step.tl';
        const code = [
          'function makeAdder(base: number): (x: number) => number {',
          '  return (x: number) => base + x;',
          '}',
          'function compute(n: number): number {',
          '  let adder = makeAdder(10);',
          '  let y = adder(n);',
          '  return y * 2;',
          '}',
          'let out = compute(5);',
          'println(out);',
        ].join('\n');
        const program = parseSingle(code, file);
        const stdout: string[] = [];
        const env = createInitialRuntimeEnv(stdout);
        const evaluator = new Evaluator();

        const trace: string[] = [];
        let stepCount = 0;

        const controller = new DebugSessionController({
          program,
          entryFile: file,
          evaluator,
          rootEnv: env,
          stopOnEntry: false,
          onPause: () => {
            const frames = controller.getStackTrace();
            const top = frames[0];
            trace.push(`${top.name}:${top.line}`);
            stepCount++;
            if (stepCount === 1) {
              // At line 9 (`let out = compute(5);`), step into compute()
              controller.setStepMode('stepIn');
            } else if (stepCount === 2) {
              // Inside compute() line 5, step over makeAdder(10)
              controller.setStepMode('next');
            } else if (stepCount === 3) {
              // At compute() line 6 (`let y = adder(n);`), step into closure
              controller.setStepMode('stepIn');
            } else if (stepCount === 4) {
              // Inside closure — verify Locals has x and Closure has base
              const scopes = controller.getScopes(top.id);
              const names = scopes.map(s => s.name);
              if (!names.includes('Locals') || !names.includes('Closure')) {
                throw new Error(`Expected Locals + Closure scopes inside lambda, got ${names.join(', ')}`);
              }
              controller.setStepMode('stepOut');
            } else {
              controller.setStepMode('continue');
            }
          },
        });

        controller.setBreakpoints(file, [{ line: 9 }]);
        evaluator.debugHook = controller.createHook();
        evaluator.evalProgram(program, env, stdout);

        if (trace[0] !== '<module>:9') {
          throw new Error(`Expected first stop at <module>:9, got ${trace.join(' -> ')}`);
        }
        if (!trace[1]?.startsWith('compute:5')) {
          throw new Error(`Expected stepIn into compute:5, got ${trace.join(' -> ')}`);
        }
        if (!trace[2]?.startsWith('compute:6')) {
          throw new Error(`Expected next to compute:6, got ${trace.join(' -> ')}`);
        }
        if (stdout.join('') !== '30\n') {
          throw new Error(`Expected stdout "30\\n", got ${JSON.stringify(stdout.join(''))}`);
        }
      },
    },
    {
      name: 'Cross-file module breakpoint fires with tagged source file path in bundled workspace',
      fn: () => {
        const host = new VirtualSystemHost({
          '/proj/math.tl': [
            'export function triple(n: number): number {',
            '  let res = n * 3;',
            '  return res;',
            '}',
          ].join('\n'),
          '/proj/main.tl': [
            'import { triple } from "./math"',
            'let val = triple(7);',
            'println(val);',
          ].join('\n'),
        });
        const ws = new ProjectWorkspace(host);
        const bundled = compileAndBundleWorkspace(ws, '/proj/main.tl');
        if (!bundled.linkedProgram) {
          throw new Error(`Bundling failed: ${bundled.diagnostics.map(d => d.message).join('; ')}`);
        }

        const stdout: string[] = [];
        const env = createInitialRuntimeEnv(stdout);
        const evaluator = new Evaluator();

        let hitFile = '';
        let hitLine = 0;
        let stackNames: string[] = [];

        const controller = new DebugSessionController({
          program: bundled.linkedProgram,
          entryFile: normalizeDebugPath('/proj/main.tl'),
          evaluator,
          rootEnv: env,
          onPause: () => {
            const frames = controller.getStackTrace();
            hitFile = frames[0].file;
            hitLine = frames[0].line;
            stackNames = frames.map(f => f.name);
            controller.setStepMode('continue');
          },
        });

        const verified = controller.setBreakpoints('/proj/math.tl', [{ line: 2 }]);
        if (!verified[0]?.verified) {
          throw new Error(`Expected cross-file breakpoint to verify: ${JSON.stringify(verified)}`);
        }

        evaluator.debugHook = controller.createHook();
        evaluator.evalProgram(bundled.linkedProgram, env, stdout);

        if (normalizeDebugPath(hitFile) !== normalizeDebugPath('/proj/math.tl') || hitLine !== 2) {
          throw new Error(`Expected stop at /proj/math.tl:2, got ${hitFile}:${hitLine}`);
        }
        if (stackNames[0] !== 'triple' || stackNames[1] !== '<module>') {
          throw new Error(`Expected call stack [triple, <module>], got ${JSON.stringify(stackNames)}`);
        }
        if (stdout.join('') !== '21\n') {
          throw new Error(`Expected stdout "21\\n", got ${JSON.stringify(stdout.join(''))}`);
        }
      },
    },
    {
      name: 'Exception breakpoint (uncaught) stops with exception text and Pause interrupt halts execution',
      fn: () => {
        // 1. Uncaught exception break
        const errFile = '/tmp/dbg_err.tl';
        const errCode = [
          'function boom(): number {',
          '  return missingKaboomFn();',
          '}',
          'boom();',
        ].join('\n');
        const errProg = parseSingle(errCode, errFile);
        const errStdout: string[] = [];
        const errEnv = createInitialRuntimeEnv(errStdout);
        const errEval = new Evaluator();

        let sawExceptionReason = '';
        let sawExceptionText = '';
        let errStack: string[] = [];

        const errCtrl = new DebugSessionController({
          program: errProg,
          entryFile: errFile,
          evaluator: errEval,
          rootEnv: errEnv,
          onPause: ctx => {
            sawExceptionReason = ctx.reason;
            sawExceptionText = ctx.exceptionText || ctx.text || '';
            errStack = errCtrl.getStackTrace().map(f => f.name);
            errCtrl.setStepMode('continue');
          },
        });
        errCtrl.setExceptionFilters({ all: false, uncaught: true });
        errEval.debugHook = errCtrl.createHook();

        let threw = false;
        try {
          errEval.evalProgram(errProg, errEnv, errStdout);
        } catch {
          threw = true;
        }
        if (!threw) throw new Error('Expected runtime error program to throw');
        if (sawExceptionReason !== 'exception' || !sawExceptionText.includes('missingKaboomFn')) {
          throw new Error(`Expected exception stop containing "missingKaboomFn", got reason=${sawExceptionReason} text=${sawExceptionText}`);
        }
        if (errStack[0] !== 'boom') {
          throw new Error(`Expected top frame "boom", got ${JSON.stringify(errStack)}`);
        }

        // 2. External pause request
        const pauseFile = '/tmp/dbg_pause.tl';
        const pauseCode = ['let a = 1;', 'let b = 2;', 'let c = a + b;'].join('\n');
        const pauseProg = parseSingle(pauseCode, pauseFile);
        const pauseEnv = createInitialRuntimeEnv([]);
        const pauseEval = new Evaluator();
        let pauseRequested = true;
        let sawPause = false;

        const pauseCtrl = new DebugSessionController({
          program: pauseProg,
          entryFile: pauseFile,
          evaluator: pauseEval,
          rootEnv: pauseEnv,
          shouldInterrupt: () => {
            if (pauseRequested) {
              pauseRequested = false;
              return true;
            }
            return false;
          },
          onPause: ctx => {
            if (ctx.reason === 'pause') sawPause = true;
            pauseCtrl.setStepMode('continue');
          },
        });
        pauseEval.debugHook = pauseCtrl.createHook();
        pauseEval.evalProgram(pauseProg, pauseEnv, []);
        if (!sawPause) {
          throw new Error('Expected shouldInterrupt() to trigger pause stop');
        }
      },
    },
    {
      name: 'Breakpoints verify and pause on implicit trailing return lines in functions and branches',
      fn: () => {
        const file = '/tmp/dbg_tail_return.tl';
        const code = [
          'function classify(x: number): string {',
          '  let doubled = x * 2;',
          '  if (doubled > 10) {',
          '    "big"',
          '  } else {',
          '    "small"',
          '  }',
          '}',
          'function addOne(n: number): number {',
          '  let base = n;',
          '  base + 1',
          '}',
          'let a = classify(8);',
          'let b = addOne(41);',
          'println(a);',
          'println(b);',
        ].join('\n');
        const program = parseSingle(code, file);
        const stdout: string[] = [];
        const env = createInitialRuntimeEnv(stdout);
        const evaluator = new Evaluator();

        const hits: Array<{ fn: string; line: number; locals: string[] }> = [];
        const controller = new DebugSessionController({
          program,
          entryFile: file,
          evaluator,
          rootEnv: env,
          onPause: () => {
            const frames = controller.getStackTrace();
            const top = frames[0];
            const scopes = controller.getScopes(top.id);
            const localsScope = scopes.find(s => s.name === 'Locals');
            const vars = localsScope ? controller.getVariables(localsScope.variablesReference) : [];
            hits.push({
              fn: top.name,
              line: top.line,
              locals: vars.map(v => `${v.name}=${v.value}`),
            });
            controller.setStepMode('continue');
          },
        });

        const verified = controller.setBreakpoints(file, [
          { line: 4 },  // implicit "big" branch return inside if
          { line: 11 }, // implicit `base + 1` trailing return line
        ]);
        if (verified.some(v => !v.verified || v.message)) {
          throw new Error(`Expected exact verified breakpoints on lines 4 and 11, got ${JSON.stringify(verified)}`);
        }

        evaluator.debugHook = controller.createHook();
        evaluator.evalProgram(program, env, stdout);

        if (hits.length !== 2) {
          throw new Error(`Expected 2 hits on lines 4 and 11, got ${JSON.stringify(hits)}`);
        }
        if (hits[0].fn !== 'classify' || hits[0].line !== 4 || !hits[0].locals.includes('doubled=16')) {
          throw new Error(`Unexpected first hit: ${JSON.stringify(hits[0])}`);
        }
        if (hits[1].fn !== 'addOne' || hits[1].line !== 11 || !hits[1].locals.includes('base=41')) {
          throw new Error(`Unexpected second hit: ${JSON.stringify(hits[1])}`);
        }
        if (stdout.join('') !== 'big\n42\n') {
          throw new Error(`Expected stdout "big\\n42\\n", got ${JSON.stringify(stdout.join(''))}`);
        }
      },
    },
  ];

  const selected = filterLower
    ? cases.filter(c => c.name.toLowerCase().includes(filterLower))
    : cases;

  let passed = 0;
  let failed = 0;
  const errors: string[] = [];

  for (const tc of selected) {
    try {
      tc.fn();
      passed++;
      if (verbose) {
        console.log(`  ✓ ${tc.name}`);
      }
    } catch (err: any) {
      failed++;
      errors.push(`${tc.name}: ${err?.message || String(err)}`);
    }
  }

  return { total: selected.length, passed, failed, errors };
}
