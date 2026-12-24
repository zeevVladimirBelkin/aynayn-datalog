import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { compileToIR, emitJavaScriptModule } from "../dist/compiler.js";
import { FixpointEngine } from "../dist/fixpoint.js";
import { parse } from "../dist/parser.js";

test("builds a structured IR and emits an executable module with FFI bindings", () => {
  const source = `
    :- foreign_module(morphology).
    :- foreign_function(morphology, vowel_confidence, [string, number], float, [pure, deterministic, export(vowelConfidence)]).
    :- foreign_predicate(morphology, token_variants, [string, string], [pure, nondeterministic, mode([in, out]), export(tokenVariants)]).
    candidate(T, S) :- token(T), S is vowel_confidence(T, 2).
  `;
  const options = { foreignModules: { morphology: "./lib/morphology.js" } };
  const ir = compileToIR(source, options);
  assert.equal(ir.irVersion, 1);
  assert.equal(ir.foreignFunctions[0].exportName, "vowelConfidence");
  const output = emitJavaScriptModule(ir, options);
  assert.match(output, /import \{ FixpointEngine as __FixpointEngine \}/);
  assert.match(output, /vowel_confidence\/2/);
  assert.match(output, /__headEvaluators/);
  assert.match(output, /__bodyEvaluators/);
  assert.match(output, /__bodyMatchers/);
  assert.match(output, /__joinEvaluators/);
  assert.match(output, /joinEvaluators: __joinEvaluators/);
  assert.match(output, /foreignPredicateModes: __foreignPredicateModes/);
  assert.match(output, /headEvaluators: __headEvaluators/);
  assert.match(output, /foreignPredicates: __foreignPredicateRegistry/);
  assert.match(output, /export function createEngine/);
});

test("rejects unsafe rule heads and negative dependency cycles", () => {
  assert.throws(() => compileToIR("bad(X) :- known(a)."), /not bound in the body/);
  assert.throws(() => compileToIR("p(X) :- q(X), not p(X)."), /not stratifiable/);
  assert.throws(() => compileToIR(":- foreign_module(morphology). :- foreign_predicate(morphology, normalize, [string, string], [pure, mode([in, out])]). result(X) :- normalize(X, Y).", { foreignModules: { morphology: "./m.js" } }), /input variable X is not bound/);
});

test("generated module creates a working engine with statically imported FFI functions", async () => {
  const source = `
    :- foreign_module(morphology).
    :- foreign_function(morphology, vowel_confidence, [string, number], float, [pure, deterministic, export(vowelConfidence)]).
    :- foreign_predicate(morphology, token_variants, [string, string], [pure, nondeterministic, mode([in, out]), export(tokenVariants)]).
    token("كبير"). token("AynAyn").
    score(T, S) :- token(T), S is vowel_confidence(T, 2).
    paired(T, U) :- token(T), token(U).
    wrapped(pair(T, [tagged])) :- token(T).
    variant(T, N) :- token(T), token_variants(T, N).
  `;
  const moduleUrl = pathToFileURL(resolve("fixtures/morphology.js")).href;
  const runtimeModule = pathToFileURL(resolve("dist/runtime.js")).href;
  const options = { foreignModules: { morphology: moduleUrl }, runtimeModule };
  const output = emitJavaScriptModule(compileToIR(source, options), options);
  const dir = await mkdtemp(join(tmpdir(), "aynayn-datalog-"));
  const file = join(dir, "generated.mjs");
  try {
    await writeFile(file, output, "utf8");
    const generated = await import(pathToFileURL(file).href);
    assert.equal(generated.foreignFunctions["vowel_confidence/2"]("كبير", 2), 0.93);
    assert.equal(generated.programIR.irVersion, 1);
    assert.equal(typeof generated.foreignPredicates["token_variants/2"], "function");
    const engine = generated.createEngine();
    const results = engine.query("score(T, S)");
    assert.equal(results.length, 2);
    assert.ok(results.some((item) => item.bindings.S.value === 0.93));
    assert.ok(engine.lastEvaluationStats.compiledHeadEvaluations > 0);
    assert.ok(engine.lastEvaluationStats.compiledBodyEvaluations > 0);
    assert.ok(engine.lastEvaluationStats.compiledBodyMatches > 0);
    const compiledPairs = engine.query("paired(T, U)").map((item) => [item.bindings.T.value, item.bindings.U.value]).sort();
    const referencePairs = new FixpointEngine(parse(source), { foreignFunctions: new Map(Object.entries(generated.foreignFunctions)), foreignPredicates: new Map(Object.entries(generated.foreignPredicates)) }).query("paired(T, U)").map((item) => [item.bindings.T.value, item.bindings.U.value]).sort();
    assert.deepEqual(compiledPairs, referencePairs);
    assert.ok(engine.lastEvaluationStats.compiledJoinEvaluations > 0);
    const wrapped = engine.query("wrapped(X)")[0].bindings.X;
    assert.equal(wrapped.kind, "compound");
    assert.equal(wrapped.functor, "pair");
    assert.equal(wrapped.args[0].value, "كبير");
    assert.equal(wrapped.args[1].kind, "list");
    assert.equal(wrapped.args[1].items[0].value, "tagged");
    assert.deepEqual(engine.query("variant(T, N)").map((item) => item.bindings.N.value).filter((value) => value.toLowerCase() === "aynayn").sort(), ["AYNAYN", "aynayn"]);
    assert.equal(generated.query("score(T, S)")[0].bindings.T.value, "كبير");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("rejects a relational foreign predicate that conflicts with a local predicate", () => {
  const source = `
    :- foreign_module(morphology).
    :- foreign_predicate(morphology, normalize, [string], [pure]).
    normalize("local").
  `;
  assert.throws(() => compileToIR(source, { foreignModules: { morphology: "./fixtures/morphology.js" } }), /conflicts with a local predicate/i);
});