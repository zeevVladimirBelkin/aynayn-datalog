import type { Goal, Predicate, Program, Term } from "./ast.js";
import { parse } from "./parser.js";
import { readForeignDeclarations, readForeignPredicateDeclarations, type ForeignArgumentMode, type ForeignFunctionDeclaration, type ForeignPredicateDeclaration } from "./ffi.js";
import { validateProgramTypes } from "./types.js";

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
function validateSafety(program:Program,foreignModes:ReadonlyMap<string,readonly ForeignArgumentMode[]> = new Map()):void {
  for(const clause of program.clauses){
    const bound=new Set<string>();
    for(const goal of clause.body){
      if(goal.kind==="call"){
        const modes=foreignModes.get(predicateKey(goal.predicate));
        if(modes){
          goal.predicate.args.forEach((arg,index)=>{
            const vars=new Set<string>();variables(arg,vars);
            const mode=modes[index]??"any";
            if(mode==="in"||mode==="inout"){
              for(const variable of vars)if(!bound.has(variable))throw new CompileError("Unsafe foreign predicate "+predicateKey(goal.predicate)+": input variable "+variable+" is not bound by a preceding positive goal");
            } else vars.forEach((variable)=>bound.add(variable));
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
  const program=parse(source);
  const foreignFunctions=readForeignDeclarations(program);
  const foreignPredicates=readForeignPredicateDeclarations(program);
  validateSafety(program,new Map(foreignPredicates.map((declaration)=>[declaration.name+"/"+declaration.argumentTypes.length,declaration.argumentModes])));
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
  lines.push(`import { unify as __unify } from ${JSON.stringify(options.runtimeModule??"@aynayn/datalog/runtime")};`);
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
  const bodyKernels:string[]=[];
  ir.clauses.forEach((clause,ruleIndex)=>clause.body.forEach((goal,goalIndex)=>{
    if(goal.kind!=="call")return;
    const projections=goal.predicate.args.map((term)=>"reifyTerm("+JSON.stringify(term)+", substitution)");
    bodyKernels.push("[programIR.clauses["+ruleIndex+"].body["+goalIndex+"], (substitution, reifyTerm) => ["+projections.join(",")+"]]");
  }));
  lines.push("const __bodyEvaluators = new Map(["+bodyKernels.join(",")+"]);");
  const matcherKernels:string[]=[];
  ir.clauses.forEach((clause,ruleIndex)=>clause.body.forEach((goal,goalIndex)=>{
    if(goal.kind!=="call"||["member/2","true/0","fail/0"].includes(predicateKey(goal.predicate))||ir.foreignPredicates.some((fn)=>fn.name+"/"+fn.argumentTypes.length===predicateKey(goal.predicate)))return;
    const matches=goal.predicate.args.map((_,index)=>"next = __unify(args["+index+"], tuple["+index+"], next); if(!next) return null;");
    matcherKernels.push("[programIR.clauses["+ruleIndex+"].body["+goalIndex+"], (args, tuple, substitution) => { let next = new Map(substitution); "+matches.join(" ")+" return next; }]");
  }));
  lines.push("const __bodyMatchers = new Map(["+matcherKernels.join(",")+"]);");
  const joinKernels:string[]=[];
  let joinSegmentIndex=0;
  const isJoinable=(goal:Goal):boolean=>goal.kind==="call"&&!["member/2","true/0","fail/0"].includes(predicateKey(goal.predicate))&&!ir.foreignPredicates.some((fn)=>fn.name+"/"+fn.argumentTypes.length===predicateKey(goal.predicate));
  ir.clauses.forEach((clause,ruleIndex)=>{
    let start=0;
    while(start<clause.body.length){
      if(!isJoinable(clause.body[start]!)){start++;continue;}
      let end=start+1;
      while(end<clause.body.length&&isJoinable(clause.body[end]!))end++;
      if(end-start>1){
        const id=joinSegmentIndex++;
        const refs=Array.from({length:end-start},(_,offset)=>"programIR.clauses["+ruleIndex+"].body["+(start+offset)+"]");
        joinKernels.push("const __joinSegment"+id+" = ["+refs.join(",")+"];");
        joinKernels.push("const __joinKernel"+id+" = (goals, estimate, isDelta) => { let best=0; let bestCost=estimate(goals[0]); let bestDelta=isDelta(goals[0]); for(let i=1;i<goals.length && __joinSegment"+id+".includes(goals[i]);i++){ const cost=estimate(goals[i]); const delta=isDelta(goals[i]); if(cost<bestCost || (cost===bestCost && delta && !bestDelta)){best=i;bestCost=cost;bestDelta=delta;} } return best; };");
        joinKernels.push("for (const goal of __joinSegment"+id+") __joinEvaluators.set(goal, __joinKernel"+id+");");
      }
      start=end;
    }
  });
  lines.push("const __joinEvaluators = new Map();");
  lines.push(joinKernels.join("\n"));
  lines.push("const __foreignRegistry = new Map(Object.entries(foreignFunctions));");
  lines.push("export function createEngine(options = {}) { return new __FixpointEngine(programIR, { ...options, foreignFunctions: __foreignRegistry, foreignPredicates: __foreignPredicateRegistry, foreignPredicateModes: __foreignPredicateModes, bodyEvaluators: __bodyEvaluators, bodyMatchers: __bodyMatchers, joinEvaluators: __joinEvaluators, headEvaluators: __headEvaluators }); }");
  lines.push("export function query(goal, options = {}) { return createEngine(options).query(goal); }");
  lines.push("export default Object.freeze({ programIR, foreignFunctions, foreignPredicates, createEngine, query });");
  return lines.join("\n")+"\n";
}
