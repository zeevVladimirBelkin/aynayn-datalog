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
      legacy_string_fact:["unknown"],
      person_value:{numbersOrAtoms:[1,2,3,"unknown"]},
      category_mapping:{numbersOrAtoms:[[1,"unknown"],["yes","no"]]},
      person_value1:{numbersOrAtoms:[1,2,3,{string:"unknown"},"yes",{atom:"no"}]},
      person_value2:[1,2,3,{atom:"unknown"},"yes",{string:"no"}],
      explicit_rows:{numbersOrAtoms:[[1,{string:"unknown"}],[{atom:"yes"},"no"]]},
      legacy_rows:[[1,{atom:"unknown"}],["yes",{string:"no"}]],
      explicit_list:[[[{atom:"unknown"},{string:"unknown"}]]],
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
    assert.equal(engine.query('legacy_string_fact("unknown")').length,1);
    assert.equal(engine.query("legacy_string_fact(unknown)").length,0);
    assert.equal(engine.query("person_value(unknown)").length,1);
    assert.equal(engine.query("person_value(3)").length,1);
    assert.equal(engine.query("category_mapping(1,unknown)").length,1);
    assert.equal(engine.query("category_mapping(yes,no)").length,1);
    assert.equal(engine.query('category_mapping(1,"unknown")').length,0);
    assert.equal(engine.query('person_value("unknown")').length,0);
    assert.equal(engine.query("boolean_fact(true)").length,1);
    for(const [query,count] of [
      ['person_value1("unknown")',1],["person_value1(unknown)",0],
      ["person_value1(yes)",1],['person_value1("yes")',0],["person_value1(no)",1],
      ["person_value2(unknown)",1],['person_value2("unknown")',0],
      ['person_value2("yes")',1],["person_value2(yes)",0],['person_value2("no")',1],
      ["person_value1(3)",1],["person_value2(3)",1],
      ['explicit_rows(1,"unknown")',1],["explicit_rows(1,unknown)",0],["explicit_rows(yes,no)",1],
      ["legacy_rows(1,unknown)",1],['legacy_rows(1,"unknown")',0],['legacy_rows("yes","no")',1],
      ['explicit_list([unknown,"unknown"])',1]
    ]) assert.equal(engine.query(query).length,count,query);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test("numbersOrAtoms rejects values outside its declared domain", async () => {
  const dir=await mkdtemp(join(tmpdir(),"aynayn-datalog-json-types-"));
  try {
    const file=join(dir,"facts.json");
    await writeFile(file,JSON.stringify({person_value:{numbersOrAtoms:[1,true]}}),"utf8");
    await assert.rejects(()=>loadProgramFile(file),/numbersOrAtoms.*only finite numbers and strings/);
    await writeFile(file,JSON.stringify({person_value:{numbersOrAtoms:[[1,true]]}}),"utf8");
    await assert.rejects(()=>loadProgramFile(file),/numbersOrAtoms.*only finite numbers and strings/);
    await writeFile(file,JSON.stringify({person_value:{numbersOrAtoms:[1],extra:[]}}),"utf8");
    await assert.rejects(()=>loadProgramFile(file),/numbersOrAtoms array/);
    for(const bad of [{atom:1},{string:null},{atom:"x",string:"x"},{atom:"x",extra:1},{other:"x"},{}]){
      for(const values of [[bad],{numbersOrAtoms:[bad]},{numbersOrAtoms:[[1,bad]]}]){
        await writeFile(file,JSON.stringify({person_value:values}),"utf8");
        await assert.rejects(()=>loadProgramFile(file),/Invalid explicit JSON term.*person_value/);
      }
    }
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


test("configurable JSON consult is static in production and replaceable in training", async () => {
  const dir=await mkdtemp(join(tmpdir(),"aynayn-datalog-configurable-"));
  try {
    await mkdir(join(dir,"facts"));
    await writeFile(join(dir,"facts","weights.json"),JSON.stringify({
      const:{numbersOrAtoms:[["attachment_penalty",-1.75],["agreement_bonus",2]]},
      learned_weight:[["obj",-0.5]]
    }),"utf8");
    await writeFile(join(dir,"grammar.pl"),[
      ':- consult("facts/weights.json", configurable).',
      'seed(obj).',
      'score(Name, Score) :- seed(Name), Score is attachment_penalty + agreement_bonus.'
    ].join("\n"),"utf8");
    const production=await compileFileToIR(join(dir,"grammar.pl"));
    assert.equal(production.dynamicConsults.length,0);
    assert.equal(production.clauses.some(clause=>clause.head.name==="const"),false);
    assert.equal(new FixpointEngine(production).query("score(obj,0.25)").length,1);
    const training=await compileFileToIR(join(dir,"grammar.pl"),{buildMode:"training"});
    assert.equal(training.dynamicConsults.length,1);
    assert.equal(training.dynamicConsults[0].path,"facts/weights.json");
    assert.deepEqual(training.dynamicConsults[0].constantNames,["attachment_penalty","agreement_bonus"]);
    assert.equal(training.clauses.some(clause=>clause.head.name==="const"),false);
    const scoreRule=training.clauses.find(clause=>clause.head.name==="score");
    assert.ok(scoreRule.body.some(goal=>goal.kind==="call"&&goal.predicate.name==="const"));
    assert.ok(scoreRule.body.some(goal=>goal.kind==="is"&&goal.expression.kind==="binary"));
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test("mode_dependent is an alias for configurable and dynamic facts cannot shadow static relations", async () => {
  const dir=await mkdtemp(join(tmpdir(),"aynayn-datalog-mode-dependent-"));
  try {
    await writeFile(join(dir,"facts.json"),JSON.stringify({entry:["dynamic"],const:{numbersOrAtoms:[["scale",3]]}}),"utf8");
    await writeFile(join(dir,"grammar.pl"),' :- consult("facts.json", mode_dependent).\nstatic_entry(fixed).\nvalue(X) :- X is scale * 2.',"utf8");
    const production=await compileFileToIR(join(dir,"grammar.pl"));
    const training=await compileFileToIR(join(dir,"grammar.pl"),{buildMode:"training"});
    assert.equal(production.dynamicConsults.length,0);
    assert.equal(training.dynamicConsults.length,1);
    await writeFile(join(dir,"facts.json"),JSON.stringify({static_entry:["collision"]}),"utf8");
    await assert.rejects(()=>compileFileToIR(join(dir,"grammar.pl"),{buildMode:"training"}),/conflicts with a statically loaded predicate/);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test("bare arithmetic symbols resolve declared compile-time constants", async () => {
  const {compileToIR}=await import("../dist/compiler.js");
  const ir=compileToIR("const(scale, 2.5). seed(item). value(X, Y) :- seed(X), Y is scale * 4.");
  assert.equal(ir.clauses.some(clause=>clause.head.name==="const"),false);
  const rule=ir.clauses.find(clause=>clause.head.name==="value");
  assert.deepEqual(rule.body[1].expression,{kind:"binary",operator:"*",left:{kind:"number",value:2.5},right:{kind:"number",value:4}});
});
