# AynAyn Datalog

A JavaScript-targeting Weighted Datalog compiler and inference engine.

AynAyn Datalog is a general-purpose declarative rule engine intended for Node.js compilation and JavaScript execution in both Node.js and browsers. It originated from the need to express contextual, weighted morphophonological rules in the AynAyn multilingual text-research project, but the engine itself is language-agnostic.

## Current implementation

- Prolog-inspired parser for facts, rules, variables, compounds, lists, arithmetic, comparisons, and directives.
- Top-down reference interpreter with unification, backtracking, and a recursion-depth guard.
- Bottom-up fixpoint engine with recursive relation evaluation, duplicate-fact suppression, stratified negation, and iteration/fact limits.
- Automatic source-fact provenance, multiple proof supports, recursive propagation, absence dependencies, proof limits, and queryWithProvenance().
- Log-linear candidate ranking integrated with the fixpoint engine through candidate/1, evidence/7, optional prior/2 and allowed/2 relations.
- Predicate type declarations through predicate_type/2 and initial static checking of facts, rule variables, arithmetic, and foreign function signatures.
- Per-argument hash indexes and a selectivity-based planner for contiguous positive relation joins.
- External fact insertion and retraction through applyChanges(); insertion resumes evaluation, while deletion safely rebuilds derived relations.
- JavaScript FFI with logical module names resolved to ES modules through build configuration.
- Structured compiler IR and executable ES-module generation with statically imported FFI bindings and createEngine()/query() entrypoints.
- Browser-safe runtime entrypoint (@aynayn/datalog/runtime) without Node.js built-in dependencies.

This is an early prototype, not yet a complete or stable language implementation. Full proof trees, correlation-aware weighted proof semantics, typed relational FFI, semi-naive incremental deletion, predicate-specialized code generation, async foreign calls, and optimized join planning remain in development.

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
