# AynAyn Datalog ? Developer Guide

A practical guide to the current implementation. This is an evolving Prolog-inspired Datalog dialect, **not full Prolog**. For exact semantics and open questions see [SPEC.md](../SPEC.md). For a runnable sample see [the feature tour](../examples/feature-tour/README.md); run `npm run example:tour` from the repository root.

## 1. Architecture and execution model

AynAyn Datalog separates declarative rules from the JavaScript application that supplies data and integrations. The compiler runs in Node.js and emits ordinary ES modules. The generated program uses the browser-safe runtime; browser execution does not require Node.js built-ins.

Two execution paths are available:

- `ReferenceInterpreter`: top-down reference evaluator, useful for focused semantic checks and small programs.
- `FixpointEngine`: bottom-up engine for recursive closure, indexed joins, stratified negation, provenance, incremental updates, weighted ranking, and weighted-forest optimization.

Use the engine when you need recursive materialization or incremental maintenance. Use generated modules when compilation should happen at build time rather than application startup. The runtime package entrypoint is `@aynayn/datalog/runtime`; compiler APIs are imported from `@aynayn/datalog/compiler` in Node.js build tooling.

## 2. Quick start

Requirements: Node.js 20 or later.

```sh
npm ci
npm test
```

Minimal program:

```js
import { parse } from "@aynayn/datalog/runtime";
import { FixpointEngine } from "@aynayn/datalog/runtime";

const program = parse(`
  parent(alice, bob). parent(bob, carol).
  ancestor(X, Y) :- parent(X, Y).
  ancestor(X, Y) :- parent(X, Z), ancestor(Z, Y).
`);
const engine = new FixpointEngine(program);
const rows = engine.query("ancestor(alice, X)");
console.log(rows.map(row => row.bindings.X.value)); // ["bob", "carol"]
```

A query is a goal string. Results have a `bindings` object keyed by variable name. Each binding is a Datalog `Term`, not a raw JavaScript value: atoms have `{ kind: "atom", value: "alice" }`, strings have `{ kind: "string", value: "Alice" }`, numbers have `{ kind: "number", value: 42 }`; compounds and lists retain their structure.

## 3. Core language

### Facts, rules, variables, unification

```prolog
person(alice).
parent(alice, bob).
adult(X) :- person(X), age(X, Years), Years >= 18.
```

A rule head is true when every body goal succeeds. Commas mean conjunction. Variables begin with uppercase letters or `_`; lowercase identifiers are atoms. Repeated variables enforce equality; each `_` is an independent wildcard. Terms include atoms, strings, finite numbers, compounds (`analysis(noun, singular)`) and lists (`[a, b, c]`). Unification is structural.

### Recursion and fixpoint evaluation

```prolog
edge(a, b). edge(b, c). edge(c, d).
reach(X, Y) :- edge(X, Y).
reach(X, Y) :- edge(X, Z), reach(Z, Y).
```

Recursive and mutually recursive positive rules are evaluated to a fixpoint. The engine uses semi-naive delta variants so each round focuses on newly derived tuples rather than reprocessing the entire closure.

### Stratified negation

```prolog
person(alice). person(bob).
blocked(bob).
eligible(X) :- person(X), not blocked(X).
```

Negated calls must be ground when evaluated. Negative dependency cycles are rejected; negation is stratified, not unrestricted Prolog negation-as-failure. Positive goals before a negation bind its variables. Simple ground-call negation has tuple-directed incremental invalidation; more complex non-call negation uses broader dependency recomputation.

### Arithmetic and comparisons

```prolog
line_total(Qty, UnitPrice, Total) :-
  Total is Qty * UnitPrice,
  Total >= 0.
```

Arithmetic uses `is` and comparison operators. Variables used in arithmetic expressions must already be bound. Numeric foreign functions can be called inside arithmetic expressions. Relational constraints such as `fd_add/3` are different: they can propagate information in multiple directions.

