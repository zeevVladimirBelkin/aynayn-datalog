// SPDX-License-Identifier: MPL-2.0
import test from "node:test";
import assert from "node:assert/strict";
import {
  externalRef,
  getExternalValue,
  parse,
  compileToIR,
  readForeignDeclarations,
  readForeignPredicateDeclarations,
  loadForeignFunctions,
  loadForeignPredicates,
  FixpointEngine,
  unify
} from "../dist/index.js";

test("opaque references preserve host-object identity without deep comparison", () => {
  const token = { text: "ܡܠܟܐ" };
  token.self = token;
  const first = externalRef("token", token);
  const second = externalRef("token", token);
  const other = externalRef("token", { text: "ܡܠܟܐ" });
  const wrongType = externalRef("word", token);

  assert.equal(getExternalValue(first), token);
  assert.equal(getExternalValue(first, "token"), token);
  assert.ok(unify(first, second, new Map()));
  assert.equal(unify(first, other, new Map()), null);
  assert.equal(unify(first, wrongType, new Map()), null);
  assert.throws(() => getExternalValue(first, "word"), /expected external reference ref\(word\)/i);
});

test("reference identity supports circular host objects in fact indexes and incremental updates", () => {
  const program = parse(":- predicate_type(token, [ref(token)]).");
  const engine = new FixpointEngine(program);
  const token = { text: "ܡܠܟܐ" };
  token.self = token;
  const inserted = externalRef("token", token, "syr:token:1");

  engine.applyChanges({ insert: [{ predicate: "token", args: [inserted] }] });
  const result = engine.query("token(Token)");
  assert.equal(result.length, 1);
  assert.equal(getExternalValue(result[0].bindings.Token), token);

  engine.applyChanges({
    delete: [{ predicate: "token", args: [externalRef("token", { detached: true }, "syr:token:1")] }]
  });
  assert.deepEqual(engine.query("token(Token)"), []);
});

test("nominal reference types are checked statically and at runtime", () => {
  assert.doesNotThrow(() => compileToIR(`
    :- predicate_type(tokens, [list(ref(token))]).
    tokens([]).
  `));
  assert.throws(() => compileToIR(`
    :- predicate_type(tokens, [ref(token)]).
    :- predicate_type(words, [ref(word)]).
    invalid(X) :- tokens(X), words(X).
  `), /incompatible types/i);

  const engine = new FixpointEngine(parse(":- predicate_type(token, [ref(token)])."));
  assert.throws(() => engine.applyChanges({
    insert: [{ predicate: "token", args: [externalRef("word", {})] }]
  }), /expected ref\(token\), got ref\(word\)/i);
});

test("typed host references pass through relational predicates and numeric foreign functions", async () => {
  const source = `
    :- foreign_module(morphology).
    :- predicate_type(token, [ref(token)]).
    :- foreign_predicate(morphology, token_source, [ref(token)], [pure, mode([out]), export(tokenSource)]).
    :- foreign_predicate(morphology, token_text, [ref(token), string], [pure, mode([in, out]), export(tokenText)]).
    :- foreign_function(morphology, token_score, [ref(token)], float, [pure, export(tokenScore)]).

    token(Token) :- token_source(Token).
    text(Text) :- token(Token), token_text(Token, Text).
    score(Score) :- token(Token), Score is token_score(Token).
  `;
  const program = parse(source);
  const options = { foreignModules: { morphology: "./fixtures/morphology.js" } };
  assert.doesNotThrow(() => compileToIR(source, options));

  const functionDeclarations = readForeignDeclarations(program);
  assert.deepEqual(functionDeclarations[0].argumentTypes, ["ref(token)"]);
  const predicateDeclarations = readForeignPredicateDeclarations(program);
  assert.deepEqual(predicateDeclarations[0].argumentTypes, ["ref(token)"]);
  const foreignFunctions = await loadForeignFunctions(program, options.foreignModules);
  const foreignPredicates = await loadForeignPredicates(program, options.foreignModules);
  const foreignPredicateModes = new Map(predicateDeclarations.map((item) => [
    item.name + "/" + item.argumentTypes.length,
    item.argumentModes
  ]));
  const engine = new FixpointEngine(program, {
    foreignFunctions,
    foreignPredicates,
    foreignPredicateModes
  });

  const tokenResult = engine.query("token(Token)");
  assert.equal(tokenResult.length, 1);
  assert.equal(getExternalValue(tokenResult[0].bindings.Token, "token").language, "syr");
  assert.equal(engine.query("text(Text)")[0].bindings.Text.value, "ܡܠܟܐ");
  assert.equal(engine.query("score(Score)")[0].bindings.Score.value, 0.875);
});
