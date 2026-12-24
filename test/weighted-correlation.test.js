import test from "node:test";
import assert from "node:assert/strict";
import { scoreCandidates, estimatePairwiseCorrelations, estimateCorrelationGroups, estimateCorrelationMatrix, correlationMatrixToPairwiseEstimates, correlationMatrixToEvidenceMaps } from "../dist/weighted.js";

test("retains independent evidence with partially overlapping provenance", () => {
  const [result] = scoreCandidates([{
    candidate: "dialect-e",
    evidence: [
      { id: "rule-a", feature: "vowel-quality", weight: 2, value: 1, provenance: ["source-1", "rule-a"] },
      { id: "rule-b", feature: "morphology", weight: 3, value: 1, provenance: ["source-1", "rule-b"] },
      { id: "duplicate-proof", feature: "duplicate", weight: 9, value: 1, provenance: ["source-1", "rule-a"] }
    ]
  }]);
  assert.equal(result.score, 5);
  assert.deepEqual(result.evidenceIds, ["rule-a", "rule-b"]);
});

test("uses explicit correlation groups to suppress known dependent evidence", () => {
  const [result] = scoreCandidates([{
    candidate: "dialect-e",
    evidence: [
      { id: "model-a", feature: "model-a", weight: 2, value: 1, correlationGroup: "same-model-family" },
      { id: "model-b", feature: "model-b", weight: 3, value: 1, correlationGroup: "same-model-family" },
      { id: "dictionary", feature: "dictionary", weight: 4, value: 1, correlationGroup: "lexicon" }
    ]
  }]);
  assert.equal(result.score, 6);
  assert.deepEqual(result.evidenceIds, ["model-a", "dictionary"]);
});

test("applies partial correlation as a continuous discount rather than dropping a signal", () => {
  const [result] = scoreCandidates([{
    candidate: "dialect-e",
    evidence: [
      { id: "model-a", feature: "a", weight: 2, value: 1, correlationGroup: "ensemble", correlation: 0.5 },
      { id: "model-b", feature: "b", weight: 3, value: 1, correlationGroup: "ensemble", correlation: 0.5 }
    ]
  }]);
  assert.ok(Math.abs(result.score - (5 / 1.5)) < 1e-12);
  assert.deepEqual(result.evidenceIds, ["model-a", "model-b"]);
});

test("rejects invalid correlation coefficients", () => {
  assert.throws(() => scoreCandidates([{ candidate: "x", evidence: [{ id: "e", feature: "f", weight: 1, value: 1, correlationGroup: "g", correlation: 1.2 }] }]), /correlation.*0, 1/i);
});

test("rejects empty correlation group identifiers", () => {
  assert.throws(() => scoreCandidates([{
    candidate: "x",
    evidence: [{ id: "e", feature: "f", weight: 1, value: 1, correlationGroup: " " }]
  }]), /Correlation groups must be non-empty/);
});

test("estimates shrunk pairwise correlations from held-out aligned samples", () => {
  const samples = [
    { sampleId: "1", signals: { modelA: 1, modelB: 2, independent: 4 } },
    { sampleId: "2", signals: { modelA: 2, modelB: 4, independent: 1 } },
    { sampleId: "3", signals: { modelA: 3, modelB: 6, independent: 3 } },
    { sampleId: "4", signals: { modelA: 4, modelB: 8, independent: 2 } }
  ];
  const estimates = estimatePairwiseCorrelations(samples, { minSamples: 4, shrinkage: 4 });
  const correlated = estimates.find((item) => item.signalA === "modelA" && item.signalB === "modelB");
  assert.ok(correlated);
  assert.equal(correlated.rawCorrelation, 1);
  assert.equal(correlated.correlation, 0.5);
  const groups = estimateCorrelationGroups(estimates, 0.4);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].signals, ["modelA", "modelB"]);
  assert.equal(groups[0].correlation, 0.5);
});

