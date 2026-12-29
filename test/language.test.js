import test from "node:test";
import assert from "node:assert/strict";
import { compileToIR } from "../dist/compiler.js";
import { parse } from "../dist/parser.js";
import { FixpointEngine } from "../dist/fixpoint.js";
import { ReferenceInterpreter } from "../dist/interpreter.js";
import { externalRef } from "../dist/ast.js";
import { referenceFields } from "../dist/references.js";

const options = { foreignModules: { morphology: "./fixtures/morphology.js" } };
const foreignPredicates = new Map([["ref_fields/3", referenceFields]]);

test("parses nested structural record patterns", () => {
  const term = parse('match(X) :- analysis(X, { partOfSpeech: "noun", features: { gender: "feminine", number: "singular" } }).').clauses[0].body[0].predicate.args[1];
  assert.equal(term.functor, "$record");
  assert.equal(term.args.length, 2);
  assert.equal(term.args[1].args[1].functor, "$record");
  assert.throws(() => parse("bad(X) :- analysis(X, { gender: a, gender: b })."), /Duplicate record field/);
  assert.throws(() => compileToIR("bad(X) :- not analysis(X, { gender: a }).", options), /not supported under negation/);
  assert.throws(() => compileToIR("bad({ gender: a }) :- source.", options), /not rule heads/);
});

test("lowers nested record patterns to batched ref_fields projections", () => {
  const source = `
    :- foreign_module(morphology).
    :- foreign_predicate(morphology, ref_fields, [ref(any), list(atom), term], [pure, mode([in, in, out]), export(referenceFields)]).
    match(Id) :- analysis(Id, { partOfSpeech: "noun", features: { gender: "feminine", number: "singular" } }).
  `;
  const ir = compileToIR(source, options);
  const body = ir.clauses[0].body;
  assert.deepEqual(body.map(goal => goal.predicate.name), ["analysis", "ref_fields", "ref_fields"]);
  const engine = new FixpointEngine(ir, { foreignPredicates });
  const analysis = externalRef("object", { partOfSpeech: "noun", features: { gender: "feminine", number: "singular" } }, "analysis-1");
  engine.applyChanges({ insert: [{ predicate: "analysis", args: [{ kind: "atom", value: "a1" }, analysis] }] });
  assert.deepEqual(engine.query("match(Id)").map(row => row.bindings.Id.value), ["a1"]);
  const recordSource = source.replace('match(Id) :- analysis(Id, {', 'match(Id) :- analysis(Id, Ref), record(Ref, {');
  const recordIr = compileToIR(recordSource, options);
  const recordEngine = new FixpointEngine(recordIr, { foreignPredicates });
  recordEngine.applyChanges({ insert: [{ predicate: "analysis", args: [{ kind: "atom", value: "a1" }, analysis] }] });
  assert.deepEqual(recordEngine.query("match(Id)").map(row => row.bindings.Id.value), ["a1"]);
});

test("predicate modes validate inputs and guide safe join reordering", () => {
  assert.throws(() => compileToIR(`
    :- predicate_mode(lookup, [in, out]).
    bad(X) :- lookup(X, Y).
  `, options), /input variable X is not bound/);
  const ir = compileToIR(`
    :- predicate_mode(seed, [out]).
    :- predicate_mode(lookup, [in, out]).
    seed(a). seed(b).
    lookup(a, one). lookup(b, two).
    result(X, Y) :- seed(X), lookup(X, Y).
  `, options);
  const engine = new FixpointEngine(ir);
  assert.deepEqual(engine.query("result(X, Y)").map(row => [row.bindings.X.value, row.bindings.Y.value]).sort(), [["a", "one"], ["b", "two"]]);
});

test("sequence/2 expands into token and next relations", () => {
  const ir = compileToIR(`
    found(Start) :- sequence(Start, ["ا", "ل", Letter]), moon(Letter).
  `, options);
  assert.deepEqual(ir.clauses[0].body.map(goal => goal.predicate.name), ["token", "next", "token", "next", "token", "moon"]);
  const engine = new FixpointEngine(ir);
  engine.applyChanges({ insert: [
    { predicate: "token", args: [{kind:"atom",value:"p0"},{kind:"string",value:"ا"}] },
    { predicate: "token", args: [{kind:"atom",value:"p1"},{kind:"string",value:"ل"}] },
    { predicate: "token", args: [{kind:"atom",value:"p2"},{kind:"string",value:"ق"}] },
    { predicate: "next", args: [{kind:"atom",value:"p0"},{kind:"atom",value:"p1"}] },
    { predicate: "next", args: [{kind:"atom",value:"p1"},{kind:"atom",value:"p2"}] },
    { predicate: "moon", args: [{kind:"string",value:"ق"}] }
  ] });
  assert.deepEqual(engine.query("found(Start)").map(row => row.bindings.Start.value), ["p0"]);
});

