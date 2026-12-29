const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { loadModule } = require(path.resolve(__dirname, '../../../web_extension/test/module-loader.cjs'));
const root = process.env.AYNAYN_WEB_EXTENSION || path.resolve(__dirname, '../../../web_extension');
const dataRoot = process.env.AYNAYN_SHAMS_DIR || path.resolve(__dirname, '../../../research/levanti');
const split = JSON.parse(fs.readFileSync(path.join(dataRoot, 'shams-urban-split.json'), 'utf8'));
const rows = fs.readFileSync(path.join(dataRoot, 'shams-urban-eval.jsonl'), 'utf8').trim().split(/\r?\n/u)
  .map(JSON.parse).filter(row => split.holdout.includes(row.seg_id));
const relationStorage = process.argv[2] || 'rows';
const substitutionStorage = process.argv[3] || 'map';
const resolverPath = path.join(root, 'src/lex/urban-palestinian-reading.js');
const latinPath = path.join(root, 'src/lex/lat/latin.js');
const sandbox = () => ({ console: { log() {}, warn() {}, error() {} }, TextEncoder, TextDecoder, URL, URLSearchParams, setTimeout, clearTimeout });
(async () => {
  const resolver = await loadModule(resolverPath, sandbox());
  const latin = await loadModule(latinPath, sandbox(), { [resolverPath]: resolver.namespace });
  const stats = { words: 0, facts: 0, tokens: 0, analyses: 0, iterations: 0, ruleVariants: 0, candidateFactsExamined: 0, newFactsOrProofs: 0 };
  const start = process.hrtime.bigint();
  const outputs = rows.map(row => latin.namespace.transliterateForTarget(row.vocalized_transcript, '', 'latin', {
    arabicReadingProfile: 'urbanPalestinian', smartLatin: true, suppressComments: true,
    replaceShadda: true, omitSilentArticleLetters: true, restoreArabicSourceHarakat: false,
    arabicTashkeelMode: 'statistical', datalogRelationStorage: relationStorage,
    datalogSubstitutionStorage: substitutionStorage,
    datalogOnStats: value => {
      stats.words++;
      for (const key of ['factCount','tokenCount','analysisCount','iterations','ruleVariants','candidateFactsExamined','newFactsOrProofs']) {
        const target = ({factCount:'facts',tokenCount:'tokens',analysisCount:'analyses'})[key] || key;
        stats[target] += value[key] || 0;
      }
    }
  }));
  console.log(JSON.stringify({ relationStorage, substitutionStorage, rows: rows.length,
    elapsedMs: Number(process.hrtime.bigint() - start) / 1e6,
    outputSha256: crypto.createHash('sha256').update(JSON.stringify(outputs)).digest('hex'), stats }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
