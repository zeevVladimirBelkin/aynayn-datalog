# AynAyn Datalog — Language and Runtime Specification

**Status:** Draft, prototype in progress
**License:** MPL-2.0

This document records the current architecture and prototype behavior. It is not yet a complete normative language specification.

## 1. Purpose and scope

AynAyn Datalog is a general-purpose, Prolog-inspired Datalog dialect with weighted inference. It compiles declarative rule programs into JavaScript ES modules.

The first substantial application is contextual morphophonological transformation in AynAyn. The language and runtime remain independent of Arabic, Hebrew, or any other linguistic domain.

## 2. Execution environments

- Compilation and semantic analysis run under Node.js.
- Generated programs are ordinary JavaScript ES modules.
- Generated programs can use the browser-safe runtime entrypoint.
- The runtime does not require Node.js APIs or dynamic eval.
- A top-down reference interpreter and a bottom-up fixpoint engine provide complementary semantic/testing paths.

## 3. Compilation pipeline and code generation

The intended pipeline is:

1. Parse source into an AST.
2. Perform name resolution, type checking, and semantic validation.
3. Analyze dependencies, recursion, and stratification.
4. Lower the AST into a structured JavaScript IR.
5. Optimize the IR without changing program semantics.
6. Generate specialized JavaScript ES-module code.

The IR is a JavaScript object representation and is not restricted to JSON. It may eventually contain function expressions and other executable definitions. IR loading and execution are build-time operations and must only process trusted compiler output.

The current code generator emits an executable ES module that:
- embeds the structured program IR;
- statically imports declared foreign JavaScript modules;
- builds foreign-function and relational foreign-predicate registries and their mode metadata;
- emits a specialized head-projection kernel for each rule;
- imports the browser-safe FixpointEngine runtime;
- exports createEngine() and query() entrypoints.

For each rule, the generator emits a specialized JavaScript head-projection kernel. Ground head terms are emitted as constants; variable-bearing compound/list terms are projected through the runtime reifier. Body-goal projection and tuple-matcher kernels, as well as generated wrappers around the join-selection loop, were prototyped and benchmarked but removed: they added dispatch/allocation overhead and did not consistently improve throughput. Body calls therefore use the shared runtime reifier, hash-index lookup, and unifier. The runtime planner dynamically chooses the most selective eligible positive relation call using current bindings and delta status; negation, arithmetic, comparisons, built-ins, and foreign predicates remain ordering barriers. Goal continuations use a bit mask for rules with up to 30 body goals, avoiding a fresh remainder array at each step; longer rules retain the general array fallback. Candidate tuples are streamed from relation indexes instead of first materializing a result array. Fully fused join loops and cost-specialized index probes remain possible future optimizations, but are not justified until repeatable benchmarks show a clear benefit.

### 3.1 Compile-time source loading

compileFileToIR(entryFile, options) is the Node.js file-based compilation entrypoint. It expands consult directives before semantic analysis and code generation. Paths are resolved relative to the file containing the directive. Static `consult(Path)` and `consult(Path, static)` load `.pl` and `.json` dependencies into one AST. `consult(Path, dynamic)` accepts JSON only, validates the file at build time, records its relative path and relation schema in `ProgramIR.dynamicConsults`, and leaves fact values external. `consult(Path, mode_dependent)` and `consult(Path, configurable)` resolve to dynamic in `buildMode: "training"` and static in `buildMode: "production"` (the default). Dynamic relation names must be unique and must not collide with static relations. Runtime code supplies dynamic fact values separately; generated modules do not include a filesystem loader.

A configurable JSON inventory may declare numeric weights as `const/2` facts using the `numbersOrAtoms` representation. In production, `const(Name, Number)` facts are removed from runtime relations and bare arithmetic symbols with matching names are substituted by numeric literals. In training, the names are recorded in the dynamic consult manifest and each reference in an arithmetic expression is lowered to a normal `const(Name, Value)` relation call. Duplicate names, malformed declarations, unknown symbols, and non-finite values are compile errors. A standalone static `const/2` fact is also a compile-time constant. `compileToIR(source)` supports static constants but remains filesystem-free and rejects consult directives.

A JSON property value is normally an array. Each scalar array entry creates a unary fact; each array entry creates a fact whose elements are its arguments. Strings become Datalog strings, finite numbers become numeric terms, booleans become true/false atoms, null becomes the null atom, and nested arrays become Datalog lists. For a predicate whose arguments are finite numbers or symbolic atoms, the property may instead be an object containing exactly one numbersOrAtoms array. Numbers become numeric terms and strings become Datalog atoms in that form (for example, { "person_value": { "numbersOrAtoms": [1, 2, "unknown"] } }). Each array entry represents a multi-argument fact, whose arguments must be finite numbers, strings converted to atoms, or explicit typed terms. In either declaration form, a one-key object {"atom":"unknown"} or {"string":"unknown"} explicitly produces the corresponding atom or string term, overriding the default. The value must be a JSON string; extra keys and other objects are rejected. The ordinary array form retains its existing interpretation, including string terms and explicit terms in nested lists. This convention also permits a list-valued argument by nesting its array inside a row array.

The loader resolves canonical paths, loads each file once, detects active dependency cycles, and records the originating file and approximate source location on each clause. Non-consult directives are retained and validated normally. The source-string compileToIR() API does not access the filesystem and rejects consult/1; use compileFileToIR() for file-based programs.

### 3.2 Structural patterns, modes, indexes, and sequences

