export type Term =
  | { readonly kind: "variable"; readonly name: string }
  | { readonly kind: "atom"; readonly value: string }
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "compound"; readonly functor: string; readonly args: readonly Term[] }
  | { readonly kind: "list"; readonly items: readonly Term[]; readonly tail?: Term }
  | ExternalReferenceTerm;

export interface ExternalReferenceTerm<Type extends string = string> {
  readonly kind: "reference";
  readonly type: Type;
  readonly id: string;
  readonly value: object;
}

const generatedReferenceIds = new WeakMap<object, string>();
let nextGeneratedReferenceId = 1;

export function externalRef<T extends object, Type extends string>(type: Type, value: T, id?: string): ExternalReferenceTerm<Type> {
  if (typeof type !== "string" || !/^[a-z][A-Za-z0-9_]*$/.test(type)) throw new TypeError("External reference type must be a lowercase identifier");
  if (value === null || typeof value !== "object") throw new TypeError("External references require an object value");
  if (id !== undefined && typeof id !== "string") throw new TypeError("External reference ID must be a string");
  let referenceId = id;
  if (referenceId === undefined) {
    referenceId = generatedReferenceIds.get(value);
    if (referenceId === undefined) {
      referenceId = "auto:" + nextGeneratedReferenceId++;
      generatedReferenceIds.set(value, referenceId);
    }
  }
  if (!referenceId) throw new TypeError("External reference ID must not be empty");
  return Object.freeze({ kind: "reference", type, id: referenceId, value });
}

export function getExternalValue<T extends object = object>(term: Term, expectedType?: string): T {
  if (term.kind !== "reference") throw new TypeError("Expected an external reference term");
  if (expectedType !== undefined && term.type !== expectedType) {
    throw new TypeError("Expected external reference ref(" + expectedType + "), got ref(" + term.type + ")");
  }
  return term.value as T;
}

export function termIdentity(term: Term): string {
  switch (term.kind) {
    case "variable": return "var:" + JSON.stringify(term.name);
    case "atom": return "atom:" + JSON.stringify(term.value);
    case "string": return "string:" + JSON.stringify(term.value);
    case "number": return "number:" + (Object.is(term.value, -0) ? "-0" : String(term.value));
    case "reference": return "ref:" + JSON.stringify(term.type) + ":" + JSON.stringify(term.id);
    case "compound": return "compound:" + JSON.stringify(term.functor) + "(" + term.args.map(termIdentity).join(",") + ")";
    case "list": return "list:[" + term.items.map(termIdentity).join(",") + "]" + (term.tail ? "|" + termIdentity(term.tail) : "");
  }
}
export function tupleIdentity(terms: readonly Term[]): string {
  return "tuple:[" + terms.map(termIdentity).join(",") + "]";
}
export function bindingsIdentity(bindings: Readonly<Record<string, Term>>): string {
  return Object.keys(bindings).sort().map((name) => JSON.stringify(name) + "=" + termIdentity(bindings[name]!)).join("|");
}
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
