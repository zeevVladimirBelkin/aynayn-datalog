import { type ArithmeticExpression, type Program, type Term } from "./ast.js";
import { TermInterner } from "./term-interner.js";
export interface Substitution extends Iterable<[string, Term]> {
    readonly size: number;
    get(key: string): Term | undefined;
    has(key: string): boolean;
    set(key: string, value: Term): this;
    delete(key: string): boolean;
    clear(): void;
    keys(): IterableIterator<string>;
    values(): IterableIterator<Term>;
    entries(): IterableIterator<[string, Term]>;
    forEach(callbackfn: (value: Term, key: string, map: Substitution) => void, thisArg?: unknown): void;
}
interface VariableSlots {
    readonly indexes: Map<string, number>;
    readonly names: string[];
}
/**
 * Array-backed branch-local substitutions. Variable names are interned once
 * into a shared slot table; each branch stores only a compact value array.
 * This avoids allocating a Map entry for every binding while retaining the
 * familiar Map-like API used by arithmetic, constraints and foreign calls.
 */
export declare class PackedSubstitution implements Substitution {
    private readonly slots;
    private boundCount;
    private readonly valuesBySlot;
    constructor(slots?: VariableSlots, values?: (Term | undefined)[], boundCount?: number);
    get size(): number;
    get [Symbol.toStringTag](): string;
    has(name: string): boolean;
    get(name: string): Term | undefined;
    set(name: string, value: Term): this;
    delete(name: string): boolean;
    clear(): void;
    clone(): PackedSubstitution;
    keys(): IterableIterator<string>;
    values(): IterableIterator<Term>;
    entries(): IterableIterator<[string, Term]>;
    [Symbol.iterator](): IterableIterator<[string, Term]>;
    forEach(callbackfn: (value: Term, key: string, map: Substitution) => void, thisArg?: unknown): void;
}
export type SubstitutionStorageMode = "map" | "packed";
export declare function createSubstitution(mode?: SubstitutionStorageMode): Substitution;
export declare function cloneSubstitution(input: Substitution): Substitution;
/** Reusable scratch arrays for unification. The workspace is synchronous and
 * must not be shared by overlapping/re-entrant unification calls. */
export declare class UnificationWorkspace {
    readonly left: Term[];
    readonly right: Term[];
    readonly trailNames: string[];
    readonly trailValues: (Term | undefined)[];
    readonly trailHadValues: boolean[];
    busy: boolean;
    push(left: Term, right: Term): void;
    reset(): void;
}
export type Builtin = (args: readonly Term[], substitution: Substitution) => Iterable<Substitution>;
export interface QueryResult {
    readonly bindings: Readonly<Record<string, Term>>;
    /** Residual constructive disequalities, reified in the returned bindings. */
    readonly constraints?: readonly DisequalityConstraint[];
    readonly finiteDomains?: Readonly<Record<string, readonly number[]>>;
}
export interface InterpreterOptions {
    readonly maxDepth?: number;
    readonly maxSolutions?: number;
    readonly foreignFunctions?: ReadonlyMap<string, (...args: unknown[]) => unknown>;
}
export declare function unify(left: Term, right: Term, input: Substitution, workspace?: UnificationWorkspace): Substitution | null;
/** Unify a complete tuple with one branch-local substitution copy. */
export declare function unifyTuple(left: readonly Term[], right: readonly Term[], input: Substitution, workspace?: UnificationWorkspace): Substitution | null;
/**
 * Unify against a columnar row by resolving each cell ID directly. This avoids
 * constructing a JavaScript tuple array (and its term references) for every
 * candidate row. The ID array is read synchronously before this call returns.
 */
export interface TermIdAccessor {
    readonly length: number;
    termIdAt(position: number): number;
}
export declare function unifyTupleFromIds(left: readonly Term[], rightIds: TermIdAccessor, interner: TermInterner, input: Substitution, workspace?: UnificationWorkspace): Substitution | null;
export declare function evaluateArithmetic(e: ArithmeticExpression, s: Substitution, foreign?: ReadonlyMap<string, (...args: unknown[]) => unknown>): number;
export declare function isGround(term: Term, s: Substitution): boolean;
export declare function reify(term: Term, s: Substitution): Term;
export type DisequalityConstraint = readonly [Term, Term];
/** Add a constructive disequality. A potentially unifiable pair is delayed until
 * later bindings either make it definitely different or make the branch fail. */
export declare function addDisequalityConstraint(left: Term, right: Term, substitution: Substitution, constraints: readonly DisequalityConstraint[]): readonly DisequalityConstraint[] | null;
/** Propagate delayed disequalities after a substitution change. */
export declare function propagateDisequalityConstraints(constraints: readonly DisequalityConstraint[], substitution: Substitution): readonly DisequalityConstraint[] | null;
export declare class ReferenceInterpreter {
    private readonly index;
    private readonly builtins;
    private freshId;
    private readonly maxDepth;
    private readonly maxSolutions;
    private readonly foreignFunctions;
    private readonly program;
    constructor(program: Program, options?: InterpreterOptions);
    registerBuiltin(name: string, arity: number, fn: Builtin): void;
    query(goalSource: string): QueryResult[];
    private visitGoal;
    private solve;
    private goalVariablesGround;
    private key;
    private installBuiltins;
}
export declare function run(programSource: string, goalSource: string, options?: InterpreterOptions): QueryResult[];
export {};
//# sourceMappingURL=interpreter.d.ts.map