The compiler supports four source-level constructs that lower to ordinary Datalog goals or runtime index metadata. They do not add language-specific behavior to the engine.

**Structural record patterns.** In a rule body, an object-shaped term such as `analysis(Id, { partOfSpeech: Pos, features: { gender: "feminine", number: "singular" } })` matches own enumerable data fields on the referenced host object. The compiler lowers each record projection to `ref_fields/3`, using one batched projection per record level. Nested records require nested opaque references. The helper deliberately ignores inherited properties and accessors; missing fields make the pattern fail. The program must declare `ref_fields/3` as a relational foreign predicate with input modes for the reference and field-name list and an output mode for the `values(...)` tuple. The equivalent explicit form is `record(Reference, { field: Value })`, useful when the relation yielding the reference is unary. Structural records are body patterns only; they are not Datalog fact literals or rule-head constructors.

**Predicate modes.** `:- predicate_mode(Name, [in, out, ...]).` declares one mode per argument for a local predicate. `in` requires a ground argument before invocation; `out` declares produced bindings; `inout` requires a ground input and may further constrain it; `any` may be either input or output. The compiler checks mode arity and variable safety in source order. The runtime join planner does not move an `in`/`inout` call ahead of the goal that supplies its input. Modes are declarations of the relation's intended calling convention; they do not change its logical result set.

**Indexes and functional dependencies.** `:- index(Name, Arity, [Positions]).` declares a composite hash index using one-based argument positions. Single-column indexes are maintained automatically; declared composite indexes are used when all indexed positions are bound. `:- functional_dependency(Name, Arity, [DeterminantPositions], [DependentPositions]).` asserts that equal determinant tuples must have equal dependent tuples. The engine checks the constraint for initial facts, derived tuples, and batch insertions; a rejected update is validated before the base-fact store is mutated. Deletions update both composite indexes and dependency state. These declarations are semantic assertions, not speculative optimizer hints: declare a dependency only when it is true for every valid relation state.

**Sequence patterns.** `sequence(Start, [Item1, Item2, ...])` is a compile-time macro for character/token relations: it expands to `token(Position, Item)` and `next(Position, NextPosition)` goals for each adjacent item. The first argument is the starting position; each list item is matched against the corresponding token value. `_` is treated as an independent wildcard at each position. At least one item is required. The expansion happens before safety analysis, stratification, and code generation, so the runtime executes ordinary indexed relation joins.


**Named relation fields.** `:- predicate_fields(Name, [field, ...]).` declares the positional field order of a local relation. `named(Name, {field: Value, ...})` is a positive-call macro: supplied fields are placed in the declared positions and omitted fields become fresh variables. Unknown and duplicate fields are rejected; if local clauses for the relation exist, their arity must match the declaration. The macro expands before safety analysis and join planning to an ordinary relation call, so it adds no runtime dispatch or tuple representation. It is intended for wide relations where positional calls are difficult to review.

**Reusable finite domains.** `:- finite_domain(Name, [Value, ...]).` declares a nonempty set of distinct ground scalar values (atoms, strings or numbers). `in_domain(Value, Name)` expands at compile time to a generated unary relation `__domain_Name(Value)` backed by one fact per domain value. It therefore participates in ordinary relation indexes, mode planning, recursion and both interpreters; it is not the numeric CLP(FD) constraint `in/2`. Generated relation names are reserved and conflicting user relations are rejected. Domain names are compile-time identifiers; unknown names and malformed domains are errors.


**Constructive disequality constraints.** `dif(Left, Right)` posts a structural disequality constraint. If the terms are already identical under the current substitution, the branch fails. If they cannot unify, the constraint is already satisfied. If they could still become equal, the pair is retained and rechecked after every subsequent binding; a binding that makes the terms identical rejects that branch, while a binding that makes them non-unifiable discharges the constraint. This works recursively for atoms, strings, numbers, compounds, lists and opaque references. Unlike `\=`, `dif/2` is safe to call before its arguments are ground. It is a built-in constraint, not a relation or dependency edge, and forms a join-planner barrier: preceding positive goals may bind its variables, but calls are not reordered across it. Both the reference interpreter and fixpoint engine implement the same semantics. Query results expose any still-residual pairs in the optional `constraints` field. **Finite-domain and arithmetic constraints.** `in(Variable, [Integer, ...])` restricts an integer variable to a finite, non-empty set of safe integers (maximum 4096 values per declared domain). The arithmetic relations `fd_eq/2`, `fd_neq/2`, `fd_lt/2`, `fd_le/2`, `fd_gt/2`, and `fd_ge/2` post binary constraints. `fd_add/3`, `fd_sub/3`, and `fd_mul/3` post the relations `A+B=C`, `A-B=C`, and `A*B=C`. These relations propagate supported values between finite domains and also check fully ground numeric operands. `all_different([X, ...])` posts pairwise disequalities and applies singleton and Hall-set filtering; Hall subsets are exhaustively checked for scopes of up to 12 variables. `labeling([X, ...])` explicitly enumerates the remaining finite-domain assignments, propagating after each binding. It fails if a listed variable has no finite domain. Constraint propagation iterates until no domain changes or the branch fails. Both interpreters implement the same semantics, and residual domains are returned in the optional `finiteDomains` query-result field. These facilities provide a deliberately bounded CLP(FD)-style subset: there are no unbounded integer domains, reified constraints, arbitrary nonlinear expressions, global optimization/search heuristics, or a general-purpose solver. `dif/2` remains the structural disequality constraint for non-numeric terms.