test("composite indexes accelerate multi-column lookups and functional dependencies are enforced", () => {
  const ir = compileToIR(`
    :- index(pair, 2, [1, 2]).
    :- functional_dependency(pair, 2, [1], [2]).
    pair(a, one). pair(b, two).
  `, options);
  const engine = new FixpointEngine(ir);
  assert.equal(engine.query("pair(a, one)").length, 1);
  const rows = Array.from({length:40},(_,i)=>Array.from({length:40},(_,j)=>`pair(k${i}, v${j}).`).join("\n")).join("\n");
  const joinSource = `request(k0, v0).\n${rows}\nhit(X,Y) :- request(X,Y), pair(X,Y).`;
  const indexed = new FixpointEngine(compileToIR(`:- index(pair, 2, [1, 2]).\n${joinSource}`, options));
  const plain = new FixpointEngine(parse(joinSource));
  assert.equal(indexed.query("hit(X,Y)").length, 1);
  assert.equal(plain.query("hit(X,Y)").length, 1);
  assert.ok(indexed.lastEvaluationStats.candidateFactsExamined < plain.lastEvaluationStats.candidateFactsExamined,
    `${indexed.lastEvaluationStats.candidateFactsExamined} should be below ${plain.lastEvaluationStats.candidateFactsExamined}`);
  assert.throws(() => new FixpointEngine(parse(`
    :- functional_dependency(pair, 2, [1], [2]).
    pair(a, one). pair(a, two).
  `)), /Functional dependency violation/);
  const updates = new FixpointEngine(parse(`
    :- functional_dependency(pair, 2, [1], [2]).
    pair(a, one).
  `));
  assert.throws(() => updates.applyChanges({insert:[{predicate:"pair",args:[{kind:"atom",value:"a"},{kind:"atom",value:"two"}]}]}), /Functional dependency violation/);
  assert.deepEqual(updates.query("pair(X,Y)").map(row=>row.bindings.Y.value), ["one"]);
  assert.throws(() => compileToIR(":- index(pair, 2, [1, 3]).", options), /exceeds predicate arity/);
});


test("dif/2 posts constructive disequality constraints and propagates them through later bindings", () => {
  const source = `
    x_value(f(a)).
    y_value(a). y_value(b).
    result(X, Y) :- dif(X, f(Y)), f(a) \\= g(b), x_value(X), y_value(Y).
  `;
  const program = parse(source);
  const expected = [["f(a)", "b"]];
  const normalize = rows => rows.map(row => [
    row.bindings.X.functor + "(" + row.bindings.X.args.map(arg => arg.value).join(",") + ")",
    row.bindings.Y.value
  ]);
  const reference = new ReferenceInterpreter(program);
  const fixpoint = new FixpointEngine(program);
  assert.deepEqual(normalize(reference.query("result(X, Y)")), expected);
  assert.deepEqual(normalize(fixpoint.query("result(X, Y)")), expected);
  assert.equal(fixpoint.query("dif(X, X)").length, 0);
  assert.equal(fixpoint.query("dif(f(a), f(a))").length, 0);
  assert.equal(fixpoint.query("dif(f(a), f(b))").length, 1);
  const residual = fixpoint.query("dif(X, f(a))")[0].constraints;
  assert.equal(residual.length, 1);
  assert.equal(residual[0][0].name, "X");
  assert.equal(residual[0][1].functor, "f");
  assert.equal(reference.query("dif(X, f(a))")[0].constraints.length, 1);
});


