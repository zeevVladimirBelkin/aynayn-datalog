import test from "node:test";
import assert from "node:assert/strict";
import { scoreCandidates } from "../dist/weighted.js";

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

test("rejects empty correlation group identifiers", () => {
  assert.throws(() => scoreCandidates([{
    candidate: "x",
    evidence: [{ id: "e", feature: "f", weight: 1, value: 1, correlationGroup: " " }]
  }]), /Correlation groups must be non-empty/);
});