## 4. Foreign-function interface

Programs may declare logical foreign-module names and foreign functions. Physical module resolution belongs to build configuration, not to the Datalog source.

Example:

~~~prolog
:- foreign_module(morphology).

:- foreign_function(
    morphology,
    vowel_confidence,
    [string, number],
    float,
    [pure, deterministic, export(vowelConfidence)]
).

:- predicate_type(token, [string]).

score(Token, Confidence) :-
    token(Token),
    Confidence is vowel_confidence(Token, 2).
~~~

The build configuration maps morphology to an ES module specifier or environment-specific implementation. A declaration may identify an export whose JavaScript name differs from the Datalog name.

Numeric foreign functions are available in arithmetic expressions through foreign_function/5. Relational foreign predicates are declared with foreign_predicate/4:

~~~prolog
:- foreign_module(morphology).
:- foreign_predicate(morphology, token_variants, [string, string], [pure, nondeterministic, export(tokenVariants)]).
~~~

A relational JavaScript export receives a tuple of reified Datalog terms and returns an iterable of complete argument tuples. It may reject the call (zero rows), succeed once, or produce multiple solutions. Returned tuples are unified with the original predicate arguments and validated against the declared types. Foreign predicates are join-planner barriers: preceding goals are evaluated first so input arguments can be bound before invocation. Asynchronous foreign calls are not supported.

The optional mode([in, out, inout]) option declares one mode per argument. in and inout arguments must be ground before invocation; out arguments may be unbound and are populated by returned tuples (a pre-bound out argument acts as a unification constraint). The compiler statically rejects unbound variables in in/inout positions and treats out positions as produced bindings. The runtime repeats the input-groundness check, including for programs constructed without the compiler. Argument type expressions accept recursively parameterized list(Type) forms such as list(list(string)) and opaque reference types such as ref(token), including nested forms such as list(ref(token)). Foreign functions receive the original host object for a ref(Type) argument; foreign predicates receive the opaque reference Term and can unwrap it with getExternalValue(). Omitting mode preserves legacy behavior through any modes. Purity/determinism declarations are still descriptive and are not yet enforced.

## 5. Type declarations and static checking

Predicate signatures may be declared using:

~~~prolog
:- predicate_type(token, [string]).
:- predicate_type(morphology, [string, atom, number]).
~~~

Supported types include any, term, atom, string, number, integer, float, boolean, list, and nominal opaque references written as ref(Type), for example ref(token), ref(word), or ref(language_profile). Reference types are application-defined and language-neutral; the engine does not impose Arabic, Aramaic, or other linguistic fields on the referenced object. Reference types can be nested in list types. Predicate signatures may also contain scoped type variables, for example predicate_type(pair, [T, T]) or predicate_type(wrapped, [T, list(T)]). Each predicate use instantiates its signature variables freshly, then unifies repeated variables across that signature's arguments and across shared rule variables. This provides rank-one parametric polymorphism for predicate declarations, including nested list and reference types. Runtime fact insertion, derived tuples, and foreign-predicate result tuples are checked against declared predicate signatures with the same per-tuple type-variable unification.

An opaque reference Term stores a nominal type, a stable application-supplied ID (or a process-local ID assigned by externalRef()), and the original host object. Logical equality and indexing use only the nominal type and ID; the object is never deep-compared or JSON-serialized. The same host object wrapped repeatedly without an explicit ID receives the same process-local ID. Applications should supply explicit stable IDs when references must survive independently created wrappers or incremental fact updates. The parser does not construct reference literals: host objects enter through application APIs or foreign predicates. getExternalValue(term, expectedType?) returns the original object after checking the nominal type.

The type checker validates declared predicate arities and argument types, checks constant facts and rule-head terms against signatures, creates rule-local type variables for unconstrained variables, and propagates constraints through nested list elements and variable-to-variable unification. An occurs-check rejects recursive type equations. It also checks numeric arithmetic expressions, declared foreign-function argument/return types, and relational foreign-predicate argument types. The broad term type accepts arbitrary Datalog terms but is not treated as a string, number, or list when validating concrete values.

Undeclared application predicates remain dynamically typed. Higher-rank polymorphism, type constructors beyond lists and references, global type inference across arbitrary predicate boundaries, and asynchronous foreign predicates remain future work. Relational FFI argument modes are described in section 4.

## 6. Built-in predicate interface

The runtime must support application-specific predicates that expose structured data, including:

- token and word boundaries, text, positions, and segmentation;
- individual letters, vowels, long vowels, shadda, sukun, and adjacency;
- morphological analyses, lemmas, roots, parts of speech, inflectional features, clitics, prefixes, stems, and suffixes;
- provenance and confidence of individual vowel marks;
- confidence and validity of morphological analyses, words, and complete tokens;
- sentence and clause membership, dependency relations, heads, dependents, grammatical roles, agreement, and syntactic distance.

The core engine must not hard-code linguistic implementations. Applications provide domain-specific built-ins through the FFI or runtime registrations.

### 6.1 Opaque references and morphological analyses

