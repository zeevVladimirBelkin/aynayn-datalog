import test from "node:test";
import assert from "node:assert/strict";
import { evaluateFixpoint } from "../dist/fixpoint.js";

test("uses position indexes to answer bound lookups and plans the most selective join first", () => {
  const source = `
    common(a). common(b). common(c). common(d).
    rare(c).
    selected(X) :- common(X), rare(X).
  `;
  const engine = evaluateFixpoint(source);
  assert.deepEqual(engine.query("common(c)").length, 1);
  assert.deepEqual(engine.explainQueryPlan("common(X), rare(X)"), ["rare/1", "common/1"]);
  assert.deepEqual(engine.query("selected(X)").map((item) => item.bindings.X.value), ["c"]);
});

test("preserves results when join order changes across multiple bound columns", () => {
  const source = `
    relation(a, 1). relation(a, 2). relation(b, 3).
    filter(2). filter(3).
    result(X, Y) :- relation(X, Y), filter(Y).
  `;
  const engine = evaluateFixpoint(source);
  assert.deepEqual(engine.query("result(X, Y)").map((item) => [item.bindings.X.value, item.bindings.Y.value]), [["a", 2], ["b", 3]]);
});