test("finite domains, arithmetic relations and all_different propagate in both engines", () => {
  const source = `
    solution(X, Y, Z) :-
      in(X, [1, 2, 3]), in(Y, [1, 2, 3]), in(Z, [1, 2, 3]),
      all_different([X, Y, Z]),
      fd_add(X, Y, Z), fd_lt(X, Z), fd_gt(Y, X), labeling([X, Y, Z]).
  `;
  const program = parse(source);
  const reference = new ReferenceInterpreter(program);
  const fixpoint = new FixpointEngine(program);
  const normalize = rows => rows.map(row => [row.bindings.X.value, row.bindings.Y.value, row.bindings.Z.value]).sort((a,b)=>a[0]-b[0]);
  const expected = [[1,2,3]];
  assert.deepEqual(normalize(reference.query("solution(X,Y,Z)")), expected);
  assert.deepEqual(normalize(fixpoint.query("solution(X,Y,Z)")), expected);
  assert.equal(fixpoint.query("in(X, [1, 2]), in(Y, [1, 2]), all_different([X,Y]), fd_eq(X,Y)").length, 0);
  assert.equal(reference.query("in(X, [1]), in(Y, [1]), all_different([X,Y])").length, 0);
  assert.deepEqual(fixpoint.query("in(X, [1,2,3]), fd_lt(X, 3)")[0].finiteDomains.X, [1,2]);
  assert.deepEqual(reference.query("in(X, [1,2,3]), fd_lt(X, 3)")[0].finiteDomains.X, [1,2]);
  const hall = "in(X,[1,2]), in(Y,[1,2]), in(Z,[1,2,3]), all_different([X,Y,Z])";
  assert.deepEqual(fixpoint.query(hall)[0].finiteDomains.Z, [3]);
  assert.deepEqual(reference.query(hall)[0].finiteDomains.Z, [3]);
  assert.equal(fixpoint.query("in(X, []), labeling([X])").length, 0);
  assert.throws(() => fixpoint.query("labeling([X])"), /no finite domain/);
  for(const engine of [reference,fixpoint]){
    assert.equal(engine.query("in(X,[1,2]), fd_neq(X,X)").length, 0);
    const repeated = engine.query("in(X,[1,2]), in(Z,[2,3,4]), fd_add(X,X,Z), labeling([X,Z])");
    assert.deepEqual(repeated.map(r=>[r.bindings.X.value,r.bindings.Z.value]),[[1,2],[2,4]]);
  }
  const arithmetic = `
    product(A,B,C) :- in(A,[1,2]), in(B,[2,3]), in(C,[2,4,6]),
      fd_mul(A,B,C), labeling([A,B,C]).
    difference(A,B,C) :- in(A,[3,4]), in(B,[1,2]), in(C,[1,2,3]),
      fd_sub(A,B,C), labeling([A,B,C]).
  `;
  const arithmeticProgram=parse(arithmetic);
  for(const engine of [new ReferenceInterpreter(arithmeticProgram),new FixpointEngine(arithmeticProgram)]) {
    assert.deepEqual(engine.query("product(A,B,C)").map(r=>[r.bindings.A.value,r.bindings.B.value,r.bindings.C.value]),[[1,2,2],[2,2,4],[2,3,6]]);
    assert.deepEqual(engine.query("difference(A,B,C)").map(r=>[r.bindings.A.value,r.bindings.B.value,r.bindings.C.value]),[[3,1,2],[3,2,1],[4,1,3],[4,2,2]]);
  }
});


test("memoizes pure deterministic foreign predicates by their ground input arguments", () => {
  const source = `
    :- foreign_module(test_module).
    :- foreign_predicate(test_module, enumerate, [atom, atom, atom],
      [pure, mode([in, out, out])]).
  `;
  let calls=0;
  const enumerate=args=>{
    calls++;
    return [[args[0], {kind:"atom",value:"left"}, {kind:"atom",value:"one"}]];
  };
  const engine=new FixpointEngine(parse(source),{foreignPredicates:new Map([["enumerate/3",enumerate]])});
  const results=engine.query("enumerate(key, Y, Z), enumerate(key, Y2, Z2)");
  assert.equal(results.length,1);
  assert.equal(calls,1,"the second invocation should reuse the cached result");
  assert.equal(engine.lastEvaluationStats.memoizationMisses,1);
  assert.equal(engine.lastEvaluationStats.memoizationHits,1);
  assert.equal(engine.lastEvaluationStats.memoizedPredicateRows,1);
  engine.applyChanges({insert:[{predicate:"marker",args:[{kind:"atom",value:"updated"}]}]});
  engine.query("enumerate(key, Y, Z)");
  assert.equal(calls,2,"an explicit fact update invalidates the per-engine cache");
  const bound=new FixpointEngine(parse(source),{foreignPredicates:new Map([["enumerate/3",enumerate]])});
  assert.equal(bound.query("enumerate(key, left, one), enumerate(key, left, one)").length,1);
  assert.equal(calls,3,"bound output filters should reuse the table for the same input");
  const uncached=new FixpointEngine(parse(source),{foreignPredicates:new Map([["enumerate/3",enumerate]]),memoizePurePredicates:false});
  uncached.query("enumerate(key, Y, Z), enumerate(key, Y2, Z2)");
  assert.equal(calls,5,"the opt-out should execute each foreign call");
});

