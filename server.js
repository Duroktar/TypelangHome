// server.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import dns from "node:dns/promises";
import net from "node:net";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import express from "express";

// src/lang/sha256.ts
var K = new Uint32Array([
  1116352408,
  1899447441,
  3049323471,
  3921009573,
  961987163,
  1508970993,
  2453635748,
  2870763221,
  3624381080,
  310598401,
  607225278,
  1426881987,
  1925078388,
  2162078206,
  2614888103,
  3248222580,
  3835390401,
  4022224774,
  264347078,
  604807628,
  770255983,
  1249150122,
  1555081692,
  1996064986,
  2554220882,
  2821834349,
  2952996808,
  3210313671,
  3336571891,
  3584528711,
  113926993,
  338241895,
  666307205,
  773529912,
  1294757372,
  1396182291,
  1695183700,
  1986661051,
  2177026350,
  2456956037,
  2730485921,
  2820302411,
  3259730800,
  3345764771,
  3516065817,
  3600352804,
  4094571909,
  275423344,
  430227734,
  506948616,
  659060556,
  883997877,
  958139571,
  1322822218,
  1537002063,
  1747873779,
  1955562222,
  2024104815,
  2227730452,
  2361852424,
  2428436474,
  2756734187,
  3204031479,
  3329325298
]);
var textEncoder = new TextEncoder();
function sha256Bytes(data) {
  const bitLen = BigInt(data.length) * 8n;
  const zeroPadLen = (55 - data.length % 64 + 64) % 64;
  const totalLen = data.length + 1 + zeroPadLen + 8;
  const padded = new Uint8Array(totalLen);
  padded.set(data, 0);
  padded[data.length] = 128;
  const view = new DataView(padded.buffer);
  view.setBigUint64(totalLen - 8, bitLen, false);
  let h0 = 1779033703;
  let h1 = 3144134277;
  let h2 = 1013904242;
  let h3 = 2773480762;
  let h4 = 1359893119;
  let h5 = 2600822924;
  let h6 = 528734635;
  let h7 = 1541459225;
  const w = new Uint32Array(64);
  const rotr = (x, n) => x >>> n | x << 32 - n;
  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ w[i - 15] >>> 3;
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ w[i - 2] >>> 10;
      w[i] = w[i - 16] + s0 + w[i - 7] + s1 >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = e & f ^ ~e & g;
      const temp1 = h + S1 + ch + K[i] + w[i] >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = a & b ^ a & c ^ b & c;
      const temp2 = S0 + maj >>> 0;
      h = g;
      g = f;
      f = e;
      e = d + temp1 >>> 0;
      d = c;
      c = b;
      b = a;
      a = temp1 + temp2 >>> 0;
    }
    h0 = h0 + a >>> 0;
    h1 = h1 + b >>> 0;
    h2 = h2 + c >>> 0;
    h3 = h3 + d >>> 0;
    h4 = h4 + e >>> 0;
    h5 = h5 + f >>> 0;
    h6 = h6 + g >>> 0;
    h7 = h7 + h >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, "0")).join("");
}
function sha256Text(text) {
  return sha256Bytes(textEncoder.encode(text));
}

