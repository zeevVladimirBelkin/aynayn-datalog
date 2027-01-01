import { termIdentity } from "./ast.js";
function reify(term, s) {
    let value = term;
    while (value.kind === "variable" && s.has(value.name))
        value = s.get(value.name);
    if (value.kind === "compound")
        return { ...value, args: value.args.map(x => reify(x, s)) };
    if (value.kind === "list")
        return { ...value, items: value.items.map(x => reify(x, s)), ...(value.tail ? { tail: reify(value.tail, s) } : {}) };
    return value;
}
export const emptyFDState = { domains: new Map(), relations: [], allDifferent: [] };
const MAX_DOMAIN = 4096;
function fail(message) { throw new Error(message); }
function properList(term, label) {
    if (term.kind !== "list" || term.tail)
        fail(label + " expects a proper list");
    return term.items;
}
function integerValues(term) {
    const values = properList(term, "in/2").map(item => {
        if (item.kind !== "number" || !Number.isSafeInteger(item.value))
            fail("Finite domains contain only safe integers");
        return item.value;
    });
    const unique = [...new Set(values)].sort((a, b) => a - b);
    if (unique.length > MAX_DOMAIN)
        fail("Finite domain exceeds maximum size " + MAX_DOMAIN);
    return unique;
}
function intersect(a, b) { const set = new Set(b); return a.filter(x => set.has(x)); }
function termDomain(term, state, s) {
    const value = reify(term, s);
    if (value.kind === "number")
        return Number.isSafeInteger(value.value) ? [value.value] : [];
    if (value.kind !== "variable")
        return [];
    const domain = state.domains.get(value.name);
    return domain ? [...domain] : undefined;
}
function relationHolds(name, a, b) {
    switch (name) {
        case "eq": return a === b;
        case "neq": return a !== b;
        case "lt": return a < b;
        case "le": return a <= b;
        case "gt": return a > b;
        case "ge": return a >= b;
        default: return false;
    }
}
function setDomain(term, values, domains, s) {
    const value = reify(term, s);
    if (value.kind === "number")
        return values.includes(value.value) ? false : null;
    if (value.kind !== "variable")
        return null;
    const old = domains.get(value.name);
    const next = old ? intersect(old, values) : [...values];
    if (!next.length)
        return null;
    if (old && old.length === next.length && old.every((v, i) => v === next[i]))
        return false;
    domains.set(value.name, next);
    return true;
}
export function postFDConstraint(name, args, s, state) {
    let next = state;
    if (name === "in" && args.length === 2) {
        const values = integerValues(args[1]);
        const domains = new Map(state.domains);
        const changed = setDomain(args[0], values, domains, s);
        if (changed === null)
            return null;
        next = { ...state, domains };
    }
    else if (name === "all_different" && args.length === 1) {
        const items = properList(args[0], "all_different/1");
        if (items.length < 2)
            return state;
        const resolved = items.map(item => reify(item, s));
        if (resolved.every(item => item.kind === "number")) {
            const values = resolved.map(item => item.value);
            return new Set(values).size === values.length ? state : null;
        }
        const pairwise = state.relations.slice();
        for (let i = 0; i < items.length; i++)
            for (let j = i + 1; j < items.length; j++)
                pairwise.push({ name: "neq", args: [items[i], items[j]] });
        next = { ...state, relations: pairwise, allDifferent: [...state.allDifferent, items] };
    }
    else if (["fd_eq", "fd_neq", "fd_lt", "fd_le", "fd_gt", "fd_ge"].includes(name) && args.length === 2) {
        const relation = name.slice(3);
        const values = args.map(arg => reify(arg, s));
        if (values.every(value => value.kind === "number")) {
            const numbers = values;
            if (numbers.some(value => !Number.isSafeInteger(value.value)))
                fail("Finite-domain arithmetic accepts only safe integers");
            return relationHolds(relation, numbers[0].value, numbers[1].value) ? state : null;
        }
        next = { ...state, relations: [...state.relations, { name: relation, args }] };
    }
    else if (["fd_add", "fd_sub", "fd_mul"].includes(name) && args.length === 3) {
        const relation = name.slice(3), values = args.map(arg => reify(arg, s));
        if (values.every(value => value.kind === "number")) {
            const [a, b, c] = values;
            if ([a, b, c].some(value => !Number.isSafeInteger(value.value)))
                fail("Finite-domain arithmetic accepts only safe integers");
            const expected = relation === "add" ? a.value + b.value : relation === "sub" ? a.value - b.value : a.value * b.value;
            if (!Number.isSafeInteger(expected))
                return null;
            return expected === c.value ? state : null;
        }
        next = { ...state, relations: [...state.relations, { name: relation, args }] };
    }
    else
        return null;
    return propagateFDConstraints(next, s);
}
export function propagateFDConstraints(state, s) {
    if (!state.domains.size && !state.relations.length && !state.allDifferent.length)
        return state;
    const relationKey = (relation) => {
        const a = termIdentity(reify(relation.args[0], s)), b = termIdentity(reify(relation.args[1], s));
        return a < b ? a + "|" + b : b + "|" + a;
    };
    const equalPairs = new Set(state.relations.filter(r => r.name === "eq").map(relationKey));
    for (const relation of state.relations)
        if (relation.name === "neq" && equalPairs.has(relationKey(relation)))
            return null;
    const domains = new Map([...state.domains].map(([k, v]) => [k, [...v]]));
    const limit = 1 + [...domains.values()].reduce((total, values) => total + values.length, 0) + state.relations.length + state.allDifferent.length;
    for (let pass = 0; pass < limit; pass++) {
        let changed = false;
        for (const [name, values] of [...domains]) {
            const value = reify({ kind: "variable", name }, s);
            if (value.kind === "number") {
                if (!values.includes(value.value))
                    return null;
                domains.delete(name);
                changed = true;
            }
            else if (value.kind === "variable" && value.name !== name) {
                const other = domains.get(value.name), common = other ? intersect(values, other) : values;
                if (!common.length)
                    return null;
                domains.delete(name);
                domains.set(value.name, common);
                changed = true;
            }
        }
        for (const relation of state.relations) {
            if (relation.name === "add" || relation.name === "sub" || relation.name === "mul") {
                const [a, b, c] = relation.args, da = termDomain(a, { ...state, domains }, s), db = termDomain(b, { ...state, domains }, s), dc = termDomain(c, { ...state, domains }, s);
                if (!da || !db || !dc)
                    continue;
                const sa = new Set(), sb = new Set(), sc = new Set();
                const keys = relation.args.map(term => termIdentity(reify(term, s)));
                for (const x of da)
                    for (const y of db)
                        for (const z of dc) {
                            if (keys[0] === keys[1] && x !== y || keys[0] === keys[2] && x !== z || keys[1] === keys[2] && y !== z)
                                continue;
                            const expected = relation.name === "add" ? x + y : relation.name === "sub" ? x - y : x * y;
                            if (expected === z && Number.isSafeInteger(expected)) {
                                sa.add(x);
                                sb.add(y);
                                sc.add(z);
                            }
                        }
                if (!sa.size)
                    return null;
                for (const [term, vals] of [[a, [...sa]], [b, [...sb]], [c, [...sc]]]) {
                    const result = setDomain(term, vals, domains, s);
                    if (result === null)
                        return null;
                    if (result)
                        changed = true;
                }
            }
            else {
                const [a, b] = relation.args, da = termDomain(a, { ...state, domains }, s), db = termDomain(b, { ...state, domains }, s);
                if (!da || !db)
                    continue;
                const sa = [], sb = [], sameTerm = termIdentity(reify(a, s)) === termIdentity(reify(b, s));
                if (sameTerm) {
                    for (const x of da)
                        if (relationHolds(relation.name, x, x)) {
                            sa.push(x);
                            sb.push(x);
                        }
                }
                else {
                    for (const x of da)
                        for (const y of db)
                            if (relationHolds(relation.name, x, y)) {
                                sa.push(x);
                                sb.push(y);
                            }
                }
                if (!sa.length)
                    return null;
                const ca = setDomain(a, [...new Set(sa)], domains, s), cb = setDomain(b, [...new Set(sb)], domains, s);
                if (ca === null || cb === null)
                    return null;
                if (ca || cb)
                    changed = true;
            }
        }
        for (const items of state.allDifferent) {
            const singletonValues = new Set();
            for (const item of items) {
                const d = termDomain(item, { ...state, domains }, s);
                if (d?.length === 1) {
                    if (singletonValues.has(d[0]))
                        return null;
                    singletonValues.add(d[0]);
                }
            }
            for (const item of items) {
                const d = termDomain(item, { ...state, domains }, s);
                if (!d || d.length <= 1)
                    continue;
                const reduced = d.filter(v => !singletonValues.has(v));
                if (!reduced.length)
                    return null;
                const result = setDomain(item, reduced, domains, s);
                if (result === null)
                    return null;
                if (result)
                    changed = true;
            }
            // Hall-set filtering: every subset of k variables must collectively have
            // at least k values; when exactly k, those values are unavailable outside.
            if (items.length <= 12) {
                const known = items.map(item => termDomain(item, { ...state, domains }, s));
                if (known.every((d) => Boolean(d))) {
                    const n = items.length;
                    for (let mask = 1; mask < (1 << n); mask++) {
                        const members = [], union = new Set();
                        for (let i = 0; i < n; i++)
                            if (mask & (1 << i)) {
                                members.push(i);
                                for (const v of known[i])
                                    union.add(v);
                            }
                        if (union.size < members.length)
                            return null;
                        if (union.size === members.length) {
                            for (let i = 0; i < n; i++)
                                if (!(mask & (1 << i))) {
                                    const reduced = known[i].filter(v => !union.has(v));
                                    if (!reduced.length)
                                        return null;
                                    const result = setDomain(items[i], reduced, domains, s);
                                    if (result === null)
                                        return null;
                                    if (result)
                                        changed = true;
                                }
                        }
                    }
                }
            }
            for (let i = 0; i < items.length; i++)
                for (let j = i + 1; j < items.length; j++) {
                    const a = reify(items[i], s), b = reify(items[j], s);
                    if (a.kind === "number" && b.kind === "number" && a.value === b.value)
                        return null;
                    if (a.kind === "variable" && b.kind === "variable" && a.name === b.name)
                        return null;
                }
        }
        if (!changed)
            return { ...state, domains };
    }
    return { ...state, domains };
}
//# sourceMappingURL=constraints.js.map