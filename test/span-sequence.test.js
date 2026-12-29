import test from "node:test";
import assert from "node:assert/strict";
import { compileToIR } from "../dist/compiler.js";
import { FixpointEngine } from "../dist/fixpoint.js";
import { ReferenceInterpreter } from "../dist/interpreter.js";

test("DCG-like span sequence lowers to ordinary indexed interval joins",()=>{
  const source=`
    item(0,2,noun). item(2,4,verb). item(4,5,noun).
    match(S,E) :- span_sequence(S,E,[item(noun),item(verb),item(noun)]).
    cut(S,M,E) :- span_sequence([S,M,E],[item(noun),item(verb)]).
  `;
  const ir=compileToIR(source);
  const body=ir.clauses.find(c=>c.head.name==="match").body;
  assert.deepEqual(body.map(g=>g.predicate.name),["item","item","item"]);
  const engine=new FixpointEngine(ir), ref=new ReferenceInterpreter(ir);
  for(const runtime of [engine,ref]){
    const result=runtime.query("match(S,E)");
    assert.deepEqual(result.map(r=>[r.bindings.S.value,r.bindings.E.value]),[[0,5]]);
    assert.deepEqual(runtime.query("cut(S,M,E)").map(r=>[r.bindings.S.value,r.bindings.M.value,r.bindings.E.value]),[[0,2,4]]);
  }
  assert.throws(()=>compileToIR("bad(S,E) :- span_sequence(S,E,[])."),/nonempty/);
  assert.throws(()=>compileToIR("bad(S,E) :- span_sequence([S,E],[item(a),item(b)])."),/one more boundary/);
});