test("uses pairwise-complete observations and excludes constant signals", () => {
  const estimates = estimatePairwiseCorrelations([
    { sampleId: "1", signals: { a: 1, b: 2, constant: 7 } },
    { sampleId: "2", signals: { a: 2, b: 4, constant: 7 } },
    { sampleId: "3", signals: { a: 3, b: 6, constant: 7 } },
    { sampleId: "4", signals: { a: 4, b: null, constant: 7 } }
  ], { minSamples: 3, shrinkage: 0 });
  assert.equal(estimates.length, 1);
  assert.equal(estimates[0].samples, 3);
  assert.equal(estimates[0].correlation, 1);
});

test("rejects invalid correlation samples and estimator options", () => {
  assert.throws(() => estimatePairwiseCorrelations([{ sampleId: "x", signals: { a: 1 } }, { sampleId: "x", signals: { b: 2 } }]), /unique/);
  assert.throws(() => estimatePairwiseCorrelations([{ sampleId: "x", signals: { a: Infinity } }]), /finite/);
  assert.throws(() => estimatePairwiseCorrelations([], { minSamples: 2 }), /at least 3/);
  assert.throws(() => estimateCorrelationGroups([], 1.5), /in \[0, 1\]/);
});

test("does not combine a merely transitive correlation chain into one exchangeable group", () => {
  const estimates = [
    { signalA: "a", signalB: "b", samples: 8, rawCorrelation: 0.9, correlation: 0.8 },
    { signalA: "b", signalB: "c", samples: 8, rawCorrelation: 0.9, correlation: 0.8 },
    { signalA: "a", signalB: "c", samples: 8, rawCorrelation: 0.1, correlation: 0.1 }
  ];
  const groups = estimateCorrelationGroups(estimates, 0.7);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].signals, ["a", "b"]);
  assert.equal(groups[0].correlation, 0.8);
  assert.throws(() => estimateCorrelationGroups([estimates[0], estimates[0]]), /duplicate pairwise/i);
});

test("estimates a positive-semidefinite multivariate correlation matrix with listwise missing-data handling", () => {
  const x = [-3, -2, -1, 1, 2, 3];
  const z = [1, -2, 1, -1, 2, -1];
  const samples = x.map((value, index) => ({ sampleId: String(index), signals: { a: value, b: value * 2, c: z[index], constant: 7, sparse: index === 0 ? 1 : null } }));
  samples.push({ sampleId: "missing", signals: { a: 1, b: 2, c: null, constant: 7 } });
  const estimate = estimateCorrelationMatrix(samples, { minSamples: 6, shrinkage: 4 });
  assert.deepEqual(estimate.signals, ["a", "b", "c"]);
  assert.deepEqual(estimate.excludedSignals, ["constant", "sparse"]);
  assert.equal(estimate.samples, 6);
  assert.equal(estimate.excludedSamples, 1);
  assert.equal(estimate.shrinkage, 0.4);
  assert.ok(Math.abs(estimate.matrix[0][1] - 0.6) < 1e-12);
  assert.ok(Math.abs(estimate.matrix[0][2]) < 1e-12);
  assert.ok(Math.abs(estimate.matrix[1][2]) < 1e-12);
  const determinant = estimate.matrix[0][0] * (estimate.matrix[1][1] * estimate.matrix[2][2] - estimate.matrix[1][2] * estimate.matrix[2][1]) - estimate.matrix[0][1] * (estimate.matrix[1][0] * estimate.matrix[2][2] - estimate.matrix[1][2] * estimate.matrix[2][0]) + estimate.matrix[0][2] * (estimate.matrix[1][0] * estimate.matrix[2][1] - estimate.matrix[1][1] * estimate.matrix[2][0]);
  assert.ok(determinant >= -1e-12);
  const pairs = correlationMatrixToPairwiseEstimates(estimate);
  assert.equal(pairs.find((pair) => pair.signalA === "a" && pair.signalB === "b").correlation, 0.6);
  assert.equal(pairs.find((pair) => pair.signalA === "a" && pair.signalB === "b").rawCorrelation, 1);
  assert.deepEqual(estimateCorrelationGroups(pairs, 0.4).map((group) => group.signals), [["a", "b"]]);
  const maps = correlationMatrixToEvidenceMaps(estimate);
  assert.equal(maps.a.b, maps.b.a);
  assert.throws(() => correlationMatrixToEvidenceMaps({ ...estimate, matrix: [[1, 0.3, 0], [0.2, 1, 0], [0, 0, 1]] }), /symmetric/i);
  const [scored] = scoreCandidates([{ candidate: "dialect-e", evidence: estimate.signals.map((signal) => ({ id: signal, feature: signal, weight: 1, value: 1, correlationGroup: "matrix", correlations: maps[signal] })) }]);
  assert.ok(Math.abs(scored.score - (3 / 1.4)) < 1e-12);
});

