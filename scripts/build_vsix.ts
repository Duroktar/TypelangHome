// ============================================================================
// TypeLang VS Code Extension (.vsix) Build & Release Manifest Script
// Bundles extension client + optimized incremental LSP server, packages .vsix
// via @vscode/vsce, and writes public/downloads/extension-manifest.json with
// real byte size and SHA-256 integrity hash.
// ============================================================================

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import { syncVersions } from './version';

const ROOT_DIR = process.cwd();
const EXT_DIR = path.join(ROOT_DIR, 'src', 'vscode-ext');
const DOWNLOADS_DIR = path.join(ROOT_DIR, 'public', 'downloads');
const EXT_PKG_PATH = path.join(EXT_DIR, 'package.json');
const EXT_CHANGELOG_PATH = path.join(EXT_DIR, 'CHANGELOG.md');
const MANIFEST_OUT_PATH = path.join(DOWNLOADS_DIR, 'extension-manifest.json');

interface ReleaseNoteGroup {
  version: string;
  date: string;
  summary: string;
  changes: string[];
}

export interface ExtensionReleaseManifest {
  name: string;
  displayName: string;
  publisher: string;
  version: string;
  description: string;
  license: string;
  vscodeEngine: string;
  filename: string;
  downloadUrl: string;
  sizeBytes: number;
  sha256: string;
  builtAt: string;
  releaseNotes: ReleaseNoteGroup[];
}

function run(cmd: string, args: string[], cwd: string): void {
  execFileSync(cmd, args, { cwd, stdio: 'inherit' });
}

function parseChangelog(changelogPath: string, latestBuildDate: string): ReleaseNoteGroup[] {
  if (!fs.existsSync(changelogPath)) return [];
  const raw = fs.readFileSync(changelogPath, 'utf8');
  const lines = raw.split(/\r?\n/);

  const groups: ReleaseNoteGroup[] = [];
  let current: ReleaseNoteGroup | null = null;

  for (const line of lines) {
    const headerMatch = line.match(/^##\s+\[([^\]]+)\](?:\s*[-–—]\s*(\d{4}-\d{2}-\d{2}))?/);
    if (headerMatch) {
      if (current) groups.push(current);
      current = {
        version: headerMatch[1].trim(),
        date: headerMatch[2] || (groups.length === 0 ? latestBuildDate : '2026-01-15'),
        summary: '',
        changes: [],
      };
      continue;
    }
    if (!current) continue;
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
      current.changes.push(trimmed.slice(2).trim().replace(/`([^`]+)`/g, '$1'));
    } else if (!current.summary && !trimmed.startsWith('#')) {
      current.summary = trimmed;
    }
  }
  if (current) groups.push(current);

  for (const group of groups) {
    if (!group.summary) {
      group.summary = group.changes[0] || `TypeLang VS Code extension release ${group.version}.`;
    }
  }

  return groups;
}

function main(): void {
  // Always sync all version targets from canonical root package.json before packaging
  const version = syncVersions(ROOT_DIR);

  const pkg = JSON.parse(fs.readFileSync(EXT_PKG_PATH, 'utf8'));
  const filename = `${pkg.name}-${version}.vsix`;
  fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });
  const vsixOutPath = path.join(DOWNLOADS_DIR, filename);

  console.log(`1/3 Bundling VS Code extension client, LSP server & DAP adapter (v${version})...`);
  const distDir = path.join(EXT_DIR, 'dist');
  fs.mkdirSync(distDir, { recursive: true });

  run('npx', ['tsc', '--noEmit'], EXT_DIR);
  run(
    'npx',
    [
      'esbuild',
      'src/extension.ts',
      '--bundle',
      '--platform=node',
      '--format=cjs',
      '--external:vscode',
      '--outfile=dist/extension.cjs',
    ],
    EXT_DIR
  );
  run(
    'npx',
    [
      'esbuild',
      '../lsp/src/server.ts',
      '--bundle',
      '--platform=node',
      '--format=cjs',
      '--tsconfig=../lsp/tsconfig.json',
      '--outfile=dist/server.cjs',
    ],
    EXT_DIR
  );
  run(
    'npx',
    [
      'esbuild',
      '../dap/server.ts',
      '--bundle',
      '--platform=node',
      '--format=cjs',
      '--tsconfig=../../tsconfig.json',
      '--outfile=dist/dap.cjs',
    ],
    EXT_DIR
  );

  console.log(`2/3 Packaging ${filename} with @vscode/vsce...`);
  const localVsceBin = path.join(EXT_DIR, 'node_modules', '.bin', 'vsce');
  const vsceArgs = [
    'package',
    '--allow-missing-repository',
    '--skip-license',
    '--no-dependencies',
    '--out',
    vsixOutPath,
  ];
  if (fs.existsSync(localVsceBin)) {
    run(localVsceBin, vsceArgs, EXT_DIR);
  } else {
    run('npx', ['--yes', '@vscode/vsce', ...vsceArgs], EXT_DIR);
  }

  // Remove any stale older typelang-vscode-ext-*.vsix files in public/downloads
  for (const entry of fs.readdirSync(DOWNLOADS_DIR)) {
    if (entry.startsWith(`${pkg.name}-`) && entry.endsWith('.vsix') && entry !== filename) {
      fs.unlinkSync(path.join(DOWNLOADS_DIR, entry));
    }
  }

  console.log('3/3 Computing SHA-256 and writing extension-manifest.json...');
  const vsixBuffer = fs.readFileSync(vsixOutPath);
  const sizeBytes = vsixBuffer.length;
  const sha256 = crypto.createHash('sha256').update(vsixBuffer).digest('hex');
  const builtAt = new Date().toISOString();
  const releaseNotes = parseChangelog(EXT_CHANGELOG_PATH, builtAt.slice(0, 10));

  const manifest: ExtensionReleaseManifest = {
    name: pkg.name,
    displayName: pkg.displayName || 'TypeLang',
    publisher: pkg.publisher || 'typelang',
    version,
    description: pkg.description || 'VS Code extension for the TypeLang programming language.',
    license: pkg.license || 'MIT',
    vscodeEngine: pkg.engines?.vscode || '^1.75.0',
    filename,
    downloadUrl: `https://github.com/Duroktar/TypelangHome/releases/download/v${version}/${filename}`,
    sizeBytes,
    sha256,
    builtAt,
    releaseNotes,
  };

  fs.writeFileSync(MANIFEST_OUT_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`\nBuilt ${filename} (${(sizeBytes / 1024).toFixed(1)} kB)`);
  console.log(`SHA-256: ${sha256}`);
  console.log(`Manifest: ${path.relative(ROOT_DIR, MANIFEST_OUT_PATH)}`);
}

main();
