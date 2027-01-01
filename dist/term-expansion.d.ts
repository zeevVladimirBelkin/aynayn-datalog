import { type Clause, type Predicate, type Program, type SourceLocation, type TermExpansionMacro } from "./ast.js";
export type TermExpansionTerm = {
    readonly kind: "clause";
    readonly clause: Clause;
} | {
    readonly kind: "directive";
    readonly directive: Predicate;
    readonly source: SourceLocation;
};
export interface TermExpansionContext {
    readonly macroName: string;
    readonly round: number;
    readonly source: SourceLocation;
}
export type TermExpander = (term: TermExpansionTerm, context: TermExpansionContext) => readonly TermExpansionTerm[] | undefined;
export interface TermExpansionRegistration {
    readonly name: string;
    readonly expand: TermExpander;
}
export interface TermExpansionOptions {
    readonly maxRounds?: number;
    readonly maxTerms?: number;
}
export declare class TermExpansionError extends Error {
    constructor(message: string);
}
export declare class TermExpansionRegistry {
    private readonly registrations;
    private readonly names;
    register(name: string, expand: TermExpander): this;
    get size(): number;
    list(): readonly string[];
    snapshot(): readonly TermExpansionRegistration[];
}
export declare function expandProgramTerms(program: Program, registry?: TermExpansionRegistry, options?: TermExpansionOptions): Program;
export declare function registerSourceMacros(registry: TermExpansionRegistry, macros: readonly TermExpansionMacro[]): TermExpansionRegistry;
//# sourceMappingURL=term-expansion.d.ts.map