// src/lang/manifest.ts
var MANIFEST_FILENAMES = ["typelang.toml", "typelang.jsonc", "typelang.json"];
function parseJsonc(input, fileLabel = "typelang.jsonc") {
  const withoutBom = input.charCodeAt(0) === 65279 ? input.slice(1) : input;
  let out = "";
  let i = 0;
  const n = withoutBom.length;
  let line = 1;
  let col = 1;
  const advance = (count = 1) => {
    for (let k = 0; k < count && i < n; k++) {
      if (withoutBom[i] === "\n") {
        line++;
        col = 1;
      } else {
        col++;
      }
      i++;
    }
  };
  while (i < n) {
    const ch = withoutBom[i];
    if (ch === '"') {
      out += ch;
      advance();
      while (i < n) {
        const sCh = withoutBom[i];
        out += sCh;
        if (sCh === "\\" && i + 1 < n) {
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
    if (ch === "/" && withoutBom[i + 1] === "/") {
      advance(2);
      while (i < n && withoutBom[i] !== "\n") {
        advance();
      }
      continue;
    }
    if (ch === "/" && withoutBom[i + 1] === "*") {
      const startLine = line;
      const startCol = col;
      advance(2);
      let closed = false;
      while (i < n) {
        if (withoutBom[i] === "*" && withoutBom[i + 1] === "/") {
          advance(2);
          closed = true;
          break;
        }
        if (withoutBom[i] === "\n") {
          out += "\n";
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
  let clean = "";
  let inString = false;
  for (let j = 0; j < out.length; j++) {
    const ch = out[j];
    if (inString) {
      clean += ch;
      if (ch === "\\" && j + 1 < out.length) {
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
    if (ch === ",") {
      let k = j + 1;
      while (k < out.length && (out[k] === " " || out[k] === "	" || out[k] === "\r" || out[k] === "\n")) {
        k++;
      }
      if (out[k] === "}" || out[k] === "]") {
        continue;
      }
    }
    clean += ch;
  }
  try {
    return JSON.parse(clean);
  } catch (err) {
    throw new Error(`Invalid JSONC in ${fileLabel}: ${err?.message || String(err)}`);
  }
}
function splitTomlStatements(source) {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const statements = [];
  let buf = "";
  let bracketDepth = 0;
  let braceDepth = 0;
  for (const rawLine of lines) {
    const stripped = stripTomlComment(rawLine);
    if (!buf && stripped.trim() === "") continue;
    let inDq = false;
    let inSq = false;
    for (let i = 0; i < stripped.length; i++) {
      const ch = stripped[i];
      if (!inSq && ch === '"' && stripped[i - 1] !== "\\") {
        inDq = !inDq;
      } else if (!inDq && ch === "'") {
        inSq = !inSq;
      } else if (!inDq && !inSq) {
        if (ch === "[") bracketDepth++;
        else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
        else if (ch === "{") braceDepth++;
        else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
      }
    }
    buf = buf ? `${buf}
${stripped}` : stripped;
    if (bracketDepth === 0 && braceDepth === 0) {
      if (buf.trim()) statements.push(buf.trim());
      buf = "";
    }
  }
  if (buf.trim()) {
    statements.push(buf.trim());
  }
  return statements;
}
function stripTomlComment(line) {
  let inDq = false;
  let inSq = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (!inSq && ch === '"') {
      let backslashes = 0;
      for (let b = i - 1; b >= 0 && line[b] === "\\"; b--) backslashes++;
      if (backslashes % 2 === 0) inDq = !inDq;
    } else if (!inDq && ch === "'") {
      inSq = !inSq;
    } else if (!inDq && !inSq && ch === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}
function parseTomlKeyPath(raw) {
  const parts = [];
  let i = 0;
  const s = raw.trim();
  while (i < s.length) {
    while (i < s.length && (s[i] === " " || s[i] === "	")) i++;
    if (i >= s.length) break;
    if (s[i] === '"' || s[i] === "'") {
      const quote = s[i];
      i++;
      let val = "";
      while (i < s.length && s[i] !== quote) {
        if (quote === '"' && s[i] === "\\" && i + 1 < s.length) {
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
      let val = "";
      while (i < s.length && s[i] !== "." && s[i] !== " " && s[i] !== "	") {
        val += s[i];
        i++;
      }
      if (!val) throw new Error(`Invalid TOML key segment in: ${raw}`);
      parts.push(val);
    }
    while (i < s.length && (s[i] === " " || s[i] === "	")) i++;
    if (i < s.length) {
      if (s[i] === ".") {
        i++;
      } else {
        throw new Error(`Unexpected character '${s[i]}' in TOML key: ${raw}`);
      }
    }
  }
  return parts;
}
function decodeTomlEscape(ch) {
  switch (ch) {
    case "n":
      return "\n";
    case "r":
      return "\r";
    case "t":
      return "	";
    case "\\":
      return "\\";
    case '"':
      return '"';
    case "b":
      return "\b";
    case "f":
      return "\f";
    default:
      return ch;
  }
}
function findTopLevelEquals(stmt) {
  let inDq = false;
  let inSq = false;
  for (let i = 0; i < stmt.length; i++) {
    const ch = stmt[i];
    if (!inSq && ch === '"') {
      let backslashes = 0;
      for (let b = i - 1; b >= 0 && stmt[b] === "\\"; b--) backslashes++;
      if (backslashes % 2 === 0) inDq = !inDq;
    } else if (!inDq && ch === "'") {
      inSq = !inSq;
    } else if (!inDq && !inSq && ch === "=") {
      return i;
    }
  }
  return -1;
}
function splitTopLevelCommas(inner) {
  const items = [];
  let inDq = false;
  let inSq = false;
  let bracket = 0;
  let brace = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (!inSq && ch === '"') {
      let backslashes = 0;
      for (let b = i - 1; b >= 0 && inner[b] === "\\"; b--) backslashes++;
      if (backslashes % 2 === 0) inDq = !inDq;
    } else if (!inDq && ch === "'") {
      inSq = !inSq;
    } else if (!inDq && !inSq) {
      if (ch === "[") bracket++;
      else if (ch === "]") bracket--;
      else if (ch === "{") brace++;
      else if (ch === "}") brace--;
      else if (ch === "," && bracket === 0 && brace === 0) {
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
function parseTomlValue(raw) {
  const s = raw.trim();
  if (!s) throw new Error("Empty TOML value.");
  if (s === "true") return true;
  if (s === "false") return false;
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    let out = "";
    for (let i = 1; i < s.length - 1; i++) {
      if (s[i] === "\\" && i + 1 < s.length - 1) {
        out += decodeTomlEscape(s[i + 1]);
        i++;
      } else {
        out += s[i];
      }
    }
    return out;
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1);
  }
  if (s.startsWith("[") && s.endsWith("]")) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevelCommas(inner).map(parseTomlValue);
  }
  if (s.startsWith("{") && s.endsWith("}")) {
    const inner = s.slice(1, -1).trim();
    const obj = {};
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
  const numClean = s.replace(/_/g, "");
  if (/^[+-]?\d+(?:\.\d+)?$/.test(numClean)) {
    return Number(numClean);
  }
  throw new Error(`Unsupported TOML value: ${s}`);
}
function setNestedTomlKey(target, keyPath, value) {
  let cursor = target;
  for (let i = 0; i < keyPath.length - 1; i++) {
    const k = keyPath[i];
    if (cursor[k] === void 0 || typeof cursor[k] !== "object" || Array.isArray(cursor[k])) {
      cursor[k] = {};
    }
    cursor = cursor[k];
  }
  cursor[keyPath[keyPath.length - 1]] = value;
}
function parseToml(input, fileLabel = "typelang.toml") {
  const withoutBom = input.charCodeAt(0) === 65279 ? input.slice(1) : input;
  const statements = splitTomlStatements(withoutBom);
  const root = {};
  let currentSection = root;
  for (const stmt of statements) {
    if (stmt.startsWith("[[")) {
      if (!stmt.endsWith("]]")) {
        throw new Error(`${fileLabel}: Unclosed TOML array-of-tables header: ${stmt}`);
      }
      const keyPath2 = parseTomlKeyPath(stmt.slice(2, -2));
      let cursor = root;
      for (let i = 0; i < keyPath2.length - 1; i++) {
        const k = keyPath2[i];
        if (!cursor[k] || typeof cursor[k] !== "object") cursor[k] = {};
        cursor = cursor[k];
      }
      const leaf = keyPath2[keyPath2.length - 1];
      if (!Array.isArray(cursor[leaf])) cursor[leaf] = [];
      const item = {};
      cursor[leaf].push(item);
      currentSection = item;
      continue;
    }
    if (stmt.startsWith("[") && stmt.endsWith("]")) {
      const keyPath2 = parseTomlKeyPath(stmt.slice(1, -1));
      let cursor = root;
      for (const k of keyPath2) {
        if (!cursor[k] || typeof cursor[k] !== "object" || Array.isArray(cursor[k])) {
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
function validatePathAliasTarget(target) {
  if (!target || target.includes("\0")) {
    throw new Error(`Invalid path alias target '${target}'.`);
  }
  const normalized = target.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) {
    throw new Error(`Path alias target '${target}' must be project-relative.`);
  }
  const segments = normalized.split("/");
  if (segments.includes("..")) {
    throw new Error(`Path alias target '${target}' must not escape the project root ('..').`);
  }
}
function validateSafeSubdir(subdir) {
  const cleaned = subdir.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!cleaned) return "";
  if (cleaned.includes("\0") || /^[A-Za-z]:/.test(cleaned)) {
    throw new Error(`Unsafe dependency subdir '${subdir}'.`);
  }
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.some((p) => p === ".." || p === ".")) {
    throw new Error(`Dependency subdir '${subdir}' cannot contain '.' or '..'.`);
  }
  return parts.join("/");
}
function parseManifestText(text, format, fileLabel = format === "toml" ? "typelang.toml" : "typelang.jsonc") {
  const raw = format === "toml" ? parseToml(text, fileLabel) : parseJsonc(text, fileLabel);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${fileLabel}: Manifest root must be an object/table.`);
  }
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "app";
  const version = typeof raw.version === "string" && raw.version.trim() ? raw.version.trim() : "0.1.0";
  let typelang;
  if (raw.typelang !== void 0) {
    if (typeof raw.typelang !== "string" || !raw.typelang.trim()) {
      throw new Error(`${fileLabel}: "typelang" must be a non-empty version string.`);
    }
    typelang = raw.typelang.trim();
  }
  const entry = typeof raw.entry === "string" && raw.entry.trim() ? raw.entry.trim() : void 0;
  const vendor = typeof raw.vendor === "boolean" ? raw.vendor : void 0;
  let paths;
  if (raw.paths !== void 0) {
    if (!raw.paths || typeof raw.paths !== "object" || Array.isArray(raw.paths)) {
      throw new Error(`${fileLabel}: "paths" must be a key-value map.`);
    }
    paths = {};
    for (const [aliasPattern, targetPattern] of Object.entries(raw.paths)) {
      if (typeof targetPattern !== "string") {
        throw new Error(`${fileLabel}: path alias '${aliasPattern}' must map to a string.`);
      }
      validatePathAliasTarget(targetPattern);
      paths[aliasPattern] = targetPattern;
    }
  }
  let dependencies;
  if (raw.dependencies !== void 0) {
    if (!raw.dependencies || typeof raw.dependencies !== "object" || Array.isArray(raw.dependencies)) {
      throw new Error(`${fileLabel}: "dependencies" must be a map/table.`);
    }
    dependencies = {};
    for (const [alias, specRaw] of Object.entries(raw.dependencies)) {
      if (!alias || alias.includes("\0") || alias.includes("..")) {
        throw new Error(`${fileLabel}: Invalid dependency key '${alias}'.`);
      }
      if (typeof specRaw === "string") {
        dependencies[alias] = specRaw;
      } else if (specRaw && typeof specRaw === "object" && !Array.isArray(specRaw)) {
        const obj = specRaw;
        if (typeof obj.git !== "string" || !obj.git.trim()) {
          throw new Error(`${fileLabel}: Dependency '${alias}' object must specify a 'git' URL.`);
        }
        const table = { git: obj.git.trim() };
        if (typeof obj.tag === "string" && obj.tag.trim()) table.tag = obj.tag.trim();
        if (typeof obj.branch === "string" && obj.branch.trim()) table.branch = obj.branch.trim();
        if (typeof obj.rev === "string" && obj.rev.trim()) table.rev = obj.rev.trim();
        if (typeof obj.subdir === "string" && obj.subdir.trim()) {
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
function findManifestInHost(host, startDir) {
  let currentDir = host.resolvePath(startDir, ".");
  const visited = /* @__PURE__ */ new Set();
  while (currentDir && !visited.has(currentDir)) {
    visited.add(currentDir);
    const found = [];
    for (const filename of MANIFEST_FILENAMES) {
      const candidatePath = host.resolvePath(currentDir, filename);
      if (host.fileExists(candidatePath)) {
        found.push({
          filename,
          filePath: candidatePath,
          format: filename === "typelang.toml" ? "toml" : "jsonc"
        });
      }
    }
    if (found.length > 1) {
      throw new Error(
        `Multiple TypeLang manifest files found in '${currentDir}': ${found.map((f) => f.filename).join(", ")}. Keep only one root manifest.`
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
        manifest
      };
    }
    const parent = host.dirname(currentDir);
    if (!parent || parent === currentDir) break;
    currentDir = parent;
  }
  return null;
}
function validateGitCloneUrl(rawUrl) {
  const url = rawUrl.trim();
  if (!url) throw new Error("Git repository URL cannot be empty.");
  if (url.startsWith("-")) {
    throw new Error(`Rejected unsafe Git URL starting with '-': ${url}`);
  }
  if (/[\x00-\x1f\x7f\s]/.test(url)) {
    throw new Error(`Rejected invalid control/whitespace characters in Git URL: ${url}`);
  }
  const lower = url.toLowerCase();
  const isAllowedScheme = lower.startsWith("https://") || lower.startsWith("ssh://") || lower.startsWith("git://") || lower.startsWith("file://") || /^git@[a-zA-Z0-9._-]+:[a-zA-Z0-9._~/-]+$/.test(url) || /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//.test(lower);
  if (!isAllowedScheme) {
    throw new Error(
      `Unsupported Git URL scheme in '${url}'. Allowed schemes: https://, ssh://, git://, git@host:path, or host shorthand like github.com/org/repo or gist.github.com/user/id.`
    );
  }
  return url;
}
function parseGitDependencySpec(spec) {
  let rawGit = typeof spec === "string" ? spec.trim() : spec.git.trim();
  let explicitSubdir = typeof spec === "string" ? void 0 : spec.subdir;
  let explicitRef;
  if (typeof spec !== "string") {
    if (spec.rev) explicitRef = { kind: "rev", value: spec.rev.trim() };
    else if (spec.tag) explicitRef = { kind: "tag", value: spec.tag.trim() };
    else if (spec.branch) explicitRef = { kind: "branch", value: spec.branch.trim() };
  }
  if (!rawGit || rawGit.startsWith("-")) {
    throw new Error(`Invalid Git dependency specifier '${rawGit}'.`);
  }
  const protoIdx = rawGit.indexOf("://");
  const subdirSearchStart = protoIdx !== -1 ? protoIdx + 3 : 0;
  const doubleSlashIdx = rawGit.indexOf("//", subdirSearchStart);
  if (doubleSlashIdx !== -1) {
    const rawSubdir = rawGit.slice(doubleSlashIdx + 2).trim();
    rawGit = rawGit.slice(0, doubleSlashIdx);
    if (!explicitSubdir && rawSubdir) {
      explicitSubdir = rawSubdir;
    }
  }
  if (!explicitRef) {
    const hashIdx = rawGit.indexOf("#");
    if (hashIdx !== -1) {
      const refVal = rawGit.slice(hashIdx + 1).trim();
      rawGit = rawGit.slice(0, hashIdx);
      if (refVal) {
        explicitRef = {
          kind: /^[0-9a-f]{7,40}$/i.test(refVal) ? "rev" : "auto",
          value: refVal
        };
      }
    } else {
      const schemeSplit = rawGit.indexOf("://");
      const searchStart = schemeSplit !== -1 ? schemeSplit + 3 : rawGit.startsWith("git@") ? 4 : 0;
      const atIdx = rawGit.indexOf("@", searchStart);
      if (atIdx !== -1) {
        const refVal = rawGit.slice(atIdx + 1).trim();
        rawGit = rawGit.slice(0, atIdx);
        if (refVal) {
          explicitRef = {
            kind: /^[0-9a-f]{7,40}$/i.test(refVal) ? "rev" : "auto",
            value: refVal
          };
        }
      }
    }
  }
  let cloneUrl;
  let canonicalKey;
  let subpath;
  if (/^(https?|ssh|git|file):\/\//i.test(rawGit)) {
    cloneUrl = validateGitCloneUrl(rawGit);
    const noProto = cloneUrl.replace(/^[a-zA-Z]+:\/\//, "").replace(/\.git$/i, "").replace(/^\/+|\/+$/g, "");
    canonicalKey = validateSafeSubdir(noProto);
  } else if (/^git@[^:]+:/i.test(rawGit)) {
    cloneUrl = validateGitCloneUrl(rawGit);
    const normalized = rawGit.slice(4).replace(":", "/").replace(/\.git$/i, "").replace(/^\/+|\/+$/g, "");
    canonicalKey = validateSafeSubdir(normalized);
  } else {
    const clean = rawGit.replace(/\.git$/i, "").replace(/^\/+|\/+$/g, "");
    const parts = clean.split("/").filter(Boolean);
    const isGistRoot = parts[0]?.toLowerCase() === "gist.github.com";
    const minSegments = isGistRoot ? 2 : 3;
    if (parts.length < minSegments || !parts[0].includes(".")) {
      throw new Error(
        `Invalid Git dependency path '${rawGit}'. Expected 'host/owner/repo' (e.g. 'github.com/org/repo' or 'gist.github.com/user/id') or full Git URL.`
      );
    }
    const rootPartCount = isGistRoot && parts.length === 2 ? 2 : 3;
    const repoRoot = parts.slice(0, rootPartCount).join("/");
    canonicalKey = repoRoot;
    cloneUrl = validateGitCloneUrl(`https://${repoRoot}.git`);
    if (parts.length > rootPartCount) {
      subpath = parts.slice(rootPartCount).join("/");
    }
  }
  const repoLeaf = canonicalKey.split("/").filter(Boolean).pop() || "pkg";
  const defaultAlias = canonicalKey.startsWith("gist.github.com/") && /^[0-9a-f]{12,}$/i.test(repoLeaf) ? `gist_${repoLeaf.slice(0, 8)}` : repoLeaf.replace(/[^a-zA-Z0-9_]/g, "_");
  return {
    canonicalKey,
    cloneUrl,
    requestedRef: explicitRef,
    subdir: explicitSubdir ? validateSafeSubdir(explicitSubdir) : void 0,
    subpath,
    defaultAlias: /^[a-zA-Z_]/.test(defaultAlias) ? defaultAlias : `pkg_${defaultAlias}`
  };
}
function computeFilesTreeSha256(files) {
  const sortedPaths = Object.keys(files).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  let canonicalStream = "";
  for (const rel of sortedPaths) {
    canonicalStream += `file:${rel}\0${files[rel]}\0`;
  }
  return `sha256-${sha256Text(canonicalStream)}`;
}

// server.ts
function createNodeManifestHost() {
  return {
    readFile(targetPath) {
      try {
        return fs.readFileSync(targetPath, "utf8");
      } catch {
        return null;
      }
    },
    fileExists(targetPath) {
      try {
        return fs.existsSync(targetPath) && fs.statSync(targetPath).isFile();
      } catch {
        return false;
      }
    },
    resolvePath(basePath, relativePath) {
      return path.resolve(basePath, relativePath);
    },
    dirname(targetPath) {
      return path.dirname(targetPath);
    }
  };
}
var execFileAsync = promisify(execFile);
var PORT = Number(process.env.PORT) || 3e3;
var MAX_CLONE_FILES = 120;
var MAX_TOTAL_BYTES = 1024 * 1024;
var GIT_TIMEOUT_MS = 15e3;
function isPrivateOrReservedIp(ip) {
  const cleaned = ip.toLowerCase();
  if (cleaned.startsWith("::ffff:")) {
    return isPrivateOrReservedIp(cleaned.slice(7));
  }
  const family = net.isIP(cleaned);
  if (family === 4) {
    const parts = cleaned.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0) return true;
    if (a >= 224) return true;
    return false;
  }
  if (family === 6) {
    if (cleaned === "::" || cleaned === "::1") return true;
    if (cleaned.startsWith("fc") || cleaned.startsWith("fd")) return true;
    if (/^fe[89ab]/i.test(cleaned)) return true;
    if (cleaned.startsWith("ff")) return true;
    return false;
  }
  return true;
}
function assertSpecSchemeAndCredentials(rawSpec) {
  const rawGit = (typeof rawSpec === "string" ? rawSpec : rawSpec.git).trim();
  if (!rawGit) {
    throw new Error("Invalid empty Git dependency specifier.");
  }
  if (rawGit.startsWith("-")) {
    throw new Error(`Rejected unsafe Git specifier '${rawGit}'.`);
  }
  if (/[\x00-\x1f\x7f\s]/.test(rawGit)) {
    throw new Error(`Rejected invalid control/whitespace characters in Git URL.`);
  }
  if (/^git@/i.test(rawGit)) {
    throw new Error("Only public https:// Git URLs or host shorthand (e.g. github.com/org/repo or gist.github.com/user/id) are permitted by the browser fetch proxy.");
  }
  const schemeMatch = rawGit.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme !== "https") {
      throw new Error(`Only public https:// Git URLs are permitted by the browser fetch proxy (got '${scheme}:').`);
    }
    const baseWithoutFragmentOrRef = rawGit.split("#")[0];
    let u;
    try {
      u = new URL(baseWithoutFragmentOrRef);
    } catch {
      throw new Error(`Invalid repository URL: '${rawGit}'.`);
    }
    if (u.username || u.password) {
      throw new Error("Embedded credentials in Git URLs are not permitted.");
    }
  }
}
async function assertSafeRemoteHttpsUrl(rawUrl) {
  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid repository URL: '${rawUrl}'.`);
  }
  if (parsedUrl.protocol !== "https:") {
    throw new Error(`Only public https:// Git URLs are permitted by the browser fetch proxy (got '${parsedUrl.protocol}').`);
  }
  if (parsedUrl.username || parsedUrl.password) {
    throw new Error("Embedded credentials in Git URLs are not permitted.");
  }
  const host = parsedUrl.hostname.toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localhost")) {
    throw new Error(`Rejected restricted host '${host}'.`);
  }
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error(`Rejected private or loopback IP address '${host}'.`);
    }
    return parsedUrl;
  }
  let records;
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
async function runSafeGit(args, cwd) {
  try {
    const { stdout } = await execFileAsync(
      "git",
      [
        "--no-pager",
        "-c",
        "protocol.file.allow=never",
        "-c",
        "protocol.ext.allow=never",
        "-c",
        "core.symlinks=false",
        "-c",
        "submodule.recurse=false",
        ...args
      ],
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 2 * 1024 * 1024,
        env: {
          PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
          GIT_TERMINAL_PROMPT: "0",
          GIT_CONFIG_NOSYSTEM: "1"
        }
      }
    );
    return stdout.trim();
  } catch (err) {
    const errObj = err;
    const stderr = String(errObj?.stderr ?? errObj?.message ?? "").trim();
    if (/could not read Username|unable to read askpass|Authentication failed|could not read Password/i.test(stderr)) {
      throw new Error(
        "Repository not found or requires authentication. The browser proxy only supports public GitHub repositories and GitHub Gists."
      );
    }
    if (/Repository not found|not found/i.test(stderr)) {
      throw new Error(
        "Remote Git repository or Gist was not found. Verify the URL is correct and publicly accessible."
      );
    }
    throw new Error(stderr || `git ${args[0]} failed`);
  }
}
function collectCleanTextTree(rootDir) {
  const files = {};
  let totalFiles = 0;
  let totalBytes = 0;
  const walk = (dir, relPrefix) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules" || entry.name === ".typelang-integrity") {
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
        files[rel] = buf.toString("utf8");
      }
    }
  };
  walk(rootDir, "");
  return files;
}
function copyTreeWithoutSymlinks(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === "node_modules" || entry.name === ".typelang-integrity") continue;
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
async function resolveGitSpecToPackages(rootSpec, visited = /* @__PURE__ */ new Map(), depth = 0) {
  if (depth > 4) {
    throw new Error("Transitive dependency depth exceeded maximum limit (4).");
  }
  assertSpecSchemeAndCredentials(rootSpec);
  const parsed = parseGitDependencySpec(rootSpec);
  if (visited.has(parsed.canonicalKey)) {
    return [];
  }
  if (!parsed.cloneUrl.toLowerCase().startsWith("https://")) {
    throw new Error(`Only public https:// Git URLs are permitted by the browser fetch proxy.`);
  }
  const normalizedHttpsUrl = parsed.cloneUrl;
  await assertSafeRemoteHttpsUrl(normalizedHttpsUrl);
  const requestedRefVal = parsed.requestedRef?.value?.trim();
  if (requestedRefVal && requestedRefVal.startsWith("-")) {
    throw new Error(`Rejected unsafe Git ref '${requestedRefVal}'.`);
  }
  let commitSha = null;
  const refKind = parsed.requestedRef?.kind;
  if (requestedRefVal && (refKind === "rev" || refKind === "auto") && /^[0-9a-f]{40}$/i.test(requestedRefVal)) {
    commitSha = requestedRefVal.toLowerCase();
  } else if (requestedRefVal) {
    if (refKind === "tag" || refKind === "auto") {
      const out = await runSafeGit(["ls-remote", "--tags", "--refs", "--", normalizedHttpsUrl, requestedRefVal]);
      const sha = out.split(/\s+/)[0];
      if (sha) commitSha = sha.toLowerCase();
    }
    if (!commitSha && (refKind === "branch" || refKind === "auto")) {
      const out = await runSafeGit(["ls-remote", "--heads", "--", normalizedHttpsUrl, requestedRefVal]);
      const sha = out.split(/\s+/)[0];
      if (sha) commitSha = sha.toLowerCase();
    }
    if (!commitSha && refKind === "auto") {
      const out = await runSafeGit(["ls-remote", "--", normalizedHttpsUrl, requestedRefVal]);
      const sha = out.split(/\s+/)[0];
      if (sha) commitSha = sha.toLowerCase();
    }
  }
  if (!commitSha && (!requestedRefVal || refKind !== "rev")) {
    const headOut = await runSafeGit(["ls-remote", "--", normalizedHttpsUrl, "HEAD"]);
    commitSha = headOut.split(/\s+/)[0]?.toLowerCase() || null;
    if (!commitSha) {
      const headsOut = await runSafeGit(["ls-remote", "--heads", "--", normalizedHttpsUrl]);
      commitSha = headsOut.split(/\s+/)[0]?.toLowerCase() || null;
    }
  }
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "typelang-proxy-"));
  const cloneDir = path.join(tmpRoot, "repo");
  const exportDir = path.join(tmpRoot, "clean");
  try {
    const isShortRev = Boolean(requestedRefVal && refKind === "rev" && !/^[0-9a-f]{40}$/i.test(requestedRefVal));
    const canShallowBranchOrHead = !isShortRev && (!commitSha || refKind === "branch" || refKind === "tag" || !requestedRefVal);
    if (canShallowBranchOrHead && requestedRefVal && refKind !== "rev") {
      await runSafeGit(["clone", "--quiet", "--depth", "1", "--branch", requestedRefVal, "--", normalizedHttpsUrl, cloneDir]);
    } else if (canShallowBranchOrHead && !requestedRefVal) {
      await runSafeGit(["clone", "--quiet", "--depth", "1", "--", normalizedHttpsUrl, cloneDir]);
    } else {
      await runSafeGit(["clone", "--quiet", "--", normalizedHttpsUrl, cloneDir]);
      const checkoutTarget = isShortRev ? requestedRefVal : commitSha || "HEAD";
      if (checkoutTarget.startsWith("-")) {
        throw new Error(`Rejected unsafe revision '${checkoutTarget}'.`);
      }
      await runSafeGit(["-c", "advice.detachedHead=false", "checkout", "--quiet", "--force", checkoutTarget], cloneDir);
    }
    const actualCommit = (await runSafeGit(["rev-parse", "HEAD"], cloneDir)).toLowerCase();
    copyTreeWithoutSymlinks(cloneDir, exportDir);
    const files = collectCleanTextTree(exportDir);
    const integrity = computeFilesTreeSha256(files);
    let nestedDeps;
    const transitiveMap = {};
    try {
      const subRoot = parsed.subdir ? path.resolve(exportDir, validateSafeSubdir(parsed.subdir)) : exportDir;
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
    }
    const payload = {
      canonical: parsed.canonicalKey,
      url: normalizedHttpsUrl,
      requestedRef: requestedRefVal,
      commit: actualCommit,
      subdir: parsed.subdir,
      integrity,
      files,
      dependencies: Object.keys(transitiveMap).length > 0 ? transitiveMap : void 0
    };
    visited.set(parsed.canonicalKey, payload);
    const results = [payload];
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
async function createAppServer() {
  const app = express();
  app.use(express.json({ limit: "64kb" }));
  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", service: "typelang-proxy" });
  });
  app.post("/api/packages/resolve", async (req, res) => {
    try {
      const body = req.body;
      if (!body || typeof body !== "object") {
        res.status(400).json({ error: "Request body must be a JSON object." });
        return;
      }
      const rawSpec = body.spec;
      if (typeof rawSpec === "string") {
        if (!rawSpec.trim() || rawSpec.length > 512) {
          res.status(400).json({ error: "Package specifier must be a non-empty string under 512 characters." });
          return;
        }
      } else if (rawSpec && typeof rawSpec === "object" && typeof rawSpec.git === "string") {
        if (!rawSpec.git.trim() || rawSpec.git.length > 512) {
          res.status(400).json({ error: "Dependency object must include a valid git URL string." });
          return;
        }
      } else {
        res.status(400).json({ error: 'Missing valid "spec" parameter (Git repo URL or GitHub Gist).' });
        return;
      }
      assertSpecSchemeAndCredentials(rawSpec);
      const parsedRoot = parseGitDependencySpec(rawSpec);
      const packages = await resolveGitSpecToPackages(rawSpec);
      res.json({
        rootCanonical: parsedRoot.canonicalKey,
        defaultAlias: parsedRoot.defaultAlias,
        packages
      });
    } catch (err) {
      const message = err?.message || "Failed to resolve remote Git repository.";
      const status = /Rejected|Invalid|Only public|not permitted|Unsafe|Unsupported|cannot be empty/i.test(message) ? 400 : /not found|requires authentication/i.test(message) ? 404 : 502;
      res.status(status).json({ error: message });
    }
  });
  app.post("/api/packages/check-outdated", async (req, res) => {
    try {
      const body = req.body;
      if (!body || typeof body !== "object" || !Array.isArray(body.specs)) {
        res.status(400).json({ error: 'Request body must include a "specs" array.' });
        return;
      }
      if (body.specs.length > 32) {
        res.status(400).json({ error: "Too many dependencies in one check (max 32)." });
        return;
      }
      const results = [];
      for (const item of body.specs) {
        const alias = typeof item?.alias === "string" ? item.alias : void 0;
        const rawSpec = item?.spec;
        if (!rawSpec || typeof rawSpec !== "string" && (typeof rawSpec !== "object" || typeof rawSpec.git !== "string")) {
          results.push({ alias, error: "Invalid dependency spec." });
          continue;
        }
        try {
          assertSpecSchemeAndCredentials(rawSpec);
          const parsed = parseGitDependencySpec(rawSpec);
          if (!parsed.cloneUrl.toLowerCase().startsWith("https://")) {
            throw new Error("Only public https:// Git URLs are permitted by the browser fetch proxy.");
          }
          await assertSafeRemoteHttpsUrl(parsed.cloneUrl);
          const requestedRefVal = parsed.requestedRef?.value?.trim();
          if (requestedRefVal && requestedRefVal.startsWith("-")) {
            throw new Error(`Rejected unsafe Git ref '${requestedRefVal}'.`);
          }
          let latestCommit = null;
          const refKind = parsed.requestedRef?.kind;
          if (requestedRefVal && (refKind === "rev" || refKind === "auto") && /^[0-9a-f]{40}$/i.test(requestedRefVal)) {
            latestCommit = requestedRefVal.toLowerCase();
          } else if (requestedRefVal) {
            if (refKind === "tag" || refKind === "auto") {
              const out = await runSafeGit(["ls-remote", "--tags", "--refs", "--", parsed.cloneUrl, requestedRefVal]);
              latestCommit = out.split(/\s+/)[0]?.toLowerCase() || null;
            }
            if (!latestCommit && (refKind === "branch" || refKind === "auto")) {
              const out = await runSafeGit(["ls-remote", "--heads", "--", parsed.cloneUrl, requestedRefVal]);
              latestCommit = out.split(/\s+/)[0]?.toLowerCase() || null;
            }
            if (!latestCommit && refKind === "auto") {
              const out = await runSafeGit(["ls-remote", "--", parsed.cloneUrl, requestedRefVal]);
              latestCommit = out.split(/\s+/)[0]?.toLowerCase() || null;
            }
          }
          if (!latestCommit && (!requestedRefVal || refKind !== "rev")) {
            const headOut = await runSafeGit(["ls-remote", "--", parsed.cloneUrl, "HEAD"]);
            latestCommit = headOut.split(/\s+/)[0]?.toLowerCase() || null;
            if (!latestCommit) {
              const headsOut = await runSafeGit(["ls-remote", "--heads", "--", parsed.cloneUrl]);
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
            latestCommit
          });
        } catch (itemErr) {
          const message = itemErr?.message || "Failed to check remote commit.";
          if (/Rejected|Only public|not permitted|Unsafe/i.test(message)) {
            res.status(400).json({ error: message });
            return;
          }
          results.push({ alias, error: message });
        }
      }
      res.json({ results });
    } catch (err) {
      res.status(502).json({ error: err?.message || "Failed to check outdated packages." });
    }
  });
  const publicDownloadsDir = path.resolve(process.cwd(), "public", "downloads");
  const distDownloadsDir = path.resolve(process.cwd(), "dist", "downloads");
  const getDownloadsDir = () => fs.existsSync(publicDownloadsDir) ? publicDownloadsDir : distDownloadsDir;
  app.get("/api/extension/vsix", (req, res) => {
    try {
      const dir = getDownloadsDir();
      const manifestPath = path.join(dir, "extension-manifest.json");
      if (!fs.existsSync(manifestPath)) {
        res.status(404).json({ error: "Extension release manifest not found." });
        return;
      }
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      const rawFilename = path.basename(String(manifest.filename || ""));
      if (!rawFilename.endsWith(".vsix")) {
        res.status(400).json({ error: "Invalid .vsix filename in release manifest." });
        return;
      }
      const vsixPath = path.join(dir, rawFilename);
      if (!fs.existsSync(vsixPath)) {
        res.status(404).json({ error: `Release archive ${rawFilename} not found.` });
        return;
      }
      const bytes = fs.readFileSync(vsixPath);
      res.setHeader("Cache-Control", "no-store");
      if (req.query.encoding === "base64") {
        res.json({
          filename: rawFilename,
          version: manifest.version,
          sizeBytes: bytes.length,
          sha256: manifest.sha256,
          base64: bytes.toString("base64")
        });
        return;
      }
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Length", String(bytes.length));
      res.send(bytes);
    } catch (err) {
      res.status(500).json({ error: err?.message || "Failed to read .vsix package." });
    }
  });
  const ALLOWED_NATIVE_IDS = /* @__PURE__ */ new Set(["linux-x64", "wasm-wasi", "wasm-js", "wasm-js-loader"]);
  app.get("/api/compiler/native/:id", (req, res) => {
    const artifactId = String(req.params.id || "").toLowerCase();
    if (!ALLOWED_NATIVE_IDS.has(artifactId)) {
      res.status(400).json({ error: "Unsupported native artifact id." });
      return;
    }
    try {
      const dir = getDownloadsDir();
      const manifestPath = path.join(dir, "native-manifest.json");
      if (!fs.existsSync(manifestPath)) {
        res.status(404).json({ error: "Native compiler release manifest not found." });
        return;
      }
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      const entry = artifactId === "wasm-js-loader" ? manifest?.artifacts?.["wasm-js"] : manifest?.artifacts?.[artifactId];
      const rawFilename = path.basename(
        String(artifactId === "wasm-js-loader" ? entry?.loaderFilename || "" : entry?.filename || "")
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
      res.setHeader("Cache-Control", "no-store");
      if (req.query.encoding === "base64") {
        res.json({
          id: artifactId,
          filename: rawFilename,
          version: manifest.version,
          sizeBytes: bytes.length,
          sha256: artifactId === "wasm-js-loader" ? void 0 : entry?.sha256,
          base64: bytes.toString("base64")
        });
        return;
      }
      const contentType = rawFilename.endsWith(".wasm") ? "application/wasm" : rawFilename.endsWith(".mjs") ? "text/javascript; charset=utf-8" : "application/octet-stream";
      res.setHeader("Content-Type", contentType);
      res.setHeader("Content-Disposition", `attachment; filename="${rawFilename}"`);
      res.setHeader("Content-Length", String(bytes.length));
      res.send(bytes);
    } catch (err) {
      res.status(500).json({ error: err?.message || "Failed to read native compiler artifact." });
    }
  });
  const ALLOWED_COMPILER_OS = /* @__PURE__ */ new Set(["linux", "macos", "windows"]);
  app.get("/api/compiler/:os", (req, res) => {
    const osId = String(req.params.os || "").toLowerCase();
    if (!ALLOWED_COMPILER_OS.has(osId)) {
      res.status(400).json({ error: "Unsupported platform. Expected linux, macos, or windows." });
      return;
    }
    try {
      const dir = getDownloadsDir();
      const manifestPath = path.join(dir, "compiler-manifest.json");
      if (!fs.existsSync(manifestPath)) {
        res.status(404).json({ error: "Compiler release manifest not found." });
        return;
      }
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      const entry = manifest?.platforms?.[osId];
      if (!entry || typeof entry.filename !== "string") {
        res.status(404).json({ error: `No compiler bundle found for platform '${osId}'.` });
        return;
      }
      const expectedExt = osId === "windows" ? ".zip" : ".tar.gz";
      const rawFilename = path.basename(entry.filename);
      if (!rawFilename.endsWith(expectedExt)) {
        res.status(400).json({ error: "Invalid compiler archive filename in release manifest." });
        return;
      }
      const resolvedDir = path.resolve(dir);
      const archivePath = path.resolve(resolvedDir, rawFilename);
      if (!archivePath.startsWith(resolvedDir + path.sep)) {
        res.status(400).json({ error: "Invalid compiler archive path." });
        return;
      }
      if (!fs.existsSync(archivePath)) {
        res.status(404).json({ error: `Release archive ${rawFilename} not found.` });
        return;
      }
      const bytes = fs.readFileSync(archivePath);
      res.setHeader("Cache-Control", "no-store");
      if (req.query.encoding === "base64") {
        res.json({
          platform: osId,
          filename: rawFilename,
          version: manifest.version,
          sizeBytes: bytes.length,
          sha256: entry.sha256,
          base64: bytes.toString("base64")
        });
        return;
      }
      res.setHeader("Content-Type", expectedExt === ".zip" ? "application/zip" : "application/gzip");
      res.setHeader("Content-Disposition", `attachment; filename="${rawFilename}"`);
      res.setHeader("Content-Length", String(bytes.length));
      res.send(bytes);
    } catch (err) {
      res.status(500).json({ error: err?.message || "Failed to read compiler bundle." });
    }
  });
  const staticDownloadsOptions = {
    fallthrough: false,
    setHeaders: (res, filePath) => {
      if (filePath.endsWith(".vsix")) {
        res.setHeader("Content-Type", "application/octet-stream");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${path.basename(filePath)}"`
        );
      } else if (filePath.endsWith(".tar.gz")) {
        res.setHeader("Content-Type", "application/gzip");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${path.basename(filePath)}"`
        );
      } else if (filePath.endsWith(".zip")) {
        res.setHeader("Content-Type", "application/zip");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${path.basename(filePath)}"`
        );
      } else if (filePath.endsWith(".wasm")) {
        res.setHeader("Content-Type", "application/wasm");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${path.basename(filePath)}"`
        );
      } else if (filePath.endsWith(".mjs")) {
        res.setHeader("Content-Type", "text/javascript; charset=utf-8");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${path.basename(filePath)}"`
        );
      } else if (path.basename(filePath).startsWith("typelang-native-")) {
        res.setHeader("Content-Type", "application/octet-stream");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${path.basename(filePath)}"`
        );
      } else if (filePath.endsWith(".json")) {
        res.setHeader("Cache-Control", "no-store");
      }
    }
  };
  app.use("/downloads", (req, res, next) => {
    const dir = getDownloadsDir();
    express.static(dir, staticDownloadsOptions)(req, res, (err) => {
      if (err) {
        res.status(err.status === 404 ? 404 : 500).json({ error: "Download artifact not found." });
        return;
      }
      next();
    });
  });
  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }
  return app;
}
var isMainEntry = typeof process !== "undefined" && Array.isArray(process.argv) && process.argv[1] && (process.argv[1].endsWith("server.ts") || process.argv[1].endsWith("server.js"));
if (isMainEntry) {
  createAppServer().then((app) => {
    app.listen(PORT, "0.0.0.0", () => {
      console.log(`TypeLang server listening on http://0.0.0.0:${PORT}`);
    });
  }).catch((err) => {
    console.error("Failed to start TypeLang server:", err);
    process.exit(1);
  });
}
export {
  createAppServer
};