### Disequality and finite-domain constraints

`dif/2` posts constructive structural disequality. If terms could still unify, the constraint remains active and is rechecked after later bindings:

```prolog
valid_pair(X, Y) :- dif(X, Y).
```

This differs from `\=/2`, which tests non-unifiability at the point it is called. A bounded CLP(FD)-style subset is available:

```prolog
solution(A, B, C) :-
  in(A, [1, 2, 3, 4]), in(B, [1, 2, 3, 4]), in(C, [1, 2, 3, 4]),
  all_different([A, B, C]),
  fd_add(A, B, C),
  labeling([A, B, C]).
```

Supported binary constraints: `fd_eq/2`, `fd_neq/2`, `fd_lt/2`, `fd_le/2`, `fd_gt/2`, `fd_ge/2`; arithmetic relations: `fd_add/3`, `fd_sub/3`, `fd_mul/3`. `all_different/1` uses singleton and Hall-set filtering; `labeling/1` explicitly enumerates remaining values. Domains are finite safe integers (up to 4096 values per `in/2` domain). This is not a general solver: no unbounded domains, reified constraints, arbitrary nonlinear expressions, or global optimization search. Queries can return residual `constraints` and `finiteDomains`.

### Compounds and lists

Use compounds for structured logical terms and lists for ordered collections, feature bundles, or provenance identifiers:

```prolog
analysis(noun, features(gender(feminine), number(singular))).
path([start, middle, finish]).
```

The language does not automatically provide every familiar Prolog list predicate; consult the implemented built-ins and tests before relying on a predicate such as `member/2`.

## 4. Declarations for checking and planning

### Predicate types

```prolog
:- predicate_type(token, [string]).
:- predicate_type(parent, [atom, atom]).
:- predicate_type(word_text, [ref(word), string]).
:- predicate_type(words, [list(string)]).
:- predicate_type(pair, [T, T]).
```

Types include `any`, `term`, `atom`, `string`, `number`, `integer`, `float`, `boolean`, `list`, and nominal references such as `ref(token)`. Nested lists and scoped type variables are supported. Signature variables are instantiated freshly per predicate use; repeated variables within one signature must agree. Declared facts, derived tuples and foreign results are checked. Undeclared application predicates remain dynamically typed.

### Predicate modes

```prolog
:- predicate_mode(lookup, [in, out]).
:- predicate_mode(update, [inout, in]).
```

`in` requires a ground input; `out` produces a binding; `inout` requires an input and may constrain it further; `any` may be input or output. The compiler checks arity and source-order safety. The planner does not move a call ahead of the goal that supplies its input. Modes validate a calling convention; they do not alter the relation's logical meaning.

### Composite indexes and functional dependencies

```prolog
:- index(morph_analysis, 5, [1, 2]).
:- functional_dependency(lemma, 3, [1, 2], [3]).
```

Index positions are one-based. Single-column hash indexes are automatic; a declared composite index can serve calls that bind all indexed columns. A functional dependency is a checked invariant: here `(arg1,arg2)` determines `arg3`. The engine validates initial/derived facts and external updates, rejecting conflicts before mutating base facts. Do not declare a dependency unless it is true for every valid state.

### Named fields for wide relations

```prolog
:- predicate_fields(morph_analysis, [token, lemma, pos, gender, number]).
feminine_noun(Token, Lemma) :-
  named(morph_analysis, {token: Token, lemma: Lemma, pos: noun, gender: feminine}).
```

Omitted fields become fresh variables. Unknown or duplicate field names and inconsistent local arities are compile errors. `named/2` lowers to an ordinary positional call before planning; it does not introduce a runtime tuple format.

### Finite domains

```prolog
:- finite_domain(person, [first, second, third]).
valid_person(P) :- in_domain(P, person).
```

`in_domain/2` expands at compile time to a generated indexed unary relation. It is distinct from the numeric constraint `in/2`.

### Token sequences and spans

