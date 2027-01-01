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
- Compile-time consult/1 and consult/2 for relative .pl/JSON dependencies, static/dynamic/configurable inventories, and training-vs-production constants; recursive loading, duplicate suppression, cycle detection, source locations, and a unified AST.
- Structured compiler IR and executable ES-module generation with statically imported FFI bindings, specialized per-rule head-projection kernels, and createEngine()/query() entrypoints.
- Compile-time term_expansion/2 source macros and ordered host AST expanders.
- Browser-safe runtime entrypoint (@aynayn/datalog/runtime) without Node.js built-in dependencies.

This is an early prototype, not yet a complete or stable language implementation. Full proof trees, calibration across speaker-disjoint control sets, incremental maintenance for complex non-call negation, fully fused join loops, async foreign calls, and further join-planner optimization remain in development.

## Project origin and attribution

AynAyn Datalog was initiated by [Zeev Belkin](https://github.com/zeevVladimirBelkin) as part of the AynAyn multilingual text-research project. Zeev leads the project's architecture, language and runtime design, technical direction, and feature prioritization. Development uses AI-assisted implementation tools, including OpenAI ChatGPT and Codex, under his direction, with ongoing human review and validation.

See [AUTHORS.md](AUTHORS.md) for the project roles and development acknowledgements.

## Development

Requirements: Node.js 20 or later.

~~~sh
npm install
npm test
npm run build
~~~

File-based compilation uses compileFileToIR(path). The directives consult('relative/path.pl') and consult('facts.json') load static source and facts at compile time. `consult(Path, configurable)` and `consult(Path, mode_dependent)` resolve to static facts in production (the default) and to replaceable JSON relations in training; `consult(Path, dynamic)` always keeps a JSON inventory external. Training IR records each dynamic relation's schema and path in `dynamicConsults`. A `const/2` declaration in a configurable inventory exposes named numeric weights: production substitutes them into arithmetic expressions, while training reads the current value from the dynamic `const/2` relation. JSON objects map predicate names to arrays: scalar entries create unary facts and array entries create multi-argument facts. Strings, finite numbers, booleans, null, and nested arrays are supported as values. For a predicate whose facts contain numbers or symbolic atoms, use { "numbersOrAtoms": [1, 2, "unknown"] }; numbers remain numeric terms and strings in this form become Datalog atoms. Array entries represent multi-argument facts (e.g. [["yes", "no"], ["no", "yes"]]). The ordinary array form retains its existing interpretation, where strings are Datalog strings. In either form, individual terms can explicitly override the default: {"atom":"unknown"} is an atom and {"string":"unknown"} is a string. These objects must contain exactly one key and a string value; they also work inside multi-argument rows. The in-memory compileToIR(source) API intentionally does not resolve file directives.

~~~json
{
  "person_value1": {"numbersOrAtoms": [1, 2, 3, {"string": "unknown"}]},
  "person_value2": [1, 2, 3, {"atom": "unknown"}]
}
~~~

Here person_value1("unknown") contains a string and person_value2(unknown) contains an atom.

Start with the [Developer Guide](docs/guide.md) for a practical introduction and runnable examples. Run `npm run example:tour` for an executable feature tour. See [SPEC.md](SPEC.md) for the evolving language and runtime specification.

### Language extensions

- Structural record patterns lower to batched `ref_fields/3` projections, including nested object patterns and `record(Reference, {...})`.
- Local `predicate_mode/2` declarations provide static input/output safety and mode-aware join scheduling.
- Composite `index/3` declarations and checked `functional_dependency/4` constraints improve multi-column joins and make relation invariants explicit.
- Constructive `dif/2` disequality constraints propagate through later bindings in both interpreters and are exposed as residual query constraints.
- A bounded CLP(FD)-style layer provides `in/2`, arithmetic relations (`fd_eq/2`, comparisons, `fd_add/3`, `fd_sub/3`, `fd_mul/3`), `all_different/1` with Hall-set filtering, fixpoint propagation and explicit `labeling/1` enumeration. Residual domains are returned by queries.
- Derived Datalog relations are tabled by bottom-up fixpoint materialization. Foreign predicates explicitly declared `pure` are memoized per engine using their ground input arguments, with bounded storage and invalidation on fact updates; hit/miss/row counters are exposed in evaluation stats.
- `sequence/2` compiles character sequences into indexed `token/2` and `next/2` joins.
- `predicate_fields/2` declares readable field names for positional relations; `named/2` compiles partial named-field calls into the declared argument order with fresh variables for omitted fields.
- `finite_domain/2` declares reusable scalar domains; `in_domain/2` compiles to an ordinary unary relation, preserving normal indexing and join planning.
- Parsed terms are immutable. Structural identities of frozen terms are memoized. Each fixpoint engine also interns terms to compact numeric IDs; positional indexes and composite keys use those IDs instead of repeatedly carrying recursive structural strings. Immutable relation rows cache their ID columns in `Uint32Array` sidecars. Mutable terms are checked recursively before reusing an object-local ID, and read-only lookups never admit unknown query terms into the interner.

## License

The Datalog engine and its runtime are licensed under the Mozilla Public License 2.0. See [LICENSE](LICENSE).

The [Urban Palestinian integration example](examples/urban-palestinian/README.md) is separate from the distributed runtime package. Its AynAyn source files retain their CPAL-1.0 notices; the adapted Maknuune lexical subset remains CC BY-SA 4.0 with attribution in [facts/README.md](examples/urban-palestinian/facts/README.md). Those files are not relicensed by the engine's MPL-2.0 license.

## Packed weighted forests and span sequences

The compiler lowers span_sequence(S,E,[p(X),q(Y)]) into p(S,M,X),
q(M,E,Y), with a fresh M. The explicit form span_sequence([S,M,E],
[p(X),q(Y)]) exposes the intermediate endpoint. The nonempty list contains
positive ordinary calls with the first two span arguments omitted. This
compile-time construct is not a separately evaluated predicate, general
DCG or a runtime parser. It retains the ordinary join planner and indexes.

After relational deduction, FixpointEngine.optimizeForest accepts predicate
keys seeds (arity 3), joins (arity 5), optional thresholdJoins (arity 6)
and a positive maxCandidates limit. The corresponding relation rows are:

    seed(Node, Weight, Tag)
    join(Parent, Left, Right, Weight, Tag)
    gated_join(Parent, Left, Right, Weight, Tag, MinimumChildSum)

Names are application-selected; nodes and tags are ground terms, weights and
thresholds are finite numbers. All edges must form an acyclic graph.
Max-plus scores add each edge weight and child scores, with optional
threshold on the sum of child scores. No output score is reinserted into
recursive rules. Output contains interned node IDs, tagged edges, best
scores, bounded best proofs, limit statistics, and maxMarginals(rootIDs)
for the best score of a root proof containing each node. The ordinary
outside pass is exact within this graph regardless of top-K pruning;
thresholds use constrained reoptimization. probabilities(scores) normalizes
finite log potentials via softmax; these are not automatically calibrated.
selectWeightedSpans selects nonoverlapping groups by complete coverage,
connected coverage, score minus split cost, and fewer groups. This generic
kernel does not depend on any particular linguistic grammar.


## Experimental runtime storage modes

`FixpointEngine` accepts `relationStorage: "rows" | "columnar"` and
`substitutionStorage: "map" | "packed"`. Defaults remain `rows` and `map`.
The columnar relation backend now has a direct term-ID join path and selective
relation materialization. It was 17.3% faster on the SHAMS Palestinian/Urban
holdout, but 40.4% slower on a synthetic recursive-join matrix, so it remains
opt-in. Packed substitutions were slower on both of those workloads and remain
experimental. See [docs/performance-roadmap.md](docs/performance-roadmap.md)
for implementation details, CPU-profile findings, measured results and the
next optimization gate.


## Compile-time term expansion

The compiler exposes an ordered `TermExpansionRegistry`, analogous to Prolog's `term_expansion/2`. Host applications can register JavaScript AST expanders and pass the registry to `compileToIR()` or `compileFileToIR()`:

```ts
import { TermExpansionRegistry, compileFileToIR } from "@aynayn/datalog/compiler";

const macros = new TermExpansionRegistry().register("declare-pair", term => {
  if (term.kind !== "clause" || term.clause.head.name !== "legacy_score") return undefined;
  return ["score", "score_alias"].map(name => ({
    kind: "clause" as const,
    clause: { ...term.clause, head: { name, args: term.clause.head.args } }
  }));
});
const ir = await compileFileToIR("grammar.pl", { termExpansions: macros });
```

Declarative source macros can be loaded from `.pl` files using `:- consult("macros/score.pl", macros).`. A macro library contains only `term_expansion(Pattern, Replacement).` facts. Patterns match clause heads; replacements are one predicate head or a list of predicate heads. Pattern variables are structurally substituted, `_` is a wildcard, and each generated clause retains the original body and source location:

```prolog
% macros/score.pl
term_expansion(legacy_score(X), [score(X), score_alias(X)]).

% grammar.pl
:- consult("macros/score.pl", macros).
legacy_score(Token) :- candidate(Token), reliable(Token).
```

The source macro mode is compile-time only. Macro libraries cannot contain directives or executable rule bodies and cannot generate new consult dependencies. `compileToIR()` remains filesystem-free; source macro libraries are loaded by `compileFileToIR()`. Expanders run in registration order and repeat until stable, with default limits of 32 rounds and 10,000 terms. Cycles, invalid outputs, unbound replacement variables, and limit violations are compile errors.
