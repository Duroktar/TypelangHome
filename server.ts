// ============================================================================
// TypeLang Full-Stack Server (Express + Vite Dev Middleware + Hardened Git Proxy)
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import express, { type Request, type Response } from 'express';
import {
  parseGitDependencySpec,
  findManifestInHost,
  validateSafeSubdir,
  computeFilesTreeSha256,
  type DependencySpec,
  type ManifestFileSystem,
} from './src/lang/manifest.ts';

function createNodeManifestHost(): ManifestFileSystem {
  return {
    readFile(targetPath: string): string | null {
      try {
        return fs.readFileSync(targetPath, 'utf8');
      } catch {
        return null;
      }
    },
    fileExists(targetPath: string): boolean {
      try {
        return fs.existsSync(targetPath) && fs.statSync(targetPath).isFile();
      } catch {
        return false;
      }
    },
    resolvePath(basePath: string, relativePath: string): string {
      return path.resolve(basePath, relativePath);
    },
    dirname(targetPath: string): string {
      return path.dirname(targetPath);
    },
  };
}

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.PORT) || 3000;
const MAX_CLONE_FILES = 120;
const MAX_TOTAL_BYTES = 1024 * 1024; // 1 MB text budget per resolved repo
const GIT_TIMEOUT_MS = 15000;

export interface ResolvedPackagePayload {
  canonical: string;
  url: string;
  requestedRef?: string;
  commit: string;
  subdir?: string;
  integrity: string;
  files: Record<string, string>;
  dependencies?: Record<string, string>;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = ip.toLowerCase();
  if (cleaned.startsWith('::ffff:')) {
    return isPrivateOrReservedIp(cleaned.slice(7));
  }
  const family = net.isIP(cleaned);
  if (family === 4) {
    const parts = cleaned.split('.').map(Number);
    if (parts.length !== 4 || parts.some(n => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 169 && b === 254) return true; // Link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0) return true;
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }
  if (family === 6) {
    if (cleaned === '::' || cleaned === '::1') return true;
    if (cleaned.startsWith('fc') || cleaned.startsWith('fd')) return true; // ULA fc00::/7
    if (/^fe[89ab]/i.test(cleaned)) return true; // Link-local fe80::/10
    if (cleaned.startsWith('ff')) return true; // Multicast
    return false;
  }
  return true;
}

function assertSpecSchemeAndCredentials(rawSpec: DependencySpec): void {
  const rawGit = (typeof rawSpec === 'string' ? rawSpec : rawSpec.git).trim();
  if (!rawGit) {
    throw new Error('Invalid empty Git dependency specifier.');
  }
  if (rawGit.startsWith('-')) {
    throw new Error(`Rejected unsafe Git specifier '${rawGit}'.`);
  }
  if (/[\x00-\x1f\x7f\s]/.test(rawGit)) {
    throw new Error(`Rejected invalid control/whitespace characters in Git URL.`);
  }

  if (/^git@/i.test(rawGit)) {
    throw new Error('Only public https:// Git URLs or host shorthand (e.g. github.com/org/repo or gist.github.com/user/id) are permitted by the browser fetch proxy.');
  }

  const schemeMatch = rawGit.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme !== 'https') {
      throw new Error(`Only public https:// Git URLs are permitted by the browser fetch proxy (got '${scheme}:').`);
    }
    const baseWithoutFragmentOrRef = rawGit.split('#')[0];
    let u: URL;
    try {
      u = new URL(baseWithoutFragmentOrRef);
    } catch {
      throw new Error(`Invalid repository URL: '${rawGit}'.`);
    }
    if (u.username || u.password) {
      throw new Error('Embedded credentials in Git URLs are not permitted.');
    }
  }
}

