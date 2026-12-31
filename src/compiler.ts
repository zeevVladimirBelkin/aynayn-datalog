import type { Goal, Predicate, Program, Term } from "./ast.js";
import { parse } from "./parser.js";
import { readForeignDeclarations, readForeignPredicateDeclarations, type ForeignArgumentMode, type ForeignFunctionDeclaration, type ForeignPredicateDeclaration } from "./ffi.js";
import { validateProgramTypes } from "./types.js";
import { lowerLanguageSyntax, readLanguageDeclarations, type PredicateMode } from "./language.js";

export interface ProgramIR {
  readonly irVersion: 1;
  readonly clauses: Program["clauses"];
  readonly directives: readonly Predicate[];
  readonly foreignFunctions: readonly ForeignFunctionDeclaration[];
  readonly foreignPredicates: readonly ForeignPredicateDeclaration[];
  readonly dependencies: readonly { readonly from: string; readonly to: string; readonly negative: boolean }[];
}
export interface CompileOptions { readonly foreignModules?: Readonly<Record<string,string>>; readonly runtimeModule?: string }
export class CompileError extends Error { constructor(message:string){super(message);this.name="CompileError";} }

function jsonTerm(value:unknown, file:string, predicate:string, atomStrings=false):Term {
  // Explicit one-key terms override the predicate-wide default string interpretation.
  if(value!==null&&typeof value==="object"&&!Array.isArray(value)){
    const entries=Object.entries(value);
    const [kind,termValue]=entries[0]??[];
    if(entries.length===1&&(kind==="atom"||kind==="string")&&typeof termValue==="string")
      return {kind,value:termValue};
    throw new CompileError("Invalid explicit JSON term for predicate "+predicate+" in "+file+": expected an object with exactly one atom or string key and a string value");
  }
  if(typeof value==="string")return {kind:atomStrings?"atom":"string",value};
  if(typeof value==="number"&&Number.isFinite(value))return {kind:"number",value};
  if(atomStrings)throw new CompileError("numbersOrAtoms for "+predicate+" in "+file+" accepts only finite numbers and strings or explicit atom/string terms");
  if(typeof value==="boolean")return {kind:"atom",value:String(value)};
  if(value===null)return {kind:"atom",value:"null"};
  if(Array.isArray(value))return {kind:"list",items:value.map((item)=>jsonTerm(item,file,predicate))};
  throw new CompileError("Unsupported JSON value for predicate "+predicate+" in "+file);
}
function jsonFacts(source:string,file:string):Program {
  let data:unknown;
  try { data=JSON.parse(source.replace(/^\uFEFF/,"")); }
  catch(error){throw new CompileError("Invalid JSON in "+file+": "+(error instanceof Error?error.message:String(error)));}
  if(!data||typeof data!=="object"||Array.isArray(data))throw new CompileError("JSON facts file "+file+" must contain an object keyed by predicate name");
  const clauses:Program["clauses"][number][]=[];
  for(const [name,entries] of Object.entries(data as Record<string,unknown>)){
    if(!/^[a-z][A-Za-z0-9_]*$/.test(name))throw new CompileError("Invalid predicate name "+JSON.stringify(name)+" in "+file);
    let values:unknown[];
    let atomStrings=false;
    if(Array.isArray(entries)) values=entries;
    else if(entries!==null&&typeof entries==="object"&&!Array.isArray(entries)){
      const declaration=entries as Record<string,unknown>;
      if(Object.keys(declaration).length!==1||!Object.hasOwn(declaration,"numbersOrAtoms")||!Array.isArray(declaration.numbersOrAtoms))
        throw new CompileError("JSON facts for "+name+" in "+file+" must be an array or an object containing only a numbersOrAtoms array");
      values=declaration.numbersOrAtoms;
      atomStrings=true;
    } else throw new CompileError("JSON facts for "+name+" in "+file+" must be an array or a numbersOrAtoms declaration");
    const marker=source.indexOf(JSON.stringify(name)), prefix=marker<0?"":source.slice(0,marker);
    const line=(prefix.match(/\n/g)?.length??0)+1, lastNewline=prefix.lastIndexOf("\n"), column=marker<0?1:marker-lastNewline;
    for(const entry of values){
      // A row is a multi-argument fact in either JSON declaration form.
      const convert=(value:unknown):Term=>jsonTerm(value,file,name,atomStrings);
      const args=Array.isArray(entry)?entry.map(convert):[convert(entry)];
      clauses.push({head:{name,args},body:[],source:{offset:Math.max(0,marker),line,column,file}});
    }
  }
  return {clauses,directives:[]};
}
/** Loads a source file and its compile-time consult dependencies into one AST. */
export async function loadProgramFile(entryFile:string):Promise<Program>{
  const {readFile,realpath}=await import("node:fs/promises");
  const {dirname,extname,resolve}=await import("node:path");
  const clauses:Program["clauses"][number][]=[], directives:Predicate[]=[];
  const loaded=new Set<string>(), active:string[]=[];
  const visit=async(requestedPath:string):Promise<void>=>{
    const file=await realpath(resolve(requestedPath));
    if(active.includes(file))throw new CompileError("Cyclic consult dependency: "+[...active,file].join(" -> "));
    if(loaded.has(file))return;
    const extension=extname(file).toLowerCase();
    if(extension!==".pl"&&extension!==".json")throw new CompileError("Unsupported consult file type "+(extension||"(no extension)")+": "+file);
    active.push(file);
    try{
      const source=await readFile(file,"utf8");
      if(extension===".json") clauses.push(...jsonFacts(source,file).clauses);
      else{
        const program=parse(source.replace(/^\uFEFF/,""),file);
        for(const directive of program.directives){
          if(directive.name!=="consult"){directives.push(directive);continue;}
          if(directive.args.length!==1)throw new CompileError("consult/1 expected in "+file);
          const target=directive.args[0]!;
          if(target.kind!=="string"&&target.kind!=="atom")throw new CompileError("consult/1 path must be a string or atom in "+file);
          await visit(resolve(dirname(file),target.value));
        }
        clauses.push(...program.clauses);
      }
      loaded.add(file);
    }finally{active.pop();}
  };
  await visit(entryFile);
  return {clauses,directives};
}

