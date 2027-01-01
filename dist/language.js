function atom(term, label) {
    if (!term || (term.kind !== "atom" && term.kind !== "string"))
        throw new Error(label + " must be an atom or string");
    return term.value;
}
function positions(term, label) {
    if (!term || term.kind !== "list" || term.tail)
        throw new Error(label + " must be a proper list of positions");
    const values = term.items.map(item => { if (item.kind !== "number" || !Number.isInteger(item.value) || item.value < 1)
        throw new Error(label + " positions must be positive integers"); return item.value; });
    if (new Set(values).size !== values.length)
        throw new Error(label + " contains duplicate positions");
    if (!values.length)
        throw new Error(label + " must not be empty");
    return values;
}
export function readLanguageDeclarations(program) {
    const modes = new Map(), indexes = new Map(), dependencies = new Map(), predicateFields = new Map(), finiteDomains = new Map();
    for (const directive of program.directives) {
        if (directive.name === "predicate_fields") {
            if (directive.args.length !== 2)
                throw new Error("predicate_fields/2 expected: predicate_fields(Predicate, [field, ...])");
            const name = atom(directive.args[0], "Predicate name"), list = directive.args[1];
            if (!list || list.kind !== "list" || list.tail || !list.items.length)
                throw new Error("predicate_fields/2 expects a nonempty proper list");
            const fields = list.items.map(item => atom(item, "Predicate field"));
            if (new Set(fields).size !== fields.length)
                throw new Error("Duplicate predicate field in " + name);
            if (predicateFields.has(name))
                throw new Error("Duplicate predicate_fields declaration: " + name);
            predicateFields.set(name, fields);
        }
        else if (directive.name === "finite_domain") {
            if (directive.args.length !== 2)
                throw new Error("finite_domain/2 expected: finite_domain(Name, [Value, ...])");
            const name = atom(directive.args[0], "Finite-domain name"), list = directive.args[1];
            if (!list || list.kind !== "list" || list.tail || !list.items.length)
                throw new Error("finite_domain/2 expects a nonempty proper list");
            if (list.items.some(item => item.kind === "variable" || item.kind === "compound" || item.kind === "list" || item.kind === "reference"))
                throw new Error("Finite-domain values must be ground scalar terms");
            const keys = list.items.map(item => JSON.stringify(item));
            if (new Set(keys).size !== keys.length)
                throw new Error("Duplicate value in finite domain " + name);
            if (finiteDomains.has(name))
                throw new Error("Duplicate finite_domain declaration: " + name);
            finiteDomains.set(name, list.items);
        }
        else if (directive.name === "predicate_mode") {
            if (directive.args.length !== 2)
                throw new Error("predicate_mode/2 expected");
            const name = atom(directive.args[0], "Predicate name"), list = directive.args[1];
            if (!list || list.kind !== "list" || list.tail)
                throw new Error("predicate_mode/2 expects a list of modes");
            const values = list.items.map(item => atom(item, "Predicate mode"));
            if (values.some(value => !["any", "in", "out", "inout"].includes(value)))
                throw new Error("Unsupported predicate mode");
            if (modes.has(name + "/" + values.length))
                throw new Error("Duplicate predicate_mode declaration: " + name + "/" + values.length);
            modes.set(name + "/" + values.length, values);
        }
        else if (directive.name === "index") {
            if (directive.args.length !== 3)
                throw new Error("index/3 expected: index(Predicate, Arity, Positions)");
            const name = atom(directive.args[0], "Index predicate name"), arity = directive.args[1];
            if (arity?.kind !== "number" || !Number.isInteger(arity.value) || arity.value < 1)
                throw new Error("Index arity must be a positive integer");
            const positionsList = positions(directive.args[2], "Index");
            if (positionsList.some(position => position > arity.value))
                throw new Error("Index position exceeds predicate arity");
            const key = name + "/" + arity.value, existing = indexes.get(key) ?? [];
            if (existing.some(value => value.join(",") === positionsList.join(",")))
                throw new Error("Duplicate index declaration: " + name);
            indexes.set(key, [...existing, positionsList]);
        }
        else if (directive.name === "functional_dependency") {
            if (directive.args.length !== 4)
                throw new Error("functional_dependency/4 expected: functional_dependency(Predicate, Arity, Determinant, Dependent)");
            const name = atom(directive.args[0], "Functional dependency predicate name"), arity = directive.args[1];
            if (arity?.kind !== "number" || !Number.isInteger(arity.value) || arity.value < 1)
                throw new Error("Functional dependency arity must be a positive integer");
            const determinant = positions(directive.args[2], "Functional dependency determinant"), dependent = positions(directive.args[3], "Functional dependency dependent");
            if ([...determinant, ...dependent].some(position => position > arity.value))
                throw new Error("Functional dependency position exceeds predicate arity");
            if (dependent.some(position => determinant.includes(position)))
                throw new Error("Functional dependency determinant and dependent positions must be disjoint");
            const key = name + "/" + arity.value, list = dependencies.get(key) ?? [];
            if (list.some(item => item.determinant.join(",") === determinant.join(",") && item.dependent.join(",") === dependent.join(",")))
                throw new Error("Duplicate functional dependency: " + name);
            list.push({ determinant, dependent });
            dependencies.set(key, list);
        }
    }
    for (const [name, fields] of predicateFields) {
        const clauses = program.clauses.filter(clause => clause.head.name === name);
        for (const clause of clauses)
            if (clause.head.args.length !== fields.length)
                throw new Error("predicate_fields declaration for " + name + " has " + fields.length + " fields but a clause has arity " + clause.head.args.length);
    }
    return { modes, indexes, dependencies, predicateFields, finiteDomains };
}
let generated = 0;
const loweredPrograms = new WeakMap();
const fresh = () => ({ kind: "variable", name: "__aynayn_pattern_" + (++generated) });
function lowerRecord(reference, record, extra) {
    if (record.kind !== "compound" || record.functor !== "$record")
        throw new Error("Expected a structural record pattern");
    const fields = record.args.map(field => {
        if (field.kind !== "compound" || field.functor !== "$field" || field.args.length !== 2)
            throw new Error("Malformed structural record pattern");
        return { name: atom(field.args[0], "Record field"), value: field.args[1] };
    });
    const names = fields.map(field => ({ kind: "atom", value: field.name }));
    const values = fields.map(field => lowerTerm(field.value, extra));
    extra.unshift({ kind: "call", predicate: { name: "ref_fields", args: [reference, { kind: "list", items: names }, { kind: "compound", functor: "values", args: values }] } });
}
function lowerTerm(term, extra) {
    if (term.kind === "compound" && term.functor === "$record") {
        const reference = fresh();
        lowerRecord(reference, term, extra);
        return reference;
    }
    if (term.kind === "compound")
        return { ...term, args: term.args.map(value => lowerTerm(value, extra)) };
    if (term.kind === "list")
        return { ...term, items: term.items.map(value => lowerTerm(value, extra)), ...(term.tail ? { tail: lowerTerm(term.tail, extra) } : {}) };
    return term;
}
function expandGoal(goal, declarations) {
    if (goal.kind === "not") {
        if (goalHasLanguageSyntax(goal.goal))
            throw new Error("Structural records and sequence macros are not supported under negation");
        return [goal];
    }
    if (goal.kind === "unify" || goal.kind === "compare") {
        if (containsRecord(goal.left) || containsRecord(goal.right))
            throw new Error("Structural records must be used as positive predicate patterns");
        return [goal];
    }
    if (goal.kind === "is") {
        if (containsRecord(goal.target))
            throw new Error("Structural records must be used as positive predicate patterns");
        return [goal];
    }
    const { name, args } = goal.predicate;
    if (name === "record") {
        if (args.length !== 2)
            throw new Error("record/2 expects record(Reference, {field: Value, ...})");
        const extra = [];
        lowerRecord(args[0], args[1], extra);
        return extra;
    }
    if (name === "named") {
        if (args.length !== 2 || args[1].kind !== "compound" || args[1].functor !== "$record")
            throw new Error("named/2 expects named(Predicate, {field: Value, ...})");
        const predicateName = atom(args[0], "Named predicate"), fieldOrder = declarations.predicateFields.get(predicateName);
        if (!fieldOrder)
            throw new Error("No predicate_fields declaration for " + predicateName);
        const supplied = new Map();
        for (const field of args[1].args) {
            if (field.kind !== "compound" || field.functor !== "$field" || field.args.length !== 2)
                throw new Error("Malformed named predicate field");
            const fieldName = atom(field.args[0], "Named predicate field");
            if (!fieldOrder.includes(fieldName))
                throw new Error("Unknown field " + fieldName + " for predicate " + predicateName);
            supplied.set(fieldName, field.args[1]);
        }
        if (!supplied.size)
            throw new Error("named/2 requires at least one supplied field");
        const positional = fieldOrder.map(field => supplied.has(field) ? supplied.get(field) : fresh());
        const extra = [];
        const lowered = positional.map(term => lowerTerm(term, extra));
        return [{ kind: "call", predicate: { name: predicateName, args: lowered } }, ...extra];
    }
    if (name === "in_domain") {
        if (args.length !== 2)
            throw new Error("in_domain/2 expects in_domain(Value, DomainName)");
        const domainName = atom(args[1], "Finite-domain name"), values = declarations.finiteDomains.get(domainName);
        if (!values)
            throw new Error("Unknown finite domain " + domainName);
        return [{ kind: "call", predicate: { name: "__domain_" + domainName, args: [args[0]] } }];
    }
    if (name === "sequence") {
        if (args.length !== 2 || args[1].kind !== "list" || args[1].tail)
            throw new Error("sequence/2 expects sequence(Start, [Item, ...])");
        const items = args[1].items;
        if (!items.length)
            throw new Error("sequence/2 requires at least one item");
        const result = [];
        let position = args[0];
        for (let i = 0; i < items.length; i++) {
            const sourceItem = items[i];
            const item = sourceItem.kind === "variable" && sourceItem.name === "_" ? fresh() : sourceItem;
            result.push({ kind: "call", predicate: { name: "token", args: [position, item] } });
            if (i < items.length - 1) {
                const next = fresh();
                result.push({ kind: "call", predicate: { name: "next", args: [position, next] } });
                position = next;
            }
        }
        return result;
    }
    if (name === "span_sequence") {
        const list = args.at(-1);
        if (!list || list.kind !== "list" || list.tail || !list.items.length)
            throw new Error("span_sequence expects a nonempty proper list of predicates");
        let boundaries;
        if (args.length === 2) {
            const cuts = args[0];
            if (!cuts || cuts.kind !== "list" || cuts.tail || cuts.items.length !== list.items.length + 1)
                throw new Error("span_sequence/2 expects one more boundary than constituents");
            boundaries = cuts.items;
        }
        else if (args.length === 3) {
            boundaries = [args[0], ...Array.from({ length: list.items.length - 1 }, fresh), args[1]];
        }
        else
            throw new Error("span_sequence/2 or span_sequence/3 expected");
        return list.items.flatMap((item, i) => {
            if (item.kind !== "atom" && item.kind !== "compound")
                throw new Error("span_sequence constituents must be predicates");
            const predicate = { name: item.kind === "atom" ? item.value : item.functor,
                args: [boundaries[i], boundaries[i + 1], ...(item.kind === "compound" ? item.args : [])] };
            // A span sequence is a macro for positive relation calls, not a
            // Prolog procedural goal or another sequence macro.
            if (["span_sequence", "sequence", "record"].includes(predicate.name))
                throw new Error("Nested span macros are not supported");
            return expandGoal({ kind: "call", predicate }, declarations);
        });
    }
    const extra = [];
    const lowered = args.map(arg => lowerTerm(arg, extra));
    return [{ kind: "call", predicate: { name, args: lowered } }, ...extra];
}
function goalHasLanguageSyntax(goal) {
    if (goal.kind === "call")
        return goal.predicate.name === "sequence" && goal.predicate.args.length === 2
            || goal.predicate.name === "record" && goal.predicate.args.length === 2
            || goal.predicate.name === "span_sequence"
            || goal.predicate.name === "named" || goal.predicate.name === "in_domain"
            || goal.predicate.args.some(containsRecord);
    if (goal.kind === "not")
        return goalHasLanguageSyntax(goal.goal);
    if (goal.kind === "unify" || goal.kind === "compare")
        return containsRecord(goal.left) || containsRecord(goal.right);
    return containsRecord(goal.target);
}
export function lowerLanguageSyntax(program) {
    const cached = loweredPrograms.get(program);
    if (cached)
        return cached;
    const declarations = readLanguageDeclarations(program);
    if (!program.clauses.some(clause => clause.body.some(goalHasLanguageSyntax) || clause.head.args.some(containsRecord)) && !declarations.finiteDomains.size) {
        loweredPrograms.set(program, program);
        return program;
    }
    generated = 0;
    const clauses = program.clauses.map(clause => {
        const body = clause.body.flatMap(goal => expandGoal(goal, declarations));
        if (clause.head.args.some(containsRecord))
            throw new Error("Structural record patterns are supported in rule bodies, not rule heads");
        return { ...clause, body };
    });
    for (const [domainName, values] of declarations.finiteDomains) {
        const predicate = "__domain_" + domainName;
        const existing = program.clauses.filter(clause => clause.head.name === predicate);
        if (existing.length) {
            const actual = existing.filter(clause => clause.body.length === 0 && clause.head.args.length === 1).map(clause => JSON.stringify(clause.head.args[0]));
            const expected = values.map(value => JSON.stringify(value));
            if (actual.length !== expected.length || expected.some(value => !actual.includes(value)))
                throw new Error("Reserved finite-domain predicate conflicts with declaration: " + predicate);
            continue;
        }
        for (const value of values)
            clauses.push({ head: { name: predicate, args: [value] }, body: [], source: { offset: 0, line: 1, column: 1 } });
    }
    const lowered = { ...program, clauses };
    loweredPrograms.set(program, lowered);
    loweredPrograms.set(lowered, lowered);
    return lowered;
}
function containsRecord(term) { return term.kind === "compound" && (term.functor === "$record" || term.args.some(containsRecord)) || term.kind === "list" && (term.items.some(containsRecord) || Boolean(term.tail && containsRecord(term.tail))); }
//# sourceMappingURL=language.js.map