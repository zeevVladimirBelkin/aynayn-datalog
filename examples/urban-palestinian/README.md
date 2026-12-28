# Urban Palestinian: native-reference Datalog experiment

This is an isolated migration experiment. It does not replace the production
AynAyn implementation in the web-extension repository.

## Input model

The rules now consume two typed reference relations:

- `token_ref/1`: one `ref(token)` per source character. The referenced value is
  an immutable observation view containing the source index, letter, a nested
  feature record, and a reference to the original character object.
- `analysis/1`: one `ref(morph_analysis)` per MSA morphological candidate.
  Candidate fields such as POS, lemma, gender, number, state, derivation,
  aspect, person, root, and suffix are exposed through the common envelope and
  extensible feature map.

The Datalog layer derives the legacy `token/2` and `feature/2` relations from
these references. Positional relations (`next/2`, `previous/2`, `first/1`,
`last/1`, and stem positions) remain explicit facts because they encode the
input sequence, not object properties.

`ref_field/3` reads one field. `ref_fields/3` projects multiple fields into a
heterogeneous `values(...)` compound, so a single rule can match strings and
booleans without converting feature values to strings. Both helpers read only
own enumerable data properties; the host adapter snapshots AynAyn's
CharacterAttributes getters before creating the token reference.

## Parity and compactness

The experiment compares the new adapter and rule module against the current
production Datalog adapter on six representative words. The actions and their
order are identical in both full-provenance and tuple-only mode:

| Word | Existing facts | Native-reference facts | Reduction |
|---|---:|---:|---:|
| `بيت` | 62 | 20 | 67.7% |
| `مدرسة` | 105 | 27 | 74.3% |
| `قلب` | 63 | 17 | 73.0% |
| `الولد` | 106 | 34 | 67.9% |
| `جزيرة` | 102 | 26 | 74.5% |
| `كتابا` | 100 | 27 | 73.0% |
| **Total** | **538** | **151** | **71.9%** |

The initial code-size result (before the performance tuning below) was more modest:

| Component | Existing | Native-reference | Change |
|---|---:|---:|---:|
| JS Datalog adapter, lines | 268 | 276 | +3.0% |
| JS Datalog adapter, characters | 14,398 | 12,835 | -10.9% |
| Datalog rules, lines | 474 | 509 | +7.4% |
| Datalog rules, characters | 25,533 | 26,938 | +5.5% |
| Adapter + rules, lines | 742 | 785 | +5.8% |
| Adapter + rules, characters | 39,931 | 39,773 | -0.4% |

Thus the immediate benefit is not a dramatically shorter rule file. It is a
much smaller fact interface: feature observations travel inside typed token
references instead of being expanded into many individual facts. The rules
remain explicit and inspectable. The adapter is smaller in characters, while the
rule file pays a small one-time cost for typed declarations and field
projections. Taken together, source length is effectively unchanged: 0.4%
fewer characters, but 5.8% more lines. The meaningful reduction is in facts
crossing the host/Datalog boundary.

## Running

From the aynayn-datalog repository:

```sh
npm test
```

To additionally run parity tests against a local web-extension checkout:

PowerShell:

```powershell
$env:AYNAYN_WEB_EXTENSION = 'C:\path\to\web_extension'
npm test
Remove-Item Env:AYNAYN_WEB_EXTENSION
```

The parity test loads the existing production adapter without modifying that
checkout and instruments its fact count in memory.

## Performance experiment (2026-12-28)

Run the benchmark from the Datalog repository after compiling:

```powershell
npm run build
$env:AYNAYN_WEB_EXTENSION = 'C:\path\to\web_extension'
node --experimental-vm-modules --no-warnings examples/urban-palestinian/benchmark.mjs
```

The harness executes the extension's existing Urban Palestinian regression
script, intercepts the source adapter in memory, compares all 187 calls with
the production adapter (including action order), and supplies the tuple-only
results to the source resolver. It also runs the unmodified packaged regression
tests. Set `NATIVE_REGRESSION=full` to use full-provenance output instead.
Every third captured source call (63 inputs) is timed separately from parsing,
compilation and comparison. Both adapters run in the same Node process, with
program loading outside the timer, a warm-up for each implementation and nine
rotating measurement rounds. Set `PROFILE_NATIVE=1` for an aggregated CPU
sample profile of the native adapter; set `PROFILE_NATIVE_MODE=none` to
profile tuple-only execution. No extension files are changed.

For a controlled before/after comparison, compile each earlier checkout
separately and set `BENCHMARK_BASELINES` to a JSON object mapping variant
names to their checkout paths, for example in PowerShell:

