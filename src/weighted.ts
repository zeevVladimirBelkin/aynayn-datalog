export interface Evidence {
  readonly id: string;
  readonly feature: string;
  readonly weight: number;
  readonly value: number;
  readonly reliability?: number;
  readonly provenance?: readonly string[];
}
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
export function scoreCandidates(candidates: readonly CandidateEvidence[]): CandidateScore[] {
  const candidateNames = new Set<string>();
  const scored = candidates.map((candidate) => {
    if (candidateNames.has(candidate.candidate)) throw new Error(`Duplicate candidate identifier: ${candidate.candidate}`);
    candidateNames.add(candidate.candidate);
    const seenIds = new Set<string>(), seenProvenance = new Set<string>();
    let score = candidate.prior ?? 0;
    if (!Number.isFinite(score)) throw new RangeError(`Invalid prior for candidate ${candidate.candidate}`);
    const evidenceIds: string[] = [];
    if (candidate.allowed === false) return { candidate: candidate.candidate, score: Number.NEGATIVE_INFINITY, evidenceIds };
    for (const item of candidate.evidence) {
      if (!item.id) throw new Error("Evidence IDs must be non-empty");
      if (seenIds.has(item.id) || item.provenance?.some((source) => seenProvenance.has(source))) continue;
      const reliability = item.reliability ?? 1;
      if (!Number.isFinite(item.weight) || !Number.isFinite(item.value) || !Number.isFinite(reliability) || reliability < 0 || reliability > 1) {
        throw new RangeError(`Invalid evidence values for ${item.id}`);
      }
      score += item.weight * item.value * reliability;
      if (!Number.isFinite(score)) throw new RangeError(`Candidate score overflow for ${candidate.candidate}`);
      seenIds.add(item.id);
      for (const source of item.provenance ?? []) seenProvenance.add(source);
      evidenceIds.push(item.id);
    }
    return { candidate: candidate.candidate, score, evidenceIds };
  });
  const finite = scored.filter((item) => Number.isFinite(item.score));
  if (finite.length === 0) return scored.map((item) => ({ ...item, probability: 0 }));
  const max = Math.max(...finite.map((item) => item.score));
  const exps = finite.map((item) => Math.exp(item.score - max));
  const total = exps.reduce((a, b) => a + b, 0);
  const probabilities = new Map(finite.map((item, index) => [item.candidate, exps[index]! / total]));
  return scored.map((item) => ({ ...item, probability: probabilities.get(item.candidate) ?? 0 }));
}
