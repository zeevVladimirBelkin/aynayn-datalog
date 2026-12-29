import test from "node:test";
import assert from "node:assert/strict";
import { createSubstitution, PackedSubstitution, UnificationWorkspace, unify, unifyTuple } from "../dist/interpreter.js";
import { parse } from "../dist/parser.js";
import { FixpointEngine } from "../dist/fixpoint.js";

const variable = name => ({ kind: "variable", name });
const atom = value => ({ kind: "atom", value });
const compound = (functor, ...args) => ({ kind: "compound", functor, args });

test("packed substitutions provide branch-local Map-compatible bindings", () => {
  const input = createSubstitution("packed");
  assert.ok(input instanceof PackedSubstitution);
  const bound = unifyTuple([variable("X"), variable("Y")], [atom("a"), compound("f", variable("X"))], input);
  assert.ok(bound instanceof PackedSubstitution);
  assert.equal(bound.get("X")?.value, "a");
  assert.equal(bound.get("Y")?.functor, "f");
  const left = unify(variable("Z"), atom("left"), bound);
  const right = unify(variable("Z"), atom("right"), bound);
  assert.equal(left?.get("Z")?.value, "left");
  assert.equal(right?.get("Z")?.value, "right");
  assert.equal(bound.has("Z"), false);
  assert.deepEqual([...bound.keys()], ["X", "Y"]);
  assert.equal(new Map(bound).size, 2);
});

test("packed unification rolls back failed compound branches and reuses its workspace", () => {
  const input = createSubstitution("packed");
  const workspace = new UnificationWorkspace();
  const failed = unify(compound("pair", variable("X"), atom("left")),
    compound("pair", atom("bound"), atom("right")), input, workspace);
  assert.equal(failed, null);
  assert.equal(input.size, 0);
  assert.equal(workspace.busy, false);
  assert.equal(workspace.left.length, 0);
  const succeeded = unify(compound("pair", variable("X"), variable("Y")),
    compound("pair", atom("bound"), atom("right")), input, workspace);
  assert.equal(succeeded?.get("X")?.value, "bound");
  assert.equal(succeeded?.get("Y")?.value, "right");
});

test("Map and packed fixpoint engines have equivalent closure, constraints and updates", () => {
  const source = `
    edge(a,b). edge(b,c). edge(c,d). person(a). person(b). blocked(b).
    reach(X,Y) :- edge(X,Y).
    reach(X,Y) :- edge(X,Z), reach(Z,Y).
    eligible(X) :- person(X), not blocked(X).
    allowed(X) :- in_domain(X, small), X >= 1.
    :- finite_domain(small, [1,2,3]).
  `;
  const maps = new FixpointEngine(parse(source), { substitutionStorage: "map" });
  const packed = new FixpointEngine(parse(source), { substitutionStorage: "packed" });
  assert.deepEqual([...packed.evaluate()], [...maps.evaluate()]);
  for (const query of ["reach(a,Y)", "eligible(X)", "allowed(X)", "dif(X,Y), X=a, Y=b"]) {
    assert.deepEqual(packed.query(query), maps.query(query), query);
  }
  const update = { insert: [{ predicate: "edge", args: [atom("d"), atom("e")] }] };
  assert.deepEqual(packed.applyChanges(update), maps.applyChanges(update));
  assert.deepEqual([...packed.evaluate()], [...maps.evaluate()]);
});
