import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileToIR, compileFileToIR, TermExpansionRegistry } from "../dist/compiler.js";

async function fixture(files, run) {
  const dir = await mkdtemp(join(tmpdir(), "aynayn-datalog-source-macros-"));
  try { for (const [name, content] of Object.entries(files)) await writeFile(join(dir, name), content, "utf8"); await run(dir); }
  finally { await rm(dir, { recursive: true, force: true }); }
}

test("consult(..., macros) loads term_expansion/2 declarations from a .pl file", async () => {
  await fixture({
    "macros.pl": "term_expansion(legacy_score(X), [score(X), score_alias(X)]).\n",
    "grammar.pl": ':- consult("macros.pl", macros).\nlegacy_score(Token) :- candidate(Token), reliable(Token).'
  }, async dir => {
    const ir = await compileFileToIR(join(dir, "grammar.pl"));
    const generated = ir.clauses.filter(clause => ["score", "score_alias"].includes(clause.head.name));
    assert.deepEqual(generated.map(clause => clause.head.name), ["score", "score_alias"]);
    assert.deepEqual(generated[0].head.args, [{ kind: "variable", name: "Token" }]);
    assert.deepEqual(generated[0].body.map(goal => goal.predicate.name), ["candidate", "reliable"]);
    assert.equal(ir.clauses.some(clause => clause.head.name === "legacy_score"), false);
  });
});

test("source macros support atom patterns and chained expansion passes", async () => {
  await fixture({
    "macros.pl": "term_expansion(old_fact, intermediate_fact).\nterm_expansion(intermediate_fact, final_fact).",
    "grammar.pl": ':- consult("macros.pl", macros).\nold_fact.'
  }, async dir => {
    const ir = await compileFileToIR(join(dir, "grammar.pl"));
    assert.deepEqual(ir.clauses.map(clause => clause.head.name), ["final_fact"]);
  });
});

test("macro libraries load in consult order and compose with host expanders", async () => {
  await fixture({
    "first.pl": "term_expansion(old(X), middle(X)).",
    "second.pl": "term_expansion(middle(X), modern(X)).",
    "grammar.pl": ':- consult("first.pl", macros).\n:- consult("second.pl", macros).\nold(X) :- seed(X).'
  }, async dir => {
    const registry = new TermExpansionRegistry().register("host", term => {
      if (term.kind !== "clause" || term.clause.head.name !== "modern") return undefined;
      return [{ kind: "clause", clause: { ...term.clause, head: { name: "host_final", args: term.clause.head.args } } }];
    });
    const ir = await compileFileToIR(join(dir, "grammar.pl"), { termExpansions: registry });
    assert.deepEqual(ir.clauses.map(clause => clause.head.name), ["host_final"]);
  });
});

test("source macro libraries reject executable clauses, directives and unsafe templates", async () => {
  await fixture({
    "bad-body.pl": "term_expansion(old, fresh) :- seed.",
    "bad-directive.pl": ":- foo.\nterm_expansion(old, fresh).",
    "bad-template.pl": "term_expansion(old(X), fresh(Y)).",
    "bad-empty.pl": "term_expansion(old, []).",
    "grammar.pl": ':- consult("bad-body.pl", macros).\nold.'
  }, async dir => {
    await assert.rejects(compileFileToIR(join(dir, "grammar.pl")), /only term_expansion\(Pattern, Replacement\) facts/);
    for (const [file, pattern] of [["bad-directive.pl", /must not contain directives/], ["bad-template.pl", /Unbound replacement variable Y/], ["bad-empty.pl", /replacement must not be empty/]]) {
      await writeFile(join(dir, "grammar.pl"), `:- consult("${file}", macros).\nold(X).`, "utf8");
      await assert.rejects(compileFileToIR(join(dir, "grammar.pl")), pattern);
    }
  });
});

test("macro consult requires .pl and ordinary consult/1 is unchanged", async () => {
  await fixture({
    "facts.json": JSON.stringify({ known: ["x"] }),
    "grammar.pl": ':- consult("facts.json", macros).'
  }, async dir => {
    await assert.rejects(compileFileToIR(join(dir, "grammar.pl")), /Macro consult requires a \.pl source file/);
    await writeFile(join(dir, "grammar.pl"), ':- consult("facts.json").\nquery(X) :- known(X).', "utf8");
    const ir = await compileFileToIR(join(dir, "grammar.pl"));
    assert.equal(ir.clauses.some(clause => clause.head.name === "known"), true);
  });
});

test("host term expanders support one-to-many expansion and reject cycles", () => {
  const registry = new TermExpansionRegistry().register("pair", term => {
    if (term.kind !== "clause" || term.clause.head.name !== "legacy") return undefined;
    return ["one", "two"].map(name => ({ kind: "clause", clause: { ...term.clause, head: { name, args: term.clause.head.args } } }));
  });
  const ir = compileToIR("legacy(X) :- seed(X).", { termExpansions: registry });
  assert.deepEqual(ir.clauses.map(clause => clause.head.name), ["one", "two"]);
  const cycle = new TermExpansionRegistry().register("toggle", term => {
    if (term.kind !== "clause") return undefined;
    const name = term.clause.head.name === "left" ? "right" : term.clause.head.name === "right" ? "left" : null;
    return name ? [{ kind: "clause", clause: { ...term.clause, head: { name, args: term.clause.head.args } } }] : undefined;
  });
  assert.throws(() => compileToIR("left(X) :- seed(X).", { termExpansions: cycle }), /cycle detected/);
});
