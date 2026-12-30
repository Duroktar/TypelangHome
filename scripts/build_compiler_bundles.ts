// ============================================================================
// TypeLang Self-Contained Compiler Bundle Builder
// Bundles src/cli/index.ts with all npm dependencies inlined (no node_modules
// required at runtime), packages OS-native archives for macOS (.tar.gz),
// Linux (.tar.gz), and Windows (.zip) with the C11 runtime, launchers, and
// install scripts, and emits public/downloads/compiler-manifest.json.
// ============================================================================

import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import { syncVersions } from './version';

const ROOT_DIR = process.cwd();
const DOWNLOADS_DIR = path.join(ROOT_DIR, 'public', 'downloads');
const RUNTIME_DIR = path.join(ROOT_DIR, 'runtime');
const SELFHOST_DIR = path.join(ROOT_DIR, 'selfhost');
const MANIFEST_OUT_PATH = path.join(DOWNLOADS_DIR, 'compiler-manifest.json');
const NATIVE_MANIFEST_OUT_PATH = path.join(DOWNLOADS_DIR, 'native-manifest.json');

export type CompilerPlatformId = 'macos' | 'linux' | 'windows';
export type NativeArtifactId = 'linux-x64' | 'wasm-wasi' | 'wasm-js';

export interface NativeArtifactBundle {
  id: NativeArtifactId;
  label: string;
  targetTriple: string;
  filename: string;
  downloadUrl: string;
  loaderFilename?: string;
  loaderUrl?: string;
  sizeBytes: number;
  sha256: string;
  runCommand: string;
  checksumCommand: string;
  notes: string;
}

export interface NativeReleaseManifest {
  name: string;
  displayName: string;
  version: string;
  sourceEntry: string;
  stage: string;
  compiler: string;
  builtAt: string;
  buildFromSourceCommand: string;
  artifacts: Record<NativeArtifactId, NativeArtifactBundle>;
}

export interface CompilerPlatformBundle {
  id: CompilerPlatformId;
  label: string;
  format: 'tar.gz' | 'zip';
  filename: string;
  downloadUrl: string;
  sizeBytes: number;
  sha256: string;
  installCommand: string;
  checksumCommand: string;
  extractHint: string;
  launcherNote: string;
}

export interface CompilerReleaseManifest {
  name: string;
  displayName: string;
  version: string;
  license: string;
  nodeEngine: string;
  optionalNativeToolchain: string;
  builtAt: string;
  includedFiles: Array<{
    path: string;
    description: string;
  }>;
  platforms: Record<CompilerPlatformId, CompilerPlatformBundle>;
}

interface ZipEntryInput {
  name: string;
  data: Buffer;
  mode?: number;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getUTCFullYear());
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

/**
 * Pure-Node ZIP builder (deflate via built-in zlib) so Windows .zip bundles
 * require no external `zip` binary or extra npm packages.
 */
