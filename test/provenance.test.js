import test from "node:test";
import assert from "node:assert/strict";
import { evaluateFixpoint } from "../dist/fixpoint.js";

test("retains distinct proof provenance for the same recursively derived tuple", () => {
  const source = `
    edge(a, b). edge(b, d). edge(a, c). edge(c, d).
    reach(X, Y) :- edge(X, Y).
    reach(X, Y) :- edge(X, Z), reach(Z, Y).
  `;
  const engine = evaluateFixpoint(source);
  const proofs = engine.queryWithProvenance("reach(a, d)");
  assert.equal(proofs.length, 2);
  assert.ok(proofs.every((proof) => proof.provenance.length === 2));
  assert.notDeepEqual(proofs[0].provenance, proofs[1].provenance);
  assert.equal(engine.query("reach(a, d)").length, 1);
});

test("tracks absence dependencies for successful stratified negation", () => {
  const source = `
    person(a). person(b). blocked(b).
    eligible(X) :- person(X), not blocked(X).
  `;
  const proof = evaluateFixpoint(source).queryWithProvenance("eligible(a)")[0];
  assert.ok(proof.provenance.some((item) => item.startsWith("absence:")));
});

test("enforces a configurable proof bound per fact", () => {
  const source = `
    edge(a, b). edge(a, c). edge(b, d). edge(c, d).
    reach(X, Y) :- edge(X, Y).
    reach(X, Y) :- edge(X, Z), reach(Z, Y).
  `;
  const engine = evaluateFixpoint(source, { maxProofsPerFact: 1 });
  assert.throws(() => engine.evaluate(), /Maximum proof count per fact exceeded/);
});

test("tuple-only closure matches proofs and rebuilds on input updates", () => {
  const source = `
    edge(a,b). edge(a,c). edge(b,d). edge(c,d).
    reachable(X,Y) :- edge(X,Y).
    reachable(X,Y) :- edge(X,Z), reachable(Z,Y).
    available(X,Y) :- reachable(X,Y), not blocked(Y).
  `;
  const full=evaluateFixpoint(source), tuples=evaluateFixpoint(source,{provenance:"none",maxProofsPerFact:1});
  assert.deepEqual(tuples.evaluate(),full.evaluate());
  assert.deepEqual(tuples.query("available(X,Y)"),full.query("available(X,Y)"));
  assert.throws(()=>tuples.queryWithProvenance("available(X,Y)"),/Provenance is disabled/);
  assert.throws(()=>tuples.rankCandidates({candidates:"available/2", evidence:"evidence/7"}),/requires provenance/);
  const blocked={predicate:"blocked",args:[{kind:"atom",value:"d"}]};
  assert.equal(tuples.applyChanges({insert:[blocked]}).recomputed,"full");
  full.applyChanges({insert:[blocked]});
  assert.deepEqual(tuples.query("available(X,Y)"),full.query("available(X,Y)"));
  assert.equal(tuples.query("available(a,d)").length,0);
  assert.equal(tuples.applyChanges({delete:[blocked]}).recomputed,"full");
  full.applyChanges({delete:[blocked]});
  assert.deepEqual(tuples.query("available(X,Y)"),full.query("available(X,Y)"));
});
