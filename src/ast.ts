export type Term =
  | { readonly kind: "variable"; readonly name: string }
  | { readonly kind: "atom"; readonly value: string }
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "compound"; readonly functor: string; readonly args: readonly Term[] }
  | { readonly kind: "list"; readonly items: readonly Term[]; readonly tail?: Term };
export interface Predicate { readonly name: string; readonly args: readonly Term[] }
export type Goal =
  | { readonly kind: "call"; readonly predicate: Predicate }
  | { readonly kind: "not"; readonly goal: Goal }
  | { readonly kind: "unify"; readonly left: Term; readonly right: Term }
  | { readonly kind: "compare"; readonly operator: "=" | "\\=" | "<" | "=<" | ">" | ">="; readonly left: Term; readonly right: Term }
  | { readonly kind: "is"; readonly target: Term; readonly expression: ArithmeticExpression };
export type ArithmeticExpression =
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "variable"; readonly name: string }
  | { readonly kind: "call"; readonly name: string; readonly args: readonly Term[] }
  | { readonly kind: "binary"; readonly operator: "+" | "-" | "*" | "/"; readonly left: ArithmeticExpression; readonly right: ArithmeticExpression }
  | { readonly kind: "unary"; readonly operator: "+" | "-"; readonly operand: ArithmeticExpression };
export interface Clause { readonly head: Predicate; readonly body: readonly Goal[]; readonly source: SourceLocation }
export interface Program { readonly clauses: readonly Clause[]; readonly directives: readonly Predicate[] }
export interface SourceLocation { readonly offset: number; readonly line: number; readonly column: number; readonly file?: string }
