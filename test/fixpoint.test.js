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

test("getRelation materializes only the requested relation and matches evaluate", async () => {
  const { FixpointEngine } = await import("../dist/fixpoint.js");
  const { parse } = await import("../dist/parser.js");
  const engine = new FixpointEngine(parse("edge(a,b). edge(b,c). reach(X,Y) :- edge(X,Y). reach(X,Y) :- edge(X,Z), reach(Z,Y)."));
  const selected = engine.getRelation("reach", 2);
  assert.deepEqual(selected, engine.evaluate().get("reach/2"));
  assert.equal(engine.getRelation("missing", 1).length, 0);
});
