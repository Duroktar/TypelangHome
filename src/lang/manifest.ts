// ============================================================================
// TypeLang Manifest (typelang.toml / typelang.jsonc / typelang.json),
// Git Spec Normalization, Path Aliases & Lockfile (typelang.lock)
// Strictly browser-safe: zero Node built-in imports.
// ============================================================================

import { sha256Text } from './sha256';

export type ManifestFormat = 'toml' | 'jsonc';

export interface DependencyTableSpec {
  git: string;
  tag?: string;
  branch?: string;
  rev?: string;
  subdir?: string;
}

export type DependencySpec = string | DependencyTableSpec;

export interface TypeLangManifest {
  name: string;
  version: string;
  typelang?: string;
  entry?: string;
  vendor?: boolean;
  paths?: Record<string, string>;
  dependencies?: Record<string, DependencySpec>;
}

export interface ManifestFileSystem {
  readFile(path: string): string | null;
  fileExists(path: string): boolean;
  resolvePath(basePath: string, relativePath: string): string;
  dirname(path: string): string;
}

export interface ManifestLoadResult {
  rootDir: string;
  filePath: string;
  filename: string;
  format: ManifestFormat;
  rawText: string;
  manifest: TypeLangManifest;
}

export interface LockedPackage {
  canonical: string;
  url: string;
  requestedRef?: string;
  commit: string;
  subdir?: string;
  integrity: string;
  dependencies?: Record<string, string>;
}

export interface TypeLangLockfile {
  version: 1;
  packages: Record<string, LockedPackage>;
}

export interface ParsedGitSpec {
  canonicalKey: string;
  cloneUrl: string;
  requestedRef?: {
    kind: 'tag' | 'branch' | 'rev' | 'auto';
    value: string;
  };
  subdir?: string;
  subpath?: string;
  defaultAlias: string;
}

export const MANIFEST_FILENAMES = ['typelang.toml', 'typelang.jsonc', 'typelang.json'] as const;
export const LOCKFILE_FILENAME = 'typelang.lock';
export const TYPELANG_VERSION_FILENAME = '.typelang-version';

// ============================================================================
// JSONC (JSON with Comments & Trailing Commas) Parser
// ============================================================================

/**
 * Parses JSONC (JSON with `//` line comments, `/* ... *\/` block comments,
 * and optional trailing commas) into a JavaScript value.
 */
export function parseJsonc(input: string, fileLabel = 'typelang.jsonc'): any {
  const withoutBom = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  let out = '';
  let i = 0;
  const n = withoutBom.length;
  let line = 1;
  let col = 1;

  const advance = (count = 1) => {
    for (let k = 0; k < count && i < n; k++) {
      if (withoutBom[i] === '\n') {
        line++;
        col = 1;
      } else {
        col++;
      }
      i++;
    }
  };

  // First pass: strip comments while preserving exact string literals and line positions
  while (i < n) {
    const ch = withoutBom[i];

    // String literal
    if (ch === '"') {
      out += ch;
      advance();
      while (i < n) {
        const sCh = withoutBom[i];
        out += sCh;
        if (sCh === '\\' && i + 1 < n) {
          advance();
          out += withoutBom[i];
          advance();
          continue;
        }
        advance();
        if (sCh === '"') break;
      }
      continue;
    }

    // Line comment // ...
    if (ch === '/' && withoutBom[i + 1] === '/') {
      advance(2);
      while (i < n && withoutBom[i] !== '\n') {
        advance();
      }
      continue;
    }

    // Block comment /* ... */
    if (ch === '/' && withoutBom[i + 1] === '*') {
      const startLine = line;
      const startCol = col;
      advance(2);
      let closed = false;
      while (i < n) {
        if (withoutBom[i] === '*' && withoutBom[i + 1] === '/') {
          advance(2);
          closed = true;
          break;
        }
        if (withoutBom[i] === '\n') {
          out += '\n';
        }
        advance();
      }
      if (!closed) {
        throw new Error(`${fileLabel}:${startLine}:${startCol}: Unterminated block comment in JSONC.`);
      }
      continue;
    }

    out += ch;
    advance();
  }

  // Second pass: remove trailing commas before `}` or `]` outside strings
  let clean = '';
  let inString = false;
  for (let j = 0; j < out.length; j++) {
    const ch = out[j];
    if (inString) {
      clean += ch;
      if (ch === '\\' && j + 1 < out.length) {
        clean += out[j + 1];
        j++;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      clean += ch;
      continue;
    }

    if (ch === ',') {
      let k = j + 1;
      while (k < out.length && (out[k] === ' ' || out[k] === '\t' || out[k] === '\r' || out[k] === '\n')) {
        k++;
      }
      if (out[k] === '}' || out[k] === ']') {
        // Skip trailing comma
        continue;
      }
    }

    clean += ch;
  }

  try {
    return JSON.parse(clean);
  } catch (err: any) {
    throw new Error(`Invalid JSONC in ${fileLabel}: ${err?.message || String(err)}`);
  }
}

// ============================================================================
// Lightweight TOML Parser & Serializer (Zero Node Dependencies)
// ============================================================================

function splitTomlStatements(source: string): string[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const statements: string[] = [];
  let buf = '';
  let bracketDepth = 0;
  let braceDepth = 0;

  for (const rawLine of lines) {
    const stripped = stripTomlComment(rawLine);
    if (!buf && stripped.trim() === '') continue;

    // Count brackets/braces outside strings
    let inDq = false;
    let inSq = false;
    for (let i = 0; i < stripped.length; i++) {
      const ch = stripped[i];
      if (!inSq && ch === '"' && stripped[i - 1] !== '\\') {
        inDq = !inDq;
      } else if (!inDq && ch === "'") {
        inSq = !inSq;
      } else if (!inDq && !inSq) {
        if (ch === '[') bracketDepth++;
        else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
        else if (ch === '{') braceDepth++;
        else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
      }
    }

    buf = buf ? `${buf}\n${stripped}` : stripped;
    if (bracketDepth === 0 && braceDepth === 0) {
      if (buf.trim()) statements.push(buf.trim());
      buf = '';
    }
  }
  if (buf.trim()) {
    statements.push(buf.trim());
  }
  return statements;
}

function stripTomlComment(line: string): string {
  let inDq = false;
  let inSq = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (!inSq && ch === '"') {
      let backslashes = 0;
      for (let b = i - 1; b >= 0 && line[b] === '\\'; b--) backslashes++;
      if (backslashes % 2 === 0) inDq = !inDq;
    } else if (!inDq && ch === "'") {
      inSq = !inSq;
    } else if (!inDq && !inSq && ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseTomlKeyPath(raw: string): string[] {
  const parts: string[] = [];
  let i = 0;
  const s = raw.trim();
  while (i < s.length) {
    while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
    if (i >= s.length) break;

    if (s[i] === '"' || s[i] === "'") {
      const quote = s[i];
      i++;
      let val = '';
      while (i < s.length && s[i] !== quote) {
        if (quote === '"' && s[i] === '\\' && i + 1 < s.length) {
          val += decodeTomlEscape(s[i + 1]);
          i += 2;
        } else {
          val += s[i];
          i++;
        }
      }
      if (s[i] !== quote) throw new Error(`Unterminated quoted TOML key: ${raw}`);
      i++;
      parts.push(val);
    } else {
      let val = '';
      while (i < s.length && s[i] !== '.' && s[i] !== ' ' && s[i] !== '\t') {
        val += s[i];
        i++;
      }
      if (!val) throw new Error(`Invalid TOML key segment in: ${raw}`);
      parts.push(val);
    }

    while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
    if (i < s.length) {
      if (s[i] === '.') {
        i++;
      } else {
        throw new Error(`Unexpected character '${s[i]}' in TOML key: ${raw}`);
      }
    }
  }
  return parts;
}

function decodeTomlEscape(ch: string): string {
  switch (ch) {
    case 'n': return '\n';
    case 'r': return '\r';
    case 't': return '\t';
    case '\\': return '\\';
    case '"': return '"';
    case 'b': return '\b';
    case 'f': return '\f';
    default: return ch;
  }
}

function findTopLevelEquals(stmt: string): number {
  let inDq = false;
  let inSq = false;
  for (let i = 0; i < stmt.length; i++) {
    const ch = stmt[i];
    if (!inSq && ch === '"') {
      let backslashes = 0;
      for (let b = i - 1; b >= 0 && stmt[b] === '\\'; b--) backslashes++;
      if (backslashes % 2 === 0) inDq = !inDq;
    } else if (!inDq && ch === "'") {
      inSq = !inSq;
    } else if (!inDq && !inSq && ch === '=') {
      return i;
    }
  }
  return -1;
}

function splitTopLevelCommas(inner: string): string[] {
  const items: string[] = [];
  let inDq = false;
  let inSq = false;
  let bracket = 0;
  let brace = 0;
  let start = 0;

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (!inSq && ch === '"') {
      let backslashes = 0;
      for (let b = i - 1; b >= 0 && inner[b] === '\\'; b--) backslashes++;
      if (backslashes % 2 === 0) inDq = !inDq;
    } else if (!inDq && ch === "'") {
      inSq = !inSq;
    } else if (!inDq && !inSq) {
      if (ch === '[') bracket++;
      else if (ch === ']') bracket--;
      else if (ch === '{') brace++;
      else if (ch === '}') brace--;
      else if (ch === ',' && bracket === 0 && brace === 0) {
        const piece = inner.slice(start, i).trim();
        if (piece) items.push(piece);
        start = i + 1;
      }
    }
  }
  const tail = inner.slice(start).trim();
  if (tail) items.push(tail);
  return items;
}

function parseTomlValue(raw: string): any {
  const s = raw.trim();
  if (!s) throw new Error('Empty TOML value.');

  if (s === 'true') return true;
  if (s === 'false') return false;

  // Basic string "..."
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    let out = '';
    for (let i = 1; i < s.length - 1; i++) {
      if (s[i] === '\\' && i + 1 < s.length - 1) {
        out += decodeTomlEscape(s[i + 1]);
        i++;
      } else {
        out += s[i];
      }
    }
    return out;
  }

  // Literal string '...'
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1);
  }

  // Array [...]
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevelCommas(inner).map(parseTomlValue);
  }

  // Inline table { k = v, ... }
  if (s.startsWith('{') && s.endsWith('}')) {
    const inner = s.slice(1, -1).trim();
    const obj: Record<string, any> = {};
    if (!inner) return obj;
    for (const item of splitTopLevelCommas(inner)) {
      const eq = findTopLevelEquals(item);
      if (eq === -1) throw new Error(`Expected '=' in TOML inline table entry: ${item}`);
      const kPath = parseTomlKeyPath(item.slice(0, eq));
      const v = parseTomlValue(item.slice(eq + 1));
      setNestedTomlKey(obj, kPath, v);
    }
    return obj;
  }

  // Numeric
  const numClean = s.replace(/_/g, '');
  if (/^[+-]?\d+(?:\.\d+)?$/.test(numClean)) {
    return Number(numClean);
  }

  throw new Error(`Unsupported TOML value: ${s}`);
}

