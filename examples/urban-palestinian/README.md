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
program loading outside the timer, a warm-up for each implementation and five
rotating measurement rounds. Set `PROFILE_NATIVE=1` for a CPU sample profile
of the full-provenance native adapter. No extension files are changed.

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

The example now exercises all five language additions:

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

The composite-index microbenchmark uses a 40 x 40 relation (1,600 tuples) and
one two-column lookup. Candidate tuple visits fall from 41 with only automatic
single-column indexes to 2 with the declared composite index (the requested
row plus the request row).

The full Datalog suite passes **109/109 tests**. The source adapter and both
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

Validation after compaction and constructive constraints: **110/110 Datalog tests passed**, and the source,
Chrome and Firefox regression runs reported **187 action comparisons, zero
action differences and zero order differences** against the production
adapter. The six-word native adapter parity test also passes in both full and
tuple-only evaluation modes.

The adapter benchmark is noisy on this machine. In the latest five-round run,
medians for 63 calls were 594 ms (production), 632 ms (native full provenance)
and 480 ms (native tuple-only). This is an adapter-level measurement, not a
claim of end-to-end transliteration speedup; the main objective of this pass
was source compactness without changing linguistic behavior.
