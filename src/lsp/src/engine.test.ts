import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeEngine,
  normalizeEngineConfig,
  resolveNativeCompilerBinary,
  resolveEngineState,
  parseNativeDiagnosticsOutput,
  computeImmutableToMutFix,
  runNativeCompilerCheck,
  runNativeCompilerCheckAsync,
} from './engine';

test('normalizeEngine defaults unknown values to typescript', () => {
  assert.equal(normalizeEngine('native'), 'native');
  assert.equal(normalizeEngine('NATIVE'), 'native');
  assert.equal(normalizeEngine('typescript'), 'typescript');
  assert.equal(normalizeEngine(undefined), 'typescript');
  assert.equal(normalizeEngine('other'), 'typescript');
});

test('normalizeEngineConfig reads nested typelang.compiler and flat shapes', () => {
  const nested = normalizeEngineConfig({
    compiler: {
      engine: 'native',
      nativePath: ' /opt/bin/typelang-native ',
      fallbackToTypeScript: false,
    },
  });
  assert.deepEqual(nested, {
    engine: 'native',
    nativePath: '/opt/bin/typelang-native',
    fallbackToTypeScript: false,
  });

  const flat = normalizeEngineConfig({ engine: 'typescript' });
  assert.equal(flat.engine, 'typescript');
  assert.equal(flat.fallbackToTypeScript, true);
});

test('resolveNativeCompilerBinary prefers explicit path, then env var, then PATH', () => {
  const explicit = '/custom/typelang-native';
  const envBin = '/env/typelang-native';
  const pathDir = '/usr/local/bin';
  const pathBin = path.join(pathDir, process.platform === 'win32' ? 'typelang-native.exe' : 'typelang-native');

  const available = new Set([explicit, envBin, pathBin]);
  const exists = (p: string) => available.has(p);

  assert.equal(
    resolveNativeCompilerBinary(explicit, { TYPELANG_NATIVE_BIN: envBin, PATH: pathDir }, exists),
    explicit
  );
  assert.equal(
    resolveNativeCompilerBinary('', { TYPELANG_NATIVE_BIN: envBin, PATH: pathDir }, exists),
    envBin
  );
  assert.equal(
    resolveNativeCompilerBinary('', { PATH: pathDir }, exists),
    pathBin
  );
  assert.equal(
    resolveNativeCompilerBinary('', { PATH: '/empty' }, () => false),
    null
  );
});

test('resolveEngineState falls back cleanly when native binary is unavailable', () => {
  const missingFallback = resolveEngineState(
    { engine: 'native', fallbackToTypeScript: true },
    { existsCheck: () => false, env: { PATH: '' }, now: () => 42 }
  );
  assert.equal(missingFallback.requested, 'native');
  assert.equal(missingFallback.effective, 'typescript');
  assert.equal(missingFallback.nativeAvailable, false);
  assert.ok(missingFallback.fallbackReason?.includes('falling back to TypeScript'));
  assert.equal(missingFallback.checkedAt, 42);

  const missingStrict = resolveEngineState(
    { engine: 'native', fallbackToTypeScript: false },
    { existsCheck: () => false, env: { PATH: '' }, now: () => 99 }
  );
  assert.equal(missingStrict.requested, 'native');
  assert.equal(missingStrict.effective, 'native');
  assert.equal(missingStrict.nativeAvailable, false);
  assert.ok(missingStrict.fallbackReason);

  const found = resolveEngineState(
    { engine: 'native', nativePath: '/bin/typelang-native' },
    { existsCheck: p => p === '/bin/typelang-native', env: { PATH: '' }, now: () => 123 }
  );
  assert.equal(found.requested, 'native');
  assert.equal(found.effective, 'native');
  assert.equal(found.nativeAvailable, true);
  assert.equal(found.nativeBinary, '/bin/typelang-native');
  assert.equal(found.fallbackReason, null);
});

test('parseNativeDiagnosticsOutput handles clean JSON, error diagnostics, and legacy fallback', () => {
  const cleanJson = JSON.stringify({
    engine: 'typelang-native-pass6',
    ok: true,
    diagnostics: [],
  });
  const clean = parseNativeDiagnosticsOutput(cleanJson, '', 0);
  assert.equal(clean.structured, true);
  assert.equal(clean.ok, true);
  assert.equal(clean.engineId, 'typelang-native-pass6');
  assert.equal(clean.diagnostics.length, 0);

  const errJson = JSON.stringify({
    engine: 'typelang-native-pass6',
    ok: false,
    diagnostics: [
      {
        severity: 'error',
        line: 2,
        col: 1,
        endLine: 2,
        endCol: 2,
        category: 'immutable',
        message: "Cannot reassign immutable binding 'count'",
      },
    ],
  });
  const withErr = parseNativeDiagnosticsOutput(`banner\n${errJson}\n`, '', 0);
  assert.equal(withErr.structured, true);
  assert.equal(withErr.ok, false);
  assert.equal(withErr.diagnostics.length, 1);
  assert.equal(withErr.diagnostics[0].category, 'immutable');
  assert.equal(withErr.diagnostics[0].line, 2);

  const legacy = parseNativeDiagnosticsOutput('pass5:native_ok=true\n', '', 0);
  assert.equal(legacy.structured, false);
  assert.equal(legacy.ok, true);

  const crash = parseNativeDiagnosticsOutput('', 'segfault', 139);
  assert.equal(crash.structured, false);
  assert.equal(crash.ok, false);
  assert.equal(crash.fallbackReason, 'segfault');
});