The runtime exports `referenceField`, a reusable relational foreign predicate implementing `ref_field(Reference, Field, Value)`. Declare it with `foreign_predicate(module, ref_field, [ref(any), atom, term], [pure, nondeterministic, mode([in, out, out]), export(referenceField)])`; map the logical module to `@aynayn/datalog/runtime` in build configuration (or to an application module that re-exports this helper). A bound Field reads that property; an unbound Field enumerates the object's own enumerable data properties. Only own data properties are exposed: inherited properties and accessors/getters are ignored, so field lookup does not execute application code. Primitive values map to Datalog strings, numbers, and true/false/null atoms; arrays map recursively to Datalog lists; nested objects become opaque `ref(object)` references; an existing external reference is preserved. Unsupported values and circular arrays are rejected. The companion ref_fields(Reference, Names, Values) projects several fields at once; Names is a ground list of atoms and Values is a values(...) compound, allowing heterogeneous strings, numbers, booleans, lists, and references without imposing homogeneous list element types. The projection fails if any requested own data property is absent.

The runtime also exports `createMorphAnalysis()` and the `MorphAnalysisData` / `MorphAnalysisRef` types. A morphological analysis is a separate immutable `ref(morph_analysis)` linked to its source `ref(token)`. Its common envelope contains an ID, language code, optional lemma and part of speech, a source label, and an extensible `features` record. Feature names and values are not prescribed by the engine: language-specific grammars can use categories such as case, state, binyan, stem_class, person, aspect, or their own vocabulary. Feature values are scalar strings, finite numbers, booleans, null, or arrays of those values. The analysis model deliberately does not modify the source token and permits multiple analyses for one token.

Example rule layer:

~~~prolog
:- foreign_module(morphology).
:- foreign_predicate(morphology, ref_field, [ref(any), atom, term], [pure, nondeterministic, mode([in, out, out]), export(referenceField)]).
:- foreign_predicate(morphology, ref_fields, [ref(any), list(atom), term], [pure, mode([in, in, out]), export(referenceFields)]).

analysis_token(Analysis, Token) :- analysis(Analysis), ref_field(Analysis, token, Token).
analysis_lemma(Analysis, Lemma) :- analysis(Analysis), ref_field(Analysis, lemma, Lemma).
analysis_feature(Analysis, Name, Value) :-
    analysis(Analysis),
    ref_field(Analysis, features, Features),
    ref_field(Features, Name, Value).
analysis_nominal_profile(Analysis, Pos, Gender, Number) :-
    analysis(Analysis),
    ref_field(Analysis, partOfSpeech, Pos),
    ref_field(Analysis, features, Features),
    ref_fields(Features, [gender, number], values(Gender, Number)).
~~~

This keeps the Datalog language generic: applications can define convenient domain predicates in ordinary rules without adding one FFI export for every token or morphology field.

## 7. Weighted semantics

### 7.1 Log-linear candidate scoring

Evidence supporting a candidate contributes additively to its score:

\[
S(v) = b_v + \sum_i w_i f_i(v)
\]

The scores of competing candidates are converted into normalized probabilities with softmax:

\[
P(v) = \frac{e^{S(v)}}{\sum_j e^{S(v_j)}}
\]

Independent weak signals can accumulate and jointly outweigh a single weak preference. This is not max-weight aggregation: selecting only the strongest proof would discard corroborating evidence.

A score is not itself a probability. A score difference of \(\ln(9)\) produces normalized probabilities of 90% and 10% for two candidates.

### 7.2 Datalog evidence interface

The fixpoint engine integrates scoring through derived relations:

- candidate/1 — candidate terms to rank;
- evidence/7 — candidate, evidence ID, feature, rule weight, feature value, input reliability, explicit provenance list;
- evidence/8 — the same fields plus an explicit correlation-group identifier; this preserves legacy full-correlation suppression;
- evidence/9 — evidence/8 plus a numeric group-wide correlation coefficient in [0, 1];
- evidence/10 — evidence/9 plus a list of pairwise entries correlation(OtherEvidenceId, Coefficient), with signed coefficients in [-1, 1];
- optional prior/2 — candidate and prior score;
- optional allowed/2 — candidate and hard true/false constraint.

Example:

~~~prolog
candidate(pal_e).
candidate(pal_a).

evidence(pal_e, input_vowel, source_mark, 1.0, 1.0, 0.98, [mark_12]).
evidence(pal_a, model_vowel, model_prediction, 0.8, 1.0, 0.55, [rawi_42]).

prior(pal_e, 0.0).
prior(pal_a, 0.0).

allowed(pal_e, true).
allowed(pal_a, true).
~~~

Call FixpointEngine.rankCandidates({ candidates: "candidate/1", evidence: "evidence/7", prior: "prior/2", allowed: "allowed/2" }) to obtain candidate terms, scores, probabilities, and accepted evidence IDs.

The Datalog program decides which contextual evidence applies; the weighted runtime performs the agreed aggregation. For evidence/10, the final argument is a proper list such as [correlation(model_b, 0.72), correlation(dictionary, 0.12)]. Alternative proof paths for one evidence tuple are treated as alternative justifications, not as independent evidence: the runtime chooses one deterministic canonical support and counts the evidence ID once.

Evidence correlation is conservative and explicit. Duplicate evidence IDs and identical non-empty provenance sets are suppressed. evidence/8 preserves legacy full-correlation suppression; evidence/9 supplies one common coefficient for a group; evidence/10 supplies a pairwise correlation map. Partial provenance overlap alone does not suppress an item, because two rules may share an upstream fact while still contributing distinct information. Applications can assign a common group and provide coefficients estimated from aligned held-out observations.

