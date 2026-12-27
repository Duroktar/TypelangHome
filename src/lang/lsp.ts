import { Lexer, Token } from './lexer';
import { Parser } from './parser';
import { TypeChecker, TypeEnv, ScopeSymbol, createInitialEnv } from './checker';
import { typeToString, Type, TFun, TRec, TPoly, TCons, kindArity, prune } from './types';
import {
  GADTConstructor,
  getTypeParamName,
  TypeParam,
  typeParamToString,
  Program,
  Statement,
  Expr,
  Pattern,
  SFunction,
  ELambda,
  SourceLoc,
} from './ast';
import { Formatter } from './formatter';
import { STDLIB_MODULES, getRootBuiltinDoc } from './stdlibDocs';
import { sha256Text } from './sha256';
import type { ProjectWorkspace } from './workspace';

export interface LspWorkspaceContext {
  workspace?: ProjectWorkspace;
  filePath?: string;
}

export interface CompletionItem {
  label: string;
  kind: 'function' | 'method' | 'variable' | 'module' | 'keyword' | 'snippet' | 'type' | 'constructor' | 'property' | 'constant';
  detail?: string;
  documentation?: string;
  insertText?: string;
  isSnippet?: boolean;
  sortText?: string;
  filterText?: string;
}

export interface HoverResult {
  contents: string[];
  word: string;
}

export interface TypeInspectionResult {
  symbol: string;
  typeString: string;
  category: 'function' | 'variable' | 'gadt' | 'constructor' | 'record' | 'module' | 'primitive' | 'alias' | 'builtin' | 'keyword' | 'unknown';
  signature: string;
  doc?: string;
  line?: number;
  col?: number;
  sourceContext?: string;
  details?: {
    params?: { name: string; type: string }[];
    returnType?: string;
    fields?: { name: string; type: string; isMut?: boolean; isOptional?: boolean }[];
    constructors?: { name: string; signature: string }[];
    typeParams?: string[];
    moduleExports?: { name: string; type: string }[];
  };
}

function formatHoverType(type: Type, indent = 0, visiting = new Set<Type>()): string {
  const resolved = prune(type);
  if (visiting.has(resolved)) return 'Self';
  visiting.add(resolved);
  const format = (nested: Type) => formatHoverType(nested, indent + 1, visiting);
  let result: string;
  switch (resolved.kind) {
    case 'prim': result = resolved.name; break;
    case 'var': result = resolved.instance ? format(resolved.instance) : resolved.name || `'t${resolved.id}`; break;
    case 'existential': result = `∃${resolved.name}_${resolved.id}`; break;
    case 'poly': {
      const quantifiers = resolved.quantifiers.map(name => {
        const kind = resolved.quantifierKinds?.get(name);
        return kind?.kind === 'arrow' ? `${name}<${Array(kindArity(kind)).fill('_').join(', ')}>` : name;
      });
      result = `<${quantifiers.join(', ')}>${format(resolved.type)}`;
      break;
    }
    case 'fun': {
      const params = resolved.params.map(param => param.name ? `${param.name}: ${format(param.type)}` : format(param.type));
      result = `(${params.join(', ')}) => ${format(resolved.returnType)}`;
      break;
    }
    case 'rec': {
      const fieldIndent = '  '.repeat(indent + 1);
      const fields = resolved.fields.map((field, index) => {
        const fieldType = prune(field.type);
        const isSelfMethod = fieldType.kind === 'fun' && fieldType.params[0]?.name === 'self' && prune(fieldType.params[0].type) === resolved;
        const typeText = isSelfMethod
          ? `${fieldType.params.slice(1).map(param => param.name ? `${param.name}: ${format(param.type)}` : format(param.type)).join(', ')}): ${format(fieldType.returnType)}`
          : format(field.type);
        const fieldName = `${field.isMut ? 'mut ' : ''}${field.name}${field.isOptional ? '?' : ''}`;
        const rendered = isSelfMethod ? `${fieldName}(${typeText}` : `${fieldName}: ${typeText}`;
        return `${fieldIndent}${rendered}${index < resolved.fields.length - 1 ? ',' : ''}`;
      });
      result = ` {\n${fields.join('\n')}\n${'  '.repeat(indent)}}`;
      break;
    }
    case 'tup': result = `[${resolved.elements.map(format).join(', ')}]`; break;
    case 'cons': result = resolved.args.length ? `${resolved.name}<${resolved.args.map(format).join(', ')}>` : resolved.name; break;
    case 'hkt_app': result = `${format(resolved.constructor)}<${resolved.args.map(format).join(', ')}>`; break;
    case 'type_lambda': result = `λ<${resolved.params.join(', ')}> => ${format(resolved.body)}`; break;
  }
  visiting.delete(resolved);
  return result;
}

function appendGadtHover(contents: string[], gadt: { name: string; typeParams: TypeParam[]; constructors: GADTConstructor[] }): void {
  const typeParams = gadt.typeParams.length ? `<${gadt.typeParams.map(typeParamToString).join(', ')}>` : '';
  const genericArgs = gadt.typeParams.length ? `<${gadt.typeParams.map(getTypeParamName).join(', ')}>` : '';
  contents.push(`\`\`\`typelang\ntype ${gadt.name}${typeParams}\n\`\`\``);
  contents.push(`**Constructors**\n\n\`\`\`typelang\n${gadt.constructors.map(ctor => {
    const ctorTypeParams = ctor.typeParams.length ? `<${ctor.typeParams.map(typeParamToString).join(', ')}>` : '';
    const params = ctor.params.map(param => `${param.name}: ${Formatter.formatTypeAST(param.type)}`).join(', ');
    const args = params ? `(${params})` : '';
    const result = ctor.returnType ? Formatter.formatTypeAST(ctor.returnType) : `${gadt.name}${genericArgs}`;
    return `  ${ctor.name}${ctorTypeParams}${args}: ${result}`;
  }).join('\n')}\n\`\`\``);
}

/**
 * Built-in Standard Library Hover Documentation Database
 */
const BUILTIN_HOVER_DB: Record<string, { signature: string; doc: string }> = {
  print: {
    signature: 'function print<T>(val: T): void',
    doc: 'Prints a value to the standard output without adding a trailing newline.'
  },
  println: {
    signature: 'function println<T>(val: T): void',
    doc: 'Prints a value to the standard output followed by a trailing newline.'
  },
  to_string: {
    signature: 'function to_string<T>(val: T): string',
    doc: 'Converts any value (number, boolean, record, tuple) into its canonical string representation.'
  },
  concat: {
    signature: 'function concat(a: string, b: string): string',
    doc: 'Concatenates two string values into a single string.'
  },
  array_len: {
    signature: 'function array_len<T>(arr: [T]): number',
    doc: 'Returns the number of elements contained in an array or tuple.'
  },
  array_map: {
    signature: 'function array_map<A, B>(arr: [A], fn: (x: A) => B): [B]',
    doc: 'Transforms each element in an array using a mapper function, returning a new array of transformed elements.'
  },
  array_filter: {
    signature: 'function array_filter<A>(arr: [A], predicate: (x: A) => boolean): [A]',
    doc: 'Filters array elements matching a boolean predicate function.'
  },
  array_reduce: {
    signature: 'function array_reduce<A, B>(arr: [A], initial: B, reducer: (acc: B, elem: A) => B): B',
    doc: 'Reduces an array to a single accumulated value using a reducer function.'
  },
  array_push: {
    signature: 'function array_push<A>(arr: [A], elem: A): [A]',
    doc: 'Appends an element to the end of an array, returning a new array.'
  },
  str_len: {
    signature: 'function str_len(s: string): number',
    doc: 'Returns the character length of a string.'
  },
  str_slice: {
    signature: 'function str_slice(s: string, start: number, end: number): string',
    doc: 'Extracts a substring slice from index `start` up to (excluding) `end`.'
  },
  str_split: {
    signature: 'function str_split(s: string, delimiter: string): [string]',
    doc: 'Splits a string by a delimiter into an array of string substrings.'
  },
  str_contains: {
    signature: 'function str_contains(s: string, substring: string): boolean',
    doc: 'Checks if a string contains a given substring.'
  },
  parse_int: {
    signature: 'function parse_int(s: string): number',
    doc: 'Parses an integer number from a string representation.'
  },
  parse_float: {
    signature: 'function parse_float(s: string): number',
    doc: 'Parses a floating-point number from a string representation.'
  },
  math_sqrt: {
    signature: 'function math_sqrt(x: number): number',
    doc: 'Returns the square root of a non-negative number.'
  },
  math_abs: {
    signature: 'function math_abs(x: number): number',
    doc: 'Returns the absolute value of a number.'
  },
  math_floor: {
    signature: 'function math_floor(x: number): number',
    doc: 'Rounds a floating point number down to the nearest integer.'
  },
  math_ceil: {
    signature: 'function math_ceil(x: number): number',
    doc: 'Rounds a floating point number up to the nearest integer.'
  },
  math_round: {
    signature: 'function math_round(x: number): number',
    doc: 'Rounds a number to the nearest integer.'
  },
  math_min: {
    signature: 'function math_min(a: number, b: number): number',
    doc: 'Returns the minimum of two numbers.'
  },
  math_max: {
    signature: 'function math_max(a: number, b: number): number',
    doc: 'Returns the maximum of two numbers.'
  },
  math_pow: {
    signature: 'function math_pow(base: number, exp: number): number',
    doc: 'Calculates `base` raised to the power of `exp`.'
  },
  math_random: {
    signature: 'function math_random(): number',
    doc: 'Generates a random floating-point number between 0 (inclusive) and 1 (exclusive).'
  },
  time_now: {
    signature: 'function time_now(): number',
    doc: 'Returns the current UNIX timestamp in milliseconds.'
  },
  // Modular Math.* methods
  sqrt: {
    signature: 'function Math.sqrt(x: number): number',
    doc: 'Returns the square root of a non-negative number.'
  },
  abs: {
    signature: 'function Math.abs(x: number): number',
    doc: 'Returns the absolute value of a number.'
  },
  floor: {
    signature: 'function Math.floor(x: number): number',
    doc: 'Rounds a number down to the nearest integer.'
  },
  ceil: {
    signature: 'function Math.ceil(x: number): number',
    doc: 'Rounds a number up to the nearest integer.'
  },
  round: {
    signature: 'function Math.round(x: number): number',
    doc: 'Rounds a number to the nearest integer value.'
  },
  min: {
    signature: 'function Math.min(a: number, b: number): number',
    doc: 'Returns the smaller of two numbers.'
  },
  max: {
    signature: 'function Math.max(a: number, b: number): number',
    doc: 'Returns the greater of two numbers.'
  },
  pow: {
    signature: 'function Math.pow(base: number, exp: number): number',
    doc: 'Returns `base` raised to the exponent `exp`.'
  },
  random: {
    signature: 'function Math.random(): number',
    doc: 'Generates a pseudo-random number in the range `[0, 1)`.'
  },
  // Modular Array.* methods
  len: {
    signature: 'function Array.len<T>(arr: [T]): number | function String.len(s: string): number',
    doc: 'Returns the length count of an array, tuple, or string.'
  },
  map: {
    signature: 'function Array.map<A, B>(arr: [A], fn: (x: A) => B): [B]',
    doc: 'Applies a transforming function to each element of the array.'
  },
  filter: {
    signature: 'function Array.filter<A>(arr: [A], predicate: (x: A) => boolean): [A]',
    doc: 'Returns a new array with all elements that satisfy the predicate function.'
  },
  reduce: {
    signature: 'function Array.reduce<A, B>(arr: [A], init: B, fn: (acc: B, elem: A) => B): B',
    doc: 'Accumulates array values from left to right using a reducer callback.'
  },
  push: {
    signature: 'function Array.push<A>(arr: [A], elem: A): [A]',
    doc: 'Returns a new array with the given element appended.'
  },
  slice: {
    signature: 'function Array.slice<A>(arr: [A], start: number, end: number): [A] | function String.slice(s: string, start: number, end: number): string',
    doc: 'Extracts a subsection of an array or string from `start` up to `end`.'
  },
  // Modular String.* methods
  split: {
    signature: 'function String.split(s: string, delimiter: string): [string]',
    doc: 'Divides a string into an ordered list of substrings separated by a delimiter.'
  },
  contains: {
    signature: 'function String.contains(s: string, substring: string): boolean',
    doc: 'Determines whether the string contains the characters of a specified string.'
  },
  parseInt: {
    signature: 'function String.parseInt(s: string): number',
    doc: 'Parses a string argument and returns an integer number.'
  },
  parseFloat: {
    signature: 'function String.parseFloat(s: string): number',
    doc: 'Parses a string argument and returns a floating-point number.'
  },
  // Modular DOM.* methods
  getElementById: {
    signature: 'function DOM.getElementById<T>(id: string): T',
    doc: 'Returns a reference to the element by its ID in the active DOM tree.'
  },
  createElement: {
    signature: 'function DOM.createElement<T>(tag: string): T',
    doc: 'Creates the HTML element specified by tagName.'
  },
  setText: {
    signature: 'function DOM.setText<T>(el: T, text: string): void',
    doc: 'Sets the text content of the specified DOM element.'
  },
  setHtml: {
    signature: 'function DOM.setHtml<T>(el: T, html: string): void',
    doc: 'Sets the raw HTML markup content of the specified element.'
  },
  setAttr: {
    signature: 'function DOM.setAttr<T>(el: T, attr: string, val: string): void',
    doc: 'Sets an attribute value on the target element.'
  },
  appendChild: {
    signature: 'function DOM.appendChild<P, C>(parent: P, child: C): void',
    doc: 'Adds a node to the end of the list of children of a specified parent node.'
  },
  addEventListener: {
    signature: 'function DOM.addEventListener<T, E>(el: T, event: string, handler: (e: E) => void): void',
    doc: 'Sets up a function that will be called whenever the specified event is delivered to the target.'
  },
  h: {
    signature: 'function DOM.h<P, C, V>(tag: string, props: P, children: C): V',
    doc: 'Virtual DOM hyperscript builder for declarative UI components.'
  },
  mount: {
    signature: 'function DOM.mount<C, V>(containerId: C, vnode: V): void',
    doc: 'Mounts a virtual DOM tree into a target container.'
  },
  // Modular Node.* methods
  stringify: {
    signature: 'function Node.stringify<T>(data: T): string',
    doc: 'Converts a TypeLang object or record into a valid JSON string.'
  },
  parse: {
    signature: 'function Node.parse<T>(jsonStr: string): T',
    doc: 'Parses a JSON string, constructing the TypeLang value or record described by the string.'
  },
  envGet: {
    signature: 'function Node.envGet(key: string): string',
    doc: 'Retrieves an environment variable value by key name.'
  },
  readFile: {
    signature: 'function Node.readFile(path: string): string',
    doc: 'Asynchronously or synchronously reads the entire contents of a file.'
  },
  writeFile: {
    signature: 'function Node.writeFile(path: string, content: string): void',
    doc: 'Writes data to the specified file path, replacing the file if it already exists.'
  },
  createApp: {
    signature: 'function Node.createApp<App>(): App',
    doc: 'Creates a new Express.js HTTP server instance.'
  },
  get: {
    signature: 'function Node.get<App, Req, Res>(app: App, path: string, handler: (req: Req, res: Res) => void): void',
    doc: 'Routes HTTP GET requests to the specified path with the specified callback functions.'
  },
  post: {
    signature: 'function Node.post<App, Req, Res>(app: App, path: string, handler: (req: Req, res: Res) => void): void',
    doc: 'Routes HTTP POST requests to the specified path with the specified callback functions.'
  },
  listen: {
    signature: 'function Node.listen<App>(app: App, port: number, onStart: () => void): void',
    doc: 'Binds and listens for incoming HTTP connections on the specified host and port.'
  }
};

/**
 * Keyword Language Reference Database
 */
