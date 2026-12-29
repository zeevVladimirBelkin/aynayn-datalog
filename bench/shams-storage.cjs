const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { loadModule } = require(path.resolve(__dirname, '../../../web_extension/test/module-loader.cjs'));
const root = process.env.AYNAYN_WEB_EXTENSION || path.resolve(__dirname, '../../../web_extension');
const dataRoot = process.env.AYNAYN_SHAMS_DIR || path.resolve(__dirname, '../../../research/levanti');
const split = JSON.parse(fs.readFileSync(path.join(dataRoot, 'shams-urban-split.json'), 'utf8'));
const rows = fs.readFileSync(path.join(dataRoot, 'shams-urban-eval.jsonl'), 'utf8')
  .trim().split(/\r?\n/u).map(JSON.parse).filter(row => split.holdout.includes(row.seg_id));
const resolverPath = path.join(root, 'src/lex/urban-palestinian-reading.js');
const latinPath = path.join(root, 'src/lex/lat/latin.js');
const sandbox = () => ({ console: { log() {}, warn() {}, error() {} }, TextEncoder, TextDecoder, URL, URLSearchParams, setTimeout, clearTimeout });
const hash = values => crypto.createHash('sha256').update(JSON.stringify(values)).digest('hex');
const median = values => values.slice().sort((a,b) => a-b)[Math.floor(values.length/2)];
(async () => {
  const resolver = await loadModule(resolverPath, sandbox());
  const latin = await loadModule(latinPath, sandbox(), { [resolverPath]: resolver.namespace });
  const configs = [
    ['rows','map'], ['columnar','map'], ['rows','packed'], ['columnar','packed']
  ];
  const report = {
    dataset: 'SHAMS Palestinian/Urban speaker-unverified holdout',
    grouping: split.grouping,
    rows: rows.length,
    inputs: ['vocalized_transcript'],
    warmupPasses: 1,
    measuredPasses: 2,
    runtime: process.version,
    machine: process.env.COMPUTERNAME || 'unknown',
    gcExposed: typeof global.gc === 'function',
    results: []
  };
  let referenceHash;
  for (const [relationStorage, substitutionStorage] of configs) {
    const times = [], heapDeltas = [], rssDeltas = [];
    let outputHash, stats = { words: 0, facts: 0, tokens: 0, analyses: 0, iterations: 0, ruleVariants: 0, candidateFactsExamined: 0, newFactsOrProofs: 0 };
    for (let pass = 0; pass < 3; pass++) {
      if (global.gc) global.gc();
      const heapBefore = process.memoryUsage().heapUsed, rssBefore = process.memoryUsage().rss;
      const start = process.hrtime.bigint();
      const outputs = rows.map(row => latin.namespace.transliterateForTarget(row.vocalized_transcript, '', 'latin', {
        arabicReadingProfile: 'urbanPalestinian', smartLatin: true,
        suppressComments: true, replaceShadda: true, omitSilentArticleLetters: true,
        restoreArabicSourceHarakat: false, arabicTashkeelMode: 'statistical',
        datalogRelationStorage: relationStorage,
        datalogSubstitutionStorage: substitutionStorage,
        datalogOnStats: value => {
          stats.words++;
          for (const key of ['factCount','tokenCount','analysisCount','iterations','ruleVariants','candidateFactsExamined','newFactsOrProofs']) {
            const target = ({factCount:'facts',tokenCount:'tokens',analysisCount:'analyses'})[key] || key;
            stats[target] += value[key] || 0;
          }
        }
      }));
      const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
      if (pass === 0) {
        outputHash = hash(outputs);
        if (referenceHash === undefined) referenceHash = outputHash;
        else if (outputHash !== referenceHash) throw new Error(`Output parity failed for ${relationStorage}/${substitutionStorage}`);
      }
      if (pass > 0) {
        times.push(elapsedMs);
        const heapBeforeGc = (process.memoryUsage().heapUsed - heapBefore) / 1024 / 1024;
        const rssBeforeGc = (process.memoryUsage().rss - rssBefore) / 1024 / 1024;
        if (global.gc) global.gc();
        heapDeltas.push({ beforeGc: heapBeforeGc, afterGc: (process.memoryUsage().heapUsed - heapBefore) / 1024 / 1024 });
        rssDeltas.push({ beforeGc: rssBeforeGc, afterGc: (process.memoryUsage().rss - rssBefore) / 1024 / 1024 });
      }
    }
    report.results.push({
      relationStorage, substitutionStorage,
      outputSha256: outputHash,
      medianElapsedMs: median(times), minElapsedMs: Math.min(...times), maxElapsedMs: Math.max(...times),
      medianHeapDeltaMiB: {
        beforeGc: median(heapDeltas.map(value => value.beforeGc)),
        afterGc: median(heapDeltas.map(value => value.afterGc))
      },
      medianRssDeltaMiB: {
        beforeGc: median(rssDeltas.map(value => value.beforeGc)),
        afterGc: median(rssDeltas.map(value => value.afterGc))
      },
      totalStatsPerPass: Object.fromEntries(Object.entries(stats).map(([key,value]) => [key, value / 3]))
    });
  }
  console.log(JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(dataRoot, 'shams-datalog-storage-benchmark.json'), JSON.stringify(report, null, 2) + '\n');
})().catch(error => { console.error(error); process.exitCode = 1; });
