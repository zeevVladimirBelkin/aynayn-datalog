// SPDX-License-Identifier: MPL-2.0
import { externalRef, getExternalValue } from "./ast.js";
/** Creates an immutable, typed reference to a candidate morphological analysis. */
export function createMorphAnalysis(data) {
    if (!data || typeof data !== "object")
        throw new TypeError("Morphological analysis data must be an object");
    if (typeof data.id !== "string" || data.id.length === 0)
        throw new TypeError("Morphological analysis ID must be a non-empty string");
    if (data.token?.kind !== "reference" || data.token.type !== "token") {
        throw new TypeError("Morphological analysis must reference a ref(token)");
    }
    if (typeof data.language !== "string" || data.language.length === 0)
        throw new TypeError("Morphological analysis language must be a non-empty string");
    if (!data.features || typeof data.features !== "object" || Array.isArray(data.features)) {
        throw new TypeError("Morphological analysis features must be a record");
    }
    if (data.lemma !== undefined && typeof data.lemma !== "string")
        throw new TypeError("Morphological analysis lemma must be a string");
    if (data.partOfSpeech !== undefined && typeof data.partOfSpeech !== "string")
        throw new TypeError("Morphological analysis partOfSpeech must be a string");
    if (data.source !== undefined && typeof data.source !== "string")
        throw new TypeError("Morphological analysis source must be a string");
    const features = Object.create(null);
    for (const [name, value] of Object.entries(data.features)) {
        if (!name)
            throw new TypeError("Morphological feature names must not be empty");
        features[name] = freezeFeatureValue(value, name);
    }
    const analysis = Object.freeze({
        id: data.id,
        token: data.token,
        language: data.language,
        ...(data.lemma !== undefined ? { lemma: data.lemma } : {}),
        ...(data.partOfSpeech !== undefined ? { partOfSpeech: data.partOfSpeech } : {}),
        features: Object.freeze(features),
        ...(data.source !== undefined ? { source: data.source } : {})
    });
    return externalRef("morph_analysis", analysis, data.id);
}
function freezeFeatureValue(value, name, ancestors = new Set()) {
    if (value === null || typeof value === "string" || typeof value === "boolean")
        return value;
    if (typeof value === "number") {
        if (!Number.isFinite(value))
            throw new TypeError("Morphological feature " + name + " must be finite");
        return value;
    }
    if (!Array.isArray(value))
        throw new TypeError("Morphological feature " + name + " must be a scalar or array of scalars");
    if (ancestors.has(value))
        throw new TypeError("Morphological feature " + name + " contains a circular array");
    ancestors.add(value);
    try {
        return Object.freeze(value.map((item) => freezeFeatureValue(item, name, ancestors)));
    }
    finally {
        ancestors.delete(value);
    }
}
function isReferenceTerm(value) {
    if (!value || typeof value !== "object")
        return false;
    const candidate = value;
    return candidate.kind === "reference"
        && typeof candidate.type === "string"
        && typeof candidate.id === "string"
        && candidate.value !== null
        && typeof candidate.value === "object";
}
function valueToTerm(value, ancestors) {
    if (isReferenceTerm(value))
        return value;
    if (value === null)
        return { kind: "atom", value: "null" };
    if (typeof value === "string")
        return { kind: "string", value };
    if (typeof value === "boolean")
        return { kind: "atom", value: value ? "true" : "false" };
    if (typeof value === "number") {
        if (!Number.isFinite(value))
            throw new TypeError("Reference fields cannot expose non-finite numbers");
        return { kind: "number", value };
    }
    if (Array.isArray(value)) {
        if (ancestors.has(value))
            throw new TypeError("Circular arrays cannot be exposed as Datalog lists");
        ancestors.add(value);
        try {
            return { kind: "list", items: value.map((item) => valueToTerm(item, ancestors)) };
        }
        finally {
            ancestors.delete(value);
        }
    }
    if (typeof value === "object")
        return externalRef("object", value);
    throw new TypeError("Unsupported reference field value: " + typeof value);
}
function fieldName(term) {
    return term.kind === "atom" || term.kind === "string" ? term.value : undefined;
}
/**
 * Relational FFI predicate ref_field(Reference, Field, Value).
 *
 * With Field bound it reads one own enumerable data property. With Field
 * unbound it enumerates own enumerable data properties. Accessors and
 * inherited properties are deliberately ignored, so reading a field never
 * invokes application getters or walks a prototype chain.
 */
export function referenceField(args) {
    if (args.length !== 3)
        throw new Error("ref_field/3 expected");
    const reference = args[0];
    const object = getExternalValue(reference);
    const field = args[1];
    const requestedName = fieldName(field);
    if (field.kind !== "variable" && requestedName === undefined)
        return [];
    const names = requestedName === undefined ? Object.keys(object) : [requestedName];
    const rows = [];
    for (const name of names) {
        const descriptor = Object.getOwnPropertyDescriptor(object, name);
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor))
            continue;
        rows.push([
            reference,
            { kind: "atom", value: name },
            valueToTerm(descriptor.value, new Set())
        ]);
    }
    return rows;
}
/**
 * Relational projection ref_fields(Reference, Names, Values).
 * Names is a ground list of atom/string keys; Values is a values(...)
 * compound containing the corresponding Datalog terms. The compound permits
 * heterogeneous values. The row succeeds only when every requested own data
 * property exists. Accessors and inherited properties are never evaluated.
 */
export function referenceFields(args) {
    if (args.length !== 3)
        throw new Error("ref_fields/3 expected");
    const reference = args[0];
    const object = getExternalValue(reference);
    const namesTerm = args[1];
    if (namesTerm.kind !== "list" || namesTerm.tail !== undefined)
        return [];
    const values = [];
    for (const item of namesTerm.items) {
        const name = fieldName(item);
        if (name === undefined)
            return [];
        const descriptor = Object.getOwnPropertyDescriptor(object, name);
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor))
            return [];
        values.push(valueToTerm(descriptor.value, new Set()));
    }
    return [[reference, namesTerm, { kind: "compound", functor: "values", args: values }]];
}
//# sourceMappingURL=references.js.map