`sequence/2` is a compile-time macro over `token(Position, Value)` and `next(Position, NextPosition)` relations:

```prolog
pair_at(Start) :- sequence(Start, ["a", "b"]).
```

The list must be nonempty; `_` is an independent wildcard. The macro expands into ordinary indexed joins; it is not a general DCG or runtime parser.

`span_sequence/3` is a similar compile-time construct for span grammars:

```prolog
constituent(Start, End, A, B) :-
  span_sequence(Start, End, [left_part(A), right_part(B)]).
```

A fresh intermediate endpoint is introduced. The explicit form `span_sequence([Start, Middle, End], [left_part(A), right_part(B)])` exposes that endpoint. Only positive ordinary calls are supported in the sequence list.

## 5. Source files, JSON facts, and learned parameters

### `consult/1` and source layout

File-based compilation uses `compileFileToIR(entryFile, options)`. Paths are relative to the file containing the directive:

```prolog
:- consult("facts/lexicon.json").
:- consult("rules/common.pl").
```

`.pl` files contribute clauses/directives; JSON files contribute facts. Loading is recursive, duplicate files are loaded once, dependency cycles are rejected, and source locations retain their originating file. `compileToIR(source)` is filesystem-free and rejects `consult`; use `compileFileToIR()` for file trees.

### JSON fact conventions

A JSON object maps predicate names to arrays. A scalar item creates a unary fact; a nested row creates a multi-argument fact. In the ordinary form, strings become Datalog strings, finite numbers become numeric terms, booleans and `null` become atoms, and nested arrays become Datalog lists:

```json
{
  "token_text": ["hello", "world"],
  "edge": [["a", "b"], ["b", "c"]],
  "position": [["hello", 0], ["world", 1]]
}
```

For numeric values and symbolic atoms, use `numbersOrAtoms`. Numbers remain numbers; strings become atoms:

```json
{
  "person_value": { "numbersOrAtoms": [1, 2, 3, "unknown"] },
  "category_mapping": {
    "numbersOrAtoms": [[1, "unknown"], ["yes", "no"]]
  }
}
```

Individual terms can override the default explicitly:

```json
{
  "mixed": [{ "atom": "unknown" }, { "string": "unknown" }],
  "mixed_rows": {
    "numbersOrAtoms": [[1, { "string": "unknown" }], [{ "atom": "yes" }, "no"]]
  }
}
```

`{"atom":"..."}` and `{"string":"..."}` must contain exactly one key and a string value. `numbersOrAtoms` accepts only finite numbers, strings, and those explicit typed terms; it is not a general JSON object serializer.

### Static, dynamic, and mode-dependent consult

The second `consult/2` argument controls whether fact values are embedded in the compiled program:

| Directive | Production | Training | Purpose |
|---|---|---|---|
| `consult("x.json")` / `consult("x.json", static)` | Static | Static | Fixed program facts |
| `consult("x.json", dynamic)` | Dynamic | Dynamic | Always externally supplied facts |
| `consult("x.json", configurable)` | Static | Dynamic | Replaceable during training, fixed in production |
| `consult("x.json", mode_dependent)` | Static | Dynamic | Alias for `configurable` |

`buildMode` defaults to `"production"`:

```js
const productionIR = await compileFileToIR("grammar/main.pl");
const trainingIR = await compileFileToIR("grammar/main.pl", { buildMode: "training" });
```

Dynamic consult currently accepts JSON only. The compiler validates the file and records its relative path and relation schema in `ProgramIR.dynamicConsults`; it does **not** emit a filesystem loader. The host training/runtime pipeline must read the JSON and supply the dynamic relation facts. Dynamic relation names must be unique and must not collide with static relations. A host can load a manifest-listed JSON inventory with the exported `loadProgramFile()` helper, then merge its fact clauses into the compiled program before constructing the engine:

