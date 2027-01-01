import type { Predicate, Program, Term } from "./ast.js";
export interface ForeignFunctionDeclaration {
    readonly module: string;
    readonly name: string;
    readonly exportName: string;
    readonly argumentTypes: readonly string[];
    readonly returnType: string;
    readonly pure: boolean;
    readonly deterministic: boolean;
    readonly asynchronous: boolean;
}
export interface ForeignModuleConfig {
    readonly [logicalName: string]: string;
}
export type ForeignFunction = (...args: unknown[]) => unknown;
export type ForeignRegistry = ReadonlyMap<string, ForeignFunction>;
export declare function readForeignDeclarations(program: Program): ForeignFunctionDeclaration[];
export declare function loadForeignFunctions(program: Program, modules: ForeignModuleConfig): Promise<ForeignRegistry>;
export declare function foreignFunctionKey(predicate: Predicate): string;
export interface ForeignPredicateDeclaration {
    readonly module: string;
    readonly name: string;
    readonly exportName: string;
    readonly argumentTypes: readonly string[];
    readonly argumentModes: readonly ForeignArgumentMode[];
    readonly pure: boolean;
    readonly deterministic: boolean;
}
export type ForeignArgumentMode = "any" | "in" | "out" | "inout";
export type ForeignPredicate = (args: readonly Term[]) => Iterable<readonly Term[]>;
export type ForeignPredicateRegistry = ReadonlyMap<string, ForeignPredicate>;
export declare function readForeignPredicateDeclarations(program: Program): ForeignPredicateDeclaration[];
export declare function loadForeignPredicates(program: Program, modules: ForeignModuleConfig): Promise<ForeignPredicateRegistry>;
//# sourceMappingURL=ffi.d.ts.map