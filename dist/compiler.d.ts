import type { Predicate, Program } from "./ast.js";
import { type ForeignFunctionDeclaration, type ForeignPredicateDeclaration } from "./ffi.js";
import { TermExpansionRegistry, type TermExpansionOptions } from "./term-expansion.js";
export { TermExpansionRegistry, TermExpansionError, expandProgramTerms, registerSourceMacros } from "./term-expansion.js";
export type { TermExpansionTerm, TermExpansionContext, TermExpander, TermExpansionRegistration, TermExpansionOptions } from "./term-expansion.js";
export interface ProgramIR {
    readonly irVersion: 1;
    readonly clauses: Program["clauses"];
    readonly directives: readonly Predicate[];
    readonly foreignFunctions: readonly ForeignFunctionDeclaration[];
    readonly foreignPredicates: readonly ForeignPredicateDeclaration[];
    readonly dependencies: readonly {
        readonly from: string;
        readonly to: string;
        readonly negative: boolean;
    }[];
    readonly dynamicConsults: NonNullable<Program["dynamicConsults"]>;
}
export type DatalogBuildMode = "training" | "production";
export interface CompileOptions {
    readonly foreignModules?: Readonly<Record<string, string>>;
    readonly runtimeModule?: string;
    readonly buildMode?: DatalogBuildMode;
    readonly termExpansions?: TermExpansionRegistry;
    readonly termExpansionOptions?: TermExpansionOptions;
}
export declare class CompileError extends Error {
    constructor(message: string);
}
/** Expands static consults and records dynamic JSON consult schemas without embedding their values. */
export declare function loadProgramFile(entryFile: string, buildMode?: DatalogBuildMode): Promise<Program>;
export declare function compileToIR(source: string, options?: CompileOptions): ProgramIR;
export declare function compileFileToIR(entryFile: string, options?: CompileOptions): Promise<ProgramIR>;
export declare function emitJavaScriptModule(ir: ProgramIR, options: CompileOptions): string;
//# sourceMappingURL=compiler.d.ts.map