import type { ArithmeticExpression, Clause, Goal, Predicate, Program, Term } from "./ast.js";
import { parse } from "./parser.js";
import { evaluateArithmetic, isGround, reify, unify, type QueryResult, type Substitution } from "./interpreter.js";

export interface FixpointOptions {
  readonly maxIterations?: number;
  readonly maxFacts?: number;
  readonly foreignFunctions?: ReadonlyMap<string, (...args: unknown[]) => unknown>;
}
function key(predicate:Predicate):string{return `${predicate.name}/${predicate.args.length}`;}
function termKey(term:Term):string{return JSON.stringify(term);}
function collectVariables(goal:Goal, output:Set<string>):void {
  const visit=(t:Term):void=>{
    if(t.kind==="variable" && t.name!=="_")output.add(t.name);
    else if(t.kind==="compound")t.args.forEach(visit);
    else if(t.kind==="list"){t.items.forEach(visit);if(t.tail)visit(t.tail);}
  };
  if(goal.kind==="call")goal.predicate.args.forEach(visit);
  else if(goal.kind==="not")collectVariables(goal.goal,output);
  else if(goal.kind==="unify" || goal.kind==="compare"){visit(goal.left);visit(goal.right);}
  else {
    visit(goal.target);
    const walk=(e:ArithmeticExpression):void=>{if(e.kind==="variable")output.add(e.name);else if(e.kind==="binary"){walk(e.left);walk(e.right);}else if(e.kind==="unary")walk(e.operand);else if(e.kind==="call")e.args.forEach(visit);};
    walk(goal.expression);
  }
}
function dependencies(program:Program):{from:string;to:string;negative:boolean}[]{
  const result:{from:string;to:string;negative:boolean}[]=[];
  const visit=(from:string,goal:Goal,negative:boolean):void=>{
    if(goal.kind==="call")result.push({from,to:key(goal.predicate),negative});
    else if(goal.kind==="not")visit(from,goal.goal,true);
  };
  for(const clause of program.clauses)for(const goal of clause.body)visit(key(clause.head),goal,false);
  return result;
}
function computeStrata(program:Program):Map<string,number>{
  const edges=dependencies(program), strata=new Map<string,number>();
  for(const clause of program.clauses)strata.set(key(clause.head),0);
  for(const edge of edges){if(!strata.has(edge.from))strata.set(edge.from,0);if(!strata.has(edge.to))strata.set(edge.to,0);}
  let changed=false;
  for(let pass=0;pass<=strata.size;pass++){
    changed=false;
    for(const edge of edges){
      const required=(strata.get(edge.to)??0)+(edge.negative?1:0);
      if((strata.get(edge.from)??0)<required){strata.set(edge.from,required);changed=true;}
    }
    if(!changed)return strata;
  }
  throw new Error("Program is not stratifiable: negative dependency cycle detected");
}
function numeric(term:Term,s:Substitution):number{
  const value=reify(term,s);if(value.kind!=="number")throw new Error("Expected a numeric comparison operand");return value.value;
}
function termIsGround(term:Term,s:Substitution):boolean{return isGround(term,s);}
export class FixpointEngine {
  private readonly relations=new Map<string,Map<string,readonly Term[]>>();
  private readonly strata:Map<string,number>;
  private readonly maxIterations:number;
  private readonly maxFacts:number;
  private readonly foreignFunctions:ReadonlyMap<string,(...args:unknown[])=>unknown>;
  private readonly rules:readonly Clause[];
  constructor(private readonly program:Program,options:FixpointOptions={}){
    this.maxIterations=options.maxIterations??1000;this.maxFacts=options.maxFacts??100000;
    this.foreignFunctions=options.foreignFunctions??new Map();this.strata=computeStrata(program);
    this.rules=program.clauses.filter((x)=>x.body.length>0);
    for(const clause of program.clauses)if(clause.body.length===0)this.addFact(clause.head.args.map((x)=>x),key(clause.head));
  }
  evaluate():ReadonlyMap<string,readonly (readonly Term[])[]>{
    const maxStratum=Math.max(0,...this.strata.values());
    for(let stratum=0;stratum<=maxStratum;stratum++){
      let changed=true,iteration=0;
      while(changed){
        if(++iteration>this.maxIterations)throw new Error(`Fixpoint iteration limit exceeded in stratum ${stratum}`);
        changed=false;
        for(const rule of this.rules){
          if((this.strata.get(key(rule.head))??0)!==stratum)continue;
          for(const substitution of this.solveGoals(rule.body,new Map(),0)){
            const tuple=rule.head.args.map((x)=>reify(x,substitution));
            if(tuple.some((x)=>!termIsGround(x,new Map())))throw new Error(`Rule ${key(rule.head)} produced a non-ground head tuple`);
            if(this.addFact(tuple,key(rule.head)))changed=true;
          }
        }
      }
    }
    return new Map([...this.relations].map(([k,rows])=>[k,[...rows.values()]]));
  }
  query(goalSource:string):QueryResult[]{
    this.evaluate();
    const query=parse(`query_result :- ${goalSource}.`).clauses[0]!.body;
    const variables=new Set<string>();for(const goal of query)collectVariables(goal,variables);
    const results:QueryResult[]=[],seen=new Set<string>();
    for(const substitution of this.solveGoals(query,new Map(),0)){
      const bindings:Record<string,Term>={};
      for(const name of variables){const value=reify({kind:"variable",name},substitution);if(value.kind!=="variable"||value.name!==name)bindings[name]=value;}
      const resultKey=JSON.stringify(bindings);if(!seen.has(resultKey)){seen.add(resultKey);results.push({bindings});}
    }
    return results;
  }
  private addFact(tuple:readonly Term[],predicateKey?:string):boolean{
    if(tuple.some((term)=>!isGround(term,new Map())))throw new Error("Facts and derived relation tuples must be ground");
    const k=predicateKey??"";
    const rows=this.relations.get(k)??new Map<string,readonly Term[]>();
    const id=JSON.stringify(tuple);if(rows.has(id))return false;
    let total=0;for(const relation of this.relations.values())total+=relation.size;
    if(total>=this.maxFacts)throw new Error("Maximum derived fact count exceeded");
    rows.set(id,tuple);this.relations.set(k,rows);return true;
  }
  private *solveGoals(goals:readonly Goal[],substitution:Substitution,depth:number):Iterable<Substitution>{
    if(depth>512)throw new Error("Maximum query goal depth exceeded");
    if(!goals.length){yield substitution;return;}
    const [goal,...rest]=goals;if(!goal)return;
    if(goal.kind==="unify"){const next=unify(goal.left,goal.right,substitution);if(next)yield* this.solveGoals(rest,next,depth);return;}
    if(goal.kind==="is"){const value=evaluateArithmetic(goal.expression,substitution,this.foreignFunctions);const next=unify(goal.target,{kind:"number",value},substitution);if(next)yield* this.solveGoals(rest,next,depth);return;}
    if(goal.kind==="compare"){
      const a=reify(goal.left,substitution),b=reify(goal.right,substitution);
      if(goal.operator==="="){const next=unify(a,b,substitution);if(next)yield* this.solveGoals(rest,next,depth);return;}
      if(goal.operator==="\\="){if(!unify(a,b,substitution))yield* this.solveGoals(rest,substitution,depth);return;}
      if(!termIsGround(a,substitution)||!termIsGround(b,substitution))throw new Error("Comparison operands must be ground");
      const x=numeric(a,substitution),y=numeric(b,substitution);
      const ok=goal.operator==="<"?x<y:goal.operator==="=<"?x<=y:goal.operator===">"?x>y:x>=y;
      if(ok)yield* this.solveGoals(rest,substitution,depth);return;
    }
    if(goal.kind==="not"){
      const vars=new Set<string>();collectVariables(goal.goal,vars);
      for(const name of vars)if(!termIsGround({kind:"variable",name},substitution))throw new Error("Negation requires all variables to be ground");
      const found=this.solveGoals([goal.goal],new Map(substitution),depth+1)[Symbol.iterator]().next();
      if(found.done)yield* this.solveGoals(rest,substitution,depth);return;
    }
    const predicate=goal.predicate,k=key(predicate);
    if(k==="true/0"){yield* this.solveGoals(rest,substitution,depth);return;}
    if(k==="fail/0")return;
    if(k==="member/2"){
      const list=reify(predicate.args[1]!,substitution);if(list.kind!=="list")throw new Error("member/2 expects a list");
      for(const item of list.items){const next=unify(predicate.args[0]!,item,substitution);if(next)yield* this.solveGoals(rest,next,depth);}return;
    }
    for(const tuple of this.relations.get(k)?.values()??[]){
      let next:Substitution|null=new Map(substitution);
      for(let i=0;i<predicate.args.length&&next;i++)next=unify(predicate.args[i]!,tuple[i]!,next);
      if(next)yield* this.solveGoals(rest,next,depth);
    }
  }
}
export function evaluateFixpoint(programSource:string,options?:FixpointOptions):FixpointEngine{
  return new FixpointEngine(parse(programSource),options);
}