test("does not automatically memoize pure nondeterministic foreign enumerators", () => {
  const source = `
    :- foreign_module(test_module).
    :- foreign_predicate(test_module, enumerate, [atom, atom],
      [pure, nondeterministic, mode([in, out])]).
  `;
  let calls=0;
  const enumerate=args=>{calls++;return [[args[0],{kind:"atom",value:"a"}],[args[0],{kind:"atom",value:"b"}]];};
  const engine=new FixpointEngine(parse(source),{foreignPredicates:new Map([["enumerate/2",enumerate]])});
  assert.equal(engine.query("enumerate(key, A), enumerate(key, B)").length,4);
  assert.equal(calls,3);
  assert.equal(engine.lastEvaluationStats.memoizationHits,0);
});

test("allows explicit tabling of finite pure nondeterministic foreign predicates", () => {
  const source = `
    :- foreign_module(test_module).
    :- foreign_predicate(test_module, enumerate, [atom, atom],
      [pure, table, nondeterministic, mode([in, out])]).
  `;
  let calls=0;
  const enumerate=args=>{calls++;return [[args[0],{kind:"atom",value:"a"}],[args[0],{kind:"atom",value:"b"}]];};
  const engine=new FixpointEngine(parse(source),{foreignPredicates:new Map([["enumerate/2",enumerate]])});
  assert.equal(engine.query("enumerate(key, A), enumerate(key, B)").length,4);
  assert.equal(calls,1);
  assert.equal(engine.lastEvaluationStats.memoizationHits,2);
});


test("named relation fields compile to the declared positional relation layout", () => {
  const source = `
    :- predicate_fields(attachment, [left_kind, right_kind, result_kind, head_side, role, grammatical_case, weight]).
    attachment(noun, adjective, phrase, left, modifier, none, 2).
    match(Left, Role, Weight) :- named(attachment, {role: Role, weight: Weight, left_kind: Left}).
  `;
  const ir=compileToIR(source,options);
  assert.deepEqual(ir.clauses.at(-1).body.map(goal=>goal.predicate.name),["attachment"]);
  assert.equal(ir.clauses.at(-1).body[0].predicate.args.length,7);
  const expected=["noun","modifier",2];
  for(const engine of [new FixpointEngine(ir),new ReferenceInterpreter(ir)]) {
    assert.deepEqual(engine.query("match(Left, Role, Weight)").map(row=>[row.bindings.Left.value,row.bindings.Role.value,row.bindings.Weight.value]),[expected]);
    assert.equal(engine.query("named(attachment, {left_kind: noun, role: modifier})").length,1);
  }
  assert.throws(()=>compileToIR(source.replace("weight: Weight", "unknown: Weight"),options),/Unknown field unknown/);
  assert.throws(()=>compileToIR("match(X) :- named(missing, {value: X}).",options),/No predicate_fields declaration/);
  assert.throws(()=>compileToIR(":- predicate_fields(pair, [left, right]). pair(one).",options),/clause has arity 1/);
});

test("named finite domains expand to ordinary indexed unary relations", () => {
  const source=`
    :- finite_domain(nominal_case, [nominative, accusative, genitive]).
    observed(nominative). observed(genitive).
    possible(Case) :- in_domain(Case, nominal_case), observed(Case).
  `;
  const ir=compileToIR(source,options);
  assert.equal(ir.clauses.filter(clause=>clause.head.name==="__domain_nominal_case").length,3);
  const possibleRule=ir.clauses.find(clause=>clause.head.name==="possible");
  assert.equal(possibleRule.body[0].predicate.name,"__domain_nominal_case");
  for(const engine of [new FixpointEngine(ir),new ReferenceInterpreter(ir)]) {
    assert.deepEqual(engine.query("possible(Case)").map(row=>row.bindings.Case.value).sort(),["genitive","nominative"]);
    assert.deepEqual(engine.query("in_domain(Case, nominal_case)").map(row=>row.bindings.Case.value).sort(),["accusative","genitive","nominative"]);
  }
  assert.throws(()=>compileToIR(":- finite_domain(empty, [])."),/nonempty/);
  assert.throws(()=>compileToIR(":- finite_domain(values, [same, same])."),/Duplicate value/);
  assert.throws(()=>compileToIR("bad(X) :- in_domain(X, missing)."),/Unknown finite domain/);
});
