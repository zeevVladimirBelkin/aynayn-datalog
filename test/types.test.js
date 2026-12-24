import test from "node:test";
import assert from "node:assert/strict";
import { compileToIR } from "../dist/compiler.js";
import { parse } from "../dist/parser.js";
import { FixpointEngine } from "../dist/fixpoint.js";

test("validates declared predicate signatures against facts and rule variables", () => {
  assert.doesNotThrow(() => compileToIR(`
    :- predicate_type(token, [string]).
    token("كبير").
    normalized(T) :- token(T).
  `));
  assert.throws(() => compileToIR(`
    :- predicate_type(token, [string]).
    token(42).
  `), /incompatible types: (string and integer|integer and string)/i);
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
  assert.throws(() => compileToIR(valid.replace("vowel_confidence(T, 2)", "vowel_confidence(2, T)"), options), /incompatible types|expected string|expected number/i);
  assert.throws(() => compileToIR(valid.replace("float, [pure", "string, [pure"), options), /not a numeric type/i);
  assert.throws(() => compileToIR(valid.replace("vowel_confidence(T, 2)", "missing_function(T, 2)"), options), /undeclared foreign function/i);
});

test("rejects unsupported type names and duplicate predicate declarations", () => {
  assert.throws(() => compileToIR(":- predicate_type(token, [mystery])."), /unsupported datalog type/i);
  assert.throws(() => compileToIR(":- predicate_type(token, [string]). :- predicate_type(token, [atom])."), /duplicate predicate type/i);
});

test("checks parameterized and nested list element types", () => {
  assert.doesNotThrow(() => compileToIR(`
    :- predicate_type(words, [list(string)]).
    :- predicate_type(matrix, [list(list(integer))]).
    words(["one", "two"]).
    matrix([[1, 2], [3, 4]]).
  `));
  assert.throws(() => compileToIR(`
    :- predicate_type(words, [list(string)]).
    words(["one", 2]).
  `), /incompatible types: (string and integer|integer and string)/i);
  assert.throws(() => compileToIR(`
    :- predicate_type(matrix, [list(list(integer))]).
    matrix([[1], ["two"]]).
  `), /incompatible types: integer and string/i);
});

test("propagates parameterized list constraints through rule variables", () => {
  assert.doesNotThrow(() => compileToIR(`
    :- predicate_type(words, [list(string)]).
    :- predicate_type(first_word, [string]).
    words(["alpha", "beta"]).
    first_word(First) :- words(List), First = "alpha".
  `));
  assert.throws(() => compileToIR(`
    :- predicate_type(words, [list(string)]).
    :- predicate_type(first_word, [string]).
    words(["alpha", "beta"]).
    first_word(List) :- words(List).
  `), /incompatible types/i);
});

test("statically validates foreign predicate argument types", () => {
  assert.doesNotThrow(() => compileToIR(`
    :- foreign_module(morphology).
    :- foreign_predicate(morphology, normalize, [string, string], [pure]).
    source("word").
    result(N) :- source(T), normalize(T, N).
  `, { foreignModules: { morphology: "./fixtures/morphology.js" } }));
  assert.throws(() => compileToIR(`
    :- foreign_module(morphology).
    :- foreign_predicate(morphology, normalize, [string, string], [pure]).
    result(N) :- normalize(42, N).
  `, { foreignModules: { morphology: "./fixtures/morphology.js" } }), /incompatible types: (string and integer|integer and string)/i);
});test("unifies generic type variables across arguments and nested lists", () => {
  assert.doesNotThrow(() => compileToIR(":- predicate_type(same, [T, T]). :- predicate_type(wrapped, [T, list(T)]). same(1, 2). same(\"a\", \"b\"). wrapped(\"word\", [\"word\", \"other\"]). result(X) :- wrapped(X, [X])."));
  assert.throws(() => compileToIR(":- predicate_type(same, [T, T]). same(1, \"different\")."), /incompatible types: (integer and string|string and integer)/i);
  assert.throws(() => compileToIR(":- predicate_type(wrapped, [T, list(T)]). wrapped(\"word\", [42])."), /incompatible types: (string and integer|integer and string)/i);
  assert.throws(() => compileToIR(":- predicate_type(pair, [T, T]). invalid(X, Y) :- pair(X, Y), X is 1, Y = \"text\"."), /incompatible types/i);
  assert.throws(() => new FixpointEngine(parse(":- predicate_type(pair, [T, T]). pair(1, \"text\").")), /incompatible types/i);
});

test("keeps generic type variables scoped to each predicate signature use", () => {
  assert.doesNotThrow(() => compileToIR(":- predicate_type(identity, [T, T]). identity(1, 1). identity(\"word\", \"word\")."));
  assert.throws(() => compileToIR(":- predicate_type(identity, [T, T]). identity(1, 1). bad(X) :- identity(1, X), identity(\"word\", X)."), /incompatible types/i);
});
