/*
SPDX-License-Identifier: CPAL-1.0

The contents of this file are subject to the Common Public Attribution
License Version 1.0 (the “License”); you may not use this file except in
compliance with the License. You may obtain a copy of the License at
https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla
Public License Version 1.1 but Sections 14 and 15 have been added to cover
use of software over a computer network and provide for limited attribution
for the Original Developer.
In addition, Exhibit A has been modified to be consistent with Exhibit B.

Software distributed under the License is distributed on an “AS IS” basis,
WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for
the specific language governing rights and limitations under the License.

The Original Code is AynAyn Lookup.
The Initial Developer of the Original Code is Zeev Belkin. All portions of
the code written by Zeev Belkin are Copyright (c) 2009, 2010, 2011, 2026
Zeev Belkin. All Rights Reserved.
*/
import { externalRef, createMorphAnalysis, getExternalValue } from "../../dist/index.js";
import { FixpointEngine } from "../../dist/fixpoint.js";

const atom = value => ({ kind: "atom", value: String(value) });
const string = value => ({ kind: "string", value: String(value) });
const number = value => ({ kind: "number", value: Number(value) });

function hasSingleFatha(a) {
  return a.hasFatha && !a.hasOnlyKasrah && !a.hasOnlyDamma &&
    !a.modifiers.some(m => m.attributes?.kasrah || m.attributes?.damma) &&
    !a.sukoon && !a.tanwin && !a.hasDaggerAlif;
}
function hasSingleKasrah(a) {
  return a.hasOnlyKasrah && !a.hasFatha && !a.hasOnlyDamma &&
    !a.sukoon && !a.tanwin && !a.hasDaggerAlif;
}
function hasSingleDamma(a) {
  return a.hasOnlyDamma && !a.hasFatha && !a.hasOnlyKasrah &&
    !a.sukoon && !a.tanwin && !a.hasDaggerAlif;
}
function bareMater(a) {
  return a && !a.hasAnySoundingVowel && !a.shadda && !a.hasHamza &&
    !a.hasDaggerAlif && !a.a_dead_mother && !a.madda &&
    !a.madda_above && !a.tanwin;
}

function tokenFeatures(a, reading, hasReading, last) {
  const features = Object.create(null);
  const set = (name, condition) => { if (condition) features[name] = true; };
  set("single_fatha", hasSingleFatha(a));
  set("single_kasrah", hasSingleKasrah(a));
  set("single_damma", hasSingleDamma(a));
  set("sukoon", a.sukoon);
  set("no_sukoon", !a.sukoon);
  set("shadda", a.shadda);
  set("no_shadda", !a.shadda);
  set("no_sounding_vowel", !a.hasAnySoundingVowel);
  set("no_tanwin", !a.tanwin);
  set("tanwin", a.tanwin);
  for (const { character: mark } of a.modifiers) {
    set("tanwin_fath", mark === "\u064b");
    set("tanwin_damm", mark === "\u064c");
    set("tanwin_kasr", mark === "\u064d");
  }
  set("unknown_vowel", !a.hasAnySoundingVowel && !a.sukoon && !a.tanwin && !a.hasDaggerAlif);
  set("no_hamza", !a.hasHamza);
  set("no_dagger_alif", !a.hasDaggerAlif);
  set("no_dead_mother", !a.a_dead_mother);
  set("no_madda", !a.madda);
  set("no_madda_above", !a.madda_above);
  set("bare_mater", bareMater(a));
  set("unvowelled_article", !a.hasAnySoundingVowel && !a.sukoon && !a.tanwin && !a.hasDaggerAlif);
  set("no_existing_reading", !hasReading);
  set("no_vowel_quality", !reading?.vowelQuality);
  if (last) {
    const sounding = a.modifiers.filter(m => m.attributes?.fatha || m.attributes?.kasrah ||
      m.attributes?.damma || m.attributes?.tanwin || m.attributes?.accusative ||
      /^[\u064B-\u064D]$/u.test(m.character));
    set("single_case_marker", sounding.length === 1);
    set("eligible_case_ending", !a.alif && !a.yud && !a.waw &&
      !a.hasHamza && !a.hasDaggerAlif && !a.sukoon);
  }
  return features;
}