const KEYWORD_HOVER_DB: Record<string, { title: string; doc: string }> = {
  let: {
    title: 'TypeLang Keyword: let',
    doc: 'Binds an immutable value or variable. Use `let mut` to allow variable reassignment.'
  },
  mut: {
    title: 'TypeLang Keyword: mut',
    doc: 'Marks a let variable binding or record field as mutable.'
  },
  type: {
    title: 'TypeLang Keyword: type',
    doc: 'Declares a type alias or Generalized Algebraic Data Type (GADT).'
  },
  function: {
    title: 'TypeLang Keyword: function',
    doc: 'Defines a top-level typed function. Supports parametric polymorphism with `<T1, T2>`.'
  },
  fn: {
    title: 'TypeLang Keyword: fn',
    doc: 'Defines an anonymous lambda function.'
  },
  match: {
    title: 'TypeLang Keyword: match',
    doc: 'Pattern matches on values, GADT constructors, tuples, records, and literals with pattern guards.'
  },
  module: {
    title: 'TypeLang Keyword: module',
    doc: 'Encapsulates types, functions, and let bindings within a named module scope.'
  },
  export: {
    title: 'TypeLang Keyword: export',
    doc: 'Exports a symbol or module to make it accessible to external modules or consumers.'
  },
  import: {
    title: 'TypeLang Keyword: import',
    doc: 'Imports exported symbols from a named module path.'
  },
  pack: {
    title: 'TypeLang Keyword: pack',
    doc: 'Packs a concrete witness type and value into an existential type abstraction (`∃a. T`).'
  },
  unpack: {
    title: 'TypeLang Keyword: unpack',
    doc: 'Unpacks an existential container into a hidden type variable and value.'
  },
  self: {
    title: 'TypeLang Keyword: self',
    doc: 'References the self record in recursive record type definitions.'
  },
  do: {
    title: 'TypeLang Keyword: do',
    doc: 'Initiates a monadic do-notation block for sequencing monadic computations with `x <- expr` bind statements, `let` bindings, and `pure` returns.'
  },
  where: {
    title: 'TypeLang Keyword: where',
    doc: 'Defines local bindings and auxiliary helper functions scoped to an expression or function declaration.'
  },
  pure: {
    title: 'TypeLang Keyword: pure',
    doc: 'Lifts a value into a monadic context inside do notation blocks (`pure expr` or `return expr`).'
  },
  extern: {
    title: 'TypeLang Keyword: extern',
    doc: 'Declares an external foreign JavaScript interface binding without implementation body.'
  },
  as: {
    title: 'TypeLang Keyword: as',
    doc: 'Aliases an imported module or renames an import specifier.'
  },
  if: {
    title: 'TypeLang Keyword: if',
    doc: 'Evaluates a boolean condition and executes a conditional branch.'
  },
  then: {
    title: 'TypeLang Keyword: then',
    doc: 'Introduces the true branch expression in a ternary or conditional form.'
  },
  else: {
    title: 'TypeLang Keyword: else',
    doc: 'Introduces the alternative fallback branch when an if condition evaluates to false.'
  },
  return: {
    title: 'TypeLang Keyword: return',
    doc: 'Returns a value from a function or early terminates execution.'
  },
  for: {
    title: 'TypeLang Keyword: for',
    doc: 'Iterates across a numeric range or array collection.'
  },
  while: {
    title: 'TypeLang Keyword: while',
    doc: 'Repeatedly executes a statement block while a boolean condition remains true.'
  },
  switch: {
    title: 'TypeLang Keyword: switch',
    doc: 'Evaluates an expression against multiple case value branches with a default fallback.'
  },
  case: {
    title: 'TypeLang Keyword: case',
    doc: 'Defines an arm variant condition within a switch statement.'
  },
  default: {
    title: 'TypeLang Keyword: default',
    doc: 'Defines the catch-all fallback arm in a switch statement.'
  },
  in: {
    title: 'TypeLang Keyword: in',
    doc: 'Specifies the target collection or iterable within a for loop.'
  },
  break: {
    title: 'TypeLang Keyword: break',
    doc: 'Terminates loop execution immediately.'
  },
  continue: {
    title: 'TypeLang Keyword: continue',
    doc: 'Skips the current loop iteration and advances to the next iteration.'
  }
};

/**
 * Extract word/identifier at a specific line and column from source code.
 */
export function getWordAtPosition(code: string, line: number, col: number): string | null {
  const lines = code.split('\n');
  const lineIdx = line - 1;
  if (lineIdx < 0 || lineIdx >= lines.length) return null;

  const lineText = lines[lineIdx];
  const colIdx = col - 1;
  if (colIdx < 0 || colIdx > lineText.length) return null;

  // Find boundaries of identifier around colIdx
  let start = colIdx;
  while (start > 0 && /[a-zA-Z0-9_]/.test(lineText[start - 1])) {
    start--;
  }

  let end = colIdx;
  while (end < lineText.length && /[a-zA-Z0-9_]/.test(lineText[end])) {
    end++;
  }

  if (start >= end) return null;
  return lineText.substring(start, end);
}

/**
 * Find the most specific ScopeSymbol matching an identifier name and cursor position.
 */
export function findMatchingSymbol(
  symbols: ScopeSymbol[],
  word: string,
  line: number,
  col: number
): ScopeSymbol | null {
  if (!symbols || symbols.length === 0) return null;

  // 1. Exact location match: symbol's declaration or occurrence site covers (line, col)
  const exactMatches = symbols.filter(s => {
    if (s.name !== word) return false;
    if (s.loc) {
      if (s.loc.line === line) {
        const startCol = s.loc.col;
        const endCol = s.loc.endCol || (startCol + s.name.length);
        if (col >= startCol && col <= endCol) {
          return true;
        }
      }
    }
    return false;
  });
  if (exactMatches.length > 0) {
    return exactMatches[0];
  }

  // 2. Lexical scope match: symbol's scope range encloses (line, col)
  const scopedMatches = symbols.filter(s => {
    if (s.name !== word) return false;
    if (s.scopeRange) {
      const inLineRange = line >= s.scopeRange.startLine && line <= s.scopeRange.endLine;
      if (!inLineRange) return false;
      if (line === s.scopeRange.startLine && col < s.scopeRange.startCol) return false;
      if (line === s.scopeRange.endLine && col > s.scopeRange.endCol) return false;
      return true;
    }
    return false;
  });

  if (scopedMatches.length > 0) {
    // Sort by smallest scope range (inner-most lexical scope first)
    scopedMatches.sort((a, b) => {
      const aSpan = (a.scopeRange!.endLine - a.scopeRange!.startLine) * 10000 + (a.scopeRange!.endCol - a.scopeRange!.startCol);
      const bSpan = (b.scopeRange!.endLine - b.scopeRange!.startLine) * 10000 + (b.scopeRange!.endCol - b.scopeRange!.startCol);
      return aSpan - bSpan;
    });
    return scopedMatches[0];
  }

  // 3. Declaration closest to the line (preceding or nearest)
  const nameMatches = symbols.filter(s => s.name === word);
  if (nameMatches.length > 0) {
    nameMatches.sort((a, b) => {
      const aLine = a.loc?.line || 0;
      const bLine = b.loc?.line || 0;
      const aPrecedes = aLine <= line;
      const bPrecedes = bLine <= line;
      if (aPrecedes && !bPrecedes) return -1;
      if (!aPrecedes && bPrecedes) return 1;
      return Math.abs(line - aLine) - Math.abs(line - bLine);
    });
    return nameMatches[0];
  }

  return null;
}

/**
 * Resolve a reference symbol back to its definition symbol to inherit documentation and signatures.
 */
export function resolveReferenceSymbol(matchedSymbol: ScopeSymbol, symbols: ScopeSymbol[]): ScopeSymbol {
  if (matchedSymbol.kind === 'reference') {
    let defSymbol: ScopeSymbol | undefined;
    if (matchedSymbol.scopeRange) {
      defSymbol = symbols.find(s =>
        s.name === matchedSymbol.name &&
        s.kind !== 'reference' &&
        s.loc &&
        s.loc.line === matchedSymbol.scopeRange!.startLine &&
        s.loc.col === matchedSymbol.scopeRange!.startCol
      );
      if (!defSymbol) {
        defSymbol = symbols.find(s =>
          s.name === matchedSymbol.name &&
          s.kind !== 'reference' &&
          s.loc &&
          s.loc.line === matchedSymbol.scopeRange!.startLine
        );
      }
    }
    if (!defSymbol) {
      const candidates = symbols.filter(s =>
        s.name === matchedSymbol.name &&
        s.kind !== 'reference' &&
        s.loc
      );
      if (candidates.length > 0) {
        const refLine = matchedSymbol.loc?.line ?? Infinity;
        const preceding = candidates.filter(s => s.loc!.line <= refLine);
        defSymbol = preceding.length > 0 ? preceding[preceding.length - 1] : candidates[0];
      }
    }
    if (defSymbol) {
      return {
        ...matchedSymbol,
        kind: defSymbol.kind,
        doc: defSymbol.doc || matchedSymbol.doc,
        isExported: defSymbol.isExported ?? matchedSymbol.isExported,
        containerName: defSymbol.containerName ?? matchedSymbol.containerName,
        type: defSymbol.type || matchedSymbol.type,
      };
    }
  }
  return matchedSymbol;
}

/**
 * Language Server Protocol (LSP) Mock Hover Provider
 * Analyzes source code and returns type hover information for any symbol.
 */
export interface DefinitionLocation {
  line: number;
  col: number;
  endLine?: number;
  endCol?: number;
  file?: string;
}

const LSP_ANALYSIS_CACHE_LIMIT = 12;
const lspAnalysisCache = new Map<string, { env: TypeEnv; symbols: ScopeSymbol[] }>();

/**
 * Clears the standalone in-memory LSP analysis cache (useful for tests or resets).
 */
export function clearLspAnalysisCache(): void {
  lspAnalysisCache.clear();
}

function analyzeForLsp(
  code: string,
  context?: LspWorkspaceContext,
  suppressErrors = false
): { env: TypeEnv; symbols: ScopeSymbol[] } {
  if (context?.workspace && context?.filePath) {
    context.workspace.checkFile(context.filePath);
    const rec = context.workspace.getFileRecord(context.filePath);
    if (rec) {
      return { env: rec.env, symbols: rec.checker.symbols };
    }
  }

  const cacheKey = `${context?.filePath || '<inline>'}:${suppressErrors ? '1' : '0'}:${sha256Text(code)}`;
  const cached = lspAnalysisCache.get(cacheKey);
  if (cached) {
    // Refresh insertion order for simple LRU eviction
    lspAnalysisCache.delete(cacheKey);
    lspAnalysisCache.set(cacheKey, cached);
    return cached;
  }

  const lexer = new Lexer(code);
  const tokens = lexer.tokenize();
  const parser = new Parser(tokens);
  const ast = parser.parseProgram(true);
  const checker = new TypeChecker({ currentFile: context?.filePath });
  if (suppressErrors) {
    (checker as any).addError = () => {};
  }
  const env = checker.checkProgram(ast);
  const result = { env, symbols: checker.symbols };

  if (lspAnalysisCache.size >= LSP_ANALYSIS_CACHE_LIMIT) {
    const oldestKey = lspAnalysisCache.keys().next().value;
    if (oldestKey !== undefined) {
      lspAnalysisCache.delete(oldestKey);
    }
  }
  lspAnalysisCache.set(cacheKey, result);
  return result;
}

export function getDefinitionLocation(
  code: string,
  line: number,
  col: number,
  context?: LspWorkspaceContext
): DefinitionLocation | null {
  const word = getWordAtPosition(code, line, col);
  if (!word) return null;

  try {
    const { env, symbols } = analyzeForLsp(code, context);

    const matchedSymbol = findMatchingSymbol(symbols, word, line, col);
    if (matchedSymbol) {
      if (matchedSymbol.kind === 'reference' && matchedSymbol.scopeRange) {
        return {
          line: matchedSymbol.scopeRange.startLine,
          col: matchedSymbol.scopeRange.startCol,
          endLine: matchedSymbol.scopeRange.endLine,
          endCol: matchedSymbol.scopeRange.endCol,
          file: matchedSymbol.scopeRange.file,
        };
      } else if (matchedSymbol.loc) {
        return {
          line: matchedSymbol.loc.line,
          col: matchedSymbol.loc.col,
          endLine: matchedSymbol.loc.endLine || matchedSymbol.loc.line,
          endCol: matchedSymbol.loc.endCol || (matchedSymbol.loc.col + word.length),
          file: matchedSymbol.loc.file,
        };
      }
    }

    // Fallback check in root defLocs (supports cross-file aliases/imports)
    const defLoc = env.defLocs?.get(word);
    if (defLoc) {
      return {
        line: defLoc.line,
        col: defLoc.col,
        endLine: defLoc.endLine || defLoc.line,
        endCol: defLoc.endCol || defLoc.col,
        file: defLoc.file,
      };
    }
  } catch {
    // Return null if parsing fails or symbol not found
  }
  return null;
}

