import { isTermIdentityStable } from "./ast.js";
/** Engine-local structural interning. Numeric IDs are stable for the lifetime
 * of this interner and structurally equal terms receive the same ID. Mutable
 * objects are checked using recursively interned child IDs, so nested edits
 * cannot leave a stale cache entry. No recursive JSON/string serialization is
 * needed on the hot path. */
export class TermInterner {
    idsByIdentity = new Map();
    idsByObject = new WeakMap();
    // Reverse lookup lets the experimental columnar store retain compact term
    // IDs instead of one object reference in every relation cell.
    termsById = [undefined];
    nextId = 1;
    intern(term) {
        return this.resolve(term, true);
    }
    /** Find an existing ID without admitting query-only terms into the table. */
    lookup(term) {
        return this.resolve(term, false);
    }
    resolve(term, create) {
        if (isTermIdentityStable(term)) {
            const cached = this.idsByObject.get(term);
            if (cached !== undefined)
                return cached.id;
        }
        let scalar;
        let children;
        switch (term.kind) {
            case "variable":
                scalar = term.name;
                break;
            case "atom":
            case "string":
                scalar = term.value;
                break;
            case "number":
                scalar = Object.is(term.value, -0) ? "-0" : String(term.value);
                break;
            case "reference":
                scalar = JSON.stringify([term.type, term.id]);
                break;
            case "compound":
                scalar = term.functor;
                children = term.args.map(child => this.resolve(child, create)).filter((id) => id !== undefined);
                if (children.length !== term.args.length)
                    return undefined;
                break;
            case "list":
                children = term.items.map(child => this.resolve(child, create)).filter((id) => id !== undefined);
                if (children.length !== term.items.length)
                    return undefined;
                if (term.tail) {
                    const tailId = this.resolve(term.tail, create);
                    if (tailId === undefined)
                        return undefined;
                    children.push(tailId);
                }
                break;
        }
        const previous = this.idsByObject.get(term);
        if (previous && previous.kind === term.kind && previous.scalar === scalar && sameIds(previous.children, children))
            return previous.id;
        const identity = canonicalIdentity(term.kind, scalar, children, term.kind === "list" && term.tail !== undefined);
        let id = this.idsByIdentity.get(identity);
        if (id === undefined) {
            if (!create)
                return undefined;
            if (this.nextId > 0xFFFFFFFF)
                throw new RangeError("Term interner exhausted its Uint32 ID space");
            id = this.nextId++;
            this.idsByIdentity.set(identity, id);
            this.termsById[id] = term;
        }
        this.idsByObject.set(term, { id, kind: term.kind, ...(scalar !== undefined ? { scalar } : {}), ...(children ? { children } : {}) });
        return id;
    }
    /** Resolve an engine-local ID. IDs are never reused during this interner's lifetime. */
    term(id) {
        const term = this.termsById[id];
        if (term === undefined)
            throw new RangeError("Unknown interned term ID " + id);
        return term;
    }
    get size() { return this.idsByIdentity.size; }
}
function sameIds(left, right) {
    if (left === right)
        return true;
    if (!left || !right || left.length !== right.length)
        return false;
    for (let i = 0; i < left.length; i++)
        if (left[i] !== right[i])
            return false;
    return true;
}
function canonicalIdentity(kind, scalar, children, hasTail) {
    if (kind === "compound")
        return "c:" + JSON.stringify(scalar) + ":" + (children ?? []).join(",");
    if (kind === "list")
        return "l:" + (hasTail ? 1 : 0) + ":" + (children ?? []).join(",");
    if (kind === "number")
        return "n:" + scalar;
    if (kind === "variable")
        return "v:" + JSON.stringify(scalar);
    if (kind === "atom")
        return "a:" + JSON.stringify(scalar);
    if (kind === "string")
        return "s:" + JSON.stringify(scalar);
    return "r:" + scalar;
}
//# sourceMappingURL=term-interner.js.map