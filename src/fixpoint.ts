import type { ArithmeticExpression, Clause, Goal, Predicate, Program, Term } from "./ast.js";
import { parse } from "./parser.js";
import { evaluateArithmetic, isGround, reify, unify, type QueryResult, type Substitution } from "./interpreter.js";
import { scoreCandidates, type CandidateEvidence, type CandidateScore } from "./weighted.js";

export interface WeightedQueryOptions {
  readonly candidates: string;
  readonly evidence: string;
  readonly prior?: string;
  readonly allowed?: string;
}
export interface WeightedCandidateResult extends CandidateScore {
  readonly term: Term;
}
export interface FactUpdate { readonly predicate: string; readonly args: readonly Term[] }
export interface FactUpdateResult { readonly inserted: number; readonly retracted: number; readonly recomputed: "incremental" | "full" }
export interface QueryProofResult extends QueryResult {
  readonly provenance: readonly string[];
}
export interface FixpointOptions {
  readonly maxIterations?: number;
  readonly maxFacts?: number;
  readonly maxProofsPerFact?: number;
  readonly foreignFunctions?: ReadonlyMap<string, (...args: unknown[]) => unknown>;
}
interface ProofState {
  readonly substitution: Substitution;
  readonly provenance: ReadonlySet<string>;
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
function atomOrString(term:Term,label:string):string{
  if(term.kind!=="atom"&&term.kind!=="string")throw new Error(label+" must be an atom or string");
  return term.value;
}
function numberTerm(term:Term,label:string):number{
  if(term.kind!=="number")throw new Error(label+" must be numeric");
  return term.value;
}
function boolTerm(term:Term,label:string):boolean{
  if(term.kind==="atom"&&term.value==="true")return true;
  if(term.kind==="atom"&&term.value==="false")return false;
  throw new Error(label+" must be true or false");
}
function provenanceTerm(term:Term):string[]{
  if(term.kind!=="list")throw new Error("Evidence provenance must be a list of atoms or strings");
  return term.items.map((item)=>atomOrString(item,"Provenance item"));
}
function mergeProvenance(a:ReadonlySet<string>,b:ReadonlySet<string>):Set<string>{
  return new Set([...a,...b]);
}
function groundedGoalIdentity(goal:Goal,s:Substitution):string{
  const term=(t:Term)=>reify(t,s);
  if(goal.kind==="call")return JSON.stringify({kind:"call",name:goal.predicate.name,args:goal.predicate.args.map(term)});
  if(goal.kind==="not")return "not:"+groundedGoalIdentity(goal.goal,s);
  if(goal.kind==="unify")return JSON.stringify({kind:"unify",left:term(goal.left),right:term(goal.right)});
  if(goal.kind==="compare")return JSON.stringify({kind:"compare",operator:goal.operator,left:term(goal.left),right:term(goal.right)});
  return JSON.stringify({kind:"is",target:term(goal.target),expression:goal.expression});
}
export class FixpointEngine {
  private readonly relations=new Map<string,Map<string,readonly Term[]>>();
  private readonly baseFacts=new Map<string,Map<string,readonly Term[]>>();
  private readonly proofs=new Map<string,Map<string,Map<string,readonly string[]>>>();
  private readonly indexes=new Map<string,Map<number,Map<string,Set<string>>>>();
  private readonly strata:Map<string,number>;
  private readonly maxIterations:number;
  private readonly maxFacts:number;
  private readonly maxProofsPerFact:number;
  private readonly foreignFunctions:ReadonlyMap<string,(...args:unknown[])=>unknown>;
  private readonly rules:readonly Clause[];
  constructor(private readonly program:Program,options:FixpointOptions={}){
    this.maxIterations=options.maxIterations??1000;this.maxFacts=options.maxFacts??100000;
    this.maxProofsPerFact=options.maxProofsPerFact??128;
    this.foreignFunctions=options.foreignFunctions??new Map();this.strata=computeStrata(program);
    this.rules=program.clauses.filter((x)=>x.body.length>0);
    for(const clause of program.clauses)if(clause.body.length===0){
      const tuple=clause.head.args.map((x)=>x), relation=key(clause.head);
      this.rememberBaseFact(relation,tuple);
      this.addFact(tuple,relation,["input:"+relation+":"+JSON.stringify(tuple)]);
    }
  }
  applyChanges(changes:{readonly insert?:readonly FactUpdate[];readonly delete?:readonly FactUpdate[]}):FactUpdateResult{
    for(const fact of [...(changes.insert??[]),...(changes.delete??[])]){
      if(!fact.predicate || fact.args.some((term)=>!isGround(term,new Map())))throw new Error("Fact updates require a predicate name and ground arguments");
    }
    let inserted=0,retracted=0;
    const deletions=changes.delete??[];
    for(const fact of deletions){
      const relation=fact.predicate+"/"+fact.args.length,id=JSON.stringify(fact.args);
      const rows=this.baseFacts.get(relation);
      if(rows?.delete(id)){retracted++;if(rows.size===0)this.baseFacts.delete(relation);}
    }
    if(retracted>0)this.rebuildFromBaseFacts();
    for(const fact of changes.insert??[]){
      const relation=fact.predicate+"/"+fact.args.length;
      if(fact.args.some((term)=>!isGround(term,new Map())))throw new Error("Inserted facts must be ground");
      const id=JSON.stringify(fact.args),rows=this.baseFacts.get(relation)??new Map<string,readonly Term[]>();
      if(rows.has(id))continue;
      rows.set(id,fact.args);this.baseFacts.set(relation,rows);
      if(this.addFact(fact.args,relation,["input:"+relation+":"+id]))inserted++;
    }
    this.evaluate();
    return {inserted,retracted,recomputed:retracted>0?"full":"incremental"};
  }
  private rememberBaseFact(relation:string,tuple:readonly Term[]):void{
    const rows=this.baseFacts.get(relation)??new Map<string,readonly Term[]>();
    rows.set(JSON.stringify(tuple),tuple);this.baseFacts.set(relation,rows);
  }
  private rebuildFromBaseFacts():void{
    this.relations.clear();this.proofs.clear();this.indexes.clear();
    for(const [relation,rows] of this.baseFacts){
      for(const [id,tuple] of rows)this.addFact(tuple,relation,["input:"+relation+":"+id]);
    }
  }  evaluate():ReadonlyMap<string,readonly (readonly Term[])[]>{
    const maxStratum=Math.max(0,...this.strata.values());
    for(let stratum=0;stratum<=maxStratum;stratum++){
      let changed=true,iteration=0;
      while(changed){
        if(++iteration>this.maxIterations)throw new Error(`Fixpoint iteration limit exceeded in stratum ${stratum}`);
        changed=false;
        for(const rule of this.rules){
          if((this.strata.get(key(rule.head))??0)!==stratum)continue;
          for(const proof of this.solveProofGoals(rule.body,{substitution:new Map(),provenance:new Set()},0)){
            const tuple=rule.head.args.map((x)=>reify(x,proof.substitution));
            if(tuple.some((x)=>!isGround(x,new Map())))throw new Error(`Rule ${key(rule.head)} produced a non-ground head tuple`);
            if(this.addFact(tuple,key(rule.head),[...proof.provenance]))changed=true;
          }
        }
      }
    }
    return new Map([...this.relations].map(([k,rows])=>[k,[...rows.values()]]));
  }
  query(goalSource:string):QueryResult[]{
    const results=this.queryWithProvenance(goalSource),seen=new Set<string>(),unique:QueryResult[]=[];
    for(const result of results){const id=JSON.stringify(result.bindings);if(!seen.has(id)){seen.add(id);unique.push({bindings:result.bindings});}}
    return unique;
  }
  queryWithProvenance(goalSource:string):QueryProofResult[]{
    this.evaluate();
    const goals=parse(`query_result :- ${goalSource}.`).clauses[0]!.body;
    const variables=new Set<string>();for(const goal of goals)collectVariables(goal,variables);
    const results:QueryProofResult[]=[],seen=new Set<string>();
    for(const proof of this.solveProofGoals(goals,{substitution:new Map(),provenance:new Set()},0)){
      const bindings:Record<string,Term>={};
      for(const name of variables){const value=reify({kind:"variable",name},proof.substitution);if(value.kind!=="variable"||value.name!==name)bindings[name]=value;}
      const provenance=[...proof.provenance].sort();
      const id=JSON.stringify({bindings,provenance});if(!seen.has(id)){seen.add(id);results.push({bindings,provenance});}
    }
    return results;
  }
  rankCandidates(options:WeightedQueryOptions):WeightedCandidateResult[]{
    this.evaluate();
    const candidates=this.relations.get(options.candidates),evidenceRows=this.relations.get(options.evidence);
    if(!candidates)throw new Error("Candidate relation "+options.candidates+" was not found");
    if(!evidenceRows)throw new Error("Evidence relation "+options.evidence+" was not found");
    const candidateTerms=new Map<string,Term>();
    for(const tuple of candidates.values()){
      if(tuple.length!==1)throw new Error("Candidate relation "+options.candidates+" must have arity 1");
      candidateTerms.set(termKey(tuple[0]!),tuple[0]!);
    }
    const evidenceByCandidate=new Map<string,CandidateEvidence["evidence"][number][]>();
    for(const [tupleId,tuple] of evidenceRows){
      if(tuple.length!==7)throw new Error("Evidence relation "+options.evidence+" must have arity 7: candidate, id, feature, weight, value, reliability, provenance");
      const candidateId=termKey(tuple[0]!);
      if(!candidateTerms.has(candidateId))throw new Error("Evidence references unknown candidate "+candidateId);
      const explicit=provenanceTerm(tuple[6]!);
      const derivations=this.proofs.get(options.evidence)?.get(tupleId);
      const supports=derivations?.size?[...derivations.values()]:[[]];
      const list=evidenceByCandidate.get(candidateId)??[];
      for(const support of supports){
        const provenance=[...new Set([...explicit,...support])];
        const baseId=atomOrString(tuple[1]!,"Evidence ID");
        const proofSuffix=support.length?":"+support.slice().sort().join("|"):"";
        list.push({
          id:baseId+proofSuffix,
          feature:atomOrString(tuple[2]!,"Evidence feature"),
          weight:numberTerm(tuple[3]!,"Evidence weight"),
          value:numberTerm(tuple[4]!,"Evidence value"),
          reliability:numberTerm(tuple[5]!,"Evidence reliability"),
          provenance
        });
      }
      evidenceByCandidate.set(candidateId,list);
    }
    const priors=new Map<string,number>();
    if(options.prior)for(const tuple of this.relations.get(options.prior)?.values()??[]){
      if(tuple.length!==2)throw new Error("Prior relation "+options.prior+" must have arity 2");
      const id=termKey(tuple[0]!);if(!candidateTerms.has(id))throw new Error("Prior references unknown candidate "+id);
      if(priors.has(id))throw new Error("Multiple priors supplied for candidate "+id);
      priors.set(id,numberTerm(tuple[1]!,"Candidate prior"));
    }
    const allowed=new Map<string,boolean>();
    if(options.allowed)for(const tuple of this.relations.get(options.allowed)?.values()??[]){
      if(tuple.length!==2)throw new Error("Allowed relation "+options.allowed+" must have arity 2");
      const id=termKey(tuple[0]!);if(!candidateTerms.has(id))throw new Error("Constraint references unknown candidate "+id);
      allowed.set(id,boolTerm(tuple[1]!,"Candidate constraint"));
    }
    const inputs:CandidateEvidence[]=[...candidateTerms].map(([id])=>({
      candidate:id,...(priors.has(id)?{prior:priors.get(id)!}:{}),
      ...(allowed.has(id)?{allowed:allowed.get(id)!}:{}),evidence:evidenceByCandidate.get(id)??[]
    }));
    return scoreCandidates(inputs).map((score)=>({...score,term:candidateTerms.get(score.candidate)!}));
  }
  private addFact(tuple:readonly Term[],predicateKey:string,provenance:readonly string[]):boolean{
    if(tuple.some((term)=>!isGround(term,new Map())))throw new Error("Facts and derived relation tuples must be ground");
    const id=JSON.stringify(tuple);
    const rows=this.relations.get(predicateKey)??new Map<string,readonly Term[]>();
    const tupleAdded=!rows.has(id);
    if(tupleAdded){
      let total=0;for(const relation of this.relations.values())total+=relation.size;
      if(total>=this.maxFacts)throw new Error("Maximum derived fact count exceeded");
      rows.set(id,tuple);this.relations.set(predicateKey,rows);
      const relationIndexes=this.indexes.get(predicateKey)??new Map<number,Map<string,Set<string>>>();
      tuple.forEach((term,position)=>{
        const positionIndex=relationIndexes.get(position)??new Map<string,Set<string>>();
        const valueKey=termKey(term),ids=positionIndex.get(valueKey)??new Set<string>();
        ids.add(id);positionIndex.set(valueKey,ids);relationIndexes.set(position,positionIndex);
      });
      this.indexes.set(predicateKey,relationIndexes);
    }
    const relationProofs=this.proofs.get(predicateKey)??new Map<string,Map<string,readonly string[]>>();
    const factProofs=relationProofs.get(id)??new Map<string,readonly string[]>();
    const normalized=[...new Set(provenance)].sort(),proofId=JSON.stringify(normalized);
    if(factProofs.has(proofId))return tupleAdded;
    if(factProofs.size>=this.maxProofsPerFact)throw new Error("Maximum proof count per fact exceeded for "+predicateKey);
    factProofs.set(proofId,normalized);relationProofs.set(id,factProofs);this.proofs.set(predicateKey,relationProofs);
    return true;
  }
  private estimateCall(predicate:Predicate,substitution:Substitution):number{
    const relation=this.relations.get(key(predicate));
    if(!relation)return 0;
    let smallest:number|undefined;
    const relationIndexes=this.indexes.get(key(predicate));
    predicate.args.forEach((arg,position)=>{
      const value=reify(arg,substitution);
      if(!isGround(value,new Map()))return;
      const ids=relationIndexes?.get(position)?.get(termKey(value));
      const size=ids?.size??0;
      if(smallest===undefined||size<smallest)smallest=size;
    });
    return smallest??relation.size;
  }
  private candidateTuples(predicateKey:string,args:readonly Term[],substitution:Substitution):readonly (readonly Term[])[]{
    const relation=this.relations.get(predicateKey);
    if(!relation)return [];
    const relationIndexes=this.indexes.get(predicateKey);
    let selected:Set<string>|undefined;
    args.forEach((arg,position)=>{
      const value=reify(arg,substitution);
      if(!isGround(value,new Map()))return;
      const ids=relationIndexes?.get(position)?.get(termKey(value))??new Set<string>();
      if(selected===undefined||ids.size<selected.size)selected=ids;
    });
    const ids=selected??new Set(relation.keys());
    return [...ids].map((id)=>relation.get(id)!).filter(Boolean);
  }
  explainQueryPlan(goalSource:string):readonly string[]{
    this.evaluate();
    const goals=parse("query_result :- "+goalSource+".").clauses[0]!.body;
    const planned=[...goals];
    let start=0;
    while(start<planned.length){
      if(planned[start]!.kind!=="call" || ["member/2","true/0","fail/0"].includes(key((planned[start] as Extract<Goal,{kind:"call"}>).predicate))){start++;continue;}
      let end=start;
      while(end<planned.length&&planned[end]!.kind==="call"&&!["member/2","true/0","fail/0"].includes(key((planned[end] as Extract<Goal,{kind:"call"}>).predicate)))end++;
      const segment=planned.slice(start,end) as Extract<Goal,{kind:"call"}>[];
      segment.sort((a,b)=>this.estimateCall(a.predicate,new Map())-this.estimateCall(b.predicate,new Map()));
      planned.splice(start,segment.length,...segment);start=end;
    }
    return planned.map((goal)=>goal.kind==="call"?key(goal.predicate):goal.kind);
  }  private *solveProofGoals(goals:readonly Goal[],state:ProofState,depth:number):Iterable<ProofState>{
    if(depth>512)throw new Error("Maximum query goal depth exceeded");
    if(!goals.length){yield state;return;}
    if(!goals.length)return;
    let goalIndex=0;
    if(goals[0]!.kind==="call" && !["member/2","true/0","fail/0"].includes(key(goals[0]!.predicate))){
      let best=this.estimateCall(goals[0]!.predicate,state.substitution),limit=0;
      for(let i=1;i<goals.length;i++){
        const candidate=goals[i]!;
        if(candidate.kind!=="call" || ["member/2","true/0","fail/0"].includes(key(candidate.predicate)))break;
        limit=i;
        const estimate=this.estimateCall(candidate.predicate,state.substitution);
        if(estimate<best){best=estimate;goalIndex=i;}
      }
      void limit;
    }
    const goal=goals[goalIndex];if(!goal)return;
    const rest=[...goals.slice(0,goalIndex),...goals.slice(goalIndex+1)];
    const continueWith=(next:ProofState)=>this.solveProofGoals(rest,next,depth);
    if(goal.kind==="unify"){
      const next=unify(goal.left,goal.right,state.substitution);if(next)yield* continueWith({...state,substitution:next});return;
    }
    if(goal.kind==="is"){
      const value=evaluateArithmetic(goal.expression,state.substitution,this.foreignFunctions);
      const next=unify(goal.target,{kind:"number",value},state.substitution);if(next)yield* continueWith({...state,substitution:next});return;
    }
    if(goal.kind==="compare"){
      const a=reify(goal.left,state.substitution),b=reify(goal.right,state.substitution);
      if(goal.operator==="="){const next=unify(a,b,state.substitution);if(next)yield* continueWith({...state,substitution:next});return;}
      if(goal.operator==="\\="){if(!unify(a,b,state.substitution))yield* continueWith(state);return;}
      if(!isGround(a,state.substitution)||!isGround(b,state.substitution))throw new Error("Comparison operands must be ground");
      const x=numeric(a,state.substitution),y=numeric(b,state.substitution);
      const ok=goal.operator==="<"?x<y:goal.operator==="=<"?x<=y:goal.operator===">"?x>y:x>=y;
      if(ok)yield* continueWith(state);return;
    }
    if(goal.kind==="not"){
      const vars=new Set<string>();collectVariables(goal.goal,vars);
      for(const name of vars)if(!isGround({kind:"variable",name},state.substitution))throw new Error("Negation requires all variables to be ground");
      const found=this.solveProofGoals([goal.goal],{substitution:new Map(state.substitution),provenance:new Set()},depth+1)[Symbol.iterator]().next();
      if(found.done){
        const absence="absence:"+groundedGoalIdentity(goal.goal,state.substitution);
        yield* continueWith({...state,provenance:mergeProvenance(state.provenance,new Set([absence]))});
      }
      return;
    }
    const predicate=goal.predicate,k=key(predicate);
    if(k==="true/0"){yield* continueWith(state);return;}
    if(k==="fail/0")return;
    if(k==="member/2"){
      const list=reify(predicate.args[1]!,state.substitution);if(list.kind!=="list")throw new Error("member/2 expects a list");
      for(const item of list.items){const next=unify(predicate.args[0]!,item,state.substitution);if(next)yield* continueWith({...state,substitution:next});}return;
    }
    for(const tuple of this.candidateTuples(k,predicate.args,state.substitution)){
      let next:Substitution|null=new Map(state.substitution);
      for(let i=0;i<predicate.args.length&&next;i++)next=unify(predicate.args[i]!,tuple[i]!,next);
      if(!next)continue;
      const tupleId=JSON.stringify(tuple),supports=this.proofs.get(k)?.get(tupleId);
      for(const support of supports?.values()??[[]]){
        yield* continueWith({...state,substitution:next,provenance:mergeProvenance(state.provenance,new Set(support))});
      }
    }
  }
}
export function evaluateFixpoint(programSource:string,options?:FixpointOptions):FixpointEngine{
  return new FixpointEngine(parse(programSource),options);
}
