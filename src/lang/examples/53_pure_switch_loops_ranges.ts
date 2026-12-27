import { ExampleProgram } from './types';

export const example53PureSwitchLoopsRanges: ExampleProgram = {
  id: 'pure_switch_loops_ranges',
  name: '53. Pure Expressions, Switch & Range Loops',
  category: 'Language Features',
  description: 'Showcases monadic pure lifting, stacked & fallthrough switch expressions, for/while loops with break/continue, and Rust-style ranges.',
  verificationKind: 'console',
  expectedStdout: [
    '=== Pure, Switch, Loops & Ranges ===',
    'Switch classifications: low, low, mid, high, other',
    'Cascade 2: step-2, step-3, done',
    'Filtered range squares: 4, 16, 36',
    'Loop sum with break/continue = 19',
    'Pure do(Option) = 84',
  ],
  code: `// 53. Pure Expressions, Switch Cascades, Loops & Ranges
import Option
println("=== Pure, Switch, Loops & Ranges ===");

function classify(n: number): string {
  switch (n) {
    case 1:
    case 2: "low"
    case 3, 4: "mid"
    case 5: "high"
    default: "other"
  }
}

let c1 = classify(1);
let c2 = classify(2);
let c3 = classify(3);
let c4 = classify(5);
let c5 = classify(9);
println(concat("Switch classifications: ", [c1, c2, c3, c4, c5].join(", ")));

let mut trace: string[] = [];
switch (2) {
  case 1: {
    trace.push("step-1");
    continue;
  }
  case 2: {
    trace.push("step-2");
    continue;
  }
  case 3: {
    trace.push("step-3");
    continue;
  }
  default: {
    trace.push("done");
  }
}
println(concat("Cascade 2: ", trace.join(", ")));

let evenSquares = [x * x for x in 1..=6 if x % 2 == 0];
let squareLabels = [to_string(v) for v in evenSquares];
println(concat("Filtered range squares: ", squareLabels.join(", ")));

let mut sum = 0;
for (let mut i = 1; i <= 10; i += 1) {
  if (i == 3 || i == 6) {
    continue;
  }
  if (i > 7) {
    break;
  }
  sum += i;
}
println(concat("Loop sum with break/continue = ", to_string(sum)));

function safeHalf(n: number): Option<number> {
  if (n % 2 == 0) {
    Option.Some(n / 2)
  } else {
    Option.None
  }
}

let monadicVal = do(Option) {
  half <- safeHalf(42);
  let doubled = half * 4;
  pure doubled;
};

println(concat("Pure do(Option) = ", to_string(Option.getOrElse(monadicVal, 0))));
`,
};
