import { ExampleProgram } from './types';

export const example60ParallelThreadsMapreduce: ExampleProgram = {
  id: 'parallel_threads_mapreduce',
  name: '60. Parallel Threads Map-Reduce',
  category: 'Concurrency',
  description: 'Spawns worker threads with Thread.spawn to sum numeric ranges in parallel, joins Result handles safely, and inspects cpuCount and currentId.',
  verificationKind: 'console',
  expectedStdout: [
    '=== Parallel Threads Map-Reduce ===',
    'Workers available > 0 = true',
    'Main thread id valid = true',
    'Chunk sums = 1275, 3775, 6275, 8775',
    'Parallel total (1..200) = 20100',
    'Expected formula = 20100',
  ],
  code: `// 60. Parallel Threads Map-Reduce
// Uses Thread.spawn, Thread.join, Thread.cpuCount, Thread.currentId, and Thread.yieldNow.
import Thread

println("=== Parallel Threads Map-Reduce ===");

let cpus = Thread.cpuCount();
let mainId = Thread.currentId();
println(concat("Workers available > 0 = ", to_string(cpus > 0)));
println(concat("Main thread id valid = ", to_string(mainId >= 0)));

function sumRange(start: number, endInclusive: number): number {
  let mut acc = 0;
  let mut i = start;
  while (i <= endInclusive) {
    acc = acc + i;
    i = i + 1;
  }
  acc
}

function joinOrZero(handle: ThreadHandle<number>): number {
  match (Thread.join(handle)) {
    Ok(v) => v
    Err(msg) => {
      eprintln(concat("Worker failed: ", msg));
      0
    }
  }
}

// Spawn four independent worker threads covering [1..200].
let w1 = Thread.spawn(() => sumRange(1, 50));
let w2 = Thread.spawn(() => sumRange(51, 100));
let w3 = Thread.spawn(() => sumRange(101, 150));
let w4 = Thread.spawn(() => sumRange(151, 200));

Thread.yieldNow();

let s1 = joinOrZero(w1);
let s2 = joinOrZero(w2);
let s3 = joinOrZero(w3);
let s4 = joinOrZero(w4);

println(concat(
  "Chunk sums = ",
  Array.join([to_string(s1), to_string(s2), to_string(s3), to_string(s4)], ", ")
));

let parallelTotal = s1 + s2 + s3 + s4;
let expected = (200 * 201) / 2;
println(concat("Parallel total (1..200) = ", to_string(parallelTotal)));
println(concat("Expected formula = ", to_string(expected)));
`,
};