The runtime exports estimatePairwiseCorrelations(samples, options), estimateCorrelationGroups(estimates, minCorrelation), estimateCorrelationMatrix(samples, options), correlationMatrixToPairwiseEstimates(estimate), and correlationMatrixToEvidenceMaps(estimate). Samples contain a unique sampleId and a map of numeric signal values. The pairwise estimator uses pairwise-complete Pearson observations, skips pairs below minSamples or with zero variance, and shrinks estimates toward zero by n/(n + shrinkage). The grouping helper uses deterministic agglomerative complete-link clustering, merging the strongest valid pair first; every pair in a resulting group must meet the requested threshold. This avoids both transitive chaining and losing a strong pair because one of its signals was greedily assigned to a weaker cluster.

The multivariate estimator uses listwise-complete rows across signals with at least minSamples observations, excludes low-coverage and constant signals, and reports the number of excluded samples and signals. It computes the sample correlation matrix and shrinks off-diagonal entries toward zero using lambda = shrinkage / (n + shrinkage), equivalent to (1 - lambda)R + lambda I. This identity shrinkage preserves positive semidefiniteness. The returned matrix is a standardized correlation matrix, not an unscaled covariance matrix. The adapter functions convert it to pairwise estimates or evidence-ID keyed maps.

Evidence/10 and the JavaScript Evidence.correlations map carry pairwise coefficients. Each map key must identify another evidence item in the same candidate; when both directions are supplied they must agree. Pairwise coefficients may be signed, but negative values are treated as zero for redundancy discounting so anti-correlation never amplifies a candidate score. For n items in one correlation group, the generalized discount denominator is D = max(1, 1 + (2/n) * sum(max(0, rho_ij)) over all i < j); the group contributes sum(contribution_i) / D. With a common coefficient rho this reduces to 1 + rho(n - 1), preserving evidence/9 behavior; when every pair is perfectly correlated, evidence/8's legacy first-item behavior is retained. Missing pair entries use the group's explicit coefficient, or 1 when none is supplied.

Use independent held-out examples for this calibration; do not estimate correlation on the same examples used to fit or tune the underlying models. An exploratory run against the adjacent SHAMS Palestinian/Urban holdout used 77 aligned segments and five systems. It found strong error dependence between AynAyn Statistical/Balanced (0.799) and Levanti FP32/INT8 (0.925); the agglomerative complete-link grouping at threshold 0.25 produced those two pairs plus a MaxCoverage/Levanti cluster. The split is grouped by source and original file, not speaker ID, so it is not guaranteed speaker-disjoint and these coefficients must not be treated as universal production defaults. All systems had zero completely exact utterances in this small holdout, so binary exact-utterance error had no variance; per-segment DER was used instead. The package tests remain synthetic and the corpus itself is not bundled.

### 7.3 Separate kinds of weights and confidence

Do not conflate:

- **Rule/feature weight** — strength and direction of a rule's contribution.
- **Input-fact reliability** — confidence in the source fact.
- **Evidence contribution** — the effective contribution of one activated rule/feature.
- **Candidate score** — prior plus evidence contributions.
- **Candidate probability** — softmax-normalized score among alternatives.

For MSA vocalization, preserve provenance rather than flattening all marks into one confidence value. Marks originally present in the input and marks supplied by unconditional rules belong to the high-reliability category; statistically inferred or otherwise predicted marks belong to a lower/secondary reliability category. Preserve model probabilities such as Rawi confidence where available. These are reliability values about input facts, not substitutes for rule weights.

### 7.4 Constraints and uncertainty

Hard constraints cannot be overridden by a sufficiently large score. Candidate elimination and mandatory invariants are represented separately from soft evidence.

When evidence is insufficient to distinguish candidates confidently, an application should preserve the input/MSA reading or return an explicitly uncertain result rather than force a dialectal choice.

## 8. Proof provenance and recursion

Full source-proof tracking is the default (`provenance: "full"`). For pure
deterministic batch programs that only need the set of derived tuples,
`new FixpointEngine(program, { provenance: "none" })` (also supported by
compiled `createEngine(options)`) avoids constructing and propagating support
sets. Stratified negation and positive recursion still derive the same tuples.
Input updates in tuple-only mode rebuild the closure instead of using
proof-directed maintenance. `queryWithProvenance()` and `rankCandidates()`
reject this mode explicitly; use full provenance for weighted evidence and
incremental proof-based maintenance. The limit on proof count per fact applies
only to full provenance, while iteration and fact limits apply to both modes.

The fixpoint engine stores source-fact provenance and multiple proof supports for derived relation tuples. Provenance propagates through joins and recursive rules. Successful stratified negation records an absence dependency. queryWithProvenance() exposes bindings with their proof sources.

The engine bounds the number of supports retained per fact (configurable through maxProofsPerFact; default 128) to control combinatorial growth. Identical support sets are de-duplicated. The weighted candidate API combines explicit evidence provenance with automatically tracked proof supports, so distinct derivations can contribute while repeated/correlated sources can be suppressed.

This is conservative provenance: it records sets of source facts, not full proof trees, rule IDs, temporal validity, or algebraic provenance polynomials. The current model does not infer statistical dependence from arbitrary partially overlapping proof sets. Applications may supply an explicit correlation group and a common coefficient through evidence/9, or pairwise coefficients through evidence/10. For pairwise coefficients rho_ij, the group discount denominator is max(1, 1 + (2/n) * sum(max(0, rho_ij)) over i < j); equal pairwise coefficients reduce to the exchangeable formula 1 + rho(n - 1). A group whose every pair has coefficient 1 retains only its first evidence item for backward compatibility. Conflicting common coefficients and asymmetric pairwise coefficients are rejected. This is a pairwise-correlation redundancy model, not full Gaussian inference or a learned covariance model; actual parameter calibration still requires independent held-out data.