function variables(term:Term, output:Set<string>):void {
  if(term.kind==="variable" && term.name!=="_") output.add(term.name);
  else if(term.kind==="compound") term.args.forEach((x)=>variables(x,output));
  else if(term.kind==="list") {term.items.forEach((x)=>variables(x,output));if(term.tail)variables(term.tail,output);}
}
function goalVars(goal:Goal):Set<string> {
  const out=new Set<string>(), visit=(t:Term)=>variables(t,out);
  if(goal.kind==="call") goal.predicate.args.forEach(visit);
  else if(goal.kind==="not") for(const v of goalVars(goal.goal))out.add(v);
  else if(goal.kind==="unify" || goal.kind==="compare"){visit(goal.left);visit(goal.right);}
  else {visit(goal.target); const expr=(e:typeof goal.expression):void=>{if(e.kind==="variable")out.add(e.name);else if(e.kind==="binary"){expr(e.left);expr(e.right);}else if(e.kind==="unary")expr(e.operand);else if(e.kind==="call")e.args.forEach(visit);};expr(goal.expression);}
  return out;
}
function predicateKey(p:Predicate):string{return `${p.name}/${p.args.length}`;}
function validateSafety(program:Program,foreignModes:ReadonlyMap<string,readonly ForeignArgumentMode[]> = new Map(),localModes:ReadonlyMap<string,readonly PredicateMode[]> = new Map()):void {
  for(const clause of program.clauses){
    const bound=new Set<string>();
    for(const goal of clause.body){
      if(goal.kind==="call"){
        const id=predicateKey(goal.predicate),modes=foreignModes.get(id)??localModes.get(id);
        if(modes){
          if(modes.length!==goal.predicate.args.length)throw new CompileError("Predicate mode arity mismatch for "+id);
          goal.predicate.args.forEach((arg,index)=>{
            const vars=new Set<string>();variables(arg,vars);
            const mode=modes[index]??"any";
            if(mode==="in"||mode==="inout"){
              for(const variable of vars)if(!bound.has(variable))throw new CompileError("Unsafe predicate "+id+": input variable "+variable+" is not bound by a preceding positive goal");
            }
            if(mode==="out"||mode==="inout"||mode==="any")vars.forEach((variable)=>bound.add(variable));
          });
        } else goalVars(goal).forEach((v)=>bound.add(v));
        continue;
      }
      if(goal.kind==="unify"){
        const left=new Set<string>(),right=new Set<string>();variables(goal.left,left);variables(goal.right,right);
        const leftReady=[...left].every((v)=>bound.has(v)),rightReady=[...right].every((v)=>bound.has(v));
        if(leftReady)right.forEach((v)=>bound.add(v));
        if(rightReady)left.forEach((v)=>bound.add(v));
        continue;
      }
      if(goal.kind==="is"){
        const expressionVars=new Set<string>();
        const expr=(e:typeof goal.expression):void=>{if(e.kind==="variable")expressionVars.add(e.name);else if(e.kind==="binary"){expr(e.left);expr(e.right);}else if(e.kind==="unary")expr(e.operand);else if(e.kind==="call")e.args.forEach((t)=>variables(t,expressionVars));};
        expr(goal.expression);
        for(const v of expressionVars)if(!bound.has(v))throw new CompileError(`Unsafe is expression in ${predicateKey(clause.head)}: variable ${v} is not bound by a preceding positive goal`);
        const targetVars=new Set<string>();variables(goal.target,targetVars);targetVars.forEach((v)=>bound.add(v));
        continue;
      }
      const vars=goalVars(goal);
      for(const v of vars)if(!bound.has(v))throw new CompileError(`Unsafe ${goal.kind} in ${predicateKey(clause.head)}: variable ${v} is not bound by a preceding positive goal`);
    }
    const headVars=new Set<string>(); clause.head.args.forEach((x)=>variables(x,headVars));
    for(const v of headVars)if(!bound.has(v))throw new CompileError(`Unsafe rule head ${predicateKey(clause.head)}: variable ${v} is not bound in the body`);
  }
}
function dependencies(program:Program):ProgramIR["dependencies"] {
  const edges:{from:string;to:string;negative:boolean}[]=[];
  const visit=(head:string,goal:Goal,negative:boolean)=>{
    if(goal.kind==="call")edges.push({from:head,to:predicateKey(goal.predicate),negative});
    else if(goal.kind==="not")visit(head,goal.goal,true);
  };
  for(const clause of program.clauses)for(const goal of clause.body)visit(predicateKey(clause.head),goal,false);
  return edges;
}
function validateStratification(edges:ProgramIR["dependencies"]):void {
  const graph=new Map<string,string[]>();
  for(const edge of edges){const list=graph.get(edge.from)??[];list.push(edge.to);graph.set(edge.from,list);}
  for(const edge of edges.filter((x)=>x.negative)){
    const pending=[edge.to],seen=new Set<string>();
    while(pending.length){const node=pending.pop()!;if(node===edge.from)throw new CompileError(`Program is not stratifiable: negative dependency cycle through ${edge.from} and ${edge.to}`);if(seen.has(node))continue;seen.add(node);pending.push(...(graph.get(node)??[]));}
  }
}
export function compileToIR(source:string,options:CompileOptions={}):ProgramIR {
  const parsed=parse(source);
  if(parsed.directives.some((directive)=>directive.name==="consult"))throw new CompileError("consult/1 is a compile-time file directive; use compileFileToIR()");
  const language=readLanguageDeclarations(parsed),program=lowerLanguageSyntax(parsed);
  const foreignFunctions=readForeignDeclarations(program);
  const foreignPredicates=readForeignPredicateDeclarations(program);
  validateSafety(program,new Map(foreignPredicates.map((declaration)=>[declaration.name+"/"+declaration.argumentTypes.length,declaration.argumentModes])),language.modes);
  for(const declaration of foreignPredicates){
    const id=declaration.name+"/"+declaration.argumentTypes.length;
    if(program.clauses.some((clause)=>predicateKey(clause.head)===id))throw new CompileError("Foreign predicate conflicts with a local predicate: "+id);
  }
  validateProgramTypes(program,foreignFunctions,foreignPredicates);
  for(const fn of [...foreignFunctions,...foreignPredicates])if(!options.foreignModules?.[fn.module])throw new CompileError("Missing build configuration for foreign module "+fn.module);
  const deps=dependencies(program);validateStratification(deps);
  return {irVersion:1,clauses:program.clauses,directives:program.directives,foreignFunctions,foreignPredicates,dependencies:deps};
}
export async function compileFileToIR(entryFile:string,options:CompileOptions={}):Promise<ProgramIR> {
  const parsed=await loadProgramFile(entryFile);
  const language=readLanguageDeclarations(parsed),program=lowerLanguageSyntax(parsed);
  const foreignFunctions=readForeignDeclarations(program), foreignPredicates=readForeignPredicateDeclarations(program);
  validateSafety(program,new Map(foreignPredicates.map((d)=>[d.name+"/"+d.argumentTypes.length,d.argumentModes])),language.modes);
  for(const declaration of foreignPredicates){
    const id=declaration.name+"/"+declaration.argumentTypes.length;
    if(program.clauses.some((clause)=>predicateKey(clause.head)===id))throw new CompileError("Foreign predicate conflicts with a local predicate: "+id);
  }
  validateProgramTypes(program,foreignFunctions,foreignPredicates);
  for(const fn of [...foreignFunctions,...foreignPredicates])if(!options.foreignModules?.[fn.module])throw new CompileError("Missing build configuration for foreign module "+fn.module);
  const deps=dependencies(program);validateStratification(deps);
  return {irVersion:1,clauses:program.clauses,directives:program.directives,foreignFunctions,foreignPredicates,dependencies:deps};
}

