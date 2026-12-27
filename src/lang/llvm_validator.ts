// ============================================================================
// TypeLang Opaque-Pointer LLVM IR Structural Validator
// Validates LLVM IR emitted for modern Clang 15+ (native, wasm-wasi, wasm-js)
// without requiring llvm-as to be installed in the host environment.
// ============================================================================

import type { LLVMTargetProfile } from './core_codegen_llvm';

export interface LLVMValidationIssue {
  line: number;
  message: string;
}

export interface LLVMValidationResult {
  valid: boolean;
  target: LLVMTargetProfile;
  errors: LLVMValidationIssue[];
  stats: {
    functions: number;
    declarations: number;
    strings: number;
    calls: number;
  };
}

export function validateOpaqueLLVMIR(
  ir: string,
  options: { target?: LLVMTargetProfile; allowedExternalSymbols?: string[] } = {}
): LLVMValidationResult {
  const target: LLVMTargetProfile = options.target ?? 'native';
  const allowedExt = new Set(options.allowedExternalSymbols ?? []);
  const errors: LLVMValidationIssue[] = [];
  const lines = ir.split('\n');

  let functions = 0;
  let declarations = 0;
  let strings = 0;
  let calls = 0;

  let inFunction = false;
  let currentFnName = '';
  let braceDepth = 0;
  let currentBlock: string | null = null;
  let blockHasTerminator = false;
  let blockStartLine = 0;
  const declaredOrDefined = new Set<string>();
  const calledSymbols: Array<{ line: number; sym: string }> = [];

  const terminatorRe = /^\s*(ret\b|br\b|switch\b|unreachable\b|resume\b|indirectbr\b)/;
  const labelRe = /^([A-Za-z0-9_.-]+):\s*(?:;.*)?$/;
  const legacyTypedPtrRe =
    /\b(?:i8|i16|i32|i64|i1|float|double|void|%struct\.[A-Za-z0-9_.]+)\s*\*+/;
  const callRe = /\bcall\s+[^\n@]*@([A-Za-z0-9_.]+)\s*\(/g;

  const stripComment = (line: string): string => {
    let inStr = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '\\' && inStr) {
        i++;
        continue;
      }
      if (ch === '"') inStr = !inStr;
      if (ch === ';' && !inStr) return line.slice(0, i);
    }
    return line;
  };

  let hasWasmTriple = false;
  let hasWasmLayout = false;
  let hasMallocI32 = false;
  let hasStrlenI32 = false;
  let inExternSection = false;
  const userExternSyms = new Set<string>();

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const raw = lines[i];
    if (raw.trim() === '; Extern C FFI Declarations') {
      inExternSection = true;
      continue;
    }
    const code = stripComment(raw);
    const trimmed = code.trim();
    if (!trimmed) continue;

    // Legacy typed pointer check (ignore inside string literals)
    const noStrings = code.replace(/"(?:\\.|[^"\\])*"/g, '""');
    if (legacyTypedPtrRe.test(noStrings)) {
      errors.push({ line: lineNum, message: `Legacy typed pointer syntax detected: ${trimmed}` });
    }
    if (/\bbitcast\b/.test(noStrings)) {
      errors.push({ line: lineNum, message: `Legacy bitcast instruction detected: ${trimmed}` });
    }

    if (trimmed.startsWith('target triple = ')) {
      if (target === 'wasm-wasi' && trimmed.includes('wasm32-wasip1')) hasWasmTriple = true;
      if (target === 'wasm-js' && trimmed.includes('wasm32-unknown-unknown')) hasWasmTriple = true;
    }
    if (trimmed.startsWith('target datalayout = ') && trimmed.includes('p:32:32')) {
      hasWasmLayout = true;
    }

    if (/^@\.str\.\d+\s*=/.test(trimmed)) {
      strings++;
    }

    const declMatch = trimmed.match(/^declare\s+.*\s+@([A-Za-z0-9_.]+)\s*\(/);
    if (declMatch) {
      declarations++;
      const sym = declMatch[1];
      declaredOrDefined.add(sym);
      if (inExternSection) userExternSyms.add(sym);
      if (sym === 'malloc' && /\(i32\)/.test(trimmed)) hasMallocI32 = true;
      if (sym === 'strlen' && /^declare\s+i32\s+@strlen\(ptr\)/.test(trimmed)) hasStrlenI32 = true;
      if (target === 'wasm-js' && (sym === 'printf' || (sym === 'puts' && !inExternSection))) {
        errors.push({ line: lineNum, message: `Forbidden libc variadic symbol @${sym} in wasm-js target` });
      }
      continue;
    }
    inExternSection = false;

    const defMatch = trimmed.match(/^define\s+(?:internal\s+)?[^\n@]*@([A-Za-z0-9_.]+)\s*\(/);
    if (defMatch) {
      if (inFunction) {
        errors.push({ line: lineNum, message: `Nested function definition inside @${currentFnName}` });
      }
      functions++;
      inFunction = true;
      currentFnName = defMatch[1];
      declaredOrDefined.add(currentFnName);
      braceDepth = (noStrings.match(/\{/g) || []).length - (noStrings.match(/\}/g) || []).length;
      currentBlock = null;
      blockHasTerminator = false;
      continue;
    }

    if (inFunction) {
      const labelMatch = trimmed.match(labelRe);
      if (labelMatch) {
        if (currentBlock !== null && !blockHasTerminator) {
          errors.push({
            line: lineNum,
            message: `Basic block '${currentBlock}' in @${currentFnName} (started line ${blockStartLine}) lacks a terminator`,
          });
        }
        currentBlock = labelMatch[1];
        blockHasTerminator = false;
        blockStartLine = lineNum;
      } else if (trimmed === '}') {
        if (currentBlock !== null && !blockHasTerminator) {
          errors.push({
            line: lineNum,
            message: `Final basic block '${currentBlock}' in @${currentFnName} (started line ${blockStartLine}) lacks a terminator`,
          });
        }
        braceDepth -= 1;
        if (braceDepth !== 0) {
          errors.push({ line: lineNum, message: `Unbalanced braces closing @${currentFnName}` });
        }
        inFunction = false;
        currentFnName = '';
        currentBlock = null;
        blockHasTerminator = false;
        continue;
      } else {
        if (terminatorRe.test(trimmed)) {
          blockHasTerminator = true;
        }
        let cm: RegExpExecArray | null;
        callRe.lastIndex = 0;
        while ((cm = callRe.exec(noStrings)) !== null) {
          calls++;
          calledSymbols.push({ line: lineNum, sym: cm[1] });
          if (target === 'wasm-js' && (cm[1] === 'printf' || (cm[1] === 'puts' && !userExternSyms.has('puts')))) {
            errors.push({ line: lineNum, message: `Forbidden call to @${cm[1]} in wasm-js target` });
          }
        }
      }
    }
  }

  if (inFunction) {
    errors.push({ line: lines.length, message: `Unclosed function @${currentFnName}` });
  }

  for (const c of calledSymbols) {
    if (!declaredOrDefined.has(c.sym) && !allowedExt.has(c.sym)) {
      errors.push({
        line: c.line,
        message: `Call to undeclared symbol @${c.sym}`,
      });
    }
  }

  if (target === 'wasm-wasi' || target === 'wasm-js') {
    if (!hasWasmTriple) {
      errors.push({
        line: 1,
        message: `Missing expected target triple for ${target}`,
      });
    }
    if (!hasWasmLayout) {
      errors.push({
        line: 1,
        message: `Missing 32-bit wasm target datalayout for ${target}`,
      });
    }
    if (!hasMallocI32) {
      errors.push({
        line: 1,
        message: `Expected declare ptr @malloc(i32) for ${target}`,
      });
    }
    if (!hasStrlenI32) {
      errors.push({
        line: 1,
        message: `Expected declare i32 @strlen(ptr) for ${target}`,
      });
    }
  }

  return {
    valid: errors.length === 0,
    target,
    errors,
    stats: { functions, declarations, strings, calls },
  };
}