function setNestedTomlKey(target: Record<string, any>, keyPath: string[], value: any): void {
  let cursor = target;
  for (let i = 0; i < keyPath.length - 1; i++) {
    const k = keyPath[i];
    if (cursor[k] === undefined || typeof cursor[k] !== 'object' || Array.isArray(cursor[k])) {
      cursor[k] = {};
    }
    cursor = cursor[k];
  }
  cursor[keyPath[keyPath.length - 1]] = value;
}

export function parseToml(input: string, fileLabel = 'typelang.toml'): Record<string, any> {
  const withoutBom = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const statements = splitTomlStatements(withoutBom);
  const root: Record<string, any> = {};
  let currentSection: Record<string, any> = root;

  for (const stmt of statements) {
    if (stmt.startsWith('[[')) {
      if (!stmt.endsWith(']]')) {
        throw new Error(`${fileLabel}: Unclosed TOML array-of-tables header: ${stmt}`);
      }
      const keyPath = parseTomlKeyPath(stmt.slice(2, -2));
      let cursor = root;
      for (let i = 0; i < keyPath.length - 1; i++) {
        const k = keyPath[i];
        if (!cursor[k] || typeof cursor[k] !== 'object') cursor[k] = {};
        cursor = cursor[k];
      }
      const leaf = keyPath[keyPath.length - 1];
      if (!Array.isArray(cursor[leaf])) cursor[leaf] = [];
      const item: Record<string, any> = {};
      cursor[leaf].push(item);
      currentSection = item;
      continue;
    }

    if (stmt.startsWith('[') && stmt.endsWith(']')) {
      const keyPath = parseTomlKeyPath(stmt.slice(1, -1));
      let cursor = root;
      for (const k of keyPath) {
        if (!cursor[k] || typeof cursor[k] !== 'object' || Array.isArray(cursor[k])) {
          cursor[k] = {};
        }
        cursor = cursor[k];
      }
      currentSection = cursor;
      continue;
    }

    const eq = findTopLevelEquals(stmt);
    if (eq === -1) {
      throw new Error(`${fileLabel}: Invalid TOML line: ${stmt}`);
    }
    const keyPath = parseTomlKeyPath(stmt.slice(0, eq));
    const val = parseTomlValue(stmt.slice(eq + 1));
    setNestedTomlKey(currentSection, keyPath, val);
  }

  return root;
}

function formatTomlKey(key: string): string {
  if (/^[A-Za-z0-9_-]+$/.test(key)) return key;
  return JSON.stringify(key);
}

function formatTomlString(val: string): string {
  return JSON.stringify(val);
}

function formatTomlInlineDep(spec: DependencySpec): string {
  if (typeof spec === 'string') return formatTomlString(spec);
  const parts: string[] = [`git = ${formatTomlString(spec.git)}`];
  if (spec.tag) parts.push(`tag = ${formatTomlString(spec.tag)}`);
  if (spec.branch) parts.push(`branch = ${formatTomlString(spec.branch)}`);
  if (spec.rev) parts.push(`rev = ${formatTomlString(spec.rev)}`);
  if (spec.subdir) parts.push(`subdir = ${formatTomlString(spec.subdir)}`);
  return `{ ${parts.join(', ')} }`;
}