Positive recursive cycles terminate when no new tuples or proof supports are derived, subject to configurable iteration, fact, and proof limits.

## 9. Indexes, join planning, and incremental updates

The fixpoint engine maintains per-predicate, per-argument hash indexes. Bound arguments select the smallest applicable index set.

Positive recursive rules use semi-naive evaluation. The engine separates extensional relations (which remain fully available) from derived predicates, evaluates non-recursive seed rules once per stratum, and evaluates recursive rule variants with one recursive body occurrence bound to the current delta. Earlier recursive occurrences read the previous relation snapshot; later occurrences read the full accumulated relation. Selectivity planning may reorder positive joins while preserving the per-goal delta source. The runtime exposes iterations, rule variants, candidate fact visits, and new fact/proof counts through lastEvaluationStats. Proof-support changes are also propagated through tuple deltas so provenance is not silently lost.

For contiguous pure positive relation calls, the runtime chooses the relation with the smallest estimated candidate set first, using current bindings and delta status. This planner is shared by compiled and uncompiled programs. explainQueryPlan() exposes the initial planned order. Negation, arithmetic, unification, comparisons, foreign predicates, and mode-sensitive built-ins remain ordering barriers. lastEvaluationStats includes compiledHeadEvaluations so generated head-projection use can be verified.

A local Node.js benchmark on ZEEV-P1 used directed triangle joins with guaranteed matches, alternating old and new engines, two warm-up runs, and 11 measured runs per mode. At 1,000 nodes (5,000 edges, 3,000 triangles), the pre-optimization generic engine measured 172.66 ms, the current generic engine 178.47 ms, and the generated-head-kernel engine 180.40 ms. At 2,000 nodes (10,000 edges, 6,000 triangles), the respective medians were 393.40 ms, 395.86 ms, and 361.74 ms. A separate 30-way join over 12,000 facts and 400 results measured 146.86 ms before, 141.68 ms with the current runtime, and 143.20 ms with generated head projection. These results show no consistent large-join speedup from code generation; the low-allocation continuation and streaming candidate iterator help the long-rule workload modestly, while head projection is workload-dependent. All compared result sets were identical. The figures are local indicative measurements, not a portable performance guarantee.

applyChanges() supports inserting and retracting external base facts:
- For positive programs, insertions update the base relation/index and run semi-naive evaluation from only the inserted tuples. Newly derived tuples and proof supports form subsequent deltas.
- For positive programs, deletions remove proof supports containing the deleted base-fact provenance token. A derived tuple is retained while at least one independent support remains; tuples with no remaining support are removed from relation indexes. Since provenance is propagated through every positive derivation, affected downstream supports can be invalidated without rebuilding the entire closure.
- For simple ground-call negation, every evaluated negated call registers the exact absence token against the rule that evaluated it, whether the negation succeeds or fails. Successful calls additionally attach that token to proof provenance and register proof-support watchers. Inserting a matching ground tuple invalidates only successful proof supports that depend on that absence; dependent conclusions are retracted transitively while alternative supports remain.
- When a ground tuple is removed from a relation, the engine checks the exact absence-token index. If that tuple was the last support for a negated call, only the rules that previously evaluated that exact ground call are re-run against current relations. Newly derived tuples enter the normal delta pipeline, which propagates changes to downstream rules. This also handles blockers that disappear indirectly when their last positive proof support is retracted. If another proof still supports the blocker tuple, no absence rule is woken. A delete-and-reinsert of the same tuple in one batch is resolved against the final relation state, so it does not create a transient false absence.
- Negation of non-call goals retains the dependency-closure recomputation fallback; the tuple-level absence index currently targets ground predicate calls.

Incremental maintenance therefore covers positive programs through semi-naive insertion and proof-aware deletion, simple ground-call stratified negation through exact absence-token invalidation and tuple-directed rule wakeups on deletion, and complex non-call negation through dependency-directed affected-subgraph recomputation. More compact provenance indexes and lower-memory truth maintenance remain future work.
## 10. Core language features — planned

- typed predicates and terms;
- variables, constants, unification, and safe negation;
- joins, filters, projection, grouping, and aggregation;
- recursion and fixpoint evaluation;
- stratified negation;
- log-linear weighted evidence aggregation;
- explainability/proof traces, including evidence provenance;
- indexes and join planning;
- incremental recomputation.

The project defines a Datalog dialect, not a complete implementation of Prolog.

## 11. Conformance and testing

The top-down reference interpreter and bottom-up fixpoint engine provide complementary semantic checks. Generated modules are tested by importing them and executing queries through the runtime.

Tests currently cover parsing, safety and type errors, nested list types, scoped parametric type unification, runtime type validation, unification, rule evaluation, positive recursion, stratified negation, provenance propagation and exact absence-watcher invalidation, proof limits, weighted candidate ranking with partial correlation and held-out correlation estimation, indexes and dynamic join planning, semi-naive recursive evaluation (including multi-recursive joins), tuple-directed negation-rule wakeups for direct and derived blocker deletions, numeric and relational FFI modes, executable module generation, specialized rule-head projections, low-allocation join evaluation, and the browser-safe runtime entrypoint.

## 12. Open questions

