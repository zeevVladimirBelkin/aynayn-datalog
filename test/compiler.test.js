import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { compileToIR, emitJavaScriptModule } from "../dist/compiler.js";

test("builds a structured IR and emits an executable module with FFI bindings", () => {
  const source = `
    :- foreign_module(morphology).
    :- foreign_function(morphology, vowel_confidence, [string, number], float, [pure, deterministic, export(vowelConfidence)]).
    candidate(T, S) :- token(T), S is vowel_confidence(T, 2).
  `;
  const options = { foreignModules: { morphology: "./lib/morphology.js" } };
  const ir = compileToIR(source, options);
  assert.equal(ir.irVersion, 1);
  assert.equal(ir.foreignFunctions[0].exportName, "vowelConfidence");
  const output = emitJavaScriptModule(ir, options);
  assert.match(output, /import \{ FixpointEngine as __FixpointEngine \}/);
  assert.match(output, /vowel_confidence\/2/);
  assert.match(output, /export function createEngine/);
});

test("rejects unsafe rule heads and negative dependency cycles", () => {
  assert.throws(() => compileToIR("bad(X) :- known(a)."), /not bound in the body/);
  assert.throws(() => compileToIR("p(X) :- q(X), not p(X)."), /not stratifiable/);
});

test("generated module creates a working engine with statically imported FFI functions", async () => {
  const source = `
    :- foreign_module(morphology).
    :- foreign_function(morphology, vowel_confidence, [string, number], float, [pure, deterministic, export(vowelConfidence)]).
    token("كبير").
    score(T, S) :- token(T), S is vowel_confidence(T, 2).
  `;
  const moduleUrl = pathToFileURL(resolve("fixtures/morphology.js")).href;
  const runtimeModule = pathToFileURL(resolve("dist/runtime.js")).href;
  const options = { foreignModules: { morphology: moduleUrl }, runtimeModule };
  const output = emitJavaScriptModule(compileToIR(source, options), options);
  const dir = await mkdtemp(join(tmpdir(), "aynayn-datalog-"));
  const file = join(dir, "generated.mjs");
  try {
    await writeFile(file, output, "utf8");
    const generated = await import(pathToFileURL(file).href);
    assert.equal(generated.foreignFunctions["vowel_confidence/2"]("كبير", 2), 0.93);
    assert.equal(generated.programIR.irVersion, 1);
    const results = generated.createEngine().query("score(T, S)");
    assert.equal(results.length, 1);
    assert.equal(results[0].bindings.S.value, 0.93);
    assert.equal(generated.query("score(T, S)")[0].bindings.T.value, "كبير");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
