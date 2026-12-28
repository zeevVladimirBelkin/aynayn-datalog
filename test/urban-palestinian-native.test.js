// SPDX-License-Identifier: MPL-2.0
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parse, compileToIR, referenceField, referenceFields } from "../dist/index.js";
import { deriveUrbanPalestinianActionsNative } from "../examples/urban-palestinian/adapter.js";

const exampleRoot = path.resolve("examples/urban-palestinian");
const factSource = fs.readdirSync(path.join(exampleRoot, "facts"))
  .filter(name => name.endsWith(".json")).sort().map(name => {
    const facts = JSON.parse(fs.readFileSync(path.join(exampleRoot, "facts", name), "utf8"));
    return Object.entries(facts).flatMap(([predicate, rows]) => rows.map(row => {
      const args = Array.isArray(row) ? row : [row];
      const term = value => typeof value === "string" ? JSON.stringify(value)
        : typeof value === "boolean" ? (value ? "true" : "false") : String(value);
      return predicate + "(" + args.map(term).join(", ") + ").";
    })).join("\n");
  }).join("\n");
const source = factSource + "\n" +
  fs.readFileSync(path.join(exampleRoot, "urban-palestinian.pl"), "utf8");
const compileOptions = {
  foreignModules: { morphology: "./examples/urban-palestinian/morphology.js" }
};
const program = parse(source);
const foreignPredicates = new Map([
  ["ref_field/3", referenceField],
  ["ref_fields/3", referenceFields]
]);
const foreignPredicateModes = new Map([
  ["ref_field/3", ["in", "out", "out"]],
  ["ref_fields/3", ["in", "in", "out"]]
]);

function character(letter, marks = [], extra = {}) {
  const modifiers = marks.map(({ mark, source = "original", confidence, ...attributes }) => ({
    character: mark,
    source,
    ...(confidence === undefined ? {} : { confidence }),
    attributes
  }));
  const has = name => modifiers.some(item => item.attributes?.[name]);
  const hasFatha = has("fatha"), hasKasrah = has("kasrah"), hasDamma = has("damma");
  const tanwin = has("tanwin") || has("tanwin_fath") || has("tanwin_damm") || has("tanwin_kasr");
  return {
    toString: () => letter,
    attributes: {
      modifiers,
      hasFatha,
      hasOnlyKasrah: hasKasrah && !hasFatha && !hasDamma,
      hasOnlyDamma: hasDamma && !hasFatha && !hasKasrah,
      sukoon: has("sukoon"),
      tanwin,
      hasDaggerAlif: has("dagger_alif"),
      hasAnySoundingVowel: hasFatha || hasKasrah || hasDamma || tanwin,
      shadda: has("shadda"),
      hasHamza: Boolean(extra.hasHamza),
      a_dead_mother: Boolean(extra.a_dead_mother),
      madda: Boolean(extra.madda),
      madda_above: Boolean(extra.madda_above),
      alif: letter === "ا",
      yud: letter === "ي",
      waw: letter === "و",
      ...extra
    }
  };
}

function input(word, marks = {}, options = {}) {
  const letters = Array.from(word);
  const characters = letters.map((letter, index) => character(letter, marks[index] || []));
  return {
    characters,
    indices: letters.map((_, index) => index),
    letters,
    baseStem: options.baseStem || word,
    baseStemStart: options.baseStemStart ?? 0,
    fallbackStem: options.fallbackStem ?? null,
    fallbackArticleCandidate: options.fallbackArticleCandidate ?? false,
    analysis: options.analysis || { language: "ar", analyses: [] },
    article: options.article || null,
    word,
    readings: new Map(),
    jimAsZh: options.jimAsZh || false,
    constructState: options.constructState,
    taMarbutaSystem: options.taMarbutaSystem || "alternating"
  };
}

function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize).sort((a, b) =>
    JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, normalize(value[key])]));
  }
  return value;
}

