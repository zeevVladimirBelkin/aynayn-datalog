export interface Evidence {
    readonly id: string;
    readonly feature: string;
    readonly weight: number;
    readonly value: number;
    readonly reliability?: number;
    readonly provenance?: readonly string[];
    readonly correlationGroup?: string;
    readonly correlation?: number;
    readonly correlations?: Readonly<Record<string, number>>;
}
export interface CorrelationSample {
    readonly sampleId: string;
    readonly signals: Readonly<Record<string, number | null | undefined>>;
}
export interface PairwiseCorrelationEstimate {
    readonly signalA: string;
    readonly signalB: string;
    readonly samples: number;
    readonly rawCorrelation: number;
    readonly correlation: number;
}
export interface CorrelationGroupEstimate {
    readonly id: string;
    readonly signals: readonly string[];
    readonly correlation: number;
    readonly pairs: readonly PairwiseCorrelationEstimate[];
}
export interface CorrelationEstimationOptions {
    readonly minSamples?: number;
    readonly shrinkage?: number;
    readonly minCorrelation?: number;
}
export declare function estimatePairwiseCorrelations(samples: readonly CorrelationSample[], options?: Pick<CorrelationEstimationOptions, "minSamples" | "shrinkage">): PairwiseCorrelationEstimate[];
export interface CorrelationMatrixEstimate {
    readonly signals: readonly string[];
    readonly samples: number;
    readonly excludedSamples: number;
    readonly excludedSignals: readonly string[];
    readonly shrinkage: number;
    readonly matrix: readonly (readonly number[])[];
}
export interface CorrelationMatrixOptions {
    readonly minSamples?: number;
    readonly shrinkage?: number;
}
export declare function estimateCorrelationMatrix(samples: readonly CorrelationSample[], options?: CorrelationMatrixOptions): CorrelationMatrixEstimate;
export declare function correlationMatrixToPairwiseEstimates(estimate: CorrelationMatrixEstimate): PairwiseCorrelationEstimate[];
export declare function correlationMatrixToEvidenceMaps(estimate: CorrelationMatrixEstimate): Readonly<Record<string, Readonly<Record<string, number>>>>;
export declare function estimateCorrelationGroups(estimates: readonly PairwiseCorrelationEstimate[], minCorrelation?: number): CorrelationGroupEstimate[];
export interface CandidateEvidence {
    readonly candidate: string;
    readonly prior?: number;
    readonly evidence: readonly Evidence[];
    readonly allowed?: boolean;
}
export interface CandidateScore {
    readonly candidate: string;
    readonly score: number;
    readonly probability: number;
    readonly evidenceIds: readonly string[];
}
export declare function scoreCandidates(candidates: readonly CandidateEvidence[]): CandidateScore[];
//# sourceMappingURL=weighted.d.ts.map