// ============================================================================
// Manifest Validation, Templates, & Serialization
// ============================================================================

export function validatePathAliasTarget(target: string): void {
  if (!target || target.includes('\0')) {
    throw new Error(`Invalid path alias target '${target}'.`);
  }
  const normalized = target.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new Error(`Path alias target '${target}' must be project-relative.`);
  }
  const segments = normalized.split('/');
  if (segments.includes('..')) {
    throw new Error(`Path alias target '${target}' must not escape the project root ('..').`);
  }
}

export function validateSafeSubdir(subdir: string): string {
  const cleaned = subdir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned) return '';
  if (cleaned.includes('\0') || /^[A-Za-z]:/.test(cleaned)) {
    throw new Error(`Unsafe dependency subdir '${subdir}'.`);
  }
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.some(p => p === '..' || p === '.')) {
    throw new Error(`Dependency subdir '${subdir}' cannot contain '.' or '..'.`);
  }
  return parts.join('/');
}

export function parseManifestText(
  text: string,
  format: ManifestFormat,
  fileLabel = format === 'toml' ? 'typelang.toml' : 'typelang.jsonc'
): TypeLangManifest {
  const raw = format === 'toml' ? parseToml(text, fileLabel) : parseJsonc(text, fileLabel);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${fileLabel}: Manifest root must be an object/table.`);
  }

  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : 'app';
  const version = typeof raw.version === 'string' && raw.version.trim() ? raw.version.trim() : '0.1.0';
  let typelang: string | undefined;
  if (raw.typelang !== undefined) {
    if (typeof raw.typelang !== 'string' || !raw.typelang.trim()) {
      throw new Error(`${fileLabel}: "typelang" must be a non-empty version string.`);
    }
    typelang = raw.typelang.trim();
  }
  const entry = typeof raw.entry === 'string' && raw.entry.trim() ? raw.entry.trim() : undefined;
  const vendor = typeof raw.vendor === 'boolean' ? raw.vendor : undefined;

  let paths: Record<string, string> | undefined;
  if (raw.paths !== undefined) {
    if (!raw.paths || typeof raw.paths !== 'object' || Array.isArray(raw.paths)) {
      throw new Error(`${fileLabel}: "paths" must be a key-value map.`);
    }
    paths = {};
    for (const [aliasPattern, targetPattern] of Object.entries(raw.paths)) {
      if (typeof targetPattern !== 'string') {
        throw new Error(`${fileLabel}: path alias '${aliasPattern}' must map to a string.`);
      }
      validatePathAliasTarget(targetPattern);
      paths[aliasPattern] = targetPattern;
    }
  }

  let dependencies: Record<string, DependencySpec> | undefined;
  if (raw.dependencies !== undefined) {
    if (!raw.dependencies || typeof raw.dependencies !== 'object' || Array.isArray(raw.dependencies)) {
      throw new Error(`${fileLabel}: "dependencies" must be a map/table.`);
    }
    dependencies = {};
    for (const [alias, specRaw] of Object.entries(raw.dependencies)) {
      if (!alias || alias.includes('\0') || alias.includes('..')) {
        throw new Error(`${fileLabel}: Invalid dependency key '${alias}'.`);
      }
      if (typeof specRaw === 'string') {
        dependencies[alias] = specRaw;
      } else if (specRaw && typeof specRaw === 'object' && !Array.isArray(specRaw)) {
        const obj = specRaw as Record<string, any>;
        if (typeof obj.git !== 'string' || !obj.git.trim()) {
          throw new Error(`${fileLabel}: Dependency '${alias}' object must specify a 'git' URL.`);
        }
        const table: DependencyTableSpec = { git: obj.git.trim() };
        if (typeof obj.tag === 'string' && obj.tag.trim()) table.tag = obj.tag.trim();
        if (typeof obj.branch === 'string' && obj.branch.trim()) table.branch = obj.branch.trim();
        if (typeof obj.rev === 'string' && obj.rev.trim()) table.rev = obj.rev.trim();
        if (typeof obj.subdir === 'string' && obj.subdir.trim()) {
          table.subdir = validateSafeSubdir(obj.subdir);
        }
        dependencies[alias] = table;
      } else {
        throw new Error(`${fileLabel}: Dependency '${alias}' must be a Git URL string or { git, tag/branch/rev } object.`);
      }
    }
  }

  return { name, version, typelang, entry, vendor, paths, dependencies };
}

export function stringifyTomlManifest(manifest: TypeLangManifest, includeComments = false): string {
  const lines: string[] = [];
  if (includeComments) {
    lines.push('# TypeLang Project Manifest');
    lines.push('# Generated by `typelang init`');
    lines.push('');
  }
  lines.push(`name = ${formatTomlString(manifest.name)}`);
  lines.push(`version = ${formatTomlString(manifest.version)}`);
  if (manifest.typelang) {
    lines.push(`typelang = ${formatTomlString(manifest.typelang)}`);
  }
  if (manifest.entry) {
    lines.push(`entry = ${formatTomlString(manifest.entry)}`);
  }
  if (manifest.vendor !== undefined) {
    lines.push(`vendor = ${manifest.vendor}`);
  }

  lines.push('');
  lines.push('[paths]');
  if (manifest.paths && Object.keys(manifest.paths).length > 0) {
    for (const [k, v] of Object.entries(manifest.paths)) {
      lines.push(`${formatTomlKey(k)} = ${formatTomlString(v)}`);
    }
  } else if (includeComments) {
    lines.push('"@/*" = "src/*"');
  }

  lines.push('');
  lines.push('[dependencies]');
  if (manifest.dependencies && Object.keys(manifest.dependencies).length > 0) {
    const sortedKeys = Object.keys(manifest.dependencies).sort();
    for (const k of sortedKeys) {
      lines.push(`${formatTomlKey(k)} = ${formatTomlInlineDep(manifest.dependencies[k])}`);
    }
  } else if (includeComments) {
    lines.push('# Example: MathLib = "github.com/org/repo@v1.0.0"');
    lines.push('# Or nested table: Helpers = { git = "https://github.com/org/repo.git", tag = "v0.2.0" }');
  }

  return lines.join('\n') + '\n';
}

export function stringifyJsoncManifest(manifest: TypeLangManifest, includeComments = false): string {
  const out: Record<string, any> = {
    name: manifest.name,
    version: manifest.version,
  };
  if (manifest.typelang) out.typelang = manifest.typelang;
  if (manifest.entry) out.entry = manifest.entry;
  if (manifest.vendor !== undefined) out.vendor = manifest.vendor;
  out.paths = manifest.paths ?? {};
  out.dependencies = manifest.dependencies ?? {};

  const jsonBody = JSON.stringify(out, null, 2);
  if (!includeComments) {
    return jsonBody + '\n';
  }

  return [
    '// TypeLang Project Manifest (JSONC — comments and trailing commas supported)',
    '// Tip: Install Git dependencies directly with `typelang install <git-url>`',
    jsonBody,
    ''
  ].join('\n');
}

/**
 * Surgically adds or updates the top-level `typelang` compiler version pin
 * inside an existing manifest file while preserving comments and formatting.
 */
export function upsertTypeLangVersionInManifestText(
  rawText: string,
  format: ManifestFormat,
  pinnedVersion: string
): string {
  const cleanVersion = pinnedVersion.trim().replace(/^v/i, '');
  const norm = rawText.replace(/\r\n/g, '\n');

  if (format === 'toml') {
    const formattedLine = `typelang = ${formatTomlString(cleanVersion)}`;
    const lines = norm.split('\n');
    const firstSectionIdx = lines.findIndex(l => /^\s*\[/.test(l));
    const headerEnd = firstSectionIdx === -1 ? lines.length : firstSectionIdx;

    for (let i = 0; i < headerEnd; i++) {
      if (/^\s*typelang\s*=/.test(lines[i])) {
        const commentMatch = lines[i].match(/\s*(#.*)$/);
        const trailing = commentMatch ? ` ${commentMatch[1]}` : '';
        lines[i] = `${formattedLine}${trailing}`;
        return lines.join('\n').replace(/\n*$/, '\n');
      }
    }

    // Insert right after `version = ...` if present, else before first section header
    const versionIdx = lines.slice(0, headerEnd).findIndex(l => /^\s*version\s*=/.test(l));
    if (versionIdx !== -1) {
      lines.splice(versionIdx + 1, 0, formattedLine);
    } else {
      let insertAt = headerEnd;
      while (insertAt > 0 && lines[insertAt - 1].trim() === '') {
        insertAt--;
      }
      lines.splice(insertAt, 0, formattedLine);
    }
    return lines.join('\n').replace(/\n*$/, '\n');
  }

  // JSONC: validate first, then update or insert top-level `"typelang"` field preserving comments
  parseManifestText(norm, 'jsonc');
  const formattedEntry = `"typelang": ${JSON.stringify(cleanVersion)}`;

  const skipString = (start: number): number => {
    let p = start + 1;
    while (p < norm.length) {
      if (norm[p] === '\\') { p += 2; continue; }
      if (norm[p] === '"') return p + 1;
      p++;
    }
    return p;
  };

  let i = 0;
  let depth = 0;
  let rootOpenIdx = -1;
  let versionPropEnd = -1;
  let existingRange: { start: number; end: number } | null = null;

  while (i < norm.length) {
    const ch = norm[i];
    if (ch === '/' && norm[i + 1] === '/') {
      const nl = norm.indexOf('\n', i);
      i = nl === -1 ? norm.length : nl + 1;
      continue;
    }
    if (ch === '/' && norm[i + 1] === '*') {
      const cl = norm.indexOf('*/', i + 2);
      i = cl === -1 ? norm.length : cl + 2;
      continue;
    }
    if (ch === '"') {
      const endStr = skipString(i);
      const rawKey = norm.slice(i, endStr);
      if (depth === 1 && (rawKey === '"typelang"' || rawKey === '"version"')) {
        let k = endStr;
        while (k < norm.length && /[\s]/.test(norm[k])) k++;
        if (norm[k] === ':') {
          k++;
          while (k < norm.length && /[\s]/.test(norm[k])) k++;
          if (norm[k] === '"') {
            const valEnd = skipString(k);
            if (rawKey === '"typelang"') {
              existingRange = { start: i, end: valEnd };
              break;
            } else {
              versionPropEnd = valEnd;
              i = valEnd;
              continue;
            }
          }
        }
      }
      i = endStr;
      continue;
    }
    if (ch === '{') {
      depth++;
      if (depth === 1 && rootOpenIdx === -1) rootOpenIdx = i;
    } else if (ch === '}') {
      depth--;
    }
    i++;
  }

  if (existingRange) {
    return norm.slice(0, existingRange.start) + formattedEntry + norm.slice(existingRange.end);
  }

  if (versionPropEnd !== -1) {
    let commaPos = versionPropEnd;
    while (commaPos < norm.length && /[ \t]/.test(norm[commaPos])) commaPos++;
    if (norm[commaPos] === ',') {
      const afterComma = commaPos + 1;
      return norm.slice(0, afterComma) + `\n  ${formattedEntry},` + norm.slice(afterComma);
    }
    return norm.slice(0, versionPropEnd) + `,\n  ${formattedEntry}` + norm.slice(versionPropEnd);
  }

  if (rootOpenIdx !== -1) {
    return norm.slice(0, rootOpenIdx + 1) + `\n  ${formattedEntry},` + norm.slice(rootOpenIdx + 1);
  }

  const parsed = parseManifestText(norm, 'jsonc');
  parsed.typelang = cleanVersion;
  return stringifyJsoncManifest(parsed, false);
}

/**
 * Surgically adds or updates a dependency entry inside an existing manifest file
 * while preserving user comments whenever possible.
 */
export function upsertDependencyInManifestText(
  rawText: string,
  format: ManifestFormat,
  alias: string,
  spec: DependencySpec
): string {
  if (format === 'toml') {
    const formattedLine = `${formatTomlKey(alias)} = ${formatTomlInlineDep(spec)}`;
    const lines = rawText.replace(/\r\n/g, '\n').split('\n');
    const depSectionIdx = lines.findIndex(l => /^\s*\[dependencies\]\s*(#.*)?$/.test(l));

    if (depSectionIdx === -1) {
      const trimmed = rawText.trimEnd();
      return `${trimmed}\n\n[dependencies]\n${formattedLine}\n`;
    }

    // Find end of [dependencies] section
    let sectionEnd = lines.length;
    for (let i = depSectionIdx + 1; i < lines.length; i++) {
      if (/^\s*\[[^\]]+\]\s*(#.*)?$/.test(lines[i])) {
        sectionEnd = i;
        break;
      }
    }

    // Look for existing matching key in [dependencies]
    const escapedKey = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const keyRegex = new RegExp(`^\\s*(?:${escapedKey}|"${escapedKey}"|'${escapedKey}')\\s*=`);
    for (let i = depSectionIdx + 1; i < sectionEnd; i++) {
      if (keyRegex.test(lines[i])) {
        lines[i] = formattedLine;
        return lines.join('\n').replace(/\n+$/, '\n');
      }
    }

    // Insert before blank trailing lines inside the section
    let insertAt = sectionEnd;
    while (insertAt > depSectionIdx + 1 && lines[insertAt - 1].trim() === '') {
      insertAt--;
    }
    lines.splice(insertAt, 0, formattedLine);
    return lines.join('\n').replace(/\n+$/, '\n');
  }

  // JSONC: surgically update or insert dependency entry inside `"dependencies"` while preserving all comments
  parseManifestText(rawText, 'jsonc'); // validate first
  const formattedDepVal = JSON.stringify(spec);
  const depEntryText = `${JSON.stringify(alias)}: ${formattedDepVal}`;

  // Scan outside strings & comments to locate root `{` and `"dependencies": { ... }`
  const norm = rawText.replace(/\r\n/g, '\n');
  let i = 0;
  let depth = 0;
  let depsObjStart = -1;
  let depsObjEnd = -1;
  let rootCloseIdx = -1;
  let awaitingDependenciesBrace = false;

  const skipString = (start: number): number => {
    let p = start + 1;
    while (p < norm.length) {
      if (norm[p] === '\\') { p += 2; continue; }
      if (norm[p] === '"') return p + 1;
      p++;
    }
    return p;
  };

  while (i < norm.length) {
    const ch = norm[i];
    if (ch === '/' && norm[i + 1] === '/') {
      const nl = norm.indexOf('\n', i);
      i = nl === -1 ? norm.length : nl + 1;
      continue;
    }
    if (ch === '/' && norm[i + 1] === '*') {
      const close = norm.indexOf('*/', i + 2);
      i = close === -1 ? norm.length : close + 2;
      continue;
    }
    if (ch === '"') {
      const endStr = skipString(i);
      const rawKey = norm.slice(i, endStr);
      if (depth === 1 && rawKey === '"dependencies"') {
        let k = endStr;
        while (k < norm.length && /[\s:]/.test(norm[k])) k++;
        if (norm[k] === '{') {
          awaitingDependenciesBrace = true;
        }
      }
      i = endStr;
      continue;
    }
    if (ch === '{') {
      depth++;
      if (awaitingDependenciesBrace && depth === 2 && depsObjStart === -1) {
        depsObjStart = i;
        awaitingDependenciesBrace = false;
      }
    } else if (ch === '}') {
      if (depsObjStart !== -1 && depsObjEnd === -1 && depth === 2) {
        depsObjEnd = i;
      }
      if (depth === 1) {
        rootCloseIdx = i;
      }
      depth--;
    }
    i++;
  }

  if (depsObjStart !== -1 && depsObjEnd !== -1) {
    const inner = norm.slice(depsObjStart + 1, depsObjEnd);
    const escapedKey = JSON.stringify(alias).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const existingPropMatch = new RegExp(`(${escapedKey}\\s*:\\s*)(\\{[^}]*\\}|"[^"]*")`).exec(inner);
    if (existingPropMatch) {
      const absStart = depsObjStart + 1 + existingPropMatch.index;
      const absEnd = absStart + existingPropMatch[0].length;
      return norm.slice(0, absStart) + depEntryText + norm.slice(absEnd);
    }

    // Check if there are existing properties inside `"dependencies"`
    let hasContent = false;
    let scan = depsObjStart + 1;
    let lastTokenEnd = depsObjStart + 1;
    while (scan < depsObjEnd) {
      const ch = norm[scan];
      if (/\s/.test(ch)) { scan++; continue; }
      if (ch === '/' && norm[scan + 1] === '/') {
        const nl = norm.indexOf('\n', scan);
        scan = nl === -1 || nl > depsObjEnd ? depsObjEnd : nl + 1;
        continue;
      }
      if (ch === '/' && norm[scan + 1] === '*') {
        const cl = norm.indexOf('*/', scan + 2);
        scan = cl === -1 ? depsObjEnd : Math.min(depsObjEnd, cl + 2);
        continue;
      }
      if (ch === '"') {
        scan = skipString(scan);
        hasContent = true;
        lastTokenEnd = scan;
        continue;
      }
      if (ch === '}') {
        scan++;
        lastTokenEnd = scan;
        continue;
      }
      if (ch !== ',') hasContent = true;
      scan++;
      if (hasContent) {
        lastTokenEnd = Math.max(lastTokenEnd, scan);
      }
    }

    const lineStart = norm.lastIndexOf('\n', depsObjEnd);
    const closingIndent = lineStart !== -1 ? norm.slice(lineStart + 1, depsObjEnd).match(/^(\s*)/)?.[1] || '' : '';
    const entryIndent = closingIndent + '  ';

    if (!hasContent) {
      const block = `\n${entryIndent}${depEntryText}\n${closingIndent}`;
      return norm.slice(0, depsObjStart + 1) + block + norm.slice(depsObjEnd);
    }

    // Check if last scanned character was already a comma separator between entries
    const endedWithComma = norm[lastTokenEnd - 1] === ',';
    const commaPrefix = endedWithComma ? '' : ',';
    return (
      norm.slice(0, lastTokenEnd) +
      `${commaPrefix}\n${entryIndent}${depEntryText}` +
      norm.slice(lastTokenEnd)
    );
  }

  if (rootCloseIdx !== -1) {
    // Root object lacks "dependencies" key — append cleanly before final '}' preserving all preceding comments
    let lastNonTrivia = rootCloseIdx - 1;
    while (lastNonTrivia >= 0 && /\s/.test(norm[lastNonTrivia])) lastNonTrivia--;
    const needsComma = lastNonTrivia >= 0 && norm[lastNonTrivia] !== '{' && norm[lastNonTrivia] !== ',';
    const insertStr = `${needsComma ? ',' : ''}\n  "dependencies": {\n    ${depEntryText}\n  }\n`;
    return norm.slice(0, rootCloseIdx) + insertStr + norm.slice(rootCloseIdx);
  }

  return stringifyJsoncManifest(parseManifestText(rawText, 'jsonc'), false);
}