```powershell
$env:BENCHMARK_BASELINES = '{"before":"C:/temp/datalog-before"}'
```

The benchmark loads those adapters in the same process, compares all their
actions and ordering with production, and includes both provenance modes in
the rotating rounds (or the selected mode in CPU profiles).

Initial profile: most samples occurred in fact insertion, join estimation,
fixpoint scheduling and term identity construction, not the reference field
accessors themselves. Generic fixes avoid reloading static facts for a fresh
insert-only batch, scheduling empty-delta variants, rebuilding ground join
constraints per row, scanning all relations to count facts, constructing
unused absence-watcher identities and exporting the complete fixpoint on each
query. The adapter now reads the action relations once instead of parsing and
executing 17 separate queries.

Measured on ZEEV-P1 (Node v26.14.0); medians in milliseconds per 63 calls:

| Stage | Production | Native full | Native tuple-only |
|---|---:|---:|---:|
| Before | 622.66 | 1193.70 | -- |
| Generic engine changes | 570.70 | 641.79 | -- |
| Engine + action extraction + optional tuple-only mode | 586.24 | 563.76 | 450.50 |
| Repeat (full-provenance output in source regression) | 555.08 | 599.05 | 419.82 |

The two final full-provenance medians are 49.8-52.8% below the initial native
median and range from 3.8% faster to 7.9% slower than the simultaneous
production median. Tuple-only takes 23.2-24.4% less time than the simultaneous
production median. Both final runs had zero mismatches in the 187 action
comparisons for each native mode, including order; the full extension source
regression passed using each native mode in turn. All 104 Datalog tests passed. These are local adapter-level timings, not
browser or full MSA-pipeline throughput; the five-round medians vary with
machine load. Production uses its shipped generated module and runtime;
native uses the local FixpointEngine, with the same input actions. Initial
and intermediate timings are separate runs, not simultaneous measurements.

The native adapter exposes `provenance: "full" | "none"` (default full).
Tuple-only evaluation omits proof support tracking but preserves the explicit
phonetic rule metadata in actions. It rebuilds after changed inputs and
cannot be used for proof queries or weighted candidate ranking. Thus it is
appropriate for one-shot deterministic conversion, not as a replacement for
weighted morphology or incremental reasoning.

The expanded tests caught missing tanwin subtypes in the experimental
adapter; these are now included. The confidence threshold default matches the
production value (0.86); the benchmark imports the authoritative threshold.
The candidate ID includes the candidate's ordinal to prevent accidental
merging of analyses with duplicate external IDs. The article fixture was also
corrected to supply separate letters and diacritics. No linguistic rule was
retuned against the regression inputs. The six-word table reflects
the corrected fixtures.

## Language extension experiment (2026-12-28)

The example now exercises the structural, access-mode, indexing, sequence and constraint language extensions:

- `record/2` expresses nested MorphAnalysis projections. A shared
  `analysis_envelope/3` relation materializes the outer projection once, so
  multiple rules reuse the same part-of-speech and feature references.
- `predicate_mode/2` declares the access conventions for token positions and
  adjacency relations. The planner will not run an input-dependent predicate
  until its input variables are bound.
- `index/3` declares a composite adjacency index. Functional dependencies
  assert that token positions and neighboring positions are unique.
- `sequence/2` replaces the repeated token/next/token chain in the article
  fallback rules; it expands to ordinary indexed joins before evaluation.
- Constructive `dif/2` replaces non-constructive `\=` in stem ambiguity
  detection. The three hard-coded unambiguous-vowel clauses are now one rule
  driven by the `vowel_alternatives/3` table, with `dif/2` asserting that the
  two excluded qualities are distinct. The constraint is delayed safely when
  called before its variables are ground and is propagated through later
  token/morphology bindings.
- `fd_ge/2` derives the minimum-word-length condition from a numeric
  `word_length/1` fact, replacing a host-computed boolean.

The composite-index microbenchmark uses a 40 x 40 relation (1,600 tuples) and
one two-column lookup. Candidate tuple visits fall from 41 with only automatic
single-column indexes to 2 with the declared composite index (the requested
row plus the request row).

At that earlier stage, the full Datalog suite passed **109/109 tests**. The source adapter and both
packaged extension builds pass, and all **187 parity comparisons** against the
production adapter have identical actions and action order.

A repeatable local benchmark on ZEEV-P1 measured 63 adapter calls per round:

