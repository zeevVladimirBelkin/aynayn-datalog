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

const immutableTerms = new WeakSet<object>();
export function freezeTerm(term:Term):void {
  if(term.kind==="compound"){term.args.forEach(freezeTerm);Object.freeze(term.args);}
  else if(term.kind==="list"){term.items.forEach(freezeTerm);Object.freeze(term.items);if(term.tail)freezeTerm(term.tail);}
  Object.freeze(term);immutableTerms.add(term);
}
export function isTermIdentityStable(term:Term):boolean {
  return immutableTerms.has(term)||(term.kind==="reference"&&Object.isFrozen(term));
}
const frozenTermIdentities = new WeakMap<object,string>();
export function termIdentity(term: Term): string {
  const cacheable=isTermIdentityStable(term);
  if(cacheable){const cached=frozenTermIdentities.get(term);if(cached!==undefined)return cached;}
  let identity:string;
  switch (term.kind) {
    case "variable": identity="var:" + JSON.stringify(term.name);break;
    case "atom": identity="atom:" + JSON.stringify(term.value);break;
    case "string": identity="string:" + JSON.stringify(term.value);break;
    case "number": identity="number:" + (Object.is(term.value, -0) ? "-0" : String(term.value));break;
    case "reference": identity="ref:" + JSON.stringify(term.type) + ":" + JSON.stringify(term.id);break;
    case "compound": identity="compound:" + JSON.stringify(term.functor) + "(" + term.args.map(termIdentity).join(",") + ")";break;
    case "list": identity="list:[" + term.items.map(termIdentity).join(",") + "]" + (term.tail ? "|" + termIdentity(term.tail) : "");break;
  }
  if(cacheable)frozenTermIdentities.set(term,identity);
  return identity;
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
export interface DynamicConsult { readonly constantNames?: readonly string[]; readonly path: string; readonly relations: readonly { readonly key: string; readonly arity: number; readonly argumentTypes: readonly string[] }[] }
export interface Program { readonly clauses: readonly Clause[]; readonly directives: readonly Predicate[]; readonly dynamicConsults?: readonly DynamicConsult[]; readonly directiveSources?: readonly SourceLocation[]; readonly termExpansionMacros?: readonly TermExpansionMacro[] }
export interface TermExpansionMacro { readonly pattern: Term; readonly replacements: readonly Term[]; readonly source: SourceLocation; readonly name: string }
export interface SourceLocation { readonly offset: number; readonly line: number; readonly column: number; readonly file?: string }
