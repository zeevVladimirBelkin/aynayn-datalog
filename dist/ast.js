const generatedReferenceIds = new WeakMap();
let nextGeneratedReferenceId = 1;
export function externalRef(type, value, id) {
    if (typeof type !== "string" || !/^[a-z][A-Za-z0-9_]*$/.test(type))
        throw new TypeError("External reference type must be a lowercase identifier");
    if (value === null || typeof value !== "object")
        throw new TypeError("External references require an object value");
    if (id !== undefined && typeof id !== "string")
        throw new TypeError("External reference ID must be a string");
    let referenceId = id;
    if (referenceId === undefined) {
        referenceId = generatedReferenceIds.get(value);
        if (referenceId === undefined) {
            referenceId = "auto:" + nextGeneratedReferenceId++;
            generatedReferenceIds.set(value, referenceId);
        }
    }
    if (!referenceId)
        throw new TypeError("External reference ID must not be empty");
    return Object.freeze({ kind: "reference", type, id: referenceId, value });
}
export function getExternalValue(term, expectedType) {
    if (term.kind !== "reference")
        throw new TypeError("Expected an external reference term");
    if (expectedType !== undefined && term.type !== expectedType) {
        throw new TypeError("Expected external reference ref(" + expectedType + "), got ref(" + term.type + ")");
    }
    return term.value;
}
const immutableTerms = new WeakSet();
export function freezeTerm(term) {
    if (term.kind === "compound") {
        term.args.forEach(freezeTerm);
        Object.freeze(term.args);
    }
    else if (term.kind === "list") {
        term.items.forEach(freezeTerm);
        Object.freeze(term.items);
        if (term.tail)
            freezeTerm(term.tail);
    }
    Object.freeze(term);
    immutableTerms.add(term);
}
export function isTermIdentityStable(term) {
    return immutableTerms.has(term) || (term.kind === "reference" && Object.isFrozen(term));
}
const frozenTermIdentities = new WeakMap();
export function termIdentity(term) {
    const cacheable = isTermIdentityStable(term);
    if (cacheable) {
        const cached = frozenTermIdentities.get(term);
        if (cached !== undefined)
            return cached;
    }
    let identity;
    switch (term.kind) {
        case "variable":
            identity = "var:" + JSON.stringify(term.name);
            break;
        case "atom":
            identity = "atom:" + JSON.stringify(term.value);
            break;
        case "string":
            identity = "string:" + JSON.stringify(term.value);
            break;
        case "number":
            identity = "number:" + (Object.is(term.value, -0) ? "-0" : String(term.value));
            break;
        case "reference":
            identity = "ref:" + JSON.stringify(term.type) + ":" + JSON.stringify(term.id);
            break;
        case "compound":
            identity = "compound:" + JSON.stringify(term.functor) + "(" + term.args.map(termIdentity).join(",") + ")";
            break;
        case "list":
            identity = "list:[" + term.items.map(termIdentity).join(",") + "]" + (term.tail ? "|" + termIdentity(term.tail) : "");
            break;
    }
    if (cacheable)
        frozenTermIdentities.set(term, identity);
    return identity;
}
export function tupleIdentity(terms) {
    return "tuple:[" + terms.map(termIdentity).join(",") + "]";
}
export function bindingsIdentity(bindings) {
    return Object.keys(bindings).sort().map((name) => JSON.stringify(name) + "=" + termIdentity(bindings[name])).join("|");
}
//# sourceMappingURL=ast.js.map