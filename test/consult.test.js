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
