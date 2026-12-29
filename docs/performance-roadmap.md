# Runtime data-layout experiments and SHAMS profiling

The runtime keeps its compatibility implementations as defaults while the
following experimental paths are checked against them. The current benchmark
results are workload-dependent; do not infer that one backend is universally
faster.

## 1. Columnar relation storage and direct joins

`FixpointOptions.relationStorage = "columnar"` selects
`ColumnarRelationStore`. Each relation stores one `Uint32Array` per argument
position, with engine-local `TermInterner` IDs as cells. A key-to-row map
preserves tuple identity and update semantics.

The join executor now has a direct columnar candidate path:

- `candidateTupleIds` traverses the selected relation index without materializing
  `Term[]` tuples.
- `selectTermIds` selects a row and returns the same reusable ID accessor for
  the relation; `unifyTupleFromIds` reads the column IDs synchronously and
  unifies them directly against the query arguments.
- A failed candidate does not allocate a tuple array. Provenance lookup uses
  the stable tuple ID, so proof identity and support alternatives are retained.
- `getRelation(predicate, arity)` materializes only one requested output
  relation. The Urban Palestinian adapter now requests and caches only its
  action relations instead of materializing every input/intermediate relation
  through `evaluate()`.

Deleted rows remain tombstoned to keep row positions stable during incremental
maintenance. The default remains `"rows"` because synthetic and real workloads
do not agree on which backend is faster.

### SHAMS Palestinian/Urban holdout

Measured on `ZEEV-P1`, Node.js `v26.14.0`, using 77 speaker-unverified holdout
segments grouped by source + original file (the source exposes no speaker ID,
so these groups are not guaranteed speakers). Each pass processed 1,143 words.
There was one warm-up pass and two measured passes; the table reports the
median measured wall time.

| Relation storage | Substitutions | Median per pass | Relative to rows/map |
|---|---|---:|---:|
| rows | map | 14.261 s | baseline |
| columnar | map | 11.797 s | **17.3% faster** |
| rows | packed | 15.051 s | 5.5% slower |
| columnar | packed | 13.227 s | 7.2% faster |

All four configurations produced the exact same output SHA-256:
`c9c999a5581a456893de24d4724839d7dfd671fcc68b177feac87e7f827e4f73`.

Per pass, the adapter reported 31,655 input facts, 5,093 tokens, 1,001
morphological analyses, 8,044 fixpoint iterations, 160,878 rule variants,
1,963,460 candidate facts examined and 171,697 new facts/proofs. The counts
were identical across the four configurations.

End-of-pass memory deltas are noisy and are not peak-memory or allocation
volume measurements. For rows/map, heap delta was 37.82 MiB before forced GC
and 0.94 MiB after; RSS delta was 3.50 MiB before and 2.60 MiB after. For
columnar/map, heap delta was 78.54 MiB before GC and 0.85 MiB after; RSS delta
was 0.84 MiB before and 0.98 MiB after. This suggests lower retained RSS but
higher unreclaimed V8 heap at the end of the pass; it does not establish a
lower allocation rate.

### Synthetic recursive-join matrix

A second benchmark used 20,000 pairs of two-column facts, a recursive join and
a third relation constraint. It ran two warm-ups and seven measured runs.
All modes returned the same query-result hash.

| Relation storage | Substitutions | Median | Relative to rows/map |
|---|---|---:|---:|
| rows | map | 715.8 ms | baseline |
| rows | packed | 779.2 ms | 8.9% slower |
| columnar | map | 1,004.9 ms | 40.4% slower |
| columnar | packed | 1,060.9 ms | 48.2% slower |

The synthetic workload therefore does not justify making Columnar the default.
The SHAMS workload benefits because it has a different mix of joins and
per-word relation sizes. Keep the backend opt-in until a broader workload suite
confirms the benefit.

## 2. Real-corpus CPU profile

Node CPU profiles were captured for one complete SHAMS holdout pass in both
rows/map and columnar/map modes. The aggregate sampled `rowTermIds` hit count
fell from 2,177 to 462 (about 79% fewer samples in that function). This is
consistent with the direct-ID candidate path avoiding tuple-ID reconstruction
for many join candidates.

The columnar profile's remaining sampled hotspots include:

- `solveProofGoals` and `matchesConstraints` ? query execution and candidate
  filtering, including snapshot/delta relations;
- `ColumnarRelationStore.view` ? materializing the action rows returned to the
  adapter;
- `addFact`, `TermInterner.resolve` and `canonicalIdentity` ? fact insertion and
  structural term interning.

The profile is sampled rather than an exact per-function wall-time breakdown;
these hit counts are diagnostic, not precise percentages of CPU time. The raw
profiles and reproducible scripts are kept in the local research workspace.

## 3. Packed branch-local substitutions

`FixpointOptions.substitutionStorage = "packed"` selects `PackedSubstitution`.
Variable names share an engine-local slot registry; each branch stores a dense
array of bound terms. Cloning a branch copies that array instead of rebuilding
a Map entry table. The Map-like contract is retained.

The results are consistently workload-sensitive and currently negative on the
SHAMS holdout and the synthetic matrix. Keep `"map"` as the default; Packed is
still useful as an experimental comparison, not as a recommended production
setting.

## Correctness and benchmark commands

The test suite compares row/columnar and Map/packed combinations against the
reference implementation, including recursive closure, stratified negation,
disequality, finite domains, provenance, and incremental updates.

- `npm test` ? complete Datalog compiler/runtime test suite.
- `node bench/relation-storage.mjs [fact-count]` ? relation backend microbenchmark.
- `node bench/substitution-storage.mjs [fact-count]` ? substitution microbenchmark.
- `node --expose-gc bench/runtime-matrix.mjs [fact-count]` ? four-way synthetic
  matrix with result-hash parity and heap/RSS observations.
- `node --experimental-vm-modules --expose-gc bench/shams-storage.cjs`
  ? SHAMS end-to-end matrix (requires the local SHAMS holdout files under
  `research/levanti`; override with `AYNAYN_SHAMS_DIR` if needed).
- `node --experimental-vm-modules --cpu-prof bench/shams-profile.cjs rows map`
  ? capture a CPU profile for one SHAMS pass.

No default backend is changed. The next optimization should investigate the
remaining candidate filtering and output-row materialization costs, guided by
these profiles, rather than moving the current object/Map-heavy execution path
to WASM unchanged.