```js
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { compileFileToIR, loadProgramFile } from "@aynayn/datalog/compiler";
import { FixpointEngine } from "@aynayn/datalog/runtime";

const entry = fileURLToPath(new URL("./grammar/main.pl", import.meta.url));
const ir = await compileFileToIR(entry, { buildMode: "training" });
const dynamicClauses = [];
for (const item of ir.dynamicConsults ?? []) {
  const inventory = await loadProgramFile(resolve(dirname(entry), item.path));
  dynamicClauses.push(...inventory.clauses);
}
const engine = new FixpointEngine({ ...ir, clauses: [...ir.clauses, ...dynamicClauses] });
```

This illustrates the host responsibility: the compiler records which files/relations are dynamic, while the application decides when to reload them and supplies their ground fact clauses. For repeated updates to an existing engine, use `applyChanges()` with ground tuples instead of rebuilding the engine.

### Named numeric constants and learned weights

Keep weights in a configurable JSON inventory, separate from `.pl` rules:

```json
{
  "const": {
    "numbersOrAtoms": [
      ["object_bonus", 1.25],
      ["unknown_case_penalty", -0.8]
    ]
  }
}
```

Use names directly in arithmetic expressions:

```prolog
score(Candidate, Score) :-
  candidate(Candidate),
  Score is object_bonus + unknown_case_penalty.
```

In production, values are substituted into arithmetic expressions and `const/2` facts are removed from runtime relations. In training, references become normal `const(Name, Value)` relation calls so the host can supply updated values without recompiling rules. Names must be unique and values finite numbers. Unknown names, duplicate declarations, malformed values, and non-finite numbers are compile errors. A standalone static `const(Name, Number).` is also a compile-time constant.

### Compile-time term expansion (`term_expansion/2`)

Source macros are loaded explicitly:

```prolog
:- consult("macros/compatibility.pl", macros).
legacy_score(Token) :- candidate(Token), reliable(Token).
```

The macro file contains only `term_expansion(Pattern, Replacement).` facts:

```prolog
term_expansion(legacy_score(X), [score(X), score_alias(X)]).
```

Patterns match clause heads; named variables are structurally substituted and `_` is a wildcard. A replacement may be one predicate head or a list of heads. Generated clauses retain the original body and source location. Macro libraries cannot contain directives or executable rule bodies, nor generate new consult dependencies. `consult(Path, macros)` is not a runtime fact-loading mode.

Host JavaScript AST expanders are also supported:

```js
import { TermExpansionRegistry, compileToIR } from "@aynayn/datalog/compiler";
const macros = new TermExpansionRegistry().register("legacy", term => {
  if (term.kind !== "clause" || term.clause.head.name !== "old_name") return undefined;
  return [{ kind: "clause", clause: {
    ...term.clause, head: { name: "new_name", args: term.clause.head.args }
  }}];
});
const ir = compileToIR("old_name(X) :- seed(X).", { termExpansions: macros });
```

An expander returns `undefined` to preserve, `[]` to remove, or an array of replacement AST terms. Expanders run in registration order and repeat until stable. Defaults: 32 rounds and 10,000 terms. Cycles, invalid outputs, unbound replacement variables, and limit violations fail compilation. Source macro files require `compileFileToIR()`; `compileToIR()` remains filesystem-free.

## 6. JavaScript integration and foreign predicates

### Numeric foreign functions

A foreign function returns one scalar value and can be used in arithmetic:

```prolog
:- foreign_module(morphology).
:- foreign_function(morphology, vowel_confidence,
                    [string, number], float,
                    [pure, deterministic, export(vowelConfidence)]).

score(Token, Confidence) :-
  token(Token),
  Confidence is vowel_confidence(Token, 2).
```

The Node.js build configuration maps the logical module name to a JS module:

```js
const options = { foreignModules: { morphology: "./lib/morphology.js" } };
```

`export(Name)` maps a Datalog name to a differently named JS export. Argument and return types are checked; functions used in arithmetic must return finite numbers.

