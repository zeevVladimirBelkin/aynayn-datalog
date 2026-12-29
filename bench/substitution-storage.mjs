import { performance } from "node:perf_hooks";
import { FixpointEngine } from "../dist/fixpoint.js";
import { parse } from "../dist/parser.js";

const count = Number(process.argv[2] ?? 12000);
const facts = [];
for (let i = 0; i < count; i++) {
  facts.push(`left(${i},${i + 1}).`);
  facts.push(`right(${i + 1},${i + 2}).`);
}
const program = parse(`${facts.join("\n")}\njoined(X,Z) :- left(X,Y), right(Y,Z).`);
for (const storage of ["map", "packed"]) {
  const samples = [];
  let resultCount = 0;
  for (let run = 0; run < 6; run++) {
    const start = performance.now();
    const engine = new FixpointEngine(program, { substitutionStorage: storage, provenance: "none" });
    engine.evaluate();
    resultCount = engine.query("joined(0,Z)").length;
    const elapsed = performance.now() - start;
    if (run > 0) samples.push(elapsed);
  }
  samples.sort((a,b) => a-b);
  console.log(JSON.stringify({ substitutionStorage: storage, count, resultCount, medianMs: samples[Math.floor(samples.length/2)], samplesMs: samples }));
}
