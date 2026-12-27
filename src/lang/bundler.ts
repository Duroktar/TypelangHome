// ============================================================================
// TypeLang Multi-File Topological AST Bundler & Linker
// Produces a single self-contained linked Program AST with hygienic
// module namespaces so Evaluator, JS, and Core IR/LLVM backends agree.
// ============================================================================

import { Program, Statement, SModule, SImport } from './ast';
import { Diagnostic } from './types';
import { ProjectWorkspace, CompiledFileRecord } from './workspace';

export interface BundleWorkspaceResult {
  entryFilePath: string;
  linkedProgram: Program | null;
  diagnostics: Diagnostic[];
  records: CompiledFileRecord[];
  moduleNamesByFile: Map<string, string>;
}

function sanitizeModToken(filePath: string): string {
  const leaf = filePath.replace(/\\/g, '/').split('/').pop() || 'mod';
  const base = leaf.replace(/\.(tl|typelang)$/i, '').replace(/[^a-zA-Z0-9_]/g, '_');
  return /^[a-zA-Z_]/.test(base) ? base : `m_${base}`;
}

function rewriteImportStatement(
  stmt: SImport,
  ownerRecord: CompiledFileRecord,
  moduleNamesByFile: Map<string, string>
): SImport {
  const key = stmt.modulePath.join('\0');
  const edge = ownerRecord.dependencies.find(d => d.specifierKey === key);
  if (!edge) {
    return stmt;
  }

  const targetSyntheticMod = moduleNamesByFile.get(edge.targetFilePath);
  if (!targetSyntheticMod) {
    return stmt;
  }

  const nextModulePath: string[] = [targetSyntheticMod];
  if (edge.unwrappedModuleName) {
    nextModulePath.push(edge.unwrappedModuleName);
  }
  for (const seg of edge.remainingSubmoduleSegments) {
    nextModulePath.push(seg);
  }

  // If the original import used a path string without an alias or specifiers (`import "./utils"`),
  // bind it using a valid TypeLang identifier matching the imported file leaf rather than `"./utils"`.
  let alias = stmt.alias;
  if (!alias && (!stmt.specifiers || stmt.specifiers.length === 0)) {
    const rawHead = stmt.modulePath[stmt.modulePath.length - 1] || '';
    if (rawHead.includes('/') || rawHead.includes('.')) {
      alias = sanitizeModToken(rawHead);
    }
  }

  return {
    ...stmt,
    modulePath: nextModulePath,
    alias,
  };
}

function transformStatements(
  stmts: Statement[],
  ownerRecord: CompiledFileRecord,
  moduleNamesByFile: Map<string, string>
): Statement[] {
  return stmts.map(stmt => {
    if (stmt.kind === 's_import') {
      return rewriteImportStatement(stmt, ownerRecord, moduleNamesByFile);
    }
    if (stmt.kind === 's_module') {
      return {
        ...stmt,
        body: transformStatements(stmt.body, ownerRecord, moduleNamesByFile),
      };
    }
    return stmt;
  });
}

function tagAstFile<T>(value: T, filePath: string): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(item => tagAstFile(item, filePath)) as unknown as T;
  }
  const obj = value as Record<string, any>;
  const cloned: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'loc' && v && typeof v === 'object' && typeof v.line === 'number') {
      cloned[k] = v.file ? { ...v } : { ...v, file: filePath };
    } else {
      cloned[k] = tagAstFile(v, filePath);
    }
  }
  return cloned as T;
}

/**
 * Type-checks and compiles the project starting at `entryFilePath` using `workspace`,
 * then links all dependency files into a topologically ordered `Program` AST.
 */
export function compileAndBundleWorkspace(
  workspace: ProjectWorkspace,
  entryFilePath: string
): BundleWorkspaceResult {
  workspace.checkFile(entryFilePath);

  const diagnostics = [...workspace.diagnostics];
  const hasErrors = diagnostics.some(d => d.severity === 'error');
  const records = workspace.getTopologicalOrder(entryFilePath);
  const moduleNamesByFile = new Map<string, string>();

  if (hasErrors || records.length === 0) {
    return {
      entryFilePath,
      linkedProgram: null,
      diagnostics,
      records,
      moduleNamesByFile,
    };
  }

  const entryRecord = records[records.length - 1];
  const dependencyRecords = records.slice(0, -1);

  // Assign deterministic hygienic synthetic module names to each dependency file
  dependencyRecords.forEach((rec, idx) => {
    const synthName = `__tl_mod_${idx}_${sanitizeModToken(rec.filePath)}`;
    moduleNamesByFile.set(rec.filePath, synthName);
  });

  const bundledStatements: Statement[] = [];

  for (const depRec of dependencyRecords) {
    const synthName = moduleNamesByFile.get(depRec.filePath)!;
    const rewrittenBody = transformStatements(depRec.ast.statements, depRec, moduleNamesByFile).map(s =>
      tagAstFile(s, depRec.filePath)
    );
    const modStmt: SModule = {
      kind: 's_module',
      name: synthName,
      body: rewrittenBody,
      isExported: true,
      loc: depRec.ast.statements[0]?.loc
        ? { ...depRec.ast.statements[0].loc, file: depRec.filePath }
        : { line: 1, col: 1, file: depRec.filePath },
    };
    bundledStatements.push(modStmt);
  }

  // Append entrypoint statements last with rewritten imports
  const rewrittenEntryBody = transformStatements(entryRecord.ast.statements, entryRecord, moduleNamesByFile).map(s =>
    tagAstFile(s, entryRecord.filePath)
  );
  bundledStatements.push(...rewrittenEntryBody);

  return {
    entryFilePath: entryRecord.filePath,
    linkedProgram: {
      statements: bundledStatements,
    },
    diagnostics,
    records,
    moduleNamesByFile,
  };
}
