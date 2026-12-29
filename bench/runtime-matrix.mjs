import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { FixpointEngine } from "../dist/fixpoint.js";
import { parse } from "../dist/parser.js";

const count = Number(process.argv[2] ?? 20000);
const facts = [];
for (let i = 0; i < count; i++) {
  facts.push(`left(${i},${i + 1}).`);
  facts.push(`right(${i + 1},${i + 2}).`);
  facts.push(`tag(${i},group${i % 32}).`);
}
const source = `${facts.join("\n")}\njoined(X,Z) :- left(X,Y), right(Y,Z), tag(X,G).\n`;
const program = parse(source);
const median = values => values.slice().sort((a,b) => a-b)[Math.floor(values.length / 2)];
const report = { runtime: process.version, factPairs: count, warmups: 2, measuredRuns: 7, gcExposed: typeof global.gc === "function", results: [] };
let referenceHash;
for (const relationStorage of ["rows", "columnar"]) for (const substitutionStorage of ["map", "packed"]) {
  const elapsed = [], heapBeforeGc = [], heapAfterGc = [], rssBeforeGc = [], rssAfterGc = [];
  let resultCount = 0, resultHash;
  for (let run = 0; run < 9; run++) {
    if (global.gc) global.gc();
    const heapBefore = process.memoryUsage().heapUsed, rssBefore = process.memoryUsage().rss;
    const start = performance.now();
    const engine = new FixpointEngine(program, { relationStorage, substitutionStorage, provenance: "none" });
    engine.evaluate();
    const queryResults = engine.query("joined(0,Z)" );
    resultCount = queryResults.length;
    resultHash = createHash("sha256").update(JSON.stringify(queryResults)).digest("hex");
    if (referenceHash === undefined) referenceHash = resultHash;
    else if (resultHash !== referenceHash) throw new Error(`Output parity failed for ${relationStorage}/${substitutionStorage}`);
    const ms = performance.now() - start;
    if (run >= 2) {
      elapsed.push(ms);
      heapBeforeGc.push((process.memoryUsage().heapUsed - heapBefore) / 1048576);
      rssBeforeGc.push((process.memoryUsage().rss - rssBefore) / 1048576);
      if (global.gc) global.gc();
      heapAfterGc.push((process.memoryUsage().heapUsed - heapBefore) / 1048576);
      rssAfterGc.push((process.memoryUsage().rss - rssBefore) / 1048576);
    }
  }
  report.results.push({ relationStorage, substitutionStorage, resultCount, resultSha256: resultHash, medianMs: median(elapsed), minMs: Math.min(...elapsed), maxMs: Math.max(...elapsed), medianHeapDeltaMiB: { beforeGc: median(heapBeforeGc), afterGc: median(heapAfterGc) }, medianRssDeltaMiB: { beforeGc: median(rssBeforeGc), afterGc: median(rssAfterGc) } });
}
console.log(JSON.stringify(report, null, 2));
