// SPDX-License-Identifier: MPL-2.0
import test from "node:test";
import assert from "node:assert/strict";
import {
  externalRef, createMorphAnalysis, getExternalValue, parse, compileToIR,
  loadForeignPredicates, FixpointEngine, referenceField, referenceFields
} from "../dist/index.js";

test("ref_field reads and enumerates safe own data properties", () => {
  let getterCalls = 0;
  const value = { text: "ܡܠܟܐ", count: 3, enabled: true, tags: ["noun", "emphatic"], nested: { code: "syr" } };
  Object.defineProperty(value, "dangerous", {
    enumerable: true,
    get() { getterCalls++; return "must not execute"; }
  });
  const ref = externalRef("token", value, "syr:1");
  const rows = [...referenceField([ref, { kind: "variable", name: "Field" }, { kind: "variable", name: "Value" }])];
  const fields = new Map(rows.map((row) => [row[1].value, row[2]]));
  assert.equal(fields.get("text").value, "ܡܠܟܐ");
  assert.equal(fields.get("count").value, 3);
  assert.equal(fields.get("enabled").value, "true");
  assert.deepEqual(fields.get("tags").items.map((item) => item.value), ["noun", "emphatic"]);
  assert.equal(fields.get("nested").type, "object");
  assert.equal(fields.has("dangerous"), false);
  assert.equal(getterCalls, 0);
  const selected = [...referenceField([ref, { kind: "atom", value: "text" }, { kind: "variable", name: "Value" }])];
  assert.equal(selected.length, 1);
  assert.equal(selected[0][2].value, "ܡܠܟܐ");
  assert.deepEqual([...referenceField([ref, { kind: "number", value: 1 }, { kind: "variable", name: "Value" }])], []);
});

test("ref_fields projects multiple own data properties in one relational call", () => {
  let getterCalls = 0;
  const value = {
    pos: "noun", gender: "feminine", number: "singular",
    root_exists: true, confidence: 0.93, cases: ["nominative"]
  };
  Object.defineProperty(value, "computed", { enumerable: true, get() { getterCalls++; return 1; } });
  const ref = externalRef("morph_analysis", value);
  const names = { kind: "list", items: ["pos", "gender", "number", "root_exists", "confidence"].map(name => ({ kind: "atom", value: name })) };
  const rows = [...referenceFields([ref, names, { kind: "variable", name: "Values" }])];
  assert.equal(rows[0][2].kind, "compound");
  assert.equal(rows[0][2].functor, "values");
  assert.deepEqual(rows[0][2].args.map(item => item.value), ["noun", "feminine", "singular", "true", 0.93]);
  assert.equal(rows[0][2].args[3].kind, "atom");
  assert.equal(rows[0][2].args[4].kind, "number");
  assert.equal(getterCalls, 0);
  const missing = { kind: "list", items: [{ kind: "atom", value: "pos" }, { kind: "atom", value: "missing" }] };
  assert.deepEqual([...referenceFields([ref, missing, { kind: "variable", name: "Values" }])], []);
});

test("ref_field does not expose inherited or accessor properties", () => {
  const prototype = { inherited: "hidden" };
  const value = Object.create(prototype);
  Object.defineProperty(value, "computed", { enumerable: true, get() { throw new Error("getter invoked"); } });
  const ref = externalRef("token", value);
  assert.deepEqual([...referenceField([ref, { kind: "variable", name: "Field" }, { kind: "variable", name: "Value" }])], []);
  assert.deepEqual([...referenceField([ref, { kind: "atom", value: "inherited" }, { kind: "variable", name: "Value" }])], []);
});

test("MorphAnalysis is a language-neutral typed reference with extensible features", () => {
  const token = externalRef("token", { text: "ܡܠܟܐ" }, "syr:token:1");
  const analysis = createMorphAnalysis({
    id: "analysis-1", token, language: "syr", lemma: "ܡܠܟܐ", partOfSpeech: "noun",
    features: { gender: "masculine", number: "singular", state: "emphatic", case: "absolute", custom_feature: ["one", "two"] },
    source: "test-lexicon"
  });
  assert.equal(analysis.type, "morph_analysis");
  assert.equal(getExternalValue(analysis).token, token);
  assert.equal(Object.isFrozen(getExternalValue(analysis)), true);
  assert.equal(Object.isFrozen(getExternalValue(analysis).features), true);
  const alternative = createMorphAnalysis({
    id: "analysis-2", token, language: "syr", lemma: "ܡܠܟ", partOfSpeech: "verb",
    features: { person: "third", number: "singular", aspect: "perfect" }
  });
  assert.equal(alternative.type, "morph_analysis");
  assert.notEqual(alternative.id, analysis.id);
  assert.equal(getExternalValue(alternative).token, token);
  assert.throws(() => createMorphAnalysis({
    id: "bad", token: externalRef("word", {}), language: "syr", features: {}
  }), /ref\(token\)/);
});

test("Datalog rules query token and morphological-analysis fields without per-field FFI", async () => {
  const source = `
    :- foreign_module(morphology).
    :- foreign_predicate(morphology, ref_field, [ref(any), atom, term], [pure, nondeterministic, mode([in, out, out]), export(referenceField)]).
    :- predicate_type(token, [ref(token)]).
    :- predicate_type(analysis, [ref(morph_analysis)]).

    analysis_token(Analysis, Token) :-
      analysis(Analysis), ref_field(Analysis, token, Token).
    analysis_lemma(Analysis, Lemma) :-
      analysis(Analysis), ref_field(Analysis, lemma, Lemma).
    analysis_feature(Analysis, Feature, Value) :-
      analysis(Analysis),
      ref_field(Analysis, features, Features),
      ref_field(Features, Feature, Value).
  `;
  const options = { foreignModules: { morphology: "./fixtures/morphology.js" } };
  assert.doesNotThrow(() => compileToIR(source, options));
  const program = parse(source);
  const registry = await loadForeignPredicates(program, options.foreignModules);
  const token = externalRef("token", { text: "ܡܠܟܐ", language: "syr" }, "syr:token:1");
  const analysis = createMorphAnalysis({
    id: "syr:analysis:1", token, language: "syr", lemma: "ܡܠܟܐ", partOfSpeech: "noun",
    features: { gender: "masculine", number: "singular", state: "emphatic" }
  });
  const alternative = createMorphAnalysis({
    id: "syr:analysis:2", token, language: "syr", lemma: "ܡܠܟ", partOfSpeech: "verb",
    features: { person: "third", aspect: "perfect" }
  });
  const engine = new FixpointEngine(program, {
    foreignPredicates: registry,
    foreignPredicateModes: new Map([["ref_field/3", ["in", "out", "out"]]])
  });
  engine.applyChanges({ insert: [
    { predicate: "token", args: [token] },
    { predicate: "analysis", args: [analysis] },
    { predicate: "analysis", args: [alternative] }
  ] });
  const tokenResult = engine.query("analysis_token(A, T)");
  assert.equal(tokenResult.length, 2);
  assert.ok(tokenResult.every((row) => getExternalValue(row.bindings.T, "token") === getExternalValue(token)));
  assert.deepEqual(engine.query("analysis_lemma(A, L)").map((row) => row.bindings.L.value).sort(), ["ܡܠܟ", "ܡܠܟܐ"]);
  const features = engine.query("analysis_feature(A, Feature, Value)");
  assert.deepEqual(features.map((row) => [row.bindings.Feature.value, row.bindings.Value.value]).sort(), [
    ["aspect", "perfect"], ["gender", "masculine"], ["number", "singular"], ["person", "third"], ["state", "emphatic"]
  ]);
});
