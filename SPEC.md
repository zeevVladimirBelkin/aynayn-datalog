# AynAyn Datalog — Language and Runtime Specification

**Status:** Draft, prototype in progress
**License:** MPL-2.0

This document records the current architecture and prototype behavior. It is not yet a complete normative language specification.

## 1. Purpose and scope

AynAyn Datalog is a general-purpose, Prolog-inspired Datalog dialect with weighted inference. It compiles declarative rule programs into JavaScript ES modules.

The first substantial application is contextual morphophonological transformation in AynAyn. The language and runtime remain independent of Arabic, Hebrew, or any other linguistic domain.

## 2. Execution environments

- Compilation and semantic analysis run under Node.js.
- Generated programs are ordinary JavaScript ES modules.
- Generated programs can use the browser-safe runtime entrypoint.
- The runtime does not require Node.js APIs or dynamic eval.
- A top-down reference interpreter and a bottom-up fixpoint engine provide complementary semantic/testing paths.

## 3. Compilation pipeline and code generation

The intended pipeline is:

1. Parse source into an AST.
2. Perform name resolution, type checking, and semantic validation.
3. Analyze dependencies, recursion, and stratification.
4. Lower the AST into a structured JavaScript IR.
5. Optimize the IR without changing program semantics.
6. Generate specialized JavaScript ES-module code.

The IR is a JavaScript object representation and is not restricted to JSON. It may eventually contain function expressions and other executable definitions. IR loading and execution are build-time operations and must only process trusted compiler output.

The current code generator emits an executable ES module that:
- embeds the structured program IR;
- statically imports declared foreign JavaScript modules;
- builds a foreign-function registry;
- imports the browser-safe FixpointEngine runtime;
- exports createEngine() and query() entrypoints.

This is executable generated code, but it is not yet rule-specialized machine code: rule evaluation still uses the generic runtime. Predicate-specific compiled evaluators, join-specialized functions, and dead-rule elimination remain future optimizations.

## 4. Foreign-function interface

Programs may declare logical foreign-module names and foreign functions. Physical module resolution belongs to build configuration, not to the Datalog source.

Example:

~~~prolog
:- foreign_module(morphology).

:- foreign_function(
    morphology,
    vowel_confidence,
    [string, number],
    float,
    [pure, deterministic, export(vowelConfidence)]
).

:- predicate_type(token, [string]).

score(Token, Confidence) :-
    token(Token),
    Confidence is vowel_confidence(Token, 2).
~~~

The build configuration maps morphology to an ES module specifier or environment-specific implementation. A declaration may identify an export whose JavaScript name differs from the Datalog name.

The synchronous prototype supports numeric foreign functions in arithmetic expressions. Async calls and relational foreign predicates are not yet supported by the evaluators.

The FFI must ultimately distinguish value-returning functions from relational predicates that may produce zero, one, or multiple solutions. It must define argument modes, result types, determinism, purity, error propagation, and asynchronous behavior.

## 5. Type declarations and static checking

Predicate signatures may be declared using:

~~~prolog
:- predicate_type(token, [string]).
:- predicate_type(morphology, [string, atom, number]).
~~~

Supported primitive types currently include any, term, atom, string, number, integer, float, boolean, and list.

The initial type checker validates declared predicate arities and argument types, checks constant facts and rule-head terms against signatures, tracks variable type constraints within a rule, and checks numeric arithmetic expressions and declared foreign-function argument/return types.

Undeclared application predicates remain dynamically typed. Full polymorphism, parametric list types, recursive type inference across predicate boundaries, typed relational FFI declarations, and runtime validation of all external inputs remain future work.

## 6. Built-in predicate interface

The runtime must support application-specific predicates that expose structured data, including:

- token and word boundaries, text, positions, and segmentation;
- individual letters, vowels, long vowels, shadda, sukun, and adjacency;
- morphological analyses, lemmas, roots, parts of speech, inflectional features, clitics, prefixes, stems, and suffixes;
- provenance and confidence of individual vowel marks;
- confidence and validity of morphological analyses, words, and complete tokens;
- sentence and clause membership, dependency relations, heads, dependents, grammatical roles, agreement, and syntactic distance.

The core engine must not hard-code linguistic implementations. Applications provide domain-specific built-ins through the FFI or runtime registrations.

## 7. Weighted semantics

### 7.1 Log-linear candidate scoring

Evidence supporting a candidate contributes additively to its score:

\[
S(v) = b_v + \sum_i w_i f_i(v)
\]

The scores of competing candidates are converted into normalized probabilities with softmax:

\[
P(v) = \frac{e^{S(v)}}{\sum_j e^{S(v_j)}}
\]

Independent weak signals can accumulate and jointly outweigh a single weak preference. This is not max-weight aggregation: selecting only the strongest proof would discard corroborating evidence.

A score is not itself a probability. A score difference of \(\ln(9)\) produces normalized probabilities of 90% and 10% for two candidates.

### 7.2 Datalog evidence interface

The fixpoint engine integrates scoring through derived relations:

