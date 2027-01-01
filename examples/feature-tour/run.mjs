import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { compileFileToIR } from "../../dist/compiler.js";
import { FixpointEngine } from "../../dist/fixpoint.js";
import { externalRef, getExternalValue } from "../../dist/ast.js";

const grammar = fileURLToPath(new URL("./grammar.pl", import.meta.url));
const program = await compileFileToIR(grammar);
const engine = new FixpointEngine(program);

const descendants = engine.query("ancestor(alice, X)")
  .map(row => row.bindings.X.value).sort();
assert.deepEqual(descendants, ["bob", "carol", "dana"]);
console.log("recursive ancestor/2:", descendants.join(", "));

const eligible = engine.query("eligible(X)")
  .map(row => row.bindings.X.value).sort();
assert.deepEqual(eligible, ["alice", "bob", "carol", "dana"]);
console.log("stratified negation eligible/1:", eligible.join(", "));

const colours = engine.query("non_red_colour(C)")
  .map(row => row.bindings.C.value).sort();
assert.deepEqual(colours, ["blue", "green"]);
console.log("finite domain + dif/2:", colours.join(", "));

const ranking = engine.rankCandidates({
  candidates: "candidate/1",
  evidence: "evidence/7"
});
assert.equal(ranking[0].term.value, "pal_e");
assert.ok(ranking[0].probability > ranking[1].probability);
console.log("weighted ranking:", ranking.map(x => `${x.term.value}=${x.probability.toFixed(3)}`).join(", "));

// Base facts can be updated without reconstructing the engine.
const atom = value => ({ kind: "atom", value });
const update = engine.applyChanges({
  insert: [{ predicate: "parent", args: [atom("carol"), atom("frank")] }]
});
assert.ok(["incremental", "tuple-directed", "dependency-directed"].includes(update.recomputed));
assert.equal(engine.query("ancestor(alice, frank)").length, 1);
console.log("incremental update:", update, "ancestor(alice, frank) now holds");

// Opaque references preserve host-object identity and are not serialized
// into ordinary Datalog terms.
const token = { text: "??????", start: 0, end: 5 };
const tokenRef = externalRef("token", token, "token-1");
assert.equal(getExternalValue(tokenRef, "token"), token);
console.log("opaque ref(token):", tokenRef.id, "preserves object identity");

console.log("Feature tour passed.");
