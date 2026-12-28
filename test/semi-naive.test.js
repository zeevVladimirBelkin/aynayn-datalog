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

test("skips rule variants with no delta while preserving closure", () => {
  const extras=Array.from({length:40},(_,i)=>`empty${i}(X) :- missing${i}(X). unused${i}(X) :- empty${i}(X).`).join("\n");
  const engine=evaluateFixpoint(`
    edge(a,b). edge(b,c). edge(c,d).
    reach(X,Y) :- edge(X,Y).
    reach(X,Y) :- edge(X,Z), reach(Z,Y).
    ${extras}
  `);
  assert.deepEqual(values(engine.query("reach(a,Y)"),"Y"),["b","c","d"]);
  assert.equal(engine.query("unused0(X)").length,0);
  // Only the 40 independent seed rules and the reachable closure have deltas.
  assert.ok(engine.lastEvaluationStats.ruleVariants < 50, JSON.stringify(engine.lastEvaluationStats));
});
test("fact limit remains correct after initial insertion and retraction", () => {
  const engine=evaluateFixpoint("seed(a).", {maxFacts:2});
  const fact=value=>({predicate:"seed",args:[{kind:"atom",value}]});
  engine.applyChanges({insert:[fact("b")]});
  engine.applyChanges({delete:[fact("a")]});
  engine.applyChanges({insert:[fact("c")]});
  assert.deepEqual(values(engine.query("seed(X)"),"X"),["b","c"]);
  assert.throws(()=>engine.applyChanges({insert:[fact("d")]}),/Maximum derived fact count/);
});

test("indexes immutable delta slices without stale matches after insertions or removals", () => {
  const size=12;
  const facts=Array.from({length:size},(_,i)=>Array.from({length:size},(_,j)=>
    `source(key(${i}), [${j}], ${i*size+j}).`).join("\n")).join("\n");
  const requests=Array.from({length:size},(_,i)=>`request(key(${i}), [${i}]).`).join("\n");
  const rules="derived(K,G,V) :- source(K,G,V). matched(V) :- request(K,G), derived(K,G,V).";
  const n=value=>({kind:"number",value});
  const row=(i,j,v)=>({predicate:"source",args:[{kind:"compound",functor:"key",args:[n(i)]},{kind:"list",items:[n(j)]},n(v)]});
  const initial=Array.from({length:size},(_,i)=>i*size+i);
  for(const provenance of ["full","none"]){
    const engine=evaluateFixpoint(facts+"\n"+requests+"\n"+rules,{provenance});
    const read=()=>engine.query("matched(V)").map(r=>r.bindings.V.value).sort((a,b)=>a-b);
    assert.deepEqual(read(),initial);
    // An indexed slice visits only the smallest matching buckets, not every
    // tuple for each request. Index construction is amortized across probes.
    assert.ok(engine.lastEvaluationStats.candidateFactsExamined<500,JSON.stringify(engine.lastEvaluationStats));
    const extra=Array.from({length:size},(_,i)=>row(i,i,1000+i));
    engine.applyChanges({insert:extra});
    assert.deepEqual(read(),[...initial,...extra.map(f=>f.args[2].value)]);
    engine.applyChanges({delete:[row(0,0,0),extra[0]]});
    assert.deepEqual(read(),[...initial.slice(1),...extra.slice(1).map(f=>f.args[2].value)]);
    if(provenance==="full"){
      const proof=engine.queryWithProvenance("matched(1001)");
      assert.equal(proof.length,1);
      assert.equal(proof[0].provenance.length,2);
      assert.ok(proof[0].provenance.some(s=>s.startsWith("input:source/3:")));
    }
  }
});