function analysisFeatures(candidate) {
  const grammar = candidate.grammar || {};
  return {
    gender: grammar.gender || "none",
    number: grammar.number || "none",
    derivation: grammar.derivation || "none",
    root_exists: Boolean(candidate.root),
    root_starts_waw: String(candidate.root || "").startsWith("و"),
    pronoun: candidate.pronoun || "none",
    inflectable: grammar.inflectable !== false,
    has_cases: Boolean(grammar.cases?.length),
    aspect: grammar.aspect || "none",
    person: grammar.person === undefined ? "none" : String(grammar.person),
    state: grammar.state || "none",
    has_article: grammar.hasArticle === true,
    ...(candidate.stem ? { stem: candidate.stem } : {}),
    ...(candidate.root ? { root: candidate.root } : {}),
    ...(candidate.pattern ? { pattern: candidate.pattern } : {}),
    ...(candidate.suffix ? { suffix: candidate.suffix } : {}),
    ...(candidate.prefix ? { prefix: candidate.prefix } : {}),
    ...(grammar.cases?.length ? { cases: grammar.cases } : {})
  };
}

/**
 * Runs the native-reference Urban Palestinian rules.
 * TokenRef is an immutable observation view that retains the original
 * Character object as a nested source reference; MorphAnalysisRef points
 * to the word-level token and keeps each candidate analysis independent.
 */
