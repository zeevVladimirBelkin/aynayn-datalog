# AynAyn Datalog — Language and Runtime Specification

**Status:** Draft, prototype in progress
**License:** MPL-2.0

This document records the initial architectural decisions and current prototype behavior. It is not yet a complete normative language specification.

## 1. Purpose and scope

AynAyn Datalog is a general-purpose, Prolog-inspired Datalog dialect with weighted inference. It is designed to compile declarative rule programs into optimized JavaScript ES modules.

The first substantial application is contextual morphophonological transformation in AynAyn. The language and runtime must remain independent of Arabic, Hebrew, or any other particular linguistic domain.

## 2. Execution environments

- Compilation and semantic analysis run under Node.js.
- The compiler emits ordinary JavaScript ES modules.
- Generated programs must be executable in browsers and Node.js.
- The browser runtime must not require Node.js APIs or dynamic eval.
- A top-down reference interpreter and a bottom-up fixpoint engine provide complementary semantic/testing paths.

## 3. Compilation pipeline

The intended pipeline is:

1. Parse source into an AST.
2. Perform name resolution, type checking, and semantic validation.
3. Analyze dependencies, recursion, and stratification.
4. Lower the AST into a structured JavaScript IR.
5. Optimize the IR without changing program semantics.
6. Generate specialized JavaScript ES-module code.

The IR may contain JavaScript function expressions and other executable definitions. It is therefore a JavaScript object representation, not restricted to JSON serialization. IR loading and execution are build-time operations and must only process trusted compiler output.

The current code generator emits an executable ES module containing the structured program IR and statically imported foreign-function bindings. It does not yet emit specialized rule-evaluation functions.

## 4. Foreign-function interface

Programs may declare logical foreign-module names and foreign functions/predicates. Physical module resolution belongs to build configuration, not to the Datalog source.

Conceptual example:

~~~prolog
:- foreign_module(morphology).

:- foreign_function(
    morphology,
    vowel_confidence,
    [string, number],
    float,
    [pure, deterministic, export(vowelConfidence)]
).

score(Token, Confidence) :-
    Confidence is vowel_confidence(Token, 2).
~~~

The build configuration maps morphology to an ES module specifier or environment-specific implementation. A declaration may identify an export whose JavaScript name differs from the Datalog name.

The prototype supports synchronous numeric foreign functions in arithmetic expressions. It loads ES-module exports and makes them available to both evaluators. Async calls and nondeterministic foreign predicates are declared as future capabilities, not yet supported by the synchronous evaluators.

The FFI must ultimately distinguish value-returning functions from relational predicates that may produce zero, one, or multiple solutions. It must define argument modes, result types, determinism, purity, error propagation, and asynchronous behavior.

## 5. Built-in predicate interface

The runtime must support built-ins that expose structured application data, including:

- token and word boundaries, text, positions, and segmentation;
- individual letters, vowels, long vowels, shadda, sukun, and adjacency;
- morphological analyses, lemmas, roots, parts of speech, inflectional features, clitics, prefixes, stems, and suffixes;
- provenance and confidence of individual vowel marks;
- confidence and validity of morphological analyses, words, and complete tokens;
- sentence and clause membership, dependency relations, heads, dependents, grammatical roles, agreement, and syntactic distance.

The core engine must not hard-code linguistic implementations. Applications provide domain-specific built-ins through the FFI.

## 6. Weighted semantics

### 6.1 Log-linear candidate scoring

The agreed aggregation model is log-linear. Evidence supporting a candidate contributes additively to its score:

\[
S(v) = b_v + \sum_i w_i f_i(v)
\]

where:

- \(v\) is a candidate analysis or output;
- \(b_v\) is its optional prior/bias;
- \(f_i(v)\) is a feature or evidence contribution supporting (or opposing) that candidate;
- \(w_i\) is the corresponding feature/rule weight.

The scores of competing candidates are converted into normalized probabilities with softmax:

\[
P(v) = \frac{e^{S(v)}}{\sum_j e^{S(v_j)}}
\]

Thus independent weak signals can accumulate and jointly outweigh a single weak preference. This is deliberately not max-weight aggregation: selecting only the strongest proof would discard useful corroborating evidence.

For example, if two candidates have scores whose difference is \(\ln(9)\), their normalized probabilities are 90% and 10%, respectively. A score itself is not a probability.

The prototype implements this candidate-scoring operation as a separate runtime utility. It is not yet integrated into Datalog proof evaluation.

### 6.2 Separate kinds of weights and confidence

The implementation must not conflate:

- **Rule/feature weight** — strength and direction of a rule or feature's contribution.
- **Input-fact reliability** — confidence in the source fact from which a rule derives evidence.
- **Evidence contribution** — the effective contribution of one activated feature/rule application.
- **Candidate score** — the sum of prior and evidence contributions before normalization.
- **Candidate probability** — the softmax-normalized value among the alternatives under consideration.

For MSA vocalization, preserve provenance rather than flattening all marks into one confidence value. Marks originally present in the input and marks supplied by unconditional rules belong to the high-reliability category; statistically inferred or otherwise predicted marks belong to a lower/secondary reliability category. Preserve probabilities supplied by a model such as Rawi where available. These reliability values are evidence about input facts, not substitutes for rule weights; rules may use them when computing their evidence contribution.

### 6.3 Evidence independence and constraints

Evidence derived from the same underlying observation, or from strongly correlated features, must not be counted repeatedly as if it were independent. The prototype skips repeated evidence IDs and evidence items whose provenance overlaps an already accepted item for the same candidate. The first contribution wins; this conservative policy is an initial implementation choice and may be refined.

Hard constraints are not ordinary weighted preferences and cannot be overridden by a sufficiently large score. Candidate elimination and mandatory invariants must be represented separately from soft evidence.

When evidence is insufficient to distinguish candidates confidently, the application should be able to preserve the input/MSA reading or return an explicitly uncertain result rather than forcing a dialectal choice.

### 6.4 Recursion and multiple derivations

The log-linear candidate score aggregates evidence contributions; it must not blindly add the same underlying evidence again every time a recursive rule rediscovers it. The runtime therefore needs derivation/provenance tracking or an equivalent mechanism for identifying repeated evidence and correlated derivations.

The fixpoint engine currently implements set semantics for relation tuples, positive recursion, and stratified negation. It does not yet track proof provenance or perform weighted proof aggregation. Positive cycles terminate when no new tuples are derived, subject to configurable iteration and fact limits. Weighted recursive inference remains an open design and implementation area.

## 7. Core language features — planned

- typed predicates and terms;
- variables, constants, unification, and safe negation;
- joins, filters, projection, grouping, and aggregation;
- recursion and fixpoint evaluation;
- stratified negation;
- log-linear weighted evidence aggregation;
- explainability/proof traces, including evidence provenance;
- indexes and join planning.

The project will define a Datalog dialect, not attempt to implement all of Prolog.

## 8. Conformance and testing

The top-down reference interpreter and bottom-up fixpoint engine provide cross-checking opportunities. Generated JavaScript must eventually produce equivalent relations, candidate scores, normalized probabilities, and proof explanations.

Tests currently cover parsing, safety errors, unification, rule evaluation, positive recursion, stratified negation, negative-cycle rejection, weighted candidate scoring, evidence provenance and de-duplication, FFI loading and calls, code generation, and the browser-safe runtime entrypoint.

## 9. Open questions

1. Exact term and type system.
2. Formal identity of evidence/proofs for de-duplication and correlation handling.
3. Weighted proof aggregation and recursive weighted inference.
4. Semantics of nondeterministic and asynchronous foreign predicates.
5. Whether foreign predicates may expose indexed lookup capabilities.
6. Incremental recomputation and invalidation model.
7. Source maps and proof-trace format.