async function assertSafeRemoteHttpsUrl(rawUrl: string): Promise<URL> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid repository URL: '${rawUrl}'.`);
  }

  if (parsedUrl.protocol !== 'https:') {
    throw new Error(`Only public https:// Git URLs are permitted by the browser fetch proxy (got '${parsedUrl.protocol}').`);
  }

  if (parsedUrl.username || parsedUrl.password) {
    throw new Error('Embedded credentials in Git URLs are not permitted.');
  }

  const host = parsedUrl.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    throw new Error(`Rejected restricted host '${host}'.`);
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error(`Rejected private or loopback IP address '${host}'.`);
    }
    return parsedUrl;
  }

  let records: Array<{ address: string }>;
  try {
    records = await dns.lookup(host, { all: true });
  } catch {
    throw new Error(`Could not resolve remote host '${host}'.`);
  }

  if (!records || records.length === 0) {
    throw new Error(`No DNS records found for host '${host}'.`);
  }

  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error(`Rejected private network resolution for '${host}'.`);
    }
  }

  return parsedUrl;
}

async function runSafeGit(args: string[], cwd?: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      [
        '--no-pager',
        '-c',
        'protocol.file.allow=never',
        '-c',
        'protocol.ext.allow=never',
        '-c',
        'core.symlinks=false',
        '-c',
        'submodule.recurse=false',
        ...args,
      ],
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 2 * 1024 * 1024,
        env: {
          PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
          GIT_TERMINAL_PROMPT: '0',
          GIT_CONFIG_NOSYSTEM: '1',
        },
      }
    );
    return stdout.trim();
  } catch (err: unknown) {
    const errObj = err as { stderr?: unknown; message?: unknown } | null;
    const stderr = String(errObj?.stderr ?? errObj?.message ?? '').trim();
    if (/could not read Username|unable to read askpass|Authentication failed|could not read Password/i.test(stderr)) {
      throw new Error(
        'Repository not found or requires authentication. The browser proxy only supports public GitHub repositories and GitHub Gists.'
      );
    }
    if (/Repository not found|not found/i.test(stderr)) {
      throw new Error(
        'Remote Git repository or Gist was not found. Verify the URL is correct and publicly accessible.'
      );
    }
    throw new Error(stderr || `git ${args[0]} failed`);
  }
}

function collectCleanTextTree(rootDir: string): Record<string, string> {
  const files: Record<string, string> = {};
  let totalFiles = 0;
  let totalBytes = 0;

  const walk = (dir: string, relPrefix: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.typelang-integrity') {
        continue;
      }
      if (entry.isSymbolicLink()) continue;
      const abs = path.join(dir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(abs, rel);
      } else if (entry.isFile()) {
        totalFiles++;
        if (totalFiles > MAX_CLONE_FILES) {
          throw new Error(`Repository exceeds maximum supported file limit (${MAX_CLONE_FILES}).`);
        }
        const buf = fs.readFileSync(abs);
        totalBytes += buf.byteLength;
        if (totalBytes > MAX_TOTAL_BYTES) {
          throw new Error(`Repository exceeds maximum supported size limit (${Math.round(MAX_TOTAL_BYTES / 1024)} KB).`);
        }
        files[rel] = buf.toString('utf8');
      }
    }
  };

  walk(rootDir, '');
  return files;
}