### Relational foreign predicates

Use a foreign predicate when JS returns zero, one, or many tuples:

```prolog
:- foreign_module(morphology).
:- foreign_predicate(morphology, token_variants, [string, string],
                     [pure, nondeterministic, mode([in, out]), export(tokenVariants)]).
variant(Token, Normalized) :- token(Token), token_variants(Token, Normalized).
```

The JS export receives a tuple of Datalog terms and returns an iterable of complete argument tuples. `mode([in, out])` requires the first argument to be bound and allows the second to be produced. The compiler checks input binding and the runtime checks it again. Foreign calls are synchronous join-planner barriers; async foreign predicates are unsupported.

`pure` is a semantic promise: the result relation for given inputs must remain unchanged during an engine snapshot and must not depend on time, call count, hidden mutable state, or side effects. Pure deterministic predicates are memoized per engine. A pure nondeterministic enumerator additionally needs `table` to cache its complete finite answer relation. The cache is bounded and cleared after actual base-fact changes.

### Opaque references to host objects

Do not flatten large, mutable, or identity-bearing JS objects into ordinary facts. Wrap them in a nominal opaque reference:

```js
import { externalRef, getExternalValue } from "@aynayn/datalog/runtime";
const token = { text: "??????", start: 0, end: 5 };
const tokenRef = externalRef("token", token, "token-42");
console.assert(getExternalValue(tokenRef, "token") === token);
```

Logical equality and indexes use the nominal type and ID; the original JS object remains attached. Supply an explicit stable ID when independently created wrappers or fact updates must refer to the same object. References are runtime values, not serializable persistent IDs.

### `ref_field/3`, `ref_fields/3`, and structural records

The runtime exports `referenceField` and `referenceFields` for use as relational FFI implementations named `ref_field/3` and `ref_fields/3`. They read own enumerable data properties only; inherited properties and accessors/getters are ignored. `ref_field/3` reads one bound field or enumerates fields. `ref_fields/3` projects multiple fields in one call and returns them as `values(...)`.

A compiler structural record pattern lowers to a batched `ref_fields/3` projection:

```prolog
:- foreign_module(datalog_refs).
:- foreign_predicate(datalog_refs, ref_fields,
                     [ref(object), list(atom), term],
                     [pure, deterministic, mode([in, in, out])]).

feminine_noun(Token, Analysis) :-
  analysis(Token, Analysis),
  Analysis = { partOfSpeech: noun, features: { gender: feminine } }.
```

This is a body pattern, not a fact literal or rule-head constructor. Nested records require nested opaque references. Missing fields make the pattern fail. The application must supply the declared JS export. The explicit form `record(Reference, { field: Value })` is available when a relation yields a reference directly.

`createMorphAnalysis()` is a language-neutral typed reference model containing an ID, `ref(token)`, language, optional lemma/POS, and an extensible feature map. Language-specific categories belong in that map rather than in the core engine.

## 7. Weighted inference

### Candidate/evidence relations

Rules derive candidates and evidence; the engine combines evidence in log-score space and applies softmax normalization:

```prolog
candidate(pal_e). candidate(pal_a).
evidence(pal_e, source_e, input_vowel, 1.0, 1.0, 0.95, [mark_1]).
evidence(pal_a, source_a, input_vowel, 1.0, 1.0, 0.25, [mark_1]).
evidence(pal_e, morphology, morphology, 0.8, 1.0, 0.9, [analysis_7]).
prior(pal_e, 0.0). prior(pal_a, 0.0).
allowed(pal_e, true). allowed(pal_a, true).
```

```js
const ranked = engine.rankCandidates({
  candidates: "candidate/1",
  evidence: "evidence/7",
  prior: "prior/2",       // optional
  allowed: "allowed/2"    // optional hard filter
});
```

The candidate relation is arity 1. Evidence is arity 7, 8, 9, or 10, with columns:

