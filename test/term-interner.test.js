import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "../dist/parser.js";
import { TermInterner } from "../dist/term-interner.js";

test("engine-local term interning assigns compact stable IDs to structurally equal terms", () => {
  const interner = new TermInterner();
  const first = parse("node(branch(leaf, 3), [x, y]).").clauses[0].head.args[0];
  const second = parse("node(branch(leaf, 3), [x, y]).").clauses[0].head.args[0];
  assert.notEqual(first, second);
  assert.equal(interner.intern(first), interner.intern(second));
  assert.equal(interner.size, 3);
  assert.equal(interner.lookup(second), interner.intern(first));
  const beforeUnknownLookup = interner.size;
  assert.equal(interner.lookup(parse("unknown_term(value).").clauses[0].head.args[0]), undefined);
  assert.equal(interner.size, beforeUnknownLookup);
  assert.notEqual(interner.intern(parse("node(branch(leaf, 4), [x, y]).").clauses[0].head.args[0]), interner.intern(first));
  assert.notEqual(interner.intern({ kind: "atom", value: "leaf" }), interner.intern({ kind: "string", value: "leaf" }));
  assert.notEqual(interner.intern({ kind: "number", value: 0 }), interner.intern({ kind: "number", value: -0 }));
});

test("mutable terms are re-keyed after mutation while frozen terms reuse object IDs", () => {
  const interner = new TermInterner();
  const mutable = { kind: "compound", functor: "item", args: [{ kind: "atom", value: "before" }] };
  const before = interner.intern(mutable);
  mutable.args[0].value = "after";
  const after = interner.intern(mutable);
  assert.notEqual(after, before);
  assert.equal(interner.intern(mutable), after);
  const nested = { kind: "compound", functor: "outer", args: [{ kind: "compound", functor: "inner", args: [{ kind: "atom", value: "one" }] }] };
  const nestedBefore = interner.intern(nested);
  nested.args[0].args[0].value = "two";
  assert.notEqual(interner.intern(nested), nestedBefore);
  const frozen = parse("stable(value).").clauses[0].head.args[0];
  assert.equal(interner.intern(frozen), interner.intern(frozen));
});
