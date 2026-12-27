import * as path from 'path';
import { spawnSync } from 'child_process';

export interface ToolchainInfo {
  name: string;
  command: string;
  version: string;
  type: 'c' | 'cpp' | 'llvm';
}

export function checkBinary(cmd: string): { exists: boolean; version: string } {
  try {
    const res = spawnSync(cmd, ['--version'], { encoding: 'utf-8', timeout: 3000 });
    if (res.status === 0 && res.stdout) {
      const firstLine = res.stdout.split('\n')[0].trim();
      return { exists: true, version: firstLine };
    }
  } catch {
    // Binary not available
  }
  return { exists: false, version: '' };
}

export function discoverToolchains(customOpts: {
  cCompiler?: string;
  cppCompiler?: string;
  llvmRunner?: string;
}): {
  cCompilers: ToolchainInfo[];
  cppCompilers: ToolchainInfo[];
  llvmRunners: ToolchainInfo[];
} {
  const cCandidates = customOpts.cCompiler
    ? [customOpts.cCompiler]
    : [
        'clang',
        'gcc',
        'cc',
        'tcc',
        '/usr/bin/clang',
        '/usr/bin/gcc',
        '/usr/local/bin/clang',
        '/usr/local/bin/gcc',
        '/opt/homebrew/bin/clang',
        '/opt/homebrew/bin/gcc',
      ];

  const cppCandidates = customOpts.cppCompiler
    ? [customOpts.cppCompiler]
    : [
        'clang++',
        'g++',
        'c++',
        '/usr/bin/clang++',
        '/usr/bin/g++',
        '/usr/local/bin/clang++',
        '/usr/local/bin/g++',
        '/opt/homebrew/bin/clang++',
        '/opt/homebrew/bin/g++',
      ];

  const llvmCandidates = customOpts.llvmRunner
    ? [customOpts.llvmRunner]
    : [
        'clang',
        'lli',
        'lli-19',
        'lli-18',
        'lli-17',
        '/usr/bin/clang',
        '/usr/bin/lli',
        '/usr/local/bin/clang',
        '/usr/local/bin/lli',
        '/opt/homebrew/bin/clang',
        '/opt/homebrew/bin/lli',
      ];

  const findFirst = (candidates: string[], type: ToolchainInfo['type']): ToolchainInfo[] => {
    for (const cmd of candidates) {
      const { exists, version } = checkBinary(cmd);
      if (exists) {
        return [{ name: path.basename(cmd), command: cmd, version, type }];
      }
    }
    return [];
  };

  return {
    cCompilers: findFirst(cCandidates, 'c'),
    cppCompilers: findFirst(cppCandidates, 'cpp'),
    llvmRunners: findFirst(llvmCandidates, 'llvm'),
  };
}

export function normalizeLines(lines: string[]): string[] {
  return lines
    .map(line => line.trim())
    .filter(line => line.length > 0)
    .map(line => line.replace(/: (-?\d+)\.0(\D|$)/g, ': $1$2'));
}

export function compareOutput(actualLines: string[], expectedLines: string[]): {
  passed: boolean;
  diff: string[];
} {
  const normActual = normalizeLines(actualLines);
  const normExpected = normalizeLines(expectedLines);

  const diff: string[] = [];
  const maxLen = Math.max(normActual.length, normExpected.length);

  for (let i = 0; i < maxLen; i++) {
    const actual = normActual[i] ?? '<MISSING LINE>';
    const expected = normExpected[i] ?? '<UNEXPECTED EXTRA LINE>';
    if (actual !== expected) {
      diff.push(`  [Line ${i + 1}] Expected: "${expected}"`);
      diff.push(`            Actual:   "${actual}"`);
    }
  }

  return {
    passed: diff.length === 0,
    diff,
  };
}
