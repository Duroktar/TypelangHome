// ============================================================================
// TypeLang Canonical Standard Library Classification
// Single source of truth separating the always-available Global Prelude from
// explicit-import standard library modules across Checker, Evaluator, Core IR,
// JS Codegen, and LSP.
// ============================================================================

export const PRELUDE_STDLIB_MODULES = [
  'Array',
  'String',
  'Map',
  'Set',
] as const;

export const EXPLICIT_IMPORT_STDLIB_MODULES = [
  'Math',
  'JSON',
  'Option',
  'Result',
  'Either',
  'Validation',
  'Reader',
  'Writer',
  'State',
  'Setoid',
  'Ord',
  'Semigroup',
  'SemiGroup',
  'Monoid',
  'Group',
  'Functor',
  'Contravariant',
  'Applicative',
  'Bifunctor',
  'Profunctor',
  'Foldable',
  'OS',
  'FS',
  'Net',
  'HTTP',
  'DOM',
  'Raylib',
  'ImGui',
  'Node',
  'IO',
  'Task',
  'Async',
  'Channel',
  'Thread',
  'Sync',
  'Path',
  'Base64',
  'URL',
  'Time',
] as const;

export const ALL_STDLIB_MODULES = [
  ...PRELUDE_STDLIB_MODULES,
  ...EXPLICIT_IMPORT_STDLIB_MODULES,
] as const;

export type PreludeStdlibModule = (typeof PRELUDE_STDLIB_MODULES)[number];
export type ExplicitStdlibModule = (typeof EXPLICIT_IMPORT_STDLIB_MODULES)[number];
export type StdlibModuleName = (typeof ALL_STDLIB_MODULES)[number];

export const PRELUDE_STDLIB_MODULE_SET: ReadonlySet<string> = new Set(PRELUDE_STDLIB_MODULES);
export const EXPLICIT_IMPORT_STDLIB_MODULE_SET: ReadonlySet<string> = new Set(EXPLICIT_IMPORT_STDLIB_MODULES);
export const ALL_STDLIB_MODULE_SET: ReadonlySet<string> = new Set(ALL_STDLIB_MODULES);

/** Built-in sum types that stay globally available in type annotations. */
export const PRELUDE_STDLIB_TYPES: ReadonlySet<string> = new Set(['Option', 'Result']);

/** Built-in value constructors that stay globally available without import. */
export const PRELUDE_STDLIB_CTORS: ReadonlySet<string> = new Set(['Some', 'None', 'Ok', 'Err']);

/** Explicit-import sum & handle types mapped to their owning stdlib module. */
export const EXPLICIT_STDLIB_TYPES: ReadonlyMap<string, ExplicitStdlibModule> = new Map([
  ['Either', 'Either'],
  ['Future', 'Async'],
  ['Channel', 'Channel'],
  ['ThreadHandle', 'Thread'],
  ['Mutex', 'Sync'],
  ['Atomic', 'Sync'],
  ['HttpServer', 'HTTP'],
  ['HttpRequest', 'HTTP'],
  ['HttpResponse', 'HTTP'],
  ['HttpServerResponse', 'HTTP'],
]);

/** Explicit-import constructors mapped to their owning stdlib module. */
export const EXPLICIT_STDLIB_CTORS: ReadonlyMap<string, ExplicitStdlibModule> = new Map([
  ['Left', 'Either'],
  ['Right', 'Either'],
]);

export function isPreludeStdlibModule(name: string): boolean {
  return PRELUDE_STDLIB_MODULE_SET.has(name);
}

export function isExplicitStdlibModule(name: string): boolean {
  return EXPLICIT_IMPORT_STDLIB_MODULE_SET.has(name);
}

export function isStdlibModule(name: string): boolean {
  return ALL_STDLIB_MODULE_SET.has(name);
}

export function getExplicitImportOwner(symbolName: string): ExplicitStdlibModule | undefined {
  if (EXPLICIT_IMPORT_STDLIB_MODULE_SET.has(symbolName)) {
    return symbolName as ExplicitStdlibModule;
  }
  return EXPLICIT_STDLIB_CTORS.get(symbolName) ?? EXPLICIT_STDLIB_TYPES.get(symbolName);
}
