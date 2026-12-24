# AynAyn Datalog

A JavaScript-targeting Weighted Datalog compiler and inference engine.

AynAyn Datalog is a general-purpose declarative rule engine intended for Node.js compilation and JavaScript execution in both Node.js and browsers. It originated from the need to express contextual, weighted morphophonological rules in the AynAyn multilingual text-research project, but the engine itself is language-agnostic.

## Current implementation

- Prolog-inspired parser for facts, rules, variables, compounds, lists, arithmetic, comparisons, and directives.
- Top-down reference interpreter with unification, backtracking, and a recursion-depth guard.
- Bottom-up fixpoint engine with recursive relation evaluation, duplicate-fact suppression, stratified negation, and iteration/fact limits.
- Automatic source-fact provenance, multiple proof supports, recursive propagation, indexed absence watchers for exact ground negated calls, proof limits, and queryWithProvenance().
- Log-linear candidate ranking integrated with the fixpoint engine through candidate/1, evidence/7, evidence/8 (full-correlation group) or evidence/9 (explicit correlation coefficient), prior/2 and allowed/2 relations; alternative proofs are counted once, exact provenance sets are de-duplicated, and partial correlation discounts rather than discards dependent evidence.
- Predicate type declarations through predicate_type/2, nested list types, scoped parametric type variables (for example predicate_type(pair, [T, T])), static unification across rule variables, and runtime validation of base/derived/foreign results.
- Per-argument hash indexes, dynamic selectivity planning, and compiler-generated join-selection kernels for contiguous positive relation joins.
- Semi-naive fixpoint evaluation with extensional/derived predicate separation, delta variants for recursive joins, and evaluation statistics.
- External fact updates through applyChanges(): positive-program insertions propagate only new deltas; deletions retract dependent proof supports while preserving alternative derivations; insertions into negated relations invalidate only proofs registered against the exact ground absence token; deletions under stratified negation still recompute the reverse dependency closure and affected strata.
- JavaScript FFI with logical module names resolved to ES modules through build configuration: numeric foreign functions and synchronous relational foreign predicates (zero/one/multiple result tuples), with per-argument in/out/inout modes and static input-binding checks.
- Structured compiler IR and executable ES-module generation with statically imported FFI bindings, specialized per-rule head kernels, per-body-call argument projections and tuple-unification matchers, dynamic join-selection kernels, and createEngine()/query() entrypoints.
- Browser-safe runtime entrypoint (@aynayn/datalog/runtime) without Node.js built-in dependencies.

This is an early prototype, not yet a complete or stable language implementation. Full proof trees, calibrated multivariate covariance models, tuple-level maintenance for newly enabled absences after deletions, fully fused join loops, async foreign calls, and further join-planner optimization remain in development.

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
