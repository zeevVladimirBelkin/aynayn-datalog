import { type Term } from "./ast.js";
export interface ForestOptions {
    readonly seeds: string;
    readonly joins: string;
    readonly thresholdJoins?: string;
    readonly maxCandidates?: number;
}
export interface ForestEdge {
    readonly parent: number;
    readonly children: readonly number[];
    readonly weight: number;
    readonly tag: Term;
    readonly minChildSum?: number;
}
export interface ForestProof {
    readonly edge: number;
    readonly children: readonly ForestProof[];
    readonly score: number;
}
export interface ForestResult {
    readonly nodes: readonly Term[];
    readonly edges: readonly ForestEdge[];
    readonly best: readonly number[];
    readonly proofs: readonly (readonly ForestProof[])[];
    readonly limited: boolean;
    readonly pruned: number;
    readonly combinations: number;
    maxMarginals(roots: readonly number[]): readonly number[];
}
type Rows = ReadonlyMap<string, readonly (readonly Term[])[]>;
export declare function probabilities(scores: readonly number[]): number[];
export declare function optimizeWeightedForest(rows: Rows, options: ForestOptions): ForestResult;
export interface WeightedSpan {
    readonly start: number;
    readonly end: number;
    readonly status: "complete" | "partial" | "unparsed";
    readonly candidates: readonly {
        readonly score: number;
    }[];
}
export declare function selectWeightedSpans<T extends WeightedSpan>(start: number, end: number, choices: ReadonlyMap<number, readonly T[]>, splitCost?: number): (T | WeightedSpan)[];
export {};
//# sourceMappingURL=weighted-forest.d.ts.map