export function deriveUrbanPalestinianActionsNative({
  program, characters, indices, letters, baseStem, baseStemStart,
  fallbackStem, fallbackArticleCandidate = false, analysis, article,
  word, readings, jimAsZh = false, constructState,
  taMarbutaSystem = "alternating", markConfidenceThreshold = 0.86,
  // This adapter is a one-shot projection: it returns action tuples and never
  // exposes proof queries or applies incremental fact updates. Avoid retaining
  // proof alternatives here; callers can opt into full provenance explicitly.
  foreignPredicates, foreignPredicateModes, provenance = "none",
  memoizePurePredicates = true, onStats
}) {
  const facts = [];
  const add = (predicate, ...args) => facts.push({
    predicate,
    args: args.map(value => value?.kind ? value :
      typeof value === "number" ? number(value) : string(value))
  });

  add("word", word);
  add("ta_marbuta_system", taMarbutaSystem === "invariant-h" ? "invariant-h" : "alternating");
  if (constructState === "construct") add("syntax_construct_state");
  else if (constructState === "absolute") add("syntax_absolute_state");
  else if (constructState === "ambiguous") add("syntax_ambiguous_state");
  else if (constructState === "unknown") add("syntax_unknown_state");
  const candidates = analysis.analyses || [];
  const resolvedState = candidates.length && candidates.every(({ grammar = {} }) =>
    ["construct", "definite", "indefinite"].includes(grammar.state));
  if (letters.at(-1) === "ة" && constructState == null && !resolvedState) add("syntax_unknown_state");

  add("base_stem", baseStem);
  if (baseStem.endsWith("ه")) add("base_stem_without_suffix", baseStem.slice(0, -1));
  if (fallbackStem) {
    add("fallback_stem", fallbackStem);
    if (fallbackStem.endsWith("ه")) add("fallback_stem_without_suffix", fallbackStem.slice(0, -1));
  }
  if (fallbackArticleCandidate) add("candidate_article");
  add("word_length", indices.length);
  if (!candidates.length) add("no_analyses");

  const wordRef = externalRef("token", { kind: "word", text: word }, "word:" + word);
  for (const [candidateIndex, candidate] of candidates.entries()) {
    const grammar = candidate.grammar || {};
    add("analysis", createMorphAnalysis({
      id: [
        "candidate", candidateIndex, candidate.id || "", candidate.lemma || "", grammar.pos || "",
        grammar.gender || "", grammar.number || "", candidate.stem || ""
      ].join(":"),
      token: wordRef,
      language: analysis.language || "ar",
      lemma: candidate.lemma,
      partOfSpeech: grammar.pos || "none",
      features: analysisFeatures(candidate),
      source: candidate.source || "MSA morphology"
    }));
  }

  const tokenRefs = indices.map((sourceIndex, position) => {
    const character = characters[sourceIndex];
    const a = character.attributes;
    const letter = letters[position];
    const beforeTaMarbuta = position === indices.length - 2 && letters.at(-1) === "ة";
    const features = tokenFeatures(a, readings.get(sourceIndex), readings.has(sourceIndex), position === indices.length - 1);
    const ref = externalRef("token", {
      kind: "character",
      sourceIndex,
      position,
      letter,
      features,
      source: externalRef("source_token", character, "source:" + sourceIndex)
    }, "char:" + position + ":" + sourceIndex);
    add("token_ref", ref);
    if (position === 0) add("first", ref);
    if (position === indices.length - 1) add("last", ref);
    if (position >= baseStemStart) add("base_stem_position", position - baseStemStart, ref);
    if (fallbackStem && position >= 2) add("fallback_stem_position", position - 2, ref);
    for (const modifier of a.modifiers) {
      const mark = modifier.character;
      const detail = modifier.attributes || {};
      const source = modifier.source || "original";
      const vowel = mark === "\u064e" ? "a" : mark === "\u0650" ? "i" :
        mark === "\u064f" ? "u" : mark === "\u064b" ? "a" :
        mark === "\u064c" ? "u" : mark === "\u064d" ? "i" : null;
      if (vowel) {
        add("vowel", ref, vowel);
        add("vowel_source", ref, vowel, source);
        if (typeof modifier.confidence === "number") {
          const corpusEvidence = source === "statistical" ||
            beforeTaMarbuta && source === "rawi_confirmed";
          if (corpusEvidence && modifier.confidence >= markConfidenceThreshold)
            add("high_confidence_vowel", ref, vowel);
        }
      }
      if (detail.sukoon || mark === "\u0652") add("sukun_source", ref, source);
    }
    return ref;
  });

  for (let p = 0; p + 1 < tokenRefs.length; p++) {
    add("next", tokenRefs[p], tokenRefs[p + 1]);
    add("previous", tokenRefs[p + 1], tokenRefs[p]);
  }
  if (jimAsZh) add("option", atom("jim_as_zh"));

  if (article?.alifIndex != null) {
    const position = indices.indexOf(article.alifIndex);
    if (position >= 0) {
      const unprefixed = position === 0 && article.prefix === "ال";
      const prefixed = position > 0 && /^(?:[وف]?[بك]|[وف])ال$/u.test(article.prefix);
      if (unprefixed) add("article", atom("unprefixed"), tokenRefs[position]);
      else if (prefixed) add("article", atom("prefixed"), tokenRefs[position]);
      if (article.sharedLam === false) add("article_assimilation_allowed");
    }
  }
  if (fallbackArticleCandidate) add("article_assimilation_allowed");
  const engine = new FixpointEngine(program, { foreignPredicates, foreignPredicateModes, provenance, memoizePurePredicates, maxProofsPerFact: 4096 });
  engine.applyChanges({ insert: facts });
  const relations = engine.evaluate();
  onStats?.({ factCount: facts.length, tokenCount: tokenRefs.length, analysisCount: candidates.length, ...engine.lastEvaluationStats });
  const rows = (name, arity) => relations.get(name + "/" + arity) ?? [];
  const index = term => getExternalValue(term, "token").sourceIndex;
  const text = term => String(term.value);
  const bool = term => term.value === "true";

  return {
    consonants: rows("consonant_action", 4).map(([p, letter, latin, rule]) => ({
      index: index(p), letter: text(letter), latin: text(latin), rule: text(rule)
    })),
    lexicalShortE: rows("lexical_short_e_action", 1).map(([p]) => index(p)),
    lexicalLongI: rows("lexical_long_i_action", 1).map(([p]) => index(p)),
    vowels: rows("vowel_action", 5).map(([p, quality, rule, from, long]) => ({
      index: index(p), quality: text(quality), rule: text(rule), from: text(from), long: bool(long)
    })),
    suffixes: rows("suffix_action", 1).map(([p]) => index(p)),
    shortO: rows("short_o_action", 4).map(([owner, waw, rule, from]) => ({
      owner: index(owner), waw: index(waw), rule: text(rule), from: text(from)
    })),
    feminineImala: rows("feminine_imala_action", 2).map(([p, from]) => ({
      index: index(p), from: text(from)
    })),
    fallbackArticle: rows("fallback_article", 1).map(([p]) => index(p)),
    articleInitial: rows("article_initial", 1).map(([p]) => index(p)),
    articleAssimilation: rows("article_assimilation", 1).map(([p]) => index(p)),
    silentTaMarbuta: rows("silent_ta_marbuta", 1).map(([p]) => index(p)),
    taMarbutaStates: rows("ta_marbuta_state", 2).map(([p, state]) => ({
      index: index(p), state: text(state)
    })),
    candidateVowels: rows("candidate_vowel", 3).map(([p, vowel, rule]) => ({
      index: index(p), vowel: text(vowel), rule: text(rule)
    })),
    consumes: rows("consume_action", 4).map(([p, rule, bracketed, annotation]) => ({
      index: index(p), rule: text(rule), bracketed: bool(bracketed), annotation: text(annotation)
    })),
    endingRemovals: rows("remove_ending_action", 2).map(([p, rule]) => ({
      index: index(p), rule: text(rule)
    })),
    finalShortening: rows("final_shortening", 4).map(([owner, carrier, quality, from]) => ({
      owner: index(owner), carrier: index(carrier), quality: text(quality), from: text(from), pluralAlif: null
    })),
    pluralShortening: rows("final_shortening_plural", 3).map(([owner, waw, alif]) => ({
      owner: index(owner), carrier: index(waw), quality: "u", from: "\u016b", pluralAlif: index(alif)
    }))
  };
}

export { atom, string, number };
