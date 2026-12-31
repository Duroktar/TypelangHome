// ============================================================================
// TypeLang Incremental Compilation & Edit-Latency Benchmark Harness
// ============================================================================
// Measures cold vs. warm timings across 5 canonical workloads:
//   1. Single-line edit inside a private function body (40-function file)
//   2. Blank-line / comment shift above all declarations
//   3. Exported signature edit on a shared library module
//   4. Large agent block paste (> 50% of declarations rewritten)
//   5. Multi-file fan-out (1 shared lib imported by 25 consumer modules)
//
// Run: npx tsx scripts/bench_incremental.ts

import { ProjectWorkspace } from '../src/lang/workspace';
import { VirtualSystemHost } from '../src/lang/vfs';

interface ScenarioResult {
  name: string;
  coldMs: number;
  warmP50Ms: number;
  warmP95Ms: number;
  recheckedFiles: number;
  cacheHits: number;
  earlyCutoffs: number;
  declCacheHits: number;
  declCacheMisses: number;
  bulkFallbacks: number;
}

function buildLargeFile(fnCount: number, tweakIdx = -1, tweakVal = 1, leadingBlanks = 0, exportSigDelta = ''): string {
  const lines: string[] = [];
  for (let b = 0; b < leadingBlanks; b++) {
    lines.push(`// header comment ${b}`);
  }
  lines.push(`type Pair = { a: number, b: number };`);
  for (let i = 0; i < fnCount; i++) {
    const val = i === tweakIdx ? tweakVal : i + 1;
    const isExp = i === 0 ? 'export ' : '';
    const extraParam = i === 0 && exportSigDelta ? `, ${exportSigDelta}` : '';
    lines.push(`${isExp}function fn_${i}(x: number${extraParam}): number {`);
    lines.push(`  let p: Pair = { a: x + ${val}, b: x * 2 };`);
    lines.push(`  let acc: number = p.a + p.b + ${val};`);
    lines.push(`  let flag: boolean = acc > 0;`);
    lines.push(`  return if (flag) acc else 0;`);
    lines.push(`}`);
  }
  lines.push(`export function entry_sum(x: number): number {`);
  lines.push(`  return fn_0(x) + fn_1(x) + fn_2(x);`);
  lines.push(`}`);
  return lines.join('\n') + '\n';
}

function buildFanoutWorkspace(consumerCount: number, libBodyVal = 1, libSigExtra = ''): Record<string, string> {
  const files: Record<string, string> = {};
  files['/proj/core.tl'] = [
    `function private_helper(x: number): number {`,
    `  let a = x + ${libBodyVal};`,
    `  let b = a * 2;`,
    `  return b - ${libBodyVal};`,
    `}`,
    `export function compute(x: number${libSigExtra}): number {`,
    `  let r = private_helper(x);`,
    `  return r + 1;`,
    `}`,
    `export function scale(x: number, k: number): number {`,
    `  return compute(x) * k;`,
    `}`,
  ].join('\n') + '\n';

  for (let i = 0; i < consumerCount; i++) {
    files[`/proj/mod_${i}.tl`] = [
      `import { compute, scale } from "./core.tl";`,
      `export function work_${i}(x: number): number {`,
      `  let base = compute(x);`,
      `  let scaled = scale(base, ${i + 2});`,
      `  let adj = scaled + ${i};`,
      `  return adj;`,
      `}`,
    ].join('\n') + '\n';
  }
  const imports = Array.from({ length: consumerCount }, (_, i) => `import { work_${i} } from "./mod_${i}.tl";`).join('\n');
  const calls = Array.from({ length: consumerCount }, (_, i) => `work_${i}(x)`).join(' + ');
  files['/proj/main.tl'] = `${imports}\nexport function total(x: number): number {\n  return ${calls};\n}\n`;
  return files;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx] * 1000) / 1000;
}

function readOptionalStats(ws: ProjectWorkspace): {
  hits: number;
  misses: number;
  earlyCutoffs: number;
  declCacheHits: number;
  declCacheMisses: number;
  bulkFallbacks: number;
} {
  const s = ws.getCacheStats() as any;
  return {
    hits: s.hits ?? 0,
    misses: s.misses ?? 0,
    earlyCutoffs: s.earlyCutoffs ?? 0,
    declCacheHits: s.declCacheHits ?? 0,
    declCacheMisses: s.declCacheMisses ?? 0,
    bulkFallbacks: s.bulkFallbacks ?? 0,
  };
}

