/*
SPDX-License-Identifier: CPAL-1.0

The contents of this file are subject to the Common Public Attribution
License Version 1.0 (the “License”); you may not use this file except in
compliance with the License. You may obtain a copy of the License at
https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla
Public License Version 1.1 but Sections 14 and 15 have been added to cover
use of software over a computer network and provide for limited attribution
for the Original Developer.
In addition, Exhibit A has been modified to be consistent with Exhibit B.

Software distributed under the License is distributed on an “AS IS” basis,
WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for
the specific language governing rights and limitations under the License.

The Original Code is AynAyn Lookup.
The Initial Developer of the Original Code is Zeev Belkin. All portions of
the code written by Zeev Belkin are Copyright (c) 2009, 2010, 2011, 2026
Zeev Belkin. All Rights Reserved.
*/
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {performance} from 'node:perf_hooks';
import {parse, referenceField, referenceFields} from '../../dist/index.js';
import {deriveUrbanPalestinianActionsNative} from './adapter.js';
const repo = path.resolve(import.meta.dirname, '../..');
const ext = path.resolve(process.env.AYNAYN_WEB_EXTENSION || path.join(repo, '../../web_extension'));
const root = path.join(repo,'examples/urban-palestinian');
const facts = fs.readdirSync(path.join(root,'facts')).filter(n=>n.endsWith('.json')).sort().map(n=>Object.entries(JSON.parse(fs.readFileSync(path.join(root,'facts',n),'utf8'))).flatMap(([p,rows])=>rows.map(row=>p+'('+ (Array.isArray(row)?row:[row]).map(v=>JSON.stringify(v)).join(',')+').')).join('\n')).join('\n');
const program = parse(facts+'\n'+fs.readFileSync(path.join(root,'urban-palestinian.pl'),'utf8'));
const foreignPredicates = new Map([['ref_field/3',referenceField],['ref_fields/3',referenceFields]]);
const foreignPredicateModes = new Map([['ref_field/3',['in','out','out']],['ref_fields/3',['in','in','out']]]);
const production = await import(pathToFileURL(path.join(ext,'src/lex/palestinian/urban-palestinian-datalog.js')));
const confidence = await import(pathToFileURL(path.join(ext,'src/lex/tashkeel/confidence.js')));
const old = production.deriveUrbanPalestinianActions;
let collectMemoStats=false;
const memoStats={hits:0,misses:0,rows:0};
const runNative = (s, provenance, memoizePurePredicates = true, adapter = deriveUrbanPalestinianActionsNative) => adapter({
  ...s, program, foreignPredicates, foreignPredicateModes, provenance, memoizePurePredicates,
  markConfidenceThreshold: confidence.markConfidenceThreshold,
  onStats: stats => { if(collectMemoStats&&adapter===deriveUrbanPalestinianActionsNative){memoStats.hits+=stats.memoizationHits;memoStats.misses+=stats.memoizationMisses;memoStats.rows+=stats.memoizedPredicateRows;} }
});
const native = s => runNative(s, 'full');
const nativeUncached = s => runNative(s, 'full', false);
const tuples = s => runNative(s, 'none');
// Optional separately built checkouts, compared in the same process.
// Example: BENCHMARK_BASELINES='{"before":"C:/temp/datalog-before"}'
const baselineRunners=[];
for(const [name,checkout] of Object.entries(JSON.parse(process.env.BENCHMARK_BASELINES||'{}'))){
  const {deriveUrbanPalestinianActionsNative:adapter}=await import(pathToFileURL(path.resolve(checkout,'examples/urban-palestinian/adapter.js')));
  for(const mode of ['full','none'])baselineRunners.push([name+'_'+mode,s=>runNative(s,mode,true,adapter)]);
}
const req = createRequire(path.join(ext,'test/urban-palestinian-reading.cjs'));
const loader = req('./module-loader.cjs');
const load = loader.loadModule;
const inputs = [];
let count=0, differences=0, orderDifferences=0;
const canonical = x=>JSON.stringify(x,(_,v)=>Array.isArray(v)?Array.from(v).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))):v);
loader.loadModule = (entry,sandbox={},overrides={})=>{
  const rel = path.relative(ext,entry).replaceAll('\\','/');
  const prefix = rel.startsWith('src/')?'src':rel.startsWith('dist/chrome/')?'dist/chrome':'dist/firefox';
  if (prefix !== 'src') return load(entry, sandbox, overrides);
  const adapter = path.join(ext,prefix,'lex/palestinian/urban-palestinian-datalog.js');
  return load(entry,sandbox,{...overrides,[adapter]:{deriveUrbanPalestinianActions(s){
    const a=old(s), b=native(s), c=tuples(s);count++;
    for (const [mode, result] of [['full',b],['none',c],...baselineRunners.map(([name,fn])=>[name,fn(s)])]) {
      if(canonical(a)!==canonical(result)){
        if(differences++<10) console.log('DIFF',mode,s.word,JSON.stringify(a),JSON.stringify(result));
      } else if(JSON.stringify(a)!==JSON.stringify(result))orderDifferences++;
    }
    // clone mutable containers, retain CharacterAttributes (read-only during conversion)
    inputs.push({...s,characters:Array.from(s.characters),indices:Array.from(s.indices),letters:Array.from(s.letters),readings:new Map(s.readings)});
    return process.env.NATIVE_REGRESSION==='full'?b:c;
  }}});
};
process.chdir(ext);
const filename=path.join(ext,'test/urban-palestinian-reading.cjs');
const Module=req('node:module');
const m=new Module(filename);m.filename=filename;m.paths=Module._nodeModulePaths(path.dirname(filename));
m._compile(fs.readFileSync(filename,'utf8').replace('(async () => {','module.exports = (async () => {'),filename);
await m.exports;
console.log('Comparisons',count,'action differences',differences,'order differences',orderDifferences);
const work=inputs.filter((_,i)=>i%3===0);
const round=(fn)=>{const t=performance.now();for(const s of work)fn(s);return performance.now()-t};
const stats=()=>{
  const runners=[['production',old],['native_full',native],['native_full_uncached',nativeUncached],['native_none',tuples],...baselineRunners];
  const times=Object.fromEntries(runners.map(([name])=>[name,[]]));
  collectMemoStats=true;
  for(const [,fn] of runners)round(fn);
  for(let i=0;i<9;i++){
    for(let j=0;j<runners.length;j++){
      const [name,fn]=runners[(i+j)%runners.length];
      times[name].push(round(fn));
    }
  }
  const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
  collectMemoStats=false;
  console.log(JSON.stringify({inputs:work.length,rounds:times,medians:Object.fromEntries(Object.entries(times).map(([name,values])=>[name,median(values)])),purePredicateMemoization:memoStats}));
};
if(process.env.PROFILE_NATIVE==='1'){
 const {Session}=await import('node:inspector');
 const mode=process.env.PROFILE_NATIVE_MODE==='none'?'none':'full';
 const runners=[['native_'+mode,mode==='none'?tuples:native],...baselineRunners.filter(([name])=>name.endsWith('_'+mode))];
 for(const [variant,profileRunner] of runners){
   const session=new Session();session.connect();
   const post=(method,args={})=>new Promise((resolve,reject)=>session.post(method,args,(e,v)=>e?reject(e):resolve(v)));
   round(profileRunner);await post('Profiler.enable');await post('Profiler.start');for(let i=0;i<5;i++)round(profileRunner);
   const {profile}=await post('Profiler.stop');session.disconnect();
   const samples=new Map();for(const id of profile.samples)samples.set(id,(samples.get(id)||0)+1);
   // Aggregate self samples across duplicated call-stack nodes.
   const byFunction=new Map();
   for(const n of profile.nodes){
     const file=n.callFrame.url.split('/').at(-1),line=n.callFrame.lineNumber+1,fn=n.callFrame.functionName;
     const id=JSON.stringify([file,line,fn]),entry=byFunction.get(id)||{fn,file,line,samples:0};
     entry.samples+=samples.get(n.id)||0;byFunction.set(id,entry);
   }
   const functions=[...byFunction.values()].sort((a,b)=>b.samples-a.samples);
   console.log(JSON.stringify({variant,totalSamples:profile.samples.length,hot:functions.slice(0,20),
     focus:functions.filter(f=>['solveProofGoals','estimateCall','matchesConstraints','snapshotCandidates','unifyPairs','unifyTuple'].includes(f.fn))}));
 }
}else stats();
if(differences || orderDifferences)process.exitCode=1;