function buildZipBuffer(entries: ZipEntryInput[], mtime: Date = new Date()): Buffer {
  const { dosTime, dosDate } = toDosDateTime(mtime);
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const normalizedName = entry.name.replace(/\\/g, '/');
    const nameBuf = Buffer.from(normalizedName, 'utf8');
    const uncompressed = entry.data;
    const compressed = zlib.deflateRawSync(uncompressed, { level: 9 });
    const useStore = compressed.length >= uncompressed.length;
    const payload = useStore ? uncompressed : compressed;
    const method = useStore ? 0 : 8;
    const checksum = crc32(uncompressed);
    const mode = entry.mode ?? 0o100644;

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra length

    localParts.push(localHeader, nameBuf, payload);

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // signature
    centralHeader.writeUInt16LE((3 << 8) | 20, 4); // version made by (Unix, 2.0)
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE((mode << 16) >>> 0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42); // relative offset

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // end of central dir signature
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // central dir disk
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function makePosixLauncher(): string {
  return `#!/usr/bin/env sh
set -e

SOURCE="$0"
while [ -h "$SOURCE" ]; do
  DIR="$(CDPATH= cd -P "$(dirname "$SOURCE")" >/dev/null 2>&1 && pwd)"
  SOURCE="$(readlink "$SOURCE")"
  case "$SOURCE" in
    /*) ;;
    *) SOURCE="$DIR/$SOURCE" ;;
  esac
done
SCRIPT_DIR="$(CDPATH= cd -P "$(dirname "$SOURCE")" >/dev/null 2>&1 && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: TypeLang requires Node.js 18 or newer on your PATH." >&2
  echo "Install Node.js from https://nodejs.org/ and try again." >&2
  exit 1
fi

exec node "$SCRIPT_DIR/../lib/typelang.cjs" "$@"
`;
}

function makePosixInstallScript(version: string): string {
  return `#!/usr/bin/env sh
set -e

SCRIPT_DIR="$(CDPATH= cd -P "$(dirname "$0")" >/dev/null 2>&1 && pwd)"
INSTALL_HOME="\${TYPELANG_HOME:-$HOME/.local/share/typelang}"
BIN_DIR="\${TYPELANG_BIN_DIR:-$HOME/.local/bin}"
VERSION="${version}"
VERSION_DIR="$INSTALL_HOME/versions/$VERSION"

if ! command -v node >/dev/null 2>&1; then
  echo "Warning: Node.js 18+ was not found on your PATH." >&2
  echo "TypeLang requires Node.js 18 or newer to run: https://nodejs.org/" >&2
fi

echo "Installing TypeLang v$VERSION to $VERSION_DIR ..."
mkdir -p "$INSTALL_HOME/versions" "$BIN_DIR"

# Preserve existing flat install as a versioned rollback entry if present
if [ -f "$INSTALL_HOME/lib/typelang.cjs" ] && [ ! -e "$INSTALL_HOME/current" ]; then
  OLD_VER="$(node "$INSTALL_HOME/lib/typelang.cjs" --version 2>/dev/null | sed -n 's/.*Version:[[:space:]]*v\\?\\([0-9][0-9.]*\\).*/\\1/p' | head -n 1 || true)"
  if [ -z "$OLD_VER" ]; then OLD_VER="0.0.0"; fi
  OLD_DIR="$INSTALL_HOME/versions/$OLD_VER"
  mkdir -p "$OLD_DIR"
  for item in bin lib runtime selfhost README.md; do
    if [ -e "$INSTALL_HOME/$item" ] && [ ! -e "$OLD_DIR/$item" ]; then
      mv "$INSTALL_HOME/$item" "$OLD_DIR/$item"
    fi
  done
  echo "Preserved previous install as v$OLD_VER in $OLD_DIR"
fi

rm -rf "$VERSION_DIR"
mkdir -p "$VERSION_DIR"
cp -R "$SCRIPT_DIR/bin" "$SCRIPT_DIR/lib" "$SCRIPT_DIR/runtime" "$SCRIPT_DIR/README.md" "$VERSION_DIR/"
if [ -d "$SCRIPT_DIR/selfhost" ]; then
  cp -R "$SCRIPT_DIR/selfhost" "$VERSION_DIR/"
fi
chmod 0755 "$VERSION_DIR/bin/typelang" "$VERSION_DIR/bin/tlc"

NOW_ISO="$(date -u +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || echo '')"
cat > "$VERSION_DIR/install.json" <<EOF
{
  "version": "$VERSION",
  "installedAt": "$NOW_ISO",
  "source": "local",
  "artifacts": ["cli"],
  "digests": {}
}
EOF

ln -sfn "$VERSION_DIR" "$INSTALL_HOME/current"
ln -sf "$INSTALL_HOME/current/bin/typelang" "$BIN_DIR/typelang"
ln -sf "$INSTALL_HOME/current/bin/tlc" "$BIN_DIR/tlc"

cat > "$INSTALL_HOME/state.json" <<EOF
{
  "activeVersion": "$VERSION",
  "repo": "Duroktar/TypelangHome"
}
EOF

echo "Installed launchers:"
echo "  $BIN_DIR/typelang"
echo "  $BIN_DIR/tlc"

case ":$PATH:" in
  *":$BIN_DIR:"*)
    echo "Ready! Run: typelang --version"
    ;;
  *)
    echo ""
    echo "Add $BIN_DIR to your PATH to run typelang from anywhere:"
    echo "  export PATH=\\"$BIN_DIR:\\$PATH\\""
    ;;
esac
`;
}

function makeWindowsLauncher(): string {
  return `@echo off\r
setlocal\r
where node >nul 2>&1\r
if errorlevel 1 (\r
  echo Error: TypeLang requires Node.js 18 or newer on your PATH. 1>&2\r
  echo Install Node.js from https://nodejs.org/ and try again. 1>&2\r
  exit /b 1\r
)\r
node "%~dp0..\\lib\\typelang.cjs" %*\r
exit /b %errorlevel%\r
`;
}

function makeWindowsInstallScript(version: string): string {
  return `$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$InstallHome = if ($env:TYPELANG_HOME) { $env:TYPELANG_HOME } else { Join-Path $env:LOCALAPPDATA 'TypeLang' }
$VersionsDir = Join-Path $InstallHome 'versions'
$VersionDir = Join-Path $VersionsDir '${version}'
$CurrentLink = Join-Path $InstallHome 'current'
$BinDir = if ($env:TYPELANG_BIN_DIR) { $env:TYPELANG_BIN_DIR } else { Join-Path $InstallHome 'bin' }

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Warning 'Node.js 18+ was not found on your PATH. Install Node.js from https://nodejs.org/ to run TypeLang.'
}

Write-Host "Installing TypeLang v${version} to $VersionDir ..."
New-Item -ItemType Directory -Path $VersionsDir -Force | Out-Null
New-Item -ItemType Directory -Path $BinDir -Force | Out-Null

# Preserve existing flat install if present
$FlatCli = Join-Path $InstallHome 'lib\\typelang.cjs'
if ((Test-Path $FlatCli) -and -not (Test-Path $CurrentLink)) {
  $OldDir = Join-Path $VersionsDir '0.0.0'
  New-Item -ItemType Directory -Path $OldDir -Force | Out-Null
  foreach ($item in @('bin', 'lib', 'runtime', 'selfhost', 'README.md')) {
    $src = Join-Path $InstallHome $item
    if ((Test-Path $src) -and ($item -ne 'bin')) {
      Move-Item -Path $src -Destination (Join-Path $OldDir $item) -Force
    }
  }
}

if (Test-Path $VersionDir) {
  Remove-Item -Path $VersionDir -Recurse -Force
}
New-Item -ItemType Directory -Path $VersionDir -Force | Out-Null

foreach ($item in @('bin', 'lib', 'runtime', 'selfhost', 'README.md')) {
  $src = Join-Path $ScriptDir $item
  if (Test-Path $src) {
    Copy-Item -Path $src -Destination (Join-Path $VersionDir $item) -Recurse -Force
  }
}

$Record = @{
  version = '${version}'
  installedAt = (Get-Date).ToUniversalTime().ToString('o')
  source = 'local'
  artifacts = @('cli')
  digests = @{}
} | ConvertTo-Json -Depth 4
Set-Content -Path (Join-Path $VersionDir 'install.json') -Value $Record -Encoding UTF8

if (Test-Path $CurrentLink) {
  Remove-Item -Path $CurrentLink -Recurse -Force
}
try {
  New-Item -ItemType Junction -Path $CurrentLink -Target $VersionDir | Out-Null
} catch {
  Copy-Item -Path $VersionDir -Destination $CurrentLink -Recurse -Force
}

Copy-Item -Path (Join-Path $CurrentLink 'bin\\typelang.cmd') -Destination (Join-Path $BinDir 'typelang.cmd') -Force
Copy-Item -Path (Join-Path $CurrentLink 'bin\\tlc.cmd') -Destination (Join-Path $BinDir 'tlc.cmd') -Force

$State = @{
  activeVersion = '${version}'
  repo = 'Duroktar/TypelangHome'
} | ConvertTo-Json -Depth 3
Set-Content -Path (Join-Path $InstallHome 'state.json') -Value $State -Encoding UTF8

$UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
$PathEntries = @()
if ($UserPath) {
  $PathEntries = $UserPath -split ';' | Where-Object { $_ -ne '' }
}
if ($PathEntries -notcontains $BinDir) {
  $NewPath = (@($PathEntries) + $BinDir) -join ';'
  [Environment]::SetEnvironmentVariable('Path', $NewPath, 'User')
  Write-Host "Added $BinDir to your user PATH. Open a new terminal to use 'typelang' and 'tlc'."
} else {
  Write-Host "$BinDir is already on your user PATH."
}

Write-Host "Installed TypeLang v${version}. Try: typelang --version"
`;
}

function makeReadme(version: string, osLabel: string): string {
  const isWin = osLabel === 'Windows';
  const installLine = isWin
    ? 'powershell -ExecutionPolicy Bypass -File .\\install.ps1'
    : 'sh ./install.sh';
  const runLine = isWin ? '.\\bin\\typelang.cmd' : './bin/typelang';

  return `# TypeLang Compiler v${version} (${osLabel})

Portable, self-contained distribution of the TypeLang CLI compiler (\`typelang\` / \`tlc\`) with zero npm dependencies required.

## Prerequisites

- **Node.js 18 or newer** (required to execute the portable compiler CLI)
- **Optional:** \`clang\` (15+) for \`--target native\`, \`wasm-wasi\`, and \`wasm-js\` (or \`gcc\` for explicit \`--backend c\`)

## Quick Install

\`\`\`${isWin ? 'powershell' : 'sh'}
${installLine}
\`\`\`

Or run directly from this extracted folder without installing:

\`\`\`${isWin ? 'powershell' : 'sh'}
${runLine} --version
${runLine} -e "println(to_string(21 * 2));"
\`\`\`

## Common Commands

\`\`\`${isWin ? 'powershell' : 'sh'}
typelang check main.tl
typelang run main.tl
typelang build main.tl --target js -o main.js
typelang build main.tl --target c -o main.c
typelang build main.tl --target native -o ${isWin ? 'app.exe' : './app'}
typelang build main.tl --target wasm-wasi -o app.wasm
typelang build main.tl --target wasm-js -o app.wasm
typelang fmt main.tl
\`\`\`

## Included Files

- \`bin/\` — \`typelang\` and \`tlc\` launchers
- \`lib/typelang.cjs\` — standalone bundled compiler CLI (all npm dependencies inlined)
- \`runtime/tl_llvm_runtime.c\`, \`runtime/tl_llvm_runtime.h\` — native C11/LLVM & WASI runtime
- \`runtime/tl_wasm_freestanding.c\` — freestanding WebAssembly (\`wasm-js\`) runtime
- \`selfhost/pass*.tl\` — staged self-hosted TypeLang compiler passes (pass 0–7)
- \`${isWin ? 'install.ps1' : 'install.sh'}\` — installs to your user directory and configures PATH
`;
}

function collectFilesRecursive(rootDir: string, currentDir: string = rootDir): ZipEntryInput[] {
  const results: ZipEntryInput[] = [];
  for (const item of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const fullPath = path.join(currentDir, item.name);
    if (item.isDirectory()) {
      results.push(...collectFilesRecursive(rootDir, fullPath));
    } else if (item.isFile()) {
      const rel = path.relative(rootDir, fullPath).replace(/\\/g, '/');
      const stat = fs.statSync(fullPath);
      const isExec = (stat.mode & 0o111) !== 0;
      results.push({
        name: rel,
        data: fs.readFileSync(fullPath),
        mode: isExec ? 0o100755 : 0o100644,
      });
    }
  }
  return results;
}

function writeFileWithMode(filePath: string, content: string | Buffer, mode: number = 0o644): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
  fs.chmodSync(filePath, mode);
}

