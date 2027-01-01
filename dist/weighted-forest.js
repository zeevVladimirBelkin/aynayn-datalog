// SPDX-License-Identifier: MPL-2.0
import { termIdentity } from "./ast.js";
export function probabilities(scores) {
    if (!scores.length)
        return [];
    if (scores.some(s => !Number.isFinite(s)))
        throw new RangeError("Invalid potential");
    const max = scores.reduce((a, b) => Math.max(a, b), -Infinity);
    const mass = scores.map(s => Math.exp(s - max));
    const total = mass.reduce((a, b) => a + b, 0);
    return mass.map(value => value / total);
}
export function optimizeWeightedForest(rows, options) {
    const limit = options.maxCandidates ?? 8;
    if (!Number.isSafeInteger(limit) || limit <= 0)
        throw new RangeError("Invalid forest limit");
    const nodes = [], ids = new Map(), edges = [];
    const incoming = [], parents = [], pending = [];
    const intern = (term) => {
        const key = termIdentity(term);
        const old = ids.get(key);
        if (old !== undefined)
            return old;
        const id = nodes.length;
        ids.set(key, id);
        nodes.push(term);
        incoming.push([]);
        parents.push(new Set());
        pending.push(new Set());
        return id;
    };
    const numeric = (term) => {
        if (term?.kind !== "number" || !Number.isFinite(term.value))
            throw new TypeError("Expected finite forest weight");
        return term.value;
    };
    const relations = [[options.seeds, 3], [options.joins, 5]];
    if (options.thresholdJoins)
        relations.push([options.thresholdJoins, 6]);
    for (const [relation, arity] of relations) {
        for (const row of rows.get(relation) ?? []) {
            if (row.length !== arity)
                throw new TypeError("Invalid forest relation arity");
            const parent = intern(row[0]);
            const children = arity === 3 ? [] : [intern(row[1]), intern(row[2])];
            const weight = numeric(row[arity === 3 ? 1 : 3]);
            const tag = row[arity === 3 ? 2 : 4];
            const id = edges.length;
            edges.push(row.length === 6 ? { parent, children, weight, tag, minChildSum: numeric(row[5]) } : { parent, children, weight, tag });
            incoming[parent].push(id);
            for (const child of children) {
                parents[child].add(parent);
                pending[parent].add(child);
            }
        }
    }
    const queue = pending.flatMap((set, i) => set.size ? [] : [i]), order = [];
    const proofs = nodes.map(() => []);
    const best = nodes.map(() => -Infinity);
    let pruned = 0, combinations = 0;
    const usable = (edge, sum) => Number.isFinite(sum) && (edge.minChildSum === undefined || sum >= edge.minChildSum);
    function insert(list, proof) {
        const at = list.findIndex(p => p.score < proof.score);
        if (list.length === limit && at < 0) {
            pruned++;
            return;
        }
        list.splice(at < 0 ? list.length : at, 0, proof);
        if (list.length > limit) {
            list.pop();
            pruned++;
        }
    }
    for (let i = 0; i < queue.length; i++) {
        const node = queue[i];
        order.push(node);
        for (const id of incoming[node]) {
            const edge = edges[id];
            if (!edge.children.length) {
                if (usable(edge, 0))
                    insert(proofs[node], { edge: id, children: [], score: edge.weight });
            }
            else {
                const [left, right] = edge.children;
                for (const a of proofs[left])
                    for (const b of proofs[right]) {
                        combinations++;
                        const sum = a.score + b.score;
                        if (usable(edge, sum))
                            insert(proofs[node], { edge: id, children: [a, b], score: edge.weight + sum });
                    }
            }
        }
        best[node] = proofs[node][0]?.score ?? -Infinity;
        for (const parent of parents[node]) {
            pending[parent].delete(node);
            if (!pending[parent].size)
                queue.push(parent);
        }
    }
    if (order.length !== nodes.length)
        throw new Error("Cyclic weighted deduction forest");
    const thresholds = edges.some(edge => edge.minChildSum !== undefined);
    function maxMarginals(roots) {
        for (const root of roots)
            if (!Number.isSafeInteger(root) || root < 0 || root >= nodes.length)
                throw new RangeError("Invalid forest root");
        if (thresholds) {
            // A score threshold can invalidate a constrained subproof even when the
            // unconstrained optimum passes. Recompute the constrained optimum for
            // each node, rather than use an incorrect simple outside score.
            return nodes.map((_, target) => {
                const anchored = nodes.map(() => -Infinity);
                for (const node of order) {
                    if (node === target) {
                        anchored[node] = best[node];
                        continue;
                    }
                    for (const id of incoming[node]) {
                        const edge = edges[id];
                        for (let i = 0; i < edge.children.length; i++) {
                            const sum = edge.children.reduce((total, child, j) => total + (i === j ? anchored[child] : best[child]), 0);
                            if (usable(edge, sum))
                                anchored[node] = Math.max(anchored[node], edge.weight + sum);
                        }
                    }
                }
                return roots.reduce((max, root) => Math.max(max, anchored[root]), -Infinity);
            });
        }
        // Exact max-plus outside pass on the DAG, independent of top-K pruning.
        const outside = nodes.map(() => -Infinity);
        for (const root of roots)
            outside[root] = 0;
        for (let i = order.length - 1; i >= 0; i--) {
            const parent = order[i];
            if (!Number.isFinite(outside[parent]))
                continue;
            for (const id of incoming[parent]) {
                const edge = edges[id];
                for (let j = 0; j < edge.children.length; j++) {
                    const child = edge.children[j];
                    const context = edge.children.reduce((sum, sibling, k) => k === j ? sum : sum + best[sibling], outside[parent] + edge.weight);
                    if (Number.isFinite(context))
                        outside[child] = Math.max(outside[child], context);
                }
            }
        }
        return best.map((score, i) => score + outside[i]);
    }
    return { nodes, edges, best, proofs, limited: pruned > 0, pruned, combinations, maxMarginals };
}
export function selectWeightedSpans(start, end, choices, splitCost = 2) {
    const dp = new Map([[end, { complete: 0, coverage: 0, score: 0, groups: 0 }]]);
    const compare = (a, b) => a.complete - b.complete || a.coverage - b.coverage || a.score - b.score || b.groups - a.groups;
    for (let i = end - 1; i >= start; i--) {
        const alternatives = [...(choices.get(i) ?? []), { start: i, end: i + 1, status: "unparsed", candidates: [] }];
        let best;
        for (const option of alternatives) {
            const tail = dp.get(option.end);
            if (!tail || option.start !== i || option.end <= i)
                throw new Error("Invalid span segmentation candidate");
            const length = option.end - i, score = option.candidates[0]?.score ?? 0;
            const next = { option, complete: tail.complete + (option.status === "complete" ? length : 0),
                coverage: tail.coverage + (option.candidates.length ? length : 0), score: tail.score + score - splitCost, groups: tail.groups + 1 };
            if (!best || compare(next, best) > 0)
                best = next;
        }
        dp.set(i, best);
    }
    const result = [];
    for (let i = start; i < end;) {
        const option = dp.get(i).option;
        result.push(option);
        i = option.end;
    }
    return result;
}
//# sourceMappingURL=weighted-forest.js.map