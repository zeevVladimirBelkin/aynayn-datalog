import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { compileToIR, emitJavaScriptModule } from "../dist/compiler.js";

test("builds a structured IR and emits an ES module with FFI bindings", () => {
  const source = `
    :- foreign_module(morphology).
    :- foreign_function(morphology, vowel_confidence, [string, number], float, [pure, deterministic, export(vowelConfidence)]).
    candidate(T, e) :- token(T), vowel_confidence(T, 2).
  `;
  const options = { foreignModules: { morphology: "./lib/morphology.js" } };
  const ir = compileToIR(source, options);
  assert.equal(ir.irVersion, 1);
  assert.equal(ir.foreignFunctions[0].exportName, "vowelConfidence");
  const output = emitJavaScriptModule(ir, options);
  assert.match(output, /import \* as __foreign0/);
  assert.match(output, /vowel_confidence\/2/);
});

test("rejects unsafe rule heads and negative dependency cycles", () => {
  assert.throws(() => compileToIR("bad(X) :- known(a)."), /not bound in the body/);
  assert.throws(() => compileToIR("p(X) :- q(X), not p(X)."), /not stratifiable/);
});

test("emitted ES module imports foreign functions and exports executable bindings", async () => {
  const source = `
    :- foreign_module(morphology).
    :- foreign_function(morphology, vowel_confidence, [string, number], float, [pure, deterministic, export(vowelConfidence)]).
    observed(X) :- token(X).
  `;
  const moduleUrl = pathToFileURL(resolve("fixtures/morphology.js")).href;
  const options = { foreignModules: { morphology: moduleUrl } };
  const output = emitJavaScriptModule(compileToIR(source, options), options);
  const dir = await mkdtemp(join(tmpdir(), "aynayn-datalog-"));
  const file = join(dir, "generated.mjs");
  try {
    await writeFile(file, output, "utf8");
    const generated = await import(pathToFileURL(file).href);
    assert.equal(generated.foreignFunctions["vowel_confidence/2"]("كبير", 2), 0.93);
    assert.equal(generated.programIR.irVersion, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
