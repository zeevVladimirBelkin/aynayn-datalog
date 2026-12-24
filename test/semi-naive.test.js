import test from "node:test";
import assert from "node:assert/strict";
import { evaluateFixpoint } from "../dist/fixpoint.js";
import { run } from "../dist/interpreter.js";

function values(results, variable) {
  return [...new Set(results.map((item) => item.bindings[variable].value))].sort();
}

test("semi-naive recursive closure matches the reference interpreter", () => {
  const source = `
    edge(a, b). edge(b, c). edge(c, d). edge(d, e).
    reach(X, Y) :- edge(X, Y).
    reach(X, Y) :- edge(X, Z), reach(Z, Y).
  `;
  const engine = evaluateFixpoint(source);
  const expected = values(run(source, "reach(a, Y)", { maxDepth: 256 }), "Y");
  const actual = values(engine.query("reach(a, Y)"), "Y");
  assert.deepEqual(actual, expected);
  assert.deepEqual(actual, ["b", "c", "d", "e"]);
});

test("keeps extensional relations fully available in every delta round", () => {
  const source = `
    edge(a, b). edge(b, c). edge(c, d). edge(d, e).
    reach(X, Y) :- edge(X, Y).
    reach(X, Y) :- edge(X, Z), reach(Z, Y).
  `;
  const engine = evaluateFixpoint(source);
  assert.deepEqual(values(engine.query("reach(a, Y)"), "Y"), ["b", "c", "d", "e"]);
  assert.ok(engine.lastEvaluationStats.iterations >= 3);
});

test("handles mutual recursion and stratified negation with semi-naive deltas", () => {
  const source = `
    seed(a). seed(b). seed(c). blocked(c).
    left(X) :- seed(X), not blocked(X).
    right(X) :- left(X).
    left(X) :- right(X).
  `;
  const engine = evaluateFixpoint(source);
  assert.deepEqual(values(engine.query("left(X)"), "X"), ["a", "b"]);
  assert.deepEqual(values(engine.query("right(X)"), "X"), ["a", "b"]);
});

test("uses delta relations to avoid rescanning the full recursive relation each round", () => {
  const edges = Array.from({ length: 24 }, (_, i) => `edge(n${i}, n${i + 1}).`).join("\n");
  const source = `
    ${edges}
    reach(X, Y) :- edge(X, Y).
    reach(X, Y) :- edge(X, Z), reach(Z, Y).
  `;
  const engine = evaluateFixpoint(source);
  engine.query("reach(n0, Y)");
  const stats = engine.lastEvaluationStats;
  assert.ok(stats.iterations >= 20);
  assert.ok(stats.ruleVariants >= stats.iterations);
  assert.ok(stats.candidateFactsExamined > 0);
  assert.ok(stats.candidateFactsExamined < 1500, JSON.stringify(stats));
});

test("caches a completed fixpoint until the program facts change", () => {
  const engine = evaluateFixpoint(`
    edge(a, b). edge(b, c).
    reach(X, Y) :- edge(X, Y).
    reach(X, Y) :- edge(X, Z), reach(Z, Y).
  `);
  engine.evaluate();
  const first = engine.lastEvaluationStats;
  engine.evaluate();
  assert.deepEqual(engine.lastEvaluationStats, first);
});
test("generates all combinations when a rule has multiple recursive body relations", () => {
  const source = `
    edge(a, b). edge(b, c). edge(c, d).
    reach(X, Y) :- edge(X, Y).
    reach(X, Y) :- edge(X, Z), reach(Z, Y).
    compose(X, Z) :- reach(X, Y), reach(Y, Z).
  `;
  const engine = evaluateFixpoint(source);
  const pairs = engine.query("compose(X, Z)").map((item) => [item.bindings.X.value, item.bindings.Z.value]);
  assert.ok(pairs.some(([x, z]) => x === "a" && z === "c"));
  assert.ok(pairs.some(([x, z]) => x === "a" && z === "d"));
  assert.ok(pairs.some(([x, z]) => x === "b" && z === "d"));
});
