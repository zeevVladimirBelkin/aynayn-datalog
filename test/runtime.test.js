import test from "node:test";
import assert from "node:assert/strict";
import * as runtime from "../dist/runtime.js";

test("browser runtime entrypoint exposes parser, interpreters, fixpoint engine and weighted scoring", () => {
  assert.equal(typeof runtime.parse, "function");
  assert.equal(typeof runtime.ReferenceInterpreter, "function");
  assert.equal(typeof runtime.FixpointEngine, "function");
  assert.equal(typeof runtime.scoreCandidates, "function");
  assert.equal(typeof runtime.externalRef, "function");
  assert.equal(typeof runtime.getExternalValue, "function");
  assert.equal(typeof runtime.referenceField, "function");
  assert.equal(typeof runtime.referenceFields, "function");
  assert.equal(typeof runtime.createMorphAnalysis, "function");
  const token = { text: "ܡܠܟܐ" };
  assert.equal(runtime.getExternalValue(runtime.externalRef("token", token), "token"), token);
  assert.doesNotMatch(Object.keys(runtime).join(","), /loadForeignFunctions|compileToIR/);
});
