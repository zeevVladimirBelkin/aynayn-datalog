import test from "node:test";
import assert from "node:assert/strict";
import { evaluateFixpoint } from "../dist/fixpoint.js";

test("computes recursive transitive closure to a fixpoint despite cycles", () => {
  const source = `
    edge(a, b). edge(b, a). edge(b, c). edge(c, d).
    reach(X, Y) :- edge(X, Y).
    reach(X, Y) :- edge(X, Z), reach(Z, Y).
  `;
  const engine = evaluateFixpoint(source);
  assert.deepEqual(engine.query("reach(a, Y)").map((x) => x.bindings.Y.value).sort(), ["a", "b", "c", "d"]);
});

test("evaluates stratified negation after lower strata reach their fixpoint", () => {
  const source = `
    person(a). person(b). blocked(b).
    eligible(X) :- person(X), not blocked(X).
  `;
  assert.deepEqual(evaluateFixpoint(source).query("eligible(X)").map((x) => x.bindings.X.value), ["a"]);
});

test("rejects negative recursion cycles", () => {
  assert.throws(() => evaluateFixpoint("p(a) :- not p(a).").evaluate(), /not stratifiable/);
});
