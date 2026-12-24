import test from "node:test";
import assert from "node:assert/strict";
import { scoreCandidates } from "../dist/weighted.js";

test("adds independent log-linear evidence and applies softmax", () => {
  const scores = scoreCandidates([
    { candidate: "e", evidence: [{ id: "morph", feature: "morphology", weight: 1, value: 1, reliability: 0.9 }, { id: "position", feature: "position", weight: 1, value: 1, reliability: 0.9 }] },
    { candidate: "a", evidence: [{ id: "source", feature: "source-vowel", weight: 1, value: 1, reliability: 0.2 }] }
  ]);
  assert.ok(scores[0].probability > scores[1].probability);
  assert.ok(Math.abs(scores.reduce((sum, item) => sum + item.probability, 0) - 1) < 1e-12);
});

test("produces the expected 90/10 probabilities for a log-score difference of ln(9)", () => {
  const [favored, other] = scoreCandidates([
    { candidate: "e", prior: Math.log(9), evidence: [] },
    { candidate: "a", prior: 0, evidence: [] }
  ]);
  assert.ok(Math.abs(favored.probability - 0.9) < 1e-12);
  assert.ok(Math.abs(other.probability - 0.1) < 1e-12);
});

test("deduplicates evidence IDs and correlated provenance and respects hard constraints", () => {
  const [a, b] = scoreCandidates([
    { candidate: "a", evidence: [
      { id: "first", feature: "x", weight: 2, value: 1, provenance: ["input-vowel-1"] },
      { id: "same-source", feature: "y", weight: 5, value: 1, provenance: ["input-vowel-1"] },
      { id: "same-id", feature: "z", weight: 7, value: 1 },
      { id: "same-id", feature: "z", weight: 7, value: 1 }
    ] },
    { candidate: "b", allowed: false, evidence: [{ id: "strong", feature: "x", weight: 1000, value: 1 }] }
  ]);
  assert.equal(a.score, 9);
  assert.deepEqual(a.evidenceIds, ["first", "same-id"]);
  assert.equal(b.probability, 0);
});

test("rejects duplicate candidate identifiers and invalid priors", () => {
  assert.throws(() => scoreCandidates([{candidate:"x",evidence:[]},{candidate:"x",evidence:[]}]), /Duplicate candidate/);
  assert.throws(() => scoreCandidates([{candidate:"x",prior:Number.NaN,evidence:[] }]), /Invalid prior/);
});