1. candidate ID;
2. evidence ID;
3. feature/signal name;
4. log-linear weight;
5. evidence value;
6. reliability in `[0, 1]`;
7. provenance source list;
8. optional correlation group;
9. optional group correlation coefficient;
10. optional `correlation(EvidenceId, Coefficient)` pairs.

A contribution is `weight * value * reliability`. Duplicate evidence IDs and duplicate provenance sets are de-duplicated. Correlation groups discount evidence that should not be treated as independent. `allowed(Candidate, false)` excludes a candidate regardless of score; `prior/2` supplies an optional log prior. Results contain score, normalized probability, selected evidence IDs, and original candidate term. Softmax probabilities are relative scores, not automatically calibrated real-world probabilities. Calibration must be evaluated on held-out data. `rankCandidates()` requires full provenance.

### Correlation estimation

`estimatePairwiseCorrelations()` and `estimateCorrelationMatrix()` estimate dependencies between evidence signals from held-out samples. Each sample has a unique `sampleId` and a map of numeric signal values; missing observations may be `null`/`undefined`. Shrinkage reduces unstable small-sample estimates. The matrix estimator uses listwise-complete observations and identity shrinkage to produce a positive-semidefinite matrix. `estimateCorrelationGroups()` can cluster sufficiently correlated signals. These helpers estimate evidence dependence; they do not train the model's rule weights.

### Weighted forests and span selection

For an acyclic parse forest, derive `seed/3`, `join/5`, and optionally `gated_join/6` relations:

```prolog
seed(leaf_noun, 0.7, noun).
join(noun_phrase, leaf_noun, leaf_adj, 0.4, np).
gated_join(clause, noun_phrase, verb_phrase, 0.2, clause, 0.5).
```

```js
const forest = engine.optimizeForest({
  seeds: "seed/3", joins: "join/5",
  thresholdJoins: "gated_join/6", // optional
  maxCandidates: 8
});
```

Rows are `seed(Node, Weight, Tag)`, `join(Parent, Left, Right, Weight, Tag)`, and `gated_join(Parent, Left, Right, Weight, Tag, MinimumChildSum)`. Node/tag values must be ground, weights and thresholds finite, and the graph acyclic. Max-plus scoring adds edge weights and child scores. Results include best scores, bounded best proofs, and `maxMarginals(rootIDs)` for the best root proof containing each node. `probabilities(scores)` applies softmax but does not calibrate it.

`selectWeightedSpans(start, end, choices, splitCost)` is a separate dynamic-programming helper for non-overlapping spans. It prioritizes complete coverage, connected coverage, score minus split cost, and fewer groups. It is not itself a grammar parser.

## 8. Provenance, explanations, and incremental updates

### Proof provenance

The default engine tracks source-fact provenance and alternative proof supports:

```js
const answers = engine.query("ancestor(alice, X)");
const proofs = engine.queryWithProvenance("ancestor(alice, X)");
// proof entries include `bindings` and a `provenance` source-ID list
```

`query()` returns unique answers; `queryWithProvenance()` enumerates proof supports. Provenance is also used by weighted ranking and proof-aware deletion.

### Incremental updates

Insert/delete ground base facts without reconstructing the engine:

```js
const atom = value => ({ kind: "atom", value });
const result = engine.applyChanges({
  insert: [{ predicate: "edge", args: [atom("c"), atom("d")] }],
  delete: [{ predicate: "edge", args: [atom("a"), atom("b")] }]
});
console.log(result); // counts plus the recomputation strategy
```

Positive insertions propagate new deltas. Deletions retract supports that depend on the removed fact; a derived tuple remains while an independent support exists. For simple ground-call negation, exact absence watchers wake only rules that tested that call. Complex non-call negation uses dependency-directed recomputation. Updates are validated before mutation; facts must be ground and satisfy declared types and functional dependencies.

### Provenance-free mode

For tuple-only batch workloads:

```js
const engine = new FixpointEngine(program, { provenance: "none" });
```

