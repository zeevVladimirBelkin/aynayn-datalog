import { type Program, type Term } from "./ast.js";
import { type QueryResult, type Substitution, type SubstitutionStorageMode } from "./interpreter.js";
import { type CandidateScore } from "./weighted.js";
import { type ForestOptions, type ForestResult } from "./weighted-forest.js";
import { type RelationStorageMode } from "./relation-store.js";
import type { ForeignArgumentMode, ForeignPredicate } from "./ffi.js";
export interface WeightedQueryOptions {
    readonly candidates: string;
    readonly evidence: string;
    readonly prior?: string;
    readonly allowed?: string;
}
export interface WeightedCandidateResult extends CandidateScore {
    readonly term: Term;
}
export interface FactUpdate {
    readonly predicate: string;
    readonly args: readonly Term[];
}
export interface FactUpdateResult {
    readonly inserted: number;
    readonly retracted: number;
    readonly recomputed: "incremental" | "tuple-directed" | "dependency-directed" | "full";
}
export interface QueryProofResult extends QueryResult {
    readonly provenance: readonly string[];
}
export interface FixpointEvaluationStats {
    readonly iterations: number;
    readonly ruleVariants: number;
    readonly candidateFactsExamined: number;
    readonly newFactsOrProofs: number;
    readonly compiledHeadEvaluations: number;
    readonly memoizationHits: number;
    readonly memoizationMisses: number;
    readonly memoizedPredicateRows: number;
}
export interface FixpointOptions {
    readonly maxIterations?: number;
    readonly maxFacts?: number;
    readonly maxProofsPerFact?: number;
    /** Tuple-only evaluation. Updates rebuild the closure; proof queries and weighted ranking are unavailable. */
    readonly provenance?: "full" | "none";
    /** Disable memoization of predicates declared pure (primarily for benchmarking). */
    readonly memoizePurePredicates?: boolean;
    /** Experimental storage backend; `rows` remains the compatibility default. */
    readonly relationStorage?: RelationStorageMode;
    /** Experimental array-backed substitutions; `map` remains the default. */
    readonly substitutionStorage?: SubstitutionStorageMode;
    readonly foreignFunctions?: ReadonlyMap<string, (...args: unknown[]) => unknown>;
    readonly foreignPredicates?: ReadonlyMap<string, ForeignPredicate>;
    readonly foreignPredicateModes?: ReadonlyMap<string, readonly ForeignArgumentMode[]>;
    readonly headEvaluators?: ReadonlyMap<number, (substitution: Substitution, reifyTerm: (term: Term, substitution: Substitution) => Term) => readonly Term[]>;
}
export declare class FixpointEngine {
    private readonly program;
    private readonly relations;
    private readonly relationStorage;
    private readonly substitutionStorage;
    private readonly unificationWorkspace;
    private readonly baseFacts;
    private readonly proofs;
    private readonly provenanceSourceBits;
    private readonly provenanceBitIndexes;
    private readonly provenanceSourceNames;
    private absenceProvenanceMask;
    private readonly absenceWatchers;
    private readonly negationRuleDependencies;
    private readonly pendingNegationRules;
    private collectingNegationInvalidations;
    private readonly termInterner;
    private readonly termKey;
    private readonly tupleKey;
    private readonly indexes;
    private readonly snapshotIndexes;
    private readonly tupleTermIds;
    private readonly compositeIndexes;
    private readonly declaredIndexes;
    private readonly functionalDependencies;
    private readonly functionalDependencyValues;
    private readonly predicateModes;
    private readonly strata;
    private readonly maxStratum;
    private readonly dependencyEdges;
    private readonly reverseDependencies;
    private readonly maxIterations;
    private readonly maxFacts;
    private readonly maxProofsPerFact;
    private readonly trackProvenance;
    private readonly foreignFunctions;
    private readonly foreignPredicates;
    private readonly foreignPredicateModes;
    private readonly pureForeignPredicateModes;
    private readonly foreignPredicateMemo;
    private readonly headEvaluators;
    private readonly predicateTypes;
    private readonly rules;
    private readonly derivedPredicates;
    private readonly hasNegation;
    private readonly hasComplexNegation;
    private factCount;
    private evaluated;
    private collectingStats;
    private stats;
    constructor(program: Program, options?: FixpointOptions);
    applyChanges(changes: {
        readonly insert?: readonly FactUpdate[];
        readonly delete?: readonly FactUpdate[];
    }): FactUpdateResult;
    private provenanceBit;
    private extendProvenance;
    private materializeProvenance;
    private untrackAbsenceProof;
    private removeProofSupport;
    private invalidateAbsence;
    private retractProvenanceSources;
    private removeRelationTuple;
    private rebuildFunctionalDependencyValues;
    private rememberBaseFact;
    private rebuildFromBaseFacts;
    private rebuildAffectedPredicates;
    private snapshotAffectedStratum;
    private snapshotDeltaRelations;
    private evaluateIncremental;
    get lastEvaluationStats(): FixpointEvaluationStats;
    /** Materialize one relation only; useful when callers consume a small subset
     * of a large engine state (e.g. a rule adapter's output action predicates). */
    getRelation(predicate: string, arity: number): readonly (readonly Term[])[];
    evaluate(): ReadonlyMap<string, readonly (readonly Term[])[]>;
    private ensureEvaluated;
    private sameStratumCalls;
    private snapshotStratum;
    private withoutDelta;
    private buildDeltaOverrides;
    private deriveRule;
    private newSubstitution;
    query(goalSource: string): QueryResult[];
    queryWithProvenance(goalSource: string): QueryProofResult[];
    private queryProofResults;
    /** Joint max-plus inference over a finite forest derived by this fixpoint. */
    optimizeForest(options: ForestOptions): ForestResult;
    rankCandidates(options: WeightedQueryOptions): WeightedCandidateResult[];
    private compositeValueKey;
    private groundConstraints;
    private addFact;
    private modeEligible;
    private rowTermIds;
    private snapshotCandidates;
    private selectRelationIndex;
    private estimateCall;
    /** Yield indexed row IDs without asking a columnar relation to materialize tuples. */
    private candidateTupleIds;
    private candidateTuples;
    explainQueryPlan(goalSource: string): readonly string[];
    private relationalCallKey;
    private solveProofGoals;
}
export declare function evaluateFixpoint(programSource: string, options?: FixpointOptions): FixpointEngine;
//# sourceMappingURL=fixpoint.d.ts.map