function measureScenario(
  name: string,
  initialFiles: Record<string, string>,
  entry: string,
  mutate: (iter: number, host: VirtualSystemHost) => string,
  iterations = 15
): ScenarioResult {
  const host = new VirtualSystemHost(initialFiles);
  const ws = new ProjectWorkspace(host);

  const c0 = performance.now();
  ws.checkFile(entry);
  const coldMs = Math.round((performance.now() - c0) * 1000) / 1000;

  const samples: number[] = [];
  let lastStats = readOptionalStats(ws);

  for (let i = 1; i <= iterations; i++) {
    ws.resetCacheStats();
    const changedFile = mutate(i, host);
    const t0 = performance.now();
    ws.invalidateIfChanged(changedFile);
    ws.checkFile(entry);
    samples.push(performance.now() - t0);
    lastStats = readOptionalStats(ws);
  }

  samples.sort((a, b) => a - b);
  return {
    name,
    coldMs,
    warmP50Ms: percentile(samples, 50),
    warmP95Ms: percentile(samples, 95),
    recheckedFiles: lastStats.misses,
    cacheHits: lastStats.hits,
    earlyCutoffs: lastStats.earlyCutoffs,
    declCacheHits: lastStats.declCacheHits,
    declCacheMisses: lastStats.declCacheMisses,
    bulkFallbacks: lastStats.bulkFallbacks,
  };
}

function main() {
  const results: ScenarioResult[] = [];

  // 1. Single-line body edit in a 40-function file
  results.push(
    measureScenario(
      '1. Single-line private body edit (40 fns)',
      { '/app/big.tl': buildLargeFile(40, -1, 1) },
      '/app/big.tl',
      (i, host) => {
        host.setOverlay('/app/big.tl', buildLargeFile(40, 20, i + 10));
        return '/app/big.tl';
      }
    )
  );

  // 2. Blank-line / comment shift above all declarations
  results.push(
    measureScenario(
      '2. Comment shift above all decls (40 fns)',
      { '/app/shift.tl': buildLargeFile(40, -1, 1, 0) },
      '/app/shift.tl',
      (i, host) => {
        host.setOverlay('/app/shift.tl', buildLargeFile(40, -1, 1, i));
        return '/app/shift.tl';
      }
    )
  );

  // 3. Exported signature edit in shared module (25 consumers)
  results.push(
    measureScenario(
      '3. Exported sig change (25-file fan-out)',
      buildFanoutWorkspace(25, 1),
      '/proj/main.tl',
      (i, host) => {
        const sig = i % 2 === 1 ? ', bias: number' : '';
        host.setOverlay('/proj/core.tl', buildFanoutWorkspace(25, 1, sig)['/proj/core.tl']);
        return '/proj/core.tl';
      },
      10
    )
  );

  // 4. Large agent block paste (> 50% of declarations rewritten)
  results.push(
    measureScenario(
      '4. Large agent paste (40/40 fns changed)',
      { '/app/paste.tl': buildLargeFile(40, -1, 1) },
      '/app/paste.tl',
      (i, host) => {
        const lines: string[] = [`type Pair = { a: number, b: number };`];
        for (let f = 0; f < 40; f++) {
          const val = f + i * 3;
          lines.push(`function fn_${f}(x: number): number {`);
          lines.push(`  let p: Pair = { a: x + ${val}, b: x * 2 };`);
          lines.push(`  return p.a + p.b;`);
          lines.push(`}`);
        }
        host.setOverlay('/app/paste.tl', lines.join('\n') + '\n');
        return '/app/paste.tl';
      },
      10
    )
  );

  // 5. Private body edit in shared module (25-file fan-out)
  results.push(
    measureScenario(
      '5. Private body edit (25-file fan-out)',
      buildFanoutWorkspace(25, 1),
      '/proj/main.tl',
      (i, host) => {
        host.setOverlay('/proj/core.tl', buildFanoutWorkspace(25, i + 5)['/proj/core.tl']);
        return '/proj/core.tl';
      },
      15
    )
  );

  console.log('\nTypeLang Incremental Compilation Benchmark\n');
  console.log(
    [
      'Scenario'.padEnd(42),
      'Cold'.padStart(8),
      'p50'.padStart(8),
      'p95'.padStart(8),
      'Miss'.padStart(5),
      'Hit'.padStart(5),
      'Cut'.padStart(4),
      'DHit'.padStart(5),
      'DMiss'.padStart(6),
      'Bulk'.padStart(5),
    ].join(' | ')
  );
  console.log('-'.repeat(118));
  for (const r of results) {
    console.log(
      [
        r.name.padEnd(42),
        `${r.coldMs.toFixed(2)}ms`.padStart(8),
        `${r.warmP50Ms.toFixed(2)}ms`.padStart(8),
        `${r.warmP95Ms.toFixed(2)}ms`.padStart(8),
        String(r.recheckedFiles).padStart(5),
        String(r.cacheHits).padStart(5),
        String(r.earlyCutoffs).padStart(4),
        String(r.declCacheHits).padStart(5),
        String(r.declCacheMisses).padStart(6),
        String(r.bulkFallbacks).padStart(5),
      ].join(' | ')
    );
  }
  console.log('');
}

main();
