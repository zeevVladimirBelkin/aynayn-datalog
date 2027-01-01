import { termIdentity } from "./ast.js";
export class TermExpansionError extends Error {
    constructor(message) { super(message); this.name = "TermExpansionError"; }
}
export class TermExpansionRegistry {
    registrations = [];
    names = new Set();
    register(name, expand) {
        if (!/^[A-Za-z][A-Za-z0-9_.-]*$/.test(name))
            throw new TypeError("Invalid term expander name: " + name);
        if (this.names.has(name))
            throw new TermExpansionError("Term expander already registered: " + name);
        if (typeof expand !== "function")
            throw new TypeError("Term expander must be a function");
        this.names.add(name);
        this.registrations.push(Object.freeze({ name, expand }));
        return this;
    }
    get size() { return this.registrations.length; }
    list() { return Object.freeze(this.registrations.map(item => item.name)); }
    snapshot() { return Object.freeze([...this.registrations]); }
}
const defaultSource = Object.freeze({ offset: 0, line: 1, column: 1 });
function sourceOf(term) { return term.kind === "clause" ? term.clause.source : term.source; }
function freezeTree(value, seen = new WeakSet()) {
    if (value === null || typeof value !== "object" || seen.has(value))
        return value;
    seen.add(value);
    for (const child of Object.values(value))
        freezeTree(child, seen);
    return Object.freeze(value);
}
function fingerprint(terms) {
    try {
        return JSON.stringify(terms);
    }
    catch (error) {
        throw new TermExpansionError("Expanded terms must be acyclic AST values: " + (error instanceof Error ? error.message : String(error)));
    }
}
export function expandProgramTerms(program, registry, options = {}) {
    if (!registry || registry.size === 0)
        return program;
    const maxRounds = options.maxRounds ?? 32, maxTerms = options.maxTerms ?? 10000;
    if (!Number.isInteger(maxRounds) || maxRounds < 1)
        throw new RangeError("maxRounds must be a positive integer");
    if (!Number.isInteger(maxTerms) || maxTerms < 1)
        throw new RangeError("maxTerms must be a positive integer");
    let terms = [
        ...program.clauses.map(clause => freezeTree({ kind: "clause", clause })),
        ...program.directives.map((directive, index) => freezeTree({ kind: "directive", directive, source: program.directiveSources?.[index] ?? defaultSource }))
    ];
    if (terms.length > maxTerms)
        throw new TermExpansionError("Input program exceeds the maximum of " + maxTerms + " terms");
    const registrations = registry.snapshot(), seen = new Set([fingerprint(terms)]);
    for (let round = 0; round < maxRounds; round++) {
        let changed = false;
        for (const registration of registrations) {
            const next = [];
            for (const term of terms) {
                let expanded;
                try {
                    expanded = registration.expand(term, Object.freeze({ macroName: registration.name, round, source: sourceOf(term) }));
                }
                catch (error) {
                    throw new TermExpansionError("Term expander " + registration.name + " failed at " + sourceOf(term).line + ":" + sourceOf(term).column + ": " + (error instanceof Error ? error.message : String(error)));
                }
                if (expanded === undefined) {
                    next.push(term);
                    continue;
                }
                if (!Array.isArray(expanded))
                    throw new TermExpansionError("Term expander " + registration.name + " must return an array or undefined");
                if (fingerprint(expanded) !== fingerprint([term]))
                    changed = true;
                for (const item of expanded) {
                    if (!item || (item.kind !== "clause" && item.kind !== "directive"))
                        throw new TermExpansionError("Term expander " + registration.name + " returned an invalid term");
                    next.push(freezeTree(item));
                    if (next.length > maxTerms)
                        throw new TermExpansionError("Term expansion exceeded the maximum of " + maxTerms + " terms");
                }
            }
            terms = next;
        }
        if (!changed)
            break;
        const state = fingerprint(terms);
        if (seen.has(state))
            throw new TermExpansionError("Term expansion cycle detected after round " + (round + 1));
        seen.add(state);
        if (round === maxRounds - 1)
            throw new TermExpansionError("Term expansion exceeded the maximum of " + maxRounds + " rounds");
    }
    const clauses = terms.filter((term) => term.kind === "clause").map(term => term.clause);
    const directives = terms.filter((term) => term.kind === "directive");
    return Object.freeze({ ...program, clauses: Object.freeze(clauses), directives: Object.freeze(directives.map(term => term.directive)), directiveSources: Object.freeze(directives.map(term => term.source)) });
}
function matchTerm(pattern, value, bindings) {
    if (pattern.kind === "variable") {
        if (pattern.name === "_")
            return true;
        const previous = bindings.get(pattern.name);
        if (previous)
            return termIdentity(previous) === termIdentity(value);
        bindings.set(pattern.name, value);
        return true;
    }
    if (pattern.kind !== value.kind)
        return false;
    switch (pattern.kind) {
        case "atom":
        case "string": return pattern.value === value.value;
        case "number": return Object.is(pattern.value, value.value);
        case "reference": return pattern.type === value.type && pattern.id === value.id;
        case "compound": {
            const other = value;
            return pattern.functor === other.functor && pattern.args.length === other.args.length && pattern.args.every((item, i) => matchTerm(item, other.args[i], bindings));
        }
        case "list": {
            const other = value;
            return pattern.items.length === other.items.length && Boolean(pattern.tail) === Boolean(other.tail) && pattern.items.every((item, i) => matchTerm(item, other.items[i], bindings)) && (!pattern.tail || matchTerm(pattern.tail, other.tail, bindings));
        }
    }
}
function instantiate(template, bindings, name) {
    if (template.kind === "variable") {
        if (template.name === "_")
            throw new TermExpansionError("Anonymous variable cannot be used in replacement of macro " + name);
        const value = bindings.get(template.name);
        if (!value)
            throw new TermExpansionError("Unbound replacement variable " + template.name + " in macro " + name);
        return value;
    }
    if (template.kind === "compound")
        return { ...template, args: template.args.map(item => instantiate(item, bindings, name)) };
    if (template.kind === "list")
        return { ...template, items: template.items.map(item => instantiate(item, bindings, name)), ...(template.tail ? { tail: instantiate(template.tail, bindings, name) } : {}) };
    return template;
}
export function registerSourceMacros(registry, macros) {
    for (const macro of macros)
        registry.register(macro.name, term => {
            if (term.kind !== "clause")
                return undefined;
            const head = term.clause.head.args.length ? { kind: "compound", functor: term.clause.head.name, args: term.clause.head.args } : { kind: "atom", value: term.clause.head.name };
            const bindings = new Map();
            if (!matchTerm(macro.pattern, head, bindings))
                return undefined;
            return macro.replacements.map(replacement => {
                const expanded = instantiate(replacement, bindings, macro.name);
                if (expanded.kind !== "atom" && expanded.kind !== "compound")
                    throw new TermExpansionError("Macro " + macro.name + " must expand to a predicate head");
                const clause = { ...term.clause, head: expanded.kind === "atom" ? { name: expanded.value, args: [] } : { name: expanded.functor, args: expanded.args }, source: term.clause.source };
                return { kind: "clause", clause };
            });
        });
    return registry;
}
//# sourceMappingURL=term-expansion.js.map