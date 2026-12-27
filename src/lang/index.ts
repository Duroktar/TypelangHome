// TypeLang compiler and language tools public API

// Lexer & Tokens
export { Lexer } from './lexer';
export type { Token, TokenType } from './lexer';

// Parser & AST
export { Parser } from './parser';
export * as AST from './ast';
export type {
  Program,
  Statement,
  Expr,
  TypeAST,
  TypeParam,
  GADTConstructor,
} from './ast';

// Type Checker & Semantic Types
export { TypeChecker, createInitialEnv } from './checker';
export type { TypeEnv, ScopeSymbol } from './checker';
export * from './types';

// Evaluator & Runtime
export { Evaluator, createInitialRuntimeEnv } from './evaluator';
export type { RuntimeEnv, EvaluationResult } from './evaluator';

// Multi-file Workspace, Manifests, Lockfiles & AST Bundler
export {
  ProjectWorkspace,
  NodeSystemHost,
  computeDirectorySha256,
} from './workspace';
export type {
  SystemHost,
  ResolvedImportEdge,
  ResolvedModuleOutcome,
  PackageContext,
  CompiledFileRecord,
} from './workspace';
export { compileAndBundleWorkspace } from './bundler';
export type { BundleWorkspaceResult } from './bundler';
export { VirtualSystemHost, normalizeVirtualPath } from './vfs';
export type { VirtualDirEntry } from './vfs';
export { sha256Bytes, sha256Text } from './sha256';
export {
  MANIFEST_FILENAMES,
  LOCKFILE_FILENAME,
  parseJsonc,
  parseToml,
  parseManifestText,
  stringifyTomlManifest,
  stringifyJsoncManifest,
  upsertDependencyInManifestText,
  findManifestInHost,
  expandPathAlias,
  looksLikeGitSpecifier,
  parseGitDependencySpec,
  createEmptyLockfile,
  parseLockfile,
  stringifyLockfile,
} from './manifest';
export type {
  ManifestFormat,
  DependencySpec,
  DependencyTableSpec,
  TypeLangManifest,
  ManifestLoadResult,
  LockedPackage,
  TypeLangLockfile,
  ParsedGitSpec,
} from './manifest';

// LSP & Language Intelligence
export {
  getHoverInformation,
  getCompletionInformation,
  getDefinitionLocation,
  getRenameLocations,
  getReferencesLocations,
  getSignatureHelp,
  getInlineValues,
  getMissingImportQuickFixes,
  getWordAtPosition,
  findMatchingSymbol,
  resolveReferenceSymbol,
  inspectSymbolByName,
  inspectTypeAtPosition,
  getAllSymbolsFromTypeEnv,
} from './lsp';
export type {
  CompletionItem,
  HoverResult,
  TypeInspectionResult,
  DefinitionLocation,
  RenameEdit,
  RenameResult,
  ReferenceLocation,
  SignatureParameterInfo,
  SignatureInfo,
  SignatureHelpResult,
  InlineValueLocation,
  InlineValuesRange,
  InlineValuesContext,
  LspWorkspaceContext,
} from './lsp';

// Diagnostics
export {
  formatAriadneDiagnostic,
  createDiagnosticFromError,
  enrichDiagnostics,
  lineColToOffset,
} from './diagnostics';
export { Formatter, formatTypeLangCode } from './formatter';

// Documentation & Stdlib metadata
export {
  STDLIB_MODULES,
  getRootBuiltinDoc,
  getStdLibModuleDoc,
  getStdLibMemberDoc,
} from './stdlibDocs';
export type { StdLibFunctionDoc, StdLibModuleDoc } from './stdlibDocs';
export {
  parseDocComment,
  getParameterDoc,
  renderDocComment,
  formatDocComment,
} from './docComments';
export type { DocTag, ParsedDocComment } from './docComments';

// Code Generation & Exhaustive Test Suites
export { JSCodeGenerator } from './codegen_js';
export { LLVMGenerator } from './codegen';
export {
  CODEGEN_TEST_CASES,
  runCodegenTestSuite,
} from './tests_codegen';
export {
  verifyProgramParity,
  verifyCheckedAstParity,
  verifyExampleParity,
  classifyProgram,
  getExampleSourceCode,
  normalizeStdoutChunks,
} from './parity';
export type {
  ParityReport,
  ParityStatus,
  BackendExecutionReport,
  StdoutDiff,
  VerifyParityOptions,
} from './parity';

// Core Language Pipeline
export { CoreLowerer } from './core_lower';
export { coreToString } from './core';
export type { CoreProgram, CoreExpr, CoreDecl, CoreType } from './core';
export { CoreLLVMCodeGen } from './core_codegen_llvm';
export { LLVMInterpreter } from './llvm_interpreter';
export type { LLVMExecutionResult } from './llvm_interpreter';

// CLI Frontend API
export { runCli, cliRegistry } from '../cli/index';
export type { Command, CommandContext, CommandOption } from '../cli/types';
export {
  executeBrowserCliCommand,
  completeBrowserCliInput,
  compileVirtualProject,
  defaultBrowserFetchPackage,
} from './browser_cli';
export type {
  CliTone,
  TerminalSegment,
  TerminalLine,
  BrowserCliContext,
  BrowserCliResult,
  BrowserCliDiagnosticItem,
  BrowserCliArtifacts,
  ProxyResolveResponse,
  ResolvedProxyPackage,
} from './browser_cli';

