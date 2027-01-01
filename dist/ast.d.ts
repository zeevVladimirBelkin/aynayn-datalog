export type Term = {
    readonly kind: "variable";
    readonly name: string;
} | {
    readonly kind: "atom";
    readonly value: string;
} | {
    readonly kind: "string";
    readonly value: string;
} | {
    readonly kind: "number";
    readonly value: number;
} | {
    readonly kind: "compound";
    readonly functor: string;
    readonly args: readonly Term[];
} | {
    readonly kind: "list";
    readonly items: readonly Term[];
    readonly tail?: Term;
} | ExternalReferenceTerm;
export interface ExternalReferenceTerm<Type extends string = string> {
    readonly kind: "reference";
    readonly type: Type;
    readonly id: string;
    readonly value: object;
}
export declare function externalRef<T extends object, Type extends string>(type: Type, value: T, id?: string): ExternalReferenceTerm<Type>;
export declare function getExternalValue<T extends object = object>(term: Term, expectedType?: string): T;
export declare function freezeTerm(term: Term): void;
export declare function isTermIdentityStable(term: Term): boolean;
export declare function termIdentity(term: Term): string;
export declare function tupleIdentity(terms: readonly Term[]): string;
export declare function bindingsIdentity(bindings: Readonly<Record<string, Term>>): string;
export interface Predicate {
    readonly name: string;
    readonly args: readonly Term[];
}
export type Goal = {
    readonly kind: "call";
    readonly predicate: Predicate;
} | {
    readonly kind: "not";
    readonly goal: Goal;
} | {
    readonly kind: "unify";
    readonly left: Term;
    readonly right: Term;
} | {
    readonly kind: "compare";
    readonly operator: "=" | "\\=" | "<" | "=<" | ">" | ">=";
    readonly left: Term;
    readonly right: Term;
} | {
    readonly kind: "is";
    readonly target: Term;
    readonly expression: ArithmeticExpression;
};
export type ArithmeticExpression = {
    readonly kind: "number";
    readonly value: number;
} | {
    readonly kind: "variable";
    readonly name: string;
} | {
    readonly kind: "call";
    readonly name: string;
    readonly args: readonly Term[];
} | {
    readonly kind: "binary";
    readonly operator: "+" | "-" | "*" | "/";
    readonly left: ArithmeticExpression;
    readonly right: ArithmeticExpression;
} | {
    readonly kind: "unary";
    readonly operator: "+" | "-";
    readonly operand: ArithmeticExpression;
};
export interface Clause {
    readonly head: Predicate;
    readonly body: readonly Goal[];
    readonly source: SourceLocation;
}
export interface DynamicConsult {
    readonly constantNames?: readonly string[];
    readonly path: string;
    readonly relations: readonly {
        readonly key: string;
        readonly arity: number;
        readonly argumentTypes: readonly string[];
    }[];
}
export interface Program {
    readonly clauses: readonly Clause[];
    readonly directives: readonly Predicate[];
    readonly dynamicConsults?: readonly DynamicConsult[];
    readonly directiveSources?: readonly SourceLocation[];
    readonly termExpansionMacros?: readonly TermExpansionMacro[];
}
export interface TermExpansionMacro {
    readonly pattern: Term;
    readonly replacements: readonly Term[];
    readonly source: SourceLocation;
    readonly name: string;
}
export interface SourceLocation {
    readonly offset: number;
    readonly line: number;
    readonly column: number;
    readonly file?: string;
}
//# sourceMappingURL=ast.d.ts.map