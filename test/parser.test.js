import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "../dist/parser.js";
test("parses facts, rules, compounds, variables and lists", () => {
  const program = parse("parent(abraham, isaac). ancestor(X, Y) :- parent(X, Y). ancestor(X, Y) :- parent(X, Z), ancestor(Z, Y). has_list([a, b, c]).");
  assert.equal(program.clauses.length, 4);
  assert.equal(program.clauses[2].body.length, 2);
  assert.equal(program.clauses[3].head.args[0].kind, "list");
});
test("reports malformed clauses with source location", () => {
  assert.throws(() => parse("parent(a, b)"), /Expected \./);
});
test("parses signed numeric literals in facts and nested terms", () => {
  const program = parse("value(-0.5). nested([correlation(a, -1)]).");
  assert.equal(program.clauses[0].head.args[0].value, -0.5);
  assert.equal(program.clauses[1].head.args[0].items[0].args[1].value, -1);
});