export function getHoverInformation(
  code: string,
  line: number,
  col: number,
  context?: LspWorkspaceContext
): HoverResult | null {
  const word = getWordAtPosition(code, line, col);
  if (!word) return null;

  const contents: string[] = [];

  // 1. Check Keywords
  if (KEYWORD_HOVER_DB[word]) {
    const kw = KEYWORD_HOVER_DB[word];
    contents.push('**TypeLang Keyword**');
    contents.push(`\`\`\`typelang\n${word}\n\`\`\``);
    contents.push(kw.doc);
    return { contents, word };
  }

  // 3. Perform Compiler Type-Checking Symbol Lookup
  try {
    const { env, symbols } = analyzeForLsp(code, context);

    const sourceLine = code.split('\n')[line - 1] || '';
    const qualifier = sourceLine.slice(0, Math.max(0, col - 1))
      .match(/([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*(?:[A-Za-z_][A-Za-z0-9_]*)?$/)?.[1];
    if (qualifier) {
      const moduleEnv = env.modules.get(qualifier);
      if (moduleEnv) {
        const isStrictMod = Boolean(moduleEnv.isFileModule || moduleEnv.isUserModule);
        const memberType = (!isStrictMod || moduleEnv.exports.has(word)) ? moduleEnv.vars.get(word) : undefined;
        if (memberType) {
          contents.push(`\`\`\`typelang\n${qualifier}.${word}: ${typeToString(memberType)}\n\`\`\``);
          contents.push(moduleEnv.docs?.get(word) || moduleEnv.moduleDoc || `Member of the \`${qualifier}\` module.`);
          return { contents, word };
        }
        const memberAlias = (!isStrictMod || moduleEnv.exports.has(word)) ? moduleEnv.typeAliases.get(word) : undefined;
        if (memberAlias) {
          contents.push(`\`\`\`typelang\ntype ${qualifier}.${word} = ${typeToString(memberAlias.type)}\n\`\`\``);
          contents.push(moduleEnv.docs?.get(word) || `Type alias of the \`${qualifier}\` module.`);
          return { contents, word };
        }
      }
    }

    // Search in registered scoped symbols (function parameters, local variables, lambdas, patterns, etc.)
    let matchedSymbol = findMatchingSymbol(symbols, word, line, col);
    if (matchedSymbol) {
      matchedSymbol = resolveReferenceSymbol(matchedSymbol, symbols);
      if (matchedSymbol.kind === 'gadt' && env.gadts.has(word)) {
        appendGadtHover(contents, env.gadts.get(word)!);
        if (matchedSymbol.doc) contents.push(matchedSymbol.doc);
        return { contents, word };
      }
      const typeStr = formatHoverType(matchedSymbol.type);
      if (matchedSymbol.kind === 'parameter') {
        const container = matchedSymbol.containerName ? ` of \`${matchedSymbol.containerName}\`` : '';
        contents.push('```typelang\n(parameter) ' + word + ': ' + typeStr + '\n```');
        contents.push(`*Function parameter${container}*`);
      } else if (matchedSymbol.kind === 'pattern') {
        contents.push('```typelang\n(pattern variable) ' + word + ': ' + typeStr + '\n```');
        contents.push('*Pattern-bound variable*');
      } else if (matchedSymbol.kind === 'loop') {
        contents.push('```typelang\n(loop variable) ' + word + ': ' + typeStr + '\n```');
        contents.push('*Loop iteration variable*');
      } else if (matchedSymbol.kind === 'variable') {
        const prefix = matchedSymbol.isMut ? 'let mut' : 'let';
        const container = matchedSymbol.containerName ? ` of \`${matchedSymbol.containerName}\`` : '';
        contents.push('```typelang\n' + prefix + ' ' + word + ': ' + typeStr + '\n```');
        contents.push(container ? `*Member variable${container}*` : (matchedSymbol.isExported ? '*Exported top-level variable*' : '*Local variable*'));
      } else if (matchedSymbol.kind === 'function') {
        const container = matchedSymbol.containerName ? ` of \`${matchedSymbol.containerName}\`` : '';
        contents.push('```typelang\nfunction ' + word + ': ' + typeStr + '\n```');
        contents.push(container ? `*Member function${container}*` : (matchedSymbol.isExported ? '*Exported function*' : '*Function definition*'));
      } else if (matchedSymbol.kind === 'type_alias') {
        const container = matchedSymbol.containerName ? ` in \`${matchedSymbol.containerName}\`` : '';
        contents.push('```typelang\ntype ' + word + ' = ' + typeStr + '\n```');
        contents.push(`*Type alias${container}*`);
      } else if (matchedSymbol.kind === 'module') {
        contents.push('```typelang\nmodule ' + word + '\n```');
        contents.push('*Module definition*');
      } else if (matchedSymbol.kind === 'reference') {
        const isFun = matchedSymbol.type && (matchedSymbol.type.kind === 'fun' || (matchedSymbol.type.kind === 'poly' && matchedSymbol.type.type.kind === 'fun'));
        if (isFun) {
          contents.push('```typelang\nfunction ' + word + ': ' + typeStr + '\n```');
          contents.push(matchedSymbol.isExported ? '*Exported function*' : '*Function*');
        } else {
          const prefix = matchedSymbol.isMut ? 'let mut' : 'let';
          contents.push('```typelang\n' + prefix + ' ' + word + ': ' + typeStr + '\n```');
          contents.push(matchedSymbol.isExported ? '*Exported variable*' : '*Variable*');
        }
      } else {
        contents.push('```typelang\n' + matchedSymbol.kind + ' ' + word + ': ' + typeStr + '\n```');
      }

      const docText = matchedSymbol.doc || env.docs?.get(word) || getRootBuiltinDoc(word) || BUILTIN_HOVER_DB[word]?.doc;
      if (docText) {
        contents.push(docText);
      }
      return { contents, word };
    }

    // Search in root environment variables
    if (env.vars.has(word)) {
      const type = env.vars.get(word)!;
      const typeStr = formatHoverType(type);
      contents.push('```typelang\nlet ' + word + ': ' + typeStr + '\n```');
      contents.push('*Inferred symbol type in global scope*');
      if (env.docs?.has(word)) contents.push(env.docs.get(word)!);
      return { contents, word };
    }

    // Search in GADT type definitions
    if (env.gadts.has(word)) {
      const gadt = env.gadts.get(word)!;
      const params = gadt.typeParams.length > 0 ? `<${gadt.typeParams.map(tp => typeParamToString(tp)).join(', ')}>` : '';
      contents.push('```typelang\ntype ' + gadt.name + params + '\n```');
      contents.push(`**GADT Data Type** with ${gadt.constructors.length} constructor(s):`);
      gadt.constructors.forEach(c => {
        contents.push(`- \`${c.name}\``);
      });
      return { contents, word };
    }

    // Search GADT Constructors across all registered GADTs
    for (const [gadtName, gadt] of env.gadts.entries()) {
      const ctor = gadt.constructors.find(c => c.name === word);
      if (ctor) {
        const params = ctor.params.map(p => `${p.name}: ${Formatter.formatTypeAST(p.type)}`).join(', ');
        contents.push('```typelang\n' + ctor.name + '(' + params + '): ' + gadtName + '\n```');
        contents.push(`*GADT Constructor for type \`${gadtName}\`*`);
        return { contents, word };
      }
    }

    // Search Type Aliases
    if (env.typeAliases.has(word)) {
      const alias = env.typeAliases.get(word)!;
      const typeStr = typeToString(alias.type);
      const params = alias.typeParams.length > 0 ? `<${alias.typeParams.map(tp => typeParamToString(tp)).join(', ')}>` : '';
      contents.push('```typelang\ntype ' + word + params + ' = ' + typeStr + '\n```');
      contents.push(`*Type Alias Definition*`);
      return { contents, word };
    }

    // Search Modules
    if (env.modules.has(word)) {
      const mod = env.modules.get(word)!;
      contents.push('```typelang\nmodule ' + word + '\n```');
      contents.push(`**Module Scope** containing ${mod.exports.size} exported member(s).`);
      if (mod.moduleDoc) contents.push(mod.moduleDoc);
      return { contents, word };
    }
  } catch {
    // If parsing fails due to incomplete code, fallback graciously
  }

  // 4. Default Primitive Type Identifiers
  if (['number', 'boolean', 'string', 'void'].includes(word)) {
    contents.push(`\`\`\`typelang\nprimitive type ${word}\n\`\`\``);
    contents.push(`Built-in primitive type.`);
    return { contents, word };
  }

  return null;
}

/**
 * Extract tokens/identifiers from a given line of code for quick inspection chips.
 */
export function extractTokensFromLine(lineText: string): string[] {
  if (!lineText) return [];
  // Match identifiers, including keywords and symbols
  const matches = lineText.match(/[a-zA-Z_][a-zA-Z0-9_]*/g);
  if (!matches) return [];
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const m of matches) {
    if (!seen.has(m)) {
      seen.add(m);
      tokens.push(m);
    }
  }
  return tokens;
}

/**
 * Deep inspection of a type to extract parameter breakdown, fields, return types, etc.
 */
function extractTypeDetails(type: Type): {
  category: TypeInspectionResult['category'];
  typeString: string;
  signature: string;
  details?: TypeInspectionResult['details'];
} {
  const typeStr = typeToString(type);

  if (type.kind === 'fun') {
    const params = type.params.map((p, i) => ({
      name: p.name || `arg${i + 1}`,
      type: typeToString(p.type)
    }));
    const returnType = typeToString(type.returnType);
    const paramStr = params.map(p => `${p.name}: ${p.type}`).join(', ');
    return {
      category: 'function',
      typeString: typeStr,
      signature: `(${paramStr}) => ${returnType}`,
      details: { params, returnType }
    };
  }

  if (type.kind === 'poly') {
    if (type.type.kind === 'fun') {
      const fun = type.type as TFun;
      const params = fun.params.map((p, i) => ({
        name: p.name || `arg${i + 1}`,
        type: typeToString(p.type)
      }));
      const returnType = typeToString(fun.returnType);
      const quant = `<${type.quantifiers.join(', ')}>`;
      const paramStr = params.map(p => `${p.name}: ${p.type}`).join(', ');
      return {
        category: 'function',
        typeString: typeStr,
        signature: `${quant}(${paramStr}) => ${returnType}`,
        details: { params, returnType, typeParams: type.quantifiers }
      };
    }
    return {
      category: 'variable',
      typeString: typeStr,
      signature: typeStr,
      details: { typeParams: type.quantifiers }
    };
  }

  if (type.kind === 'rec') {
    const fields = type.fields.map(f => ({
      name: f.name,
      type: typeToString(f.type),
      isMut: f.isMut,
      isOptional: f.isOptional
    }));
    return {
      category: 'record',
      typeString: typeStr,
      signature: typeStr,
      details: { fields }
    };
  }

  if (type.kind === 'prim') {
    return {
      category: 'primitive',
      typeString: typeStr,
      signature: typeStr
    };
  }

  return {
    category: 'variable',
    typeString: typeStr,
    signature: typeStr
  };
}

/**
 * Inspect a specific symbol by name against the active TypeEnv, built-in catalog, and keywords.
 */
export function inspectSymbolByName(name: string, typeEnv: TypeEnv | null | undefined, code?: string): TypeInspectionResult | null {
  if (!name || name.trim() === '') return null;
  const word = name.trim();

  // 1. Check if word contains a dot (e.g. Math.sqrt, String.len, DOM.h)
  if (word.includes('.')) {
    const [modName, memberName] = word.split('.');
    if (typeEnv && typeEnv.modules.has(modName)) {
      const mod = typeEnv.modules.get(modName)!;
      if (mod.vars.has(memberName)) {
        const type = mod.vars.get(memberName)!;
        const details = extractTypeDetails(type);
        return {
          symbol: word,
          typeString: details.typeString,
          category: 'module',
          signature: `module ${modName} { export ${details.signature} }`,
          doc: mod.docs?.get(memberName) || `Exported member \`${memberName}\` of module \`${modName}\``,
          details: details.details
        };
      }
    }
  }

  // 2. Check Keywords
  if (KEYWORD_HOVER_DB[word]) {
    const kw = KEYWORD_HOVER_DB[word];
    return {
      symbol: word,
      typeString: 'keyword',
      category: 'keyword',
      signature: kw.title,
      doc: kw.doc
    };
  }

  // 4. Check Primitive Types
  if (['number', 'boolean', 'string', 'void'].includes(word)) {
    return {
      symbol: word,
      typeString: word,
      category: 'primitive',
      signature: `primitive type ${word}`,
      doc: `Built-in primitive type \`${word}\`.`
    };
  }

  // 5. Look up in provided TypeEnv or compute from code
  let env = typeEnv;
  if (!env && code) {
    try {
      const lexer = new Lexer(code);
      const tokens = lexer.tokenize();
      const parser = new Parser(tokens);
      const ast = parser.parseProgram(true);
      const checker = new TypeChecker();
      env = checker.checkProgram(ast);
    } catch {
      // ignore
    }
  }

  if (env) {
    // A. Check root vars
    if (env.vars.has(word)) {
      const type = env.vars.get(word)!;
      const extracted = extractTypeDetails(type);
      const isMut = env.mutVars.has(word);
      const isExport = env.exports.has(word);
      return {
        symbol: word,
        typeString: extracted.typeString,
        category: extracted.category,
        signature: `${isExport ? 'export ' : ''}${extracted.category === 'function' ? 'function' : isMut ? 'let mut' : 'let'} ${word}: ${extracted.signature}`,
        doc: env.docs?.get(word) || (isExport ? `Exported top-level symbol in current module.` : `Top-level symbol bound in current environment.`),
        details: extracted.details
      };
    }

    // A2. Check if it is a local symbol in checker symbols if checker was run
    if (code) {
      try {
        const lexer = new Lexer(code);
        const tokens = lexer.tokenize();
        const parser = new Parser(tokens);
        const ast = parser.parseProgram(true);
        const checker = new TypeChecker();
        checker.checkProgram(ast);
        const matched = checker.symbols.find(s => s.name === word);
        if (matched) {
          const extracted = extractTypeDetails(matched.type);
          const isParam = matched.kind === 'parameter';
          const isPattern = matched.kind === 'pattern';
          const isLoop = matched.kind === 'loop';
          const category = isParam || isPattern || isLoop ? 'variable' : extracted.category;
          const prefix = isParam ? '(param)' : isPattern ? '(pattern)' : isLoop ? '(loop)' : matched.isMut ? 'let mut' : 'let';
          return {
            symbol: word,
            typeString: extracted.typeString,
            category,
            signature: `${prefix} ${word}: ${extracted.signature}`,
            doc: matched.doc || `Locally scoped ${matched.kind} \`${word}\``,
            line: matched.loc?.line,
            col: matched.loc?.col,
            details: extracted.details
          };
        }
      } catch {
        // ignore
      }
    }

    // B. Check GADTs
    if (env.gadts.has(word)) {
      const gadt = env.gadts.get(word)!;
      const paramNames = gadt.typeParams.map(tp => typeParamToString(tp));
      const params = paramNames.length > 0 ? `<${paramNames.join(', ')}>` : '';
      const ctors = gadt.constructors.map(c => {
        const pStr = c.params.map(p => `${p.name}: ${p.type.kind}`).join(', ');
        return {
          name: c.name,
          signature: `${c.name}(${pStr})`
        };
      });
      return {
        symbol: word,
        typeString: `type ${gadt.name}${params}`,
        category: 'gadt',
        signature: `type ${gadt.name}${params} = \n  | ${ctors.map(c => c.signature).join('\n  | ')}`,
        doc: `Generalized Algebraic Data Type (GADT) with ${gadt.constructors.length} constructor variant(s).`,
        details: { constructors: ctors, typeParams: paramNames }
      };
    }

    // C. Check GADT Constructors
    for (const [gadtName, gadt] of env.gadts.entries()) {
      const ctor = gadt.constructors.find(c => c.name === word);
      if (ctor) {
        const params = ctor.params.map(p => ({
          name: p.name,
          type: p.type.kind
        }));
        const pStr = params.map(p => `${p.name}: ${p.type}`).join(', ');
        return {
          symbol: word,
          typeString: `Constructor of ${gadtName}`,
          category: 'constructor',
          signature: `${ctor.name}(${pStr}): ${gadtName}`,
          doc: `Constructor variant for GADT type \`${gadtName}\`.`,
          details: { params, returnType: gadtName }
        };
      }
    }

    // D. Check Type Aliases
    if (env.typeAliases.has(word)) {
      const alias = env.typeAliases.get(word)!;
      const typeStr = typeToString(alias.type);
      const params = alias.typeParams.length > 0 ? `<${alias.typeParams.map(tp => typeParamToString(tp)).join(', ')}>` : '';
      return {
        symbol: word,
        typeString: typeStr,
        category: 'alias',
        signature: `type ${word}${params} = ${typeStr}`,
        doc: `Type alias definition.`
      };
    }

    // E. Check Modules
    if (env.modules.has(word)) {
      const mod = env.modules.get(word)!;
      const exportsList = Array.from(mod.vars.entries()).map(([k, v]) => ({
        name: k,
        type: typeToString(v)
      }));
      return {
        symbol: word,
        typeString: `module ${word}`,
        category: 'module',
        signature: `module ${word} {\n  ${exportsList.map(e => `export ${e.name}: ${e.type}`).join(';\n  ')}\n}`,
        doc: `Module namespace containing ${mod.vars.size} exported member(s).`,
        details: { moduleExports: exportsList }
      };
    }
  }

  return null;
}

/**
 * Retrieve comprehensive type inspection data at a given cursor position (line, col).
 */
export function inspectTypeAtPosition(
  code: string,
  line: number,
  col: number,
  typeEnv?: TypeEnv | null
): TypeInspectionResult | null {
  const word = getWordAtPosition(code, line, col);
  if (!word) return null;

  // Try checking with TypeChecker to get full symbol table with exact locations and scopes
  try {
    const lexer = new Lexer(code);
    const tokens = lexer.tokenize();
    const parser = new Parser(tokens);
    const ast = parser.parseProgram(true);
    const checker = new TypeChecker();
    checker.checkProgram(ast);

    let matchedSymbol = findMatchingSymbol(checker.symbols, word, line, col);
    if (matchedSymbol) {
      matchedSymbol = resolveReferenceSymbol(matchedSymbol, checker.symbols);
      const extracted = extractTypeDetails(matchedSymbol.type);
      const isParam = matchedSymbol.kind === 'parameter';
      const isPattern = matchedSymbol.kind === 'pattern';
      const isLoop = matchedSymbol.kind === 'loop';

      const category = isParam || isPattern || isLoop ? 'variable' : extracted.category;
      const prefix = isParam ? '(param)' : isPattern ? '(pattern)' : isLoop ? '(loop)' : matchedSymbol.isMut ? 'let mut' : 'let';

      const lines = code.split('\n');
      const sourceContext = line >= 1 && line <= lines.length ? lines[line - 1] : undefined;

      return {
        symbol: word,
        typeString: extracted.typeString,
        category,
        signature: `${prefix} ${word}: ${extracted.signature}`,
        doc: matchedSymbol.doc || `Locally scoped ${matchedSymbol.kind} \`${word}\``,
        line: matchedSymbol.loc?.line || line,
        col: matchedSymbol.loc?.col || col,
        sourceContext,
        details: extracted.details
      };
    }
  } catch {
    // fallback
  }

  const result = inspectSymbolByName(word, typeEnv, code);
  if (result) {
    result.line = line;
    result.col = col;
    // Capture the line of code as context
    const lines = code.split('\n');
    if (line >= 1 && line <= lines.length) {
      result.sourceContext = lines[line - 1];
    }
    return result;
  }

  // Fallback representation for unknown or untyped tokens
  return {
    symbol: word,
    typeString: 'unresolved / generic type',
    category: 'unknown',
    signature: `symbol ${word}`,
    line,
    col,
    doc: `Expression or symbol at line ${line}, col ${col}.`
  };
}

/**
 * Summarize and categorize all symbols present in a TypeEnv for the Type Explorer catalog.
 */
export function getAllSymbolsFromTypeEnv(typeEnv: TypeEnv | null): {
  category: 'functions' | 'gadts' | 'variables' | 'aliases' | 'modules' | 'builtins';
  name: string;
  typeString: string;
  signature: string;
  details?: TypeInspectionResult;
}[] {
  const list: {
    category: 'functions' | 'gadts' | 'variables' | 'aliases' | 'modules' | 'builtins';
    name: string;
    typeString: string;
    signature: string;
    details?: TypeInspectionResult;
  }[] = [];

  if (!typeEnv) {
    const defaultEnv = new TypeChecker().checkProgram({ statements: [] });
    for (const [name, type] of defaultEnv.vars.entries()) {
      list.push({
        category: 'builtins',
        name,
        typeString: typeToString(type),
        signature: `${name}: ${typeToString(type)}`
      });
    }
    return list;
  }

  // 1. Root variables & functions
  for (const [name, type] of typeEnv.vars.entries()) {
    const isFun = type.kind === 'fun' || (type.kind === 'poly' && type.type.kind === 'fun');
    const typeStr = typeToString(type);
    const inspected = inspectSymbolByName(name, typeEnv);
    list.push({
      category: isFun ? 'functions' : 'variables',
      name,
      typeString: typeStr,
      signature: inspected?.signature || `${name}: ${typeStr}`,
      details: inspected || undefined
    });
  }

  // 2. GADTs
  for (const [name, gadt] of typeEnv.gadts.entries()) {
    const params = gadt.typeParams.length > 0 ? `<${gadt.typeParams.join(', ')}>` : '';
    const inspected = inspectSymbolByName(name, typeEnv);
    list.push({
      category: 'gadts',
      name,
      typeString: `type ${gadt.name}${params}`,
      signature: `type ${gadt.name}${params}`,
      details: inspected || undefined
    });
  }

  // 3. Type Aliases
  for (const [name, alias] of typeEnv.typeAliases.entries()) {
    const typeStr = typeToString(alias.type);
    const inspected = inspectSymbolByName(name, typeEnv);
    list.push({
      category: 'aliases',
      name,
      typeString: typeStr,
      signature: `type ${name} = ${typeStr}`,
      details: inspected || undefined
    });
  }

  // 4. Modules
  for (const [name, mod] of typeEnv.modules.entries()) {
    const inspected = inspectSymbolByName(name, typeEnv);
    list.push({
      category: 'modules',
      name,
      typeString: `module (${mod.vars.size} exports)`,
      signature: `module ${name}`,
      details: inspected || undefined
    });
  }

  return list;
}


/**
 * Extract autocompletion suggestions based on current cursor position
 */
export function getCompletionInformation(
  code: string,
  line: number,
  col: number,
  context?: LspWorkspaceContext
): CompletionItem[] {
  const lines = code.split('\n');
  if (line < 1 || line > lines.length) return [];
  const lineText = lines[line - 1].substring(0, col - 1);

  // Discover user-defined modules even if code has syntax errors
  const userModuleMatches = code.matchAll(/\bmodule\s+([a-zA-Z_][a-zA-Z0-9_]*)/g);
  const discoveredUserModules = new Set<string>();
  for (const m of userModuleMatches) {
    discoveredUserModules.add(m[1]);
  }

  let env: TypeEnv = createInitialEnv();
  let symbols: ScopeSymbol[] = [];
  let checker = new TypeChecker({ currentFile: context?.filePath });
  try {
    const analyzed = analyzeForLsp(code, context, true);
    env = analyzed.env;
    symbols = analyzed.symbols;
    checker.symbols = symbols;
  } catch {
    env = createInitialEnv();
  }

  function getModuleExports(modName: string): CompletionItem[] {
    const items: CompletionItem[] = [];
    const seen = new Set<string>();

    const modEnv = env.modules.get(modName) || env.stdlibModules?.get(modName);
    if (modEnv) {
      const isStrictMod = Boolean(modEnv.isFileModule || modEnv.isUserModule);
      const exportNames = new Set<string>(modEnv.exports);
      if (exportNames.size === 0 && !isStrictMod) {
        for (const k of modEnv.vars.keys()) exportNames.add(k);
        for (const k of modEnv.gadts.keys()) exportNames.add(k);
        for (const k of modEnv.typeAliases.keys()) exportNames.add(k);
      }

      for (const name of exportNames) {
        if (seen.has(name)) continue;
        seen.add(name);

        const ty = modEnv.vars.get(name);
        let kind: CompletionItem['kind'] = 'function';
        let detail = `member of ${modName}`;
        if (ty) {
          const isFun = ty.kind === 'fun' || (ty.kind === 'poly' && ty.type.kind === 'fun');
          kind = isFun ? 'function' : 'constant';
          detail = `${name}: ${typeToString(ty)}`;
        } else if (modEnv.gadts.has(name) || modEnv.typeAliases.has(name)) {
          kind = 'type';
          detail = `type ${name}`;
        }

        let doc = modEnv.docs?.get(name) || BUILTIN_HOVER_DB[name]?.doc || BUILTIN_HOVER_DB[`${modName}.${name}`]?.doc;
        if (!doc) {
          const stdMod = STDLIB_MODULES.find(m => m.name === modName);
          const stdFn = stdMod?.functions.find(f => f.name === name);
          if (stdFn) {
            doc = stdFn.description;
            if (!detail || detail.startsWith('member of')) detail = stdFn.signature;
          }
        }

        items.push({
          label: name,
          kind,
          detail,
          documentation: doc || `Exported ${kind} \`${name}\` from module \`${modName}\`.`,
          insertText: name
        });
      }

      for (const gName of modEnv.gadts.keys()) {
        if (isStrictMod && !modEnv.exports.has(gName)) continue;
        if (!seen.has(gName)) {
          seen.add(gName);
          items.push({
            label: gName,
            kind: 'type',
            detail: `type ${gName}`,
            documentation: `GADT type \`${gName}\` from module \`${modName}\`.`,
            insertText: gName
          });
        }
      }

      for (const tName of modEnv.typeAliases.keys()) {
        if (isStrictMod && !modEnv.exports.has(tName)) continue;
        if (!seen.has(tName)) {
          seen.add(tName);
          items.push({
            label: tName,
            kind: 'type',
            detail: `type ${tName}`,
            documentation: `Type alias \`${tName}\` from module \`${modName}\`.`,
            insertText: tName
          });
        }
      }
    }

    // Enrich from STDLIB_MODULES
    const stdMod = STDLIB_MODULES.find(m => m.name === modName);
    if (stdMod) {
      for (const fn of stdMod.functions) {
        if (!seen.has(fn.name)) {
          seen.add(fn.name);
          items.push({
            label: fn.name,
            kind: 'function',
            detail: fn.signature,
            documentation: fn.description,
            insertText: fn.name
          });
        }
      }
      if (modName === 'Option') {
        if (!seen.has('Some')) items.push({ label: 'Some', kind: 'constructor', detail: 'Some<a>(val: a): Option<a>', documentation: 'Constructs an Option containing a value.', insertText: 'Some' });
        if (!seen.has('None')) items.push({ label: 'None', kind: 'constructor', detail: 'None: Option<a>', documentation: 'Represents the empty Option variant.', insertText: 'None' });
      } else if (modName === 'Result') {
        if (!seen.has('Ok')) items.push({ label: 'Ok', kind: 'constructor', detail: 'Ok<a, e>(val: a): Result<a, e>', documentation: 'Constructs a success Result value.', insertText: 'Ok' });
        if (!seen.has('Err')) items.push({ label: 'Err', kind: 'constructor', detail: 'Err<a, e>(err: e): Result<a, e>', documentation: 'Constructs an error Result value.', insertText: 'Err' });
      } else if (modName === 'Either') {
        if (!seen.has('Left')) items.push({ label: 'Left', kind: 'constructor', detail: 'Left<l, r>(left: l): Either<l, r>', insertText: 'Left' });
        if (!seen.has('Right')) items.push({ label: 'Right', kind: 'constructor', detail: 'Right<l, r>(right: r): Either<l, r>', insertText: 'Right' });
      } else if (modName === 'Validation') {
        if (!seen.has('Valid')) items.push({ label: 'Valid', kind: 'constructor', detail: 'Valid<a>(val: a): Validation<a>', insertText: 'Valid' });
        if (!seen.has('Invalid')) items.push({ label: 'Invalid', kind: 'constructor', detail: 'Invalid<a>(errs: [string]): Validation<a>', insertText: 'Invalid' });
      }
    }

    return items;
  }

  function getAllModules(): CompletionItem[] {
    const modules: CompletionItem[] = [];
    const seen = new Set<string>();

    for (const stdMod of STDLIB_MODULES) {
      seen.add(stdMod.name);
      modules.push({
        label: stdMod.name,
        kind: 'module',
        detail: `module ${stdMod.name} (${stdMod.category})`,
        documentation: `${stdMod.tagline}\n\n${stdMod.description}`,
        insertText: stdMod.name
      });
    }

    for (const modName of env.modules.keys()) {
      if (!seen.has(modName)) {
        seen.add(modName);
        modules.push({
          label: modName,
          kind: 'module',
          detail: `module ${modName}`,
          documentation: env.modules.get(modName)?.moduleDoc || env.stdlibModules?.get(modName)?.moduleDoc || `Module namespace \`${modName}\`.`,
          insertText: modName
        });
      }
    }

    for (const userMod of discoveredUserModules) {
      if (!seen.has(userMod)) {
        seen.add(userMod);
        modules.push({
          label: userMod,
          kind: 'module',
          detail: `module ${userMod}`,
          documentation: `User-defined module \`${userMod}\`.`,
          insertText: userMod
        });
      }
    }

    return modules;
  }

  // 0. Inside import string specifier: import { ... } from "..." or import "..."
  const importStringMatch = lineText.match(/import(?:\s+\*\s+as\s+[a-zA-Z_][a-zA-Z0-9_]*\s+from|\s+\{[^}]*\}\s+from)?\s+["']([^"']*)$/);
  if (importStringMatch && context?.workspace && context?.filePath) {
    const typedPrefix = importStringMatch[1].toLowerCase();
    const suggestions = context.workspace.listImportPathSuggestions(context.filePath);
    const out: CompletionItem[] = [];
    for (const s of suggestions) {
      if (!typedPrefix || s.specifier.toLowerCase().includes(typedPrefix)) {
        const isPrefix = s.specifier.toLowerCase().startsWith(typedPrefix);
        out.push({
          label: s.specifier,
          kind: s.kind === 'alias' || s.kind === 'relative' ? 'module' : 'constant',
          detail: s.detail,
          documentation: s.filePath
            ? `Import module from \`${s.specifier}\` (\`${s.filePath}\`)`
            : `Import package \`${s.specifier}\``,
          insertText: s.specifier,
          filterText: s.specifier,
          sortText: `${isPrefix ? '0' : '1'}_${s.kind === 'alias' ? '0' : s.kind === 'relative' ? '1' : '2'}_${s.specifier}`
        });
      }
    }
    return out;
  }

  // 1. Inside import member list: import ModuleName.{ ... (supports single- and multi-line imports)
  const fullTextBeforeCursor = lines.slice(0, line - 1).join('\n') + (line > 1 ? '\n' : '') + lineText;
  const importMembersMatch = fullTextBeforeCursor.match(/import\s+([a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*)\s*\.\s*\{([^}]*)$/);
  if (importMembersMatch) {
    const modName = importMembersMatch[1];
    const inner = importMembersMatch[2];
    const parts = inner.split(',');
    const currentPrefix = parts[parts.length - 1].trim().toLowerCase();
    const alreadyImported = new Set(parts.slice(0, -1).map(p => p.trim()).filter(Boolean));

    const exports = getModuleExports(modName);
    const results: CompletionItem[] = [];

    if (!alreadyImported.has('*') && ('*'.startsWith(currentPrefix) || currentPrefix === '')) {
      results.push({
        label: '*',
        kind: 'keyword',
        detail: `Import all exports from ${modName}`,
        documentation: `Imports every exported member of \`${modName}\` into current scope.`,
        insertText: '*',
        filterText: '*',
        sortText: '0_*'
      });
    }

    for (const exp of exports) {
      if (alreadyImported.has(exp.label)) continue;
      if (currentPrefix === '' || exp.label.toLowerCase().includes(currentPrefix)) {
        const isPrefix = exp.label.toLowerCase().startsWith(currentPrefix);
        results.push({
          ...exp,
          filterText: exp.label,
          sortText: isPrefix ? `0_${exp.label}` : `1_${exp.label}`
        });
      }
    }

    return results;
  }

  // 2. Right after import ModuleName. (after dot before {)
  const importDotMatch = lineText.match(/import\s+([a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*)\.\s*([a-zA-Z0-9_{]*)$/);
  if (importDotMatch) {
    const modName = importDotMatch[1];
    const dotPrefix = importDotMatch[2].toLowerCase();
    const results: CompletionItem[] = [
      {
        label: '{ ... }',
        kind: 'snippet',
        detail: `Import specifiers from ${modName}`,
        insertText: '{ ${1:members} }',
        isSnippet: true,
        filterText: '{',
        documentation: `Selectively import members from \`${modName}\`.`,
        sortText: '0_0'
      },
      {
        label: '{ * }',
        kind: 'snippet',
        detail: `Import all exports from ${modName}`,
        insertText: '{ * }',
        filterText: '{*',
        documentation: `Import every exported member of \`${modName}\`.`,
        sortText: '0_1'
      }
    ];

    const exports = getModuleExports(modName);
    for (const exp of exports) {
      if (dotPrefix === '' || exp.label.toLowerCase().includes(dotPrefix) || `{ ${exp.label} }`.toLowerCase().includes(dotPrefix)) {
        const isPrefix = exp.label.toLowerCase().startsWith(dotPrefix);
        results.push({
          ...exp,
          label: exp.label,
          detail: `import ${modName}.{ ${exp.label} }`,
          insertText: `{ ${exp.label} }`,
          filterText: exp.label,
          sortText: isPrefix ? `0_${exp.label}` : `1_${exp.label}`
        });
        results.push({
          ...exp,
          label: `{ ${exp.label} }`,
          detail: `import ${modName}.{ ${exp.label} }`,
          insertText: `{ ${exp.label} }`,
          filterText: `{ ${exp.label} }`,
          sortText: isPrefix ? `0_z_${exp.label}` : `1_z_${exp.label}`
        });
      }
    }
    return results;
  }

  // 3. Right after import or typing module name: import M...
  const importModMatch = lineText.match(/import\s+([a-zA-Z0-9_]*)$/);
  if (importModMatch) {
    const modPrefix = importModMatch[1].toLowerCase();
    const allMods = getAllModules();
    const results: CompletionItem[] = [];

    for (const mod of allMods) {
      if (modPrefix === '' || mod.label.toLowerCase().includes(modPrefix)) {
        const isPrefix = mod.label.toLowerCase().startsWith(modPrefix);
        results.push({
          ...mod,
          filterText: mod.label,
          sortText: isPrefix ? `0_${mod.label}` : `1_${mod.label}`
        });
        results.push({
          label: `${mod.label}.{ ... }`,
          kind: 'snippet',
          detail: `import ${mod.label}.{ members }`,
          insertText: `${mod.label}.{ \${1:members} }`,
          isSnippet: true,
          filterText: `${mod.label} import`,
          documentation: `Import members from \`${mod.label}\`.\n\n${mod.documentation || ''}`,
          sortText: isPrefix ? `0_${mod.label}_0` : `1_${mod.label}_0`
        });
        results.push({
          label: `${mod.label}.{ * }`,
          kind: 'snippet',
          detail: `import ${mod.label}.{ * }`,
          insertText: `${mod.label}.{ * }`,
          filterText: `${mod.label} *`,
          documentation: `Import all exports from \`${mod.label}\`.\n\n${mod.documentation || ''}`,
          sortText: isPrefix ? `0_${mod.label}_1` : `1_${mod.label}_1`
        });
      }
    }

    return results;
  }

  // 3b. TypeScript style import { ...
  const importBracesMatch = lineText.match(/import\s*\{\s*([a-zA-Z0-9_]*)$/);
  if (importBracesMatch) {
    const bracePrefix = importBracesMatch[1].toLowerCase();
    const allMods = getAllModules();
    const results: CompletionItem[] = [];
    for (const mod of allMods) {
      if (bracePrefix === '' || mod.label.toLowerCase().includes(bracePrefix)) {
        results.push({
          label: `${mod.label}.{ ... }`,
          kind: 'snippet',
          detail: `TypeLang uses: import ${mod.label}.{ members }`,
          insertText: `${mod.label}.{ \${1:members} }`,
          isSnippet: true,
          documentation: `In TypeLang, module imports follow \`import ${mod.label}.{ members }\` syntax.`,
          sortText: `0_${mod.label}`
        });
      }
    }
    return results;
  }

  // 4. Dot member access on object chain: expr.prop or Module.prop
  const dotMatch = lineText.match(/([a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*)\s*\.\s*([a-zA-Z0-9_]*)$/);
  if (dotMatch) {
    const objectChain = dotMatch[1].split('.');
    const propPrefix = dotMatch[2].toLowerCase();
    const rootName = objectChain[0];

    // Check if rootName is a module
    if (env.modules.has(rootName) || STDLIB_MODULES.some(m => m.name === rootName) || discoveredUserModules.has(rootName)) {
      let currentModEnv: TypeEnv | undefined = env.modules.get(rootName) || env.stdlibModules?.get(rootName);
      let currentModName = rootName;
      for (let i = 1; i < objectChain.length; i++) {
        const seg = objectChain[i];
        if (currentModEnv?.modules.has(seg)) {
          currentModEnv = currentModEnv.modules.get(seg);
          currentModName = seg;
        }
      }
      const exports = getModuleExports(currentModName);
      return exports
        .filter(e => propPrefix === '' || e.label.toLowerCase().includes(propPrefix))
        .map(e => ({
          ...e,
          sortText: e.label.toLowerCase().startsWith(propPrefix) ? `0_${e.label}` : `1_${e.label}`
        }));
    }

    // Check in-scope symbols (record, object)
    let sym: any = null;
    for (let i = checker.symbols.length - 1; i >= 0; i--) {
      if (checker.symbols[i].name === rootName) {
        sym = checker.symbols[i];
        break;
      }
    }
    if (!sym && env.vars.has(rootName)) {
      sym = { name: rootName, type: env.vars.get(rootName)!, kind: 'variable' };
    }

    if (sym) {
      let currentType: Type = prune(sym.type);
      for (let i = 1; i < objectChain.length; i++) {
        const prop = objectChain[i];
        if (currentType.kind === 'rec') {
          const field = currentType.fields.find(f => f.name === prop);
          if (!field) return [];
          currentType = prune(field.type);
        } else {
          return [];
        }
      }

      if (currentType.kind === 'rec') {
        return currentType.fields
          .filter(f => propPrefix === '' || f.name.toLowerCase().includes(propPrefix))
          .map(f => {
            const isFun = f.type.kind === 'fun';
            return {
              label: f.name,
              kind: isFun ? 'method' : 'property',
              detail: `${f.name}: ${typeToString(f.type)}`,
              documentation: `Record field \`${f.name}\``,
              insertText: f.name,
              sortText: f.name.toLowerCase().startsWith(propPrefix) ? `0_${f.name}` : `1_${f.name}`
            };
          });
      }
    }

    return [];
  }

  // 5. General scope: Built-ins, In-scope symbols, Modules, Types, Keywords & Snippets
  const identMatch = lineText.match(/([a-zA-Z_][a-zA-Z0-9_]*)$/);
  const prefix = identMatch ? identMatch[1].toLowerCase() : '';

  const results: CompletionItem[] = [];
  const seenLabels = new Set<string>();

  const add = (item: CompletionItem) => {
    if (!seenLabels.has(item.label)) {
      seenLabels.add(item.label);
      const lower = item.label.toLowerCase();
      if (prefix === '' || lower.includes(prefix)) {
        const isPrefixMatch = prefix !== '' && lower.startsWith(prefix);
        results.push({
          ...item,
          sortText: item.sortText || (isPrefixMatch ? `0_${item.label}` : `1_${item.label}`)
        });
      }
    }
  };

  // A. In-scope environment variables (includes imported functions/values, top-level lets/functions, and root builtins)
  for (const [varName, varType] of env.vars.entries()) {
    if (varName.startsWith('__')) continue;
    const isFun = varType.kind === 'fun' || (varType.kind === 'poly' && varType.type.kind === 'fun');
    const doc = env.docs?.get(varName) || getRootBuiltinDoc(varName) || BUILTIN_HOVER_DB[varName]?.doc;
    add({
      label: varName,
      kind: isFun ? 'function' : 'variable',
      detail: `${varName}: ${typeToString(varType)}`,
      documentation: doc || `In-scope ${isFun ? 'function' : 'variable'} \`${varName}\`.`,
      insertText: varName
    });
  }

  // B. In-scope GADTs & constructors from environment
  for (const [gName, gVal] of env.gadts.entries()) {
    add({
      label: gName,
      kind: 'type',
      detail: `type ${gName}`,
      documentation: `GADT type \`${gName}\`.`,
      insertText: gName
    });
    for (const ctor of gVal.constructors) {
      add({
        label: ctor.name,
        kind: 'constructor',
        detail: `constructor ${ctor.name}`,
        documentation: `Constructor for GADT \`${gName}\`.`,
        insertText: ctor.name
      });
    }
  }

  // C. In-scope type aliases from environment
  for (const [tName] of env.typeAliases.entries()) {
    add({
      label: tName,
      kind: 'type',
      detail: `type ${tName}`,
      documentation: `Type alias \`${tName}\`.`,
      insertText: tName
    });
  }

  // D. Built-in functions (root builtins, including math, string, array, timer, and I/O helpers)
  const rootBuiltins = [
    { label: 'print', detail: 'function print<T>(val: T): void', doc: 'Prints a value to standard output without adding a trailing newline.' },
    { label: 'println', detail: 'function println<T>(val: T): void', doc: 'Prints a value to standard output followed by a trailing newline.' },
    { label: 'to_string', detail: 'function to_string<T>(val: T): string', doc: 'Converts any value (number, boolean, record, tuple) into its canonical string representation.' },
    { label: 'concat', detail: 'function concat(a: string, b: string): string', doc: 'Concatenates two string values into a single string.' },
    { label: 'requestAnimationFrame', detail: 'function requestAnimationFrame(callback: () => void): void', doc: 'Schedules a callback for the next animation frame in browser runtimes.' },
    { label: 'setInterval', detail: 'function setInterval(callback: () => void, ms: number): number', doc: 'Repeatedly invokes a callback at the requested millisecond interval.' },
    { label: 'clearInterval', detail: 'function clearInterval(handle: number): void', doc: 'Cancels a repeating timer created by setInterval.' },
    { label: 'setTimeout', detail: 'function setTimeout(callback: () => void, ms: number): number', doc: 'Schedules a callback to run once after a delay.' },
    { label: 'clearTimeout', detail: 'function clearTimeout(handle: number): void', doc: 'Cancels a pending one-shot timer created by setTimeout.' },
    { label: 'time_now', detail: 'function time_now(): number', doc: 'Returns the current UNIX timestamp in milliseconds.' },
    { label: 'parse_int', detail: 'function parse_int(s: string): number', doc: 'Parses an integer number from a string representation.' },
    { label: 'parse_float', detail: 'function parse_float(s: string): number', doc: 'Parses a floating-point number from a string representation.' },
    { label: 'math_sqrt', detail: 'function math_sqrt(x: number): number', doc: 'Returns the square root of a non-negative number.' },
    { label: 'math_abs', detail: 'function math_abs(x: number): number', doc: 'Returns the absolute value of a number.' },
    { label: 'math_floor', detail: 'function math_floor(x: number): number', doc: 'Rounds a floating point number down to the nearest integer.' },
    { label: 'math_ceil', detail: 'function math_ceil(x: number): number', doc: 'Rounds a floating point number up to the nearest integer.' },
    { label: 'math_round', detail: 'function math_round(x: number): number', doc: 'Rounds a number to the nearest integer.' },
    { label: 'math_min', detail: 'function math_min(a: number, b: number): number', doc: 'Returns the minimum of two numbers.' },
    { label: 'math_max', detail: 'function math_max(a: number, b: number): number', doc: 'Returns the maximum of two numbers.' },
    { label: 'math_pow', detail: 'function math_pow(base: number, exp: number): number', doc: 'Calculates base raised to the power of exp.' },
    { label: 'math_random', detail: 'function math_random(): number', doc: 'Generates a random floating-point number between 0 and 1.' },
    { label: 'str_len', detail: 'function str_len(s: string): number', doc: 'Returns the character length of a string.' },
    { label: 'str_slice', detail: 'function str_slice(s: string, start: number, end: number): string', doc: 'Extracts a substring slice.' },
    { label: 'str_split', detail: 'function str_split(s: string, delimiter: string): [string]', doc: 'Splits a string by a delimiter into an array of substrings.' },
    { label: 'str_contains', detail: 'function str_contains(s: string, substring: string): boolean', doc: 'Checks if a string contains a given substring.' },
    { label: 'array_len', detail: 'function array_len<T>(arr: [T]): number', doc: 'Returns the number of elements in an array.' },
    { label: 'array_map', detail: 'function array_map<A, B>(arr: [A], fn: (x: A) => B): [B]', doc: 'Transforms each element in an array using a mapper callback.' },
    { label: 'array_filter', detail: 'function array_filter<A>(arr: [A], predicate: (x: A) => boolean): [A]', doc: 'Filters array elements matching a boolean predicate.' },
    { label: 'array_reduce', detail: 'function array_reduce<A, B>(arr: [A], initial: B, reducer: (acc: B, elem: A) => B): B', doc: 'Reduces an array to a single accumulated value.' },
    { label: 'array_push', detail: 'function array_push<A>(arr: [A], elem: A): [A]', doc: 'Appends an element to the end of an array.' },
    { label: 'h', detail: 'function h(tag: string, props: any, children: [any]): any', doc: 'Creates a Virtual DOM node element with tag, properties/event handlers, and children.' },
    { label: 'mount', detail: 'function mount(containerId: string, vnode: any): void', doc: 'Mounts a TypeLang Virtual DOM tree into the specified DOM element container ID.' },
    { label: 'getElementById', detail: 'function getElementById(id: string): any', doc: 'Retrieves a DOM element handle by its HTML element ID.' },
    { label: 'createElement', detail: 'function createElement(tag: string): any', doc: 'Creates a new DOM element with the given HTML tag name.' },
    { label: 'playTone', detail: 'function playTone(freq: number, duration: number, waveType: string, volume: number): void', doc: 'Plays an audio tone through Web Audio API.' },
    { label: 'playRamp', detail: 'function playRamp(startFreq: number, endFreq: number, duration: number, waveType: string, volume: number): void', doc: 'Plays a frequency sweep/ramp sound.' },
    { label: 'playSequence', detail: 'function playSequence(notes: [number], noteDuration: number, waveType: string, volume: number): void', doc: 'Plays an ordered sequence of note frequencies.' },
    { label: 'confetti', detail: 'function confetti(count: number, spread: number, originY: number): void', doc: 'Triggers a colorful particle confetti celebration on screen.' }
  ];
  for (const b of rootBuiltins) {
    add({
      label: b.label,
      kind: 'function',
      detail: b.detail,
      documentation: b.doc,
      insertText: b.label,
      filterText: b.label
    });
  }

  // E. Built-in modules
  for (const mod of getAllModules()) {
    add({
      ...mod,
      filterText: mod.label
    });
  }

  // F. Qualified standard library functions (only for modules currently in scope)
  for (const stdMod of STDLIB_MODULES) {
    if (!env.modules.has(stdMod.name)) continue;
    for (const fn of stdMod.functions) {
      const qualified = `${stdMod.name}.${fn.name}`;
      if (prefix === '' || qualified.toLowerCase().includes(prefix) || fn.name.toLowerCase().includes(prefix)) {
        add({
          label: qualified,
          kind: 'function',
          detail: `${qualified}: ${fn.signature}`,
          documentation: fn.description,
          insertText: qualified,
          filterText: `${fn.name} ${qualified}`
        });
      }
    }
  }

  // G. Built-in constructors & constants
  const constructors = [
    { label: 'Some', detail: 'Some<a>(val: a): Option<a>', doc: 'Constructs an Option containing a value.' },
    { label: 'None', detail: 'None: Option<a>', doc: 'Represents an empty Option value.' },
    { label: 'Ok', detail: 'Ok<a, e>(val: a): Result<a, e>', doc: 'Constructs a success Result value.' },
    { label: 'Err', detail: 'Err<a, e>(err: e): Result<a, e>', doc: 'Constructs an error Result value.' },
    ...(env.vars.has('Left') ? [{ label: 'Left', detail: 'Left<l, r>(left: l): Either<l, r>', doc: 'Constructs the Left variant of Either.' }] : []),
    ...(env.vars.has('Right') ? [{ label: 'Right', detail: 'Right<l, r>(right: r): Either<l, r>', doc: 'Constructs the Right variant of Either.' }] : []),
    { label: 'Valid', detail: 'Valid<a>(val: a): Validation<a>', doc: 'Constructs a valid Validation value.' },
    { label: 'Invalid', detail: 'Invalid<a>(errs: [string]): Validation<a>', doc: 'Constructs an invalid Validation error accumulator.' },
    { label: 'true', detail: 'boolean (literal true)', doc: 'Boolean true constant value.' },
    { label: 'false', detail: 'boolean (literal false)', doc: 'Boolean false constant value.' }
  ];
  for (const c of constructors) {
    add({
      label: c.label,
      kind: c.label === 'true' || c.label === 'false' ? 'constant' : 'constructor',
      detail: c.detail,
      documentation: c.doc,
      insertText: c.label
    });
  }

  // H. Built-in types
  const builtinTypes = [
    'number', 'string', 'boolean', 'void', 'any', 'never', 'unknown',
    'Option', 'Result', 'List', 'Array', 'Map', 'Set', 'Promise'
  ];
  for (const t of builtinTypes) {
    add({
      label: t,
      kind: 'type',
      detail: `type ${t}`,
      documentation: `TypeLang type \`${t}\`.`,
      insertText: t
    });
  }

  // I. In-scope scoped symbols (function parameters, local variables, lambdas, patterns)
  for (let i = checker.symbols.length - 1; i >= 0; i--) {
    const s = checker.symbols[i];
    if (s.name && !s.name.startsWith('__')) {
      const isFun = s.type && (s.type.kind === 'fun' || (s.type.kind === 'poly' && s.type.type.kind === 'fun'));
      add({
        label: s.name,
        kind: isFun ? 'function' : s.kind === 'constructor' ? 'constructor' : s.kind === 'gadt' ? 'type' : 'variable',
        detail: s.type ? `${s.name}: ${typeToString(s.type)}` : s.name,
        documentation: s.doc || `In-scope ${s.kind} \`${s.name}\``,
        insertText: s.name
      });
    }
  }

  // F. Keywords & Language Snippets
  const snippets: CompletionItem[] = [
    {
      label: 'import',
      kind: 'snippet',
      detail: 'import Module.{ members }',
      insertText: 'import ${1:Module}.{ ${2:members} }',
      isSnippet: true,
      documentation: 'Import exported members from a module'
    },
    {
      label: 'let',
      kind: 'snippet',
      detail: 'let name = value',
      insertText: 'let ${1:name} = ${2:value};',
      isSnippet: true,
      documentation: 'Declare an immutable let variable binding'
    },
    {
      label: 'let mut',
      kind: 'snippet',
      detail: 'let mut name = value',
      insertText: 'let mut ${1:name} = ${2:value};',
      isSnippet: true,
      documentation: 'Declare a mutable variable binding'
    },
    {
      label: 'function',
      kind: 'snippet',
      detail: 'function name(param: type): returnType',
      insertText: 'function ${1:name}(${2:param}: ${3:number}): ${4:void} {\n  $0\n}',
      isSnippet: true,
      documentation: 'Define a function declaration'
    },
    {
      label: 'type (GADT)',
      kind: 'snippet',
      detail: 'type GADT<a> = | Ctor(val: a): GADT<a>',
      insertText: 'type ${1:Expr}<a> =\n  | ${2:Lit}(value: number): ${1:Expr}<number>\n  | ${3:Bool}(value: boolean): ${1:Expr}<boolean>',
      isSnippet: true,
      documentation: 'Declare a Generalized Algebraic Data Type (GADT)'
    },
    {
      label: 'match',
      kind: 'snippet',
      detail: 'match (expr) { Pattern => result }',
      insertText: 'match (${1:expr}) {\n  ${2:Pattern} => ${3:result}\n  ... => ${4:fallback}\n}',
      isSnippet: true,
      documentation: 'Exhaustive pattern match expression'
    },
    {
      label: 'switch',
      kind: 'snippet',
      detail: 'switch (expr) { case val => result }',
      insertText: 'switch (${1:expr}) {\n  case ${2:value} => ${3:result};\n  default => ${4:fallback};\n}',
      isSnippet: true,
      documentation: 'Multi-branch switch statement'
    },
    {
      label: 'module',
      kind: 'snippet',
      detail: 'module Name { export ... }',
      insertText: 'module ${1:ModuleName} {\n  export function ${2:doWork}(): ${3:void} {\n    $0\n  }\n}',
      isSnippet: true,
      documentation: 'Define a named module namespace with exports'
    },
    {
      label: 'extern function',
      kind: 'snippet',
      detail: 'extern function name(param: type): returnType;',
      insertText: 'extern function ${1:name}(${2:param}: ${3:string}): ${4:void};',
      isSnippet: true,
      documentation: 'Declare a foreign JavaScript function interface binding'
    },
    {
      label: 'if',
      kind: 'snippet',
      detail: 'if (condition) { ... }',
      insertText: 'if (${1:condition}) {\n  $0\n}',
      isSnippet: true,
      documentation: 'Conditional branch statement'
    },
    {
      label: 'if else',
      kind: 'snippet',
      detail: 'if (condition) { ... } else { ... }',
      insertText: 'if (${1:condition}) {\n  ${2:then}\n} else {\n  ${3:else}\n}',
      isSnippet: true,
      documentation: 'Conditional if-else branch statement'
    },
    {
      label: 'for',
      kind: 'snippet',
      detail: 'for (let mut i = 0; i < len; i = i + 1) { ... }',
      insertText: 'for (let mut ${1:i} = 0; ${1:i} < ${2:len}; ${1:i} = ${1:i} + 1) {\n  $0\n}',
      isSnippet: true,
      documentation: 'Standard iterative for-loop'
    },
    {
      label: 'while',
      kind: 'snippet',
      detail: 'while (condition) { ... }',
      insertText: 'while (${1:condition}) {\n  $0\n}',
      isSnippet: true,
      documentation: 'Conditional while-loop'
    },
    {
      label: 'do',
      kind: 'snippet',
      detail: 'do(Monad) { x <- comp; pure res }',
      insertText: 'do {\n  ${1:x} <- ${2:computation};\n  pure ${3:result};\n}',
      isSnippet: true,
      documentation: 'Monadic do-notation block with bind statements and pure return'
    },
    {
      label: 'where',
      kind: 'snippet',
      detail: 'where { let helper = val }',
      insertText: 'where {\n  let ${1:helper} = ${2:value};\n}',
      isSnippet: true,
      documentation: 'Scoped auxiliary bindings and helper functions'
    },
    {
      label: 'pure',
      kind: 'keyword',
      detail: 'pure value',
      insertText: 'pure ${1:value}',
      isSnippet: true,
      documentation: 'Lifts a pure value into the current monad'
    },
    {
      label: 'return',
      kind: 'keyword',
      detail: 'return value;',
      insertText: 'return ${1:value};',
      isSnippet: true,
      documentation: 'Returns a value from a function'
    },
    {
      label: 'export',
      kind: 'keyword',
      detail: 'export declaration',
      insertText: 'export ',
      documentation: 'Exports a symbol from the current module'
    }
  ];

  for (const snip of snippets) {
    add(snip);
  }

  return results;
}

// ==================== CROSS-FILE RENAME REFACTORING & MISSING-IMPORT QUICK-FIXES ====================

export interface RenameEdit {
  filePath: string;
  line: number;
  startCol: number;
  endCol: number;
  oldText: string;
  newText: string;
}

export interface RenameResult {
  oldName: string;
  newName: string;
  edits: RenameEdit[];
  affectedFiles: string[];
  error?: string;
}

const TYPELANG_RESERVED_KEYWORDS = new Set([
  'let', 'mut', 'function', 'fn', 'type', 'module', 'import', 'export', 'as', 'from',
  'if', 'then', 'else', 'match', 'switch', 'case', 'default', 'for', 'while', 'in',
  'break', 'continue', 'return', 'do', 'pure', 'where', 'extern', 'true', 'false', 'self'
]);

function findExactIdentTokenSpan(
  source: string,
  name: string,
  hintLine: number,
  hintCol: number
): { line: number; startCol: number; endCol: number } | null {
  try {
    const tokens = new Lexer(source).tokenize();
    const sameLineMatches = tokens.filter(
      t => t.type === 'IDENT' && t.value === name && t.loc?.line === hintLine
    );
    if (sameLineMatches.length === 0) return null;

    // Prefer exact col match first, then first match at or after hintCol (e.g. `function foo` -> `foo`)
    const exact = sameLineMatches.find(t => t.loc.col === hintCol);
    if (exact) {
      return { line: exact.loc.line, startCol: exact.loc.col, endCol: exact.loc.col + name.length };
    }
    const atOrAfter = sameLineMatches.filter(t => t.loc.col >= hintCol);
    const chosen = atOrAfter.length > 0 ? atOrAfter[0] : sameLineMatches[0];
    return { line: chosen.loc.line, startCol: chosen.loc.col, endCol: chosen.loc.col + name.length };
  } catch {
    return null;
  }
}

function isSameDefinitionOrigin(
  sym: ScopeSymbol,
  targetName: string,
  defFile: string | undefined,
  defLine: number,
  defCol: number,
  symFile: string | undefined
): boolean {
  if (sym.name !== targetName) return false;
  if (sym.kind === 'reference') {
    if (!sym.scopeRange) return false;
    const refFile = sym.scopeRange.file || symFile;
    if (defFile && refFile && refFile !== defFile) return false;
    return sym.scopeRange.startLine === defLine;
  }
  if (!sym.loc) return false;
  const declFile = sym.loc.file || symFile;
  if (defFile && declFile && declFile !== defFile) return false;
  if (sym.loc.line !== defLine) return false;
  // Disambiguate multiple declarations on the same line when col differs significantly
  if (sym.loc.col === defCol) return true;
  return Math.abs(sym.loc.col - defCol) <= 2;
}

interface ResolvedSymbolOccurrence {
  filePath: string;
  line: number;
  startCol: number;
  endCol: number;
  isDeclaration: boolean;
  lineText: string;
}

interface ResolvedSymbolOccurrencesResult {
  word: string;
  occurrences: ResolvedSymbolOccurrence[];
  error?: string;
}

function resolveSymbolOccurrences(
  code: string,
  line: number,
  col: number,
  context?: LspWorkspaceContext,
  options: { includeDeclaration?: boolean } = {}
): ResolvedSymbolOccurrencesResult {
  const includeDeclaration = options.includeDeclaration !== false;
  const word = getWordAtPosition(code, line, col);
  if (!word) {
    return { word: '', occurrences: [], error: 'No symbol found at cursor position.' };
  }

  const activeFile = context?.filePath || 'main.tl';
  const workspace = context?.workspace;

  const fileSources = new Map<string, string>();
  const fileSymbols = new Map<string, ScopeSymbol[]>();

  if (workspace && context?.filePath) {
    const projectFiles = workspace.listWorkspaceSourceFiles(context.filePath);
    if (!projectFiles.includes(activeFile)) projectFiles.push(activeFile);
    for (const fp of projectFiles) {
      try {
        workspace.checkFile(fp);
      } catch {
        // Ignore broken sibling files so navigation still works on valid files
      }
      const rec = workspace.getFileRecord(fp);
      const src = workspace.getHost().readFile(fp);
      if (rec && src !== null) {
        fileSources.set(fp, src);
        fileSymbols.set(fp, rec.checker.symbols);
      }
    }
    if (!fileSources.has(activeFile)) {
      fileSources.set(activeFile, code);
    }
    if (!fileSymbols.has(activeFile)) {
      const { symbols } = analyzeForLsp(code, context, true);
      fileSymbols.set(activeFile, symbols);
    }
  } else {
    fileSources.set(activeFile, code);
    const { symbols } = analyzeForLsp(code, context, true);
    fileSymbols.set(activeFile, symbols);
  }

  const activeSymbols = fileSymbols.get(activeFile) || [];
  const matched = findMatchingSymbol(activeSymbols, word, line, col);
  if (!matched) {
    return { word, occurrences: [], error: `Unable to resolve symbol '${word}' for rename.` };
  }

  let defFile: string | undefined;
  let defLine: number;
  let defCol: number;
  let isExportedOrCrossFile = false;

  if (matched.kind === 'reference' && matched.scopeRange) {
    defFile = matched.scopeRange.file || activeFile;
    defLine = matched.scopeRange.startLine;
    defCol = matched.scopeRange.startCol;
    isExportedOrCrossFile = defFile !== activeFile;
  } else if (matched.loc) {
    defFile = matched.loc.file || activeFile;
    defLine = matched.loc.line;
    defCol = matched.loc.col;
    isExportedOrCrossFile = Boolean(matched.isExported);
  } else {
    return {
      word,
      occurrences: [],
      error: `Symbol '${word}' cannot be renamed (built-in or synthetic).`,
    };
  }

  if (defFile && fileSymbols.has(defFile)) {
    const defSym = fileSymbols.get(defFile)!.find(
      s => s.kind !== 'reference' && s.name === word && s.loc?.line === defLine
    );
    if (
      defSym?.isExported ||
      defSym?.kind === 'constructor' ||
      defSym?.kind === 'gadt' ||
      defSym?.kind === 'type_alias'
    ) {
      isExportedOrCrossFile = true;
    }
  }

  const seen = new Set<string>();
  const occurrences: ResolvedSymbolOccurrence[] = [];

  const pushOccurrence = (fp: string, hintLine: number, hintCol: number, isDecl: boolean) => {
    if (isDecl && !includeDeclaration) return;
    const src = fileSources.get(fp);
    if (!src) return;
    const span = findExactIdentTokenSpan(src, word, hintLine, hintCol);
    if (!span) return;
    const key = `${fp}:${span.line}:${span.startCol}:${span.endCol}`;
    if (seen.has(key)) return;
    seen.add(key);
    const lines = src.split('\n');
    occurrences.push({
      filePath: fp,
      line: span.line,
      startCol: span.startCol,
      endCol: span.endCol,
      isDeclaration: isDecl,
      lineText: (lines[span.line - 1] ?? '').trim(),
    });
  };

  if (defFile && fileSources.has(defFile)) {
    pushOccurrence(defFile, defLine, defCol, true);
  }

  const filesToScan = isExportedOrCrossFile ? Array.from(fileSymbols.keys()) : [defFile || activeFile];
  for (const fp of filesToScan) {
    const syms = fileSymbols.get(fp) || [];
    for (const sym of syms) {
      if (!sym.loc) continue;
      if (isSameDefinitionOrigin(sym, word, defFile, defLine, defCol, fp)) {
        const isDecl =
          sym.kind !== 'reference' &&
          fp === defFile &&
          sym.loc.line === defLine &&
          Math.abs(sym.loc.col - defCol) <= 2;
        pushOccurrence(fp, sym.loc.line, sym.loc.col, isDecl);
      }
    }
  }

  return { word, occurrences };
}

/**
 * Computes safe cross-file rename edits (F2) for the symbol under `(line, col)`.
 * Respects lexical scoping for locals and strict `export` bindings across workspace files.
 */
export function getRenameLocations(
  code: string,
  line: number,
  col: number,
  newName: string,
  context?: LspWorkspaceContext
): RenameResult {
  const trimmedNew = newName.trim();
  const word = getWordAtPosition(code, line, col);
  if (!word) {
    return { oldName: '', newName: trimmedNew, edits: [], affectedFiles: [], error: 'No symbol found at cursor position.' };
  }
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(trimmedNew) || TYPELANG_RESERVED_KEYWORDS.has(trimmedNew)) {
    return { oldName: word, newName: trimmedNew, edits: [], affectedFiles: [], error: `'${trimmedNew}' is not a valid TypeLang identifier.` };
  }
  if (trimmedNew === word) {
    return { oldName: word, newName: trimmedNew, edits: [], affectedFiles: [] };
  }

  const resolved = resolveSymbolOccurrences(code, line, col, context, { includeDeclaration: true });
  if (resolved.error) {
    return { oldName: resolved.word || word, newName: trimmedNew, edits: [], affectedFiles: [], error: resolved.error };
  }

  const edits: RenameEdit[] = resolved.occurrences.map(occ => ({
    filePath: occ.filePath,
    line: occ.line,
    startCol: occ.startCol,
    endCol: occ.endCol,
    oldText: resolved.word,
    newText: trimmedNew,
  }));

  // Sort edits in reverse order per file so sequential text application stays stable
  edits.sort((a, b) => {
    if (a.filePath !== b.filePath) return a.filePath.localeCompare(b.filePath);
    if (a.line !== b.line) return b.line - a.line;
    return b.startCol - a.startCol;
  });

  const affectedFiles = Array.from(new Set(edits.map(e => e.filePath))).sort();
  return { oldName: resolved.word, newName: trimmedNew, edits, affectedFiles };
}

/**
 * Generates missing-import quick-fixes for undefined identifiers matching exports in sibling workspace files.
 */
export function getMissingImportQuickFixes(
  undefinedSymbol: string,
  context?: LspWorkspaceContext
): Array<{ title: string; moduleSpecifier: string; filePath: string; importText: string }> {
  if (!context?.workspace || !context?.filePath) return [];
  return context.workspace.findExportedSymbolCandidates(undefinedSymbol, context.filePath).map(cand => ({
    title: `💡 Import '${undefinedSymbol}' from "${cand.moduleSpecifier}"`,
    moduleSpecifier: cand.moduleSpecifier,
    filePath: cand.filePath,
    importText: `import { ${undefinedSymbol} } from ${JSON.stringify(cand.moduleSpecifier)};\n`
  }));
}

export interface ReferenceLocation {
  filePath: string;
  line: number;
  startCol: number;
  endCol: number;
  isDeclaration: boolean;
  lineText: string;
}

/**
 * Finds all references (Shift+F12) to the symbol under `(line, col)` across workspace files,
 * respecting lexical scoping and strict `export` bindings.
 */
export function getReferencesLocations(
  code: string,
  line: number,
  col: number,
  context?: LspWorkspaceContext,
  options: { includeDeclaration?: boolean } = {}
): ReferenceLocation[] {
  const resolved = resolveSymbolOccurrences(code, line, col, context, options);
  if (resolved.error) return [];

  const refs: ReferenceLocation[] = resolved.occurrences.map(occ => ({
    filePath: occ.filePath,
    line: occ.line,
    startCol: occ.startCol,
    endCol: occ.endCol,
    isDeclaration: occ.isDeclaration,
    lineText: occ.lineText,
  }));

  refs.sort((a, b) => {
    if (a.filePath !== b.filePath) return a.filePath.localeCompare(b.filePath);
    if (a.line !== b.line) return a.line - b.line;
    return a.startCol - b.startCol;
  });

  return refs;
}

export interface SignatureParameterInfo {
  label: string;
  documentation?: string;
}

export interface SignatureInfo {
  label: string;
  documentation?: string;
  parameters: SignatureParameterInfo[];
}

export interface SignatureHelpResult {
  signatures: SignatureInfo[];
  activeSignature: number;
  activeParameter: number;
}

function findEnclosingCallSite(
  code: string,
  line: number,
  col: number
): { qualifier?: string; callee: string; activeParameter: number } | null {
  const lines = code.split('\n');
  let offset = 0;
  const maxLine = Math.min(lines.length, Math.max(1, line));
  for (let i = 0; i < maxLine - 1; i++) {
    offset += lines[i].length + 1;
  }
  const cursorOffset = offset + Math.max(0, Math.min((lines[maxLine - 1] ?? '').length, col - 1));
  const prefix = code.slice(0, cursorOffset);

  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let commaCount = 0;
  let callParenIdx = -1;

  for (let i = prefix.length - 1; i >= 0; i--) {
    const ch = prefix[i];
    // Skip simple quoted strings backwards
    if (ch === '"' || ch === '\'' || ch === '`') {
      const quote = ch;
      i--;
      while (i >= 0) {
        if (prefix[i] === quote && prefix[i - 1] !== '\\') break;
        i--;
      }
      continue;
    }
    if (ch === ')') parenDepth++;
    else if (ch === ']') bracketDepth++;
    else if (ch === '}') braceDepth++;
    else if (ch === '[') { if (bracketDepth > 0) bracketDepth--; }
    else if (ch === '{') { if (braceDepth > 0) braceDepth--; }
    else if (ch === '(') {
      if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
        callParenIdx = i;
        break;
      }
      if (parenDepth > 0) parenDepth--;
    } else if (ch === ',' && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      commaCount++;
    }
  }

  if (callParenIdx < 0) return null;
  const beforeParen = prefix.slice(0, callParenIdx).replace(/\s+$/, '');
  const qualifiedMatch = beforeParen.match(/([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)$/);
  if (qualifiedMatch) {
    return { qualifier: qualifiedMatch[1], callee: qualifiedMatch[2], activeParameter: commaCount };
  }
  const simpleMatch = beforeParen.match(/([A-Za-z_][A-Za-z0-9_]*)$/);
  if (!simpleMatch) return null;
  return { callee: simpleMatch[1], activeParameter: commaCount };
}

function buildSignatureFromFunType(
  name: string,
  rawType: any,
  documentation?: string
): SignatureInfo | null {
  let t = rawType;
  while (t && t.kind === 'poly') t = t.type;
  if (!t || t.kind !== 'fun') return null;

  const params: SignatureParameterInfo[] = (t.params || []).map((pt: any, i: number) => ({
    label: `arg${i + 1}: ${typeToString(pt)}`,
  }));
  const retStr = typeToString(t.returnType);
  const label = `${name}(${params.map(p => p.label).join(', ')}): ${retStr}`;
  return { label, documentation, parameters: params };
}

function parseParamsFromSigString(sigStr: string): SignatureParameterInfo[] {
  const open = sigStr.indexOf('(');
  const close = sigStr.lastIndexOf(')');
  if (open < 0 || close <= open) return [];
  const inner = sigStr.slice(open + 1, close).trim();
  if (!inner) return [];
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '(' || ch === '<' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === '>' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts.map(p => ({ label: p }));
}

/**
 * Provides parameter signature help inside function/method/constructor calls `fn(a, |)`.
 */
export function getSignatureHelp(
  code: string,
  line: number,
  col: number,
  context?: LspWorkspaceContext
): SignatureHelpResult | null {
  const call = findEnclosingCallSite(code, line, col);
  if (!call) return null;

  let sig: SignatureInfo | null = null;

  try {
    const { env, symbols } = analyzeForLsp(code, context);

    if (call.qualifier) {
      const modEnv = env.modules.get(call.qualifier);
      if (modEnv) {
        const isStrict = Boolean(modEnv.isFileModule || modEnv.isUserModule);
        const memberType = (!isStrict || modEnv.exports.has(call.callee)) ? modEnv.vars.get(call.callee) : undefined;
        if (memberType) {
          sig = buildSignatureFromFunType(
            `${call.qualifier}.${call.callee}`,
            memberType,
            modEnv.docs?.get(call.callee)
          );
        }
      }
      if (!sig) {
        const stdMod = STDLIB_MODULES.find(m => m.name === call.qualifier);
        const fnDoc = stdMod?.functions.find(f => f.name === call.callee);
        if (fnDoc?.signature) {
          sig = {
            label: fnDoc.signature,
            documentation: fnDoc.description,
            parameters: parseParamsFromSigString(fnDoc.signature),
          };
        }
      }
    } else {
      // Try exact scoped variable/function symbol first
      const varType = env.vars.get(call.callee);
      const symDoc = symbols.find(s => s.name === call.callee && s.doc)?.doc || getRootBuiltinDoc(call.callee);
      if (varType) {
        sig = buildSignatureFromFunType(call.callee, varType, symDoc);
      }
      if (!sig) {
        const sym = symbols.find(
          s => s.name === call.callee && (s.kind === 'function' || s.kind === 'constructor' || s.kind === 'variable') && s.type
        );
        if (sym?.type) {
          sig = buildSignatureFromFunType(call.callee, sym.type, sym.doc || symDoc);
        }
      }
      if (!sig) {
        for (const stdMod of STDLIB_MODULES) {
          const fnDoc = stdMod.functions.find(f => f.name === call.callee);
          if (fnDoc?.signature) {
            sig = {
              label: fnDoc.signature,
              documentation: fnDoc.description,
              parameters: parseParamsFromSigString(fnDoc.signature),
            };
            break;
          }
        }
      }
    }
  } catch {
    if (!call.qualifier) {
      for (const stdMod of STDLIB_MODULES) {
        const fnDoc = stdMod.functions.find(f => f.name === call.callee);
        if (fnDoc?.signature) {
          sig = {
            label: fnDoc.signature,
            documentation: fnDoc.description,
            parameters: parseParamsFromSigString(fnDoc.signature),
          };
          break;
        }
      }
    }
  }

  if (!sig) return null;
  const activeParameter = sig.parameters.length > 0
    ? Math.min(call.activeParameter, sig.parameters.length - 1)
    : 0;

  return {
    signatures: [sig],
    activeSignature: 0,
    activeParameter,
  };
}

// ==================== DEBUG INLINE VALUES ====================

export interface InlineValueLocation {
  line: number;
  startCol: number;
  endCol: number;
  kind: 'variable' | 'evaluatableExpression';
  variableName?: string;
  expression?: string;
  caseSensitiveLookup: boolean;
}

export interface InlineValuesRange {
  startLine: number;
  endLine: number;
}

export interface InlineValuesContext {
  stoppedLine: number;
  stoppedEndLine?: number;
  stoppedCol?: number;
  stoppedEndCol?: number;
}

function getAstLineSpan(node: any, fallbackLine?: number): { startLine: number; endLine: number } {
  let minLine = Infinity;
  let maxLine = -Infinity;

  const visit = (v: any) => {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item);
      return;
    }
    const loc: SourceLoc | undefined = v.loc;
    if (loc && typeof loc.line === 'number') {
      if (loc.line < minLine) minLine = loc.line;
      const end = typeof loc.endLine === 'number' ? loc.endLine : loc.line;
      if (end > maxLine) maxLine = end;
    }
    for (const key of Object.keys(v)) {
      if (key === 'loc') continue;
      visit(v[key]);
    }
  };

  visit(node);
  if (!Number.isFinite(minLine)) {
    const line = fallbackLine ?? 1;
    return { startLine: line, endLine: line };
  }
  return { startLine: minLine, endLine: maxLine };
}

function findIdentToken(
  tokens: Token[],
  name: string,
  startLine: number,
  startCol: number,
  maxLine: number
): Token | null {
  for (const tok of tokens) {
    if (tok.loc.line > maxLine) break;
    if (tok.loc.line < startLine) continue;
    if (tok.loc.line === startLine && tok.loc.col < startCol) continue;
    if (tok.type === 'IDENT' && tok.value === name) {
      return tok;
    }
  }
  return null;
}

function collectPatternVarBindings(pattern: Pattern, out: Map<string, SourceLoc | undefined>): void {
  switch (pattern.kind) {
    case 'p_var':
      if (pattern.name && pattern.name !== '_') {
        out.set(pattern.name, pattern.loc);
      }
      break;
    case 'p_as':
      if (pattern.name && pattern.name !== '_') {
        out.set(pattern.name, pattern.loc);
      }
      collectPatternVarBindings(pattern.pattern, out);
      break;
    case 'p_ctor':
      for (const arg of pattern.args) {
        collectPatternVarBindings(arg, out);
      }
      break;
    case 'p_tuple':
      for (const el of pattern.elements) {
        collectPatternVarBindings(el, out);
      }
      break;
    case 'p_record':
      for (const f of pattern.fields) {
        if (f.pattern) {
          collectPatternVarBindings(f.pattern, out);
        } else if (f.alias && f.alias !== '_') {
          out.set(f.alias, pattern.loc);
        } else if (f.name && f.name !== '_') {
          out.set(f.name, pattern.loc);
        }
      }
      break;
    default:
      break;
  }
}

function extractFieldAccessChain(expr: Expr): { rootName: string; rootLoc?: SourceLoc; chain: string; fields: string[] } | null {
  const fields: string[] = [];
  let cur: Expr = expr;
  while (cur.kind === 'e_field_access') {
    fields.unshift(cur.field);
    cur = cur.object;
  }
  if (cur.kind !== 'e_var' || (cur.modulePath && cur.modulePath.length > 0)) {
    return null;
  }
  if (fields.length === 0) return null;
  return {
    rootName: cur.name,
    rootLoc: cur.loc,
    chain: `${cur.name}.${fields.join('.')}`,
    fields,
  };
}

/**
 * Computes inline debug variable lookup and evaluatable expression locations
 * for VS Code's InlineValuesProvider within `viewPort` up to `stoppedLine`.
 * Strictly browser-safe using TypeLang's lexer/parser AST.
 */
export function getInlineValues(
  code: string,
  viewPort: InlineValuesRange,
  debugContext: InlineValuesContext,
  context?: LspWorkspaceContext
): InlineValueLocation[] {
  const stoppedLine = Math.max(1, debugContext.stoppedLine);
  const startLine = Math.max(1, viewPort.startLine);
  const endLine = Math.min(viewPort.endLine, stoppedLine);
  if (endLine < startLine) return [];

  let tokens: Token[] = [];
  let ast: Program | null = null;
  try {
    tokens = new Lexer(code).tokenize();
    const cachedRec =
      context?.workspace && context?.filePath
        ? context.workspace.getFileRecord(context.filePath)
        : undefined;
    ast = cachedRec?.ast ?? new Parser(tokens).parseProgram(true);
  } catch {
    return [];
  }
  if (!ast) return [];

  // Identify the innermost enclosing function/lambda/module containing stoppedLine
  // while gathering outer bound variable names (for closures and module-level lets).
  type ScopeFrame = {
    kind: 'function' | 'lambda' | 'module';
    node: SFunction | ELambda | Statement[];
    startLine: number;
    endLine: number;
    outerVars: Set<string>;
  };

  let targetScope: ScopeFrame | null = null;

  const findEnclosingScope = (stmts: Statement[], outerVars: Set<string>, parentModEnd?: number): void => {
    const scopeVars = new Set(outerVars);
    for (const stmt of stmts) {
      if (stmt.kind === 's_let' && stmt.name && stmt.name !== '_') {
        scopeVars.add(stmt.name);
      }
    }

    const considerExpr = (expr: Expr | undefined, currentVars: Set<string>): void => {
      if (!expr) return;
      switch (expr.kind) {
        case 'e_lambda': {
          const span = getAstLineSpan(expr, expr.loc?.line);
          if (stoppedLine >= span.startLine && stoppedLine <= span.endLine) {
            targetScope = {
              kind: 'lambda',
              node: expr,
              startLine: span.startLine,
              endLine: span.endLine,
              outerVars: new Set(currentVars),
            };
            const lamVars = new Set(currentVars);
            for (const p of expr.params) {
              if (p.name && p.name !== '_') lamVars.add(p.name);
            }
            if (expr.body.kind === 'e_block') {
              for (const s of expr.body.statements) {
                if (s.kind === 's_let' && s.name && s.name !== '_') lamVars.add(s.name);
              }
            }
            considerExpr(expr.body, lamVars);
          }
          break;
        }
        case 'e_block': {
          const blockVars = new Set(currentVars);
          for (const s of expr.statements) {
            if (s.kind === 's_let' && s.name && s.name !== '_') blockVars.add(s.name);
            if (s.kind === 's_function') {
              const fnSpan = getAstLineSpan(s, s.loc?.line);
              if (stoppedLine >= fnSpan.startLine && stoppedLine <= fnSpan.endLine) {
                targetScope = {
                  kind: 'function',
                  node: s,
                  startLine: fnSpan.startLine,
                  endLine: fnSpan.endLine,
                  outerVars: new Set(blockVars),
                };
                const fnVars = new Set(blockVars);
                for (const p of s.params) {
                  if (p.name && p.name !== '_') fnVars.add(p.name);
                }
                if (s.whereBindings) {
                  for (const w of s.whereBindings) {
                    if (w.kind === 's_let' && w.name && w.name !== '_') fnVars.add(w.name);
                  }
                }
                considerExpr(s.body, fnVars);
              }
            } else if (s.kind === 's_let') {
              considerExpr(s.init, blockVars);
            } else if (s.kind === 's_expr') {
              considerExpr(s.expr, blockVars);
            }
          }
          considerExpr(expr.result, blockVars);
          break;
        }
        case 'e_if':
          considerExpr(expr.cond, currentVars);
          considerExpr(expr.thenExpr, currentVars);
          considerExpr(expr.elseExpr, currentVars);
          break;
        case 'e_match': {
          considerExpr(expr.scrutinee, currentVars);
          for (const arm of expr.arms) {
            const armVars = new Set(currentVars);
            const pMap = new Map<string, SourceLoc | undefined>();
            collectPatternVarBindings(arm.pattern, pMap);
            for (const name of pMap.keys()) armVars.add(name);
            considerExpr(arm.guard, armVars);
            considerExpr(arm.body, armVars);
          }
          break;
        }
        case 'e_switch':
          considerExpr(expr.discriminant, currentVars);
          for (const c of expr.cases) {
            considerExpr(c.body, currentVars);
          }
          considerExpr(expr.defaultCase, currentVars);
          break;
        case 'e_for': {
          const forVars = new Set(currentVars);
          if (expr.init && 'kind' in expr.init && expr.init.kind === 's_let') {
            if (expr.init.name && expr.init.name !== '_') forVars.add(expr.init.name);
            considerExpr(expr.init.init, currentVars);
          } else if (expr.init && 'kind' in expr.init && expr.init.kind === 's_expr') {
            considerExpr(expr.init.expr, currentVars);
          }
          considerExpr(expr.cond, forVars);
          considerExpr(expr.update, forVars);
          considerExpr(expr.body, forVars);
          break;
        }
        case 'e_while':
          considerExpr(expr.cond, currentVars);
          considerExpr(expr.body, currentVars);
          break;
        case 'e_where': {
          const whereVars = new Set(currentVars);
          for (const b of expr.bindings) {
            if (b.kind === 's_let' && b.name && b.name !== '_') whereVars.add(b.name);
          }
          considerExpr(expr.expr, whereVars);
          for (const b of expr.bindings) {
            if (b.kind === 's_let') considerExpr(b.init, whereVars);
          }
          break;
        }
        case 'e_call':
          considerExpr(expr.callee, currentVars);
          for (const a of expr.args) considerExpr(a, currentVars);
          break;
        case 'e_method_call':
          considerExpr(expr.object, currentVars);
          for (const a of expr.args) considerExpr(a, currentVars);
          break;
        case 'e_binary':
          considerExpr(expr.left, currentVars);
          considerExpr(expr.right, currentVars);
          break;
        case 'e_unary':
          considerExpr(expr.expr, currentVars);
          break;
        case 'e_assign':
          considerExpr(expr.target, currentVars);
          considerExpr(expr.value, currentVars);
          break;
        case 'e_return':
          considerExpr(expr.value, currentVars);
          break;
        case 'e_record':
          for (const f of expr.fields) considerExpr(f.value, currentVars);
          break;
        case 'e_record_update':
          considerExpr(expr.base, currentVars);
          for (const u of expr.updates) considerExpr(u.value, currentVars);
          break;
        case 'e_tuple':
          for (const el of expr.elements) considerExpr(el, currentVars);
          break;
        case 'e_index':
          considerExpr(expr.target, currentVars);
          considerExpr(expr.index, currentVars);
          break;
        case 'e_field_access':
          considerExpr(expr.object, currentVars);
          break;
        case 'e_list_comp': {
          considerExpr(expr.iterable, currentVars);
          const compVars = new Set(currentVars);
          if (expr.param && expr.param !== '_') compVars.add(expr.param);
          considerExpr(expr.condition, compVars);
          considerExpr(expr.element, compVars);
          break;
        }
        case 'e_range':
          considerExpr(expr.start, currentVars);
          considerExpr(expr.end, currentVars);
          break;
        case 'e_do': {
          const doVars = new Set(currentVars);
          for (const item of expr.items) {
            if (item.kind === 'do_bind') {
              considerExpr(item.expr, doVars);
              const pMap = new Map<string, SourceLoc | undefined>();
              collectPatternVarBindings(item.pattern, pMap);
              for (const name of pMap.keys()) doVars.add(name);
            } else if (item.kind === 'do_let') {
              considerExpr(item.init, doVars);
              if (item.name && item.name !== '_') doVars.add(item.name);
            } else if (item.kind === 'do_expr' || item.kind === 'do_return') {
              considerExpr(item.expr, doVars);
            }
          }
          break;
        }
        default:
          break;
      }
    };

    for (const stmt of stmts) {
      if (stmt.kind === 's_module') {
        const modSpan = getAstLineSpan(stmt, stmt.loc?.line);
        if (stoppedLine >= modSpan.startLine && stoppedLine <= modSpan.endLine) {
          targetScope = {
            kind: 'module',
            node: stmt.body,
            startLine: modSpan.startLine,
            endLine: modSpan.endLine,
            outerVars: new Set(scopeVars),
          };
          findEnclosingScope(stmt.body, scopeVars, modSpan.endLine);
        }
      } else if (stmt.kind === 's_function') {
        const fnSpan = getAstLineSpan(stmt, stmt.loc?.line);
        if (stoppedLine >= fnSpan.startLine && stoppedLine <= fnSpan.endLine) {
          targetScope = {
            kind: 'function',
            node: stmt,
            startLine: fnSpan.startLine,
            endLine: fnSpan.endLine,
            outerVars: new Set(scopeVars),
          };
          const fnVars = new Set(scopeVars);
          for (const p of stmt.params) {
            if (p.name && p.name !== '_') fnVars.add(p.name);
          }
          if (stmt.whereBindings) {
            for (const w of stmt.whereBindings) {
              if (w.kind === 's_let' && w.name && w.name !== '_') fnVars.add(w.name);
            }
          }
          considerExpr(stmt.body, fnVars);
        }
      } else if (stmt.kind === 's_let') {
        considerExpr(stmt.init, scopeVars);
      } else if (stmt.kind === 's_expr') {
        considerExpr(stmt.expr, scopeVars);
      }
    }

    void parentModEnd;
  };

  findEnclosingScope(ast.statements, new Set<string>());

  const results: InlineValueLocation[] = [];
  const seenPerLine = new Set<string>();

  const emitVariable = (name: string, loc: SourceLoc | undefined, maxSearchLine = endLine) => {
    if (!name || name === '_' || !loc) return;
    if (loc.line < startLine || loc.line > endLine) return;
    const key = `${loc.line}:v:${name}`;
    if (seenPerLine.has(key)) return;
    const tok = findIdentToken(tokens, name, loc.line, loc.col, Math.min(maxSearchLine, endLine));
    const line = tok ? tok.loc.line : loc.line;
    const startCol = tok ? tok.loc.col : loc.col;
    const endCol = tok ? (tok.loc.endCol ?? tok.loc.col + name.length) : loc.col + name.length;
    if (line < startLine || line > endLine) return;
    const resolvedKey = `${line}:v:${name}`;
    if (seenPerLine.has(resolvedKey)) return;
    seenPerLine.add(resolvedKey);
    results.push({
      line,
      startCol,
      endCol,
      kind: 'variable',
      variableName: name,
      caseSensitiveLookup: true,
    });
  };

  const emitEvaluatable = (
    expression: string,
    rootName: string,
    rootLoc: SourceLoc | undefined,
    fields: string[]
  ) => {
    if (!rootLoc || rootLoc.line < startLine || rootLoc.line > endLine) return;
    const key = `${rootLoc.line}:e:${expression}`;
    if (seenPerLine.has(key)) return;
    const rootTok = findIdentToken(tokens, rootName, rootLoc.line, rootLoc.col, rootLoc.line);
    if (!rootTok) return;
    let endCol = rootTok.loc.endCol ?? rootTok.loc.col + rootName.length;
    let curIdx = tokens.indexOf(rootTok);
    for (const field of fields) {
      let foundField = false;
      for (let i = curIdx + 1; i < tokens.length; i++) {
        const t = tokens[i];
        if (t.loc.line !== rootTok.loc.line) break;
        if (t.type === 'SYMBOL' && t.value === '.') continue;
        if ((t.type === 'IDENT' || t.type === 'KEYWORD') && t.value === field) {
          endCol = t.loc.endCol ?? t.loc.col + field.length;
          curIdx = i;
          foundField = true;
          break;
        }
        break;
      }
      if (!foundField) return;
    }
    seenPerLine.add(key);
    results.push({
      line: rootTok.loc.line,
      startCol: rootTok.loc.col,
      endCol,
      kind: 'evaluatableExpression',
      expression,
      caseSensitiveLookup: true,
    });
  };

  const emitDeclName = (name: string, loc: SourceLoc | undefined) => {
    if (!name || name === '_' || !loc) return;
    if (loc.line < startLine || loc.line >= stoppedLine) return;
    emitVariable(name, loc, loc.line);
  };

  const walkExpr = (expr: Expr | undefined, declared: Set<string>, isCallCallee = false): void => {
    if (!expr) return;
    if (expr.loc && expr.loc.line > endLine) return;

    switch (expr.kind) {
      case 'e_var': {
        if (isCallCallee) return;
        if (expr.modulePath && expr.modulePath.length > 0) return;
        if (declared.has(expr.name)) {
          emitVariable(expr.name, expr.loc);
        }
        break;
      }
      case 'e_field_access': {
        if (isCallCallee) {
          // Don't evaluate callee method `obj.method`, still show `obj` if it's a local variable
          walkExpr(expr.object, declared, false);
          return;
        }
        const info = extractFieldAccessChain(expr);
        if (info && declared.has(info.rootName)) {
          emitEvaluatable(info.chain, info.rootName, info.rootLoc, info.fields);
          return;
        }
        walkExpr(expr.object, declared, false);
        break;
      }
      case 'e_call':
        walkExpr(expr.callee, declared, true);
        for (const a of expr.args) walkExpr(a, declared, false);
        break;
      case 'e_method_call':
        walkExpr(expr.object, declared, false);
        for (const a of expr.args) walkExpr(a, declared, false);
        break;
      case 'e_binary':
        walkExpr(expr.left, declared);
        walkExpr(expr.right, declared);
        break;
      case 'e_unary':
        walkExpr(expr.expr, declared);
        break;
      case 'e_assign':
        walkExpr(expr.target, declared);
        walkExpr(expr.value, declared);
        break;
      case 'e_return':
        walkExpr(expr.value, declared);
        break;
      case 'e_index':
        walkExpr(expr.target, declared);
        walkExpr(expr.index, declared);
        break;
      case 'e_record':
        for (const f of expr.fields) walkExpr(f.value, declared);
        break;
      case 'e_record_update':
        walkExpr(expr.base, declared);
        for (const u of expr.updates) walkExpr(u.value, declared);
        break;
      case 'e_tuple':
        for (const el of expr.elements) walkExpr(el, declared);
        break;
      case 'e_range':
        walkExpr(expr.start, declared);
        walkExpr(expr.end, declared);
        break;
      case 'e_if':
        walkExpr(expr.cond, declared);
        walkExpr(expr.thenExpr, declared);
        walkExpr(expr.elseExpr, declared);
        break;
      case 'e_block': {
        const blockVars = new Set(declared);
        for (const s of expr.statements) {
          walkStmt(s, blockVars);
        }
        walkExpr(expr.result, blockVars);
        break;
      }
      case 'e_match': {
        walkExpr(expr.scrutinee, declared);
        for (const arm of expr.arms) {
          const armSpan = getAstLineSpan(arm, arm.loc?.line);
          if (armSpan.startLine > endLine) continue;
          const armVars = new Set(declared);
          const pMap = new Map<string, SourceLoc | undefined>();
          collectPatternVarBindings(arm.pattern, pMap);
          for (const [name, pLoc] of pMap.entries()) {
            armVars.add(name);
            if (armSpan.startLine <= stoppedLine && armSpan.endLine >= stoppedLine) {
              emitDeclName(name, pLoc ?? arm.loc);
            }
          }
          walkExpr(arm.guard, armVars);
          walkExpr(arm.body, armVars);
        }
        break;
      }
      case 'e_switch':
        walkExpr(expr.discriminant, declared);
        for (const c of expr.cases) {
          if (c.values) {
            for (const v of c.values) walkExpr(v, declared);
          } else {
            walkExpr(c.value, declared);
          }
          walkExpr(c.body, declared);
        }
        walkExpr(expr.defaultCase, declared);
        break;
      case 'e_for': {
        const forVars = new Set(declared);
        if (expr.init && 'kind' in expr.init && expr.init.kind === 's_let') {
          walkExpr(expr.init.init, declared);
          if (expr.init.name && expr.init.name !== '_') {
            forVars.add(expr.init.name);
            emitDeclName(expr.init.name, expr.init.loc);
          }
        } else if (expr.init && 'kind' in expr.init && expr.init.kind === 's_expr') {
          walkExpr(expr.init.expr, declared);
        } else if (expr.init) {
          walkExpr(expr.init as Expr, declared);
        }
        walkExpr(expr.cond, forVars);
        walkExpr(expr.update, forVars);
        walkExpr(expr.body, forVars);
        break;
      }
      case 'e_while':
        walkExpr(expr.cond, declared);
        walkExpr(expr.body, declared);
        break;
      case 'e_where': {
        const whereVars = new Set(declared);
        for (const b of expr.bindings) {
          if (b.kind === 's_let' && b.name && b.name !== '_') whereVars.add(b.name);
        }
        walkExpr(expr.expr, whereVars);
        for (const b of expr.bindings) walkStmt(b, whereVars);
        break;
      }
      case 'e_list_comp': {
        walkExpr(expr.iterable, declared);
        const compVars = new Set(declared);
        if (expr.param && expr.param !== '_') compVars.add(expr.param);
        walkExpr(expr.condition, compVars);
        walkExpr(expr.element, compVars);
        break;
      }
      case 'e_do': {
        const doVars = new Set(declared);
        for (const item of expr.items) {
          if (item.kind === 'do_bind') {
            walkExpr(item.expr, doVars);
            const pMap = new Map<string, SourceLoc | undefined>();
            collectPatternVarBindings(item.pattern, pMap);
            for (const [name, pLoc] of pMap.entries()) {
              doVars.add(name);
              emitDeclName(name, pLoc ?? item.loc);
            }
          } else if (item.kind === 'do_let') {
            walkExpr(item.init, doVars);
            if (item.name && item.name !== '_') {
              doVars.add(item.name);
              emitDeclName(item.name, item.loc);
            }
          } else if (item.kind === 'do_expr' || item.kind === 'do_return') {
            walkExpr(item.expr, doVars);
          }
        }
        break;
      }
      case 'e_lambda':
        // Skip nested lambdas that don't enclose stoppedLine (we are already in targetScope)
        break;
      default:
        break;
    }
  };

  const walkStmt = (stmt: Statement, declared: Set<string>): void => {
    if (stmt.loc && stmt.loc.line > endLine) return;
    if (stmt.kind === 's_let') {
      walkExpr(stmt.init, declared);
      if (stmt.name && stmt.name !== '_') {
        declared.add(stmt.name);
        emitDeclName(stmt.name, stmt.loc);
      }
    } else if (stmt.kind === 's_expr') {
      walkExpr(stmt.expr, declared);
    }
    // Skip sibling s_function / s_module / s_type_alias / s_gadt / s_import declarations
  };

  if (targetScope) {
    const scope = targetScope as ScopeFrame;
    if (scope.kind === 'function') {
      const fn = scope.node as SFunction;
      const fnVars = new Set(scope.outerVars);
      for (const p of fn.params) {
        if (p.name && p.name !== '_') {
          fnVars.add(p.name);
          emitVariable(p.name, p.loc ?? fn.loc, fn.loc ? Math.min(endLine, fn.loc.line + 2) : endLine);
        }
      }
      if (fn.whereBindings) {
        for (const w of fn.whereBindings) {
          if (w.kind === 's_let' && w.name && w.name !== '_') fnVars.add(w.name);
        }
      }
      walkExpr(fn.body, fnVars);
      if (fn.whereBindings) {
        for (const w of fn.whereBindings) walkStmt(w, fnVars);
      }
    } else if (scope.kind === 'lambda') {
      const lam = scope.node as ELambda;
      const lamVars = new Set(scope.outerVars);
      for (const p of lam.params) {
        if (p.name && p.name !== '_') {
          lamVars.add(p.name);
          emitVariable(p.name, p.loc ?? lam.loc, lam.loc ? Math.min(endLine, lam.loc.line + 2) : endLine);
        }
      }
      walkExpr(lam.body, lamVars);
    } else {
      const modVars = new Set(scope.outerVars);
      for (const s of scope.node as Statement[]) {
        walkStmt(s, modVars);
      }
    }
  } else {
    const topVars = new Set<string>();
    for (const s of ast.statements) {
      walkStmt(s, topVars);
    }
  }

  results.sort((a, b) => {
    if (a.line !== b.line) return a.line - b.line;
    return a.startCol - b.startCol;
  });
  return results;
}

