# AynAyn Datalog

A JavaScript-targeting Weighted Datalog compiler and inference engine.

AynAyn Datalog is a general-purpose declarative rule engine intended for Node.js compilation and JavaScript execution in both Node.js and browsers. It originated from the need to express contextual, weighted morphophonological rules in the AynAyn multilingual text-research project, but the engine itself is language-agnostic.

## Project goals

- A clearly specified Prolog-inspired Datalog dialect.
- Weighted inference with explicit, documented aggregation semantics.
- Recursive rules, stratification, and fixpoint evaluation.
- A structured JavaScript intermediate representation (IR).
- A foreign-function interface (FFI) for JavaScript ES modules.
- A reference interpreter for semantic conformance testing.
- Optimized JavaScript ES-module code generation.
- Browser-compatible runtime without a Node.js dependency.

## Planned architecture

1. **Language** — parser, AST, declarations, and diagnostics.
2. **Compiler** — semantic analysis, dependency analysis, stratification, IR, and code generation.
3. **Runtime** — relations, joins, indexes, fixpoint evaluation, and weighted inference.
4. **FFI** — typed declarations for functions and predicates exported by named JavaScript modules.
5. **Standard library** — reusable built-in predicates and operations.

## Status

**Pre-implementation / specification stage.** The language and weighted semantics are being specified before implementation. See [SPEC.md](SPEC.md).

## License

Mozilla Public License 2.0. See [LICENSE](LICENSE).
