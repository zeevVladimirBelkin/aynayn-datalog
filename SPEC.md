# AynAyn Datalog — Language and Runtime Specification

**Status:** Draft, pre-implementation  
**License:** MPL-2.0

This document records the initial architectural decisions. It is not yet a complete normative language specification.

## 1. Purpose and scope

AynAyn Datalog is a general-purpose, Prolog-inspired Datalog dialect with weighted inference. It is designed to compile declarative rule programs into optimized JavaScript ES modules.

The first substantial application is contextual morphophonological transformation in AynAyn. The language and runtime must remain independent of Arabic, Hebrew, or any other particular linguistic domain.

## 2. Execution environments

- Compilation and semantic analysis run under Node.js.
- The compiler emits ordinary JavaScript ES modules.
- Generated programs must be executable in browsers and Node.js.
- The browser runtime must not require Node.js APIs or dynamic eval.
- A reference interpreter will define the semantic baseline for generated-code conformance tests.

## 3. Compilation pipeline

The intended pipeline is:

1. Parse source into an AST.
2. Perform name resolution, type checking, and semantic validation.
3. Analyze dependencies, recursion, and stratification.
4. Lower the AST into a structured JavaScript IR.
5. Optimize the IR without changing program semantics.
6. Generate specialized JavaScript ES-module code.

The IR may contain JavaScript function expressions and other executable definitions. It is therefore a JavaScript object representation, not restricted to JSON serialization. IR loading and execution are build-time operations and must only process trusted compiler output.

## 4. Foreign-function interface

Programs may declare logical foreign-module names and foreign functions/predicates. Physical module resolution belongs to build configuration, not to the Datalog source.

Conceptual example:

~~~prolog
:- foreign_module(morphology).

:- foreign_function(
    morphology,
    vowel_confidence,
    [token, position],
    float,
    [pure, deterministic]
).
~~~

The build configuration maps morphology to an ES module specifier or environment-specific implementation. A declaration may identify an export whose JavaScript name differs from the Datalog name.

The FFI must distinguish value-returning functions from relational predicates that may produce zero, one, or multiple solutions. It must define argument modes, result types, determinism, purity, error propagation, and asynchronous behavior before implementation.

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

For example, if evidence contributions yield scores equivalent to 0.90 for a candidate with /e/ and 0.10 for a candidate with /a/, the normalized candidate probabilities are 90% and 10%, respectively. The implementation must retain the unnormalized scores as well as normalized probabilities where useful for diagnostics.

### 6.2 Separate kinds of weights and confidence

The implementation must not conflate:

- **Rule/feature weight** — strength and direction of a rule or feature's contribution.
- **Input-fact reliability** — confidence in the source fact from which a rule derives evidence.
- **Evidence contribution** — the effective contribution of one activated feature/rule application.
- **Candidate score** — the sum of prior and evidence contributions before normalization.
- **Candidate probability** — the softmax-normalized value among the alternatives under consideration.

For MSA vocalization, preserve provenance rather than flattening all marks into one confidence value. Marks originally present in the input and marks supplied by unconditional rules belong to the high-reliability category; statistically inferred or otherwise predicted marks belong to a lower/secondary reliability category. Preserve probabilities supplied by a model such as Rawi where available. These reliability values are evidence about input facts, not substitutes for rule weights; rules may use them when computing their evidence contribution.

### 6.3 Evidence independence and constraints

Evidence derived from the same underlying observation, or from strongly correlated features, must not be counted repeatedly as if it were independent. The rule author or feature design must make provenance/dependencies available so the engine or application can avoid accidental double-counting.

Hard constraints are not ordinary weighted preferences and cannot be overridden by a sufficiently large score. Candidate elimination and mandatory invariants must be represented separately from soft evidence.

When evidence is insufficient to distinguish candidates confidently, the application should be able to preserve the input/MSA reading or return an explicitly uncertain result rather than forcing a dialectal choice.

### 6.4 Recursion and multiple derivations

The log-linear candidate score aggregates evidence contributions; it must not blindly add the same underlying evidence again every time a recursive rule rediscovers it. The runtime therefore needs derivation/provenance tracking or an equivalent mechanism for identifying repeated evidence and correlated derivations.

The exact operational semantics for recursive weighted evaluation, cycle handling, and duplicate-proof identity still require a formal definition. In particular, positive cycles must not cause unbounded score growth merely by repeatedly re-deriving the same support. The reference interpreter will define this behavior before optimized code generation is considered conformant.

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

The reference interpreter is the semantic oracle. For every supported program, generated JavaScript must produce equivalent relations, candidate scores, normalized probabilities, and proof explanations.

Tests will cover parsing, type errors, unification, joins, negation, recursion, stratification, weighted aggregation, evidence provenance and de-duplication, FFI behavior, code generation, and browser-runtime compatibility.

## 9. Open questions

1. Exact term and type system.
2. Formal identity of evidence/proofs for de-duplication and correlation handling.
3. Termination and convergence requirements for recursive weighted evaluation.
4. Semantics of nondeterministic and asynchronous foreign predicates.
5. Whether foreign predicates may expose indexed lookup capabilities.
6. Incremental recomputation and invalidation model.
7. Source maps and proof-trace format.
