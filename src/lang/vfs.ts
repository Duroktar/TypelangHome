// ============================================================================
// VirtualSystemHost — Browser-Safe In-Memory Virtual Filesystem
// Implements SystemHost cleanly for Web IDE Workspaces, Global Git Cache,
// Bundler, Parity Verifier, and In-Browser CLI. Zero Node built-in imports.
// ============================================================================

import { SystemHost } from './workspace';
import { sha256Bytes, concatUint8Arrays } from './sha256';

const encoder = new TextEncoder();

export interface VirtualDirEntry {
  name: string;
  path: string;
  kind: 'file' | 'dir';
  size: number;
}

export function normalizeVirtualPath(p: string): string {
  const parts = (p || '/').replace(/\\/g, '/').split('/');
  const out: string[] = [];
  for (const seg of parts) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      out.pop();
    } else {
      out.push(seg);
    }
  }
  return '/' + out.join('/');
}

export class VirtualSystemHost implements SystemHost {
  private files = new Map<string, string>();
  private dirs = new Set<string>(['/']);
  private overlays = new Map<string, string>();
  private cacheDir: string | null;

  constructor(
    initialFiles: Record<string, string> = {},
    cacheDir: string | null = '/.typelang/cache/git'
  ) {
    this.cacheDir = cacheDir ? normalizeVirtualPath(cacheDir) : null;
    for (const [k, v] of Object.entries(initialFiles)) {
      this.writeFile(k, v);
    }
  }

  private ensureParentDirs(normFilePath: string): void {
    const parts = normFilePath.split('/').filter(Boolean);
    let cur = '';
    for (let i = 0; i < parts.length - 1; i++) {
      cur += '/' + parts[i];
      this.dirs.add(cur);
    }
  }

  public normalize(p: string): string {
    return normalizeVirtualPath(p);
  }

  public setOverlay(filePath: string, content: string): void {
    this.overlays.set(this.normalize(filePath), content);
  }

  public removeOverlay(filePath: string): void {
    this.overlays.delete(this.normalize(filePath));
  }

  public clearOverlays(): void {
    this.overlays.clear();
  }

  public writeFile(filePath: string, content: string): void {
    const norm = this.normalize(filePath);
    if (norm === '/') {
      throw new Error('Cannot overwrite virtual root directory "/".');
    }
    this.dirs.delete(norm);
    this.ensureParentDirs(norm);
    this.files.set(norm, content);
  }

  public mkdir(dirPath: string): void {
    const norm = this.normalize(dirPath);
    const parts = norm.split('/').filter(Boolean);
    let cur = '';
    for (const seg of parts) {
      cur += '/' + seg;
      this.dirs.add(cur);
    }
  }

  public deleteFile(targetPath: string, recursive = false): boolean {
    const norm = this.normalize(targetPath);
    if (this.files.has(norm)) {
      this.files.delete(norm);
      this.overlays.delete(norm);
      return true;
    }
    if (this.isDirectory(norm)) {
      const prefix = norm === '/' ? '/' : norm + '/';
      const childFiles = Array.from(this.files.keys()).filter(k => k.startsWith(prefix));
      const childDirs = Array.from(this.dirs).filter(d => d !== norm && d.startsWith(prefix));
      if ((childFiles.length > 0 || childDirs.length > 0) && !recursive) {
        throw new Error(`Directory '${norm}' is not empty.`);
      }
      for (const cf of childFiles) {
        this.files.delete(cf);
        this.overlays.delete(cf);
      }
      for (const cd of childDirs) {
        this.dirs.delete(cd);
      }
      if (norm !== '/') {
        this.dirs.delete(norm);
      }
      return true;
    }
    return false;
  }

  public renamePath(oldPath: string, newPath: string): void {
    const src = this.normalize(oldPath);
    const dst = this.normalize(newPath);
    if (src === dst) return;
    if (this.files.has(src)) {
      const content = this.files.get(src)!;
      this.files.delete(src);
      this.writeFile(dst, content);
      if (this.overlays.has(src)) {
        this.overlays.set(dst, this.overlays.get(src)!);
        this.overlays.delete(src);
      }
      return;
    }
    if (this.isDirectory(src)) {
      const srcPrefix = src + '/';
      const movedFiles: Array<[string, string]> = [];
      for (const [k, v] of this.files.entries()) {
        if (k.startsWith(srcPrefix)) {
          movedFiles.push([k, v]);
        }
      }
      for (const [k] of movedFiles) {
        this.files.delete(k);
      }
      const movedDirs = Array.from(this.dirs).filter(d => d === src || d.startsWith(srcPrefix));
      for (const d of movedDirs) {
        this.dirs.delete(d);
      }
      this.mkdir(dst);
      for (const d of movedDirs) {
        const rel = d.slice(src.length);
        this.mkdir(dst + rel);
      }
      for (const [k, v] of movedFiles) {
        const rel = k.slice(src.length);
        this.writeFile(dst + rel, v);
      }
      return;
    }
    throw new Error(`Path not found: '${oldPath}'.`);
  }

