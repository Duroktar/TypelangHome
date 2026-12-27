// Self-Host Pass 2: Arrays, records, updates, tuples, closures, mutable cells, recursion

function makeCounter(start: number): () => number {
  let mut count = start;
  return () => {
    count = count + 1;
    return count;
  };
}

function fact(n: number): number {
  if (n <= 1) { return 1; }
  return n * fact(n - 1);
}

let next = makeCounter(10);
let c1 = next();
let c2 = next();

let base = { name: "tl", stage: 2, ok: true };
let updated = { ...base, stage: 3 };
let arr = [1, 2, 3];
arr[1] = 20;

println("pass2:counter=" + to_string(c1) + "," + to_string(c2));
println("pass2:fact=" + to_string(fact(5)));
println("pass2:rec=" + updated.name + ":" + to_string(updated.stage));
println("pass2:arr=" + to_string(arr[0] + arr[1] + arr[2]));