function buildTarGz(stagingParent: string, folderName: string, outPath: string): void {
  execFileSync('tar', ['-czf', outPath, '-C', stagingParent, folderName], { stdio: 'inherit' });
}

function removeStaleArchives(version: string, keepFilenames: Set<string>): void {
  if (!fs.existsSync(DOWNLOADS_DIR)) return;
  const archiveRe = /^typelang-\d+\.\d+\.\d+.*-(?:linux|macos|windows)\.(?:tar\.gz|zip)$/;
  for (const entry of fs.readdirSync(DOWNLOADS_DIR)) {
    if (archiveRe.test(entry) && !keepFilenames.has(entry)) {
      fs.unlinkSync(path.join(DOWNLOADS_DIR, entry));
      console.log(`Removed stale archive: ${entry}`);
    }
  }
}

function main(): void {
  const version = syncVersions(ROOT_DIR);
  fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-compiler-pkg-'));
  try {
    console.log(`1/4 Bundling standalone TypeLang CLI (v${version}) with all dependencies inlined...`);
    const bundledCliPath = path.join(workDir, 'typelang.cjs');
    execFileSync(
      'npx',
      [
        'esbuild',
        'src/cli/index.ts',
        '--bundle',
        '--platform=node',
        '--target=node18',
        '--format=cjs',
        `--outfile=${bundledCliPath}`,
      ],
      { cwd: ROOT_DIR, stdio: 'inherit' }
    );

    const cliBundleBytes = fs.readFileSync(bundledCliPath);
    const runtimeCBytes = fs.readFileSync(path.join(RUNTIME_DIR, 'tl_llvm_runtime.c'));
    const runtimeHBytes = fs.readFileSync(path.join(RUNTIME_DIR, 'tl_llvm_runtime.h'));
    const wasmRuntimeCBytes = fs.readFileSync(path.join(RUNTIME_DIR, 'tl_wasm_freestanding.c'));
    const selfhostFiles = fs.existsSync(SELFHOST_DIR)
      ? fs.readdirSync(SELFHOST_DIR).filter(f => f.endsWith('.tl')).sort()
      : [];

    const stageRoot = path.join(workDir, 'stage');
    fs.mkdirSync(stageRoot, { recursive: true });

    const targets: Array<{
      id: CompilerPlatformId;
      label: string;
      format: 'tar.gz' | 'zip';
    }> = [
      { id: 'macos', label: 'macOS', format: 'tar.gz' },
      { id: 'linux', label: 'Linux', format: 'tar.gz' },
      { id: 'windows', label: 'Windows', format: 'zip' },
    ];

    const platforms = {} as Record<CompilerPlatformId, CompilerPlatformBundle>;
    const keepFilenames = new Set<string>();

    console.log('2/4 Staging and archiving OS bundles (macOS, Linux, Windows)...');
    for (const target of targets) {
      const folderName = `typelang-${version}-${target.id}`;
      const filename = `${folderName}.${target.format}`;
      keepFilenames.add(filename);

      const bundleDir = path.join(stageRoot, folderName);
      writeFileWithMode(path.join(bundleDir, 'lib', 'typelang.cjs'), cliBundleBytes, 0o644);
      writeFileWithMode(path.join(bundleDir, 'runtime', 'tl_llvm_runtime.c'), runtimeCBytes, 0o644);
      writeFileWithMode(path.join(bundleDir, 'runtime', 'tl_llvm_runtime.h'), runtimeHBytes, 0o644);
      writeFileWithMode(path.join(bundleDir, 'runtime', 'tl_wasm_freestanding.c'), wasmRuntimeCBytes, 0o644);
      for (const shFile of selfhostFiles) {
        writeFileWithMode(
          path.join(bundleDir, 'selfhost', shFile),
          fs.readFileSync(path.join(SELFHOST_DIR, shFile)),
          0o644
        );
      }
      writeFileWithMode(path.join(bundleDir, 'README.md'), makeReadme(version, target.label), 0o644);

      if (target.id === 'windows') {
        const winLauncher = makeWindowsLauncher();
        writeFileWithMode(path.join(bundleDir, 'bin', 'typelang.cmd'), winLauncher, 0o644);
        writeFileWithMode(path.join(bundleDir, 'bin', 'tlc.cmd'), winLauncher, 0o644);
        writeFileWithMode(path.join(bundleDir, 'install.ps1'), makeWindowsInstallScript(version), 0o644);
      } else {
        const posixLauncher = makePosixLauncher();
        writeFileWithMode(path.join(bundleDir, 'bin', 'typelang'), posixLauncher, 0o755);
        writeFileWithMode(path.join(bundleDir, 'bin', 'tlc'), posixLauncher, 0o755);
        writeFileWithMode(path.join(bundleDir, 'install.sh'), makePosixInstallScript(version), 0o755);
      }

      const outPath = path.join(DOWNLOADS_DIR, filename);
      if (target.format === 'tar.gz') {
        buildTarGz(stageRoot, folderName, outPath);
      } else {
        const entries = collectFilesRecursive(bundleDir).map(entry => ({
          ...entry,
          name: `${folderName}/${entry.name}`,
        }));
        fs.writeFileSync(outPath, buildZipBuffer(entries));
      }

      const archiveBytes = fs.readFileSync(outPath);
      const sha256 = crypto.createHash('sha256').update(archiveBytes).digest('hex');

      platforms[target.id] = {
        id: target.id,
        label: target.label,
        format: target.format,
        filename,
        downloadUrl: `https://github.com/Duroktar/TypelangHome/releases/download/v${version}/${filename}`,
        sizeBytes: archiveBytes.length,
        sha256,
        installCommand:
          target.id === 'windows'
            ? `Expand-Archive .\\${filename} -DestinationPath . && .\\${folderName}\\install.ps1`
            : `tar -xzf ${filename} && sh ./${folderName}/install.sh`,
        checksumCommand:
          target.id === 'macos'
            ? `shasum -a 256 ${filename}`
            : target.id === 'linux'
              ? `sha256sum ${filename}`
              : `Get-FileHash .\\${filename} -Algorithm SHA256`,
        extractHint:
          target.id === 'windows'
            ? `Installs to %LOCALAPPDATA%\\TypeLang and adds bin\\ to your user PATH.`
            : `Installs to ~/.local/share/typelang and links launchers into ~/.local/bin.`,
        launcherNote:
          target.id === 'windows'
            ? `Includes typelang.cmd, tlc.cmd, and install.ps1`
            : `Includes executable typelang, tlc, and install.sh`,
      };

      console.log(`  Built ${filename} (${(archiveBytes.length / 1024).toFixed(1)} KB)`);
    }

    console.log('3/4 Cleaning stale compiler archives...');
    removeStaleArchives(version, keepFilenames);

    console.log('4/4 Writing public/downloads/compiler-manifest.json...');
    const manifest: CompilerReleaseManifest = {
      name: 'typelang-compiler',
      displayName: 'TypeLang Compiler CLI',
      version,
      license: 'MIT',
      nodeEngine: 'Node.js 18+',
      optionalNativeToolchain: 'clang 15+ (for --target native, wasm-wasi, wasm-js) or gcc (for --backend c)',
      builtAt: new Date().toISOString(),
      includedFiles: [
        { path: 'lib/typelang.cjs', description: 'Standalone compiler CLI (all npm deps inlined)' },
        { path: 'runtime/tl_llvm_runtime.{c,h}', description: 'Native C11, LLVM opaque-ptr & WASI runtime' },
        { path: 'runtime/tl_wasm_freestanding.c', description: 'Freestanding WebAssembly (wasm-js) runtime' },
        { path: 'selfhost/pass*.tl', description: 'Staged self-hosted compiler source passes (0–7)' },
        { path: 'bin/typelang, bin/tlc', description: 'OS launcher scripts (.cmd on Windows)' },
        { path: 'install.sh / install.ps1', description: 'User-directory installer and PATH setup' },
        { path: 'README.md', description: 'Quick-start guide and prerequisites' },
      ],
      platforms,
    };

    fs.writeFileSync(MANIFEST_OUT_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    console.log(`\nManifest: ${path.relative(ROOT_DIR, MANIFEST_OUT_PATH)}`);
    for (const id of ['macos', 'linux', 'windows'] as CompilerPlatformId[]) {
      console.log(`  ${id.padEnd(7)} SHA-256: ${platforms[id].sha256}`);
    }

    buildNativeCompilerArtifacts(version, workDir);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

function findClang(): string | null {
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', 'clang'),
    '/usr/bin/clang',
    '/usr/local/bin/clang',
    'clang',
  ];
  for (const c of candidates) {
    try {
      execFileSync(c, ['--version'], { stdio: 'pipe', timeout: 3000 });
      return c;
    } catch {
      // keep searching
    }
  }
  return null;
}

function buildNativeCompilerArtifacts(version: string, workDir: string): void {
  const clangPath = findClang();
  const sourceEntry = path.join(SELFHOST_DIR, 'pass7_bootstrap.tl');
  if (!clangPath || !fs.existsSync(sourceEntry)) {
    console.log('Skipping native self-hosted binary build (clang or selfhost/pass7_bootstrap.tl missing).');
    return;
  }

  console.log('\n5/5 Compiling native self-hosted TypeLang compiler artifacts (pass7_bootstrap.tl)...');
  let compilerVer = 'clang';
  try {
    compilerVer = execFileSync(clangPath, ['--version'], { encoding: 'utf8' }).split('\n')[0].trim();
  } catch {
    // ignore
  }

  // Remove stale typelang-native-* files
  for (const entry of fs.readdirSync(DOWNLOADS_DIR)) {
    if (entry.startsWith('typelang-native-')) {
      fs.unlinkSync(path.join(DOWNLOADS_DIR, entry));
    }
  }

  const cliEntry = path.join(ROOT_DIR, 'src', 'cli', 'index.ts');
  const nativeName = `typelang-native-${version}-linux-x64`;
  const wasiName = `typelang-native-${version}-wasm-wasi.wasm`;
  const jsWasmName = `typelang-native-${version}-wasm-js.wasm`;
  const jsLoaderName = `typelang-native-${version}-wasm-js.mjs`;

  const nativeOut = path.join(DOWNLOADS_DIR, nativeName);
  const wasiOut = path.join(DOWNLOADS_DIR, wasiName);
  const jsWasmOut = path.join(DOWNLOADS_DIR, jsWasmName);
  const jsLoaderOut = path.join(DOWNLOADS_DIR, jsLoaderName);

  const envWithClang = {
    ...process.env,
    PATH: `${path.dirname(clangPath)}${path.delimiter}${process.env.PATH || ''}`,
  };

  const buildOne = (target: string, outPath: string, passExplicitCc = true) => {
    const args = ['tsx', cliEntry, 'build', sourceEntry, '--target', target];
    if (passExplicitCc) {
      args.push('--cc', clangPath);
    }
    args.push('--no-cache', '-o', outPath);
    execFileSync('npx', args, { cwd: ROOT_DIR, env: envWithClang, stdio: 'inherit' });
  };

  buildOne('native', nativeOut, true);
  fs.chmodSync(nativeOut, 0o755);
  // Smoke-check Linux native binary using --version and real --check --json diagnostics mode
  const versionOut = execFileSync(nativeOut, ['--version'], {
    cwd: workDir,
    encoding: 'utf8',
  });
  if (!versionOut.includes('pass7')) {
    throw new Error(`Native Pass 7 version check failed: ${versionOut}`);
  }
  const sampleIn = path.join(workDir, 'sample.tl');
  fs.writeFileSync(sampleIn, 'let mut x: number = 19;\nx = x + 23;\nprintln(x);\n', 'utf8');
  const smokeOut = execFileSync(nativeOut, ['--check', '--json', sampleIn], {
    cwd: workDir,
    encoding: 'utf8',
  });
  if (!smokeOut.includes('"ok":true')) {
    throw new Error(`Native Pass 7 smoke check failed: ${smokeOut}`);
  }

  buildOne('wasm-wasi', wasiOut, false);
  buildOne('wasm-js', jsWasmOut, true);

  const shaOf = (p: string) => {
    const buf = fs.readFileSync(p);
    return {
      sizeBytes: buf.length,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    };
  };

  const nativeMeta = shaOf(nativeOut);
  const wasiMeta = shaOf(wasiOut);
  const jsMeta = shaOf(jsWasmOut);

  const manifest: NativeReleaseManifest = {
    name: 'typelang-native',
    displayName: 'TypeLang Native Compiler (Self-Hosted Pass 7)',
    version,
    sourceEntry: 'selfhost/pass7_bootstrap.tl',
    stage: 'Pass 7 (self-hosted bootstrap compiler, unboxed arrays, flat records & JSON diagnostics)',
    compiler: compilerVer,
    builtAt: new Date().toISOString(),
    buildFromSourceCommand: `typelang build selfhost/pass7_bootstrap.tl --target native -o ~/.local/bin/typelang-native`,
    artifacts: {
      'linux-x64': {
        id: 'linux-x64',
        label: 'Linux x64 Executable',
        targetTriple: 'x86_64-pc-linux-gnu',
        filename: nativeName,
        downloadUrl: `https://github.com/Duroktar/TypelangHome/releases/download/v${version}/${nativeName}`,
        sizeBytes: nativeMeta.sizeBytes,
        sha256: nativeMeta.sha256,
        runCommand: `chmod +x ${nativeName} && mv ${nativeName} ~/.local/bin/typelang-native`,
        checksumCommand: `sha256sum ${nativeName}`,
        notes: 'Native ELF binary compiled from TypeLang via Clang opaque-ptr LLVM IR.',
      },
      'wasm-wasi': {
        id: 'wasm-wasi',
        label: 'WASI WebAssembly Module',
        targetTriple: 'wasm32-wasip1',
        filename: wasiName,
        downloadUrl: `https://github.com/Duroktar/TypelangHome/releases/download/v${version}/${wasiName}`,
        sizeBytes: wasiMeta.sizeBytes,
        sha256: wasiMeta.sha256,
        runCommand: `wasmtime run ${wasiName}`,
        checksumCommand: `sha256sum ${wasiName}`,
        notes: 'Cross-platform WASI preview1 binary runnable in wasmtime, wasmer, or Node WASI.',
      },
      'wasm-js': {
        id: 'wasm-js',
        label: 'Freestanding WASM (Browser/Node)',
        targetTriple: 'wasm32-unknown-unknown',
        filename: jsWasmName,
        downloadUrl: `https://github.com/Duroktar/TypelangHome/releases/download/v${version}/${jsWasmName}`,
        loaderFilename: jsLoaderName,
        loaderUrl: `https://github.com/Duroktar/TypelangHome/releases/download/v${version}/${jsLoaderName}`,
        sizeBytes: jsMeta.sizeBytes,
        sha256: jsMeta.sha256,
        runCommand: `node -e "import('./${jsLoaderName}').then(m => m.runMain(require('fs').readFileSync('./${jsWasmName}')))"`,
        checksumCommand: `sha256sum ${jsWasmName}`,
        notes: 'Zero-WASI freestanding module with companion ES module host loader (.mjs).',
      },
    },
  };

  if (!fs.existsSync(jsLoaderOut)) {
    throw new Error(`Expected companion loader ${jsLoaderOut} was not generated.`);
  }

  fs.writeFileSync(NATIVE_MANIFEST_OUT_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`  Built ${nativeName} (${(nativeMeta.sizeBytes / 1024).toFixed(1)} KB)`);
  console.log(`  Built ${wasiName} (${(wasiMeta.sizeBytes / 1024).toFixed(1)} KB)`);
  console.log(`  Built ${jsWasmName} (${(jsMeta.sizeBytes / 1024).toFixed(1)} KB) + ${jsLoaderName}`);
  console.log(`Native manifest: ${path.relative(ROOT_DIR, NATIVE_MANIFEST_OUT_PATH)}`);
}

main();
