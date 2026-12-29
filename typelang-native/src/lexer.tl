// ============================================================================
// typelang-native :: Fast Span-Indexed Lexer (1:1 parity with src/lang/lexer.ts)
// Uses 256-byte chunking so runtime char_code stays O(1) even on large files.
// ============================================================================
import String;
import Array;
import Map;
import "./types".{ Tok, Diag, mkDiag };

export type LexResult = {
  tokens: Tok[],
  diags: Diag[]
};

function isDigitCode(c: number): boolean {
  return c >= 48 && c <= 57;
}

function isAlphaCode(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c == 95;
}

function isAlphaNumCode(c: number): boolean {
  return isAlphaCode(c) || isDigitCode(c);
}

function isSpaceCode(c: number): boolean {
  return c == 32 || c == 9 || c == 10 || c == 13 || c == 11 || c == 12;
}

function isSingleCharSym(c: number): boolean {
  // {}()[]:;,.|?=+-*/%<>!
  return (
    c == 123 || c == 125 || c == 40 || c == 41 || c == 91 || c == 93 ||
    c == 58 || c == 59 || c == 44 || c == 46 || c == 124 || c == 63 ||
    c == 61 || c == 43 || c == 45 || c == 42 || c == 47 || c == 37 ||
    c == 60 || c == 62 || c == 33
  );
}

function trimStartWs(s: string): string {
  let n = String.len(s);
  let mut i = 0;
  while (i < n && isSpaceCode(char_code(s, i))) {
    i = i + 1;
  }
  return i == 0 ? s : String.substring(s, i, n);
}

function makeChunks(src: string, n: number): string[] {
  if (n <= 256) {
    return [src];
  }
  let mut chunks: string[] = [];
  let mut off = 0;
  while (off < n) {
    let end = off + 256 < n ? off + 256 : n;
    chunks.push(String.substring(src, off, end));
    off = end;
  }
  return chunks;
}

function codeAt(chunks: string[], idx: number): number {
  let rem = idx % 256;
  let ci = (idx - rem) / 256;
  return char_code(chunks[ci], rem);
}

function sliceRange(chunks: string[], src: string, n: number, start: number, end: number): string {
  if (end <= start) {
    return "";
  }
  if (n <= 256) {
    return String.substring(src, start, end);
  }
  let mut parts: string[] = [];
  let mut pos = start;
  while (pos < end) {
    let rem = pos % 256;
    let ci = (pos - rem) / 256;
    let chunkEnd = pos - rem + 256;
    let stop = end < chunkEnd ? end : chunkEnd;
    parts.push(String.substring(chunks[ci], rem, stop - (ci * 256)));
    pos = stop;
  }
  return Array.len(parts) == 1 ? parts[0] : Array.join(parts, "");
}

function buildKeywordMap(): Map {
  let m = Map.new();
  let _0 = Map.set(m, "module", true);
  let _1 = Map.set(m, "export", true);
  let _2 = Map.set(m, "import", true);
  let _3 = Map.set(m, "extern", true);
  let _4 = Map.set(m, "as", true);
  let _5 = Map.set(m, "type", true);
  let _6 = Map.set(m, "function", true);
  let _7 = Map.set(m, "fn", true);
  let _8 = Map.set(m, "match", true);
  let _9 = Map.set(m, "if", true);
  let _10 = Map.set(m, "return", true);
  let _11 = Map.set(m, "else", true);
  let _12 = Map.set(m, "then", true);
  let _13 = Map.set(m, "mut", true);
  let _14 = Map.set(m, "true", true);
  let _15 = Map.set(m, "false", true);
  let _16 = Map.set(m, "let", true);
  let _17 = Map.set(m, "self", true);
  let _18 = Map.set(m, "for", true);
  let _19 = Map.set(m, "while", true);
  let _20 = Map.set(m, "switch", true);
  let _21 = Map.set(m, "case", true);
  let _22 = Map.set(m, "default", true);
  let _23 = Map.set(m, "in", true);
  let _24 = Map.set(m, "break", true);
  let _25 = Map.set(m, "continue", true);
  let _26 = Map.set(m, "do", true);
  let _27 = Map.set(m, "where", true);
  let _28 = Map.set(m, "pure", true);
  let _29 = Map.set(m, "const", true);
  let _30 = Map.set(m, "null", true);
  return m;
}