This omits proof storage, disables `queryWithProvenance()` and `rankCandidates()`, and uses full closure rebuilds after updates. Default `"full"` mode preserves proof queries, weighted ranking, and proof-aware incremental deletion.

## 9. Compilation and generated modules

### In-memory compilation

```js
import { compileToIR, emitJavaScriptModule } from "@aynayn/datalog/compiler";
const source = "parent(alice, bob). ancestor(X,Y) :- parent(X,Y).";
const options = { runtimeModule: "@aynayn/datalog/runtime" };
const ir = compileToIR(source, options);
const javascript = emitJavaScriptModule(ir, options);
```

`compileToIR()` parses and validates a source string, expands registered host macros and static constants, and returns a structured `ProgramIR`. It cannot read files; a `consult` directive requires `compileFileToIR()`.

### File-based compilation

```js
import { compileFileToIR, emitJavaScriptModule } from "@aynayn/datalog/compiler";
import { writeFile } from "node:fs/promises";

const ir = await compileFileToIR("src/grammar/main.pl", { buildMode: "production" });
const options = { runtimeModule: "@aynayn/datalog/runtime" };
await writeFile("build/grammar.mjs", emitJavaScriptModule(ir, options));
```

`compileFileToIR()` resolves nested consults and source macro files relative to the declaring file. `emitJavaScriptModule()` emits an ES module with `createEngine()` and `query()` entrypoints, static FFI imports, and specialized rule-head projection kernels. When FFI is declared, pass the `foreignModules` mapping to both compiler and emitter. `runtimeModule` defaults to `@aynayn/datalog/runtime`.

### Which execution path?

- `ReferenceInterpreter`: top-down reference behavior for focused tests.
- `FixpointEngine`: recursive closure, indexes, provenance, updates, weighted ranking, and forest optimization.
- Generated module: pay compilation cost during build; load a ready-to-run module in the application.

## 10. Runtime options and diagnostics

```js
const engine = new FixpointEngine(program, {
  maxIterations: 1000,
  maxFacts: 100_000,
  maxProofsPerFact: 128,
  provenance: "full",
  relationStorage: "rows",
  substitutionStorage: "map"
});
console.log(engine.lastEvaluationStats);
```

`lastEvaluationStats` reports fixpoint iterations, rule variants, candidate facts examined, new facts/proofs, compiled head evaluations, and pure-predicate memoization hits/misses/rows. Measure on the real workload before changing storage settings. `relationStorage: "columnar"` and `substitutionStorage: "packed"` are experimental; `rows` and `map` remain defaults. Their performance is workload-dependent; see [performance roadmap](performance-roadmap.md).

## 11. Current boundaries and limitations

- This is a Datalog dialect, not complete Prolog.
- Negation is stratified; negative dependency cycles are rejected.
- Foreign calls are synchronous.
- The finite-domain solver is a bounded CLP(FD)-style subset, not a general constraint solver.
- `sequence/2`, `span_sequence/3`, `named/2`, `in_domain/2`, structural record patterns, and term expansion are compile-time constructs.
- Dynamic JSON consult records a manifest; the host must load and supply dynamic facts.
- Softmax outputs are not calibrated probabilities without held-out calibration.
- Weighted-forest inputs must be acyclic.
- Complex non-call negation uses a broader recomputation path.
- The language/compiler are evolving; check [SPEC.md](../SPEC.md) for current semantics and open questions.

## 12. More examples

- [Feature tour](../examples/feature-tour/README.md) ? executable examples of recursion, negation, finite domains, weighted ranking, incremental updates, and opaque references.
- [Urban Palestinian integration](../examples/urban-palestinian/README.md) ? larger application example covering grammar organization, JSON inventories, JS adapters, morphology, and benchmarking. Its lexical data has separate licensing; read its README and facts README before reuse.
- [Language/runtime specification](../SPEC.md) ? detailed behavior and implementation status.