| Mode | Production adapter | Native full provenance | Native tuple-only |
|---|---:|---:|---:|
| Median, ms | 591.10 | 627.03 | 487.30 |

Full provenance is about 6% slower in this run; tuple-only is about 18% faster.
The five-round samples vary with machine load, so this is an indicative
adapter-level result, not a browser or end-to-end MSA throughput claim. The
new language features preserve parity; the next optimization target is the
remaining full-provenance overhead, not a semantic rewrite of the rules.

## Scope and next work

This experiment migrates the Datalog rule input contract and action adapter.
It deliberately leaves the production resolver and output-application stage
untouched. The next useful test is a larger independent corpus and browser-runtime
throughput comparison before production integration.


## Rule-source compaction (2026-12-28)

The rule module has now been refactored to use the language extensions rather
than merely declare them. Against the experiment branch base:

| Measure | Before | After | Reduction |
|---|---:|---:|---:|
| `urban-palestinian.pl` lines | 509 | 457 | 10.2% |
| `urban-palestinian.pl` bytes | 27,023 | 23,610 | 12.6% |
| `.pl` plus `facts/rule-mappings.json` bytes | 27,023 | 24,696 | 8.6% |

The refactoring uses:

- Structural `record/2` matching and one shared analysis envelope for
  morphological candidates.
- `sequence/2` for article and article-assimilation character patterns.
- `predicate_mode/2`, composite `index/3`, and `functional_dependency/4`
  declarations for token positions and adjacency.
- Shared lookup tables for carrier/vowel correspondences, reliable/computed
  provenance classes, diphthong reflexes, and special feminine endings.
- Shared predicates for short-o realization, feminine imala context, article
  elision, nominal ending eligibility, and derived suffix/consumption actions.
- Constructive disequality constraints for structural term inequality, with
  residual constraints preserved in query results.

String-valued tables are stored in `facts/rule-mappings.json`; tables whose
values are Prolog feature-key atoms remain in the rule source, avoiding an
accidental string/atom mismatch. `mater_vowel/2` is intentionally distinct
from `carrier_vowel/3`: alif maq??ra participates in final shortening but is
not newly admitted as a confirmed long-vowel carrier.

Validation after compaction and constructive constraints: **111/111 Datalog tests passed**, and the source,
Chrome and Firefox regression runs reported **187 action comparisons, zero
action differences and zero order differences** against the production
adapter. The six-word native adapter parity test also passes in both full and
tuple-only evaluation modes.

The adapter benchmark is noisy on this machine. In the latest five-round run,
medians for 63 calls were 594 ms (production), 632 ms (native full provenance)
and 480 ms (native tuple-only). This is an adapter-level measurement, not a
claim of end-to-end transliteration speedup; the main objective of this pass
was source compactness without changing linguistic behavior.


## Finite-domain constraints (2026-12-28)

The runtime now provides a bounded CLP(FD)-style constraint layer in both the
reference interpreter and fixpoint engine:

- `in/2` restricts safe-integer variables to finite domains.
- `fd_eq/2`, `fd_neq/2`, `fd_lt/2`, `fd_le/2`, `fd_gt/2`, and `fd_ge/2`
  propagate binary arithmetic relations.
- `fd_add/3`, `fd_sub/3`, and `fd_mul/3` propagate arithmetic support across
  three finite domains.
- `all_different/1` performs pairwise disequality, singleton propagation and
  Hall-set filtering (up to 12 variables).
- `labeling/1` enumerates remaining assignments explicitly; propagation runs
  after every binding until a fixpoint is reached.

The Urban Palestinian adapter now supplies `word_length(N)` instead of
precomputing a `min_three_letters` boolean. The rule module derives that
condition with `fd_ge(N, 3)`. This removes a host-side linguistic predicate and
keeps the numeric threshold in the declarative rule layer. The current
MorphAnalysis and token-position interface otherwise uses opaque references,
strings and relational adjacency; forcing `in/2` or `all_different/1` onto those
values would be artificial. They are ready for the next morphology integration,
when analyses expose genuine finite-valued numeric feature variables (for
example, a bounded case/person/number code or integer segmentation choices).

The finite-domain layer is intentionally a bounded CLP(FD) subset, not a
complete Prolog constraint solver. It uses explicit finite integer domains,
arc-consistency support filtering for the supported relations, Hall filtering
for small all-different scopes, and explicit labeling rather than implicit
search. This separation keeps rule propagation deterministic and makes the
branching point visible in the program.


Two post-constraint integration benchmark runs (63 calls, five rotating
rounds) produced these medians:

