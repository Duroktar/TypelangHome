// Core IR LLVM & JavaScript Target Code Generator for TypeLang
import { Program } from './ast';
import { CoreLowerer } from './core_lower';
import { CoreLLVMCodeGen } from './core_codegen_llvm';
import { JSCodeGenerator, type JSCodeGenOptions } from './codegen_js';

export { JSCodeGenerator, CoreLowerer, CoreLLVMCodeGen };
export type { JSCodeGenOptions };

export class LLVMGenerator {
  public generateLLVM(program: Program): string {
    const lowerer = new CoreLowerer();
    const coreProgram = lowerer.lower(program);
    const llvmGen = new CoreLLVMCodeGen();
    return llvmGen.generate(coreProgram);
  }

  public generateJS(program: Program, options?: JSCodeGenOptions): string {
    const jsGen = new JSCodeGenerator();
    return jsGen.generate(program, options);
  }

  public generateNode(program: Program): string {
    const jsGen = new JSCodeGenerator();
    return jsGen.generate(program, { target: 'node', includePrelude: true });
  }
}
