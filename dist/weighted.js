export function estimatePairwiseCorrelations(samples, options = {}) {
    const minSamples = options.minSamples ?? 4, shrinkage = options.shrinkage ?? 4;
    if (!Number.isInteger(minSamples) || minSamples < 3)
        throw new RangeError("minSamples must be an integer of at least 3");
    if (!Number.isFinite(shrinkage) || shrinkage < 0)
        throw new RangeError("shrinkage must be a non-negative finite number");
    const sampleIds = new Set(), signals = new Set();
    for (const sample of samples) {
        if (!sample.sampleId || sampleIds.has(sample.sampleId))
            throw new Error("Correlation sample IDs must be non-empty and unique");
        sampleIds.add(sample.sampleId);
        for (const [name, value] of Object.entries(sample.signals)) {
            if (!name)
                throw new Error("Correlation signal names must be non-empty");
            if (value !== null && value !== undefined && !Number.isFinite(value))
                throw new RangeError("Correlation values must be finite numbers");
            if (value !== null && value !== undefined)
                signals.add(name);
        }
    }
    const names = [...signals].sort(), result = [];
    for (let i = 0; i < names.length; i++)
        for (let j = i + 1; j < names.length; j++) {
            const signalA = names[i], signalB = names[j];
            const pairs = samples.flatMap((sample) => {
                const a = sample.signals[signalA], b = sample.signals[signalB];
                return typeof a === "number" && typeof b === "number" ? [[a, b]] : [];
            });
            if (pairs.length < minSamples)
                continue;
            const meanA = pairs.reduce((sum, pair) => sum + pair[0], 0) / pairs.length;
            const meanB = pairs.reduce((sum, pair) => sum + pair[1], 0) / pairs.length;
            let covariance = 0, varianceA = 0, varianceB = 0;
            for (const [a, b] of pairs) {
                const da = a - meanA, db = b - meanB;
                covariance += da * db;
                varianceA += da * da;
                varianceB += db * db;
            }
            if (varianceA === 0 || varianceB === 0)
                continue;
            const rawCorrelation = Math.max(-1, Math.min(1, covariance / Math.sqrt(varianceA * varianceB)));
            const correlation = Math.max(0, Math.min(1, rawCorrelation * pairs.length / (pairs.length + shrinkage)));
            result.push({ signalA, signalB, samples: pairs.length, rawCorrelation, correlation });
        }
    return result;
}
export function estimateCorrelationMatrix(samples, options = {}) {
    const minSamples = options.minSamples ?? 4, shrinkage = options.shrinkage ?? 4;
    if (!Number.isInteger(minSamples) || minSamples < 3)
        throw new RangeError("minSamples must be an integer of at least 3");
    if (!Number.isFinite(shrinkage) || shrinkage < 0)
        throw new RangeError("shrinkage must be a non-negative finite number");
    const sampleIds = new Set(), signalNames = new Set();
    for (const sample of samples) {
        if (!sample.sampleId || sampleIds.has(sample.sampleId))
            throw new Error("Correlation sample IDs must be non-empty and unique");
        sampleIds.add(sample.sampleId);
        for (const [name, value] of Object.entries(sample.signals)) {
            if (!name)
                throw new Error("Correlation signal names must be non-empty");
            if (value !== null && value !== undefined && !Number.isFinite(value))
                throw new RangeError("Correlation values must be finite numbers");
            signalNames.add(name);
        }
    }
    const allNames = [...signalNames].sort();
    const names = allNames.filter((name) => samples.filter((sample) => typeof sample.signals[name] === "number").length >= minSamples);
    const excluded = [...allNames.filter((name) => !names.includes(name))];
    if (names.length < 2)
        throw new Error("A correlation matrix requires at least two signals with minSamples observations");
    const complete = samples.filter((sample) => names.every((name) => typeof sample.signals[name] === "number"));
    if (complete.length < minSamples)
        throw new Error("Insufficient complete-case samples for correlation matrix: " + complete.length + " (minimum " + minSamples + ")");
    const active = [], means = [], variances = [];
    for (const name of names) {
        const values = complete.map((sample) => sample.signals[name]);
        const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
        const variance = values.reduce((sum, value) => sum + (value - mean) * (value - mean), 0);
        if (variance === 0) {
            excluded.push(name);
            continue;
        }
        active.push(name);
        means.push(mean);
        variances.push(variance);
    }
    if (active.length < 2)
        throw new Error("A correlation matrix requires at least two non-constant signals");
    const lambda = shrinkage / (complete.length + shrinkage);
    const matrix = active.map((_, i) => active.map((__, j) => {
        if (i === j)
            return 1;
        let covariance = 0;
        for (const sample of complete)
            covariance += (sample.signals[active[i]] - means[i]) * (sample.signals[active[j]] - means[j]);
        const correlation = covariance / Math.sqrt(variances[i] * variances[j]);
        return Math.max(-1, Math.min(1, correlation * (1 - lambda)));
    }));
    return { signals: active, samples: complete.length, excludedSamples: samples.length - complete.length, excludedSignals: excluded.sort(), shrinkage: lambda, matrix };
}
function validateCorrelationMatrixEstimate(estimate) {
    if (!Number.isInteger(estimate.samples) || estimate.samples < 3)
        throw new RangeError("Correlation matrix sample count must be an integer of at least 3");
    if (!Number.isInteger(estimate.excludedSamples) || estimate.excludedSamples < 0)
        throw new RangeError("Correlation matrix excluded sample count must be a non-negative integer");
    if (!Number.isFinite(estimate.shrinkage) || estimate.shrinkage < 0 || estimate.shrinkage >= 1)
        throw new RangeError("Correlation matrix shrinkage must be in [0, 1)");
    if (estimate.matrix.length !== estimate.signals.length)
        throw new Error("Correlation matrix dimensions do not match its signal list");
    if (new Set(estimate.signals).size !== estimate.signals.length || estimate.signals.some((name) => !name))
        throw new Error("Correlation matrix signal names must be unique and non-empty");
    for (let i = 0; i < estimate.matrix.length; i++) {
        const row = estimate.matrix[i];
        if (row.length !== estimate.signals.length)
            throw new Error("Correlation matrix must be square");
        for (let j = 0; j < row.length; j++) {
            const value = row[j];
            if (!Number.isFinite(value) || value < -1 || value > 1)
                throw new RangeError("Correlation matrix values must be finite and in [-1, 1]");
            if (i === j && Math.abs(value - 1) > 1e-8)
                throw new Error("Correlation matrix diagonal must equal 1");
            if (Math.abs(value - estimate.matrix[j][i]) > 1e-8)
                throw new Error("Correlation matrix must be symmetric");
        }
    }
}
export function correlationMatrixToPairwiseEstimates(estimate) {
    validateCorrelationMatrixEstimate(estimate);
    const result = [];
    for (let i = 0; i < estimate.signals.length; i++)
        for (let j = i + 1; j < estimate.signals.length; j++) {
            const correlation = estimate.matrix[i][j];
            const rawCorrelation = Math.max(-1, Math.min(1, correlation / (1 - estimate.shrinkage)));
            result.push({ signalA: estimate.signals[i], signalB: estimate.signals[j], samples: estimate.samples, rawCorrelation, correlation: Math.max(0, correlation) });
        }
    return result;
}
export function correlationMatrixToEvidenceMaps(estimate) {
    validateCorrelationMatrixEstimate(estimate);
    const result = Object.create(null);
    for (let i = 0; i < estimate.signals.length; i++) {
        const row = Object.create(null);
        for (let j = 0; j < estimate.signals.length; j++)
            if (i !== j)
                row[estimate.signals[j]] = estimate.matrix[i][j];
        result[estimate.signals[i]] = row;
    }
    return result;
}
export function estimateCorrelationGroups(estimates, minCorrelation = 0.25) {
    if (!Number.isFinite(minCorrelation) || minCorrelation < 0 || minCorrelation > 1)
        throw new RangeError("minCorrelation must be in [0, 1]");
    const pairMap = new Map(), signalNames = new Set();
    for (const estimate of estimates) {
        if (!estimate.signalA || !estimate.signalB || estimate.signalA === estimate.signalB)
            throw new Error("Correlation estimates require two distinct non-empty signal names");
        if (!Number.isInteger(estimate.samples) || estimate.samples < 3)
            throw new RangeError("Correlation estimate sample counts must be integers of at least 3");
        if (!Number.isFinite(estimate.rawCorrelation) || estimate.rawCorrelation < -1 || estimate.rawCorrelation > 1 || !Number.isFinite(estimate.correlation) || estimate.correlation < 0 || estimate.correlation > 1)
            throw new RangeError("Invalid pairwise correlation estimate");
        const pairKey = [estimate.signalA, estimate.signalB].sort().join("\u0000");
        if (pairMap.has(pairKey))
            throw new Error("Duplicate pairwise correlation estimate: " + pairKey);
        pairMap.set(pairKey, estimate);
        signalNames.add(estimate.signalA);
        signalNames.add(estimate.signalB);
    }
    let clusters = [...signalNames].sort().map((name) => [name]);
    while (true) {
        let bestI = -1, bestJ = -1, bestStrength = -1, bestKey = "";
        for (let i = 0; i < clusters.length; i++)
            for (let j = i + 1; j < clusters.length; j++) {
                let complete = true, strength = 1;
                for (const left of clusters[i])
                    for (const right of clusters[j]) {
                        const pair = pairMap.get([left, right].sort().join("\u0000"));
                        if (!pair) {
                            complete = false;
                            break;
                        }
                        strength = Math.min(strength, pair.correlation);
                    }
                if (!complete || strength < minCorrelation)
                    continue;
                const key = JSON.stringify([...clusters[i], ...clusters[j]].sort());
                if (strength > bestStrength || (strength === bestStrength && (!bestKey || key < bestKey))) {
                    bestI = i;
                    bestJ = j;
                    bestStrength = strength;
                    bestKey = key;
                }
            }
        if (bestI < 0)
            break;
        clusters[bestI] = [...clusters[bestI], ...clusters[bestJ]].sort();
        clusters.splice(bestJ, 1);
    }
    const groups = [];
    for (const members of clusters) {
        if (members.length < 2)
            continue;
        const pairs = [];
        for (let i = 0; i < members.length; i++)
            for (let j = i + 1; j < members.length; j++)
                pairs.push(pairMap.get([members[i], members[j]].join("\u0000")));
        const correlation = pairs.reduce((sum, pair) => sum + pair.correlation, 0) / pairs.length;
        groups.push({ id: "corr:" + JSON.stringify(members), signals: members, correlation, pairs });
    }
    return groups;
}
function provenanceKey(sources) {
    return JSON.stringify([...new Set(sources)].sort());
}
export function scoreCandidates(candidates) {
    const candidateNames = new Set();
    const scored = candidates.map((candidate) => {
        if (candidateNames.has(candidate.candidate))
            throw new Error(`Duplicate candidate identifier: ${candidate.candidate}`);
        candidateNames.add(candidate.candidate);
        const seenIds = new Set();
        const seenProvenanceSets = new Set();
        const groupedEvidence = new Map();
        const selectedEvidenceIds = new Set(), evidenceOrder = [];
        let score = candidate.prior ?? 0;
        if (!Number.isFinite(score))
            throw new RangeError(`Invalid prior for candidate ${candidate.candidate}`);
        if (candidate.allowed === false)
            return { candidate: candidate.candidate, score: Number.NEGATIVE_INFINITY, evidenceIds: [] };
        for (const item of candidate.evidence) {
            if (!item.id)
                throw new Error("Evidence IDs must be non-empty");
            const reliability = item.reliability ?? 1;
            if (!Number.isFinite(item.weight) || !Number.isFinite(item.value) || !Number.isFinite(reliability) || reliability < 0 || reliability > 1) {
                throw new RangeError(`Invalid evidence values for ${item.id}`);
            }
            if (item.correlationGroup !== undefined && !item.correlationGroup.trim()) {
                throw new Error(`Correlation groups must be non-empty for ${item.id}`);
            }
            const correlation = item.correlation ?? 1;
            if (!Number.isFinite(correlation) || correlation < 0 || correlation > 1)
                throw new RangeError(`Invalid correlation for ${item.id}; expected a value in [0, 1]`);
            if (item.correlation !== undefined && !item.correlationGroup)
                throw new Error(`Correlation coefficient for ${item.id} requires a correlation group`);
            if (item.correlations !== undefined && !item.correlationGroup)
                throw new Error(`Pairwise correlations for ${item.id} require a correlation group`);
            for (const [otherId, value] of Object.entries(item.correlations ?? {})) {
                if (!otherId || otherId === item.id)
                    throw new Error(`Invalid pairwise correlation target for ${item.id}`);
                if (!Number.isFinite(value) || value < -1 || value > 1)
                    throw new RangeError(`Invalid pairwise correlation for ${item.id} and ${otherId}; expected a value in [-1, 1]`);
            }
            const sources = [...new Set(item.provenance ?? [])];
            const sourceSet = sources.length ? provenanceKey(sources) : undefined;
            if (seenIds.has(item.id))
                continue;
            if (sourceSet && seenProvenanceSets.has(sourceSet))
                continue;
            const contribution = item.weight * item.value * reliability;
            if (item.correlationGroup) {
                const group = groupedEvidence.get(item.correlationGroup);
                if (group && Math.abs(group.correlation - correlation) > 1e-12)
                    throw new Error(`Conflicting correlation coefficients in group ${item.correlationGroup}`);
                const entry = group ?? { items: [], correlation };
                entry.items.push(item.correlations === undefined ? { id: item.id, contribution } : { id: item.id, contribution, correlations: item.correlations });
                groupedEvidence.set(item.correlationGroup, entry);
            }
            else {
                score += contribution;
                selectedEvidenceIds.add(item.id);
            }
            if (!Number.isFinite(score))
                throw new RangeError(`Candidate score overflow for ${candidate.candidate}`);
            evidenceOrder.push(item.id);
            seenIds.add(item.id);
            if (sourceSet)
                seenProvenanceSets.add(sourceSet);
        }
        const acceptedIds = new Set(candidate.evidence.map((item) => item.id));
        for (const [groupName, group] of groupedEvidence) {
            for (const item of group.items)
                for (const otherId of Object.keys(item.correlations ?? {})) {
                    if (!acceptedIds.has(otherId))
                        throw new Error(`Unknown evidence correlation target ${otherId} in group ${groupName}`);
                }
        }
        for (const group of groupedEvidence.values()) {
            const count = group.items.length;
            const sum = group.items.reduce((total, item) => total + item.contribution, 0);
            let pairwiseSum = 0, fullyCorrelated = true;
            for (let i = 0; i < count; i++)
                for (let j = i + 1; j < count; j++) {
                    const left = group.items[i], right = group.items[j];
                    const forward = left.correlations?.[right.id], reverse = right.correlations?.[left.id];
                    if (forward !== undefined && reverse !== undefined && Math.abs(forward - reverse) > 1e-8)
                        throw new Error(`Asymmetric pairwise correlation for ${left.id} and ${right.id}`);
                    const correlation = forward ?? reverse ?? group.correlation;
                    if (!Number.isFinite(correlation) || correlation < -1 || correlation > 1)
                        throw new RangeError(`Invalid pairwise correlation for ${left.id} and ${right.id}`);
                    pairwiseSum += Math.max(0, correlation);
                    if (Math.abs(correlation - 1) > 1e-12)
                        fullyCorrelated = false;
                }
            const denominator = Math.max(1, 1 + 2 * pairwiseSum / count);
            score += fullyCorrelated ? group.items[0].contribution : sum / denominator;
            if (fullyCorrelated)
                selectedEvidenceIds.add(group.items[0].id);
            else
                for (const item of group.items)
                    selectedEvidenceIds.add(item.id);
        }
        if (!Number.isFinite(score))
            throw new RangeError(`Candidate score overflow for ${candidate.candidate}`);
        const evidenceIds = evidenceOrder.filter((id) => selectedEvidenceIds.has(id));
        return { candidate: candidate.candidate, score, evidenceIds };
    });
    const finite = scored.filter((item) => Number.isFinite(item.score));
    if (finite.length === 0)
        return scored.map((item) => ({ ...item, probability: 0 }));
    const max = Math.max(...finite.map((item) => item.score));
    const exps = finite.map((item) => Math.exp(item.score - max));
    const total = exps.reduce((a, b) => a + b, 0);
    const probabilities = new Map(finite.map((item, index) => [item.candidate, exps[index] / total]));
    return scored.map((item) => ({ ...item, probability: probabilities.get(item.candidate) ?? 0 }));
}
//# sourceMappingURL=weighted.js.map