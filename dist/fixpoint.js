import { bindingsIdentity, freezeTerm, isTermIdentityStable, termIdentity } from "./ast.js";
import { parse } from "./parser.js";
import { emptyFDState, postFDConstraint, propagateFDConstraints } from "./constraints.js";
import { addDisequalityConstraint, evaluateArithmetic, isGround, propagateDisequalityConstraints, reify, unify, unifyTuple, unifyTupleFromIds, cloneSubstitution, createSubstitution, UnificationWorkspace } from "./interpreter.js";
import { scoreCandidates } from "./weighted.js";
import { optimizeWeightedForest } from "./weighted-forest.js";
import { TermInterner } from "./term-interner.js";
import { createRelationRows, relationTermIds } from "./relation-store.js";
import { readPredicateTypeSignatures, validatePredicateArguments } from "./types.js";
import { lowerLanguageSyntax, readLanguageDeclarations } from "./language.js";
function declaredPureForeignPredicateModes(program) {
    const result = new Map();
    for (const directive of program.directives) {
        if (directive.name !== "foreign_predicate" || directive.args.length !== 4)
            continue;
        const name = directive.args[1], types = directive.args[2], options = directive.args[3];
        if (name?.kind !== "atom" && name?.kind !== "string")
            continue;
        if (types?.kind !== "list" || options?.kind !== "list")
            continue;
        if (!options.items.some(option => option.kind === "atom" && option.value === "pure"))
            continue;
        // Nondeterministic enumerators may expand a cheap selective lookup into a
        // large relation. Require an explicit `table` opt-in for those predicates;
        // pure deterministic projections are memoized automatically.
        const nondeterministic = options.items.some(option => option.kind === "atom" && option.value === "nondeterministic");
        const explicitlyTabled = options.items.some(option => option.kind === "atom" && option.value === "table");
        if (nondeterministic && !explicitlyTabled)
            continue;
        const mode = options.items.find(option => option.kind === "compound" && option.functor === "mode" && option.args.length === 1);
        if (!mode || mode.kind !== "compound" || mode.args[0]?.kind !== "list")
            continue;
        const modes = mode.args[0].items;
        if (modes.length !== types.items.length || modes.some(item => item.kind !== "atom" || !["in", "out", "inout"].includes(item.value)))
            continue;
        result.set(name.value + "/" + types.items.length, modes.map(item => item.value));
    }
    return result;
}
function key(predicate) { return `${predicate.name}/${predicate.args.length}`; }
function termKey(term) { return termIdentity(term); }
const emptySubstitution = new Map();
const emptyTupleRows = [];
const emptyTupleIds = new Set();
const emptyDisequalities = [];
const fdPredicates = new Set(["in/2", "all_different/1", "fd_eq/2", "fd_neq/2", "fd_lt/2", "fd_le/2", "fd_gt/2", "fd_ge/2", "fd_add/3", "fd_sub/3", "fd_mul/3", "labeling/1"]);
const joinBarriers = new Set(["member/2", "true/0", "fail/0", "dif/2", ...fdPredicates]);
function groundConstraints(args, substitution) {
    const constraints = [];
    for (let position = 0; position < args.length; position++) {
        const value = substitution.size ? reify(args[position], substitution) : args[position];
        if (isGround(value, emptySubstitution))
            constraints.push([position, termKey(value)]);
    }
    return constraints;
}
function matchesConstraints(termKeys, constraints) {
    for (let i = 0; i < constraints.length; i++) {
        const constraint = constraints[i];
        if (termKeys[constraint[0]] !== constraint[1])
            return false;
    }
    return true;
}
function compositeValueKey(tuple, positions) { return JSON.stringify(positions.map(position => termKey(tuple[position - 1]))); }
function compositeValueKeyFromTermKeys(termKeys, positions) { return JSON.stringify(positions.map(position => termKeys[position - 1])); }
function compositeConstraintsKey(constraints, positions) {
    const byPosition = new Map(constraints);
    return JSON.stringify(positions.map(position => byPosition.get(position - 1)));
}
function collectVariables(goal, output) {
    const visit = (t) => {
        if (t.kind === "variable" && t.name !== "_")
            output.add(t.name);
        else if (t.kind === "compound")
            t.args.forEach(visit);
        else if (t.kind === "list") {
            t.items.forEach(visit);
            if (t.tail)
                visit(t.tail);
        }
    };
    if (goal.kind === "call")
        goal.predicate.args.forEach(visit);
    else if (goal.kind === "not")
        collectVariables(goal.goal, output);
    else if (goal.kind === "unify" || goal.kind === "compare") {
        visit(goal.left);
        visit(goal.right);
    }
    else {
        visit(goal.target);
        const walk = (e) => { if (e.kind === "variable")
            output.add(e.name);
        else if (e.kind === "binary") {
            walk(e.left);
            walk(e.right);
        }
        else if (e.kind === "unary")
            walk(e.operand);
        else if (e.kind === "call")
            e.args.forEach(visit); };
        walk(goal.expression);
    }
}
function dependencies(program) {
    const result = [];
    const visit = (from, goal, negative) => {
        if (goal.kind === "call") {
            if (["dif/2", "in/2", "all_different/1", "fd_eq/2", "fd_neq/2", "fd_lt/2", "fd_le/2", "fd_gt/2", "fd_ge/2", "fd_add/3", "fd_sub/3", "fd_mul/3", "labeling/1"].includes(key(goal.predicate)))
                return;
            result.push({ from, to: key(goal.predicate), negative });
        }
        else if (goal.kind === "not")
            visit(from, goal.goal, true);
    };
    for (const clause of program.clauses)
        for (const goal of clause.body)
            visit(key(clause.head), goal, false);
    return result;
}
function computeStrata(program) {
    const edges = dependencies(program), strata = new Map();
    for (const clause of program.clauses)
        strata.set(key(clause.head), 0);
    for (const edge of edges) {
        if (!strata.has(edge.from))
            strata.set(edge.from, 0);
        if (!strata.has(edge.to))
            strata.set(edge.to, 0);
    }
    let changed = false;
    for (let pass = 0; pass <= strata.size; pass++) {
        changed = false;
        for (const edge of edges) {
            const required = (strata.get(edge.to) ?? 0) + (edge.negative ? 1 : 0);
            if ((strata.get(edge.from) ?? 0) < required) {
                strata.set(edge.from, required);
                changed = true;
            }
        }
        if (!changed)
            return strata;
    }
    throw new Error("Program is not stratifiable: negative dependency cycle detected");
}
function numeric(term, s) {
    const value = reify(term, s);
    if (value.kind !== "number")
        throw new Error("Expected a numeric comparison operand");
    return value.value;
}
function atomOrString(term, label) {
    if (term.kind !== "atom" && term.kind !== "string")
        throw new Error(label + " must be an atom or string");
    return term.value;
}
function numberTerm(term, label) {
    if (term.kind !== "number")
        throw new Error(label + " must be numeric");
    return term.value;
}
function boolTerm(term, label) {
    if (term.kind === "atom" && term.value === "true")
        return true;
    if (term.kind === "atom" && term.value === "false")
        return false;
    throw new Error(label + " must be true or false");
}
function provenanceTerm(term) {
    if (term.kind !== "list" || term.tail)
        throw new Error("Evidence provenance must be a proper list of atoms or strings");
    return term.items.map((item) => atomOrString(item, "Provenance item"));
}
function correlationPairsTerm(term) {
    if (term.kind !== "list" || term.tail)
        throw new Error("Evidence pairwise correlations must be a proper list");
    const result = Object.create(null);
    for (const item of term.items) {
        if (item.kind !== "compound" || item.functor !== "correlation" || item.args.length !== 2)
            throw new Error("Pairwise correlation entries must use correlation(EvidenceId, Coefficient)");
        const id = atomOrString(item.args[0], "Pairwise correlation evidence ID"), coefficient = numberTerm(item.args[1], "Pairwise correlation coefficient");
        if (Object.prototype.hasOwnProperty.call(result, id))
            throw new Error("Duplicate pairwise correlation for evidence " + id);
        if (coefficient < -1 || coefficient > 1)
            throw new RangeError("Pairwise correlation coefficient must be in [-1, 1]");
        result[id] = coefficient;
    }
    return result;
}
function arithmeticIdentity(expression, s) {
    if (expression.kind === "number")
        return "number:" + String(expression.value);
    if (expression.kind === "variable")
        return "variable:" + JSON.stringify(expression.name);
    if (expression.kind === "call")
        return "call:" + JSON.stringify(expression.name) + "(" + expression.args.map((term) => termIdentity(reify(term, s))).join(",") + ")";
    if (expression.kind === "unary")
        return "unary:" + expression.operator + "(" + arithmeticIdentity(expression.operand, s) + ")";
    return "binary:" + expression.operator + "(" + arithmeticIdentity(expression.left, s) + "," + arithmeticIdentity(expression.right, s) + ")";
}
function groundedGoalIdentity(goal, s) {
    const term = (t) => termIdentity(reify(t, s));
    if (goal.kind === "call")
        return "call:" + JSON.stringify(goal.predicate.name) + "(" + goal.predicate.args.map(term).join(",") + ")";
    if (goal.kind === "not")
        return "not:" + groundedGoalIdentity(goal.goal, s);
    if (goal.kind === "unify")
        return "unify:" + term(goal.left) + "=" + term(goal.right);
    if (goal.kind === "compare")
        return "compare:" + goal.operator + ":" + term(goal.left) + ":" + term(goal.right);
    return "is:" + term(goal.target) + ":" + arithmeticIdentity(goal.expression, s);
}
const staticProgramPlans = new WeakMap();
function staticProgramPlan(program) {
    const cached = staticProgramPlans.get(program);
    if (cached)
        return cached;
    const normalized = lowerLanguageSyntax(program), edges = dependencies(normalized), strata = computeStrata(normalized);
    const reverse = new Map();
    for (const edge of edges) {
        const dependents = reverse.get(edge.to) ?? new Set();
        dependents.add(edge.from);
        reverse.set(edge.to, dependents);
    }
    const rules = normalized.clauses.filter(clause => clause.body.length > 0);
    const plan = {
        program: normalized, strata, maxStratum: Math.max(0, ...strata.values()),
        declarations: readLanguageDeclarations(normalized), predicateTypes: readPredicateTypeSignatures(normalized),
        rules, derivedPredicates: new Set(rules.map(rule => key(rule.head))), dependencyEdges: edges,
        reverseDependencies: reverse, hasNegation: edges.some(edge => edge.negative),
        hasComplexNegation: normalized.clauses.some(clause => clause.body.some(goal => goal.kind === "not" && goal.goal.kind !== "call")),
        pureForeignPredicateModes: declaredPureForeignPredicateModes(normalized)
    };
    staticProgramPlans.set(program, plan);
    return plan;
}
export class FixpointEngine {
    program;
    relations = new Map();
    relationStorage;
    substitutionStorage;
    unificationWorkspace = new UnificationWorkspace();
    baseFacts = new Map();
    proofs = new Map();
    provenanceSourceBits = new Map();
    provenanceBitIndexes = new Map();
    provenanceSourceNames = [];
    absenceProvenanceMask = 0n;
    absenceWatchers = new Map();
    negationRuleDependencies = new Map();
    pendingNegationRules = new Set();
    collectingNegationInvalidations = false;
    termInterner = new TermInterner();
    termKey = (term) => this.termInterner.intern(term);
    tupleKey = (terms) => "tuple:[" + terms.map(this.termKey).join(",") + "]";
    indexes = new Map();
    // Delta and old snapshots never change within a semi-naive round. Their
    // lazily built position indexes retain snapshot order and can be discarded
    // with the snapshot. Live relation maps are deliberately not cached here.
    snapshotIndexes = new WeakMap();
    tupleTermIds = new WeakMap();
    compositeIndexes = new Map();
    declaredIndexes;
    functionalDependencies;
    functionalDependencyValues = new Map();
    predicateModes;
    strata;
    maxStratum;
    dependencyEdges;
    reverseDependencies;
    maxIterations;
    maxFacts;
    maxProofsPerFact;
    trackProvenance;
    foreignFunctions;
    foreignPredicates;
    foreignPredicateModes;
    pureForeignPredicateModes;
    foreignPredicateMemo = new Map();
    headEvaluators;
    predicateTypes;
    rules;
    derivedPredicates;
    hasNegation;
    hasComplexNegation;
    factCount = 0;
    evaluated = false;
    collectingStats = false;
    stats = { iterations: 0, ruleVariants: 0, candidateFactsExamined: 0, newFactsOrProofs: 0, compiledHeadEvaluations: 0, memoizationHits: 0, memoizationMisses: 0, memoizedPredicateRows: 0 };
    constructor(program, options = {}) {
        const plan = staticProgramPlan(program);
        this.program = plan.program;
        const normalizedProgram = this.program;
        this.maxIterations = options.maxIterations ?? 1000;
        this.maxFacts = options.maxFacts ?? 100000;
        this.maxProofsPerFact = options.maxProofsPerFact ?? 128;
        this.trackProvenance = options.provenance !== "none";
        this.relationStorage = options.relationStorage ?? "rows";
        this.substitutionStorage = options.substitutionStorage ?? "map";
        this.foreignFunctions = options.foreignFunctions ?? new Map();
        this.foreignPredicates = options.foreignPredicates ?? new Map();
        this.foreignPredicateModes = options.foreignPredicateModes ?? new Map();
        this.pureForeignPredicateModes = options.memoizePurePredicates === false ? new Map() : plan.pureForeignPredicateModes;
        this.headEvaluators = options.headEvaluators ?? new Map();
        this.strata = plan.strata;
        this.maxStratum = plan.maxStratum;
        this.dependencyEdges = plan.dependencyEdges;
        this.reverseDependencies = plan.reverseDependencies;
        this.declaredIndexes = plan.declarations.indexes;
        this.functionalDependencies = plan.declarations.dependencies;
        this.predicateModes = plan.declarations.modes;
        this.predicateTypes = plan.predicateTypes;
        this.rules = plan.rules;
        this.derivedPredicates = plan.derivedPredicates;
        this.hasNegation = plan.hasNegation;
        this.hasComplexNegation = plan.hasComplexNegation;
        for (const clause of normalizedProgram.clauses)
            if (clause.body.length === 0) {
                const tuple = clause.head.args.map((x) => x), relation = key(clause.head);
                const id = this.rememberBaseFact(relation, tuple);
                this.addFact(tuple, relation, ["input:" + relation + ":" + id], id);
            }
    }
    applyChanges(changes) {
        for (const fact of [...(changes.insert ?? []), ...(changes.delete ?? [])]) {
            if (!fact.predicate || fact.args.some((term) => !isGround(term, emptySubstitution)))
                throw new Error("Fact updates require a predicate name and ground arguments");
            validatePredicateArguments(this.predicateTypes, fact.predicate + "/" + fact.args.length, fact.args);
        }
        // Preflight functional dependencies before mutating baseFacts, so a rejected
        // batch cannot leave the engine half-updated.
        const stagedDependencies = new Map();
        for (const [predicate, states] of this.functionalDependencyValues)
            stagedDependencies.set(predicate, new Map([...states].map(([key, values]) => [key, new Map(values)])));
        for (const fact of changes.insert ?? []) {
            const predicate = fact.predicate + "/" + fact.args.length;
            for (const dependency of this.functionalDependencies.get(predicate) ?? []) {
                const fdKey = dependency.determinant.join(",") + "->" + dependency.dependent.join(","), states = stagedDependencies.get(predicate) ?? new Map(), values = states.get(fdKey) ?? new Map();
                const determinant = this.compositeValueKey(fact.args, dependency.determinant), dependent = this.compositeValueKey(fact.args, dependency.dependent), previous = values.get(determinant);
                if (previous !== undefined && previous !== dependent)
                    throw new Error("Functional dependency violation for " + predicate + " (" + fdKey + ")");
                values.set(determinant, dependent);
                states.set(fdKey, values);
                stagedDependencies.set(predicate, states);
            }
        }
        let inserted = 0, retracted = 0;
        const insertedFacts = [], removedSources = [];
        for (const fact of changes.delete ?? []) {
            const relation = fact.predicate + "/" + fact.args.length, id = this.tupleKey(fact.args);
            const rows = this.baseFacts.get(relation);
            if (rows?.delete(id)) {
                retracted++;
                removedSources.push("input:" + relation + ":" + id);
                if (rows.size === 0)
                    this.baseFacts.delete(relation);
            }
        }
        for (const fact of changes.insert ?? []) {
            const relation = fact.predicate + "/" + fact.args.length, id = this.tupleKey(fact.args);
            const rows = this.baseFacts.get(relation) ?? new Map();
            if (rows.has(id))
                continue;
            rows.set(id, fact.args);
            this.baseFacts.set(relation, rows);
            inserted++;
            insertedFacts.push(fact);
        }
        if (inserted > 0 || retracted > 0)
            this.foreignPredicateMemo.clear();
        if ((inserted > 0 || retracted > 0) && !this.evaluated) {
            if (retracted > 0)
                this.rebuildFromBaseFacts();
            else
                for (const fact of insertedFacts) {
                    const relation = fact.predicate + "/" + fact.args.length, id = this.tupleKey(fact.args);
                    this.addFact(fact.args, relation, ["input:" + relation + ":" + id], id);
                }
            this.ensureEvaluated();
            return { inserted, retracted, recomputed: "full" };
        }
        if ((inserted > 0 || retracted > 0) && !this.trackProvenance) {
            this.rebuildFromBaseFacts();
            this.ensureEvaluated();
            return { inserted, retracted, recomputed: "full" };
        }
        if ((inserted > 0 || retracted > 0) && this.hasNegation && this.hasComplexNegation) {
            const changed = new Set([...insertedFacts.map((fact) => fact.predicate + "/" + fact.args.length), ...(changes.delete ?? []).map((fact) => fact.predicate + "/" + fact.args.length)]);
            this.rebuildAffectedPredicates(changed);
            return { inserted, retracted, recomputed: "dependency-directed" };
        }
        if ((inserted > 0 || retracted > 0) && this.hasNegation) {
            this.stats = { iterations: 0, ruleVariants: 0, candidateFactsExamined: 0, newFactsOrProofs: 0, compiledHeadEvaluations: 0, memoizationHits: 0, memoizationMisses: 0, memoizedPredicateRows: 0 };
            this.collectingNegationInvalidations = true;
            try {
                if (removedSources.length)
                    this.retractProvenanceSources(removedSources);
                let delta = new Map();
                for (const fact of insertedFacts) {
                    const relation = fact.predicate + "/" + fact.args.length, id = this.tupleKey(fact.args);
                    if (this.addFact(fact.args, relation, ["input:" + relation + ":" + id], id)) {
                        const rows = delta.get(relation) ?? new Map();
                        rows.set(id, fact.args);
                        delta.set(relation, rows);
                    }
                }
                let rounds = 0;
                while (delta.size || this.pendingNegationRules.size) {
                    if (++rounds > this.maxIterations)
                        throw new Error("Tuple-directed negation update limit exceeded");
                    if (this.pendingNegationRules.size) {
                        const pending = [...this.pendingNegationRules].sort((a, b) => (this.strata.get(key(this.rules[a].head)) ?? 0) - (this.strata.get(key(this.rules[b].head)) ?? 0) || a - b);
                        this.pendingNegationRules.clear();
                        for (const ruleIndex of pending) {
                            const rule = this.rules[ruleIndex];
                            if (rule) {
                                this.stats.ruleVariants++;
                                this.deriveRule(rule, ruleIndex, undefined, delta);
                            }
                        }
                    }
                    if (delta.size) {
                        const currentDelta = delta;
                        delta = new Map();
                        this.evaluateIncremental(currentDelta);
                    }
                }
            }
            finally {
                this.collectingNegationInvalidations = false;
            }
            return { inserted, retracted, recomputed: "tuple-directed" };
        }
        if (removedSources.length)
            this.retractProvenanceSources(removedSources);
        if (insertedFacts.length) {
            const delta = new Map();
            for (const fact of insertedFacts) {
                const relation = fact.predicate + "/" + fact.args.length, id = this.tupleKey(fact.args);
                if (this.addFact(fact.args, relation, ["input:" + relation + ":" + id], id)) {
                    const rows = delta.get(relation) ?? new Map();
                    rows.set(id, fact.args);
                    delta.set(relation, rows);
                }
            }
            if (delta.size)
                this.evaluateIncremental(delta);
        }
        if (!this.evaluated)
            this.ensureEvaluated();
        return { inserted, retracted, recomputed: "incremental" };
    }
    provenanceBit(source) {
        const existing = this.provenanceSourceBits.get(source);
        if (existing !== undefined)
            return existing;
        const index = this.provenanceSourceNames.length, bit = 1n << BigInt(index);
        this.provenanceSourceNames.push(source);
        this.provenanceSourceBits.set(source, bit);
        this.provenanceBitIndexes.set(bit, index);
        if (source.startsWith("absence:"))
            this.absenceProvenanceMask |= bit;
        return bit;
    }
    extendProvenance(parent, sources) {
        let result = parent;
        for (const source of sources)
            result |= this.provenanceBit(source);
        return result;
    }
    materializeProvenance(mask) {
        const sources = [];
        while (mask) {
            const bit = mask & -mask, index = this.provenanceBitIndexes.get(bit);
            if (index === undefined)
                throw new Error("Unknown provenance source bit");
            sources.push(this.provenanceSourceNames[index]);
            mask ^= bit;
        }
        return sources.sort();
    }
    untrackAbsenceProof(predicate, tupleId, proofId, provenance) {
        const referenceId = JSON.stringify([predicate, tupleId, proofId.toString(36)]);
        let remaining = provenance & this.absenceProvenanceMask;
        while (remaining) {
            const bit = remaining & -remaining, index = this.provenanceBitIndexes.get(bit);
            if (index === undefined)
                throw new Error("Unknown provenance source bit");
            const source = this.provenanceSourceNames[index];
            const watchers = this.absenceWatchers.get(source);
            watchers?.delete(referenceId);
            if (watchers?.size === 0)
                this.absenceWatchers.delete(source);
            remaining ^= bit;
        }
    }
    removeProofSupport(predicate, tupleId, proofId) {
        const facts = this.proofs.get(predicate), supports = facts?.get(tupleId), provenance = supports?.get(proofId);
        if (!facts || !supports || provenance === undefined)
            return;
        this.untrackAbsenceProof(predicate, tupleId, proofId, provenance);
        supports.delete(proofId);
        if (supports.size === 0) {
            facts.delete(tupleId);
            this.removeRelationTuple(predicate, tupleId);
        }
        if (facts.size === 0)
            this.proofs.delete(predicate);
    }
    invalidateAbsence(token) {
        const references = [...(this.absenceWatchers.get(token)?.values() ?? [])];
        for (const reference of references)
            this.removeProofSupport(reference.predicate, reference.tupleId, reference.proofId);
    }
    retractProvenanceSources(sources) {
        let removedMask = 0n;
        for (const source of sources)
            removedMask |= this.provenanceBit(source);
        for (const [predicate, facts] of [...this.proofs]) {
            for (const [tupleId, supports] of [...facts]) {
                for (const [proofId, provenance] of [...supports])
                    if ((provenance & removedMask) !== 0n)
                        this.removeProofSupport(predicate, tupleId, proofId);
            }
        }
        this.stats = { iterations: 0, ruleVariants: 0, candidateFactsExamined: 0, newFactsOrProofs: 0, compiledHeadEvaluations: 0, memoizationHits: 0, memoizationMisses: 0, memoizedPredicateRows: 0 };
    }
    removeRelationTuple(predicate, tupleId) {
        const rows = this.relations.get(predicate), tuple = rows?.get(tupleId);
        if (!rows || !tuple)
            return;
        rows.delete(tupleId);
        this.factCount--;
        if (this.collectingNegationInvalidations && this.hasNegation) {
            const separator = predicate.lastIndexOf("/"), goal = { kind: "call", predicate: { name: predicate.slice(0, separator), args: tuple } };
            const token = "absence:" + groundedGoalIdentity(goal, new Map());
            for (const ruleIndex of this.negationRuleDependencies.get(token) ?? [])
                this.pendingNegationRules.add(ruleIndex);
        }
        const relationIndexes = this.indexes.get(predicate), termKeys = this.rowTermIds(tuple);
        tuple.forEach((_term, position) => {
            const valueKey = termKeys[position], positionIndex = relationIndexes?.get(position), ids = positionIndex?.get(valueKey);
            ids?.delete(tupleId);
            if (ids?.size === 0)
                positionIndex?.delete(valueKey);
            if (positionIndex?.size === 0)
                relationIndexes?.delete(position);
        });
        if (rows.size === 0)
            this.relations.delete(predicate);
        if (relationIndexes?.size === 0)
            this.indexes.delete(predicate);
        const composite = this.compositeIndexes.get(predicate);
        for (const positions of this.declaredIndexes.get(predicate) ?? []) {
            const index = composite?.get(positions.join(",")), valueKey = compositeValueKeyFromTermKeys(termKeys, positions), ids = index?.get(valueKey);
            ids?.delete(tupleId);
            if (ids?.size === 0)
                index?.delete(valueKey);
            if (index?.size === 0)
                composite?.delete(positions.join(","));
        }
        if (composite?.size === 0)
            this.compositeIndexes.delete(predicate);
        this.rebuildFunctionalDependencyValues(predicate);
    }
    rebuildFunctionalDependencyValues(predicate) {
        const dependencies = this.functionalDependencies.get(predicate);
        if (!dependencies?.length)
            return;
        const states = new Map();
        for (const tuple of this.relations.get(predicate)?.values() ?? []) {
            const termKeys = this.rowTermIds(tuple);
            for (const dependency of dependencies) {
                const fdKey = dependency.determinant.join(",") + "->" + dependency.dependent.join(","), values = states.get(fdKey) ?? new Map();
                values.set(compositeValueKeyFromTermKeys(termKeys, dependency.determinant), compositeValueKeyFromTermKeys(termKeys, dependency.dependent));
                states.set(fdKey, values);
            }
        }
        if (states.size)
            this.functionalDependencyValues.set(predicate, states);
        else
            this.functionalDependencyValues.delete(predicate);
    }
    rememberBaseFact(relation, tuple) {
        const rows = this.baseFacts.get(relation) ?? new Map(), id = this.tupleKey(tuple);
        rows.set(id, tuple);
        this.baseFacts.set(relation, rows);
        return id;
    }
    rebuildFromBaseFacts() {
        this.relations.clear();
        this.factCount = 0;
        this.proofs.clear();
        this.absenceWatchers.clear();
        this.negationRuleDependencies.clear();
        this.pendingNegationRules.clear();
        this.indexes.clear();
        this.compositeIndexes.clear();
        this.functionalDependencyValues.clear();
        this.evaluated = false;
        for (const [relation, rows] of this.baseFacts) {
            for (const [id, tuple] of rows)
                this.addFact(tuple, relation, ["input:" + relation + ":" + id], id);
        }
    }
    rebuildAffectedPredicates(changed) {
        const reverse = this.reverseDependencies;
        const affected = new Set(changed), pending = [...changed];
        while (pending.length) {
            const dependency = pending.pop();
            for (const dependent of reverse.get(dependency) ?? [])
                if (!affected.has(dependent)) {
                    affected.add(dependent);
                    pending.push(dependent);
                }
        }
        for (const predicate of changed) {
            if (this.derivedPredicates.has(predicate))
                continue;
            for (const tupleId of [...(this.relations.get(predicate)?.keys() ?? [])])
                this.removeRelationTuple(predicate, tupleId);
            for (const [tupleId, supports] of [...(this.proofs.get(predicate) ?? [])])
                for (const [proofId, provenance] of [...supports])
                    this.untrackAbsenceProof(predicate, tupleId, proofId, provenance);
            this.proofs.delete(predicate);
            for (const [id, tuple] of this.baseFacts.get(predicate) ?? [])
                this.addFact(tuple, predicate, ["input:" + predicate + ":" + id], id);
        }
        const affectedDerived = new Set([...affected].filter((predicate) => this.derivedPredicates.has(predicate)));
        if (!affectedDerived.size) {
            this.evaluated = true;
            return;
        }
        for (const predicate of affectedDerived) {
            for (const tupleId of [...(this.relations.get(predicate)?.keys() ?? [])])
                this.removeRelationTuple(predicate, tupleId);
            for (const [tupleId, supports] of [...(this.proofs.get(predicate) ?? [])])
                for (const [proofId, provenance] of [...supports])
                    this.untrackAbsenceProof(predicate, tupleId, proofId, provenance);
            this.proofs.delete(predicate);
            for (const [id, tuple] of this.baseFacts.get(predicate) ?? [])
                this.addFact(tuple, predicate, ["input:" + predicate + ":" + id], id);
        }
        this.stats = { iterations: 0, ruleVariants: 0, candidateFactsExamined: 0, newFactsOrProofs: 0, compiledHeadEvaluations: 0, memoizationHits: 0, memoizationMisses: 0, memoizedPredicateRows: 0 };
        this.collectingStats = true;
        const maxStratum = this.maxStratum;
        for (let stratum = 0; stratum <= maxStratum; stratum++) {
            const rules = this.rules.map((rule, index) => ({ rule, index })).filter(({ rule }) => affectedDerived.has(key(rule.head)) && (this.strata.get(key(rule.head)) ?? 0) === stratum);
            const recursiveIndexes = (rule) => rule.body.flatMap((goal, index) => goal.kind === "call" && affectedDerived.has(key(goal.predicate)) && (this.strata.get(key(goal.predicate)) ?? 0) === stratum ? [index] : []);
            for (const { rule, index } of rules)
                if (recursiveIndexes(rule).length === 0) {
                    this.stats.ruleVariants++;
                    this.deriveRule(rule, index, undefined, undefined);
                }
            let delta = this.snapshotAffectedStratum(stratum, affectedDerived), iteration = 0;
            while (delta.size) {
                if (++iteration > this.maxIterations)
                    throw new Error("Dependency-directed fixpoint iteration limit exceeded in stratum " + stratum);
                this.stats.iterations++;
                const old = this.withoutDelta(this.snapshotAffectedStratum(stratum, affectedDerived), delta);
                const nextDelta = new Map();
                for (const { rule, index } of rules) {
                    const recursive = recursiveIndexes(rule);
                    for (const selectedIndex of recursive) {
                        const overrides = this.buildDeltaOverrides(rule, recursive, selectedIndex, old, delta);
                        this.stats.ruleVariants++;
                        this.deriveRule(rule, index, overrides, nextDelta);
                    }
                }
                delta = nextDelta;
            }
        }
        this.collectingStats = false;
        this.evaluated = true;
    }
    snapshotAffectedStratum(stratum, affected) {
        const snapshot = new Map();
        for (const predicate of affected) {
            if ((this.strata.get(predicate) ?? 0) !== stratum)
                continue;
            const rows = this.relations.get(predicate);
            if (rows)
                snapshot.set(predicate, new Map(rows));
        }
        return snapshot;
    }
    snapshotDeltaRelations(delta) {
        const current = new Map();
        for (const predicate of delta.keys())
            current.set(predicate, new Map(this.relations.get(predicate) ?? []));
        return current;
    }
    evaluateIncremental(initialDelta) {
        this.stats = { iterations: 0, ruleVariants: 0, candidateFactsExamined: 0, newFactsOrProofs: 0, compiledHeadEvaluations: 0, memoizationHits: 0, memoizationMisses: 0, memoizedPredicateRows: 0 };
        this.collectingStats = true;
        const maxStratum = this.maxStratum;
        for (let stratum = 0; stratum <= maxStratum; stratum++) {
            let delta = new Map([...initialDelta].filter(([predicate]) => (this.strata.get(predicate) ?? 0) === stratum));
            let iteration = 0;
            while (delta.size > 0) {
                if (++iteration > this.maxIterations)
                    throw new Error("Incremental fixpoint iteration limit exceeded in stratum " + stratum);
                this.stats.iterations++;
                const old = this.withoutDelta(this.snapshotDeltaRelations(delta), delta);
                const nextDelta = new Map();
                for (const [ruleIndex, rule] of this.rules.entries()) {
                    if ((this.strata.get(key(rule.head)) ?? 0) !== stratum)
                        continue;
                    const changedIndexes = [];
                    rule.body.forEach((goal, index) => {
                        if (goal.kind === "call" && delta.has(key(goal.predicate)))
                            changedIndexes.push(index);
                    });
                    for (const selectedIndex of changedIndexes) {
                        const overrides = this.buildDeltaOverrides(rule, changedIndexes, selectedIndex, old, delta);
                        this.stats.ruleVariants++;
                        this.deriveRule(rule, ruleIndex, overrides, nextDelta);
                    }
                }
                delta = nextDelta;
            }
        }
        this.collectingStats = false;
    }
    get lastEvaluationStats() { return { ...this.stats }; }
    /** Materialize one relation only; useful when callers consume a small subset
     * of a large engine state (e.g. a rule adapter's output action predicates). */
    getRelation(predicate, arity) {
        this.ensureEvaluated();
        const rows = this.relations.get(predicate + "/" + arity);
        return rows ? [...rows.values()] : [];
    }
    evaluate() {
        this.ensureEvaluated();
        return new Map([...this.relations].map(([k, rows]) => [k, [...rows.values()]]));
    }
    ensureEvaluated() {
        if (!this.evaluated) {
            this.stats = { iterations: 0, ruleVariants: 0, candidateFactsExamined: 0, newFactsOrProofs: 0, compiledHeadEvaluations: 0, memoizationHits: 0, memoizationMisses: 0, memoizedPredicateRows: 0 };
            this.collectingStats = true;
            const maxStratum = this.maxStratum;
            for (let stratum = 0; stratum <= maxStratum; stratum++) {
                const stratumRules = this.rules.flatMap((rule, ruleIndex) => (this.strata.get(key(rule.head)) ?? 0) === stratum
                    ? [{ rule, ruleIndex, recursive: this.sameStratumCalls(rule.body, stratum) }] : []);
                for (const { rule, ruleIndex, recursive } of stratumRules) {
                    if (recursive.length)
                        continue;
                    this.stats.ruleVariants++;
                    this.deriveRule(rule, ruleIndex, undefined, undefined);
                }
                let delta = this.snapshotStratum(stratum);
                let iteration = 0;
                while (delta.size > 0) {
                    if (++iteration > this.maxIterations)
                        throw new Error("Fixpoint iteration limit exceeded in stratum " + stratum);
                    this.stats.iterations++;
                    const old = this.withoutDelta(this.snapshotStratum(stratum), delta);
                    const nextDelta = new Map();
                    for (const { rule, ruleIndex, recursive } of stratumRules) {
                        for (const selectedIndex of recursive) {
                            const goal = rule.body[selectedIndex];
                            if (goal.kind !== "call" || !delta.has(key(goal.predicate)))
                                continue;
                            const overrides = this.buildDeltaOverrides(rule, recursive, selectedIndex, old, delta);
                            this.stats.ruleVariants++;
                            this.deriveRule(rule, ruleIndex, overrides, nextDelta);
                        }
                    }
                    delta = nextDelta;
                }
            }
            this.evaluated = true;
            this.collectingStats = false;
        }
    }
    sameStratumCalls(goals, stratum) {
        const indexes = [];
        goals.forEach((goal, index) => {
            if (goal.kind === "call" && this.derivedPredicates.has(key(goal.predicate)) && (this.strata.get(key(goal.predicate)) ?? 0) === stratum)
                indexes.push(index);
        });
        return indexes;
    }
    snapshotStratum(stratum) {
        const snapshot = new Map();
        for (const [predicate, rows] of this.relations) {
            if (!this.derivedPredicates.has(predicate) || (this.strata.get(predicate) ?? 0) !== stratum)
                continue;
            snapshot.set(predicate, new Map(rows));
        }
        return snapshot;
    }
    withoutDelta(current, delta) {
        const old = new Map();
        for (const [predicate, rows] of current) {
            const previous = new Map(rows);
            for (const id of delta.get(predicate)?.keys() ?? [])
                previous.delete(id);
            old.set(predicate, previous);
        }
        return old;
    }
    buildDeltaOverrides(rule, recursiveIndexes, selectedIndex, old, delta) {
        const overrides = new Map();
        for (const index of recursiveIndexes) {
            const goal = rule.body[index];
            if (goal.kind !== "call")
                continue;
            const predicate = key(goal.predicate);
            if (index < selectedIndex)
                overrides.set(goal, old.get(predicate) ?? new Map());
            else if (index === selectedIndex)
                overrides.set(goal, delta.get(predicate) ?? new Map());
            else
                overrides.set(goal, this.relations.get(predicate) ?? new Map());
        }
        return overrides;
    }
    deriveRule(rule, ruleIndex, overrides, deltaTarget) {
        for (const proof of this.solveProofGoals(rule.body, { substitution: this.newSubstitution(), provenance: 0n }, 0, overrides, undefined, ruleIndex)) {
            const evaluator = this.headEvaluators.get(ruleIndex);
            const tuple = evaluator
                ? (this.stats.compiledHeadEvaluations++, evaluator(proof.substitution, reify))
                : rule.head.args.map((x) => reify(x, proof.substitution));
            // Standard rule heads are freshly reified and engine-owned. Freeze them
            // once so their packed term-ID row can be safely reused by all snapshots.
            if (!evaluator) {
                tuple.forEach(freezeTerm);
                Object.freeze(tuple);
            }
            if (tuple.some((x) => !isGround(x, emptySubstitution)))
                throw new Error("Rule " + key(rule.head) + " produced a non-ground head tuple");
            if (this.addFact(tuple, key(rule.head), proof.provenance)) {
                this.stats.newFactsOrProofs++;
                if (deltaTarget) {
                    const predicate = key(rule.head), id = this.tupleKey(tuple);
                    const rows = deltaTarget.get(predicate) ?? new Map();
                    rows.set(id, tuple);
                    deltaTarget.set(predicate, rows);
                }
            }
        }
    }
    newSubstitution() {
        return createSubstitution(this.substitutionStorage);
    }
    query(goalSource) {
        const results = this.queryProofResults(goalSource, false), seen = new Set(), unique = [];
        for (const result of results) {
            const id = bindingsIdentity(result.bindings) + "|" + JSON.stringify((result.constraints ?? []).map(([left, right]) => [termIdentity(left), termIdentity(right)]));
            if (!seen.has(id)) {
                seen.add(id);
                unique.push({ bindings: result.bindings, ...(result.constraints ? { constraints: result.constraints } : {}), ...(result.finiteDomains ? { finiteDomains: result.finiteDomains } : {}) });
            }
        }
        return unique;
    }
    queryWithProvenance(goalSource) {
        if (!this.trackProvenance)
            throw new Error("Provenance is disabled for this engine");
        return this.queryProofResults(goalSource, true);
    }
    queryProofResults(goalSource, includeProvenance) {
        this.ensureEvaluated();
        const parsedQuery = parse(`query_result :- ${goalSource}.`);
        const goals = lowerLanguageSyntax({ ...parsedQuery, directives: this.program.directives }).clauses[0].body;
        const variables = new Set();
        for (const goal of goals)
            collectVariables(goal, variables);
        const results = [], seen = new Set();
        for (const proof of this.solveProofGoals(goals, { substitution: this.newSubstitution(), provenance: 0n }, 0, undefined, undefined, undefined, includeProvenance)) {
            const bindings = {};
            for (const name of variables) {
                const value = reify({ kind: "variable", name }, proof.substitution);
                if (value.kind !== "variable" || value.name !== name)
                    bindings[name] = value;
            }
            const provenance = includeProvenance ? this.materializeProvenance(proof.provenance) : [];
            const constraints = (proof.constraints ?? []).map(([left, right]) => [reify(left, proof.substitution), reify(right, proof.substitution)]);
            const constraintId = constraints.map(([left, right]) => [termIdentity(left), termIdentity(right)]);
            const finiteDomains = Object.fromEntries(proof.fd?.domains ?? []);
            const id = bindingsIdentity(bindings) + "|" + JSON.stringify(constraintId) + "|" + JSON.stringify(finiteDomains) + "|" + JSON.stringify(provenance);
            if (!seen.has(id)) {
                seen.add(id);
                results.push({ bindings, ...(constraints.length ? { constraints } : {}), ...(Object.keys(finiteDomains).length ? { finiteDomains } : {}), provenance });
            }
        }
        return results;
    }
    /** Joint max-plus inference over a finite forest derived by this fixpoint. */
    optimizeForest(options) {
        this.ensureEvaluated();
        const rows = new Map();
        for (const name of [options.seeds, options.joins, options.thresholdJoins]) {
            if (name)
                rows.set(name, [...(this.relations.get(name)?.values() ?? [])]);
        }
        return optimizeWeightedForest(rows, options);
    }
    rankCandidates(options) {
        if (!this.trackProvenance)
            throw new Error("Weighted ranking requires provenance");
        this.ensureEvaluated();
        const candidates = this.relations.get(options.candidates), evidenceRows = this.relations.get(options.evidence);
        if (!candidates)
            throw new Error("Candidate relation " + options.candidates + " was not found");
        if (!evidenceRows)
            throw new Error("Evidence relation " + options.evidence + " was not found");
        const candidateTerms = new Map();
        for (const tuple of candidates.values()) {
            if (tuple.length !== 1)
                throw new Error("Candidate relation " + options.candidates + " must have arity 1");
            candidateTerms.set(termIdentity(tuple[0]), tuple[0]);
        }
        const evidenceByCandidate = new Map();
        for (const [tupleId, tuple] of evidenceRows) {
            if (tuple.length !== 7 && tuple.length !== 8 && tuple.length !== 9 && tuple.length !== 10)
                throw new Error("Evidence relation " + options.evidence + " must have arity 7, 8, 9 or 10: candidate, id, feature, weight, value, reliability, provenance, optional correlation group, coefficient and pairwise correlations");
            const candidateId = termIdentity(tuple[0]);
            if (!candidateTerms.has(candidateId))
                throw new Error("Evidence references unknown candidate " + candidateId);
            const explicit = provenanceTerm(tuple[6]);
            const derivations = this.proofs.get(options.evidence)?.get(tupleId);
            const supports = derivations?.size ? [...derivations.values()].map(mask => this.materializeProvenance(mask)) : [[]];
            supports.sort((a, b) => {
                const left = JSON.stringify(a), right = JSON.stringify(b);
                return a.length - b.length || (left < right ? -1 : left > right ? 1 : 0);
            });
            const support = supports[0] ?? [];
            const provenance = [...new Set([...explicit, ...support])];
            const baseId = atomOrString(tuple[1], "Evidence ID");
            const group = tuple.length >= 8 ? atomOrString(tuple[7], "Evidence correlation group") : undefined;
            const correlation = tuple.length >= 9 ? numberTerm(tuple[8], "Evidence correlation coefficient") : undefined;
            const correlations = tuple.length === 10 ? correlationPairsTerm(tuple[9]) : undefined;
            const list = evidenceByCandidate.get(candidateId) ?? [];
            list.push({
                id: baseId,
                feature: atomOrString(tuple[2], "Evidence feature"),
                weight: numberTerm(tuple[3], "Evidence weight"),
                value: numberTerm(tuple[4], "Evidence value"),
                reliability: numberTerm(tuple[5], "Evidence reliability"),
                provenance,
                ...(group ? { correlationGroup: group } : {}),
                ...(correlation !== undefined ? { correlation } : {}),
                ...(correlations !== undefined ? { correlations } : {})
            });
            evidenceByCandidate.set(candidateId, list);
        }
        const priors = new Map();
        if (options.prior)
            for (const tuple of this.relations.get(options.prior)?.values() ?? []) {
                if (tuple.length !== 2)
                    throw new Error("Prior relation " + options.prior + " must have arity 2");
                const id = termIdentity(tuple[0]);
                if (!candidateTerms.has(id))
                    throw new Error("Prior references unknown candidate " + id);
                if (priors.has(id))
                    throw new Error("Multiple priors supplied for candidate " + id);
                priors.set(id, numberTerm(tuple[1], "Candidate prior"));
            }
        const allowed = new Map();
        if (options.allowed)
            for (const tuple of this.relations.get(options.allowed)?.values() ?? []) {
                if (tuple.length !== 2)
                    throw new Error("Allowed relation " + options.allowed + " must have arity 2");
                const id = termIdentity(tuple[0]);
                if (!candidateTerms.has(id))
                    throw new Error("Constraint references unknown candidate " + id);
                allowed.set(id, boolTerm(tuple[1], "Candidate constraint"));
            }
        const inputs = [...candidateTerms].map(([id]) => ({
            candidate: id, ...(priors.has(id) ? { prior: priors.get(id) } : {}),
            ...(allowed.has(id) ? { allowed: allowed.get(id) } : {}), evidence: evidenceByCandidate.get(id) ?? []
        }));
        return scoreCandidates(inputs).map((score) => ({ ...score, term: candidateTerms.get(score.candidate) }));
    }
    compositeValueKey(tuple, positions) { return JSON.stringify(positions.map(position => this.termKey(tuple[position - 1]))); }
    groundConstraints(args, substitution) {
        const constraints = [];
        for (let position = 0; position < args.length; position++) {
            const value = substitution.size ? reify(args[position], substitution) : args[position];
            if (isGround(value, emptySubstitution))
                constraints.push([position, this.termInterner.lookup(value) ?? 0]);
        }
        return constraints;
    }
    addFact(tuple, predicateKey, provenance, knownTupleId) {
        if (tuple.some((term) => !isGround(term, emptySubstitution)))
            throw new Error("Facts and derived relation tuples must be ground");
        validatePredicateArguments(this.predicateTypes, predicateKey, tuple);
        // Compute recursive term identities once. The tuple ID and all indexes/FD
        // keys are projections of this one array; avoid walking compound terms again.
        const termKeys = this.rowTermIds(tuple), id = knownTupleId ?? ("tuple:[" + Array.from(termKeys).join(",") + "]");
        const rows = this.relations.get(predicateKey) ?? createRelationRows(this.relationStorage, this.termInterner);
        const tupleAdded = !rows.has(id);
        if (tupleAdded) {
            for (const dependency of this.functionalDependencies.get(predicateKey) ?? []) {
                const fdKey = dependency.determinant.join(",") + "->" + dependency.dependent.join(","), values = this.functionalDependencyValues.get(predicateKey)?.get(fdKey);
                const previous = values?.get(compositeValueKeyFromTermKeys(termKeys, dependency.determinant));
                if (previous !== undefined && previous !== compositeValueKeyFromTermKeys(termKeys, dependency.dependent))
                    throw new Error("Functional dependency violation for " + predicateKey + " (" + fdKey + ")");
            }
            if (this.factCount >= this.maxFacts)
                throw new Error("Maximum derived fact count exceeded");
            rows.set(id, tuple, termKeys);
            this.relations.set(predicateKey, rows);
            this.factCount++;
            const relationIndexes = this.indexes.get(predicateKey) ?? new Map();
            tuple.forEach((term, position) => {
                const positionIndex = relationIndexes.get(position) ?? new Map();
                const valueKey = termKeys[position], ids = positionIndex.get(valueKey) ?? new Set();
                ids.add(id);
                positionIndex.set(valueKey, ids);
                relationIndexes.set(position, positionIndex);
            });
            this.indexes.set(predicateKey, relationIndexes);
            for (const positions of this.declaredIndexes.get(predicateKey) ?? []) {
                const indexName = positions.join(","), indexes = this.compositeIndexes.get(predicateKey) ?? new Map();
                const values = indexes.get(indexName) ?? new Map(), valueKey = compositeValueKeyFromTermKeys(termKeys, positions), ids = values.get(valueKey) ?? new Set();
                ids.add(id);
                values.set(valueKey, ids);
                indexes.set(indexName, values);
                this.compositeIndexes.set(predicateKey, indexes);
            }
            const dependencies = this.functionalDependencies.get(predicateKey) ?? [];
            if (dependencies.length) {
                const states = this.functionalDependencyValues.get(predicateKey) ?? new Map();
                for (const dependency of dependencies) {
                    const fdKey = dependency.determinant.join(",") + "->" + dependency.dependent.join(","), values = states.get(fdKey) ?? new Map();
                    const determinant = compositeValueKeyFromTermKeys(termKeys, dependency.determinant), dependent = compositeValueKeyFromTermKeys(termKeys, dependency.dependent);
                    values.set(determinant, dependent);
                    states.set(fdKey, values);
                }
                this.functionalDependencyValues.set(predicateKey, states);
            }
        }
        if (!this.trackProvenance)
            return tupleAdded;
        const relationProofs = this.proofs.get(predicateKey) ?? new Map();
        const factProofs = relationProofs.get(id) ?? new Map();
        if (tupleAdded && this.absenceWatchers.size) {
            const separator = predicateKey.lastIndexOf("/"), predicateName = predicateKey.slice(0, separator);
            this.invalidateAbsence("absence:call:" + JSON.stringify(predicateName) + "(" + tuple.map(termIdentity).join(",") + ")");
        }
        const provenanceMask = typeof provenance === "bigint" ? provenance : this.extendProvenance(0n, provenance);
        const proofId = provenanceMask;
        if (factProofs.has(proofId))
            return tupleAdded;
        if (factProofs.size >= this.maxProofsPerFact)
            throw new Error("Maximum proof count per fact exceeded for " + predicateKey);
        factProofs.set(proofId, provenanceMask);
        relationProofs.set(id, factProofs);
        this.proofs.set(predicateKey, relationProofs);
        let referenceId, remaining = provenanceMask & this.absenceProvenanceMask;
        while (remaining) {
            const bit = remaining & -remaining, index = this.provenanceBitIndexes.get(bit);
            if (index === undefined)
                throw new Error("Unknown provenance source bit");
            const source = this.provenanceSourceNames[index];
            referenceId ??= JSON.stringify([predicateKey, id, proofId.toString(36)]);
            const watchers = this.absenceWatchers.get(source) ?? new Map();
            watchers.set(referenceId, { predicate: predicateKey, tupleId: id, proofId });
            this.absenceWatchers.set(source, watchers);
            remaining ^= bit;
        }
        return true;
    }
    modeEligible(predicate, substitution, predicateKey = key(predicate)) {
        const modes = this.predicateModes.get(predicateKey);
        if (!modes)
            return true;
        return predicate.args.every((argument, index) => {
            const mode = modes[index] ?? "any";
            return mode !== "in" && mode !== "inout" || isGround(argument, substitution);
        });
    }
    rowTermIds(tuple) {
        const columnarIds = tuple[relationTermIds];
        if (columnarIds)
            return columnarIds;
        const cacheable = Object.isFrozen(tuple) && tuple.every(isTermIdentityStable);
        if (cacheable) {
            const cached = this.tupleTermIds.get(tuple);
            if (cached)
                return cached;
        }
        const ids = Uint32Array.from(tuple, term => this.termKey(term));
        if (cacheable)
            this.tupleTermIds.set(tuple, ids);
        return ids;
    }
    snapshotCandidates(rows, constraints) {
        // For tiny snapshots scanning is cheaper than allocating an index.
        if (rows.size < 8 || !constraints.length)
            return undefined;
        let indexes = this.snapshotIndexes.get(rows);
        if (!indexes) {
            indexes = new Map();
            this.snapshotIndexes.set(rows, indexes);
        }
        let selected;
        for (const [position, id] of constraints) {
            let index = indexes.get(position);
            if (!index) {
                const buckets = new Map();
                for (const tuple of rows.values()) {
                    const value = this.rowTermIds(tuple)[position];
                    let bucket = buckets.get(value);
                    if (!bucket) {
                        bucket = [];
                        buckets.set(value, bucket);
                    }
                    bucket.push(tuple);
                }
                index = buckets;
                indexes.set(position, index);
            }
            const bucket = index.get(id) ?? emptyTupleRows;
            if (!selected || bucket.length < selected.length)
                selected = bucket;
            if (!selected.length)
                break;
        }
        return selected;
    }
    selectRelationIndex(predicateKey, constraints) {
        const relationIndexes = this.indexes.get(predicateKey);
        let selected;
        for (const [position, id] of constraints) {
            const ids = relationIndexes?.get(position)?.get(id) ?? emptyTupleIds;
            if (!selected || ids.size < selected.size)
                selected = ids;
            if (!selected.size)
                return selected;
        }
        for (const positions of this.declaredIndexes.get(predicateKey) ?? []) {
            if (positions.some(position => !constraints.some(([index]) => index === position - 1)))
                continue;
            const valueKey = compositeConstraintsKey(constraints, positions), ids = this.compositeIndexes.get(predicateKey)?.get(positions.join(","))?.get(valueKey) ?? emptyTupleIds;
            if (!selected || ids.size < selected.size)
                selected = ids;
            if (!selected.size)
                break;
        }
        return selected;
    }
    estimateCall(predicate, substitution, sourceRows, predicateKey = key(predicate)) {
        const relation = this.relations.get(predicateKey);
        if (sourceRows) {
            if (!sourceRows.size)
                return 0;
            const constraints = this.groundConstraints(predicate.args, substitution);
            if (!constraints.length)
                return sourceRows.size;
            const indexed = sourceRows !== relation ? this.snapshotCandidates(sourceRows, constraints) : undefined;
            if (indexed && constraints.length === 1)
                return indexed.length;
            let count = 0;
            for (const tuple of indexed ?? sourceRows.values())
                if (matchesConstraints(this.rowTermIds(tuple), constraints))
                    count++;
            return count;
        }
        if (!relation)
            return 0;
        const constraints = this.groundConstraints(predicate.args, substitution);
        return this.selectRelationIndex(predicateKey, constraints)?.size ?? relation.size;
    }
    /** Yield indexed row IDs without asking a columnar relation to materialize tuples. */
    *candidateTupleIds(predicateKey, args) {
        const relation = this.relations.get(predicateKey);
        if (!relation)
            return;
        const selected = this.selectRelationIndex(predicateKey, this.groundConstraints(args, emptySubstitution));
        const ids = selected ?? relation.keys();
        if (this.collectingStats)
            this.stats.candidateFactsExamined += selected?.size ?? relation.size;
        yield* ids;
    }
    *candidateTuples(predicateKey, args, substitution, sourceRows) {
        const relation = this.relations.get(predicateKey);
        if (sourceRows) {
            if (!sourceRows.size)
                return;
            const constraints = this.groundConstraints(args, substitution);
            const indexed = sourceRows !== relation ? this.snapshotCandidates(sourceRows, constraints) : undefined;
            for (const tuple of indexed ?? sourceRows.values()) {
                if (this.collectingStats)
                    this.stats.candidateFactsExamined++;
                if (!constraints.length || (indexed && constraints.length === 1) || matchesConstraints(this.rowTermIds(tuple), constraints))
                    yield tuple;
            }
            return;
        }
        if (!relation)
            return;
        const selected = this.selectRelationIndex(predicateKey, this.groundConstraints(args, substitution));
        const ids = selected ?? relation.keys();
        if (this.collectingStats)
            this.stats.candidateFactsExamined += selected?.size ?? relation.size;
        for (const id of ids) {
            const tuple = relation.get(id);
            if (tuple)
                yield tuple;
        }
    }
    explainQueryPlan(goalSource) {
        this.ensureEvaluated();
        const goals = parse("query_result :- " + goalSource + ".").clauses[0].body;
        const planned = [...goals];
        let start = 0;
        while (start < planned.length) {
            if (!this.relationalCallKey(planned[start])) {
                start++;
                continue;
            }
            let end = start;
            while (end < planned.length && this.relationalCallKey(planned[end]))
                end++;
            const segment = planned.slice(start, end);
            segment.sort((a, b) => this.estimateCall(a.predicate, new Map()) - this.estimateCall(b.predicate, new Map()));
            planned.splice(start, segment.length, ...segment);
            start = end;
        }
        return planned.map((goal) => goal.kind === "call" ? key(goal.predicate) : goal.kind);
    }
    relationalCallKey(goal) {
        if (goal.kind !== "call")
            return undefined;
        const k = key(goal.predicate);
        return joinBarriers.has(k) || this.foreignPredicates.has(k) ? undefined : k;
    }
    *solveProofGoals(goals, state, depth, relationOverrides, remainingMask, ruleIndex, collectProvenance = this.trackProvenance) {
        if (depth > 512)
            throw new Error("Maximum query goal depth exceeded");
        const useMask = goals.length <= 30;
        const activeMask = useMask ? (remainingMask ?? ((1 << goals.length) - 1)) : 0;
        if (useMask ? activeMask === 0 : goals.length === 0) {
            yield state;
            return;
        }
        let goalIndex = useMask ? 31 - Math.clz32(activeMask & -activeMask) : 0;
        const firstKey = this.relationalCallKey(goals[goalIndex]);
        if (firstKey !== undefined) {
            let best, bestIsDelta = false, bestKey;
            for (let i = goalIndex; i < goals.length; i++) {
                if (useMask && (activeMask & (1 << i)) === 0)
                    continue;
                const candidate = goals[i];
                const candidateKey = i === goalIndex && bestKey === undefined ? firstKey : this.relationalCallKey(candidate);
                if (candidate.kind !== "call" || candidateKey === undefined)
                    break;
                if (!this.modeEligible(candidate.predicate, state.substitution, candidateKey))
                    continue;
                // A sole eligible goal has no competitors: its cardinality need not
                // be estimated. Delay the first estimate until a second one exists.
                if (bestKey === undefined) {
                    goalIndex = i;
                    bestKey = candidateKey;
                    continue;
                }
                if (best === undefined) {
                    const first = goals[goalIndex];
                    best = this.estimateCall(first.predicate, state.substitution, relationOverrides?.get(first), bestKey);
                    bestIsDelta = Boolean(relationOverrides?.has(first));
                }
                const isDelta = Boolean(relationOverrides?.has(candidate));
                const estimate = this.estimateCall(candidate.predicate, state.substitution, relationOverrides?.get(candidate), candidateKey);
                if (estimate < best || (estimate === best && isDelta && !bestIsDelta)) {
                    best = estimate;
                    bestIsDelta = isDelta;
                    goalIndex = i;
                    bestKey = candidateKey;
                }
            }
            if (bestKey === undefined)
                throw new Error("No eligible predicate mode in join segment; check predicate_mode declarations");
        }
        const goal = goals[goalIndex];
        if (!goal)
            return;
        const nextMask = useMask ? activeMask & ~(1 << goalIndex) : 0;
        const rest = useMask ? goals : [...goals.slice(0, goalIndex), ...goals.slice(goalIndex + 1)];
        const continueWith = (next) => useMask ? this.solveProofGoals(goals, next, depth, relationOverrides, nextMask, ruleIndex, collectProvenance) : this.solveProofGoals(rest, next, depth, relationOverrides, undefined, ruleIndex, collectProvenance);
        if (goal.kind === "unify") {
            const next = unify(goal.left, goal.right, state.substitution, this.unificationWorkspace), constraints = next && propagateDisequalityConstraints(state.constraints ?? emptyDisequalities, next), fd = next && constraints && propagateFDConstraints(state.fd ?? emptyFDState, next);
            if (next && constraints && fd)
                yield* continueWith({ ...state, substitution: next, constraints, fd });
            return;
        }
        if (goal.kind === "is") {
            const value = evaluateArithmetic(goal.expression, state.substitution, this.foreignFunctions);
            const next = unify(goal.target, { kind: "number", value }, state.substitution, this.unificationWorkspace), constraints = next && propagateDisequalityConstraints(state.constraints ?? emptyDisequalities, next), fd = next && constraints && propagateFDConstraints(state.fd ?? emptyFDState, next);
            if (next && constraints && fd)
                yield* continueWith({ ...state, substitution: next, constraints, fd });
            return;
        }
        if (goal.kind === "compare") {
            const a = reify(goal.left, state.substitution), b = reify(goal.right, state.substitution);
            if (goal.operator === "=") {
                const next = unify(a, b, state.substitution, this.unificationWorkspace), constraints = next && propagateDisequalityConstraints(state.constraints ?? emptyDisequalities, next), fd = next && constraints && propagateFDConstraints(state.fd ?? emptyFDState, next);
                if (next && constraints && fd)
                    yield* continueWith({ ...state, substitution: next, constraints, fd });
                return;
            }
            if (goal.operator === "\\=") {
                if (!unify(a, b, state.substitution, this.unificationWorkspace))
                    yield* continueWith(state);
                return;
            }
            if (!isGround(a, state.substitution) || !isGround(b, state.substitution))
                throw new Error("Comparison operands must be ground");
            const x = numeric(a, state.substitution), y = numeric(b, state.substitution);
            const ok = goal.operator === "<" ? x < y : goal.operator === "=<" ? x <= y : goal.operator === ">" ? x > y : x >= y;
            if (ok)
                yield* continueWith(state);
            return;
        }
        if (goal.kind === "not") {
            const vars = new Set();
            collectVariables(goal.goal, vars);
            for (const name of vars)
                if (!isGround({ kind: "variable", name }, state.substitution))
                    throw new Error("Negation requires all variables to be ground");
            if (collectProvenance && ruleIndex !== undefined && goal.goal.kind === "call") {
                const token = "absence:" + groundedGoalIdentity(goal.goal, state.substitution), rules = this.negationRuleDependencies.get(token) ?? new Set();
                rules.add(ruleIndex);
                this.negationRuleDependencies.set(token, rules);
            }
            const found = this.solveProofGoals([goal.goal], { substitution: cloneSubstitution(state.substitution), provenance: 0n, constraints: state.constraints ?? emptyDisequalities, fd: emptyFDState }, depth + 1, undefined, undefined, undefined, false)[Symbol.iterator]().next();
            if (found.done) {
                if (!collectProvenance)
                    yield* continueWith(state);
                else {
                    const absence = "absence:" + groundedGoalIdentity(goal.goal, state.substitution);
                    yield* continueWith({ ...state, provenance: this.extendProvenance(state.provenance, [absence]) });
                }
            }
            return;
        }
        const predicate = goal.predicate, k = key(predicate);
        if (k === "dif/2") {
            const constraints = addDisequalityConstraint(predicate.args[0], predicate.args[1], state.substitution, state.constraints ?? emptyDisequalities);
            if (constraints)
                yield* continueWith({ ...state, constraints });
            return;
        }
        if (k === "labeling/1") {
            const list = predicate.args[0];
            if (list.kind !== "list" || list.tail)
                throw new Error("labeling/1 expects a proper list of finite-domain variables");
            const workspace = this.unificationWorkspace;
            const label = function* (index, s, fdState) {
                if (index >= list.items.length) {
                    yield { substitution: s, fd: fdState };
                    return;
                }
                const value = reify(list.items[index], s);
                if (value.kind === "number") {
                    yield* label(index + 1, s, fdState);
                    return;
                }
                if (value.kind !== "variable")
                    throw new Error("labeling/1 accepts only integer variables");
                const domain = fdState.domains.get(value.name);
                if (!domain)
                    throw new Error("labeling/1 variable has no finite domain: " + value.name);
                for (const n of domain) {
                    const next = unify(value, { kind: "number", value: n }, s, workspace), pending = next && propagateDisequalityConstraints(state.constraints ?? emptyDisequalities, next), nextFD = next && pending && propagateFDConstraints(fdState, next);
                    if (next && pending && nextFD)
                        yield* label(index + 1, next, nextFD);
                }
            };
            for (const result of label(0, state.substitution, state.fd ?? emptyFDState))
                yield* continueWith({ ...state, substitution: result.substitution, fd: result.fd });
            return;
        }
        if (fdPredicates.has(k)) {
            const fd = postFDConstraint(predicate.name, predicate.args, state.substitution, state.fd ?? emptyFDState);
            if (fd)
                yield* continueWith({ ...state, fd });
            return;
        }
        if (k === "true/0") {
            yield* continueWith(state);
            return;
        }
        if (k === "fail/0")
            return;
        const foreignPredicate = this.foreignPredicates.get(k);
        if (foreignPredicate) {
            const resolvedArgs = predicate.args.map((arg) => reify(arg, state.substitution));
            const modes = this.foreignPredicateModes.get(k) ?? this.pureForeignPredicateModes.get(k) ?? [];
            for (let index = 0; index < modes.length; index++)
                if ((modes[index] === "in" || modes[index] === "inout") && !isGround(resolvedArgs[index], emptySubstitution))
                    throw new Error("Foreign predicate " + k + " requires argument " + (index + 1) + " to be ground (" + modes[index] + ")");
            // Only predicates explicitly declared pure are memoized. Cache keys contain
            // every input/inout argument; output arguments are deliberately excluded.
            // An "any" argument is cacheable only when it is already ground.
            const declaredPure = this.pureForeignPredicateModes.has(k);
            let memoKey;
            let memoArgs;
            if (declaredPure && modes.length === predicate.args.length && resolvedArgs.every((arg, index) => {
                const mode = modes[index];
                return mode === "out" || isGround(arg, emptySubstitution);
            })) {
                // Tabulate the complete relation for a given input tuple. Output slots
                // are made fresh variables even when the caller supplied a bound value;
                // the original call is then applied as a normal unification filter.
                memoArgs = resolvedArgs.map((arg, index) => modes[index] === "out"
                    ? { kind: "variable", name: "__memo_" + index }
                    : arg);
                memoKey = k + "|" + JSON.stringify(resolvedArgs.map((arg, index) => modes[index] === "out" ? null : termIdentity(arg)));
            }
            let rows = memoKey ? this.foreignPredicateMemo.get(memoKey) : undefined;
            if (rows)
                this.stats.memoizationHits++;
            else {
                if (memoKey)
                    this.stats.memoizationMisses++;
                rows = Array.from(foreignPredicate(memoArgs ?? resolvedArgs));
                // Bound both cache cardinality and per-entry fan-out. Large enumerations
                // are returned normally but are not retained.
                if (memoKey && rows.length <= 256) {
                    if (this.foreignPredicateMemo.size >= 10000)
                        this.foreignPredicateMemo.delete(this.foreignPredicateMemo.keys().next().value);
                    this.foreignPredicateMemo.set(memoKey, rows);
                    this.stats.memoizedPredicateRows += rows.length;
                }
            }
            for (const row of rows) {
                if (row.length !== predicate.args.length)
                    throw new Error("Foreign predicate " + k + " returned an incorrect tuple arity");
                validatePredicateArguments(this.predicateTypes, k, row);
                const next = unifyTuple(predicate.args, row, state.substitution, this.unificationWorkspace);
                const constraints = next && propagateDisequalityConstraints(state.constraints ?? emptyDisequalities, next), fd = next && constraints && propagateFDConstraints(state.fd ?? emptyFDState, next);
                if (next && constraints && fd) {
                    if (!collectProvenance)
                        yield* continueWith({ ...state, substitution: next, constraints, fd });
                    else {
                        const source = "ffi:" + k + ":" + this.tupleKey(row);
                        yield* continueWith({ ...state, substitution: next, constraints, fd, provenance: this.extendProvenance(state.provenance, [source]) });
                    }
                }
            }
            return;
        }
        const projectedArgs = predicate.args.map((arg) => reify(arg, state.substitution));
        if (k === "member/2") {
            const list = projectedArgs[1];
            if (list.kind !== "list")
                throw new Error("member/2 expects a list");
            for (const item of list.items) {
                const next = unify(projectedArgs[0], item, state.substitution), constraints = next && propagateDisequalityConstraints(state.constraints ?? emptyDisequalities, next), fd = next && constraints && propagateFDConstraints(state.fd ?? emptyFDState, next);
                if (next && constraints && fd)
                    yield* continueWith({ ...state, substitution: next, constraints, fd });
            }
            return;
        }
        const overrideRows = relationOverrides?.get(goal);
        const columnarRelation = !overrideRows && this.relationStorage === "columnar" ? this.relations.get(k) : undefined;
        if (columnarRelation?.selectTermIds) {
            for (const rowId of this.candidateTupleIds(k, projectedArgs)) {
                // Read the column cells by ID and unify directly; no tuple array is
                // created on the successful or unsuccessful candidate path.
                const termIds = columnarRelation.selectTermIds?.(rowId);
                if (!termIds)
                    throw new Error("Columnar relation does not expose term IDs");
                const next = unifyTupleFromIds(projectedArgs, termIds, this.termInterner, state.substitution, this.unificationWorkspace);
                const constraints = next && propagateDisequalityConstraints(state.constraints ?? emptyDisequalities, next), fd = next && constraints && propagateFDConstraints(state.fd ?? emptyFDState, next);
                if (!next || !constraints || !fd)
                    continue;
                if (!collectProvenance) {
                    yield* continueWith({ ...state, substitution: next, constraints, fd });
                    continue;
                }
                const tuple = columnarRelation.get(rowId);
                const supports = this.proofs.get(k)?.get(rowId);
                for (const support of supports?.values() ?? [0n])
                    yield* continueWith({ ...state, substitution: next, constraints, fd, provenance: state.provenance | support });
            }
            return;
        }
        for (const tuple of this.candidateTuples(k, projectedArgs, emptySubstitution, overrideRows)) {
            const next = unifyTuple(projectedArgs, tuple, state.substitution, this.unificationWorkspace);
            const constraints = next && propagateDisequalityConstraints(state.constraints ?? emptyDisequalities, next), fd = next && constraints && propagateFDConstraints(state.fd ?? emptyFDState, next);
            if (!next || !constraints || !fd)
                continue;
            if (!collectProvenance) {
                yield* continueWith({ ...state, substitution: next, constraints, fd });
                continue;
            }
            const tupleId = this.tupleKey(tuple), supports = this.proofs.get(k)?.get(tupleId);
            for (const support of supports?.values() ?? [0n]) {
                yield* continueWith({ ...state, substitution: next, constraints, fd, provenance: state.provenance | support });
            }
        }
    }
}
export function evaluateFixpoint(programSource, options) {
    return new FixpointEngine(parse(programSource), options);
}
//# sourceMappingURL=fixpoint.js.map