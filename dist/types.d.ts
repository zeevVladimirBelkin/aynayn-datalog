import type { Program, Term } from "./ast.js";
import type { ForeignFunctionDeclaration, ForeignPredicateDeclaration } from "./ffi.js";
export type DatalogType = "any" | "term" | "atom" | "string" | "number" | "integer" | "float" | "boolean" | "list";
export type DatalogTypeSpec = DatalogType | {
    readonly kind: "list";
    readonly item: DatalogTypeSpec;
} | {
    readonly kind: "reference";
    readonly name: string;
} | {
    readonly kind: "variable";
    readonly name: string;
};
export type PredicateTypeSignatures = ReadonlyMap<string, readonly DatalogTypeSpec[]>;
export declare class TypeCheckError extends Error {
    constructor(message: string);
}
export declare function readPredicateTypeSignatures(program: Program): Map<string, readonly DatalogTypeSpec[]>;
export declare function validatePredicateArguments(signatures: PredicateTypeSignatures, predicateKey: string, args: readonly Term[]): void;
export declare function validateProgramTypes(program: Program, foreign: readonly ForeignFunctionDeclaration[], foreignPredicates?: readonly ForeignPredicateDeclaration[]): void;
//# sourceMappingURL=types.d.ts.map