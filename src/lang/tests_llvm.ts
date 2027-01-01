import { Lexer } from './lexer';
import { Parser } from './parser';
import { CoreLowerer } from './core_lower';
import { CoreLLVMCodeGen } from './core_codegen_llvm';
import { CoreCCodeGen } from './core_codegen_c';
import { LLVMInterpreter } from './llvm_interpreter';
import { Evaluator } from './evaluator';
import { EXAMPLES } from './examples';
import { sharedNetBridge } from './net_bridge';

export interface LLVMTestCase {
  name: string;
  stage: number;
  code: string;
  expectedOpcodes?: string[];
  forbiddenPatterns?: RegExp[];
  validate?: (llvmIR: string) => void;
}

export const llvmTestCases: LLVMTestCase[] = [
  // -------------------------------------------------------------------------
  // Stage 1: Primitives & Constants
  // -------------------------------------------------------------------------
  {
    name: '1.1 Number literal emission',
    stage: 1,
    code: `println(42.5);`,
    expectedOpcodes: ['@printf', '@.fmt_num', 'double 42.5'],
    forbiddenPatterns: [/bitcast double.*to i8\*/i]
  },
  {
    name: '1.2 Integer formatting emission',
    stage: 1,
    code: `println(100);`,
    expectedOpcodes: ['@printf', '@.fmt_num'],
    forbiddenPatterns: [/bitcast double.*to i8\*/i]
  },
  {
    name: '1.3 Boolean constants (true & false)',
    stage: 1,
    code: `println(true); println(false);`,
    expectedOpcodes: ['@.fmt_bool_t', '@.fmt_bool_f', 'select i1'],
    forbiddenPatterns: [/bitcast i1.*to i8\*/i]
  },
  {
    name: '1.4 String literals with interning & escaping',
    stage: 1,
    code: `println("Hello, LLVM!"); println("Hello, LLVM!");`,
    expectedOpcodes: ['@.str.0', 'c"Hello, LLVM!\\00"', '@printf', '@.fmt_str'],
    validate: (llvmIR) => {
      // Must intern string so only one @.str.0 constant exists for duplicates
      const matches = llvmIR.match(/@\.str\.\d+ = private unnamed_addr constant \[13 x i8\]/g);
      if (!matches || matches.length !== 1) {
        throw new Error(`Expected exactly 1 interned string declaration, found: ${matches?.length}`);
      }
    }
  },

  // -------------------------------------------------------------------------
  // Stage 2: Operators & Expressions
  // -------------------------------------------------------------------------
  {
    name: '2.1 Floating-point arithmetic (+, -, *, /, %)',
    stage: 2,
    code: `
      let a = 10.0;
      let b = 3.0;
      let sum = a + b;
      let diff = a - b;
      let prod = a * b;
      let quot = a / b;
      let rem = a % b;
      println(sum);
    `,
    expectedOpcodes: [
      'fadd double',
      'fsub double',
      'fmul double',
      'fdiv double',
      'frem double'
    ]
  },
  {
    name: '2.2 Relational comparisons (<, <=, >, >=, ==, !=)',
    stage: 2,
    code: `
      let x = 5.0;
      let y = 10.0;
      let eq = x == y;
      let neq = x != y;
      let lt = x < y;
      let lte = x <= y;
      let gt = x > y;
      let gte = x >= y;
      println(eq);
    `,
    expectedOpcodes: [
      'fcmp oeq double',
      'fcmp one double',
      'fcmp olt double',
      'fcmp ole double',
      'fcmp ogt double',
      'fcmp oge double'
    ]
  },
  {
    name: '2.3 Boolean logic (&&, ||, !)',
    stage: 2,
    code: `
      let p = true;
      let q = false;
      let andRes = p && q;
      let orRes = p || q;
      let notRes = !p;
      println(andRes);
    `,
    expectedOpcodes: [
      'br i1',
      'phi i1',
      'xor i1'
    ]
  },
  {
    name: '2.4 Unary negation (-)',
    stage: 2,
    code: `
      let x = 42.0;
      let neg = -x;
      println(neg);
    `,
    expectedOpcodes: [
      'fneg double'
    ]
  },

  // -------------------------------------------------------------------------
  // Stage 3: Variables, Scoping & Stack Slots
  // -------------------------------------------------------------------------
  {
    name: '3.1 Alloca allocation & store/load for numeric let bindings',
    stage: 3,
    code: `
      let a = 10.0;
      let b = 20.0;
      let c = a + b;
      println(c);
    `,
    expectedOpcodes: [
      '%a.var = alloca double',
      'store double 10.0, ptr %a.var',
      '%b.var = alloca double',
      'store double 20.0, ptr %b.var',
      'load double, ptr %a.var',
      'load double, ptr %b.var'
    ]
  },
  {
    name: '3.2 Stack allocation for string & boolean variables',
    stage: 3,
    code: `
      let msg = "Hello Native";
      let flag = true;
      println(msg);
      println(flag);
    `,
    expectedOpcodes: [
      '%msg.var = alloca ptr',
      '%flag.var = alloca i1',
      'store ptr',
      'store i1'
    ]
  },
  {
    name: '3.3 Variable reassignment & mutation',
    stage: 3,
    code: `
      let counter = 0.0;
      counter = 1.0;
      counter = counter + 5.0;
      println(counter);
    `,
    expectedOpcodes: [
      '%counter.var = alloca double',
      'store double 0.0, ptr %counter.var',
      'store double 1.0, ptr %counter.var',
      'fadd double'
    ]
  },

  // -------------------------------------------------------------------------
  // Stage 4: Control Flow & Basic Blocks
  // -------------------------------------------------------------------------
  {
    name: '4.1 If/else conditional branching and SSA phi merge',
    stage: 4,
    code: `
      let x = 15.0;
      let label = if (x > 10.0) { "Greater" } else { "Smaller" };
      println(label);
    `,
    expectedOpcodes: [
      'fcmp ogt double',
      'br i1',
      'then.',
      'else.',
      'merge.',
      '= phi ptr'
    ]
  },
  {
    name: '4.2 Statement if-block without else',
    stage: 4,
    code: `
      let count = 5.0;
      if (count > 0.0) {
        println("Positive count");
      }
    `,
    expectedOpcodes: [
      'fcmp ogt double',
      'br i1',
      'then.',
      'else.',
      'merge.'
    ]
  },

  // -------------------------------------------------------------------------
  // Stage 5: Loops & Iteration
  // -------------------------------------------------------------------------
  {
    name: '5.1 While loop with counter condition & back-edge jump',
    stage: 5,
    code: `
      let i = 0.0;
      let total = 0.0;
      while (i < 5.0) {
        total = total + i;
        i = i + 1.0;
      }
      println(total);
    `,
    expectedOpcodes: [
      'while.cond.',
      'while.body.',
      'while.merge.',
      'br i1',
      'fcmp olt double'
    ]
  },
  {
    name: '5.2 For loop with init, condition, update, and body',
    stage: 5,
    code: `
      let sum = 0.0;
      for (let i = 0.0; i < 10.0; i = i + 1.0) {
        sum = sum + i;
      }
      println(sum);
    `,
    expectedOpcodes: [
      'for.cond.',
      'for.body.',
      'for.merge.',
      'fcmp olt double'
    ]
  },

  // -------------------------------------------------------------------------
  // Stage 6: Top-Level Functions & Signatures
  // -------------------------------------------------------------------------
  {
    name: '6.1 Top-level typed function with parameters and return value',
    stage: 6,
    code: `
      function add(a: number, b: number): number {
        return a + b;
      }
      let res = add(3.0, 7.0);
      println(res);
    `,
    expectedOpcodes: [
      'define double @add(double %arg.a, double %arg.b) {',
      '%a.addr = alloca double',
      '%b.addr = alloca double',
      'fadd double',
      'ret double',
      'call double @add(double 3.0, double 7.0)'
    ]
  },
  {
    name: '6.2 Recursive factorial function',
    stage: 6,
    code: `
      function factorial(n: number): number {
        if (n <= 1.0) {
          1.0
        } else {
          n * factorial(n - 1.0)
        }
      }
      println(factorial(5.0));
    `,
    expectedOpcodes: [
      'define double @factorial(double %arg.n) {',
      'call double @factorial(',
      'fmul double',
      '= phi double'
    ]
  },

  // -------------------------------------------------------------------------
  // Stage 7: Higher-Order Functions & Lambdas
  // -------------------------------------------------------------------------
  {
    name: '7.1 First-class anonymous lambda and function pointer call',
    stage: 7,
    code: `
      let square = (x: number) => x * x;
      let res = square(6.0);
      println(res);
    `,
    expectedOpcodes: [
      'define internal ptr @.lambda_',
      'call ptr @_tl_make_closure(ptr @.lambda_',
      'fmul double'
    ]
  },

  // -------------------------------------------------------------------------
  // Stage 8: Tagged Unions (GADTs) & Heap Layouts
  // -------------------------------------------------------------------------
  {
    name: '8.1 GADT constructor allocation & struct tagging',
    stage: 8,
    code: `
      type Expr<a> =
        | Lit(val: a): Expr<a>
        | Succ(prev: Expr<number>): Expr<number>;

      let e1 = Lit(42.0);
      let e2 = Succ(e1);
    `,
    expectedOpcodes: [
      'call ptr @malloc(i64 16)',
      'getelementptr inbounds %struct.GADTValue, ptr',
      'store i32',
      'store i32 0, ptr',
      'store i32 1, ptr'
    ]
  },

  // -------------------------------------------------------------------------
  // Stage 9: Pattern Matching Engine
  // -------------------------------------------------------------------------
  {
    name: '9.1 Pattern matching switch table & arm deconstruction',
    stage: 9,
    code: `
      type Option<a> =
        | Some(val: a): Option<a>
        | None: Option<a>;

      function unwrapOr(opt: Option<number>, fallback: number): number {
        match (opt) {
          Some(v) => v,
          None => fallback
        }
      }

      let o1 = Some(99.0);
      let res = unwrapOr(o1, 0.0);
      println(res);
    `,
    expectedOpcodes: [
      'switch i32',
      'label %match.arm0',
      'label %match.arm1',
      'match.merge.',
      '= phi '
    ]
  },

  // -------------------------------------------------------------------------
  // STAGE 10: Typed Extern C FFI & Frame Arena Lifecycle
  // -------------------------------------------------------------------------
  {
    name: '10.1 Typed extern function C ABI declarations and marshaling',
    stage: 10,
    code: `
      extern function c_add(a: i32, b: i32): i32;
      extern function c_mix(x: f32, flag: boolean): float as "native_mix";
      extern function c_ping(): void;

      let sum = c_add(10.0, 32.0);
      let m = c_mix(1.5, true);
      c_ping();
      println(sum + m);
    `,
    expectedOpcodes: [
      '; Extern C FFI Declarations',
      'declare i32 @c_add(i32, i32)',
      'declare float @native_mix(float, i1)',
      'declare void @c_ping()',
      'fptosi double',
      'to i32',
      'sitofp i32',
      'fptrunc double',
      'to float',
      'fpext float',
      'call void @c_ping()'
    ]
  },
  {
    name: '10.2 Typed extern module declarations & built-in declare deduplication',
    stage: 10,
    code: `
      extern function puts(s: string): i32;
      extern module NativeLib {
        fn scale_i64(n: i64, s: string): i64 as "nl_scale_i64";
        function flag_it(v: boolean): void as "nl_flag_it";
      }

      let x = NativeLib.scale_i64(7.0, "ok");
      NativeLib.flag_it(true);
      puts("hello");
      println(x);
    `,
    expectedOpcodes: [
      'declare i64 @nl_scale_i64(i64, ptr)',
      'declare void @nl_flag_it(i1)',
      'call i64 @nl_scale_i64(',
      'call void @nl_flag_it('
    ],
    validate: (ir: string) => {
      const putsDecls = ir.match(/^declare .*@puts\(/gm) || [];
      if (putsDecls.length !== 1) {
        throw new Error(`Expected exactly 1 declaration for @puts, found ${putsDecls.length}`);
      }
      const scaleDecls = ir.match(/^declare .*@nl_scale_i64\(/gm) || [];
      if (scaleDecls.length !== 1) {
        throw new Error(`Expected exactly 1 declaration for @nl_scale_i64, found ${scaleDecls.length}`);
      }
    }
  },
  {
    name: '10.2b First-class extern module function references & string/bool return inference',
    stage: 10,
    code: `
      extern module NativeLib {
        fn mul(a: i32, b: i32): i32 as "nl_mul";
        fn greet(name: string): string as "nl_greet";
        fn is_even(n: i32): boolean as "nl_is_even";
        fn ping(): void as "nl_ping";
      }

      let f = NativeLib.mul;
      let p = NativeLib.ping;
      let msg = NativeLib.greet("World");
      let ev = NativeLib.is_even(4);
      println(f(6, 7));
      p();
      println(String.len(msg));
      println(ev);
    `,
    expectedOpcodes: [
      'define internal ptr @.extern_thunk.NativeLib_mul(',
      'define internal ptr @.extern_thunk.NativeLib_ping(',
      'call ptr @_tl_make_fn_ref(ptr @.extern_thunk.NativeLib_mul)',
      'call ptr @_tl_make_fn_ref(ptr @.extern_thunk.NativeLib_ping)',
      'call double @len(ptr ',
      'declare ptr @nl_greet(ptr)',
      'declare i1 @nl_is_even(i32)',
      'declare void @nl_ping()'
    ]
  },
  {
    name: '10.2c IO stdin calls emit typed ptr returns',
    stage: 10,
    code: `
      import IO

      let name = IO.prompt("Name: ");
      let line = IO.readLine();
      let rest = IO.readAll();
      println(String.len(name) + String.len(line) + String.len(rest));
    `,
    expectedOpcodes: [
      'declare ptr @IO_readLine()',
      'declare ptr @IO_prompt(ptr)',
      'declare ptr @IO_readAll()',
      'call ptr @IO_prompt(ptr ',
      'call ptr @IO_readLine()',
      'call ptr @IO_readAll()'
    ]
  },
  {
    name: '10.3 Frame arena lifecycle calls emit void LLVM calls',
    stage: 10,
    code: `
      tl_frame_begin();
      let tmp = 1.0 + 2.0;
      println(tmp);
      tl_frame_end();
    `,
    expectedOpcodes: [
      'declare void @tl_frame_begin()',
      'declare void @tl_frame_end()',
      'call void @tl_frame_begin()',
      'call void @tl_frame_end()'
    ]
  },
  {
    name: '10.4 Native stdlib helpers emit typed Array, String, and Math bitwise calls',
    stage: 10,
    code: `
      let nums = [1.0, 2.0, 3.0];
      let pushed = Array_push(nums, 4.0);
      let sliced = Array_slice(pushed, 1.0, 3.0);
      let merged = Array_concat(sliced, [9.0]);
      let joined = Array_join(merged, ",");
      let popped = Array_pop(merged);
      let mapped = Array_map(nums, (x: number) => x + 1.0);
      let filtered = Array_filter(mapped, (x: number) => x > 2.0);
      let total = Array_reduce(filtered, (acc: number, x: number) => acc + x, 0.0);

      let s = String_trim("  Hello TypeLang  ");
      let up = String_toUpperCase(s);
      let lo = String_toLowerCase(up);
      let parts = String_split(lo, " ");
      let sl = String_slice(lo, 0.0, 5.0);
      let sub = String_substring(lo, 6.0, 14.0);
      let has = String_contains(lo, "type");
      let starts = String_startsWith(lo, "hello");
      let ends = String_endsWith(lo, "lang");
      let idx = String_indexOf(lo, "type");
      let rep = String_replace(lo, "type", "native");
      let cat = String_concat(sl, sub);

      let bits = Math_bitwise_and(Math_bitwise_or(6.0, 3.0), Math_bitwise_xor(7.0, 2.0));
      let inv = Math_bitwise_not(0.0);
      let sh = Math_bitwise_shr(Math_bitwise_shl(1.0, 4.0), 2.0);

      println(joined);
      println(rep);
      println(cat);
      println(parts);
      println(popped);
      println(total);
      println(has);
      println(starts);
      println(ends);
      println(idx + bits + inv + sh);
    `,
    expectedOpcodes: [
      'declare ptr @Array_push(ptr, ptr)',
      'declare ptr @Array_pop(ptr)',
      'declare ptr @Array_slice(ptr, double, double)',
      'declare ptr @Array_concat(ptr, ptr)',
      'declare ptr @Array_join(ptr, ptr)',
      'declare ptr @Array_map(ptr, ptr)',
      'declare ptr @Array_filter(ptr, ptr)',
      'declare ptr @Array_reduce(ptr, ptr, ptr)',
      'declare ptr @String_trim(ptr)',
      'declare ptr @String_toUpperCase(ptr)',
      'declare ptr @String_toLowerCase(ptr)',
      'declare ptr @String_split(ptr, ptr)',
      'declare ptr @String_slice(ptr, double, double)',
      'declare ptr @String_substring(ptr, double, double)',
      'declare i1 @String_contains(ptr, ptr)',
      'declare i1 @String_startsWith(ptr, ptr)',
      'declare i1 @String_endsWith(ptr, ptr)',
      'declare double @String_indexOf(ptr, ptr)',
      'declare ptr @String_replace(ptr, ptr, ptr)',
      'declare ptr @String_concat(ptr, ptr)',
      'declare double @Math_bitwise_and(double, double)',
      'declare double @Math_bitwise_or(double, double)',
      'declare double @Math_bitwise_xor(double, double)',
      'declare double @Math_bitwise_not(double)',
      'declare double @Math_bitwise_shl(double, double)',
      'declare double @Math_bitwise_shr(double, double)',
      'call ptr @Array_push(',
      'call ptr @Array_reduce(',
      'call i1 @String_contains(',
      'call double @String_indexOf(',
      'call double @Math_bitwise_shl('
    ]
  },
  {
    name: 'Concurrency & Concurrent HTTP Intrinsics IR Lowering',
    stage: 10,
    code: `
      import Async
      import Thread
      import Channel
      import Sync
      import HTTP

      let ch = Channel.bounded(4)
      let sent = Channel.send(ch, "msg")
      let msgOpt = Channel.tryRecv(ch)
      let a = Sync.newAtomic(1)
      let prev = Sync.add(a, 2)
      let cas = Sync.compareAndSwap(a, 3, 5)
      let m = Sync.newMutex("init")
      let f = Async.spawn(() => 42)
      let v = Async.await(f)
      let th = Thread.spawn(() => 9)
      let joined = Thread.join(th)
      let cpus = Thread.cpuCount()

      let srv = HTTP.serveAsync(0, (req: HttpRequest) => HTTP.json(200, "{\\"ok\\":true}"))
      let port = HTTP.serverPort(srv)
      let resp = Async.await(HTTP.fetch("http://127.0.0.1:8080/health"))
      HTTP.stopServer(srv)

      println(v + prev + port + cpus)
      println(sent)
      println(cas)
    `,
    expectedOpcodes: [
      'declare ptr @Channel_bounded(double)',
      'declare i1 @Channel_send(ptr, ptr)',
      'declare ptr @Channel_tryRecv(ptr)',
      'declare ptr @Sync_newAtomic(double)',
      'declare double @Sync_add(ptr, double)',
      'declare i1 @Sync_compareAndSwap(ptr, double, double)',
      'declare ptr @Sync_newMutex(ptr)',
      'declare ptr @Async_spawn(ptr)',
      'declare ptr @Async_await(ptr)',
      'declare ptr @Thread_spawn(ptr)',
      'declare ptr @Thread_join(ptr)',
      'declare double @Thread_cpuCount()',
      'declare ptr @HTTP_serveAsync(double, ptr)',
      'declare ptr @HTTP_json(double, ptr)',
      'declare double @HTTP_serverPort(ptr)',
      'declare ptr @HTTP_fetch(ptr)',
      'declare void @HTTP_stopServer(ptr)',
      'call ptr @HTTP_serveAsync(',
      'call ptr @Async_await(',
      'call void @HTTP_stopServer('
    ]
  },
  {
    name: '10.3 Curried nested lambdas and chained calls preserve parameter groups',
    stage: 10,
    code: `
      function makeAdder(a: number): (number) => (number) => number {
        return (b: number) => (c: number) => a + b + c;
      }
      let f = makeAdder(100)(20);
      println(f(3));
      let curry3 = (a: number) => (b: number) => (c: number) => a * 100 + b * 10 + c;
      println(curry3(4)(5)(6));
      let mix = (a: number, b: number) => (c: number) => (d: number, e: number) => a + b * 10 + c * 100 + d * 1000 + e * 10000;
      println(mix(1, 2)(3)(4, 5));
    `,
    validate: (llvmIR: string) => {
      const res = new LLVMInterpreter().execute(llvmIR);
      const out = (res.stdout || []).join('\n').trim();
      const expected = ['123', '456', '54321'].join('\n');
      if (out !== expected) {
        throw new Error(`Expected LLVM VM output "${expected}", got "${out}"`);
      }
    }
  },
  {
    name: '10.4 First-class IO and stdlib references emit boxed thunks',
    stage: 10,
    code: `
      import IO;
      import String;
      import Math;
      import Array;
      let rl = IO.readLine;
      let pr = IO.prompt;
      let ra = IO.readAll;
      println("A=" + rl());
      println("B=" + pr("p>"));
      println("C=" + ra());
      let tr = String.trim;
      let ab = Math.abs;
      println(tr("  hi  "));
      println(ab(-7));
      println(Array.join(Array.map([" a ", " b "], tr), "|"));
    `,
    validate: (llvmIR: string) => {
      const res = new LLVMInterpreter().execute(llvmIR, { stdin: 'hello\nworld\nrest\nline2' });
      const out = (res.stdout || []).join('\n').trim();
      const expected = ['A=hello', 'p>B=world', 'C=rest\nline2', 'hi', '7', 'a|b'].join('\n');
      if (out !== expected) {
        throw new Error(`Expected LLVM VM output ${JSON.stringify(expected)}, got ${JSON.stringify(out)}`);
      }
    }
  },
  {
    name: '10.5 Inferred function return types preserve strings, records, ADTs, and recursion',
    stage: 10,
    code: `
      import Option;
      import Result;
      function makeCounter(start: number) {
        let mut n = start;
        return {
          inc: () => { n = n + 1; return n; },
          get: () => n
        };
      }
      function classify(n: number) {
        if (n > 0) {
          return "pos";
        } else {
          return "nonpos";
        }
      }
      function safeDiv(a: number, b: number) {
        if (b == 0) { return Err("div0"); }
        return Ok(a / b);
      }
      function fact(n: number) {
        if (n <= 1) { return 1; }
        return n * fact(n - 1);
      }
      let c = makeCounter(10);
      println(c.inc());
      println(c.get());
      println(classify(5));
      println(classify(-1));
      println(Result.getOrElse(safeDiv(10, 2), -1));
      println(Result.isErr(safeDiv(10, 0)));
      println(fact(5));
    `,
    validate: (llvmIR: string) => {
      const res = new LLVMInterpreter().execute(llvmIR);
      const out = (res.stdout || []).join('\n').trim();
      const expected = ['11', '11', 'pos', 'nonpos', '5', 'true', '120'].join('\n');
      if (out !== expected) {
        throw new Error(`Expected LLVM VM output ${JSON.stringify(expected)}, got ${JSON.stringify(out)}`);
      }
    }
  },
  {
    name: '10.6 First-class Option/Result constructors and fold/convert work in LLVM IR',
    stage: 10,
    code: `
      import Option;
      import Result;
      import Array;
      let xs = Array.map([1, 2, 3], Some);
      let rs = Array.map([10, 20], Ok);
      let es = Array.map(["x", "y"], Err);
      println(Option.getOrElse(xs[1], 0));
      println(Result.getOrElse(rs[0], 0));
      println(Result.isErr(es[1]));
      println(Option.fold(Some(10), 0, (x: number) => x * 3));
      println(Result.getOrElse(Option.toResult(Some(9), "no"), 0));
      println(Result.fold(Err("e"), (e: string) => -99, (x: number) => x * 2));
      println(Option.getOrElse(Result.toOption(Ok(21)), 0));
    `,
    validate: (llvmIR: string) => {
      const res = new LLVMInterpreter().execute(llvmIR);
      const out = (res.stdout || []).join('\n').trim();
      const expected = ['2', '10', 'true', '30', '9', '-99', '21'].join('\n');
      if (out !== expected) {
        throw new Error(`Expected LLVM VM output ${JSON.stringify(expected)}, got ${JSON.stringify(out)}`);
      }
    }
  },
  {
    name: 'Streaming stdout interleaves with mocked sleep (Evaluator & LLVM VM)',
    stage: 12,
    code: `
import Async;
import OS;
import Time;
println("start");
Async.await(Async.sleep(1000));
println("once");
OS.sleep(500);
println("twice");
Time.sleep(250);
println("done");
    `,
    validate: (llvmIR: string) => {
      const expectedEvents = [
        'out:start\n',
        'sleep:1000',
        'out:once\n',
        'sleep:500',
        'out:twice\n',
        'sleep:250',
        'out:done\n',
      ];
      const prevOverride = sharedNetBridge.getSleepOverride();
      const events: string[] = [];
      try {
        sharedNetBridge.setSleepOverride((ms) => events.push(`sleep:${ms}`));

        // 1. LLVMInterpreter streaming order
        const llvmRes = new LLVMInterpreter().execute(llvmIR, {
          onStdout: (chunk) => events.push(`out:${chunk}`),
        });
        if (llvmRes.exitCode !== 0 || llvmRes.error) {
          throw new Error(`LLVM VM failed: ${llvmRes.error || llvmRes.exitCode}`);
        }
        if (JSON.stringify(events) !== JSON.stringify(expectedEvents)) {
          throw new Error(`LLVM VM stream order mismatch:\n  expected: ${JSON.stringify(expectedEvents)}\n  got:      ${JSON.stringify(events)}`);
        }

        // 2. Evaluator streaming order
        events.length = 0;
        const ast = new Parser(new Lexer(`
import Async;
import OS;
import Time;
println("start");
Async.await(Async.sleep(1000));
println("once");
OS.sleep(500);
println("twice");
Time.sleep(250);
println("done");
        `).tokenize()).parseProgram();
        new Evaluator({
          onStdout: (chunk) => events.push(`out:${chunk}`),
        }).evalProgram(ast);
        if (JSON.stringify(events) !== JSON.stringify(expectedEvents)) {
          throw new Error(`Evaluator stream order mismatch:\n  expected: ${JSON.stringify(expectedEvents)}\n  got:      ${JSON.stringify(events)}`);
        }
      } finally {
        sharedNetBridge.setSleepOverride(prevOverride);
      }
    }
  },
  {
    name: '6.2 Raylib + ImGui codegen, color constants, splice, and interpreter execution (Examples 56-58)',
    stage: 6,
    code: `
import Raylib
import ImGui
Raylib.initWindow(320, 240, "UnitTest")
let mut hist: number[] = [1, 2, 3]
hist.push(4)
hist.splice(0, 1)
let _f = Raylib.fade(Raylib.WHITE, 0.5)
let _k = Raylib.KEY_SPACE
Raylib.runLoop(fn() {
  Raylib.beginDrawing()
  Raylib.clearBackground(Raylib.DARKSLATE)
  ImGui.newFrame()
  if (ImGui.begin("Panel", 8, 8, 120, 90)) {
    ImGui.text("ok")
  }
  ImGui.end()
  ImGui.render()
  Raylib.endDrawing()
})
println(hist.length)
println(hist[0])
println(_k)
    `,
    expectedOpcodes: [
      'declare void @Raylib_initWindow(double, double, ptr)',
      'declare ptr @Raylib_fade(ptr, double)',
      'declare void @Raylib_runLoop(ptr)',
      'declare i1 @ImGui_begin(ptr, double, double, double, double)',
      'call i1 @ImGui_begin(',
    ],
    validate: (llvmIR: string) => {
      const prevFrames = process.env.TL_HEADLESS_FRAMES;
      process.env.TL_HEADLESS_FRAMES = '2';
      try {
        // Verify snippet executes cleanly & mutates num-array via push+splice across 2 frames
        const res = new LLVMInterpreter().execute(llvmIR);
        if (res.exitCode !== 0 || res.error) {
          throw new Error(`LLVMInterpreter failed: ${res.error || res.exitCode}`);
        }
        const out = res.stdout.join('\n');
        if (!out.includes('[Raylib] initWindow(320, 240, "UnitTest")') || !out.includes('3\n2\n32')) {
          throw new Error(`Unexpected Raylib/splice output:\n${out}`);
        }

        // Verify Examples 56, 57, and 58 across LLVM IR, C11, and LLVMInterpreter
        const targetIds = ['raylib_bounce_playground', 'imgui_control_studio', 'raylib_imgui_scene_editor'];
        for (const exId of targetIds) {
          const ex = EXAMPLES.find(e => e.id === exId);
          if (!ex) throw new Error(`Missing canonical example: ${exId}`);
          const ast = new Parser(new Lexer(ex.code).tokenize()).parseProgram();
          const core = new CoreLowerer().lower(ast);
          const ir = new CoreLLVMCodeGen().generate(core);

          // Every @Raylib_* or @ImGui_* call in IR must have a matching declare
          const callMatches = new Set<string>();
          const re = /call\s+[^\s]+\s+@(Raylib_[A-Za-z0-9_]+|ImGui_[A-Za-z0-9_]+)\(/g;
          let m: RegExpExecArray | null;
          while ((m = re.exec(ir)) !== null) callMatches.add(m[1]);
          if (callMatches.size === 0) {
            throw new Error(`Example ${exId} emitted zero Raylib/ImGui LLVM calls`);
          }
          for (const sym of callMatches) {
            if (!new RegExp(`declare\\s+[^\\n]*@${sym}\\(`).test(ir)) {
              throw new Error(`Example ${exId} missing LLVM declare for @${sym}`);
            }
          }

          // C11 codegen must emit without throwing
          const cCode = new CoreCCodeGen().generate(core);
          if (!cCode.includes('int main(') || (!cCode.includes('Raylib_') && !cCode.includes('ImGui_'))) {
            throw new Error(`Example ${exId} C11 codegen missing expected Raylib/ImGui calls`);
          }

          // Headless LLVMInterpreter execution must succeed without error
          const exRes = new LLVMInterpreter().execute(ir);
          if (exRes.exitCode !== 0 || exRes.error) {
            throw new Error(`Example ${exId} LLVMInterpreter failed: ${exRes.error || exRes.exitCode}`);
          }
          const exOut = exRes.stdout.join('\n');
          if (!exOut.includes('[Raylib] initWindow(') && !exOut.includes('[ImGui] init(')) {
            throw new Error(`Example ${exId} produced no graphics init output:\n${exOut}`);
          }
        }
      } finally {
        if (prevFrames === undefined) delete process.env.TL_HEADLESS_FRAMES;
        else process.env.TL_HEADLESS_FRAMES = prevFrames;
      }
    }
  }
];

export function runLLVMUnitTests(options: { filter?: string } = {}): { total: number; passed: number; failed: number; errors: string[] } {
  let passed = 0;
  let failed = 0;
  const errors: string[] = [];
  const filterLower = options.filter?.trim().toLowerCase();
  const cases = filterLower
    ? llvmTestCases.filter(t => t.name.toLowerCase().includes(filterLower))
    : llvmTestCases;

  for (const test of cases) {
    try {
      const lexer = new Lexer(test.code);
      const parser = new Parser(lexer.tokenize());
      const ast = parser.parseProgram();
      const coreProgram = new CoreLowerer().lower(ast);
      const generator = new CoreLLVMCodeGen();
      const llvmIR = generator.generate(coreProgram);

      // 1. Basic structural validation
      if (!llvmIR.includes('define i32 @main(') || !llvmIR.includes('ret i32 0')) {
        throw new Error(`Generated LLVM IR missing valid main() function wrapper.`);
      }

      // 2. Expected opcodes check
      if (test.expectedOpcodes) {
        for (const op of test.expectedOpcodes) {
          if (!llvmIR.includes(op)) {
            throw new Error(`Missing expected LLVM opcode/symbol: "${op}"`);
          }
        }
      }

      // 3. Forbidden pattern check
      if (test.forbiddenPatterns) {
        for (const pattern of test.forbiddenPatterns) {
          if (pattern.test(llvmIR)) {
            throw new Error(`LLVM IR contained forbidden invalid pattern: ${pattern}`);
          }
        }
      }

      // 4. Custom validation callback
      if (test.validate) {
        test.validate(llvmIR);
      }

      passed++;
    } catch (err: any) {
      failed++;
      errors.push(`[${test.name}]: ${err.message || String(err)}`);
    }
  }

  return { total: cases.length, passed, failed, errors };
}
