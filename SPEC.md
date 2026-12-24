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
- builds foreign-function and relational foreign-predicate registries;
- emits a specialized head-projection kernel for each rule;
- imports the browser-safe FixpointEngine runtime;
- exports createEngine() and query() entrypoints.

For each rule, the generator now emits a specialized JavaScript head-projection kernel. Ground head terms are emitted as constants; variable-bearing compound/list terms are projected through the runtime reifier. The fixpoint engine invokes these kernels when constructing derived tuples. Body-goal matching, joins, recursion, and provenance propagation still use the generic runtime; specialized body evaluators, join kernels, and dead-rule elimination remain future optimizations.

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

Numeric foreign functions are available in arithmetic expressions through foreign_function/5. Relational foreign predicates are declared with foreign_predicate/4:

~~~prolog
:- foreign_module(morphology).
:- foreign_predicate(morphology, token_variants, [string, string], [pure, nondeterministic, export(tokenVariants)]).
~~~

A relational JavaScript export receives a tuple of reified Datalog terms and returns an iterable of complete argument tuples. It may reject the call (zero rows), succeed once, or produce multiple solutions. Returned tuples are unified with the original predicate arguments and validated against the declared types. Foreign predicates are join-planner barriers: preceding goals are evaluated first so input arguments can be bound before invocation. Asynchronous foreign calls are not supported.

The current FFI distinguishes numeric value-returning functions from relational predicates that may produce zero, one, or multiple solutions. Argument modes, runtime enforcement of purity/determinism declarations, and asynchronous behavior remain open design work.

## 5. Type declarations and static checking

Predicate signatures may be declared using:

~~~prolog
:- predicate_type(token, [string]).
:- predicate_type(morphology, [string, atom, number]).
~~~

Supported types include any, term, atom, string, number, integer, float, boolean, list, and recursively parameterized list types such as list(string) and list(list(integer)). Type constraints propagate through rule variables. Runtime fact insertion, derived tuples, and foreign-predicate result tuples are checked against declared predicate signatures.

The initial type checker validates declared predicate arities and argument types, checks constant facts and rule-head terms against signatures, tracks variable type constraints within a rule, and checks numeric arithmetic expressions, declared foreign-function argument/return types, and relational foreign-predicate argument types.

Undeclared application predicates remain dynamically typed. Full polymorphism, parametric types beyond lists, recursive type inference across arbitrary predicate boundaries, argument modes for relational FFI, and asynchronous foreign predicates remain future work.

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
- evidence/8 — the same fields plus an explicit correlation-group identifier for evidence known to share a dependent source/model family;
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

The Datalog program decides which contextual evidence applies; the weighted runtime performs the agreed aggregation. Alternative proof paths for one evidence tuple are treated as alternative justifications, not as independent evidence: the runtime chooses one deterministic canonical support and counts the evidence ID once.

Evidence correlation is conservative and explicit. Duplicate evidence IDs, identical non-empty provenance sets, and repeated explicit correlation groups are suppressed. Partial provenance overlap alone does not suppress an item, because two rules may share an upstream fact while still contributing distinct information. If the application knows that two signals are dependent (for example, outputs from the same model family), it should assign them the same correlation group. The correlation-group field is optional in evidence/8; evidence/7 remains supported.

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

This is conservative provenance: it records sets of source facts, not full proof trees, rule IDs, temporal validity, or algebraic provenance polynomials. The current model does not infer statistical dependence from arbitrary partially overlapping proof sets. Applications must supply explicit correlation groups when that dependence is known; learned correlation coefficients and full algebraic provenance remain future improvements.

Positive recursive cycles terminate when no new tuples or proof supports are derived, subject to configurable iteration, fact, and proof limits.

## 9. Indexes, join planning, and incremental updates

The fixpoint engine maintains per-predicate, per-argument hash indexes. Bound arguments select the smallest applicable index set.

Positive recursive rules use semi-naive evaluation. The engine separates extensional relations (which remain fully available) from derived predicates, evaluates non-recursive seed rules once per stratum, and evaluates recursive rule variants with one recursive body occurrence bound to the current delta. Earlier recursive occurrences read the previous relation snapshot; later occurrences read the full accumulated relation. Selectivity planning may reorder positive joins while preserving the per-goal delta source. The runtime exposes iterations, rule variants, candidate fact visits, and new fact/proof counts through lastEvaluationStats. Proof-support changes are also propagated through tuple deltas so provenance is not silently lost.

For contiguous pure positive relation calls, the runtime chooses the relation with the smallest estimated candidate set first. explainQueryPlan() exposes the initial planned order. Negation, arithmetic, unification, comparisons, foreign predicates, and mode-sensitive built-ins remain ordering barriers.

applyChanges() supports inserting and retracting external base facts:
- For positive programs, insertions update the base relation/index and run semi-naive evaluation from only the inserted tuples. Newly derived tuples and proof supports form subsequent deltas.
- For positive programs, deletions remove proof supports containing the deleted base-fact provenance token. A derived tuple is retained while at least one independent support remains; tuples with no remaining support are removed from relation indexes. Since provenance is propagated through every positive derivation, affected downstream supports can be invalidated without rebuilding the entire closure.
- If the program contains stratified negation, any effective update currently falls back to a full rebuild. This is necessary because changing a fact can change whether a negated condition succeeds and may require both retracting and newly deriving conclusions.

Incremental update maintenance is therefore implemented for positive programs, including recursive insertion and proof-aware deletion. Dependency-directed recomputation for programs containing negation, more compact provenance indexes, and lower-memory truth maintenance remain future work.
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

Tests currently cover parsing, safety and type errors, parameterized list types, runtime type validation, unification, rule evaluation, positive recursion, stratified negation, provenance propagation, proof limits, weighted candidate ranking, indexes and join planning, semi-naive recursive evaluation (including multi-recursive joins), update correctness under negation, numeric and relational FFI, executable module generation, specialized rule-head kernels, and the browser-safe runtime entrypoint.

## 12. Open questions

1. Argument modes and richer type schemas for relational foreign predicates.
2. Full proof trees and formal correlation semantics for overlapping evidence.
3. Dependency-directed incremental maintenance for stratified-negation programs and lower-memory truth maintenance.
4. Specialized JavaScript body and join code generation.
5. Weighted recursion beyond set-valued relations and evidence aggregation.
6. Async and nondeterministic foreign functions/predicates.
7. Incremental index maintenance and join-planner cost models.
8. Source maps and stable proof-trace formats.