| Run | Production | Native full provenance | Native tuple-only |
|---|---:|---:|---:|
| First | 756.4 ms | 862.1 ms | 658.9 ms |
| Repeat | 865.6 ms | 832.6 ms | 858.9 ms |

The second run had native full provenance 3.8% faster than production and
tuple-only 0.8% faster. The first run had full provenance 14.0% slower and
tuple-only 12.9% faster. The wide variation shows that local machine load
materially affects this adapter benchmark; it does not establish a stable
speedup. Constraint propagation has a fast path for an empty store, and fully
ground arithmetic constraints are checked once rather than retained. The
current urban rules use only `fd_ge/2`; finite domains and global
`all_different/1` are not forced into the current linguistic model because its
candidate analyses are opaque typed references, not integer decision
variables.


## Pure predicate memoization

The Urban Palestinian rules declare `ref_field/3` and `ref_fields/3` as pure.
The native FixpointEngine automatically memoizes deterministic pure foreign
predicates. `ref_fields/3` is therefore tabled by its reference and requested
field-name list. `ref_field/3` is pure but nondeterministic and remains uncached
by default: profiling showed that materializing every field/value pair for a
reference costs more than selective property reads. A finite pure
nondeterministic predicate can opt in explicitly with the `table` declaration
option. For tabled predicates, output positions are made fresh variables on a
cache miss, so the complete answer relation is stored by ground input tuple;
bound caller outputs are then applied through ordinary unification.

The cache is bounded (10,000 entries, at most 256 rows per entry) and is
invalidated on actual base-fact updates. It does not cache non-pure predicates
or unbounded enumerators without an explicit `table` opt-in.
The engine already tables ordinary Datalog predicates through bottom-up
semi-naive fixpoint evaluation; this optimization targets repeated host-object
projection calls that were previously re-executed during rule joins.

The adapter's optional `onStats` callback now includes the engine evaluation
statistics, including memoization hits, misses and cached rows. The benchmark
reports these counters alongside elapsed time so the effect can be checked on
the actual Urban Palestinian workload.


### Memoization benchmark (ZEEV-P1, Node v26.14.0)

A nine-round comparison used the same 63-call sample and alternated four
runners: production, native full provenance with memoization, native full
provenance without memoization, and native tuple-only. Median elapsed times:

| Runner | Median |
|---|---:|
| Production | 679.4 ms |
| Native full provenance, memoized | 771.8 ms |
| Native full provenance, uncached | 874.9 ms |
| Native tuple-only | 677.9 ms |

Memoization reduced the native full-provenance median by **11.8%** versus its
uncached control. The memoized native full-provenance path remained 13.6% slower
than production; tuple-only was approximately level with production. Across
the memoized native runs, the engine recorded 640 cache hits, 4,500 misses and
4,500 stored answer rows. This supports keeping deterministic-pure memoization
enabled, while showing that provenance bookkeeping remains a separate
performance bottleneck. The benchmark is local and should be repeated on a
representative browser workload before making broader throughput claims.


## Provenance cost and adapter policy

The native adapter now defaults to `provenance: "none"`. This is safe for its
current contract: each call builds a fresh engine from one input snapshot,
returns only action relations, and neither exposes proof queries nor performs
incremental updates. Consumers that need proof inspection, weighted evidence
ranking, or incremental retraction can still explicitly request full
provenance.

Full provenance remains enabled by default in the general `FixpointEngine`.
Its proof supports now use interned source IDs represented as arbitrary-width
BigInt bitsets. Joins combine provenance with bitwise OR; proof identity is the
bitset itself, avoiding repeated Set unions, sorted string arrays, and JSON
serialization. Source names are materialized only for public proof results and
absence-watch bookkeeping. Retraction builds one source mask and tests proof
supports with bitwise intersection.


### Provenance benchmark (ZEEV-P1, Node v26.14.0)

Four nine-round runs of the same 63-call sample, after the bitset
implementation, gave these medians (the table reports the median of the four
run medians to reduce sensitivity to transient machine load):

| Runner | Median across runs |
|---|---:|
| Production | 610.5 ms |
| Native full provenance | 672.1 ms |
| Native full provenance, memoization disabled | 685.3 ms |
| Native tuple-only | 529.6 ms |

Full provenance adds about **27%** over tuple-only in this workload. The
bitset representation preserves all proof and retraction semantics while
reducing repeated source-set construction; the benchmark does not show a
large, stable wall-clock reduction from the representation change alone.
The more consequential optimization for this adapter is disabling provenance
when it is not consumed. Its default is now tuple-only, while explicit
`provenance: "full"` remains available. The benchmark's 187 production/native
comparisons reported zero action differences and zero order differences.

