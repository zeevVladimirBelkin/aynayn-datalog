import test from "node:test";
import assert from "node:assert/strict";
import { compileToIR } from "../dist/compiler.js";

test("validates declared predicate signatures against facts and rule variables", () => {
  assert.doesNotThrow(() => compileToIR(`
    :- predicate_type(token, [string]).
    token("كبير").
    normalized(T) :- token(T).
  `));
  assert.throws(() => compileToIR(`
    :- predicate_type(token, [string]).
    token(42).
  `), /expected string, got integer/i);
  assert.throws(() => compileToIR(`
    :- predicate_type(token, [string]).
    :- predicate_type(position, [number]).
    bad(T) :- token(T), position(T).
  `), /incompatible types/i);
});

test("type-checks foreign function arguments and arithmetic return types", () => {
  const options = { foreignModules: { morphology: "./fixtures/morphology.js" } };
  const valid = `
    :- foreign_module(morphology).
    :- foreign_function(morphology, vowel_confidence, [string, number], float, [pure, deterministic]).
    :- predicate_type(token, [string]).
    token("كبير").
    score(T, S) :- token(T), S is vowel_confidence(T, 2).
  `;
  assert.doesNotThrow(() => compileToIR(valid, options));
  assert.throws(() => compileToIR(valid.replace("vowel_confidence(T, 2)", "vowel_confidence(2, T)"), options), /expected string|expected number/i);
  assert.throws(() => compileToIR(valid.replace("float, [pure", "string, [pure"), options), /not a numeric type/i);
  assert.throws(() => compileToIR(valid.replace("vowel_confidence(T, 2)", "missing_function(T, 2)"), options), /undeclared foreign function/i);
});

test("rejects unsupported type names and duplicate predicate declarations", () => {
  assert.throws(() => compileToIR(":- predicate_type(token, [mystery])."), /unsupported datalog type/i);
  assert.throws(() => compileToIR(":- predicate_type(token, [string]). :- predicate_type(token, [atom])."), /duplicate predicate type/i);
});
