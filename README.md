# AynAyn Datalog

A JavaScript-targeting Weighted Datalog compiler and inference engine.

AynAyn Datalog is a general-purpose declarative rule engine intended for Node.js compilation and JavaScript execution in both Node.js and browsers. It originated from the need to express contextual, weighted morphophonological rules in the AynAyn multilingual text-research project, but the engine itself is language-agnostic.

## Current implementation

- Prolog-inspired parser for facts, rules, variables, compounds, lists, arithmetic, comparisons, and directives.
- Top-down reference interpreter with unification, backtracking, and a recursion-depth guard.
- Bottom-up fixpoint engine with recursive relation evaluation, duplicate-fact suppression, stratified negation, and iteration/fact limits.
- Automatic source-fact provenance, multiple proof supports, recursive propagation, absence dependencies, proof limits, and queryWithProvenance().
- Log-linear candidate ranking integrated with the fixpoint engine through candidate/1, evidence/7 or evidence/8 (optional correlation group), prior/2 and allowed/2 relations; alternative proofs are counted once, exact provenance sets and explicit correlation groups are de-duplicated.
- Predicate type declarations through predicate_type/2, parameterized list types (list(string), list(list(integer))), static rule checking, and runtime validation of base/derived/foreign results.
- Per-argument hash indexes and a selectivity-based planner for contiguous positive relation joins.
- Semi-naive fixpoint evaluation with extensional/derived predicate separation, delta variants for recursive joins, and evaluation statistics.
- External fact updates through applyChanges(): positive-program insertions propagate only new deltas; deletions retract dependent proof supports while preserving alternative derivations; programs with stratified negation conservatively rebuild after updates.
- JavaScript FFI with logical module names resolved to ES modules through build configuration: numeric foreign functions and synchronous relational foreign predicates (zero/one/multiple result tuples).
- Structured compiler IR and executable ES-module generation with statically imported FFI bindings, per-rule specialized head-projection kernels, and createEngine()/query() entrypoints.
- Browser-safe runtime entrypoint (@aynayn/datalog/runtime) without Node.js built-in dependencies.

This is an early prototype, not yet a complete or stable language implementation. Full proof trees, learned correlation coefficients, argument modes for relational FFI, dependency-directed incremental maintenance for stratified-negation programs, specialized body/join code generation, async foreign calls, and further join-planner optimization remain in development.

## Development

Requirements: Node.js 20 or later.

~~~sh
npm install
npm test
npm run build
~~~

See [SPEC.md](SPEC.md) for the evolving language and runtime specification.

## License

Mozilla Public License 2.0. See [LICENSE](LICENSE).
