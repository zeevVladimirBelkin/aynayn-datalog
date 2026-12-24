import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "../dist/parser.js";
import { FixpointEngine } from "../dist/fixpoint.js";

const atom = (value) => ({ kind: "atom", value });

test("incrementally inserts facts and derives only the newly reachable tuples", () => {
  const engine = new FixpointEngine(parse(`
    edge(a, b).
    reach(X, Y) :- edge(X, Y).
    reach(X, Y) :- edge(X, Z), reach(Z, Y).
  `));
  assert.equal(engine.query("reach(a, c)").length, 0);
  const update = engine.applyChanges({ insert: [{ predicate: "edge", args: [atom("b"), atom("c")] }] });
  assert.deepEqual(update, { inserted: 1, retracted: 0, recomputed: "incremental" });
  assert.equal(engine.query("reach(a, c)").length, 1);
});

test("retracts base facts and rebuilds affected derived relations and provenance", () => {
  const engine = new FixpointEngine(parse(`
    edge(a, b). edge(b, c).
    reach(X, Y) :- edge(X, Y).
    reach(X, Y) :- edge(X, Z), reach(Z, Y).
  `));
  assert.equal(engine.query("reach(a, c)").length, 1);
  const update = engine.applyChanges({ delete: [{ predicate: "edge", args: [atom("a"), atom("b")] }] });
  assert.deepEqual(update, { inserted: 0, retracted: 1, recomputed: "full" });
  assert.equal(engine.query("reach(a, c)").length, 0);
  assert.equal(engine.queryWithProvenance("reach(a, c)").length, 0);
});

test("rejects non-ground inserted facts without adding them", () => {
  const engine = new FixpointEngine(parse("base(a)."));
  assert.throws(() => engine.applyChanges({ insert: [{ predicate: "base", args: [{ kind: "variable", name: "X" }] }] }), /ground arguments/);
  assert.equal(engine.query("base(X)").length, 1);
});

test("validates a batch before mutating the engine", () => {
  const engine = new FixpointEngine(parse("base(a)."));
  assert.throws(() => engine.applyChanges({
    insert: [
      { predicate: "base", args: [atom("b")] },
      { predicate: "base", args: [{ kind: "variable", name: "X" }] }
    ]
  }), /ground arguments/);
  assert.deepEqual(engine.query("base(X)").map((item) => item.bindings.X.value), ["a"]);
});