import test from "node:test";
import assert from "node:assert/strict";
import { evaluateFixpoint } from "../dist/fixpoint.js";

test("derives weighted evidence relations and ranks candidate outputs", () => {
  const source = `
    candidate(pal_e). candidate(pal_a).
    raw_vowel(e, 0.95). raw_vowel(a, 0.25).
    evidence(pal_e, source_e, input_vowel, 1.0, 1.0, 0.95, [mark_1]).
    evidence(pal_a, source_a, input_vowel, 1.0, 1.0, 0.25, [mark_1]).
    evidence(pal_e, morph_e, morphology, 0.8, 1.0, 0.9, [analysis_7]).
    prior(pal_e, 0.0). prior(pal_a, 0.0).
    allowed(pal_e, true). allowed(pal_a, true).
  `;
  const result = evaluateFixpoint(source).rankCandidates({
    candidates: "candidate/1", evidence: "evidence/7", prior: "prior/2", allowed: "allowed/2"
  });
  assert.equal(result.length, 2);
  assert.equal(result[0].term.value, "pal_e");
  assert.ok(result[0].probability > result[1].probability);
  assert.equal(result[0].evidenceIds.length, 2);
  assert.ok(Math.abs(result.reduce((sum, item) => sum + item.probability, 0) - 1) < 1e-12);
});

test("weighted query applies hard constraints independently of evidence strength", () => {
  const source = `
    candidate(keep). candidate(remove).
    evidence(keep, e1, weak, 1, 0.1, 1, []).
    evidence(remove, e2, strong, 100, 1, 1, []).
    allowed(keep, true). allowed(remove, false).
  `;
  const [keep, remove] = evaluateFixpoint(source).rankCandidates({
    candidates: "candidate/1", evidence: "evidence/7", allowed: "allowed/2"
  });
  assert.equal(keep.probability, 1);
  assert.equal(remove.probability, 0);
  assert.equal(remove.score, Number.NEGATIVE_INFINITY);
});

test("rejects malformed evidence relation tuples and unknown candidate references", () => {
  assert.throws(() => evaluateFixpoint("candidate(a). evidence(a, id).").rankCandidates({
    candidates: "candidate/1", evidence: "evidence/2"
  }), /arity 7, 8, 9 or 10/);
  assert.throws(() => evaluateFixpoint("candidate(a). evidence(b, id, f, 1, 1, 1, []).").rankCandidates({
    candidates: "candidate/1", evidence: "evidence/7"
  }), /unknown candidate/);
});

test("counts alternative derivations of one evidence tuple only once", () => {
  const source = `
    candidate(c).
    origin(first). origin(second).
    evidence(c, shared_signal, vowel_quality, 1, 1, 1, [source_mark]) :- origin(first).
    evidence(c, shared_signal, vowel_quality, 1, 1, 1, [source_mark]) :- origin(second).
  `;
  const [result] = evaluateFixpoint(source).rankCandidates({
    candidates: "candidate/1", evidence: "evidence/7"
  });
  assert.equal(result.score, 1);
  assert.deepEqual(result.evidenceIds, ["shared_signal"]);
});

test("accepts partial correlation coefficients in evidence/9", () => {
  const engine = evaluateFixpoint("candidate(a). evidence(a, first, model, 2, 1, 1, [], ensemble, 0.5). evidence(a, second, model, 3, 1, 1, [], ensemble, 0.5).");
  const [result] = engine.rankCandidates({ candidates: "candidate/1", evidence: "evidence/9" });
  assert.ok(Math.abs(result.score - (5 / 1.5)) < 1e-12);
});

test("accepts explicit correlation groups in evidence/8", () => {
  const source = `
    candidate(c).
    evidence(c, model_a, vowel_quality, 2, 1, 1, [source_a], same_model_family).
    evidence(c, model_b, morphology, 3, 1, 1, [source_b], same_model_family).
    evidence(c, lexicon, lexical, 4, 1, 1, [source_c], lexicon_family).
  `;
  const [result] = evaluateFixpoint(source).rankCandidates({
    candidates: "candidate/1", evidence: "evidence/8"
  });
  assert.equal(result.score, 6);
  assert.deepEqual(result.evidenceIds, ["model_a", "lexicon"]);
});
test("accepts pairwise multivariate correlations in evidence/10", () => {
  const source = `
    candidate(c).
    evidence(c, a, feature_a, 1, 1, 1, [], ensemble, 1, [correlation(b, 0.9), correlation(c, -0.5)]).
    evidence(c, b, feature_b, 1, 1, 1, [], ensemble, 1, [correlation(a, 0.9), correlation(c, 0.1)]).
    evidence(c, c, feature_c, 1, 1, 1, [], ensemble, 1, [correlation(a, -0.5), correlation(b, 0.1)]).
  `;
  const [result] = evaluateFixpoint(source).rankCandidates({ candidates: "candidate/1", evidence: "evidence/10" });
  assert.ok(Math.abs(result.score - 1.8) < 1e-12);
  assert.deepEqual(result.evidenceIds, ["a", "b", "c"]);
});

test("rejects malformed pairwise correlation entries in evidence/10", () => {
  const source = "candidate(c). evidence(c, a, f, 1, 1, 1, [], ensemble, 1, [pair(b, 0.5)]).";
  assert.throws(() => evaluateFixpoint(source).rankCandidates({ candidates: "candidate/1", evidence: "evidence/10" }), /correlation\(EvidenceId, Coefficient\)/i);
});
