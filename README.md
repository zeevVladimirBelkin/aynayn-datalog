# AynAyn Datalog

A JavaScript-targeting Weighted Datalog compiler and inference engine.

AynAyn Datalog is a general-purpose declarative rule engine intended for Node.js compilation and JavaScript execution in both Node.js and browsers. It originated from the need to express contextual, weighted morphophonological rules in the AynAyn multilingual text-research project, but the engine itself is language-agnostic.

## Current implementation

The initial prototype includes:

- Prolog-inspired parser for facts, rules, variables, compounds, lists, arithmetic, comparisons, directives, and safe negation.
- Top-down reference interpreter with unification, backtracking, and a recursion-depth guard.
- Bottom-up fixpoint engine with recursive relation evaluation, duplicate-fact suppression, stratified negation, and iteration/fact limits.
- Numeric JavaScript foreign-function calls in arithmetic expressions, for example: Score is vowel_confidence(Token, Position).
- Logical foreign-module names resolved to ES modules through build configuration.
- Structured compiler IR, initial rule-safety and stratification checks, and JavaScript ES-module emission for IR and imported FFI bindings.
- Log-linear evidence scoring with reliability factors, provenance/evidence-ID de-duplication, hard candidate constraints, and numerically stable Softmax.
- A separate browser-safe runtime entrypoint (@aynayn/datalog/runtime) without Node.js built-in dependencies.

This is an early prototype, not yet a complete or stable language implementation. Weighted proof aggregation inside Datalog rules, weighted recursion semantics, complete type checking, async foreign calls, relational foreign predicates, indexes/join planning, and optimized rule-specialized code generation remain in development.

## Planned architecture

1. **Language** — parser, AST, declarations, and diagnostics.
2. **Compiler** — semantic analysis, dependency analysis, stratification, IR, optimization, and code generation.
3. **Runtime** — relations, joins, indexes, fixpoint evaluation, and weighted inference.
4. **FFI** — typed declarations for functions and predicates exported by named JavaScript modules.
5. **Standard library** — reusable built-in predicates and operations.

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
