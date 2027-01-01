export class TypeCheckError extends Error {
    constructor(message) { super(message); this.name = "TypeCheckError"; }
}
const supported = new Set(["any", "term", "atom", "string", "number", "integer", "float", "boolean", "list"]);
function isListSpec(type) {
    return typeof type === "object" && type.kind === "list";
}
function isReferenceSpec(type) {
    return typeof type === "object" && type.kind === "reference";
}
function isTypeVariable(type) {
    return typeof type === "object" && type.kind === "variable";
}
function ruleVariableType(name) { return { kind: "variable", name: "rulevar:" + name }; }
function occursTypeVariable(name, type, bindings, seen = new Set()) {
    if (isTypeVariable(type)) {
        if (type.name === name)
            return true;
        if (seen.has(type.name))
            return false;
        const bound = bindings.get(type.name);
        if (!bound)
            return false;
        seen.add(type.name);
        const occurs = occursTypeVariable(name, bound, bindings, seen);
        seen.delete(type.name);
        return occurs;
    }
    return isListSpec(type) && occursTypeVariable(name, type.item, bindings, seen);
}
function instantiateType(type, scope) {
    if (isTypeVariable(type))
        return { kind: "variable", name: scope + ":" + type.name };
    return isListSpec(type) ? { kind: "list", item: instantiateType(type.item, scope) } : type;
}
function resolveType(type, bindings, seen = new Set()) {
    if (isTypeVariable(type)) {
        const bound = bindings.get(type.name);
        if (!bound)
            return type;
        if (seen.has(type.name))
            throw new TypeCheckError("Recursive type binding involving " + type.name);
        seen.add(type.name);
        const resolved = resolveType(bound, bindings, seen);
        seen.delete(type.name);
        bindings.set(type.name, resolved);
        return resolved;
    }
    return isListSpec(type) ? { kind: "list", item: resolveType(type.item, bindings, seen) } : type;
}
function typeLabel(type) {
    return isListSpec(type) ? "list(" + typeLabel(type.item) + ")" : isReferenceSpec(type) ? "ref(" + type.name + ")" : isTypeVariable(type) ? type.name : type;
}
function parseType(term) {
    if (term.kind === "variable")
        return { kind: "variable", name: term.name };
    if (term.kind === "compound" && term.functor === "list" && term.args.length === 1) {
        return { kind: "list", item: parseType(term.args[0]) };
    }
    if (term.kind === "compound" && term.functor === "ref" && term.args.length === 1) {
        const name = term.args[0];
        if ((name.kind !== "atom" && name.kind !== "string") || !/^[a-z][A-Za-z0-9_]*$/.test(name.value))
            throw new TypeCheckError("ref(Type) requires a lowercase nominal type name");
        return { kind: "reference", name: name.value };
    }
    if (term.kind !== "atom" && term.kind !== "string")
        throw new TypeCheckError("Type names must be atoms, strings, variables, list(Type), or ref(Type)");
    if (!supported.has(term.value))
        throw new TypeCheckError("Unsupported Datalog type: " + term.value);
    return term.value;
}
function typeOf(term) {
    if (term.kind === "atom")
        return term.value === "true" || term.value === "false" ? "boolean" : "atom";
    if (term.kind === "string")
        return "string";
    if (term.kind === "number")
        return Number.isInteger(term.value) ? "integer" : "float";
    if (term.kind === "reference")
        return { kind: "reference", name: term.type };
    if (term.kind === "list") {
        if (term.items.length === 0)
            return { kind: "list", item: "any" };
        let itemType = typeOf(term.items[0]);
        for (const item of term.items.slice(1))
            itemType = unifyTypes(itemType, typeOf(item));
        return { kind: "list", item: itemType };
    }
    return "term";
}
function compatible(actual, expected) {
    if (isTypeVariable(actual) || isTypeVariable(expected))
        return true;
    if (actual === "any" || expected === "any" || expected === "term")
        return true;
    if (isReferenceSpec(actual) || isReferenceSpec(expected)) {
        return isReferenceSpec(actual) && isReferenceSpec(expected) && (expected.name === "any" || actual.name === expected.name);
    }
    if (isListSpec(expected)) {
        if (actual === "list")
            return true;
        return isListSpec(actual) && compatible(actual.item, expected.item);
    }
    if (isListSpec(actual))
        return expected === "list";
    if (expected === "number")
        return actual === "integer" || actual === "float" || actual === "number";
    if (expected === "float")
        return actual === "integer" || actual === "float" || actual === "number";
    if (expected === "integer")
        return actual === "integer";
    return actual === expected;
}
function unifyTypes(a, b, bindings = new Map()) {
    a = resolveType(a, bindings);
    b = resolveType(b, bindings);
    if (isTypeVariable(a)) {
        if (isTypeVariable(b) && a.name === b.name)
            return a;
        if (occursTypeVariable(a.name, b, bindings))
            throw new TypeCheckError("Recursive type: " + typeLabel(a) + " occurs in " + typeLabel(b));
        bindings.set(a.name, b);
        return resolveType(b, bindings);
    }
    if (isTypeVariable(b)) {
        if (occursTypeVariable(b.name, a, bindings))
            throw new TypeCheckError("Recursive type: " + typeLabel(b) + " occurs in " + typeLabel(a));
        bindings.set(b.name, a);
        return resolveType(a, bindings);
    }
    if (isListSpec(a) && isListSpec(b))
        return { kind: "list", item: unifyTypes(a.item, b.item, bindings) };
    if (compatible(a, b))
        return a === "any" || a === "term" ? b : a;
    if (compatible(b, a))
        return b === "any" || b === "term" ? a : b;
    throw new TypeCheckError("Incompatible types: " + typeLabel(a) + " and " + typeLabel(b));
}
function inferTermType(term, variables, bindings) {
    if (term.kind === "variable") {
        const type = variables.get(term.name) ?? ruleVariableType(term.name);
        variables.set(term.name, type);
        return resolveType(type, bindings);
    }
    if (term.kind === "list") {
        if (term.items.length === 0)
            return { kind: "list", item: "any" };
        let itemType = inferTermType(term.items[0], variables, bindings);
        for (const item of term.items.slice(1))
            itemType = unifyTypes(itemType, inferTermType(item, variables, bindings), bindings);
        return { kind: "list", item: itemType };
    }
    return typeOf(term);
}
function validateValue(term, expected, where, bindings = new Map(), variables) {
    if (term.kind === "variable" && variables) {
        const previous = variables.get(term.name) ?? ruleVariableType(term.name);
        variables.set(term.name, unifyTypes(previous, expected, bindings));
        return;
    }
    const actual = variables ? inferTermType(term, variables, bindings) : typeOf(term);
    if (!compatible(actual, expected))
        throw new TypeCheckError(where + ": expected " + typeLabel(expected) + ", got " + typeLabel(actual));
    const unified = unifyTypes(actual, expected, bindings);
    if (isListSpec(unified)) {
        if (term.kind !== "list")
            throw new TypeCheckError(where + ": expected " + typeLabel(unified) + ", got " + typeLabel(actual));
        term.items.forEach((item, index) => validateValue(item, unified.item, where + " item " + (index + 1), bindings, variables));
        if (term.tail)
            validateValue(term.tail, unified, where + " tail", bindings, variables);
    }
}
export function readPredicateTypeSignatures(program) {
    const signatures = new Map();
    for (const directive of program.directives) {
        if (directive.name !== "predicate_type" && directive.name !== "foreign_predicate")
            continue;
        const expectedArity = directive.name === "predicate_type" ? 2 : 4;
        if (directive.args.length !== expectedArity)
            throw new TypeCheckError(directive.name + "/" + expectedArity + " expected");
        const nameTerm = directive.args[directive.name === "predicate_type" ? 0 : 1];
        if (nameTerm.kind !== "atom" && nameTerm.kind !== "string")
            throw new TypeCheckError("Predicate name in " + directive.name + " must be an atom");
        const typesTerm = directive.args[directive.name === "predicate_type" ? 1 : 2];
        if (typesTerm.kind !== "list")
            throw new TypeCheckError(directive.name + " expects a list of argument types");
        const signature = typesTerm.items.map(parseType);
        const id = nameTerm.value + "/" + signature.length;
        if (signatures.has(id))
            throw new TypeCheckError("Duplicate predicate type declaration: " + id);
        signatures.set(id, signature);
    }
    return signatures;
}
export function validatePredicateArguments(signatures, predicateKey, args) {
    const signature = signatures.get(predicateKey);
    if (!signature)
        return;
    if (signature.length !== args.length)
        throw new TypeCheckError("Predicate " + predicateKey + " expected arity " + signature.length + ", got " + args.length);
    const bindings = new Map();
    args.forEach((arg, index) => validateValue(arg, signature[index], "Predicate " + predicateKey + " argument " + (index + 1), bindings));
}
export function validateProgramTypes(program, foreign, foreignPredicates = []) {
    const signatures = readPredicateTypeSignatures(program);
    const foreignMap = new Map(foreign.map((fn) => [fn.name + "/" + fn.argumentTypes.length, fn]));
    const foreignPredicateMap = new Map(foreignPredicates.map((fn) => [fn.name + "/" + fn.argumentTypes.length, fn]));
    const validType = (value) => {
        const nested = /^(list|ref)\((.+)\)$/.exec(value);
        if (nested) {
            if (nested[1] === "list")
                return { kind: "list", item: validType(nested[2]) };
            if (!/^[a-z][A-Za-z0-9_]*$/.test(nested[2]))
                throw new TypeCheckError("Invalid nominal reference type: " + value);
            return { kind: "reference", name: nested[2] };
        }
        if (!supported.has(value))
            throw new TypeCheckError("Unsupported foreign function or predicate type: " + value);
        return value;
    };
    for (const fn of foreign) {
        for (const type of fn.argumentTypes)
            validType(type);
        validType(fn.returnType);
    }
    for (const predicate of foreignPredicates)
        for (const type of predicate.argumentTypes)
            validType(type);
    for (const clause of program.clauses) {
        const vars = new Map();
        const ruleTypeBindings = new Map();
        let predicateInstantiation = 0;
        const constrain = (term, expected, where, typeBindings = ruleTypeBindings) => {
            if (term.kind === "variable") {
                const previous = vars.get(term.name) ?? ruleVariableType(term.name);
                vars.set(term.name, unifyTypes(previous, expected, typeBindings));
                return;
            }
            validateValue(term, expected, where, typeBindings, vars);
        };
        const checkPredicate = (name, args, where) => {
            const signature = signatures.get(name + "/" + args.length);
            if (!signature)
                return;
            const scope = "predicate" + (predicateInstantiation++);
            args.forEach((arg, index) => constrain(arg, instantiateType(signature[index], scope), where + " argument " + (index + 1), ruleTypeBindings));
        };
        const checkExpression = (expression, where) => {
            if (expression.kind === "number")
                return Number.isInteger(expression.value) ? "integer" : "float";
            if (expression.kind === "variable") {
                constrain({ kind: "variable", name: expression.name }, "number", where);
                return "number";
            }
            if (expression.kind === "call") {
                const declaration = foreignMap.get(expression.name + "/" + expression.args.length);
                if (!declaration)
                    throw new TypeCheckError(where + ": undeclared foreign function " + expression.name + "/" + expression.args.length);
                expression.args.forEach((arg, index) => constrain(arg, validType(declaration.argumentTypes[index]), where + " argument " + (index + 1)));
                const result = validType(declaration.returnType);
                if (!compatible(result, "number"))
                    throw new TypeCheckError(where + ": foreign function " + expression.name + " returns " + result + ", not a numeric type");
                return result;
            }
            if (expression.kind === "unary")
                return checkExpression(expression.operand, where);
            const left = checkExpression(expression.left, where), right = checkExpression(expression.right, where);
            if (!compatible(left, "number") || !compatible(right, "number"))
                throw new TypeCheckError(where + ": arithmetic operands must be numeric");
            return "number";
        };
        checkPredicate(clause.head.name, clause.head.args, "Rule head " + clause.head.name);
        for (const goal of clause.body) {
            if (goal.kind === "call") {
                checkPredicate(goal.predicate.name, goal.predicate.args, "Call " + goal.predicate.name);
                continue;
            }
            if (goal.kind === "is") {
                constrain(goal.target, "number", "Arithmetic target");
                checkExpression(goal.expression, "Arithmetic expression");
                continue;
            }
            if (goal.kind === "unify") {
                const left = goal.left, right = goal.right;
                if (left.kind === "variable" && right.kind !== "variable")
                    constrain(left, inferTermType(right, vars, ruleTypeBindings), "Unification");
                else if (right.kind === "variable" && left.kind !== "variable")
                    constrain(right, inferTermType(left, vars, ruleTypeBindings), "Unification");
                else if (left.kind === "variable" && right.kind === "variable") {
                    const unified = unifyTypes(vars.get(left.name) ?? ruleVariableType(left.name), vars.get(right.name) ?? ruleVariableType(right.name), ruleTypeBindings);
                    vars.set(left.name, unified);
                    vars.set(right.name, unified);
                }
                else {
                    const a = inferTermType(left, vars, ruleTypeBindings), b = inferTermType(right, vars, ruleTypeBindings);
                    if (!compatible(a, b) && !compatible(b, a))
                        throw new TypeCheckError("Unification between incompatible types " + typeLabel(a) + " and " + typeLabel(b));
                    const unified = unifyTypes(a, b, ruleTypeBindings);
                    validateValue(left, unified, "Unification left operand", ruleTypeBindings, vars);
                    validateValue(right, unified, "Unification right operand", ruleTypeBindings, vars);
                }
                continue;
            }
            if (goal.kind === "compare" && goal.operator !== "=" && goal.operator !== "\\=") {
                constrain(goal.left, "number", "Comparison left operand");
                constrain(goal.right, "number", "Comparison right operand");
            }
        }
    }
}
//# sourceMappingURL=types.js.map