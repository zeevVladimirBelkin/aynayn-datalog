import test from "node:test";
import assert from "node:assert/strict";
import { FixpointEngine } from "../dist/fixpoint.js";
import { parse } from "../dist/parser.js";
import { probabilities, selectWeightedSpans } from "../dist/weighted-forest.js";

test("joint forest max-plus optimization and conditional support", () => {
  const engine = new FixpointEngine(parse(`
    seed(noun, 3, lexical_noun).
    seed(verb, 1, lexical_verb).
    seed(subject, 2, lexical_subject).
    link(root, noun, subject, 0, weak).
    link(root, verb, subject, 7, strong).
    link(root, verb, subject, 7, alternative_proof).
  `), { provenance:"none" });
  const f = engine.optimizeForest({seeds:"seed/3",joins:"link/5",maxCandidates:2});
  const id = name => f.nodes.findIndex(n=>n.value===name);
  assert.equal(f.best[id("noun")],3);
  assert.equal(f.best[id("verb")],1);
  assert.equal(f.best[id("root")],10);
  const m = f.maxMarginals([id("root")]);
  assert.equal(m[id("noun")],5);
  assert.equal(m[id("verb")],10);
  assert.equal(m[id("subject")],10);
  assert.equal(f.limited,true);
  assert.equal(f.proofs[id("root")][0].score,10);
});

test("cumulative prerequisite score activates a dependent rule; exact conditional score respects gate", () => {
  const engine=new FixpointEngine(parse(`
    seed(a, 3, a).
    seed(b, 2, b).
    seed(c, 1, c).
    link(x, a, b, 0, pair).
    link(x, a, c, 0, alternative).
    gated(root, x, b, 1, threshold, 7).
    gated(blocked, x, c, 100, threshold, 7).
  `));
  const f=engine.optimizeForest({seeds:"seed/3",joins:"link/5",thresholdJoins:"gated/6"});
  const id=name=>f.nodes.findIndex(n=>n.value===name);
  assert.equal(f.best[id("root")],8);
  assert.equal(f.best[id("blocked")],-Infinity);
  assert.equal(f.maxMarginals([id("root")])[id("c")],-Infinity);
  assert.equal(f.maxMarginals([id("root")])[id("b")],8);
});

test("forest rejects circular self reinforcement and normalizes finite log scores",()=>{
  const engine=new FixpointEngine(parse("seed(a,1,a). link(a,a,a,1,cycle)."));
  assert.throws(()=>engine.optimizeForest({seeds:"seed/3",joins:"link/5"}),/Cyclic/);
  const p=probabilities([1000,999,998]);
  assert(Math.abs(p.reduce((a,b)=>a+b,0)-1)<1e-14);
  assert(p[0]>p[1]&&p[1]>p[2]);
});

test("weighted segmentation prioritizes complete coverage and then score",()=>{
  const a={start:0,end:2,status:"complete",candidates:[{score:5}]};
  const b={start:0,end:1,status:"complete",candidates:[{score:9}]};
  const c={start:1,end:2,status:"partial",candidates:[{score:9}]};
  assert.deepEqual(selectWeightedSpans(0,2,new Map([[0,[a,b]],[1,[c]]])),[a]);
});
