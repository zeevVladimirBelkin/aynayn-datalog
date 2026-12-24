import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "../dist/parser.js";
import { FixpointEngine } from "../dist/fixpoint.js";

const atom = (value) => ({ kind: "atom", value });

test("recomputes semi-naive closure after inserting facts", () => {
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
  assert.deepEqual(update, { inserted: 0, retracted: 1, recomputed: "incremental" });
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
});test("re-evaluates stratified negation after inserting a blocking fact", () => {
  const engine = new FixpointEngine(parse(`
    person(a). person(b).
    blocked(b).
    eligible(X) :- person(X), not blocked(X).
  `));
  assert.deepEqual(engine.query("eligible(X)").map((item) => item.bindings.X.value), ["a"]);
  const update = engine.applyChanges({ insert: [{ predicate: "blocked", args: [atom("a")] }] });
  assert.equal(update.recomputed, "tuple-directed");
  assert.deepEqual(engine.query("eligible(X)"), []);
});

test("validates parameterized predicate types on external fact updates", () => {
  const engine = new FixpointEngine(parse(`
    :- predicate_type(words, [list(string)]).
    words(["alpha"]).
  `));
  assert.throws(() => engine.applyChanges({
    insert: [{ predicate: "words", args: [{ kind: "list", items: [{ kind: "string", value: "beta" }, { kind: "number", value: 42 }] }] }]
  }), /incompatible types: (string and integer|integer and string)/i);
  assert.deepEqual(engine.query("words(X)").map((item) => item.bindings.X.items[0].value), ["alpha"]);
});

test("incrementally joins simultaneous deltas from two extensional relations", () => {
  const engine = new FixpointEngine(parse(`
    left(a). right(x).
    joined(X, Y) :- left(X), right(Y).
  `));
  assert.deepEqual(engine.query("joined(X, Y)").map((item) => [item.bindings.X.value, item.bindings.Y.value]), [["a", "x"]]);
  const update = engine.applyChanges({
    insert: [
      { predicate: "left", args: [atom("b")] },
      { predicate: "right", args: [atom("y")] }
    ]
  });
  assert.equal(update.recomputed, "incremental");
  const pairs = engine.query("joined(X, Y)").map((item) => [item.bindings.X.value, item.bindings.Y.value]).sort();
  assert.deepEqual(pairs, [["a", "x"], ["a", "y"], ["b", "x"], ["b", "y"]]);
});

test("incrementally propagates new base edges through an existing recursive closure", () => {
  const engine = new FixpointEngine(parse(`
    edge(a, b). edge(b, c).
    reach(X, Y) :- edge(X, Y).
    reach(X, Y) :- edge(X, Z), reach(Z, Y).
  `));
  assert.equal(engine.query("reach(a, d)").length, 0);
  const update = engine.applyChanges({ insert: [{ predicate: "edge", args: [atom("c"), atom("d")] }] });
  assert.equal(update.recomputed, "incremental");
  assert.equal(engine.query("reach(a, d)").length, 1);
});

test("incrementally retracts proof supports while preserving alternative derivations", () => {
  const engine = new FixpointEngine(parse(`
    edge(a, b). edge(b, d). edge(a, c). edge(c, d).
    reach(X, Y) :- edge(X, Y).
    reach(X, Y) :- edge(X, Z), reach(Z, Y).
  `));
  assert.equal(engine.queryWithProvenance("reach(a, d)").length, 2);
  const first = engine.applyChanges({ delete: [{ predicate: "edge", args: [atom("a"), atom("b")] }] });
  assert.equal(first.recomputed, "incremental");
  assert.equal(engine.query("reach(a, d)").length, 1);
  assert.equal(engine.queryWithProvenance("reach(a, d)").length, 1);
  const second = engine.applyChanges({ delete: [{ predicate: "edge", args: [atom("a"), atom("c")] }] });
  assert.equal(second.recomputed, "incremental");
  assert.equal(engine.query("reach(a, d)").length, 0);
});