test('computeImmutableToMutFix rewrites matching let declaration to let mut', () => {
  const src = [
    'let count: number = 0;',
    'let other = 1;',
    'count = count + 1;',
  ].join('\n');

  const fix = computeImmutableToMutFix(src, "Cannot reassign immutable binding 'count'", 3);
  assert.ok(fix);
  assert.equal(fix.line, 1);
  assert.equal(fix.replacementText, 'let mut count: number = 0;');
  assert.equal(fix.title, "Make 'count' mutable (let mut count)");

  const alreadyMut = 'let mut count = 0;\ncount = 1;\n';
  assert.equal(computeImmutableToMutFix(alreadyMut, "Cannot reassign immutable binding 'count'", 2), null);
  assert.equal(computeImmutableToMutFix(src, "Undefined variable 'count'", 3), null);
});

test('runNativeCompilerCheck invokes binary with --check --json and parses output', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-lsp-engine-'));
  try {
    const fakeBin = path.join(tmpDir, 'typelang-native');
    const script = `#!/usr/bin/env sh
if [ "$1" = "--check" ] && [ "$2" = "--json" ]; then
  printf '{"engine":"typelang-native-pass6","ok":false,"diagnostics":[{"severity":"error","line":1,"col":1,"endLine":1,"endCol":2,"category":"type","message":"Test error"}]}\\n'
  exit 0
fi
exit 2
`;
    fs.writeFileSync(fakeBin, script, { mode: 0o755 });
    fs.chmodSync(fakeBin, 0o755);

    const sample = path.join(tmpDir, 'sample.tl');
    fs.writeFileSync(sample, 'x = 1;\n', 'utf8');

    const res = runNativeCompilerCheck(fakeBin, sample, tmpDir);
    assert.equal(res.ran, true);
    assert.equal(res.structured, true);
    assert.equal(res.ok, false);
    assert.equal(res.diagnostics.length, 1);
    assert.equal(res.diagnostics[0].message, 'Test error');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runNativeCompilerCheckAsync parses JSON non-blockingly and honors AbortSignal', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-lsp-engine-async-'));
  try {
    const fakeBin = path.join(tmpDir, 'typelang-native');
    const script = `#!/usr/bin/env sh
if [ "$1" = "--check" ] && [ "$2" = "--json" ]; then
  printf '{"engine":"typelang-native-pass7","ok":true,"diagnostics":[]}\\n'
  exit 0
fi
exit 2
`;
    fs.writeFileSync(fakeBin, script, { mode: 0o755 });
    fs.chmodSync(fakeBin, 0o755);

    const slowBin = path.join(tmpDir, 'typelang-slow');
    fs.writeFileSync(slowBin, '#!/usr/bin/env sh\nsleep 5\n', { mode: 0o755 });
    fs.chmodSync(slowBin, 0o755);

    const sample = path.join(tmpDir, 'sample.tl');
    fs.writeFileSync(sample, 'let x = 1;\n', 'utf8');

    const okRes = await runNativeCompilerCheckAsync(fakeBin, sample, tmpDir);
    assert.equal(okRes.ran, true);
    assert.equal(okRes.structured, true);
    assert.equal(okRes.ok, true);

    const ac = new AbortController();
    const start = Date.now();
    const abortTimer = setTimeout(() => ac.abort(), 50);
    const abortedRes = await runNativeCompilerCheckAsync(slowBin, sample, tmpDir, 3000, ac.signal);
    clearTimeout(abortTimer);
    assert.equal(abortedRes.ran, false);
    assert.ok(Date.now() - start < 1500, 'Aborted native check should exit promptly');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runNativeCompilerCheckAsync parses JSON non-blockingly and honors AbortSignal', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-lsp-engine-async-'));
  try {
    const fakeBin = path.join(tmpDir, 'typelang-native');
    const script = `#!/usr/bin/env sh
if [ "$1" = "--check" ] && [ "$2" = "--json" ]; then
  printf '{"engine":"typelang-native-pass7","ok":true,"diagnostics":[]}\\n'
  exit 0
fi
exit 2
`;
    fs.writeFileSync(fakeBin, script, { mode: 0o755 });
    fs.chmodSync(fakeBin, 0o755);

    const slowBin = path.join(tmpDir, 'typelang-slow');
    fs.writeFileSync(slowBin, '#!/usr/bin/env sh\nsleep 5\n', { mode: 0o755 });
    fs.chmodSync(slowBin, 0o755);

    const sample = path.join(tmpDir, 'sample.tl');
    fs.writeFileSync(sample, 'let x = 1;\n', 'utf8');

    const okRes = await runNativeCompilerCheckAsync(fakeBin, sample, tmpDir);
    assert.equal(okRes.ran, true);
    assert.equal(okRes.structured, true);
    assert.equal(okRes.ok, true);

    const ac = new AbortController();
    const start = Date.now();
    const abortTimer = setTimeout(() => ac.abort(), 50);
    const abortedRes = await runNativeCompilerCheckAsync(slowBin, sample, tmpDir, 3000, ac.signal);
    clearTimeout(abortTimer);
    assert.equal(abortedRes.ran, false);
    assert.ok(Date.now() - start < 1500, 'Aborted native check should exit promptly');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
