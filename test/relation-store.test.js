import test from "node:test";
import assert from "node:assert/strict";
import { ColumnarRelationStore } from "../dist/relation-store.js";
import { TermInterner } from "../dist/term-interner.js";
import { parse } from "../dist/parser.js";
import { FixpointEngine } from "../dist/fixpoint.js";

const atom = value => ({ kind: "atom", value });
const number = value => ({ kind: "number", value });

test("columnar relation rows preserve Map-like insertion, lookup, iteration and deletion", () => {
  const store = new ColumnarRelationStore(new TermInterner(), 2);
  const reference = new Map();
  const rows = [
    [atom("a"), number(1)],
    [atom("b"), number(2)],
    [atom("c"), number(3)],
    [atom("d"), number(4)],
  ];
  rows.forEach((row, index) => { store.set("row:" + index, row); reference.set("row:" + index, row); });
  assert.equal(store.size, reference.size);
  assert.deepEqual([...store.keys()], [...reference.keys()]);
  assert.deepEqual([...store.values()], [...reference.values()]);
  assert.deepEqual([...store.entries()], [...reference.entries()]);
  assert.deepEqual(store.get("row:2"), reference.get("row:2"));
  assert.equal(store.delete("row:1"), reference.delete("row:1"));
  assert.equal(store.delete("missing"), reference.delete("missing"));
  assert.deepEqual([...store].map(([key, tuple]) => [key, [...tuple]]), [...reference].map(([key, tuple]) => [key, [...tuple]]));
  store.clear(); reference.clear();
  assert.equal(store.size, 0);
  assert.deepEqual([...store], [...reference]);
});

test("columnar row ID accessor reuses one view and reads the selected row", () => {
  const store = new ColumnarRelationStore(new TermInterner());
  store.set("first", [atom("a"), number(1)]);
  store.set("second", [atom("b"), number(2)]);
  const first = store.selectTermIds("first");
  assert.equal(first.length, 2);
  assert.equal(first.termIdAt(0), store.getTermId("first", 0));
  const second = store.selectTermIds("second");
  assert.equal(first, second);
  assert.equal(second.termIdAt(0), store.getTermId("second", 0));
  assert.notEqual(first.termIdAt(0), first.termIdAt(1));
});

test("columnar store keeps compound terms and external reference identity intact", () => {
  const interner = new TermInterner();
  const store = new ColumnarRelationStore(interner);
  const reference = Object.freeze({ kind: "reference", type: "token", id: "t1", value: { letter: "?" } });
  const tuple = [{ kind: "compound", functor: "span", args: [atom("start"), number(3)] }, reference];
  store.set("fact", tuple);
  const actual = store.get("fact");
  assert.deepEqual(actual?.[0], tuple[0]);
  assert.equal(actual?.[1], reference);
  assert.equal(interner.term(interner.intern(tuple[0])).kind, "compound");
});

test("row and columnar engines produce equivalent recursive closure, negation and updates", () => {
  const source = `
    edge(a,b). edge(b,c). edge(c,d). edge(d,e). person(a). person(b). blocked(b).
    reach(X,Y) :- edge(X,Y).
    reach(X,Y) :- edge(X,Z), reach(Z,Y).
    eligible(X) :- person(X), not blocked(X).
  `;
  const baseline = new FixpointEngine(parse(source), { relationStorage: "rows", substitutionStorage: "map" });
  const baselineRows = [...baseline.evaluate()];
  const baselineReach = baseline.query("reach(a,Y)");
  const baselineEligible = baseline.query("eligible(X)");
  const change = { insert: [{ predicate: "edge", args: [atom("e"), atom("f")] }], delete: [{ predicate: "edge", args: [atom("b"), atom("c")] }] };
  const updatedBaseline = new FixpointEngine(parse(source));
  updatedBaseline.evaluate();
  const expectedUpdate = updatedBaseline.applyChanges(change);
  const expectedRowsAfterUpdate = [...updatedBaseline.evaluate()];
  const expectedReachAfterUpdate = updatedBaseline.query("reach(a,Y)");
  for (const relationStorage of ["rows", "columnar"]) for (const substitutionStorage of ["map", "packed"]) {
    const engine = new FixpointEngine(parse(source), { relationStorage, substitutionStorage });
    assert.deepEqual([...engine.evaluate()], baselineRows, `${relationStorage}/${substitutionStorage} closure`);
    assert.deepEqual(engine.query("reach(a,Y)"), baselineReach);
    assert.deepEqual(engine.getRelation("reach", 2), baselineRows.length ? baseline.getRelation("reach", 2) : []);
    assert.deepEqual(engine.query("eligible(X)"), baselineEligible);
    assert.deepEqual(engine.applyChanges(change), expectedUpdate);
    assert.deepEqual([...engine.evaluate()], expectedRowsAfterUpdate);
    assert.deepEqual(engine.query("reach(a,Y)"), expectedReachAfterUpdate);
  }
});