export function tokenizeSource(src: string): LexResult {
  let kwMap = buildKeywordMap();
  let mut tokens: Tok[] = [];
  let mut diags: Diag[] = [];
  let mut i = 0;
  let mut line = 1;
  let mut col = 1;
  let n = String.len(src);
  let chunks = makeChunks(src, n);
  let mut pendingDoc = "";
  let mut newlinesSinceComment = 0;

  while (i < n) {
    let ch = codeAt(chunks, i);

    // Whitespace
    if (isSpaceCode(ch)) {
      if (ch == 10) {
        line = line + 1;
        col = 1;
        newlinesSinceComment = newlinesSinceComment + 1;
        if (newlinesSinceComment > 1) {
          pendingDoc = "";
        }
      } else {
        col = col + 1;
      }
      i = i + 1;
      continue;
    }

    // Line comments // and /// doc comments
    if (ch == 47 && i + 1 < n && codeAt(chunks, i + 1) == 47) {
      let isDoc = i + 2 < n && codeAt(chunks, i + 2) == 47 && (i + 3 >= n || codeAt(chunks, i + 3) != 47);
      i = i + 2;
      col = col + 2;
      let bodyStart = i + 1;
      while (i < n && codeAt(chunks, i) != 10) {
        i = i + 1;
        col = col + 1;
      }
      if (isDoc && bodyStart <= i) {
        let rawDoc = trimStartWs(sliceRange(chunks, src, n, bodyStart, i));
        pendingDoc = pendingDoc == "" ? rawDoc : (pendingDoc + "\n" + rawDoc);
      }
      newlinesSinceComment = 0;
      continue;
    }

    // Block comments /* ... */ and /** ... */ doc comments
    if (ch == 47 && i + 1 < n && codeAt(chunks, i + 1) == 42) {
      let startPos = i;
      let startLine = line;
      let startCol = col;
      let isDoc = i + 2 < n && codeAt(chunks, i + 2) == 42 && (i + 3 >= n || codeAt(chunks, i + 3) != 42);
      i = i + 2;
      col = col + 2;
      let mut closed = false;
      while (i + 1 < n) {
        let c0 = codeAt(chunks, i);
        let c1 = codeAt(chunks, i + 1);
        if (c0 == 42 && c1 == 47) {
          i = i + 2;
          col = col + 2;
          closed = true;
          break;
        }
        if (c0 == 10) {
          line = line + 1;
          col = 1;
        } else {
          col = col + 1;
        }
        i = i + 1;
      }
      if (!closed) {
        if (i < n && codeAt(chunks, i) == 10) {
          line = line + 1;
          col = 1;
        } else if (i < n) {
          col = col + 1;
        }
        diags.push(mkDiag("error", startLine, startCol, line, col, "lex", "Unterminated block comment starting at line " + to_string(startLine) + ", col " + to_string(startCol)));
        break;
      }
      if (isDoc) {
        let rawDoc = sliceRange(chunks, src, n, startPos, i);
        pendingDoc = pendingDoc == "" ? rawDoc : (pendingDoc + "\n" + rawDoc);
      }
      newlinesSinceComment = 0;
      continue;
    }

    // Identifiers and keywords
    if (isAlphaCode(ch)) {
      let start = i;
      let startLine = line;
      let startCol = col;
      i = i + 1;
      col = col + 1;
      while (i < n && isAlphaNumCode(codeAt(chunks, i))) {
        i = i + 1;
        col = col + 1;
      }
      let word = sliceRange(chunks, src, n, start, i);
      let mut kind = "IDENT";
      if (Map.has(kwMap, word)) {
        if (word == "true" || word == "false") {
          kind = "BOOLEAN";
        } else {
          kind = "KEYWORD";
        }
      }
      tokens.push({
        kind: kind,
        text: word,
        line: startLine,
        col: startCol,
        endLine: line,
        endCol: col,
        docComment: pendingDoc,
      });
      pendingDoc = "";
      newlinesSinceComment = 0;
      continue;
    }

    // Numeric literals
    if (isDigitCode(ch)) {
      let start = i;
      let startLine = line;
      let startCol = col;
      let mut hasDot = false;
      i = i + 1;
      col = col + 1;
      while (i < n) {
        let c = codeAt(chunks, i);
        if (isDigitCode(c)) {
          i = i + 1;
          col = col + 1;
        } else if (c == 46 && !hasDot && i + 1 < n && isDigitCode(codeAt(chunks, i + 1))) {
          hasDot = true;
          i = i + 1;
          col = col + 1;
        } else {
          break;
        }
      }
      tokens.push({
        kind: "NUMBER",
        text: sliceRange(chunks, src, n, start, i),
        line: startLine,
        col: startCol,
        endLine: line,
        endCol: col,
        docComment: pendingDoc,
      });
      pendingDoc = "";
      newlinesSinceComment = 0;
      continue;
    }

    // String literals ("..." or '...')
    if (ch == 34 || ch == 39) {
      let quote = ch;
      let startLine = line;
      let startCol = col;
      i = i + 1;
      col = col + 1;
      let mut segStart = i;
      let mut parts: string[] = [];
      let mut hasEscapes = false;
      let mut closed = false;

      while (i < n) {
        let c = codeAt(chunks, i);
        if (c == quote) {
          let tail = sliceRange(chunks, src, n, segStart, i);
          i = i + 1;
          col = col + 1;
          closed = true;
          let finalStr = hasEscapes
            ? Array.join(Array.concat(parts, [tail]), "")
            : tail;
          tokens.push({
            kind: "STRING",
            text: finalStr,
            line: startLine,
            col: startCol,
            endLine: line,
            endCol: col,
            docComment: pendingDoc,
          });
          pendingDoc = "";
          newlinesSinceComment = 0;
          break;
        }
        if (c == 92 && i + 1 < n) {
          hasEscapes = true;
          if (i > segStart) {
            parts.push(sliceRange(chunks, src, n, segStart, i));
          }
          let nextC = codeAt(chunks, i + 1);
          if (nextC == 110) { parts.push("\n"); }
          else if (nextC == 114) { parts.push("\r"); }
          else if (nextC == 116) { parts.push("\t"); }
          else if (nextC == 92) { parts.push("\\"); }
          else if (nextC == quote) { parts.push(String.fromCharCode(quote)); }
          else { parts.push(sliceRange(chunks, src, n, i + 1, i + 2)); }
          i = i + 2;
          col = col + 2;
          segStart = i;
          continue;
        }
        if (c == 10) {
          line = line + 1;
          col = 1;
        } else {
          col = col + 1;
        }
        i = i + 1;
      }
      if (!closed) {
        diags.push(mkDiag("error", startLine, startCol, line, col, "lex", "Unterminated string starting at line " + to_string(startLine) + ", col " + to_string(startCol)));
      }
      continue;
    }

    // Multi-char symbols (3-char first: ..., ..=)
    let symStartLine = line;
    let symStartCol = col;
    if (ch == 46 && i + 2 < n && codeAt(chunks, i + 1) == 46) {
      let c2 = codeAt(chunks, i + 2);
      if (c2 == 46 || c2 == 61) {
        let sym3 = sliceRange(chunks, src, n, i, i + 3);
        i = i + 3;
        col = col + 3;
        tokens.push({
          kind: "SYMBOL",
          text: sym3,
          line: symStartLine,
          col: symStartCol,
          endLine: line,
          endCol: col,
          docComment: pendingDoc,
        });
        pendingDoc = "";
        newlinesSinceComment = 0;
        continue;
      }
    }

    // 2-char symbols: .. => -> <- == != <= >= && || += -= *= /=
    if (i + 1 < n) {
      let c1 = codeAt(chunks, i + 1);
      let isPair =
        (ch == 46 && c1 == 46) ||
        (ch == 61 && (c1 == 62 || c1 == 61)) ||
        (ch == 45 && (c1 == 62 || c1 == 61)) ||
        (ch == 60 && (c1 == 45 || c1 == 61)) ||
        (ch == 33 && c1 == 61) ||
        (ch == 62 && c1 == 61) ||
        (ch == 38 && c1 == 38) ||
        (ch == 124 && (c1 == 124 || c1 == 62)) ||
        (ch == 43 && c1 == 61) ||
        (ch == 42 && c1 == 61) ||
        (ch == 47 && c1 == 61);
      if (isPair) {
        let sym2 = sliceRange(chunks, src, n, i, i + 2);
        i = i + 2;
        col = col + 2;
        tokens.push({
          kind: "SYMBOL",
          text: sym2,
          line: symStartLine,
          col: symStartCol,
          endLine: line,
          endCol: col,
          docComment: pendingDoc,
        });
        pendingDoc = "";
        newlinesSinceComment = 0;
        continue;
      }
    }

    // Single-char symbols
    if (isSingleCharSym(ch)) {
      let sym1 = sliceRange(chunks, src, n, i, i + 1);
      i = i + 1;
      col = col + 1;
      tokens.push({
        kind: "SYMBOL",
        text: sym1,
        line: symStartLine,
        col: symStartCol,
        endLine: line,
        endCol: col,
        docComment: pendingDoc,
      });
      pendingDoc = "";
      newlinesSinceComment = 0;
      continue;
    }

    let bad = sliceRange(chunks, src, n, i, i + 1);
    diags.push(mkDiag("error", line, col, line, col + 1, "lex", "Unexpected character '" + bad + "' at line " + to_string(line) + ", col " + to_string(col)));
    i = i + 1;
    col = col + 1;
  }

  tokens.push({
    kind: "EOF",
    text: "",
    line: line,
    col: col,
    endLine: line,
    endCol: col,
    docComment: "",
  });

  return { tokens: tokens, diags: diags };
}