export function emitJavaScriptModule(ir:ProgramIR,options:CompileOptions):string {
  const imports=new Map<string,string>();
  for(const fn of [...ir.foreignFunctions,...ir.foreignPredicates]){const specifier=options.foreignModules?.[fn.module];if(!specifier)throw new CompileError(`Missing build configuration for foreign module ${fn.module}`);imports.set(fn.module,specifier);}
  const lines:string[]=[];let index=0;const aliases=new Map<string,string>();
  lines.push(`import { FixpointEngine as __FixpointEngine } from ${JSON.stringify(options.runtimeModule??"@aynayn/datalog/runtime")};`);
  for(const [name,specifier] of imports){const alias=`__foreign${index++}`;aliases.set(name,alias);lines.push(`import * as ${alias} from ${JSON.stringify(specifier)};`);}
  lines.push(`export const programIR = Object.freeze(${JSON.stringify({irVersion:ir.irVersion,clauses:ir.clauses,directives:ir.directives,dependencies:ir.dependencies})});`);
  const bindings=ir.foreignFunctions.map((fn)=>`${JSON.stringify(`${fn.name}/${fn.argumentTypes.length}`)}: ${aliases.get(fn.module)}[${JSON.stringify(fn.exportName)}]`);
  lines.push(`export const foreignFunctions = Object.freeze({${bindings.join(",")}});`);
  const ruleKernels=ir.clauses.filter((clause)=>clause.body.length>0).map((clause,ruleIndex)=>{
    const projections=clause.head.args.map((term)=>{
      const names=new Set<string>();variables(term,names);
      return names.size?"reifyTerm("+JSON.stringify(term)+", substitution)":JSON.stringify(term);
    });
    return "["+ruleIndex+", (substitution, reifyTerm) => ["+projections.join(", ")+"]]";
  });
  lines.push("const __headEvaluators = new Map(["+ruleKernels.join(",")+" ]);");
  const predicateBindings=ir.foreignPredicates.map((fn)=>JSON.stringify(fn.name+"/"+fn.argumentTypes.length)+": "+aliases.get(fn.module)+"["+JSON.stringify(fn.exportName)+"]");
  lines.push("export const foreignPredicates = Object.freeze({"+predicateBindings.join(",")+"});");
  lines.push("const __foreignPredicateRegistry = new Map(Object.entries(foreignPredicates));");
  const modeBindings=ir.foreignPredicates.map((fn)=>JSON.stringify(fn.name+"/"+fn.argumentTypes.length)+": "+JSON.stringify(fn.argumentModes));
  lines.push("const __foreignPredicateModes = new Map(Object.entries({"+modeBindings.join(",")+"}));");
  lines.push("const __foreignRegistry = new Map(Object.entries(foreignFunctions));");
  lines.push("export function createEngine(options = {}) { return new __FixpointEngine(programIR, { ...options, foreignFunctions: __foreignRegistry, foreignPredicates: __foreignPredicateRegistry, foreignPredicateModes: __foreignPredicateModes, headEvaluators: __headEvaluators }); }");
  lines.push("export function query(goal, options = {}) { return createEngine(options).query(goal); }");
  lines.push("export default Object.freeze({ programIR, foreignFunctions, foreignPredicates, createEngine, query });");
  return lines.join("\n")+"\n";
}
