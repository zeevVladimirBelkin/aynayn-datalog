import type { Program, Term } from "./ast.js";
export type PredicateMode = "any" | "in" | "out" | "inout";
export interface FunctionalDependency {
    readonly determinant: readonly number[];
    readonly dependent: readonly number[];
}
export interface LanguageDeclarations {
    readonly modes: ReadonlyMap<string, readonly PredicateMode[]>;
    readonly indexes: ReadonlyMap<string, readonly (readonly number[])[]>;
    readonly dependencies: ReadonlyMap<string, readonly FunctionalDependency[]>;
    readonly predicateFields: ReadonlyMap<string, readonly string[]>;
    readonly finiteDomains: ReadonlyMap<string, readonly Term[]>;
}
export declare function readLanguageDeclarations(program: Program): LanguageDeclarations;
export declare function lowerLanguageSyntax(program: Program): Program;
//# sourceMappingURL=language.d.ts.map