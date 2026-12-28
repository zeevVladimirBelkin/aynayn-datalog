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