1. Higher-rank type schemas, type constructors beyond lists, and asynchronous foreign predicates.
2. Full proof trees and calibrated multivariate covariance/provenance models for overlapping evidence.
3. Incremental maintenance for complex non-call negation, plus lower-memory truth maintenance and pruning of stale absence-rule dependencies.
4. Fully fused JavaScript join loops and cost-specialized index probes.
5. Weighted recursion beyond set-valued relations and evidence aggregation.
6. Async and nondeterministic foreign functions/predicates.
7. Incremental index maintenance and join-planner cost models.
8. Source maps and stable proof-trace formats.


## Pure foreign-predicate memoization and tabling

`FixpointEngine` materializes every derived Datalog relation to a fixpoint and
maintains indexed tuple stores. This bottom-up evaluation is already the
engine's tabling mechanism: recursive and mutually recursive rules reuse
previously derived tuples rather than recursively recomputing a call tree.

Foreign predicates declared with `pure` are eligible for per-engine tabling
when deterministic. A pure nondeterministic enumerator additionally requires
the explicit `table` option, because materializing all of its answers may be
more expensive than a selective call. The cache key consists of the predicate and its ground input/inout
arguments. Declared `out` arguments are replaced with fresh variables when the
foreign relation is first evaluated, so the cache stores the complete finite
answer relation for that input tuple. The caller's original output arguments
(including any bound output filters) are then applied by ordinary unification.
This is important for predicates such as `ref_field/3`, whose output positions
also support enumeration and bound field lookup. An `any` argument must be
ground to participate in a cache key. The complete finite result relation is
cached, including empty results, and reused across branches and queries. Predicates without a
`pure` declaration are never cached. Cache entries are bounded to 10,000 keys
and 256 returned rows per entry; larger enumerations are executed normally but
not retained. An actual base-fact insertion or retraction clears the cache,
while duplicate/no-op updates do not. The cache is scoped to one engine
instance, so a new input snapshot gets a new cache.

Purity is a semantic contract: a declared-pure predicate must return the same
finite relation for the same input arguments during an engine snapshot and
must not depend on call count, wall-clock time, hidden mutable state, or side
effects. The runtime does not memoize arbitrary foreign predicates merely
because they happen to be deterministic in one test. `lastEvaluationStats`
exposes `memoizationHits`, `memoizationMisses`, and `memoizedPredicateRows` so
performance can be measured rather than assumed.


## Provenance representation and execution modes

Full provenance is represented internally as an arbitrary-width `bigint`
bitset. Each source identifier is interned once per engine and assigned one
bit. A proof support is the bitwise union of its source bits; proof identity
is the bitset itself. This avoids allocating and merging a `Set<string>` at
every rule join and avoids serializing every source set to JSON for map keys.
Source strings are materialized in sorted order only when returning public
proof results or maintaining absence watchers. Incremental retraction builds
a mask for the removed sources and tests supports with bitwise intersection.
The representation is not limited to 32 or 64 sources.

The general `FixpointEngine` still defaults to full provenance, preserving
proof queries, weighted evidence ranking, and incremental proof retraction.
`provenance: "none"` omits proof storage and uses full closure rebuilds after
input updates. A one-shot adapter that returns only derived tuples and never
performs incremental updates should select `none` explicitly.


## Query, static-plan, and fact-insertion optimizations

Ordinary `query()` calls evaluate relational results without enumerating proof
alternatives or materializing provenance strings. This is a query-local choice:
`queryWithProvenance()` still enumerates every distinct proof support and
returns its complete provenance. Rule evaluation and weighted ranking retain
full provenance whenever the engine is configured for it.

A parsed `Program` is treated as immutable. A weakly keyed static plan cache
shares its lowered program, strata, maximum stratum, dependency edges and
reverse dependency graph, language declarations, predicate type signatures,
rule list, derived-predicate set, negation metadata, and pure-foreign-predicate
modes across `FixpointEngine` instances built from that same Program object.
Per-engine relations, indexes, memoized foreign rows, proof supports, and
statistics remain independent. Weak keys allow unused parsed programs and
plans to be collected.

Fact insertion computes each tuple's recursive term identities once and
reuses them for the tuple ID, positional indexes, composite indexes, and
functional-dependency keys. Base-fact IDs are passed through rebuild and
insertion paths instead of being serialized again. Absence invalidation uses
the already-computed term keys. Retraction and functional-dependency index
rebuilds use the same projection strategy.

## Snapshot indexes and join execution

In semi-naive evaluation the old and delta relation slices are immutable for
the duration of their round. The runtime lazily builds per-position hash
indexes for these snapshots (currently for slices of at least eight tuples).
Their buckets preserve snapshot iteration order. With several grounded
arguments, the smallest bucket is filtered against the remaining constraints.
Single-column lookups can use the bucket size directly for exact selectivity.
Tuple term identities are computed on demand and reused via weak keys.
The live accumulated relation is not treated as a snapshot: it may gain or
lose rows while a round is executing. Live overrides retain their scan
semantics; ordinary relation lookups use maintained position/composite indexes.

Normal relation lookups share the same smallest-index selection logic for
cardinality estimation and candidate retrieval. Within a positive join
segment, the planner estimates the first eligible goal only if a second
eligible goal competes with it. Predicate modes, foreign-call and constraint
barriers, snapshot identity, and delta tie-breaking remain unchanged.
Tuple unification now copies the branch substitution once per candidate
instead of once per argument; nested terms and repeated variables are
processed in the same order as the individual unifications.

Snapshot indexes are weakly keyed and scoped to each engine. They require
additional transient memory; the small-slice threshold is a runtime
heuristic, not a language feature. Candidate-fact statistics count candidate
rows visited or selected for iteration, not planner estimates or index construction.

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