- candidate/1 — candidate terms to rank;
- evidence/7 — candidate, evidence ID, feature, rule weight, feature value, input reliability, explicit provenance list;
- optional prior/2 — candidate and prior score;
- optional allowed/2 — candidate and hard true/false constraint.

Example:

~~~prolog
candidate(pal_e).
candidate(pal_a).

evidence(pal_e, input_vowel, source_mark, 1.0, 1.0, 0.98, [mark_12]).
evidence(pal_a, model_vowel, model_prediction, 0.8, 1.0, 0.55, [rawi_42]).

prior(pal_e, 0.0).
prior(pal_a, 0.0).

allowed(pal_e, true).
allowed(pal_a, true).
~~~

Call FixpointEngine.rankCandidates({ candidates: "candidate/1", evidence: "evidence/7", prior: "prior/2", allowed: "allowed/2" }) to obtain candidate terms, scores, probabilities, and accepted evidence IDs.

The Datalog program decides which contextual evidence applies; the weighted runtime performs the agreed aggregation.

### 7.3 Separate kinds of weights and confidence

Do not conflate:

- **Rule/feature weight** — strength and direction of a rule's contribution.
- **Input-fact reliability** — confidence in the source fact.
- **Evidence contribution** — the effective contribution of one activated rule/feature.
- **Candidate score** — prior plus evidence contributions.
- **Candidate probability** — softmax-normalized score among alternatives.

For MSA vocalization, preserve provenance rather than flattening all marks into one confidence value. Marks originally present in the input and marks supplied by unconditional rules belong to the high-reliability category; statistically inferred or otherwise predicted marks belong to a lower/secondary reliability category. Preserve model probabilities such as Rawi confidence where available. These are reliability values about input facts, not substitutes for rule weights.

### 7.4 Constraints and uncertainty

Hard constraints cannot be overridden by a sufficiently large score. Candidate elimination and mandatory invariants are represented separately from soft evidence.

When evidence is insufficient to distinguish candidates confidently, an application should preserve the input/MSA reading or return an explicitly uncertain result rather than force a dialectal choice.

## 8. Proof provenance and recursion

The fixpoint engine stores source-fact provenance and multiple proof supports for derived relation tuples. Provenance propagates through joins and recursive rules. Successful stratified negation records an absence dependency. queryWithProvenance() exposes bindings with their proof sources.

The engine bounds the number of supports retained per fact (configurable through maxProofsPerFact; default 128) to control combinatorial growth. Identical support sets are de-duplicated. The weighted candidate API combines explicit evidence provenance with automatically tracked proof supports, so distinct derivations can contribute while repeated/correlated sources can be suppressed.

This is conservative provenance: it records sets of source facts, not full proof trees, rule IDs, temporal validity, or algebraic provenance polynomials. The current first-overlap de-duplication policy may discard partially overlapping but genuinely independent evidence; a more expressive correlation model is a future improvement.

Positive recursive cycles terminate when no new tuples or proof supports are derived, subject to configurable iteration, fact, and proof limits.

## 9. Indexes, join planning, and incremental updates

The fixpoint engine maintains per-predicate, per-argument hash indexes. Bound arguments select the smallest applicable index set.

For contiguous pure positive relation calls, the runtime chooses the relation with the smallest estimated candidate set first. explainQueryPlan() exposes the initial planned order. Negation, arithmetic, unification, comparisons, and mode-sensitive built-ins remain ordering barriers.

applyChanges() supports inserting and retracting external base facts:
- insertion updates the relevant relation/index and resumes fixpoint evaluation;
- deletion rebuilds derived relations and provenance from remaining base facts, which is necessary to avoid stale recursive or negation-dependent conclusions.

Deletion is therefore correct but currently uses full recomputation. Semi-naive delta propagation, dependency-directed invalidation, and incremental deletion maintenance remain future optimizations.

## 10. Core language features — planned

- typed predicates and terms;
- variables, constants, unification, and safe negation;
- joins, filters, projection, grouping, and aggregation;
- recursion and fixpoint evaluation;
- stratified negation;
- log-linear weighted evidence aggregation;
- explainability/proof traces, including evidence provenance;
- indexes and join planning;
- incremental recomputation.

The project defines a Datalog dialect, not a complete implementation of Prolog.

## 11. Conformance and testing

The top-down reference interpreter and bottom-up fixpoint engine provide complementary semantic checks. Generated modules are tested by importing them and executing queries through the runtime.

Tests currently cover parsing, safety and type errors, unification, rule evaluation, positive recursion, stratified negation, provenance propagation, proof limits, weighted candidate ranking, indexes and join planning, incremental insertion/deletion, FFI loading, executable module generation, and the browser-safe runtime entrypoint.

## 12. Open questions

1. Typed relational foreign predicates and runtime input validation.
2. Full proof trees and formal correlation semantics for overlapping evidence.
3. Semi-naive delta evaluation and dependency-directed deletion maintenance.
4. Predicate-specialized JavaScript code generation.
5. Weighted recursion beyond set-valued relations and evidence aggregation.
6. Async and nondeterministic foreign functions/predicates.
7. Incremental index maintenance and join-planner cost models.
8. Source maps and stable proof-trace formats.