test("requires enough complete observations for a multivariate estimate", () => {
  assert.throws(() => estimateCorrelationMatrix([
    { sampleId: "1", signals: { a: null, b: 2 } },
    { sampleId: "2", signals: { a: 2, b: null } },
    { sampleId: "3", signals: { a: 3, b: 4 } },
    { sampleId: "4", signals: { a: 4, b: 5 } },
    { sampleId: "5", signals: { a: 5, b: 6 } }
  ], { minSamples: 4 }), /insufficient complete-case samples/i);
});

test("scores non-uniform pairwise dependence and rejects asymmetric matrices", () => {
  const evidence = [
    { id: "a", feature: "a", weight: 1, value: 1, correlationGroup: "ensemble", correlations: { b: 0.9, c: -0.5 } },
    { id: "b", feature: "b", weight: 1, value: 1, correlationGroup: "ensemble", correlations: { a: 0.9, c: 0.1 } },
    { id: "c", feature: "c", weight: 1, value: 1, correlationGroup: "ensemble", correlations: { a: -0.5, b: 0.1 } }
  ];
  const [result] = scoreCandidates([{ candidate: "dialect-e", evidence }]);
  assert.ok(Math.abs(result.score - 1.8) < 1e-12);
  assert.deepEqual(result.evidenceIds, ["a", "b", "c"]);
  assert.throws(() => scoreCandidates([{ candidate: "bad", evidence: [
    { id: "a", feature: "a", weight: 1, value: 1, correlationGroup: "g", correlations: { b: 0.2 } },
    { id: "b", feature: "b", weight: 1, value: 1, correlationGroup: "g", correlations: { a: 0.8 } }
  ] }]), /asymmetric pairwise correlation/i);
  assert.throws(() => scoreCandidates([{ candidate: "bad", evidence: [
    { id: "a", feature: "a", weight: 1, value: 1, correlationGroup: "g", correlations: { missing: 0.2 } }
  ] }]), /unknown evidence correlation target/i);
});
test("complete-link clustering preserves the strongest pair before growing larger groups", () => {
  const estimates = [
    { signalA: "a", signalB: "b", samples: 10, rawCorrelation: 0.8, correlation: 0.8 },
    { signalA: "a", signalB: "c", samples: 10, rawCorrelation: 0.75, correlation: 0.75 },
    { signalA: "b", signalB: "c", samples: 10, rawCorrelation: 0.75, correlation: 0.75 },
    { signalA: "c", signalB: "d", samples: 10, rawCorrelation: 0.95, correlation: 0.95 },
    { signalA: "a", signalB: "d", samples: 10, rawCorrelation: 0.2, correlation: 0.2 },
    { signalA: "b", signalB: "d", samples: 10, rawCorrelation: 0.2, correlation: 0.2 }
  ];
  const groups = estimateCorrelationGroups(estimates, 0.7);
  assert.deepEqual(groups.map((group) => group.signals), [["a", "b"], ["c", "d"]]);
});