## 10. Immutable terms and identity memoization

The parser returns immutable program, clause, goal, predicate and term structures. Argument/item arrays are frozen as well as their containing terms. `termIdentity()` memoizes the structural key of frozen terms in a `WeakMap`; mutable terms supplied through the public AST API are always recomputed, so mutating an application-created term cannot leave a stale key. External references remain opaque and are keyed by nominal type and stable ID, not by the host object contents. This optimization targets repeated recursive term-key construction in hash indexes, unification, relational-call memoization and provenance. Callers constructing ASTs manually are not required to freeze their terms; they simply do not receive this memoization until they provide frozen structures.


## 11. Term identity performance notes

A warmed microbenchmark on Node.js 26.14 compared the previous recursive structural-key calculation with `termIdentity()` on one deeply nested immutable parsed term. Across seven runs of 500,000 repeated lookups, median time was 448.5 ms for recursive reconstruction and 9.0 ms for the memoized path (about 50x for this repeated-object workload). This is an isolated upper bound, not an end-to-end analyzer speedup. A separate CPU profile of the experimental Arabic analyzer still showed `termIdentity` among the largest hot functions (4,409 of 15,308 sampled ticks, 28.8%); many runtime-created terms are mutable or freshly reified and therefore intentionally bypass the cache. The next performance step should be stable numeric term interning and compact tuple storage, not broad caching of mutable objects.


## 12. Engine-local numeric term interning

Each `FixpointEngine` owns a `TermInterner`. Structurally equal terms receive the same positive integer ID for that engine's lifetime, including when represented by different JS objects. Atoms, strings, variables, numbers (with `-0` distinct from `0`), references, compounds and lists have distinct canonical identities. Compound and list identities are composed from child IDs, not recursively serialized child terms. The engine uses numeric term IDs for positional indexes, ground lookup constraints, snapshot indexes and functional-dependency projections. Tuple map keys are compact sequences of these IDs. Public query bindings, weighted-candidate identifiers and provenance formats retain their existing representations.

The interner uses a `WeakMap` for object-local entries and a per-engine canonical identity map. Parser-frozen terms and immutable external-reference wrappers can return their object-local ID directly. For mutable terms, the interner recursively recomputes child IDs and compares the current shape/scalar values with the previous entry before reusing its ID. This detects nested mutation, including a mutable child inside a compound whose parent is frozen. Read-only lookup constraints use `lookup()` rather than `intern()`: an unseen query term receives no ID and is not retained in the engine's canonical map. The canonical identity map is therefore bounded by distinct structural terms admitted from stored facts/derived rows and becomes collectible with that engine; there is no process-global term table. IDs are positive 32-bit integers; exhaustion is rejected rather than silently wrapping.

For engine-owned, deeply immutable relation rows, the fixpoint engine caches their term-ID columns as `Uint32Array` sidecars. Mutable application-supplied rows are not cached this way. The row representation remains object-backed for unification and public query results; the typed sidecar is a compact lookup representation and a migration seam toward a columnar/packed relation store, not yet a full replacement of row objects.

### Initial analyzer measurements

The experimental Arabic analyzer was benchmarked with the actual dictionary after switching its fixpoint indexes to numeric term IDs. The unvocalized five-word case (55 chart items, 84 derivations, 20,981 candidate rows examined) measured 70.3 ms, compared with 84.4 ms in the immediately preceding string-keyed run. The ten-word ambiguous case (79 items, 106 derivations, 33,170 rows examined) measured 77.8 ms, compared with 91.4 ms in the immediately preceding run. These single-run measurements suggest roughly 15?17% lower latency on the two heavier cases; small cases vary more with runtime noise. The profile still places proof search, unification and dereferencing ahead of index-key generation, so subsequent optimization should target tuple/unification allocation and proof-state representation rather than adding more string-key caches.


### Packed row-ID sidecars

A follow-up step stores cached term-ID rows for immutable facts/derived tuples in `Uint32Array` rather than JS number arrays. It is intentionally limited to engine-owned immutable rows; mutable external tuples are re-keyed and never receive a stale sidecar. Snapshot indexes, positional indexes and constraint matching read the same numeric IDs. This is groundwork for columnar relation storage; no separate end-to-end latency claim is made for the typed-array sidecar alone.


## Compile-time term expansion

`TermExpansionRegistry` provides ordered host-registered AST transformations analogous to Prolog `term_expansion/2`. An expander receives a frozen clause or directive and context (`macroName`, zero-based `round`, source location), and returns `undefined` to preserve, `[]` to remove, or an array of replacement terms. Each replacement flows to later registrations in the current round; changed output is reconsidered from the first registration in the next round. Default limits are 32 rounds and 10,000 terms. Repeated AST states are rejected as cycles. Expander failures are reported with macro name and source location. Expansion runs before language declaration lowering, type checking, dependency analysis, and code generation.

Source macros are loaded with `:- consult("macros.pl", macros).`. A macro file must contain only `term_expansion(Pattern, Replacement).` facts. Patterns match clause heads; replacements are one predicate head or a list of predicate heads. Named variables bind structurally; `_` is a wildcard. Generated clauses retain the source clause body and source location. Directives, rule bodies, empty replacement lists, non-predicate replacements, and unbound replacement variables are rejected. The `macros` mode is distinct from ordinary `consult/1`; it loads compile-time declarations and creates no runtime relation. Source macro files are supported by `compileFileToIR()`; `compileToIR()` stays filesystem-free. Macro-generated consult directives are not supported.
