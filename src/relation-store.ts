import type { Term } from "./ast.js";
import { TermInterner } from "./term-interner.js";

/** Mutable Map-compatible relation rows. Native Map remains the reference
 * implementation; the experimental implementation stores term IDs by column. */
export interface RelationRows extends Iterable<[string, readonly Term[]]> {
  readonly size: number;
  get(id: string): readonly Term[] | undefined;
  /** Read one engine-local term ID without materializing a tuple. */
  getTermId?(id: string, position: number): number | undefined;
  selectTermIds?(id: string): { readonly length: number; termIdAt(position: number): number };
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
export const relationTermIds = Symbol("aynayn.relationTermIds");
export interface RelationTermIdView extends ArrayLike<number> {
  readonly [relationTermIds]?: ArrayLike<number>;
}

/** Create the selected relation representation. The row Map is deliberately
 * retained as the default until corpus benchmarks justify changing it. */
export function createRelationRows(mode: RelationStorageMode, interner: TermInterner): RelationRows {
  return mode === "columnar" ? new ColumnarRelationStore(interner) : new Map<string, readonly Term[]>();
}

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
export class ColumnarRelationStore implements RelationRows {
  private readonly rowByKey = new Map<string, number>();
  private rowKeys: (string | undefined)[] = [];
  private columns: Uint32Array[] = [];
  private rowViews = new Map<number, readonly Term[]>();
  private activeRows = 0;
  private capacity = 0;
  private arity: number | undefined;
  private selectedRow = -1;

  constructor(private readonly interner: TermInterner, initialCapacity = 16) {
    this.capacity = Math.max(1, initialCapacity);
  }

  get size(): number { return this.activeRows; }

  has(id: string): boolean { return this.rowByKey.has(id); }

  get(id: string): readonly Term[] | undefined {
    const row = this.rowByKey.get(id);
    return row === undefined ? undefined : this.view(row);
  }

  getTermId(id: string, position: number): number | undefined {
    const row = this.rowByKey.get(id);
    if (row === undefined || position < 0 || position >= (this.arity ?? 0)) return undefined;
    return this.columns[position]![row]!;
  }

  /** Select a row and expose a reusable, allocation-free ID accessor. */
  selectTermIds(id: string): this {
    const row = this.rowByKey.get(id);
    if (row === undefined) throw new RangeError("Unknown relation row " + id);
    this.selectedRow = row;
    return this;
  }

  get length(): number { return this.arity ?? 0; }
  termIdAt(position: number): number {
    if (this.selectedRow < 0 || position < 0 || position >= this.length)
      throw new RangeError("Columnar row ID accessor is not selected or position is invalid");
    return this.columns[position]![this.selectedRow]!;
  }

  set(id: string, tuple: readonly Term[], termIds?: ArrayLike<number>): this {
    if (this.arity === undefined) {
      this.arity = tuple.length;
      this.columns = Array.from({ length: tuple.length }, () => new Uint32Array(this.capacity));
    } else if (tuple.length !== this.arity) {
      throw new TypeError("Columnar relation tuple arity changed");
    }
    const existing = this.rowByKey.get(id);
    const row = existing === undefined ? this.rowKeys.length : existing;
    if (existing === undefined) {
      this.ensureCapacity(row + 1);
      this.rowKeys.push(id);
      this.rowByKey.set(id, row);
      this.activeRows++;
    }
    for (let column = 0; column < tuple.length; column++)
      this.columns[column]![row] = termIds?.[column] ?? this.interner.intern(tuple[column]!);
    this.rowViews.delete(row);
    return this;
  }

  delete(id: string): boolean {
    const row = this.rowByKey.get(id);
    if (row === undefined) return false;
    this.rowByKey.delete(id);
    this.rowKeys[row] = undefined;
    this.rowViews.delete(row);
    this.activeRows--;
    return true;
  }

  clear(): void {
    this.rowByKey.clear();
    this.rowKeys = [];
    this.columns = this.arity === undefined ? [] : Array.from({ length: this.arity }, () => new Uint32Array(this.capacity));
    this.rowViews.clear();
    this.activeRows = 0;
  }

  *keys(): IterableIterator<string> {
    for (const key of this.rowKeys) if (key !== undefined) yield key;
  }

  *values(): IterableIterator<readonly Term[]> {
    for (let row = 0; row < this.rowKeys.length; row++)
      if (this.rowKeys[row] !== undefined) yield this.view(row);
  }

  *entries(): IterableIterator<[string, readonly Term[]]> {
    for (let row = 0; row < this.rowKeys.length; row++) {
      const key = this.rowKeys[row];
      if (key !== undefined) yield [key, this.view(row)];
    }
  }

  [Symbol.iterator](): IterableIterator<[string, readonly Term[]]> { return this.entries(); }

  private ensureCapacity(required: number): void {
    if (required <= this.capacity) return;
    let next = this.capacity;
    while (next < required) next *= 2;
    this.columns = this.columns.map(column => {
      const grown = new Uint32Array(next);
      grown.set(column);
      return grown;
    });
    this.capacity = next;
  }

  private view(row: number): readonly Term[] {
    const cached = this.rowViews.get(row);
    if (cached) return cached;
    const arity = this.arity ?? 0;
    // Materialize the tuple view only when a consumer asks for a row. The
    // canonical cells remain packed in columns; caching avoids repeated view
    // construction during the existing Map-oriented evaluation pipeline.
    const view = Array.from({ length: arity }, (_, column) =>
      this.interner.term(this.columns[column]![row]!));
    const ids = Object.create(null) as { length: number; [index: number]: number };
    ids.length = arity;
    for (let column = 0; column < arity; column++)
      Object.defineProperty(ids, column, { get: () => this.columns[column]![row]! });
    Object.defineProperty(view, relationTermIds, { value: ids, enumerable: false });
    this.rowViews.set(row, view);
    return view;
  }
}
