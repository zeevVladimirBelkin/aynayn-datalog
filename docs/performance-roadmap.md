# Runtime data-layout experiments

The runtime keeps its compatibility implementations as defaults while the
following experimental paths are checked against them.

## 1. Columnar relation storage

`FixpointOptions.relationStorage = "columnar"` selects `ColumnarRelationStore`.
A relation stores one `Uint32Array` per argument position; each cell is an
engine-local `TermInterner` ID. A key-to-row map preserves tuple identity,
and a lazy row cache allows the current Map-oriented evaluator to consume the
same logical tuples. Deleted rows are tombstoned so row positions remain stable
through incremental maintenance. The default remains `"rows"`.

The end-to-end benchmark (20,000 pairs of two-column facts, recursive join,
one selective query; five measured runs after warm-up) showed the columnar
adapter slower than native row Maps: approximately 629 ms versus 382 ms median
on Node 26.14.0 on the development machine. The same trend appeared at 10,000
pairs (247 ms versus 181 ms). This is expected while the join executor still
asks for JavaScript tuple arrays. The columnar backend is
therefore an equivalence-tested storage prototype, not yet a performance
recommendation. The next optimization must teach index scans and joins to
consume column IDs directly, avoiding row materialization.

Run `node bench/relation-storage.mjs [fact-count]` to repeat this comparison.

## 2. Reusable unification workspace

`UnificationWorkspace` owns parallel left/right term stacks and a binding
rollback trail. Compound and list decomposition now push into those reusable
stacks instead of allocating a `[left, right]` pair for every child; the pop
path reads the two stacks directly and does not allocate a replacement pair.
The branch-local substitution is still cloned per alternative (the packed
representation makes that copy denser). A failed
unification rolls back every binding made since the operation began. The
fixpoint engine reuses one workspace because each unification completes
synchronously before a generator yields. A workspace rejects re-entrant use.

The public `unify` and `unifyTuple` functions still accept no workspace and
create one automatically; callers with a hot synchronous loop may reuse one.

## 3. Packed branch-local substitutions

`FixpointOptions.substitutionStorage = "packed"` selects `PackedSubstitution`.
Variable names share an engine-local slot registry, while each branch stores
only an array of bound terms. Cloning a branch copies the dense binding vector
rather than rebuilding a Map's entry table. The class implements the runtime's
Map-like substitution contract and is kept opt-in; `"map"` remains the default.

Run `node bench/substitution-storage.mjs [fact-count]` to compare both modes.
At 20,000 pairs, the end-to-end run measured about 374 ms median for packed
substitutions versus 404 ms for Map substitutions (about 7% faster). At
10,000 pairs the difference was smaller (200 ms versus 205 ms). This modest
gain is workload- and runtime-dependent and should be confirmed on the actual
Arabic analyzer corpus before changing defaults.

## Correctness gate

`test/relation-store.test.js` and `test/packed-substitution.test.js` compare
both storage choices against the reference path, including recursive closure,
stratified negation, disequality, finite-domain operations, and incremental
updates. The full test suite remains the release gate. No default is changed
by these experiments.
