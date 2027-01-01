import { type Term } from "./ast.js";
/** Engine-local structural interning. Numeric IDs are stable for the lifetime
 * of this interner and structurally equal terms receive the same ID. Mutable
 * objects are checked using recursively interned child IDs, so nested edits
 * cannot leave a stale cache entry. No recursive JSON/string serialization is
 * needed on the hot path. */
export declare class TermInterner {
    private readonly idsByIdentity;
    private readonly idsByObject;
    private readonly termsById;
    private nextId;
    intern(term: Term): number;
    /** Find an existing ID without admitting query-only terms into the table. */
    lookup(term: Term): number | undefined;
    private resolve;
    /** Resolve an engine-local ID. IDs are never reused during this interner's lifetime. */
    term(id: number): Term;
    get size(): number;
}
//# sourceMappingURL=term-interner.d.ts.map