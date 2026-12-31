// ============================================================================
// TypeLang GitHub Releases Helper (browser-safe, zero Node imports)
// Resolves direct GitHub Release download URLs, sizes, and SHA-256 digests
// so the website never depends on a dedicated backend server for binaries.
// ============================================================================

export const GITHUB_REPO = 'Duroktar/TypelangHome';
export const GITHUB_RELEASES_URL = `https://github.com/${GITHUB_REPO}/releases`;
export const GITHUB_RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=10`;
export const GITHUB_RAW_DOWNLOADS_BASE = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/public/downloads`;

export interface GitHubReleaseAssetSummary {
  name: string;
  size: number;
  sha256: string | null;
  downloadUrl: string;
}

export interface GitHubReleaseSummary {
  tagName: string;
  version: string;
  prerelease: boolean;
  publishedAt: string;
  htmlUrl: string;
  assets: Record<string, GitHubReleaseAssetSummary>;
}

interface RawGitHubAsset {
  name?: string;
  size?: number;
  digest?: string | null;
  browser_download_url?: string;
}

interface RawGitHubRelease {
  tag_name?: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string;
  created_at?: string;
  html_url?: string;
  assets?: RawGitHubAsset[];
}

export function stripTagPrefix(tag: string): string {
  return tag.trim().replace(/^v/i, '');
}

export function stripSha256Prefix(digest?: string | null): string | null {
  if (!digest || typeof digest !== 'string') return null;
  const trimmed = digest.trim().toLowerCase();
  if (trimmed.startsWith('sha256:')) {
    const hex = trimmed.slice('sha256:'.length).trim();
    return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
  }
  return /^[0-9a-f]{64}$/.test(trimmed) ? trimmed : null;
}

export function getReleaseTagUrl(version: string): string {
  const clean = stripTagPrefix(version);
  return `${GITHUB_RELEASES_URL}/tag/v${clean}`;
}

export function getReleaseAssetUrl(filename: string, version: string): string {
  const clean = stripTagPrefix(version);
  return `${GITHUB_RELEASES_URL}/download/v${clean}/${encodeURIComponent(filename)}`;
}

let cachedReleasePromise: Promise<GitHubReleaseSummary | null> | null = null;

function mapGitHubRelease(raw: RawGitHubRelease): GitHubReleaseSummary | null {
  if (!raw?.tag_name || raw.draft) return null;
  const assets: Record<string, GitHubReleaseAssetSummary> = {};
  for (const a of raw.assets || []) {
    if (!a?.name || !a?.browser_download_url) continue;
    assets[a.name] = {
      name: a.name,
      size: typeof a.size === 'number' ? a.size : 0,
      sha256: stripSha256Prefix(a.digest),
      downloadUrl: a.browser_download_url,
    };
  }
  const version = stripTagPrefix(raw.tag_name);
  return {
    tagName: raw.tag_name,
    version,
    prerelease: Boolean(raw.prerelease),
    publishedAt: raw.published_at || raw.created_at || '',
    htmlUrl: raw.html_url || getReleaseTagUrl(version),
    assets,
  };
}

/**
 * Fetches the newest published GitHub release via CORS-enabled REST API.
 * Queries `/releases` instead of `/releases/latest` so prereleases (like
 * initial `v0.7.0` pre-release tags) resolve instead of returning 404.
 * Prefers the newest stable release when one exists.
 */
export function fetchLatestGitHubRelease(options?: {
  force?: boolean;
}): Promise<GitHubReleaseSummary | null> {
  if (cachedReleasePromise && !options?.force) {
    return cachedReleasePromise;
  }

  cachedReleasePromise = fetch(GITHUB_RELEASES_API_URL, {
    cache: 'no-store',
    headers: { Accept: 'application/vnd.github+json' },
  })
    .then(async res => {
      if (!res.ok) return null;
      const list = (await res.json()) as RawGitHubRelease[];
      if (!Array.isArray(list)) return null;
      const published = list.filter(item => item && !item.draft && item.tag_name);
      if (published.length === 0) return null;
      const chosen = published.find(item => !item.prerelease) || published[0];
      return mapGitHubRelease(chosen);
    })
    .catch(() => null);

  return cachedReleasePromise;
}

/**
 * Loads a release JSON manifest from the static site's `/downloads/` path,
 * falling back to `raw.githubusercontent.com` when the file isn't co-hosted.
 */
export async function fetchManifestWithFallback<T>(filename: string): Promise<T> {
  const baseUrl =
    (typeof import.meta !== 'undefined' &&
      (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.BASE_URL) ||
    '/';
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const candidates = [`${normalizedBase}downloads/${filename}`, `${GITHUB_RAW_DOWNLOADS_BASE}/${filename}`];
  let lastError: unknown = null;
  for (const url of candidates) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) {
        lastError = new Error(`HTTP ${res.status} from ${url}`);
        continue;
      }
      return (await res.json()) as T;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`Unable to load ${filename}`);
}

export function findReleaseAsset(
  release: GitHubReleaseSummary | null,
  exactName: string,
  pattern?: RegExp
): GitHubReleaseAssetSummary | null {
  if (!release) return null;
  if (release.assets[exactName]) return release.assets[exactName];
  if (pattern) {
    for (const [name, asset] of Object.entries(release.assets)) {
      if (pattern.test(name)) return asset;
    }
  }
  return null;
}

/**
 * Triggers a direct browser navigation download (no fetch/Blob) so GitHub's
 * cross-origin redirect to objects.githubusercontent.com works without CORS errors.
 */
export function triggerDirectDownload(url: string, filename?: string): void {
  if (typeof document === 'undefined') return;
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener noreferrer';
  if (filename) a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