function copyTreeWithoutSymlinks(srcDir: string, dstDir: string): void {
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.typelang-integrity') continue;
    if (entry.isSymbolicLink()) continue;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTreeWithoutSymlinks(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

async function resolveGitSpecToPackages(
  rootSpec: DependencySpec,
  visited = new Map<string, ResolvedPackagePayload>(),
  depth = 0
): Promise<ResolvedPackagePayload[]> {
  if (depth > 4) {
    throw new Error('Transitive dependency depth exceeded maximum limit (4).');
  }

  assertSpecSchemeAndCredentials(rootSpec);
  const parsed = parseGitDependencySpec(rootSpec);
  if (visited.has(parsed.canonicalKey)) {
    return [];
  }

  if (!parsed.cloneUrl.toLowerCase().startsWith('https://')) {
    throw new Error(`Only public https:// Git URLs are permitted by the browser fetch proxy.`);
  }
  const normalizedHttpsUrl = parsed.cloneUrl;

  await assertSafeRemoteHttpsUrl(normalizedHttpsUrl);

  const requestedRefVal = parsed.requestedRef?.value?.trim();
  if (requestedRefVal && requestedRefVal.startsWith('-')) {
    throw new Error(`Rejected unsafe Git ref '${requestedRefVal}'.`);
  }

  // Probe target commit via ls-remote
  let commitSha: string | null = null;
  const refKind = parsed.requestedRef?.kind;

  if (requestedRefVal && (refKind === 'rev' || refKind === 'auto') && /^[0-9a-f]{40}$/i.test(requestedRefVal)) {
    commitSha = requestedRefVal.toLowerCase();
  } else if (requestedRefVal) {
    if (refKind === 'tag' || refKind === 'auto') {
      const out = await runSafeGit(['ls-remote', '--tags', '--refs', '--', normalizedHttpsUrl, requestedRefVal]);
      const sha = out.split(/\s+/)[0];
      if (sha) commitSha = sha.toLowerCase();
    }
    if (!commitSha && (refKind === 'branch' || refKind === 'auto')) {
      const out = await runSafeGit(['ls-remote', '--heads', '--', normalizedHttpsUrl, requestedRefVal]);
      const sha = out.split(/\s+/)[0];
      if (sha) commitSha = sha.toLowerCase();
    }
    if (!commitSha && refKind === 'auto') {
      const out = await runSafeGit(['ls-remote', '--', normalizedHttpsUrl, requestedRefVal]);
      const sha = out.split(/\s+/)[0];
      if (sha) commitSha = sha.toLowerCase();
    }
  }

  if (!commitSha && (!requestedRefVal || refKind !== 'rev')) {
    const headOut = await runSafeGit(['ls-remote', '--', normalizedHttpsUrl, 'HEAD']);
    commitSha = headOut.split(/\s+/)[0]?.toLowerCase() || null;
    if (!commitSha) {
      const headsOut = await runSafeGit(['ls-remote', '--heads', '--', normalizedHttpsUrl]);
      commitSha = headsOut.split(/\s+/)[0]?.toLowerCase() || null;
    }
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-proxy-'));
  const cloneDir = path.join(tmpRoot, 'repo');
  const exportDir = path.join(tmpRoot, 'clean');

  try {
    const isShortRev = Boolean(requestedRefVal && refKind === 'rev' && !/^[0-9a-f]{40}$/i.test(requestedRefVal));
    const canShallowBranchOrHead = !isShortRev && (!commitSha || refKind === 'branch' || refKind === 'tag' || !requestedRefVal);

    if (canShallowBranchOrHead && requestedRefVal && refKind !== 'rev') {
      await runSafeGit(['clone', '--quiet', '--depth', '1', '--branch', requestedRefVal, '--', normalizedHttpsUrl, cloneDir]);
    } else if (canShallowBranchOrHead && !requestedRefVal) {
      await runSafeGit(['clone', '--quiet', '--depth', '1', '--', normalizedHttpsUrl, cloneDir]);
    } else {
      await runSafeGit(['clone', '--quiet', '--', normalizedHttpsUrl, cloneDir]);
      const checkoutTarget = isShortRev ? requestedRefVal! : (commitSha || 'HEAD');
      if (checkoutTarget.startsWith('-')) {
        throw new Error(`Rejected unsafe revision '${checkoutTarget}'.`);
      }
      await runSafeGit(['-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--force', checkoutTarget], cloneDir);
    }

    const actualCommit = (await runSafeGit(['rev-parse', 'HEAD'], cloneDir)).toLowerCase();
    copyTreeWithoutSymlinks(cloneDir, exportDir);

    const files = collectCleanTextTree(exportDir);
    const integrity = computeFilesTreeSha256(files);

    // Discover nested dependencies cleanly from manifest if present
    let nestedDeps: Record<string, DependencySpec> | undefined;
    const transitiveMap: Record<string, string> = {};
    try {
      const subRoot = parsed.subdir
        ? path.resolve(exportDir, validateSafeSubdir(parsed.subdir))
        : exportDir;
      if (subRoot === exportDir || subRoot.startsWith(exportDir + path.sep)) {
        const nestedRes = findManifestInHost(createNodeManifestHost(), subRoot);
        if (nestedRes?.manifest.dependencies) {
          nestedDeps = nestedRes.manifest.dependencies;
          for (const [alias, depSpec] of Object.entries(nestedDeps)) {
            transitiveMap[alias] = parseGitDependencySpec(depSpec).canonicalKey;
          }
        }
      }
    } catch {
      // Ignore non-manifest repositories cleanly
    }

    const payload: ResolvedPackagePayload = {
      canonical: parsed.canonicalKey,
      url: normalizedHttpsUrl,
      requestedRef: requestedRefVal,
      commit: actualCommit,
      subdir: parsed.subdir,
      integrity,
      files,
      dependencies: Object.keys(transitiveMap).length > 0 ? transitiveMap : undefined,
    };

    visited.set(parsed.canonicalKey, payload);
    const results: ResolvedPackagePayload[] = [payload];

    if (nestedDeps) {
      for (const depSpec of Object.values(nestedDeps)) {
        const nestedResults = await resolveGitSpecToPackages(depSpec, visited, depth + 1);
        results.push(...nestedResults);
      }
    }

    return results;
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

export async function createAppServer() {
  const app = express();
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', service: 'typelang-proxy' });
  });

  app.post('/api/packages/resolve', async (req: Request, res: Response) => {
    try {
      const body = req.body;
      if (!body || typeof body !== 'object') {
        res.status(400).json({ error: 'Request body must be a JSON object.' });
        return;
      }

      const rawSpec = body.spec;
      if (typeof rawSpec === 'string') {
        if (!rawSpec.trim() || rawSpec.length > 512) {
          res.status(400).json({ error: 'Package specifier must be a non-empty string under 512 characters.' });
          return;
        }
      } else if (rawSpec && typeof rawSpec === 'object' && typeof rawSpec.git === 'string') {
        if (!rawSpec.git.trim() || rawSpec.git.length > 512) {
          res.status(400).json({ error: 'Dependency object must include a valid git URL string.' });
          return;
        }
      } else {
        res.status(400).json({ error: 'Missing valid "spec" parameter (Git repo URL or GitHub Gist).' });
        return;
      }

      assertSpecSchemeAndCredentials(rawSpec as DependencySpec);
      const parsedRoot = parseGitDependencySpec(rawSpec as DependencySpec);
      const packages = await resolveGitSpecToPackages(rawSpec as DependencySpec);
      res.json({
        rootCanonical: parsedRoot.canonicalKey,
        defaultAlias: parsedRoot.defaultAlias,
        packages,
      });
    } catch (err: any) {
      const message = err?.message || 'Failed to resolve remote Git repository.';
      const status = /Rejected|Invalid|Only public|not permitted|Unsafe|Unsupported|cannot be empty/i.test(message)
        ? 400
        : /not found|requires authentication/i.test(message)
          ? 404
          : 502;
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/packages/check-outdated', async (req: Request, res: Response) => {
    try {
      const body = req.body;
      if (!body || typeof body !== 'object' || !Array.isArray(body.specs)) {
        res.status(400).json({ error: 'Request body must include a "specs" array.' });
        return;
      }
      if (body.specs.length > 32) {
        res.status(400).json({ error: 'Too many dependencies in one check (max 32).' });
        return;
      }

      const results: Array<{
        alias?: string;
        canonical?: string;
        requestedRef?: string;
        latestCommit?: string;
        error?: string;
      }> = [];

      for (const item of body.specs) {
        const alias = typeof item?.alias === 'string' ? item.alias : undefined;
        const rawSpec = item?.spec;
        if (!rawSpec || (typeof rawSpec !== 'string' && (typeof rawSpec !== 'object' || typeof rawSpec.git !== 'string'))) {
          results.push({ alias, error: 'Invalid dependency spec.' });
          continue;
        }
        try {
          assertSpecSchemeAndCredentials(rawSpec as DependencySpec);
          const parsed = parseGitDependencySpec(rawSpec as DependencySpec);
          if (!parsed.cloneUrl.toLowerCase().startsWith('https://')) {
            throw new Error('Only public https:// Git URLs are permitted by the browser fetch proxy.');
          }
          await assertSafeRemoteHttpsUrl(parsed.cloneUrl);

          const requestedRefVal = parsed.requestedRef?.value?.trim();
          if (requestedRefVal && requestedRefVal.startsWith('-')) {
            throw new Error(`Rejected unsafe Git ref '${requestedRefVal}'.`);
          }

          let latestCommit: string | null = null;
          const refKind = parsed.requestedRef?.kind;
          if (requestedRefVal && (refKind === 'rev' || refKind === 'auto') && /^[0-9a-f]{40}$/i.test(requestedRefVal)) {
            latestCommit = requestedRefVal.toLowerCase();
          } else if (requestedRefVal) {
            if (refKind === 'tag' || refKind === 'auto') {
              const out = await runSafeGit(['ls-remote', '--tags', '--refs', '--', parsed.cloneUrl, requestedRefVal]);
              latestCommit = out.split(/\s+/)[0]?.toLowerCase() || null;
            }
            if (!latestCommit && (refKind === 'branch' || refKind === 'auto')) {
              const out = await runSafeGit(['ls-remote', '--heads', '--', parsed.cloneUrl, requestedRefVal]);
              latestCommit = out.split(/\s+/)[0]?.toLowerCase() || null;
            }
            if (!latestCommit && refKind === 'auto') {
              const out = await runSafeGit(['ls-remote', '--', parsed.cloneUrl, requestedRefVal]);
              latestCommit = out.split(/\s+/)[0]?.toLowerCase() || null;
            }
          }
          if (!latestCommit && (!requestedRefVal || refKind !== 'rev')) {
            const headOut = await runSafeGit(['ls-remote', '--', parsed.cloneUrl, 'HEAD']);
            latestCommit = headOut.split(/\s+/)[0]?.toLowerCase() || null;
            if (!latestCommit) {
              const headsOut = await runSafeGit(['ls-remote', '--heads', '--', parsed.cloneUrl]);
              latestCommit = headsOut.split(/\s+/)[0]?.toLowerCase() || null;
            }
          }

          if (!latestCommit) {
            throw new Error(`Could not resolve remote commit for '${parsed.canonicalKey}'.`);
          }

          results.push({
            alias,
            canonical: parsed.canonicalKey,
            requestedRef: requestedRefVal,
            latestCommit,
          });
        } catch (itemErr: any) {
          const message = itemErr?.message || 'Failed to check remote commit.';
          // Reject unsafe schemes immediately with 400 when caller passes explicit unsafe spec
          if (/Rejected|Only public|not permitted|Unsafe/i.test(message)) {
            res.status(400).json({ error: message });
            return;
          }
          results.push({ alias, error: message });
        }
      }

      res.json({ results });
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Failed to check outdated packages.' });
    }
  });

  // Serve downloadable release artifacts (.vsix + extension-manifest.json) before SPA fallback
  const publicDownloadsDir = path.resolve(process.cwd(), 'public', 'downloads');
  const distDownloadsDir = path.resolve(process.cwd(), 'dist', 'downloads');
  const getDownloadsDir = () => (fs.existsSync(publicDownloadsDir) ? publicDownloadsDir : distDownloadsDir);

  app.get('/api/extension/vsix', (req: Request, res: Response) => {
    try {
      const dir = getDownloadsDir();
      const manifestPath = path.join(dir, 'extension-manifest.json');
      if (!fs.existsSync(manifestPath)) {
        res.status(404).json({ error: 'Extension release manifest not found.' });
        return;
      }
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const rawFilename = path.basename(String(manifest.filename || ''));
      if (!rawFilename.endsWith('.vsix')) {
        res.status(400).json({ error: 'Invalid .vsix filename in release manifest.' });
        return;
      }
      const vsixPath = path.join(dir, rawFilename);
      if (!fs.existsSync(vsixPath)) {
        res.status(404).json({ error: `Release archive ${rawFilename} not found.` });
        return;
      }
      const bytes = fs.readFileSync(vsixPath);
      res.setHeader('Cache-Control', 'no-store');

      if (req.query.encoding === 'base64') {
        res.json({
          filename: rawFilename,
          version: manifest.version,
          sizeBytes: bytes.length,
          sha256: manifest.sha256,
          base64: bytes.toString('base64'),
        });
        return;
      }

      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', String(bytes.length));
      res.send(bytes);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to read .vsix package.' });
    }
  });

  const ALLOWED_NATIVE_IDS = new Set(['linux-x64', 'wasm-wasi', 'wasm-js', 'wasm-js-loader']);

  app.get('/api/compiler/native/:id', (req: Request, res: Response) => {
    const artifactId = String(req.params.id || '').toLowerCase();
    if (!ALLOWED_NATIVE_IDS.has(artifactId)) {
      res.status(400).json({ error: 'Unsupported native artifact id.' });
      return;
    }
    try {
      const dir = getDownloadsDir();
      const manifestPath = path.join(dir, 'native-manifest.json');
      if (!fs.existsSync(manifestPath)) {
        res.status(404).json({ error: 'Native compiler release manifest not found.' });
        return;
      }
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const entry =
        artifactId === 'wasm-js-loader'
          ? manifest?.artifacts?.['wasm-js']
          : manifest?.artifacts?.[artifactId];
      const rawFilename = path.basename(
        String(artifactId === 'wasm-js-loader' ? entry?.loaderFilename || '' : entry?.filename || '')
      );
      if (!rawFilename) {
        res.status(404).json({ error: `Native artifact '${artifactId}' not found.` });
        return;
      }
      const resolvedDir = path.resolve(dir);
      const artifactPath = path.resolve(resolvedDir, rawFilename);
      if (!artifactPath.startsWith(resolvedDir + path.sep) || !fs.existsSync(artifactPath)) {
        res.status(404).json({ error: `Native artifact ${rawFilename} not found.` });
        return;
      }
      const bytes = fs.readFileSync(artifactPath);
      res.setHeader('Cache-Control', 'no-store');
      if (req.query.encoding === 'base64') {
        res.json({
          id: artifactId,
          filename: rawFilename,
          version: manifest.version,
          sizeBytes: bytes.length,
          sha256: artifactId === 'wasm-js-loader' ? undefined : entry?.sha256,
          base64: bytes.toString('base64'),
        });
        return;
      }
      const contentType = rawFilename.endsWith('.wasm')
        ? 'application/wasm'
        : rawFilename.endsWith('.mjs')
          ? 'text/javascript; charset=utf-8'
          : 'application/octet-stream';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${rawFilename}"`);
      res.setHeader('Content-Length', String(bytes.length));
      res.send(bytes);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to read native compiler artifact.' });
    }
  });

  const ALLOWED_COMPILER_OS = new Set(['linux', 'macos', 'windows']);

  app.get('/api/compiler/:os', (req: Request, res: Response) => {
    const osId = String(req.params.os || '').toLowerCase();
    if (!ALLOWED_COMPILER_OS.has(osId)) {
      res.status(400).json({ error: 'Unsupported platform. Expected linux, macos, or windows.' });
      return;
    }

    try {
      const dir = getDownloadsDir();
      const manifestPath = path.join(dir, 'compiler-manifest.json');
      if (!fs.existsSync(manifestPath)) {
        res.status(404).json({ error: 'Compiler release manifest not found.' });
        return;
      }
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const entry = manifest?.platforms?.[osId];
      if (!entry || typeof entry.filename !== 'string') {
        res.status(404).json({ error: `No compiler bundle found for platform '${osId}'.` });
        return;
      }

      const expectedExt = osId === 'windows' ? '.zip' : '.tar.gz';
      const rawFilename = path.basename(entry.filename);
      if (!rawFilename.endsWith(expectedExt)) {
        res.status(400).json({ error: 'Invalid compiler archive filename in release manifest.' });
        return;
      }

      const resolvedDir = path.resolve(dir);
      const archivePath = path.resolve(resolvedDir, rawFilename);
      if (!archivePath.startsWith(resolvedDir + path.sep)) {
        res.status(400).json({ error: 'Invalid compiler archive path.' });
        return;
      }
      if (!fs.existsSync(archivePath)) {
        res.status(404).json({ error: `Release archive ${rawFilename} not found.` });
        return;
      }

      const bytes = fs.readFileSync(archivePath);
      res.setHeader('Cache-Control', 'no-store');

      if (req.query.encoding === 'base64') {
        res.json({
          platform: osId,
          filename: rawFilename,
          version: manifest.version,
          sizeBytes: bytes.length,
          sha256: entry.sha256,
          base64: bytes.toString('base64'),
        });
        return;
      }

      res.setHeader('Content-Type', expectedExt === '.zip' ? 'application/zip' : 'application/gzip');
      res.setHeader('Content-Disposition', `attachment; filename="${rawFilename}"`);
      res.setHeader('Content-Length', String(bytes.length));
      res.send(bytes);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to read compiler bundle.' });
    }
  });

  const staticDownloadsOptions = {
    fallthrough: false,
    setHeaders: (res: Response, filePath: string) => {
      if (filePath.endsWith('.vsix')) {
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${path.basename(filePath)}"`
        );
      } else if (filePath.endsWith('.tar.gz')) {
        res.setHeader('Content-Type', 'application/gzip');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${path.basename(filePath)}"`
        );
      } else if (filePath.endsWith('.zip')) {
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${path.basename(filePath)}"`
        );
      } else if (filePath.endsWith('.wasm')) {
        res.setHeader('Content-Type', 'application/wasm');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${path.basename(filePath)}"`
        );
      } else if (filePath.endsWith('.mjs')) {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${path.basename(filePath)}"`
        );
      } else if (path.basename(filePath).startsWith('typelang-native-')) {
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${path.basename(filePath)}"`
        );
      } else if (filePath.endsWith('.json')) {
        res.setHeader('Cache-Control', 'no-store');
      }
    },
  };
  app.use('/downloads', (req: Request, res: Response, next) => {
    const dir = getDownloadsDir();
    express.static(dir, staticDownloadsOptions)(req, res, (err?: any) => {
      if (err) {
        res.status(err.status === 404 ? 404 : 500).json({ error: 'Download artifact not found.' });
        return;
      }
      next();
    });
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return app;
}

const isMainEntry =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  (process.argv[1].endsWith('server.ts') || process.argv[1].endsWith('server.js'));

if (isMainEntry) {
  createAppServer()
    .then(app => {
      app.listen(PORT, '0.0.0.0', () => {
        console.log(`TypeLang server listening on http://0.0.0.0:${PORT}`);
      });
    })
    .catch(err => {
      console.error('Failed to start TypeLang server:', err);
      process.exit(1);
    });
}
