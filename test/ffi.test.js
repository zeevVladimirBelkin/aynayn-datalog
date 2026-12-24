import test from "node:test";
import assert from "node:assert/strict";
import { parse, readForeignDeclarations, loadForeignFunctions, ReferenceInterpreter } from "../dist/index.js";
import { FixpointEngine } from "../dist/fixpoint.js";

test("reads foreign module and function declarations and loads an ES module export", async () => {
  const program = parse(`
    :- foreign_module(morphology).
    :- foreign_function(morphology, vowel_confidence, [string, number], float, [pure, deterministic, export(vowelConfidence)]).
    token("كبير").
    score(V) :- token(T), V is vowel_confidence(T, 2).
  `);
  const declarations = readForeignDeclarations(program);
  assert.equal(declarations.length, 1);
  assert.equal(declarations[0].exportName, "vowelConfidence");
  const registry = await loadForeignFunctions(program, { morphology: "./fixtures/morphology.js" });
  assert.equal(registry.get("vowel_confidence/2")("كبير", 2), 0.93);
  const interpreter = new ReferenceInterpreter(program, { foreignFunctions: registry });
  assert.equal(interpreter.query("score(V)")[0].bindings.V.value, 0.93);
  const fixpoint = new FixpointEngine(program, { foreignFunctions: registry });
  assert.equal(fixpoint.query("score(V)")[0].bindings.V.value, 0.93);
});

test("rejects foreign functions whose logical module is undeclared", () => {
  const program = parse(":- foreign_function(missing, f, [], boolean, [pure, deterministic]).");
  assert.throws(() => readForeignDeclarations(program), /was not declared/);
});

test("loads and executes a nondeterministic relational foreign predicate", async () => {
  const program = parse(`
    :- foreign_module(morphology).
    :- foreign_predicate(morphology, token_variants, [string, string], [pure, nondeterministic, export(tokenVariants)]).
    source("AynAyn").
    variant(Input, Output) :- source(Input), token_variants(Input, Output).
  `);
  const { readForeignPredicateDeclarations, loadForeignPredicates } = await import("../dist/ffi.js");
  const declarations = readForeignPredicateDeclarations(program);
  assert.equal(declarations.length, 1);
  assert.equal(declarations[0].deterministic, false);
  const registry = await loadForeignPredicates(program, { morphology: "./fixtures/morphology.js" });
  const engine = new FixpointEngine(program, { foreignPredicates: registry });
  const results = engine.query("variant(Input, Output)");
  assert.deepEqual(results.map((item) => item.bindings.Output.value).sort(), ["AYNAYN", "aynayn"]);
  const proofs = engine.queryWithProvenance("variant(Input, Output)");
  assert.ok(proofs.every((proof) => proof.provenance.some((source) => source.startsWith("ffi:token_variants/2:"))));
});

test("rejects foreign predicates whose logical module is undeclared", async () => {
  const program = parse(":- foreign_predicate(missing, lookup, [string], [pure]).");
  const { readForeignPredicateDeclarations } = await import("../dist/ffi.js");
  assert.throws(() => readForeignPredicateDeclarations(program), /was not declared/);
});

test("validates values returned by relational foreign predicates", () => {
  const program = parse(`
    :- foreign_predicate(morphology, normalize, [string, string], [pure]).
    source("word").
    result(Output) :- source(Input), normalize(Input, Output).
  `);
  const invalid = new Map([["normalize/2", (args) => [[args[0], { kind: "number", value: 7 }]]]]);
  const engine = new FixpointEngine(program, { foreignPredicates: invalid });
  assert.throws(() => engine.query("result(Output)"), /expected string, got integer/i);
});