Profiling still shows substantial non-provenance costs in `computeStrata`,
`matchesConstraints`, and `estimateCall`. Those are separate optimization
targets and should not be conflated with provenance overhead.


## Follow-up runtime optimizations

Three additional optimizations are now implemented:

1. Ordinary `query()` does not enumerate alternative proof supports. Only
   `queryWithProvenance()` requests and materializes provenance; weighted
   ranking and rule evaluation keep their existing full-proof semantics.
2. A `WeakMap` caches immutable static analysis by parsed `Program` identity.
   Engine instances share lowered clauses, strata, dependency graphs, language
   declarations, predicate types, rule lists, and negation metadata, while all
   mutable evaluation state remains per engine. This is most effective when a
   caller reuses one parsed program across many words.
3. `addFact` computes nested term identities once and reuses them for tuple
   identity, indexes, functional dependencies, and negation invalidation.
   Existing tuple IDs are also passed through base-fact rebuild paths.

The static-plan cache assumes callers do not mutate a parsed `Program` after
passing it to an engine. This matches the AST's readonly API contract.

### Urban Palestinian parity after these changes

A nine-round run over the same 63-call workload on ZEEV-P1 (Node v26.14.0)
reported medians:

| Runner | Median |
|---|---:|
| Production | 583.4 ms |
| Native full provenance | 583.3 ms |
| Native full provenance, memoization disabled | 577.3 ms |
| Native tuple-only | 428.9 ms |

The tuple-only adapter is approximately **26.5% faster than production** and
approximately **26.5% faster than native full provenance** in this run. These
are workload-specific timings, not a general benchmark guarantee. All 187
production/native comparisons still report zero action differences and zero
order differences. The benchmark does not exercise the public `query()` API;
the query-specific saving is covered by the proof-alternative regression test.

## Join-planner and snapshot-index experiment

CPU profiling of commit `ea2ff9d` showed that `matchesConstraints`
repeatedly serialized relation terms while scanning old/delta slices, and
`estimateCall` repeated that scan before candidate iteration. The ordinary
relation path also reified arguments twice while selecting an index.

Stage A adds lazy position indexes on immutable snapshots and weakly cached
tuple term identities. Slices smaller than eight tuples and live overrides
retain their scan path. The ordinary join paths share a smallest-index
selection helper. Stage B skips cardinality estimates for a sole eligible
goal, uses a common set of built-in join barriers, avoids reifying already
projected arguments again, and unifies each tuple with one substitution copy.

In a controlled comparison on ZEEV-P1 (Node v26.14.0), separately built
copies of the original commit and stage A were loaded alongside the final
engine. Each runner processed the same 63 calls in nine rotating rounds after
warm-up. Median elapsed milliseconds:

| Runner | Full provenance | Tuple-only |
|---|---:|---:|
| Before (ea2ff9d) | 552.2 | 472.5 |
| Stage A (indexes) | 432.0 | 313.8 |
| Stage B (all changes) | 374.4 | 280.8 |
| Production | 660.7 | 660.7 |

Production is a single runner, not two provenance implementations. Total
native time fell by 32.2% with provenance and 40.6% without it. Stage B
alone reduced time by another 13.3% and 10.5%, respectively. The final
uncached full-provenance median was 362.5 ms; pure-predicate memoization did
not show an elapsed-time advantage in this particular run.

CPU profiles (five identical workload rounds per variant, self samples
aggregated across stack nodes, not call counts):

| Function | Full before | Full after | Tuple-only before | Tuple-only after |
|---|---:|---:|---:|---:|
| matchesConstraints | 247 | 37 | 225 | 27 |
| estimateCall | 76 | 16 | 59 | 11 |
| solveProofGoals | 269 | 141 | 209 | 71 |
| termIdentity | 206 | 82 | 204 | 56 |
| Total profile samples | 1759 | 1402 | 1413 | 927 |

These three target functions accounted for 34.9% of tuple-only self
samples before the changes, versus 11.8% after them. Profiling is sampling
based; the counts are indicative rather than exact timings.

All 187 source calls matched production in both modes for all three native
variants, including ordering. The unmodified packaged regression tests also
passed. Added tests check snapshot joins with compound/list keys, insertion
and deletion, retained proof support, repeated-variable tuple unification,
branch isolation and the foreign-call barrier in the explained plan.
The additional snapshot indexes trade transient memory for faster probes;
memory usage and browser throughput have not yet been measured.
