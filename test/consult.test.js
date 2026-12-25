import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileFileToIR, loadProgramFile } from "../dist/compiler.js";
import { FixpointEngine } from "../dist/fixpoint.js";

test("compileFileToIR expands nested consult directives and JSON facts", async () => {
  const dir=await mkdtemp(join(tmpdir(),"aynayn-datalog-consult-"));
  try {
    await mkdir(join(dir,"facts"));
    await mkdir(join(dir,"rules"));
    await writeFile(join(dir,"facts","lexicon.json"),JSON.stringify({
      explicit_monophthong_stem:["???","???","???"],
      vowel_quality:[["???","e"],["???","o"]],
      numeric_fact:[7],
      boolean_fact:[true]
    }),"utf8");
    await writeFile(join(dir,"rules","vowels.pl"),
      "has_quality(X) :- vowel_quality(X, _).\n","utf8");
    await writeFile(join(dir,"main.pl"),
      ":- consult('facts/lexicon.json').\n:- consult('rules/vowels.pl').\n:- consult('facts/lexicon.json').\nmain_word(X) :- explicit_monophthong_stem(X).\n","utf8");
    const program=await loadProgramFile(join(dir,"main.pl"));
    assert.equal(program.clauses.filter((c)=>c.head.name==="explicit_monophthong_stem").length,3);
    assert.equal(program.clauses.filter((c)=>c.head.name==="vowel_quality").length,2);
    assert.equal(program.directives.length,0);
    assert.ok(program.clauses.every((c)=>typeof c.source.file==="string"));
    const ir=await compileFileToIR(join(dir,"main.pl"));
    const engine=new FixpointEngine(ir);
    assert.equal(engine.query('main_word("???")').length,1);
    assert.equal(engine.query('has_quality("???")').length,1);
    assert.equal(engine.query("numeric_fact(7)").length,1);
    assert.equal(engine.query("boolean_fact(true)").length,1);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test("compileFileToIR rejects consult cycles", async () => {
  const dir=await mkdtemp(join(tmpdir(),"aynayn-datalog-cycle-"));
  try {
    await writeFile(join(dir,"a.pl"),":- consult('b.pl').\na.\n","utf8");
    await writeFile(join(dir,"b.pl"),":- consult('a.pl').\nb.\n","utf8");
    await assert.rejects(()=>compileFileToIR(join(dir,"a.pl")),/Cyclic consult dependency/);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test("consult is rejected by the in-memory compiler API", async () => {
  const { compileToIR }=await import("../dist/compiler.js");
  assert.throws(()=>compileToIR(":- consult('facts.json')."),/compileFileToIR/);
});
