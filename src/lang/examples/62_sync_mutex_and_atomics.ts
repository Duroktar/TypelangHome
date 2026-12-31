import { ExampleProgram } from './types';

export const example62SyncMutexAndAtomics: ExampleProgram = {
  id: 'sync_mutex_and_atomics',
  name: '62. Sync Mutex & Atomic CAS',
  category: 'Concurrency',
  description: 'Protects shared state with Sync Mutex (withLock, get, set, update) and implements lock-free counters and compare-and-swap transitions with Atomics.',
  verificationKind: 'console',
  expectedStdout: [
    '=== Sync Mutex & Atomic CAS ===',
    'Mutex initial = 100',
    'Mutex after set+update = 175',
    'WithLock audit = balance=175',
    'Atomic add result = 15',
    'Atomic after add = 15',
    'CAS 99->21 ok = false',
    'CAS 15->21 ok = true',
    'Atomic final = 21',
    'After store = 0',
  ],
  code: `// 62. Sync Mutex & Atomic CAS
// Demonstrates Mutex (newMutex, get, set, update, withLock)
// and Atomic (newAtomic, load, store, add, compareAndSwap).
import Sync

println("=== Sync Mutex & Atomic CAS ===");

// 1. Mutex-protected shared ledger balance.
let balance = Sync.newMutex(100);
println(concat("Mutex initial = ", to_string(Sync.get(balance))));

// Replace and atomically update the protected value under the lock.
Sync.set(balance, 150);
let _after = Sync.update(balance, (v: number) => v + 25);
println(concat("Mutex after set+update = ", to_string(Sync.get(balance))));

// Compute a derived read-only snapshot while holding the lock.
let audit = Sync.withLock(balance, (v: number) => concat("balance=", to_string(v)));
println(concat("WithLock audit = ", audit));

// 2. Lock-free Atomic counter and Compare-And-Swap transition.
// Sync.add returns the updated value after adding delta.
let counter = Sync.newAtomic(10);
let updated = Sync.add(counter, 5);
println(concat("Atomic add result = ", to_string(updated)));
println(concat("Atomic after add = ", to_string(Sync.load(counter))));

// Failing CAS leaves the value untouched.
let badCas = Sync.compareAndSwap(counter, 99, 21);
println(concat("CAS 99->21 ok = ", to_string(badCas)));

// Succeeding CAS transitions atomically from 15 to 21.
let goodCas = Sync.compareAndSwap(counter, 15, 21);
println(concat("CAS 15->21 ok = ", to_string(goodCas)));
println(concat("Atomic final = ", to_string(Sync.load(counter))));

// Direct atomic reset.
Sync.store(counter, 0);
println(concat("After store = ", to_string(Sync.load(counter))));
`,
};
