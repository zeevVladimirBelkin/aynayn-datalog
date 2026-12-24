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
