# AynAyn Datalog

A JavaScript-targeting Weighted Datalog compiler and inference engine.

AynAyn Datalog is a general-purpose declarative rule engine intended for Node.js compilation and JavaScript execution in both Node.js and browsers. It originated from the need to express contextual, weighted morphophonological rules in the AynAyn multilingual text-research project, but the engine itself is language-agnostic.

## Current implementation

- Prolog-inspired parser for facts, rules, variables, compounds, lists, arithmetic, comparisons, and directives.
- Top-down reference interpreter with unification, backtracking, and a recursion-depth guard.
- Bottom-up fixpoint engine with recursive relation evaluation, duplicate-fact suppression, stratified negation, and iteration/fact limits.
- Automatic source-fact provenance, multiple proof supports, recursive propagation, indexed absence watchers for exact ground negated calls, proof limits, and queryWithProvenance(). Optional tuple-only evaluation (provenance: "none") for deterministic batch queries avoids proof storage; full provenance remains the default.
- Log-linear candidate ranking integrated with the fixpoint engine through candidate/1, evidence/7–10, prior/2 and allowed/2 relations; evidence/10 carries pairwise multivariate correlations, while alternative proofs are counted once and exact provenance sets are de-duplicated.
- Held-out pairwise and multivariate correlation estimators, including a listwise-complete, identity-shrunk positive-semidefinite correlation matrix and adapters for weighted evidence scoring.
- Predicate type declarations through predicate_type/2, nested list types, scoped parametric type variables (for example predicate_type(pair, [T, T])), rule-local inference through nested list variables and variable-to-variable unification, an occurs-check against recursive types, and runtime validation of base/derived/foreign results.
- Per-argument hash indexes, dynamic selectivity planning, and low-allocation join evaluation with streaming candidate iteration.
- Semi-naive fixpoint evaluation with extensional/derived predicate separation, delta variants for recursive joins, and evaluation statistics.
- External fact updates through applyChanges(): positive-program insertions propagate only new deltas; deletions retract dependent proof supports while preserving alternative derivations; simple ground-call negation uses exact absence-token watchers for both insertions and deletions, waking only rules that tested the changed absence; complex negation retains dependency-closure recomputation.
- Opaque, nominally typed host-object references (ref(Type)) that preserve AynAyn Token/Word object identity without copying or serializing objects; references can flow through facts, unification, indexes, queries, and synchronous FFI.
- Generic ref_field/3 and ref_fields/3 relational FFI helpers for safe host-object access and heterogeneous multi-field projection, plus a language-neutral MorphAnalysis reference model with extensible feature maps.
- JavaScript FFI with logical module names resolved to ES modules through build configuration: numeric foreign functions and synchronous relational foreign predicates (zero/one/multiple result tuples), with per-argument in/out/inout modes and static input-binding checks.
- Compile-time consult/1 for relative .pl and JSON fact files, with recursive loading, duplicate suppression, cycle detection, source-file locations, and a unified AST.
- Structured compiler IR and executable ES-module generation with statically imported FFI bindings, specialized per-rule head-projection kernels, and createEngine()/query() entrypoints.
- Browser-safe runtime entrypoint (@aynayn/datalog/runtime) without Node.js built-in dependencies.

This is an early prototype, not yet a complete or stable language implementation. Full proof trees, calibration across speaker-disjoint control sets, incremental maintenance for complex non-call negation, fully fused join loops, async foreign calls, and further join-planner optimization remain in development.

## Development

Requirements: Node.js 20 or later.

~~~sh
npm install
npm test
npm run build
~~~

File-based compilation uses compileFileToIR(path). The directive consult('relative/path.pl') or consult('facts.json') is expanded at compile time only. JSON objects map predicate names to arrays: scalar entries create unary facts and array entries create multi-argument facts. Strings, finite numbers, booleans, null, and nested arrays are supported as values. The in-memory compileToIR(source) API intentionally does not resolve file directives.

See [SPEC.md](SPEC.md) for the evolving language and runtime specification.

### Language extensions

- Structural record patterns lower to batched `ref_fields/3` projections, including nested object patterns and `record(Reference, {...})`.
- Local `predicate_mode/2` declarations provide static input/output safety and mode-aware join scheduling.
- Composite `index/3` declarations and checked `functional_dependency/4` constraints improve multi-column joins and make relation invariants explicit.
- Constructive `dif/2` disequality constraints propagate through later bindings in both interpreters and are exposed as residual query constraints.
- A bounded CLP(FD)-style layer provides `in/2`, arithmetic relations (`fd_eq/2`, comparisons, `fd_add/3`, `fd_sub/3`, `fd_mul/3`), `all_different/1` with Hall-set filtering, fixpoint propagation and explicit `labeling/1` enumeration. Residual domains are returned by queries.
- Derived Datalog relations are tabled by bottom-up fixpoint materialization. Foreign predicates explicitly declared `pure` are memoized per engine using their ground input arguments, with bounded storage and invalidation on fact updates; hit/miss/row counters are exposed in evaluation stats.
- `sequence/2` compiles character sequences into indexed `token/2` and `next/2` joins.

## License

The Datalog engine and its runtime are licensed under the Mozilla Public License 2.0. See [LICENSE](LICENSE).

The [Urban Palestinian integration example](examples/urban-palestinian/README.md) is separate from the distributed runtime package. Its AynAyn source files retain their CPAL-1.0 notices; the adapted Maknuune lexical subset remains CC BY-SA 4.0 with attribution in [facts/README.md](examples/urban-palestinian/facts/README.md). Those files are not relicensed by the engine's MPL-2.0 license.