/**
 * Removes a dependency entry by alias or canonical Git/Gist key from `typelang.toml` or `typelang.jsonc`
 * while preserving surrounding comments and formatting.
 */
export function removeDependencyFromManifestText(
  rawText: string,
  format: ManifestFormat,
  aliasOrCanonical: string
): { updatedText: string; removedAlias: string; removedSpec: DependencySpec } {
  const manifest = parseManifestText(rawText, format);
  const deps = manifest.dependencies || {};
  const needle = aliasOrCanonical.trim();

  let matchedAlias: string | undefined;
  if (Object.prototype.hasOwnProperty.call(deps, needle)) {
    matchedAlias = needle;
  } else {
    let normalizedNeedle = needle;
    try {
      normalizedNeedle = parseGitDependencySpec(needle).canonicalKey;
    } catch {
      // Allow raw canonical lookup
    }
    for (const [alias, spec] of Object.entries(deps)) {
      try {
        const canonical = parseGitDependencySpec(spec).canonicalKey;
        if (canonical === normalizedNeedle || canonical === needle || alias.toLowerCase() === needle.toLowerCase()) {
          matchedAlias = alias;
          break;
        }
      } catch {
        if (alias.toLowerCase() === needle.toLowerCase()) {
          matchedAlias = alias;
          break;
        }
      }
    }
  }

  if (!matchedAlias) {
    throw new Error(`Dependency '${aliasOrCanonical}' is not declared in manifest.`);
  }

  const removedSpec = deps[matchedAlias];

  if (format === 'toml') {
    const lines = rawText.replace(/\r\n/g, '\n').split('\n');
    const depSectionIdx = lines.findIndex(l => /^\s*\[dependencies\]\s*(#.*)?$/.test(l));
    if (depSectionIdx !== -1) {
      let sectionEnd = lines.length;
      for (let i = depSectionIdx + 1; i < lines.length; i++) {
        if (/^\s*\[[^\]]+\]\s*(#.*)?$/.test(lines[i])) {
          sectionEnd = i;
          break;
        }
      }
      const escapedKey = matchedAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const keyRegex = new RegExp(`^\\s*(?:${escapedKey}|"${escapedKey}"|'${escapedKey}')\\s*=`);
      for (let i = depSectionIdx + 1; i < sectionEnd; i++) {
        if (keyRegex.test(lines[i])) {
          lines.splice(i, 1);
          return {
            updatedText: lines.join('\n').replace(/\n+$/, '\n'),
            removedAlias: matchedAlias,
            removedSpec,
          };
        }
      }
    }
    const nextDeps = { ...deps };
    delete nextDeps[matchedAlias];
    return {
      updatedText: stringifyTomlManifest({ ...manifest, dependencies: nextDeps }),
      removedAlias: matchedAlias,
      removedSpec,
    };
  }

  // JSONC: surgically remove matching property inside `"dependencies": { ... }` preserving all comments
  const norm = rawText.replace(/\r\n/g, '\n');
  const skipString = (start: number): number => {
    let p = start + 1;
    while (p < norm.length) {
      if (norm[p] === '\\') { p += 2; continue; }
      if (norm[p] === '"') return p + 1;
      p++;
    }
    return p;
  };

  let i = 0;
  let depth = 0;
  let depsObjStart = -1;
  let depsObjEnd = -1;
  let awaitingDeps = false;
  while (i < norm.length) {
    const ch = norm[i];
    if (ch === '/' && norm[i + 1] === '/') {
      const nl = norm.indexOf('\n', i);
      i = nl === -1 ? norm.length : nl + 1;
      continue;
    }
    if (ch === '/' && norm[i + 1] === '*') {
      const cl = norm.indexOf('*/', i + 2);
      i = cl === -1 ? norm.length : cl + 2;
      continue;
    }
    if (ch === '"') {
      const endStr = skipString(i);
      const rawKey = norm.slice(i, endStr);
      if (depth === 1 && rawKey === '"dependencies"') {
        let k = endStr;
        while (k < norm.length && /[\s:]/.test(norm[k])) k++;
        if (norm[k] === '{') awaitingDeps = true;
      }
      i = endStr;
      continue;
    }
    if (ch === '{') {
      depth++;
      if (awaitingDeps && depth === 2 && depsObjStart === -1) {
        depsObjStart = i;
        awaitingDeps = false;
      }
    } else if (ch === '}') {
      if (depsObjStart !== -1 && depsObjEnd === -1 && depth === 2) {
        depsObjEnd = i;
      }
      depth--;
    }
    i++;
  }

  if (depsObjStart !== -1 && depsObjEnd !== -1) {
    // Parse exact entries inside dependencies object without touching comments
    const entries: Array<{ key: string; start: number; end: number; commaAfterEnd: number }> = [];
    let scan = depsObjStart + 1;
    while (scan < depsObjEnd) {
      const ch = norm[scan];
      if (/\s|,/.test(ch)) { scan++; continue; }
      if (ch === '/' && norm[scan + 1] === '/') {
        const nl = norm.indexOf('\n', scan);
        scan = nl === -1 || nl > depsObjEnd ? depsObjEnd : nl + 1;
        continue;
      }
      if (ch === '/' && norm[scan + 1] === '*') {
        const cl = norm.indexOf('*/', scan + 2);
        scan = cl === -1 ? depsObjEnd : Math.min(depsObjEnd, cl + 2);
        continue;
      }
      if (ch === '"') {
        const keyStart = scan;
        const keyEnd = skipString(scan);
        const keyVal = JSON.parse(norm.slice(keyStart, keyEnd));
        let k = keyEnd;
        while (k < depsObjEnd && /[\s:]/.test(norm[k])) k++;
        let valEnd = k;
        if (norm[k] === '"') {
          valEnd = skipString(k);
        } else if (norm[k] === '{') {
          let objDepth = 0;
          let p = k;
          while (p < depsObjEnd) {
            if (norm[p] === '"') { p = skipString(p); continue; }
            if (norm[p] === '{') objDepth++;
            else if (norm[p] === '}') {
              objDepth--;
              if (objDepth === 0) { valEnd = p + 1; break; }
            }
            p++;
          }
        }
        let afterComma = valEnd;
        let t = valEnd;
        while (t < depsObjEnd && /\s/.test(norm[t])) t++;
        if (norm[t] === ',') afterComma = t + 1;
        entries.push({ key: keyVal, start: keyStart, end: valEnd, commaAfterEnd: afterComma });
        scan = afterComma;
        continue;
      }
      scan++;
    }

    const idx = entries.findIndex(e => e.key === matchedAlias);
    if (idx !== -1) {
      const target = entries[idx];
      let cutStart = target.start;
      let cutEnd = target.commaAfterEnd;

      // Expand to full line when entry lives alone on its line
      const prevNl = norm.lastIndexOf('\n', cutStart - 1);
      const nextNl = norm.indexOf('\n', cutEnd);
      const beforeOnLine = prevNl !== -1 ? norm.slice(prevNl + 1, cutStart) : norm.slice(0, cutStart);
      const afterOnLine = nextNl !== -1 ? norm.slice(cutEnd, nextNl) : norm.slice(cutEnd);
      if (/^\s*$/.test(beforeOnLine) && /^\s*$/.test(afterOnLine)) {
        cutStart = prevNl !== -1 ? prevNl + 1 : 0;
        cutEnd = nextNl !== -1 ? nextNl + 1 : norm.length;
      }

      let updated = norm.slice(0, cutStart) + norm.slice(cutEnd);
      // If removing the last entry left a trailing comma before '}' on the previous entry, remove it cleanly for valid strict formatting
      if (idx === entries.length - 1 && idx > 0) {
        const prev = entries[idx - 1];
        if (prev.commaAfterEnd > prev.end) {
          const commaPos = updated.indexOf(',', prev.end);
          if (commaPos !== -1 && commaPos < updated.indexOf('}', prev.end)) {
            updated = updated.slice(0, commaPos) + updated.slice(commaPos + 1);
          }
        }
      }
      // Validate result parses cleanly as JSONC
      parseManifestText(updated, 'jsonc');
      return {
        updatedText: updated,
        removedAlias: matchedAlias,
        removedSpec,
      };
    }
  }

  const nextDeps = { ...deps };
  delete nextDeps[matchedAlias];
  return {
    updatedText: stringifyJsoncManifest({ ...manifest, dependencies: nextDeps }, false),
    removedAlias: matchedAlias,
    removedSpec,
  };
}

function parseJsoncStripCommentsOnly(s: string): string {
  return s.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

// ============================================================================
// Root Manifest Discovery
// ============================================================================

export function findManifestInHost(host: ManifestFileSystem, startDir: string): ManifestLoadResult | null {
  let currentDir = host.resolvePath(startDir, '.');
  const visited = new Set<string>();

  while (currentDir && !visited.has(currentDir)) {
    visited.add(currentDir);

    const found: { filename: string; filePath: string; format: ManifestFormat }[] = [];
    for (const filename of MANIFEST_FILENAMES) {
      const candidatePath = host.resolvePath(currentDir, filename);
      if (host.fileExists(candidatePath)) {
        found.push({
          filename,
          filePath: candidatePath,
          format: filename === 'typelang.toml' ? 'toml' : 'jsonc',
        });
      }
    }

    if (found.length > 1) {
      throw new Error(
        `Multiple TypeLang manifest files found in '${currentDir}': ${found.map(f => f.filename).join(', ')}. Keep only one root manifest.`
      );
    }

    if (found.length === 1) {
      const chosen = found[0];
      const rawText = host.readFile(chosen.filePath);
      if (rawText === null) {
        throw new Error(`Unable to read TypeLang manifest '${chosen.filePath}'.`);
      }
      const manifest = parseManifestText(rawText, chosen.format, chosen.filename);
      return {
        rootDir: currentDir,
        filePath: chosen.filePath,
        filename: chosen.filename,
        format: chosen.format,
        rawText,
        manifest,
      };
    }

    const parent = host.dirname(currentDir);
    if (!parent || parent === currentDir) break;
    currentDir = parent;
  }

  return null;
}

// ============================================================================
// Path Alias Matching (e.g. "@/*" -> "src/*")
// ============================================================================

export function expandPathAlias(
  importSpecifier: string,
  manifest: TypeLangManifest | undefined
): string | null {
  if (!manifest?.paths) return null;

  for (const [pattern, targetPattern] of Object.entries(manifest.paths)) {
    validatePathAliasTarget(targetPattern);

    if (pattern.includes('*')) {
      const starIdx = pattern.indexOf('*');
      const prefix = pattern.slice(0, starIdx);
      const suffix = pattern.slice(starIdx + 1);
      if (importSpecifier.startsWith(prefix) && importSpecifier.endsWith(suffix)) {
        const matched = importSpecifier.slice(prefix.length, importSpecifier.length - suffix.length);
        if (matched.split(/[\\/]/).includes('..')) {
          throw new Error(`Path alias import '${importSpecifier}' cannot traverse above project root ('..').`);
        }
        return targetPattern.replace('*', matched);
      }
    } else if (importSpecifier === pattern) {
      return targetPattern;
    }
  }

  return null;
}

// ============================================================================
// Git URL Parsing & Canonical Dependency Key Normalization
// ============================================================================

const KNOWN_GIT_HOSTS = new Set([
  'github.com',
  'gist.github.com',
  'gitlab.com',
  'bitbucket.org',
  'codeberg.org',
  'git.sr.ht',
  'gitea.com',
]);

export function looksLikeGitSpecifier(spec: string): boolean {
  if (!spec || spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/')) {
    return false;
  }
  const clean = spec.split(/[@#]/)[0];
  if (/^(https?|ssh|git|file):\/\//i.test(clean) || /^git@[^:]+:/i.test(clean)) {
    return true;
  }
  const firstSeg = clean.split('/')[0];
  if (KNOWN_GIT_HOSTS.has(firstSeg)) return true;
  // Generic Go-style host.tld/owner/repo
  if (/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\//.test(clean)) return true;
  return false;
}

export function validateGitCloneUrl(rawUrl: string): string {
  const url = rawUrl.trim();
  if (!url) throw new Error('Git repository URL cannot be empty.');
  if (url.startsWith('-')) {
    throw new Error(`Rejected unsafe Git URL starting with '-': ${url}`);
  }
  if (/[\x00-\x1f\x7f\s]/.test(url)) {
    throw new Error(`Rejected invalid control/whitespace characters in Git URL: ${url}`);
  }
  const lower = url.toLowerCase();
  const isAllowedScheme =
    lower.startsWith('https://') ||
    lower.startsWith('ssh://') ||
    lower.startsWith('git://') ||
    lower.startsWith('file://') ||
    /^git@[a-zA-Z0-9._-]+:[a-zA-Z0-9._~/-]+$/.test(url) ||
    /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//.test(lower);

  if (!isAllowedScheme) {
    throw new Error(
      `Unsupported Git URL scheme in '${url}'. Allowed schemes: https://, ssh://, git://, git@host:path, or host shorthand like github.com/org/repo or gist.github.com/user/id.`
    );
  }
  return url;
}

export function parseGitDependencySpec(spec: DependencySpec): ParsedGitSpec {
  let rawGit = typeof spec === 'string' ? spec.trim() : spec.git.trim();
  let explicitSubdir = typeof spec === 'string' ? undefined : spec.subdir;
  let explicitRef: ParsedGitSpec['requestedRef'];

  if (typeof spec !== 'string') {
    if (spec.rev) explicitRef = { kind: 'rev', value: spec.rev.trim() };
    else if (spec.tag) explicitRef = { kind: 'tag', value: spec.tag.trim() };
    else if (spec.branch) explicitRef = { kind: 'branch', value: spec.branch.trim() };
  }

  if (!rawGit || rawGit.startsWith('-')) {
    throw new Error(`Invalid Git dependency specifier '${rawGit}'.`);
  }

  // Extract inline Go/Cargo-style `//subdir` (ignoring scheme `://`)
  const protoIdx = rawGit.indexOf('://');
  const subdirSearchStart = protoIdx !== -1 ? protoIdx + 3 : 0;
  const doubleSlashIdx = rawGit.indexOf('//', subdirSearchStart);
  if (doubleSlashIdx !== -1) {
    const rawSubdir = rawGit.slice(doubleSlashIdx + 2).trim();
    rawGit = rawGit.slice(0, doubleSlashIdx);
    if (!explicitSubdir && rawSubdir) {
      explicitSubdir = rawSubdir;
    }
  }

  // Extract inline #ref or @ref when not part of git@host
  if (!explicitRef) {
    const hashIdx = rawGit.indexOf('#');
    if (hashIdx !== -1) {
      const refVal = rawGit.slice(hashIdx + 1).trim();
      rawGit = rawGit.slice(0, hashIdx);
      if (refVal) {
        explicitRef = {
          kind: /^[0-9a-f]{7,40}$/i.test(refVal) ? 'rev' : 'auto',
          value: refVal,
        };
      }
    } else {
      const schemeSplit = rawGit.indexOf('://');
      const searchStart = schemeSplit !== -1 ? schemeSplit + 3 : (rawGit.startsWith('git@') ? 4 : 0);
      const atIdx = rawGit.indexOf('@', searchStart);
      if (atIdx !== -1) {
        const refVal = rawGit.slice(atIdx + 1).trim();
        rawGit = rawGit.slice(0, atIdx);
        if (refVal) {
          explicitRef = {
            kind: /^[0-9a-f]{7,40}$/i.test(refVal) ? 'rev' : 'auto',
            value: refVal,
          };
        }
      }
    }
  }

  // Normalize shorthand like github.com/owner/repo[/subpath] or gist.github.com/[user/]gist_id
  let cloneUrl: string;
  let canonicalKey: string;
  let subpath: string | undefined;

  if (/^(https?|ssh|git|file):\/\//i.test(rawGit)) {
    cloneUrl = validateGitCloneUrl(rawGit);
    const noProto = cloneUrl
      .replace(/^[a-zA-Z]+:\/\//, '')
      .replace(/\.git$/i, '')
      .replace(/^\/+|\/+$/g, '');
    canonicalKey = validateSafeSubdir(noProto);
  } else if (/^git@[^:]+:/i.test(rawGit)) {
    cloneUrl = validateGitCloneUrl(rawGit);
    const normalized = rawGit
      .slice(4)
      .replace(':', '/')
      .replace(/\.git$/i, '')
      .replace(/^\/+|\/+$/g, '');
    canonicalKey = validateSafeSubdir(normalized);
  } else {
    // Go-style shorthand: host/owner/repo[/extra/subpath] or gist.github.com/<gist_id>
    const clean = rawGit.replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
    const parts = clean.split('/').filter(Boolean);
    const isGistRoot = parts[0]?.toLowerCase() === 'gist.github.com';
    const minSegments = isGistRoot ? 2 : 3;
    if (parts.length < minSegments || !parts[0].includes('.')) {
      throw new Error(
        `Invalid Git dependency path '${rawGit}'. Expected 'host/owner/repo' (e.g. 'github.com/org/repo' or 'gist.github.com/user/id') or full Git URL.`
      );
    }
    const rootPartCount = isGistRoot && parts.length === 2 ? 2 : 3;
    const repoRoot = parts.slice(0, rootPartCount).join('/');
    canonicalKey = repoRoot;
    cloneUrl = validateGitCloneUrl(`https://${repoRoot}.git`);
    if (parts.length > rootPartCount) {
      subpath = parts.slice(rootPartCount).join('/');
    }
  }

  const repoLeaf = canonicalKey.split('/').filter(Boolean).pop() || 'pkg';
  const defaultAlias = canonicalKey.startsWith('gist.github.com/') && /^[0-9a-f]{12,}$/i.test(repoLeaf)
    ? `gist_${repoLeaf.slice(0, 8)}`
    : repoLeaf.replace(/[^a-zA-Z0-9_]/g, '_');

  return {
    canonicalKey,
    cloneUrl,
    requestedRef: explicitRef,
    subdir: explicitSubdir ? validateSafeSubdir(explicitSubdir) : undefined,
    subpath,
    defaultAlias: /^[a-zA-Z_]/.test(defaultAlias) ? defaultAlias : `pkg_${defaultAlias}`,
  };
}

// ============================================================================
// Lockfile (typelang.lock) Codec
// ============================================================================

export function createEmptyLockfile(): TypeLangLockfile {
  return { version: 1, packages: {} };
}

export function parseLockfile(text: string): TypeLangLockfile {
  const parsed = parseToml(text, LOCKFILE_FILENAME);
  const version = parsed.version === undefined ? 1 : Number(parsed.version);
  if (version !== 1) {
    throw new Error(`Unsupported typelang.lock version '${parsed.version}'. Expected version = 1.`);
  }

  const packages: Record<string, LockedPackage> = {};
  const listRaw = Array.isArray(parsed.package) ? parsed.package : [];
  for (const entry of listRaw) {
    if (!entry || typeof entry !== 'object') continue;
    const canonical = String(entry.canonical || '').trim();
    const url = String(entry.url || '').trim();
    const commit = String(entry.commit || '').trim();
    const integrity = String(entry.integrity || '').trim();
    if (!canonical || !url || !commit || !integrity) {
      throw new Error(`Corrupt lockfile entry in ${LOCKFILE_FILENAME}: missing required fields.`);
    }
    const pkg: LockedPackage = {
      canonical,
      url,
      commit,
      integrity,
    };
    if (typeof entry.requested_ref === 'string' && entry.requested_ref.trim()) {
      pkg.requestedRef = entry.requested_ref.trim();
    }
    if (typeof entry.subdir === 'string' && entry.subdir.trim()) {
      pkg.subdir = validateSafeSubdir(entry.subdir);
    }
    if (entry.dependencies && typeof entry.dependencies === 'object' && !Array.isArray(entry.dependencies)) {
      pkg.dependencies = {};
      for (const [k, v] of Object.entries(entry.dependencies)) {
        pkg.dependencies[k] = String(v);
      }
    }
    packages[canonical] = pkg;
  }

  return { version: 1, packages };
}

export function stringifyLockfile(lockfile: TypeLangLockfile): string {
  const lines: string[] = [
    '# This file is automatically generated by TypeLang (`typelang install`).',
    '# Do not edit manually; commit it for deterministic builds.',
    '',
    `version = ${lockfile.version}`,
  ];

  const sortedCanonicals = Object.keys(lockfile.packages).sort();
  for (const canonical of sortedCanonicals) {
    const pkg = lockfile.packages[canonical];
    lines.push('');
    lines.push('[[package]]');
    lines.push(`canonical = ${formatTomlString(pkg.canonical)}`);
    lines.push(`url = ${formatTomlString(pkg.url)}`);
    if (pkg.requestedRef) {
      lines.push(`requested_ref = ${formatTomlString(pkg.requestedRef)}`);
    }
    lines.push(`commit = ${formatTomlString(pkg.commit)}`);
    if (pkg.subdir) {
      lines.push(`subdir = ${formatTomlString(pkg.subdir)}`);
    }
    lines.push(`integrity = ${formatTomlString(pkg.integrity)}`);
    if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) {
      const depEntries = Object.keys(pkg.dependencies)
        .sort()
        .map(k => `${formatTomlKey(k)} = ${formatTomlString(pkg.dependencies![k])}`);
      lines.push(`dependencies = { ${depEntries.join(', ')} }`);
    }
  }

  return lines.join('\n') + '\n';
}

/**
 * Canonical identifier for the built-in pre-vendored browser showcase snapshot.
 */
export const PREVENDORED_DEMO_CANONICAL = 'gist.github.com/typelang-demos/vec2-utils';

/**
 * Computes a deterministic SHA-256 integrity hash over a virtual file tree map.
 * Uses UTF-8 canonical framing (`file:<path>\0<content>\0`) so Node and browser agree.
 */
export function computeFilesTreeSha256(files: Record<string, string>): string {
  const sortedPaths = Object.keys(files).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  let canonicalStream = '';
  for (const rel of sortedPaths) {
    canonicalStream += `file:${rel}\0${files[rel]}\0`;
  }
  return `sha256-${sha256Text(canonicalStream)}`;
}

/**
 * Walks direct manifest dependencies and transitive lockfile dependencies to
 * determine the set of reachable canonical package keys (used during pruning).
 */
export function collectReachableCanonicals(
  manifest: TypeLangManifest,
  lockfile: TypeLangLockfile
): Set<string> {
  const reachable = new Set<string>();
  const queue: string[] = [];

  for (const spec of Object.values(manifest.dependencies || {})) {
    try {
      const canonical = parseGitDependencySpec(spec).canonicalKey;
      if (!reachable.has(canonical)) {
        reachable.add(canonical);
        queue.push(canonical);
      }
    } catch {
      // Skip malformed unrelated dependency specs during pruning
    }
  }

  while (queue.length > 0) {
    const current = queue.shift()!;
    const pkg = lockfile.packages[current];
    if (!pkg?.dependencies) continue;
    for (const depVal of Object.values(pkg.dependencies)) {
      let depKey = depVal;
      try {
        depKey = parseGitDependencySpec(depVal).canonicalKey;
      } catch {
        // Already a canonical key rather than a raw dependency spec
      }
      if (!reachable.has(depKey)) {
        reachable.add(depKey);
        queue.push(depKey);
      }
    }
  }

  return reachable;
}