test("removes deleted tuples from positional indexes", () => {
  const engine = new FixpointEngine(parse("edge(a, b). edge(a, c)."));
  assert.equal(engine.query("edge(a, b)").length, 1);
  engine.applyChanges({ delete: [{ predicate: "edge", args: [atom("a"), atom("b")] }] });
  assert.equal(engine.query("edge(a, b)").length, 0);
  assert.equal(engine.query("edge(a, c)").length, 1);
});
test("wakes only rules depending on a deleted ground absence", () => {
  const engine = new FixpointEngine(parse("person(a). person(b). blocked(b). hidden(b). eligible(X) :- person(X), not blocked(X). visible(X) :- eligible(X), not hidden(X). unrelated(X) :- person(X), not hidden(X)."));
  assert.deepEqual(engine.query("visible(X)").map((item) => item.bindings.X.value), ["a"]);
  assert.deepEqual(engine.query("unrelated(X)").map((item) => item.bindings.X.value), ["a"]);
  const inserted = engine.applyChanges({ insert: [{ predicate: "blocked", args: [atom("a")] }] });
  assert.equal(inserted.recomputed, "tuple-directed");
  assert.deepEqual(engine.query("visible(X)"), []);
  assert.deepEqual(engine.query("unrelated(X)").map((item) => item.bindings.X.value), ["a"]);
  const deleted = engine.applyChanges({ delete: [{ predicate: "blocked", args: [atom("a")] }] });
  assert.equal(deleted.recomputed, "tuple-directed");
  assert.deepEqual(engine.query("visible(X)").map((item) => item.bindings.X.value), ["a"]);
  assert.equal(engine.lastEvaluationStats.ruleVariants, 1);
});
test("invalidates only proofs watching an inserted ground negated tuple", () => {
  const engine = new FixpointEngine(parse("person(a). person(b). blocked(b). approved(a). eligible(X) :- person(X), not blocked(X). visible(X) :- eligible(X). eligible(a) :- approved(a)."));
  assert.deepEqual(engine.query("visible(X)").map((item) => item.bindings.X.value), ["a"]);
  const update = engine.applyChanges({ insert: [{ predicate: "blocked", args: [atom("a")] }] });
  assert.equal(update.recomputed, "tuple-directed");
  assert.deepEqual(engine.query("visible(X)").map((item) => item.bindings.X.value), ["a"]);
  const supports = engine.queryWithProvenance("eligible(a)");
  assert.ok(supports.some((item) => item.provenance.some((source) => source.startsWith("input:approved/1:"))));
  assert.ok(supports.every((item) => !item.provenance.some((source) => source.includes("absence:"))));
  const deleted = engine.applyChanges({ delete: [{ predicate: "blocked", args: [atom("a")] }] });
  assert.equal(deleted.recomputed, "tuple-directed");
  const restoredSupports = engine.queryWithProvenance("eligible(a)");
  assert.ok(restoredSupports.some((item) => item.provenance.some((source) => source.includes("absence:"))));
  assert.ok(restoredSupports.some((item) => item.provenance.some((source) => source.startsWith("input:approved/1:"))));
});


test("does not wake an absence rule for a fact deleted and reinserted in the same batch", () => {
  const engine = new FixpointEngine(parse("person(a). blocked(a). eligible(X) :- person(X), not blocked(X)."));
  assert.deepEqual(engine.query("eligible(X)"), []);
  const update = engine.applyChanges({ delete: [{ predicate: "blocked", args: [atom("a")] }], insert: [{ predicate: "blocked", args: [atom("a")] }] });
  assert.equal(update.recomputed, "tuple-directed");
  assert.deepEqual(engine.query("eligible(X)"), []);
});

test("invalidates absence watchers when an inserted fact is derived indirectly", () => {
  const engine = new FixpointEngine(parse("person(a). trigger(a). blocked(X) :- trigger(X). eligible(X) :- person(X), not blocked(X)."));
  assert.deepEqual(engine.query("eligible(X)"), []);
  const inserted = engine.applyChanges({ delete: [{ predicate: "trigger", args: [atom("a")] }] });
  assert.equal(inserted.recomputed, "tuple-directed");
  assert.deepEqual(engine.query("eligible(X)").map((item) => item.bindings.X.value), ["a"]);
  const added = engine.applyChanges({ insert: [{ predicate: "trigger", args: [atom("a")] }] });
  assert.equal(added.recomputed, "tuple-directed");
  assert.deepEqual(engine.query("eligible(X)"), []);
});
test("waits until the last proof of a blocking tuple is removed", () => {
  const engine = new FixpointEngine(parse("person(a). blocked(a). source(a). blocked(X) :- source(X). eligible(X) :- person(X), not blocked(X)."));
  assert.deepEqual(engine.query("eligible(X)"), []);
  const first = engine.applyChanges({ delete: [{ predicate: "source", args: [atom("a")] }] });
  assert.equal(first.recomputed, "tuple-directed");
  assert.deepEqual(engine.query("eligible(X)"), []);
  const second = engine.applyChanges({ delete: [{ predicate: "blocked", args: [atom("a")] }] });
  assert.equal(second.recomputed, "tuple-directed");
  assert.deepEqual(engine.query("eligible(X)").map((item) => item.bindings.X.value), ["a"]);
});