const extensionRoot = process.env.AYNAYN_WEB_EXTENSION;
let oldModule = null;
if (extensionRoot) {
  const oldAdapterPath = path.join(extensionRoot, "src/lex/palestinian/urban-palestinian-datalog.js");
  const oldProgramPath = path.join(extensionRoot, "src/lex/palestinian/urban-palestinian-program.js");
  const oldConfidencePath = path.join(extensionRoot, "src/lex/tashkeel/confidence.js");
  const instrumented = fs.readFileSync(oldAdapterPath, "utf8")
    .replace('"./urban-palestinian-program.js"', JSON.stringify(pathToFileURL(oldProgramPath).href))
    .replace('"../tashkeel/confidence.js"', JSON.stringify(pathToFileURL(oldConfidencePath).href))
    .replace('const engine = createEngine({ maxProofsPerFact: 4096 });',
      'globalThis.__urbanFactCount?.(facts.length);\n    const engine = createEngine({ maxProofsPerFact: 4096 });');
  oldModule = await import("data:text/javascript;base64," + Buffer.from(instrumented).toString("base64"));
}

test("native-reference Urban Palestinian program compiles with typed FFI", () => {
  const ir = compileToIR(source, compileOptions);
  assert.ok(ir.clauses.length > 450);
});

test("native-reference Urban Palestinian adapter matches the existing Datalog adapter", {
  skip: !oldModule && "Set AYNAYN_WEB_EXTENSION to the web_extension checkout to run parity tests"
}, async () => {
  const feminine = {
    language: "ar",
    analyses: [{
      id: "school-noun",
      lemma: "مدرسة",
      stem: "مدرسة",
      root: "د ر س",
      grammar: {
        pos: "noun", gender: "feminine", number: "singular",
        derivation: "place", state: "indefinite", inflectable: true,
        cases: ["nominative"]
      }
    }]
  };
  const cases = [
    input("بيت", {
      0: [{ mark: "\u064e", fatha: true }],
      1: [{ mark: "\u0652", sukoon: true }]
    }),
    input("مدرسة", {
      3: [{ mark: "\u064e", fatha: true }]
    }, { analysis: feminine }),
    input("قلب"),
    input("الولد", {
      0: [{ mark: "\u0650", kasrah: true }],
      1: [{ mark: "\u0652", sukoon: true }]
    }, { fallbackStem: "ولد", fallbackArticleCandidate: true }),
    input("جزيرة"),
    input("كتابا", {
      3: [{ mark: "\u064b", tanwin_fath: true }]
    }, { analysis: { language: "ar", analyses: [{
      grammar: { pos: "noun", number: "singular", cases: ["accusative"], inflectable: true }
    }] } })
  ];

  const factCounts = [];
  for (const sample of cases) {
    let oldFactCount = 0;
    globalThis.__urbanFactCount = count => { oldFactCount = count; };
    const oldActions = oldModule.deriveUrbanPalestinianActions(sample);
    delete globalThis.__urbanFactCount;

    let nativeStats;
    const nativeActions = deriveUrbanPalestinianActionsNative({
      ...sample, program, foreignPredicates, foreignPredicateModes,
      onStats: stats => { nativeStats = stats; }
    });
    assert.deepEqual(normalize(nativeActions), normalize(oldActions), sample.word);
    assert.deepEqual(nativeActions, oldActions, sample.word + ": action order");
    const tuples = deriveUrbanPalestinianActionsNative({
      ...sample, program, foreignPredicates, foreignPredicateModes, provenance: "none"
    });
    assert.deepEqual(tuples, nativeActions, sample.word + ": tuple-only evaluation");
    if (sample.word === "كتابا") {
      assert.ok(nativeActions.consumes.some(row => row.rule === "accusative-tanwin-alif"));
      assert.ok(nativeActions.endingRemovals.some(row => row.rule === "productive-tanwin"));
    }
    assert.ok(nativeStats.factCount < oldFactCount,
      sample.word + ": expected fewer materialized facts (" + nativeStats.factCount + " vs " + oldFactCount + ")");
    factCounts.push({ word: sample.word, old: oldFactCount, native: nativeStats.factCount });
  }
  console.log("Urban Palestinian fact materialization:", JSON.stringify(factCounts));
});
