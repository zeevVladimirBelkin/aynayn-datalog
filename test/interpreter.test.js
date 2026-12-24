import test from "node:test";
import assert from "node:assert/strict";
import { run } from "../dist/interpreter.js";

test("evaluates facts and recursive transitive closure", () => {
  const program = `
    parent(a, b). parent(b, c). parent(c, d).
    ancestor(X, Y) :- parent(X, Y).
    ancestor(X, Y) :- parent(X, Z), ancestor(Z, Y).
  `;
  const results = run(program, "ancestor(a, Y)");
  assert.deepEqual(results.map((x) => x.bindings.Y.value), ["b", "c", "d"]);
});

test("returns relation tuples once even when multiple proofs derive them", () => {
  const program = `
    edge(a, b). edge(a, c). edge(b, d). edge(c, d).
    reach(X, Y) :- edge(X, Y).
    reach(X, Y) :- edge(X, Z), reach(Z, Y).
  `;
  assert.deepEqual(run(program, "reach(a, Y)").map((x) => x.bindings.Y.value), ["b", "c", "d"]);
});

test("supports arithmetic, comparisons, and safe negation", () => {
  const program = `
    value(2). value(5). blocked(5).
    accepted(X) :- value(X), X > 2, not blocked(X).
    unblocked(X) :- value(X), not blocked(X).
    doubled(X, Y) :- value(X), Y is X * 2.
  `;
  assert.deepEqual(run(program, "accepted(X)"), []);
  assert.deepEqual(run(program, "unblocked(X)").map((x) => x.bindings.X.value), [2]);
  assert.deepEqual(run(program, "doubled(2, Y)").map((x) => x.bindings.Y.value), [4]);
});

test("rejects unsafe negation", () => {
  assert.throws(() => run("item(a).", "not item(X)"), /Negation requires all variables to be ground/);
});
