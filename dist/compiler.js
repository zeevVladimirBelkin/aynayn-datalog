import { parse } from "./parser.js";
import { readForeignDeclarations, readForeignPredicateDeclarations } from "./ffi.js";
import { validateProgramTypes } from "./types.js";
import { lowerLanguageSyntax, readLanguageDeclarations } from "./language.js";
import { expandProgramTerms, registerSourceMacros, TermExpansionRegistry } from "./term-expansion.js";
export { TermExpansionRegistry, TermExpansionError, expandProgramTerms, registerSourceMacros } from "./term-expansion.js";
export class CompileError extends Error {
    constructor(message) { super(message); this.name = "CompileError"; }
}
function jsonTerm(value, file, predicate, atomStrings = false) {
    // Explicit one-key terms override the predicate-wide default string interpretation.
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        const entries = Object.entries(value);
        const [kind, termValue] = entries[0] ?? [];
        if (entries.length === 1 && (kind === "atom" || kind === "string") && typeof termValue === "string")
            return { kind, value: termValue };
        throw new CompileError("Invalid explicit JSON term for predicate " + predicate + " in " + file + ": expected an object with exactly one atom or string key and a string value");
    }
    if (typeof value === "string")
        return { kind: atomStrings ? "atom" : "string", value };
    if (typeof value === "number" && Number.isFinite(value))
        return { kind: "number", value };
    if (atomStrings)
        throw new CompileError("numbersOrAtoms for " + predicate + " in " + file + " accepts only finite numbers and strings or explicit atom/string terms");
    if (typeof value === "boolean")
        return { kind: "atom", value: String(value) };
    if (value === null)
        return { kind: "atom", value: "null" };
    if (Array.isArray(value))
        return { kind: "list", items: value.map((item) => jsonTerm(item, file, predicate)) };
    throw new CompileError("Unsupported JSON value for predicate " + predicate + " in " + file);
}
function jsonFacts(source, file) {
    let data;
    try {
        data = JSON.parse(source.replace(/^\uFEFF/, ""));
    }
    catch (error) {
        throw new CompileError("Invalid JSON in " + file + ": " + (error instanceof Error ? error.message : String(error)));
    }
    if (!data || typeof data !== "object" || Array.isArray(data))
        throw new CompileError("JSON facts file " + file + " must contain an object keyed by predicate name");
    const clauses = [];
    for (const [name, entries] of Object.entries(data)) {
        if (!/^[a-z][A-Za-z0-9_]*$/.test(name))
            throw new CompileError("Invalid predicate name " + JSON.stringify(name) + " in " + file);
        let values;
        let atomStrings = false;
        if (Array.isArray(entries))
            values = entries;
        else if (entries !== null && typeof entries === "object" && !Array.isArray(entries)) {
            const declaration = entries;
            if (Object.keys(declaration).length !== 1 || !Object.hasOwn(declaration, "numbersOrAtoms") || !Array.isArray(declaration.numbersOrAtoms))
                throw new CompileError("JSON facts for " + name + " in " + file + " must be an array or an object containing only a numbersOrAtoms array");
            values = declaration.numbersOrAtoms;
            atomStrings = true;
        }
        else
            throw new CompileError("JSON facts for " + name + " in " + file + " must be an array or a numbersOrAtoms declaration");
        const marker = source.indexOf(JSON.stringify(name)), prefix = marker < 0 ? "" : source.slice(0, marker);
        const line = (prefix.match(/\n/g)?.length ?? 0) + 1, lastNewline = prefix.lastIndexOf("\n"), column = marker < 0 ? 1 : marker - lastNewline;
        for (const entry of values) {
            // A row is a multi-argument fact in either JSON declaration form.
            const convert = (value) => jsonTerm(value, file, name, atomStrings);
            const args = Array.isArray(entry) ? entry.map(convert) : [convert(entry)];
            clauses.push({ head: { name, args }, body: [], source: { offset: Math.max(0, marker), line, column, file } });
        }
    }
    return { clauses, directives: [] };
}
/** Expands static consults and records dynamic JSON consult schemas without embedding their values. */
export async function loadProgramFile(entryFile, buildMode = "production") {
    const { readFile, realpath } = await import("node:fs/promises");
    const { dirname, extname, resolve, relative, sep } = await import("node:path");
    const clauses = [], directives = [], directiveSources = [], dynamicConsults = [], termExpansionMacros = [];
    const loaded = new Set(), loadedMacroFiles = new Set(), active = [];
    const visit = async (requestedPath) => {
        const file = await realpath(resolve(requestedPath));
        if (active.includes(file))
            throw new CompileError("Cyclic consult dependency: " + [...active, file].join(" -> "));
        if (loaded.has(file))
            return;
        const extension = extname(file).toLowerCase();
        if (extension !== ".pl" && extension !== ".json")
            throw new CompileError("Unsupported consult file type " + (extension || "(no extension)") + ": " + file);
        active.push(file);
        try {
            const source = await readFile(file, "utf8");
            if (extension === ".json")
                clauses.push(...jsonFacts(source, file).clauses);
            else {
                const program = parse(source.replace(/^\uFEFF/, ""), file);
                for (let directiveIndex = 0; directiveIndex < program.directives.length; directiveIndex++) {
                    const directive = program.directives[directiveIndex];
                    if (directive.name !== "consult") {
                        directives.push(directive);
                        directiveSources.push(program.directiveSources?.[directiveIndex] ?? { offset: 0, line: 1, column: 1, file });
                        continue;
                    }
                    if (directive.args.length !== 1 && directive.args.length !== 2)
                        throw new CompileError("consult/1 or consult/2 expected in " + file);
                    const target = directive.args[0];
                    if (target.kind !== "string" && target.kind !== "atom")
                        throw new CompileError("consult path must be a string or atom in " + file);
                    const mode = directive.args[1];
                    if (mode && mode.kind !== "atom")
                        throw new CompileError("consult/2 mode must be the atom static, dynamic, configurable, mode_dependent or macros in " + file);
                    if (mode && mode.value !== "static" && mode.value !== "dynamic" && mode.value !== "mode_dependent" && mode.value !== "configurable" && mode.value !== "macros")
                        throw new CompileError("Unsupported consult mode " + mode.value + " in " + file);
                    const dependency = resolve(dirname(file), target.value);
                    if (mode?.value === "macros") {
                        if (extname(dependency).toLowerCase() !== ".pl")
                            throw new CompileError("Macro consult requires a .pl source file: " + dependency);
                        const canonical = await realpath(dependency);
                        if (active.includes(canonical))
                            throw new CompileError("Cyclic consult dependency: " + [...active, canonical].join(" -> "));
                        if (loadedMacroFiles.has(canonical))
                            continue;
                        const macroProgram = parse((await readFile(canonical, "utf8")).replace(/^\uFEFF/, ""), canonical);
                        if (macroProgram.directives.length)
                            throw new CompileError("Macro library must not contain directives: " + canonical);
                        if (!macroProgram.clauses.length)
                            throw new CompileError("Macro library contains no term_expansion/2 declarations: " + canonical);
                        for (const declaration of macroProgram.clauses) {
                            if (declaration.head.name !== "term_expansion" || declaration.head.args.length !== 2 || declaration.body.length)
                                throw new CompileError("Macro library may contain only term_expansion(Pattern, Replacement) facts: " + canonical + ":" + declaration.source.line);
                            const [pattern, replacement] = declaration.head.args;
                            if (!pattern || pattern.kind === "variable" || pattern.kind === "reference")
                                throw new CompileError("Macro pattern must be an atom or compound term: " + canonical + ":" + declaration.source.line);
                            const replacements = replacement?.kind === "list" ? replacement.items : (replacement ? [replacement] : []);
                            if (!replacements.length)
                                throw new CompileError("Macro replacement must not be empty: " + canonical + ":" + declaration.source.line);
                            for (const item of replacements)
                                if (item.kind !== "atom" && item.kind !== "compound")
                                    throw new CompileError("Macro replacement entries must be predicate heads: " + canonical + ":" + declaration.source.line);
                            termExpansionMacros.push({ pattern, replacements, source: declaration.source, name: "source-macro-" + (termExpansionMacros.length + 1) });
                        }
                        loadedMacroFiles.add(canonical);
                        continue;
                    }
                    // configurable/mode_dependent keeps facts replaceable in training;
                    // production folds the consulted inventory into the generated program.
                    const effectiveMode = (mode?.value === "mode_dependent" || mode?.value === "configurable") ? (buildMode === "training" ? "dynamic" : "static") : (mode?.value ?? "static");
                    if (effectiveMode === "dynamic") {
                        if (extname(dependency).toLowerCase() !== ".json")
                            throw new CompileError("Dynamic consult currently supports JSON fact files only: " + dependency);
                        const canonical = await realpath(dependency);
                        if (active.includes(canonical))
                            throw new CompileError("Cyclic consult dependency: " + [...active, canonical].join(" -> "));
                        const parsedFacts = jsonFacts(await readFile(canonical, "utf8"), canonical);
                        const relationMap = new Map();
                        const infer = (term) => term.kind === "number" ? "number" : term.kind === "atom" ? (term.value === "true" || term.value === "false" ? "boolean" : "atom") : term.kind === "string" ? "string" : term.kind === "list" ? "list" : "term";
                        for (const clause of parsedFacts.clauses) {
                            const key = clause.head.name + "/" + clause.head.args.length;
                            let relation = relationMap.get(key);
                            if (!relation) {
                                relation = { key, arity: clause.head.args.length, argumentTypes: clause.head.args.map(infer) };
                                relationMap.set(key, relation);
                            }
                            else
                                clause.head.args.forEach((term, index) => {
                                    const previous = relation.argumentTypes[index], next = infer(term);
                                    if (previous !== next)
                                        relation.argumentTypes[index] = previous === "integer" && next === "float" || previous === "float" && next === "integer" ? "number" : "any";
                                });
                        }
                        const relations = [...relationMap.values()];
                        const declarations = parsedFacts.clauses.filter(c => c.head.name === "const");
                        if (declarations.length && mode?.value !== "mode_dependent" && mode?.value !== "configurable")
                            throw new CompileError("const/2 declarations must be statically consulted or use configurable: " + canonical);
                        const constantNames = declarations.map(c => {
                            const [name, value] = c.head.args;
                            if (c.head.args.length !== 2 || name?.kind !== "atom" || value?.kind !== "number" || !Number.isFinite(value.value))
                                throw new CompileError("Expected const(Name, Number) in " + canonical);
                            return name.value;
                        });
                        const duplicate = relations.find(relation => dynamicConsults.some(item => item.relations.some(existing => existing.key === relation.key)));
                        if (duplicate)
                            throw new CompileError("Dynamic relation consulted more than once: " + duplicate.key);
                        dynamicConsults.push({ path: relative(dirname(resolve(entryFile)), canonical).split(sep).join("/"), relations, ...(constantNames.length ? { constantNames } : {}) });
                    }
                    else
                        await visit(dependency);
                }
                clauses.push(...program.clauses);
            }
            loaded.add(file);
        }
        finally {
            active.pop();
        }
    };
    await visit(entryFile);
    const staticKeys = new Set(clauses.map(clause => clause.head.name + "/" + clause.head.args.length));
    for (const consult of dynamicConsults)
        for (const relation of consult.relations) {
            if (relation.key !== "const/2" && staticKeys.has(relation.key))
                throw new CompileError("Dynamic relation conflicts with a statically loaded predicate: " + relation.key);
        }
    return { clauses, directives, dynamicConsults, directiveSources, termExpansionMacros };
}
function variables(term, output) {
    if (term.kind === "variable" && term.name !== "_")
        output.add(term.name);
    else if (term.kind === "compound")
        term.args.forEach((x) => variables(x, output));
    else if (term.kind === "list") {
        term.items.forEach((x) => variables(x, output));
        if (term.tail)
            variables(term.tail, output);
    }
}
function goalVars(goal) {
    const out = new Set(), visit = (t) => variables(t, out);
    if (goal.kind === "call")
        goal.predicate.args.forEach(visit);
    else if (goal.kind === "not")
        for (const v of goalVars(goal.goal))
            out.add(v);
    else if (goal.kind === "unify" || goal.kind === "compare") {
        visit(goal.left);
        visit(goal.right);
    }
    else {
        visit(goal.target);
        const expr = (e) => { if (e.kind === "variable")
            out.add(e.name);
        else if (e.kind === "binary") {
            expr(e.left);
            expr(e.right);
        }
        else if (e.kind === "unary")
            expr(e.operand);
        else if (e.kind === "call")
            e.args.forEach(visit); };
        expr(goal.expression);
    }
    return out;
}
/** Resolve const(Name, Number) facts in arithmetic expressions and remove their declarations from runtime relations. */
function resolveCompileTimeConstants(program) {
    const constants = new Map();
    for (const clause of program.clauses) {
        if (clause.head.name !== "const")
            continue;
        if (clause.head.args.length !== 2 || clause.body.length !== 0)
            throw new CompileError("const/2 must be a fact with exactly two arguments: const(Name, Number)");
        const [name, value] = clause.head.args;
        if (name?.kind !== "atom")
            throw new CompileError("The first argument of const/2 must be an atom name");
        if (value?.kind !== "number" || !Number.isFinite(value.value))
            throw new CompileError("The value of compile-time constant " + name.value + " must be a finite number");
        if (constants.has(name.value))
            throw new CompileError("Duplicate compile-time constant: " + name.value);
        constants.set(name.value, value.value);
    }
    const dynamic = new Set();
    for (const consult of program.dynamicConsults ?? [])
        for (const name of consult.constantNames ?? []) {
            if (constants.has(name) || dynamic.has(name))
                throw new CompileError("Duplicate constant: " + name);
            dynamic.add(name);
        }
    if (!constants.size && !dynamic.size)
        return program;
    const clauses = program.clauses.filter(c => c.head.name !== "const").map(clause => {
        // One binding per name per rule. '$' cannot appear in a source variable.
        const bindings = new Map();
        const body = [];
        function resolve(name) {
            if (constants.has(name))
                return { kind: "number", value: constants.get(name) };
            if (!dynamic.has(name))
                throw new CompileError("Unknown constant: " + name);
            const variable = "$weight" + bindings.size;
            if (!bindings.has(name)) {
                bindings.set(name, variable);
                body.push({ kind: "call", predicate: { name: "const", args: [{ kind: "atom", value: name }, { kind: "variable", name: variable }] } });
            }
            return { kind: "variable", name: bindings.get(name) };
        }
        function expression(item) {
            if (item.kind === "call" && !item.args.length && (constants.has(item.name) || dynamic.has(item.name)))
                return resolve(item.name);
            if (item.kind === "binary")
                return { ...item, left: expression(item.left), right: expression(item.right) };
            if (item.kind === "unary")
                return { ...item, operand: expression(item.operand) };
            return item;
        }
        for (const goal of clause.body) {
            const lowered = goal.kind === "is" ? { ...goal, expression: expression(goal.expression) } : goal;
            body.push(lowered);
        }
        // Explicit head references preserve literal facts in production.
        const args = clause.head.args.map(term => {
            if (term.kind !== "compound" || term.functor !== "const" || term.args.length !== 1)
                return term;
            const name = term.args[0];
            if (name?.kind !== "atom")
                throw new CompileError("Expected const(Name) in rule head");
            return resolve(name.value);
        });
        return { ...clause, head: { ...clause.head, args }, body };
    });
    return { ...program, clauses };
}
function predicateKey(p) { return `${p.name}/${p.args.length}`; }
function validateSafety(program, foreignModes = new Map(), localModes = new Map()) {
    for (const clause of program.clauses) {
        const bound = new Set();
        for (const goal of clause.body) {
            if (goal.kind === "call") {
                const id = predicateKey(goal.predicate), modes = foreignModes.get(id) ?? localModes.get(id);
                if (modes) {
                    if (modes.length !== goal.predicate.args.length)
                        throw new CompileError("Predicate mode arity mismatch for " + id);
                    goal.predicate.args.forEach((arg, index) => {
                        const vars = new Set();
                        variables(arg, vars);
                        const mode = modes[index] ?? "any";
                        if (mode === "in" || mode === "inout") {
                            for (const variable of vars)
                                if (!bound.has(variable))
                                    throw new CompileError("Unsafe predicate " + id + ": input variable " + variable + " is not bound by a preceding positive goal");
                        }
                        if (mode === "out" || mode === "inout" || mode === "any")
                            vars.forEach((variable) => bound.add(variable));
                    });
                }
                else
                    goalVars(goal).forEach((v) => bound.add(v));
                continue;
            }
            if (goal.kind === "unify") {
                const left = new Set(), right = new Set();
                variables(goal.left, left);
                variables(goal.right, right);
                const leftReady = [...left].every((v) => bound.has(v)), rightReady = [...right].every((v) => bound.has(v));
                if (leftReady)
                    right.forEach((v) => bound.add(v));
                if (rightReady)
                    left.forEach((v) => bound.add(v));
                continue;
            }
            if (goal.kind === "is") {
                const expressionVars = new Set();
                const expr = (e) => { if (e.kind === "variable")
                    expressionVars.add(e.name);
                else if (e.kind === "binary") {
                    expr(e.left);
                    expr(e.right);
                }
                else if (e.kind === "unary")
                    expr(e.operand);
                else if (e.kind === "call")
                    e.args.forEach((t) => variables(t, expressionVars)); };
                expr(goal.expression);
                for (const v of expressionVars)
                    if (!bound.has(v))
                        throw new CompileError(`Unsafe is expression in ${predicateKey(clause.head)}: variable ${v} is not bound by a preceding positive goal`);
                const targetVars = new Set();
                variables(goal.target, targetVars);
                targetVars.forEach((v) => bound.add(v));
                continue;
            }
            const vars = goalVars(goal);
            for (const v of vars)
                if (!bound.has(v))
                    throw new CompileError(`Unsafe ${goal.kind} in ${predicateKey(clause.head)}: variable ${v} is not bound by a preceding positive goal`);
        }
        const headVars = new Set();
        clause.head.args.forEach((x) => variables(x, headVars));
        for (const v of headVars)
            if (!bound.has(v))
                throw new CompileError(`Unsafe rule head ${predicateKey(clause.head)}: variable ${v} is not bound in the body`);
    }
}
function dependencies(program) {
    const edges = [];
    const visit = (head, goal, negative) => {
        if (goal.kind === "call")
            edges.push({ from: head, to: predicateKey(goal.predicate), negative });
        else if (goal.kind === "not")
            visit(head, goal.goal, true);
    };
    for (const clause of program.clauses)
        for (const goal of clause.body)
            visit(predicateKey(clause.head), goal, false);
    return edges;
}
function validateStratification(edges) {
    const graph = new Map();
    for (const edge of edges) {
        const list = graph.get(edge.from) ?? [];
        list.push(edge.to);
        graph.set(edge.from, list);
    }
    for (const edge of edges.filter((x) => x.negative)) {
        const pending = [edge.to], seen = new Set();
        while (pending.length) {
            const node = pending.pop();
            if (node === edge.from)
                throw new CompileError(`Program is not stratifiable: negative dependency cycle through ${edge.from} and ${edge.to}`);
            if (seen.has(node))
                continue;
            seen.add(node);
            pending.push(...(graph.get(node) ?? []));
        }
    }
}
export function compileToIR(source, options = {}) {
    const parsed = parse(source);
    if (parsed.directives.some((directive) => directive.name === "consult"))
        throw new CompileError("consult is a compile-time file directive; use compileFileToIR()");
    const expanded = expandProgramTerms(parsed, options.termExpansions, options.termExpansionOptions);
    const resolved = resolveCompileTimeConstants(expanded);
    const language = readLanguageDeclarations(resolved), program = lowerLanguageSyntax(resolved);
    const foreignFunctions = readForeignDeclarations(program);
    const foreignPredicates = readForeignPredicateDeclarations(program);
    validateSafety(program, new Map(foreignPredicates.map((declaration) => [declaration.name + "/" + declaration.argumentTypes.length, declaration.argumentModes])), language.modes);
    for (const declaration of foreignPredicates) {
        const id = declaration.name + "/" + declaration.argumentTypes.length;
        if (program.clauses.some((clause) => predicateKey(clause.head) === id))
            throw new CompileError("Foreign predicate conflicts with a local predicate: " + id);
    }
    validateProgramTypes(program, foreignFunctions, foreignPredicates);
    for (const fn of [...foreignFunctions, ...foreignPredicates])
        if (!options.foreignModules?.[fn.module])
            throw new CompileError("Missing build configuration for foreign module " + fn.module);
    const deps = dependencies(program);
    validateStratification(deps);
    return { irVersion: 1, clauses: program.clauses, directives: program.directives, foreignFunctions, foreignPredicates, dependencies: deps, dynamicConsults: [] };
}
export async function compileFileToIR(entryFile, options = {}) {
    const loaded = await loadProgramFile(entryFile, options.buildMode ?? "production");
    const registry = new TermExpansionRegistry();
    for (const registration of options.termExpansions?.snapshot() ?? [])
        registry.register(registration.name, registration.expand);
    registerSourceMacros(registry, loaded.termExpansionMacros ?? []);
    const expanded = expandProgramTerms(loaded, registry, options.termExpansionOptions);
    const parsed = resolveCompileTimeConstants(expanded);
    const language = readLanguageDeclarations(parsed), program = lowerLanguageSyntax(parsed);
    const foreignFunctions = readForeignDeclarations(program), foreignPredicates = readForeignPredicateDeclarations(program);
    validateSafety(program, new Map(foreignPredicates.map((d) => [d.name + "/" + d.argumentTypes.length, d.argumentModes])), language.modes);
    for (const declaration of foreignPredicates) {
        const id = declaration.name + "/" + declaration.argumentTypes.length;
        if (program.clauses.some((clause) => predicateKey(clause.head) === id))
            throw new CompileError("Foreign predicate conflicts with a local predicate: " + id);
    }
    validateProgramTypes(program, foreignFunctions, foreignPredicates);
    for (const fn of [...foreignFunctions, ...foreignPredicates])
        if (!options.foreignModules?.[fn.module])
            throw new CompileError("Missing build configuration for foreign module " + fn.module);
    const deps = dependencies(program);
    validateStratification(deps);
    return { irVersion: 1, clauses: program.clauses, directives: program.directives, foreignFunctions, foreignPredicates, dependencies: deps, dynamicConsults: program.dynamicConsults ?? [] };
}
export function emitJavaScriptModule(ir, options) {
    const imports = new Map();
    for (const fn of [...ir.foreignFunctions, ...ir.foreignPredicates]) {
        const specifier = options.foreignModules?.[fn.module];
        if (!specifier)
            throw new CompileError(`Missing build configuration for foreign module ${fn.module}`);
        imports.set(fn.module, specifier);
    }
    const lines = [];
    let index = 0;
    const aliases = new Map();
    lines.push(`import { FixpointEngine as __FixpointEngine } from ${JSON.stringify(options.runtimeModule ?? "@aynayn/datalog/runtime")};`);
    for (const [name, specifier] of imports) {
        const alias = `__foreign${index++}`;
        aliases.set(name, alias);
        lines.push(`import * as ${alias} from ${JSON.stringify(specifier)};`);
    }
    lines.push(`export const programIR = Object.freeze(${JSON.stringify({ irVersion: ir.irVersion, clauses: ir.clauses, directives: ir.directives, dependencies: ir.dependencies, dynamicConsults: ir.dynamicConsults })});`);
    const bindings = ir.foreignFunctions.map((fn) => `${JSON.stringify(`${fn.name}/${fn.argumentTypes.length}`)}: ${aliases.get(fn.module)}[${JSON.stringify(fn.exportName)}]`);
    lines.push(`export const foreignFunctions = Object.freeze({${bindings.join(",")}});`);
    const ruleKernels = ir.clauses.filter((clause) => clause.body.length > 0).map((clause, ruleIndex) => {
        const projections = clause.head.args.map((term) => {
            const names = new Set();
            variables(term, names);
            return names.size ? "reifyTerm(" + JSON.stringify(term) + ", substitution)" : JSON.stringify(term);
        });
        return "[" + ruleIndex + ", (substitution, reifyTerm) => [" + projections.join(", ") + "]]";
    });
    lines.push("const __headEvaluators = new Map([" + ruleKernels.join(",") + " ]);");
    const predicateBindings = ir.foreignPredicates.map((fn) => JSON.stringify(fn.name + "/" + fn.argumentTypes.length) + ": " + aliases.get(fn.module) + "[" + JSON.stringify(fn.exportName) + "]");
    lines.push("export const foreignPredicates = Object.freeze({" + predicateBindings.join(",") + "});");
    lines.push("const __foreignPredicateRegistry = new Map(Object.entries(foreignPredicates));");
    const modeBindings = ir.foreignPredicates.map((fn) => JSON.stringify(fn.name + "/" + fn.argumentTypes.length) + ": " + JSON.stringify(fn.argumentModes));
    lines.push("const __foreignPredicateModes = new Map(Object.entries({" + modeBindings.join(",") + "}));");
    lines.push("const __foreignRegistry = new Map(Object.entries(foreignFunctions));");
    lines.push("export function createEngine(options = {}) { return new __FixpointEngine(programIR, { ...options, foreignFunctions: __foreignRegistry, foreignPredicates: __foreignPredicateRegistry, foreignPredicateModes: __foreignPredicateModes, headEvaluators: __headEvaluators }); }");
    lines.push("export function query(goal, options = {}) { return createEngine(options).query(goal); }");
    lines.push("export default Object.freeze({ programIR, foreignFunctions, foreignPredicates, createEngine, query });");
    return lines.join("\n") + "\n";
}
//# sourceMappingURL=compiler.js.map