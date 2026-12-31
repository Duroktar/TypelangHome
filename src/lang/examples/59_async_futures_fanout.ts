import { ExampleProgram } from './types';

export const example59AsyncFuturesFanout: ExampleProgram = {
  id: 'async_futures_fanout',
  name: '59. Async Futures & Fan-Out',
  category: 'Concurrency',
  description: 'Demonstrates Async.spawn, Async.resolve, Async.await, Async.blockOn, Async.all, Async.race, Async.sleep, and Async.yieldNow for structured async pipelines.',
  verificationKind: 'console',
  expectedStdout: [
    '=== Async Futures & Fan-Out ===',
    'Resolved = 42',
    'BlockOn = 99',
    'Fan-out squares = [1, 4, 9, 16]',
    'Fan-out sum = 30',
    'Race winner = fast',
    'Yield & sleep complete',
  ],
  code: `// 59. Async Futures & Fan-Out
// Demonstrates every primitive in the Async module:
// resolve, spawn, await, blockOn, all, race, yieldNow, and sleep.
import Async

println("=== Async Futures & Fan-Out ===");

// 1. Lift an immediate value into a Future and await it.
let ready = Async.resolve(42);
println(concat("Resolved = ", to_string(Async.await(ready))));

// 2. Spawn a deferred computation and wait with blockOn.
let task = Async.spawn(() => 33 * 3);
println(concat("BlockOn = ", to_string(Async.blockOn(task))));

// 3. Fan-out multiple Futures concurrently and gather results with Async.all.
function square(n: number): number {
  n * n
}

let jobs = [
  Async.spawn(() => square(1)),
  Async.spawn(() => square(2)),
  Async.spawn(() => square(3)),
  Async.spawn(() => square(4))
];
let results = Async.await(Async.all(jobs));
println(concat("Fan-out squares = ", to_string(results)));

let total = Array.reduce(results, 0, (acc: number, x: number) => acc + x);
println(concat("Fan-out sum = ", to_string(total)));

// 4. Race multiple Futures and consume the first resolved value.
let winner = Async.await(Async.race([
  Async.resolve("fast"),
  Async.spawn(() => "backup")
]));
println(concat("Race winner = ", winner));

// 5. Cooperatively yield and pause with Async.yieldNow and Async.sleep.
Async.await(Async.yieldNow());
Async.await(Async.sleep(1));
println("Yield & sleep complete");
`,
};
