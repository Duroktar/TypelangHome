// ============================================================================
// TypeLang Single-Source-of-Truth Versioning CLI
// Canonical version lives in root package.json.
// Syncs src/lang/version.ts, src/lsp/package.json, src/vscode-ext/package.json,
// and the .vsix filename reference in src/vscode-ext/README.md.
// ============================================================================

import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';

const ROOT_DIR = process.cwd();
const ROOT_PKG_PATH = path.join(ROOT_DIR, 'package.json');
const LANG_VERSION_PATH = path.join(ROOT_DIR, 'src', 'lang', 'version.ts');
const LSP_PKG_PATH = path.join(ROOT_DIR, 'src', 'lsp', 'package.json');
const EXT_PKG_PATH = path.join(ROOT_DIR, 'src', 'vscode-ext', 'package.json');
const EXT_README_PATH = path.join(ROOT_DIR, 'src', 'vscode-ext', 'README.md');
const EXT_CHANGELOG_PATH = path.join(ROOT_DIR, 'src', 'vscode-ext', 'CHANGELOG.md');
const MANIFEST_PATH = path.join(ROOT_DIR, 'public', 'downloads', 'extension-manifest.json');

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export interface VersionTargetStatus {
  label: string;
  filePath: string;
  version: string | null;
  matches: boolean;
}

export function readRootVersion(rootDir: string = ROOT_DIR): string {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const version = String(pkg.version || '').trim();
  if (!SEMVER_RE.test(version)) {
    throw new Error(`Invalid SemVer in root package.json: "${version}"`);
  }
  return version;
}

function readJsonVersion(filePath: string): string | null {
  if (!fs.existsSync(filePath)) return null;
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return typeof parsed.version === 'string' ? parsed.version : null;
}

function readLangVersion(filePath: string): string | null {
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, 'utf8');
  const match = raw.match(/export\s+const\s+TYPELANG_VERSION\s*=\s*['"]([^'"]+)['"]/);
  return match ? match[1] : null;
}

export function checkVersions(
  rootDir: string = ROOT_DIR,
  options: { sourcesOnly?: boolean } = {}
): {
  canonicalVersion: string;
  targets: VersionTargetStatus[];
  skippedManifests: VersionTargetStatus[];
  ok: boolean;
} {
  const canonicalVersion = readRootVersion(rootDir);
  const targets: VersionTargetStatus[] = [
    {
      label: 'src/lang/version.ts',
      filePath: path.join(rootDir, 'src', 'lang', 'version.ts'),
      version: readLangVersion(path.join(rootDir, 'src', 'lang', 'version.ts')),
      matches: false,
    },
    {
      label: 'src/lsp/package.json',
      filePath: path.join(rootDir, 'src', 'lsp', 'package.json'),
      version: readJsonVersion(path.join(rootDir, 'src', 'lsp', 'package.json')),
      matches: false,
    },
    {
      label: 'src/vscode-ext/package.json',
      filePath: path.join(rootDir, 'src', 'vscode-ext', 'package.json'),
      version: readJsonVersion(path.join(rootDir, 'src', 'vscode-ext', 'package.json')),
      matches: false,
    },
  ];

  const manifestTargets: VersionTargetStatus[] = [];
  const manifestFile = path.join(rootDir, 'public', 'downloads', 'extension-manifest.json');
  if (fs.existsSync(manifestFile)) {
    manifestTargets.push({
      label: 'public/downloads/extension-manifest.json',
      filePath: manifestFile,
      version: readJsonVersion(manifestFile),
      matches: false,
    });
  }

  const compilerManifestFile = path.join(rootDir, 'public', 'downloads', 'compiler-manifest.json');
  if (fs.existsSync(compilerManifestFile)) {
    manifestTargets.push({
      label: 'public/downloads/compiler-manifest.json',
      filePath: compilerManifestFile,
      version: readJsonVersion(compilerManifestFile),
      matches: false,
    });
  }

  const nativeManifestFile = path.join(rootDir, 'public', 'downloads', 'native-manifest.json');
  if (fs.existsSync(nativeManifestFile)) {
    manifestTargets.push({
      label: 'public/downloads/native-manifest.json',
      filePath: nativeManifestFile,
      version: readJsonVersion(nativeManifestFile),
      matches: false,
    });
  }

  for (const t of [...targets, ...manifestTargets]) {
    t.matches = t.version === canonicalVersion;
  }

  const enforcedTargets = options.sourcesOnly ? targets : [...targets, ...manifestTargets];
  const skippedManifests = options.sourcesOnly ? manifestTargets : [];

  return {
    canonicalVersion,
    targets: enforcedTargets,
    skippedManifests,
    ok: enforcedTargets.every(t => t.matches),
  };
}