  public readFile(filePath: string): string | null {
    const norm = this.normalize(filePath);
    if (this.overlays.has(norm)) return this.overlays.get(norm)!;
    return this.files.get(norm) ?? null;
  }

  public fileExists(filePath: string): boolean {
    const norm = this.normalize(filePath);
    return this.overlays.has(norm) || this.files.has(norm) || this.isDirectory(norm);
  }

  public isDirectory(dirPath: string): boolean {
    const norm = this.normalize(dirPath);
    if (this.files.has(norm)) return false;
    if (this.dirs.has(norm)) return true;
    const prefix = norm === '/' ? '/' : norm + '/';
    for (const k of this.files.keys()) {
      if (k.startsWith(prefix)) return true;
    }
    return false;
  }

  public resolvePath(basePath: string, relativePath: string): string {
    if (!relativePath || relativePath === '.') {
      return this.normalize(basePath);
    }
    if (relativePath.startsWith('/')) {
      return this.normalize(relativePath);
    }
    const normBase = this.normalize(basePath);
    const joined = normBase === '/' ? '/' + relativePath : normBase + '/' + relativePath;
    return this.normalize(joined);
  }

  public dirname(filePath: string): string {
    const norm = this.normalize(filePath);
    if (norm === '/') return '/';
    const idx = norm.lastIndexOf('/');
    if (idx <= 0) return '/';
    return norm.slice(0, idx);
  }

  public listDir(dirPath: string): VirtualDirEntry[] {
    const norm = this.normalize(dirPath);
    if (!this.isDirectory(norm)) return [];
    const prefix = norm === '/' ? '/' : norm + '/';
    const childMap = new Map<string, VirtualDirEntry>();

    for (const d of this.dirs) {
      if (!d.startsWith(prefix) || d === norm) continue;
      const rest = d.slice(prefix.length);
      const firstSeg = rest.split('/')[0];
      if (!firstSeg) continue;
      const entryPath = norm === '/' ? '/' + firstSeg : norm + '/' + firstSeg;
      if (!childMap.has(firstSeg)) {
        childMap.set(firstSeg, { name: firstSeg, path: entryPath, kind: 'dir', size: 0 });
      }
    }

    for (const [k, content] of this.files.entries()) {
      if (!k.startsWith(prefix)) continue;
      const rest = k.slice(prefix.length);
      const slashIdx = rest.indexOf('/');
      if (slashIdx === -1) {
        childMap.set(rest, { name: rest, path: k, kind: 'file', size: content.length });
      } else {
        const dirName = rest.slice(0, slashIdx);
        const entryPath = norm === '/' ? '/' + dirName : norm + '/' + dirName;
        if (!childMap.has(dirName)) {
          childMap.set(dirName, { name: dirName, path: entryPath, kind: 'dir', size: 0 });
        }
      }
    }

    return Array.from(childMap.values()).sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  public listFiles(underDir = '/'): string[] {
    const norm = this.normalize(underDir);
    const prefix = norm === '/' ? '/' : norm + '/';
    return Array.from(this.files.keys())
      .filter(k => k === norm || k.startsWith(prefix))
      .sort();
  }

  public snapshotFiles(underDir?: string): Record<string, string> {
    const out: Record<string, string> = {};
    const norm = underDir ? this.normalize(underDir) : null;
    const prefix = norm ? (norm === '/' ? '/' : norm + '/') : null;
    for (const [k, v] of this.files.entries()) {
      if (!norm) {
        out[k] = v;
      } else if (k.startsWith(prefix!)) {
        const rel = k.slice(prefix!.length);
        out[rel] = v;
      }
    }
    return out;
  }

  public getGlobalCacheDir(): string | null {
    return this.cacheDir;
  }

  public setGlobalCacheDir(dir: string | null): void {
    this.cacheDir = dir ? this.normalize(dir) : null;
  }

  public computeDirectorySha256(dirPath: string): string {
    const normRoot = this.normalize(dirPath);
    const prefix = normRoot === '/' ? '/' : normRoot + '/';
    const relFiles: string[] = [];

    for (const absPath of this.files.keys()) {
      if (!absPath.startsWith(prefix)) continue;
      const rel = absPath.slice(prefix.length);
      const segs = rel.split('/');
      if (segs.includes('.git') || segs.includes('.typelang-integrity')) continue;
      relFiles.push(rel);
    }

    relFiles.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    const chunks: Uint8Array[] = [];
    const nullByte = new Uint8Array([0]);
    for (const rel of relFiles) {
      const content = this.files.get(prefix + rel) ?? '';
      chunks.push(encoder.encode(`file:${rel}\0`));
      chunks.push(encoder.encode(content));
      chunks.push(nullByte);
    }

    return `sha256-${sha256Bytes(concatUint8Arrays(chunks))}`;
  }

  public verifyIntegrity(
    dirPath: string,
    expectedIntegrity: string
  ): { ok: boolean; actual?: string; reason?: string } {
    const actual = this.computeDirectorySha256(dirPath);
    if (actual === expectedIntegrity) {
      return { ok: true, actual };
    }
    return { ok: false, actual, reason: 'directory content hash mismatch' };
  }
}
