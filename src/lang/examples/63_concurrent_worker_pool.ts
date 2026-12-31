import { ExampleProgram } from './types';

export const example63ConcurrentWorkerPool: ExampleProgram = {
  id: 'concurrent_worker_pool',
  name: '63. Structured Worker Pool',
  category: 'Concurrency',
  description: 'Combines Channel, Thread, Sync (Mutex + Atomic), and Async to dispatch a batch of jobs, process them across workers, and aggregate a deterministic report.',
  verificationKind: 'console',
  expectedStdout: [
    '=== Structured Worker Pool ===',
    'Dispatched jobs = 6',
    'Completed count = 6',
    'Checksum (sum of cubes) = 441',
    'Async audit = verified:6',
  ],
  code: `// 63. Structured Worker Pool
// Combines Async, Thread, Channel, and Sync into one coordinated job runner.
import Async
import Thread
import Channel
import Sync

println("=== Structured Worker Pool ===");

let jobs = Channel.bounded(8);
let completed = Sync.newAtomic(0);
let checksum = Sync.newMutex(0);

// Enqueue 6 deterministic tasks and close the channel so workers stop cleanly.
let inputs = [1, 2, 3, 4, 5, 6];
let mut i = 0;
while (i < Array.len(inputs)) {
  let _sent = Channel.send(jobs, inputs[i]);
  i = i + 1;
}
Channel.close(jobs);
println(concat("Dispatched jobs = ", to_string(Array.len(inputs))));

function runWorker(): number {
  let mut handled = 0;
  let mut active = true;
  while (active) {
    match (Channel.tryRecv(jobs)) {
      Some(n) => {
        let cube = n * n * n;
        let _sum = Sync.update(checksum, (acc: number) => acc + cube);
        let _prev = Sync.add(completed, 1);
        handled = handled + 1;
      }
      None => {
        active = false;
      }
    }
  }
  handled
}

// Spawn two worker threads draining the shared job queue.
let w1 = Thread.spawn(() => runWorker());
let w2 = Thread.spawn(() => runWorker());

let _r1 = Thread.join(w1);
let _r2 = Thread.join(w2);

let doneCount = Sync.load(completed);
let finalSum = Sync.get(checksum);
println(concat("Completed count = ", to_string(doneCount)));
println(concat("Checksum (sum of cubes) = ", to_string(finalSum)));

// Final async verification step using Async.all + Async.spawn.
let checks = Async.await(Async.all([
  Async.spawn(() => doneCount == 6),
  Async.spawn(() => finalSum == 441)
]));
let ok = Array.every(checks, (b: boolean) => b);
let status = if (ok) { concat("verified:", to_string(doneCount)) } else { "failed" };
println(concat("Async audit = ", status));
`,
};
