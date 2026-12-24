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

## 6. Weighted semantics — open design

The specification must define separately:

- confidence or provenance attached to input facts;
- rule weights;
- evidence contributed by a rule application;
- aggregation of multiple proofs;
- candidate scores and any probability normalization;
- hard constraints that cannot be overridden by weights;
- behavior of weights under recursion and fixpoint evaluation.

No aggregation operator or probabilistic interpretation is normative yet. These choices must be settled before implementing weighted inference.

## 7. Core language features — planned

- typed predicates and terms;
- variables, constants, unification, and safe negation;
- joins, filters, projection, grouping, and aggregation;
- recursion and fixpoint evaluation;
- stratified negation;
- weighted evidence aggregation;
- explainability/proof traces;
- indexes and join planning.

The project will define a Datalog dialect, not attempt to implement all of Prolog.

## 8. Conformance and testing

The reference interpreter is the semantic oracle. For every supported program, generated JavaScript must produce equivalent relations, candidate scores, and proof explanations.

Tests will cover parsing, type errors, unification, joins, negation, recursion, stratification, weighted aggregation, FFI behavior, code generation, and browser-runtime compatibility.

## 9. Open questions

1. Exact term and type system.
2. Whether weights are log-scores, probabilities, costs, or a pluggable algebra.
3. Aggregation semantics for multiple proofs and duplicate derivations.
4. Termination and convergence requirements for weighted recursion.
5. Semantics of nondeterministic and asynchronous foreign predicates.
6. Whether foreign predicates may expose indexed lookup capabilities.
7. Incremental recomputation and invalidation model.
8. Source maps and proof-trace format.
