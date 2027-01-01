import type { Term } from "./ast.js";
import { TermInterner } from "./term-interner.js";
/** Mutable Map-compatible relation rows. Native Map remains the reference
 * implementation; the experimental implementation stores term IDs by column. */
export interface RelationRows extends Iterable<[string, readonly Term[]]> {
    readonly size: number;
    get(id: string): readonly Term[] | undefined;
    /** Read one engine-local term ID without materializing a tuple. */
    getTermId?(id: string, position: number): number | undefined;
    selectTermIds?(id: string): {
        readonly length: number;
        termIdAt(position: number): number;
    };
    has(id: string): boolean;
    keys(): IterableIterator<string>;
    values(): IterableIterator<readonly Term[]>;
    entries(): IterableIterator<[string, readonly Term[]]>;
    set(id: string, tuple: readonly Term[], termIds?: ArrayLike<number>): this;
    delete(id: string): boolean;
    clear(): void;
}
export type RelationStorageMode = "rows" | "columnar";
/** Internal fast path: a columnar row exposes its term IDs without re-interning. */
export declare const relationTermIds: unique symbol;
export interface RelationTermIdView extends ArrayLike<number> {
    readonly [relationTermIds]?: ArrayLike<number>;
}
/** Create the selected relation representation. The row Map is deliberately
 * retained as the default until corpus benchmarks justify changing it. */
export declare function createRelationRows(mode: RelationStorageMode, interner: TermInterner): RelationRows;
/**
 * Experimental column-oriented relation table.
 *
 * Each logical tuple is a row index; each argument position is a Uint32Array
 * containing engine-local TermInterner IDs. A key-to-row map preserves the
 * engine's tuple identity and update semantics. Rows are exposed as lazy array
 * views so existing planner code can be used as an equivalence oracle while
 * hot paths are progressively taught to consume column IDs directly.
 *
 * Deleted rows are tombstoned rather than compacted: this keeps every other
 * row index and any short-lived snapshot view stable during incremental
 * maintenance. A later rebuild naturally creates a fresh table.
 */
export declare class ColumnarRelationStore implements RelationRows {
    private readonly interner;
    private readonly rowByKey;
    private rowKeys;
    private columns;
    private rowViews;
    private activeRows;
    private capacity;
    private arity;
    private selectedRow;
    constructor(interner: TermInterner, initialCapacity?: number);
    get size(): number;
    has(id: string): boolean;
    get(id: string): readonly Term[] | undefined;
    getTermId(id: string, position: number): number | undefined;
    /** Select a row and expose a reusable, allocation-free ID accessor. */
    selectTermIds(id: string): this;
    get length(): number;
    termIdAt(position: number): number;
    set(id: string, tuple: readonly Term[], termIds?: ArrayLike<number>): this;
    delete(id: string): boolean;
    clear(): void;
    keys(): IterableIterator<string>;
    values(): IterableIterator<readonly Term[]>;
    entries(): IterableIterator<[string, readonly Term[]]>;
    [Symbol.iterator](): IterableIterator<[string, readonly Term[]]>;
    private ensureCapacity;
    private view;
}
//# sourceMappingURL=relation-store.d.ts.map