function writeJsonVersion(filePath: string, version: string): boolean {
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(raw);
  if (parsed.version === version) return false;
  parsed.version = version;
  fs.writeFileSync(filePath, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
  return true;
}

export function syncVersions(rootDir: string = ROOT_DIR, targetVersion?: string): string {
  const version = targetVersion ?? readRootVersion(rootDir);
  if (!SEMVER_RE.test(version)) {
    throw new Error(`Invalid SemVer version: "${version}"`);
  }

  const rootPkg = path.join(rootDir, 'package.json');
  if (writeJsonVersion(rootPkg, version)) {
    console.log(`Updated package.json -> ${version}`);
  }

  const langVersionPath = path.join(rootDir, 'src', 'lang', 'version.ts');
  const expectedLangFile = `export const TYPELANG_VERSION = '${version}';\n`;
  if (!fs.existsSync(langVersionPath) || fs.readFileSync(langVersionPath, 'utf8') !== expectedLangFile) {
    fs.writeFileSync(langVersionPath, expectedLangFile, 'utf8');
    console.log(`Updated src/lang/version.ts -> ${version}`);
  }

  const lspPkgPath = path.join(rootDir, 'src', 'lsp', 'package.json');
  if (fs.existsSync(lspPkgPath) && writeJsonVersion(lspPkgPath, version)) {
    console.log(`Updated src/lsp/package.json -> ${version}`);
  }

  const extPkgPath = path.join(rootDir, 'src', 'vscode-ext', 'package.json');
  if (fs.existsSync(extPkgPath) && writeJsonVersion(extPkgPath, version)) {
    console.log(`Updated src/vscode-ext/package.json -> ${version}`);
  }

  const extReadmePath = path.join(rootDir, 'src', 'vscode-ext', 'README.md');
  if (fs.existsSync(extReadmePath)) {
    const readme = fs.readFileSync(extReadmePath, 'utf8');
    const updated = readme.replace(
      /typelang-vscode-ext-[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?\.vsix/g,
      `typelang-vscode-ext-${version}.vsix`
    );
    if (updated !== readme) {
      fs.writeFileSync(extReadmePath, updated, 'utf8');
      console.log(`Updated src/vscode-ext/README.md .vsix filename -> ${version}`);
    }
  }

  return version;
}

function computeBumpedVersion(current: string, bumpArg: string): string {
  if (SEMVER_RE.test(bumpArg)) {
    return bumpArg;
  }
  const match = current.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) {
    throw new Error(`Cannot bump non-standard SemVer "${current}" with "${bumpArg}"`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  switch (bumpArg) {
    case 'major':
      return `${major + 1}.0.0`;
    case 'minor':
      return `${major}.${minor + 1}.0`;
    case 'patch':
      return `${major}.${minor}.${patch + 1}`;
    default:
      throw new Error(`Expected <major|minor|patch|x.y.z>, received "${bumpArg}"`);
  }
}

function ensureChangelogSection(version: string): void {
  if (!fs.existsSync(EXT_CHANGELOG_PATH)) return;
  const raw = fs.readFileSync(EXT_CHANGELOG_PATH, 'utf8');
  const sectionHeaderRe = new RegExp(`^##\\s+\\[${version.replace(/\./g, '\\.')}\\]`, 'm');
  if (sectionHeaderRe.test(raw)) return;

  const today = new Date().toISOString().slice(0, 10);
  const stub = `## [${version}] - ${today}\n\n- Synced release version to \`${version}\`.\n\n`;
  const firstReleaseIdx = raw.indexOf('## [');
  const updated =
    firstReleaseIdx >= 0
      ? raw.slice(0, firstReleaseIdx) + stub + raw.slice(firstReleaseIdx)
      : raw.trimEnd() + '\n\n' + stub;
  fs.writeFileSync(EXT_CHANGELOG_PATH, updated, 'utf8');
  console.log(`Added changelog section stub for ${version} in src/vscode-ext/CHANGELOG.md`);
}

function main(): void {
  const args = process.argv.slice(2);
  const command = args[0] || 'check';

  if (command === 'check') {
    const sourcesOnly = args.includes('--sources-only');
    const result = checkVersions(ROOT_DIR, { sourcesOnly });
    console.log(`Canonical version (package.json): ${result.canonicalVersion}`);
    for (const t of result.targets) {
      const status = t.matches ? 'OK' : 'DRIFT';
      console.log(`  [${status}] ${t.label}: ${t.version ?? '(missing)'}`);
    }
    for (const t of result.skippedManifests) {
      console.log(`  [INFO] ${t.label}: ${t.version ?? '(missing)'} (rebuilt on release)`);
    }
    if (!result.ok) {
      console.error('\nVersion drift detected. Run "npm run version:sync" (and "npm run build:vsix" if manifest drifted).');
      process.exit(1);
    }
    return;
  }

  if (command === 'sync') {
    const version = syncVersions(ROOT_DIR);
    console.log(`All version targets synced to ${version}.`);
    return;
  }

  if (command === 'bump') {
    const bumpArg = args[1];
    const shouldBuildVsix = args.includes('--build-vsix');
    if (!bumpArg) {
      console.error('Usage: tsx scripts/version.ts bump <major|minor|patch|x.y.z> [--build-vsix]');
      process.exit(1);
    }
    const current = readRootVersion(ROOT_DIR);
    const next = computeBumpedVersion(current, bumpArg);
    syncVersions(ROOT_DIR, next);
    ensureChangelogSection(next);
    console.log(`Bumped TypeLang version: ${current} -> ${next}`);

    if (shouldBuildVsix) {
      console.log('\nRebuilding VS Code extension .vsix for release...');
      execFileSync('npx', ['tsx', 'scripts/build_vsix.ts'], { cwd: ROOT_DIR, stdio: 'inherit' });
    }
    return;
  }

  console.error(`Unknown subcommand "${command}". Expected: check | sync | bump`);
  process.exit(1);
}

// Run only when invoked directly as a CLI script
const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(path.join(ROOT_DIR, 'scripts', 'version.ts'));

if (isDirectRun) {
  main();
}
