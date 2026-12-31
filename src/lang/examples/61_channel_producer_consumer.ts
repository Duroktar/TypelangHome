import { ExampleProgram } from './types';

export const example61ChannelProducerConsumer: ExampleProgram = {
  id: 'channel_producer_consumer',
  name: '61. Channel Producer-Consumer Pipeline',
  category: 'Concurrency',
  description: 'Builds a two-stage FIFO pipeline using bounded and unbounded Channels, Option-based recv/tryRecv draining, length checks, and graceful closing.',
  verificationKind: 'console',
  expectedStdout: [
    '=== Channel Producer-Consumer Pipeline ===',
    'Queued in stage1 = 4',
    'Closed stage1 = true',
    'Drained stage2 = [1, 4, 9, 16]',
    'Pipeline sum = 30',
    'Empty tryRecv = None',
    'Send after close = false',
  ],
  code: `// 61. Channel Producer-Consumer Pipeline
// Demonstrates Channel.bounded, unbounded, send, recv, tryRecv, len, close, and isClosed.
import Channel

println("=== Channel Producer-Consumer Pipeline ===");

let stage1 = Channel.bounded(4);
let stage2 = Channel.unbounded();

// Stage 1: Producer pushes 4 jobs into the bounded FIFO channel.
let _ok1 = Channel.send(stage1, 1);
let _ok2 = Channel.send(stage1, 2);
let _ok3 = Channel.send(stage1, 3);
let _ok4 = Channel.send(stage1, 4);
println(concat("Queued in stage1 = ", to_string(Channel.len(stage1))));

// Signal end-of-stream before draining stage 1.
Channel.close(stage1);
println(concat("Closed stage1 = ", to_string(Channel.isClosed(stage1))));

// Stage 2: Transformer reads from stage1, squares each item, and forwards to stage2.
let mut reading = true;
while (reading) {
  match (Channel.recv(stage1)) {
    Some(n) => {
      let _fwd = Channel.send(stage2, n * n);
    }
    None => {
      reading = false;
    }
  }
}
Channel.close(stage2);

// Stage 3: Consumer drains stage2 with non-blocking tryRecv.
let mut collected: number[] = [];
let mut total = 0;
let mut draining = true;
while (draining) {
  match (Channel.tryRecv(stage2)) {
    Some(val) => {
      collected = Array.push(collected, val);
      total = total + val;
    }
    None => {
      draining = false;
    }
  }
}

println(concat("Drained stage2 = ", to_string(collected)));
println(concat("Pipeline sum = ", to_string(total)));

// Confirm closed channel rejects new sends and returns None on tryRecv.
let empty = match (Channel.tryRecv(stage2)) {
  Some(v) => concat("Some(", concat(to_string(v), ")"))
  None => "None"
};
let sendAfterClose = Channel.send(stage2, 99);
println(concat("Empty tryRecv = ", empty));
println(concat("Send after close = ", to_string(sendAfterClose)));
`,
};
