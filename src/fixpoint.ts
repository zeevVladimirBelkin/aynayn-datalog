import { bindingsIdentity, termIdentity, tupleIdentity, type ArithmeticExpression, type Clause, type Goal, type Predicate, type Program, type Term } from "./ast.js";
import { parse } from "./parser.js";
import { emptyFDState, postFDConstraint, propagateFDConstraints, type FiniteDomainState } from "./constraints.js";
import { addDisequalityConstraint, evaluateArithmetic, isGround, propagateDisequalityConstraints, reify, unify, type DisequalityConstraint, type QueryResult, type Substitution } from "./interpreter.js";
import { scoreCandidates, type CandidateEvidence, type CandidateScore } from "./weighted.js";
import { readPredicateTypeSignatures, validatePredicateArguments, type PredicateTypeSignatures } from "./types.js";
import type { ForeignArgumentMode, ForeignPredicate } from "./ffi.js";
import { lowerLanguageSyntax, readLanguageDeclarations, type FunctionalDependency } from "./language.js";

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
export interface FactUpdateResult { readonly inserted: number; readonly retracted: number; readonly recomputed: "incremental" | "tuple-directed" | "dependency-directed" | "full" }
export interface QueryProofResult extends QueryResult {
  readonly provenance: readonly string[];
}
export interface FixpointEvaluationStats {
  readonly iterations: number;
  readonly ruleVariants: number;
  readonly candidateFactsExamined: number;
  readonly newFactsOrProofs: number;
  readonly compiledHeadEvaluations: number;
  readonly memoizationHits: number;
  readonly memoizationMisses: number;
  readonly memoizedPredicateRows: number;
}
type RelationRows = ReadonlyMap<string,readonly Term[]>;
type GoalRelationOverrides = ReadonlyMap<Goal,RelationRows>;
export interface FixpointOptions {
  readonly maxIterations?: number;
  readonly maxFacts?: number;
  readonly maxProofsPerFact?: number;
  /** Tuple-only evaluation. Updates rebuild the closure; proof queries and weighted ranking are unavailable. */
  readonly provenance?: "full" | "none";
  /** Disable memoization of predicates declared pure (primarily for benchmarking). */
  readonly memoizePurePredicates?: boolean;
  readonly foreignFunctions?: ReadonlyMap<string, (...args: unknown[]) => unknown>;
  readonly foreignPredicates?: ReadonlyMap<string, ForeignPredicate>;
  readonly foreignPredicateModes?: ReadonlyMap<string, readonly ForeignArgumentMode[]>;
  readonly headEvaluators?: ReadonlyMap<number, (substitution:Substitution,reifyTerm:(term:Term,substitution:Substitution)=>Term)=>readonly Term[]>;
}
interface ProofState {
  readonly substitution: Substitution;
  readonly provenance: ReadonlySet<string>;
  readonly constraints?: readonly DisequalityConstraint[];
  readonly fd?: FiniteDomainState;
}
function declaredPureForeignPredicateModes(program:Program):Map<string,readonly ForeignArgumentMode[]>{
  const result=new Map<string,readonly ForeignArgumentMode[]>();
  for(const directive of program.directives){
    if(directive.name!=="foreign_predicate"||directive.args.length!==4)continue;
    const name=directive.args[1],types=directive.args[2],options=directive.args[3];
    if(name?.kind!=="atom"&&name?.kind!=="string")continue;
    if(types?.kind!=="list"||options?.kind!=="list")continue;
    if(!options.items.some(option=>option.kind==="atom"&&option.value==="pure"))continue;
    // Nondeterministic enumerators may expand a cheap selective lookup into a
    // large relation. Require an explicit `table` opt-in for those predicates;
    // pure deterministic projections are memoized automatically.
    const nondeterministic=options.items.some(option=>option.kind==="atom"&&option.value==="nondeterministic");
    const explicitlyTabled=options.items.some(option=>option.kind==="atom"&&option.value==="table");
    if(nondeterministic&&!explicitlyTabled)continue;
    const mode=options.items.find(option=>option.kind==="compound"&&option.functor==="mode"&&option.args.length===1);
    if(!mode||mode.kind!=="compound"||mode.args[0]?.kind!=="list")continue;
    const modes=mode.args[0].items;
    if(modes.length!==types.items.length||modes.some(item=>item.kind!=="atom"||!["in","out","inout"].includes(item.value)))continue;
    result.set(name.value+"/"+types.items.length,modes.map(item=>(item as Extract<Term,{kind:"atom"}>).value as ForeignArgumentMode));
  }
  return result;
}
function key(predicate:Predicate):string{return `${predicate.name}/${predicate.args.length}`;}
function termKey(term:Term):string{return termIdentity(term);}
const emptySubstitution:Substitution=new Map();
function groundConstraints(args:readonly Term[],substitution:Substitution):[number,string][]{
  const constraints:[number,string][]=[];
  for(let position=0;position<args.length;position++){
    const value=reify(args[position]!,substitution);
    if(isGround(value,emptySubstitution))constraints.push([position,termKey(value)]);
  }
  return constraints;
}
function matchesConstraints(tuple:readonly Term[],constraints:readonly [number,string][]):boolean{
  for(const [position,id] of constraints)if(termKey(tuple[position]!)!==id)return false;
  return true;
}
function compositeValueKey(tuple:readonly Term[],positions:readonly number[]):string{return JSON.stringify(positions.map(position=>termKey(tuple[position-1]!)));}
function compositeConstraintsKey(constraints:readonly [number,string][],positions:readonly number[]):string{
  const byPosition=new Map(constraints);return JSON.stringify(positions.map(position=>byPosition.get(position-1)));
}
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
    if(goal.kind==="call"){
      if(["dif/2","in/2","all_different/1","fd_eq/2","fd_neq/2","fd_lt/2","fd_le/2","fd_gt/2","fd_ge/2","fd_add/3","fd_sub/3","fd_mul/3","labeling/1"].includes(key(goal.predicate)))return;
      result.push({from,to:key(goal.predicate),negative});
    }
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
  if(term.kind!=="list"||term.tail)throw new Error("Evidence provenance must be a proper list of atoms or strings");
  return term.items.map((item)=>atomOrString(item,"Provenance item"));
}
function correlationPairsTerm(term:Term):Readonly<Record<string,number>>{
  if(term.kind!=="list"||term.tail)throw new Error("Evidence pairwise correlations must be a proper list");
  const result:Record<string,number>=Object.create(null) as Record<string,number>;
  for(const item of term.items){
    if(item.kind!=="compound"||item.functor!=="correlation"||item.args.length!==2)throw new Error("Pairwise correlation entries must use correlation(EvidenceId, Coefficient)");
    const id=atomOrString(item.args[0]!,"Pairwise correlation evidence ID"),coefficient=numberTerm(item.args[1]!,"Pairwise correlation coefficient");
    if(Object.prototype.hasOwnProperty.call(result,id))throw new Error("Duplicate pairwise correlation for evidence "+id);
    if(coefficient< -1||coefficient>1)throw new RangeError("Pairwise correlation coefficient must be in [-1, 1]");
    result[id]=coefficient;
  }
  return result;
}
function mergeProvenance(a:ReadonlySet<string>,b:ReadonlySet<string>):Set<string>{
  return new Set([...a,...b]);
}
function arithmeticIdentity(expression:ArithmeticExpression,s:Substitution):string{
  if(expression.kind==="number")return "number:"+String(expression.value);
  if(expression.kind==="variable")return "variable:"+JSON.stringify(expression.name);
  if(expression.kind==="call")return "call:"+JSON.stringify(expression.name)+"("+expression.args.map((term)=>termIdentity(reify(term,s))).join(",")+")";
  if(expression.kind==="unary")return "unary:"+expression.operator+"("+arithmeticIdentity(expression.operand,s)+")";
  return "binary:"+expression.operator+"("+arithmeticIdentity(expression.left,s)+","+arithmeticIdentity(expression.right,s)+")";
}
function groundedGoalIdentity(goal:Goal,s:Substitution):string{
  const term=(t:Term)=>termIdentity(reify(t,s));
  if(goal.kind==="call")return "call:"+JSON.stringify(goal.predicate.name)+"("+goal.predicate.args.map(term).join(",")+")";
  if(goal.kind==="not")return "not:"+groundedGoalIdentity(goal.goal,s);
  if(goal.kind==="unify")return "unify:"+term(goal.left)+"="+term(goal.right);
  if(goal.kind==="compare")return "compare:"+goal.operator+":"+term(goal.left)+":"+term(goal.right);
  return "is:"+term(goal.target)+":"+arithmeticIdentity(goal.expression,s);
}
export class FixpointEngine {
  private readonly program:Program;
  private readonly relations=new Map<string,Map<string,readonly Term[]>>();
  private readonly baseFacts=new Map<string,Map<string,readonly Term[]>>();
  private readonly proofs=new Map<string,Map<string,Map<string,readonly string[]>>>();
  private readonly absenceWatchers=new Map<string,Map<string,{predicate:string;tupleId:string;proofId:string}>>();
  private readonly negationRuleDependencies=new Map<string,Set<number>>();
  private readonly pendingNegationRules=new Set<number>();
  private collectingNegationInvalidations=false;
  private readonly indexes=new Map<string,Map<number,Map<string,Set<string>>>>();
  private readonly compositeIndexes=new Map<string,Map<string,Map<string,Set<string>>>>();
  private readonly declaredIndexes:ReadonlyMap<string,readonly (readonly number[])[]>;
  private readonly functionalDependencies:ReadonlyMap<string,readonly FunctionalDependency[]>;
  private readonly functionalDependencyValues=new Map<string,Map<string,Map<string,string>>>();
  private readonly predicateModes:ReadonlyMap<string,readonly ("any"|"in"|"out"|"inout")[]>;
  private readonly strata:Map<string,number>;
  private readonly maxIterations:number;
  private readonly maxFacts:number;
  private readonly maxProofsPerFact:number;
  private readonly trackProvenance:boolean;
  private readonly foreignFunctions:ReadonlyMap<string,(...args:unknown[])=>unknown>;
  private readonly foreignPredicates:ReadonlyMap<string,ForeignPredicate>;
  private readonly foreignPredicateModes:NonNullable<FixpointOptions["foreignPredicateModes"]>;
  private readonly pureForeignPredicateModes:ReadonlyMap<string,readonly ForeignArgumentMode[]>;
  private readonly foreignPredicateMemo=new Map<string,readonly (readonly Term[])[]>();
  private readonly headEvaluators:NonNullable<FixpointOptions["headEvaluators"]>;
  private readonly predicateTypes:PredicateTypeSignatures;
  private readonly rules:readonly Clause[];
  private readonly derivedPredicates:ReadonlySet<string>;
  private readonly hasNegation:boolean;
  private readonly hasComplexNegation:boolean;
  private factCount=0;
  private evaluated=false;
  private collectingStats=false;
  private stats={iterations:0,ruleVariants:0,candidateFactsExamined:0,newFactsOrProofs:0,compiledHeadEvaluations:0,memoizationHits:0,memoizationMisses:0,memoizedPredicateRows:0};
  constructor(program:Program,options:FixpointOptions={}){
    this.program=lowerLanguageSyntax(program);
    const normalizedProgram=this.program;
    this.maxIterations=options.maxIterations??1000;this.maxFacts=options.maxFacts??100000;
    this.maxProofsPerFact=options.maxProofsPerFact??128;
    this.trackProvenance=options.provenance!=="none";
    this.foreignFunctions=options.foreignFunctions??new Map();this.foreignPredicates=options.foreignPredicates??new Map();this.foreignPredicateModes=options.foreignPredicateModes??new Map();
    this.pureForeignPredicateModes=options.memoizePurePredicates===false?new Map():declaredPureForeignPredicateModes(normalizedProgram);
    this.headEvaluators=options.headEvaluators??new Map();this.strata=computeStrata(normalizedProgram);
    const declarations=readLanguageDeclarations(normalizedProgram);this.declaredIndexes=declarations.indexes;this.functionalDependencies=declarations.dependencies;this.predicateModes=declarations.modes;
    this.predicateTypes=readPredicateTypeSignatures(normalizedProgram);
    this.rules=normalizedProgram.clauses.filter((x)=>x.body.length>0);
    this.derivedPredicates=new Set(this.rules.map((rule)=>key(rule.head)));
    this.hasNegation=dependencies(normalizedProgram).some((edge)=>edge.negative);
    this.hasComplexNegation=normalizedProgram.clauses.some((clause)=>clause.body.some((goal)=>goal.kind==="not"&&goal.goal.kind!=="call"));
    for(const clause of normalizedProgram.clauses)if(clause.body.length===0){
      const tuple=clause.head.args.map((x)=>x), relation=key(clause.head);
      this.rememberBaseFact(relation,tuple);
      this.addFact(tuple,relation,["input:"+relation+":"+tupleIdentity(tuple)]);
    }
  }
  applyChanges(changes:{readonly insert?:readonly FactUpdate[];readonly delete?:readonly FactUpdate[]}):FactUpdateResult{
    for(const fact of [...(changes.insert??[]),...(changes.delete??[])]){
      if(!fact.predicate || fact.args.some((term)=>!isGround(term,emptySubstitution)))throw new Error("Fact updates require a predicate name and ground arguments");
      validatePredicateArguments(this.predicateTypes,fact.predicate+"/"+fact.args.length,fact.args);
    }
    // Preflight functional dependencies before mutating baseFacts, so a rejected
    // batch cannot leave the engine half-updated.
    const stagedDependencies=new Map<string,Map<string,Map<string,string>>>();
    for(const [predicate,states] of this.functionalDependencyValues)stagedDependencies.set(predicate,new Map([...states].map(([key,values])=>[key,new Map(values)])));
    for(const fact of changes.insert??[]){
      const predicate=fact.predicate+"/"+fact.args.length;
      for(const dependency of this.functionalDependencies.get(predicate)??[]){
        const fdKey=dependency.determinant.join(",")+"->"+dependency.dependent.join(","),states=stagedDependencies.get(predicate)??new Map<string,Map<string,string>>(),values=states.get(fdKey)??new Map<string,string>();
        const determinant=compositeValueKey(fact.args,dependency.determinant),dependent=compositeValueKey(fact.args,dependency.dependent),previous=values.get(determinant);
        if(previous!==undefined&&previous!==dependent)throw new Error("Functional dependency violation for "+predicate+" ("+fdKey+")");
        values.set(determinant,dependent);states.set(fdKey,values);stagedDependencies.set(predicate,states);
      }
    }
    let inserted=0,retracted=0;
    const insertedFacts:FactUpdate[]=[],removedSources:string[]=[];
    for(const fact of changes.delete??[]){
      const relation=fact.predicate+"/"+fact.args.length,id=tupleIdentity(fact.args);
      const rows=this.baseFacts.get(relation);
      if(rows?.delete(id)){
        retracted++;removedSources.push("input:"+relation+":"+id);
        if(rows.size===0)this.baseFacts.delete(relation);
      }
    }
    for(const fact of changes.insert??[]){
      const relation=fact.predicate+"/"+fact.args.length,id=tupleIdentity(fact.args);
      const rows=this.baseFacts.get(relation)??new Map<string,readonly Term[]>();
      if(rows.has(id))continue;
      rows.set(id,fact.args);this.baseFacts.set(relation,rows);inserted++;insertedFacts.push(fact);
    }
    if(inserted>0||retracted>0)this.foreignPredicateMemo.clear();
    if((inserted>0||retracted>0)&&!this.evaluated){
      if(retracted>0)this.rebuildFromBaseFacts();
      else for(const fact of insertedFacts){
        const relation=fact.predicate+"/"+fact.args.length,id=tupleIdentity(fact.args);
        this.addFact(fact.args,relation,["input:"+relation+":"+id]);
      }
      this.ensureEvaluated();
      return {inserted,retracted,recomputed:"full"};
    }
    if((inserted>0||retracted>0)&&!this.trackProvenance){
      this.rebuildFromBaseFacts();
      this.ensureEvaluated();
      return {inserted,retracted,recomputed:"full"};
    }
    if((inserted>0||retracted>0)&&this.hasNegation&&this.hasComplexNegation){
      const changed=new Set([...insertedFacts.map((fact)=>fact.predicate+"/"+fact.args.length),...(changes.delete??[]).map((fact)=>fact.predicate+"/"+fact.args.length)]);
      this.rebuildAffectedPredicates(changed);
      return {inserted,retracted,recomputed:"dependency-directed"};
    }
    if((inserted>0||retracted>0)&&this.hasNegation){
      this.stats={iterations:0,ruleVariants:0,candidateFactsExamined:0,newFactsOrProofs:0,compiledHeadEvaluations:0,memoizationHits:0,memoizationMisses:0,memoizedPredicateRows:0};
      this.collectingNegationInvalidations=true;
      try{
        if(removedSources.length)this.retractProvenanceSources(removedSources);
        let delta=new Map<string,Map<string,readonly Term[]>>();
        for(const fact of insertedFacts){
          const relation=fact.predicate+"/"+fact.args.length,id=tupleIdentity(fact.args);
          if(this.addFact(fact.args,relation,["input:"+relation+":"+id])){
            const rows=delta.get(relation)??new Map<string,readonly Term[]>();rows.set(id,fact.args);delta.set(relation,rows);
          }
        }
        let rounds=0;
        while(delta.size||this.pendingNegationRules.size){
          if(++rounds>this.maxIterations)throw new Error("Tuple-directed negation update limit exceeded");
          if(this.pendingNegationRules.size){
            const pending=[...this.pendingNegationRules].sort((a,b)=>(this.strata.get(key(this.rules[a]!.head))??0)-(this.strata.get(key(this.rules[b]!.head))??0)||a-b);
            this.pendingNegationRules.clear();
            for(const ruleIndex of pending){const rule=this.rules[ruleIndex];if(rule){this.stats.ruleVariants++;this.deriveRule(rule,ruleIndex,undefined,delta);}}
          }
          if(delta.size){const currentDelta=delta;delta=new Map();this.evaluateIncremental(currentDelta);}
        }
      }finally{this.collectingNegationInvalidations=false;}
      return {inserted,retracted,recomputed:"tuple-directed"};
    }
    if(removedSources.length)this.retractProvenanceSources(removedSources);
    if(insertedFacts.length){
      const delta=new Map<string,Map<string,readonly Term[]>>();
      for(const fact of insertedFacts){
        const relation=fact.predicate+"/"+fact.args.length,id=tupleIdentity(fact.args);
        if(this.addFact(fact.args,relation,["input:"+relation+":"+id])){
          const rows=delta.get(relation)??new Map<string,readonly Term[]>();
          rows.set(id,fact.args);delta.set(relation,rows);
        }
      }
      if(delta.size)this.evaluateIncremental(delta);
    }
    if(!this.evaluated)this.ensureEvaluated();
    return {inserted,retracted,recomputed:"incremental"};
  }
  private untrackAbsenceProof(predicate:string,tupleId:string,proofId:string,provenance:readonly string[]):void{
    const referenceId=JSON.stringify([predicate,tupleId,proofId]);
    for(const source of provenance){
      if(!source.startsWith("absence:"))continue;
      const watchers=this.absenceWatchers.get(source);watchers?.delete(referenceId);
      if(watchers?.size===0)this.absenceWatchers.delete(source);
    }
  }
  private removeProofSupport(predicate:string,tupleId:string,proofId:string):void{
    const facts=this.proofs.get(predicate),supports=facts?.get(tupleId),provenance=supports?.get(proofId);
    if(!facts||!supports||!provenance)return;
    this.untrackAbsenceProof(predicate,tupleId,proofId,provenance);
    supports.delete(proofId);
    if(supports.size===0){facts.delete(tupleId);this.removeRelationTuple(predicate,tupleId);}
    if(facts.size===0)this.proofs.delete(predicate);
  }
  private invalidateAbsence(token:string):void{
    const references=[...(this.absenceWatchers.get(token)?.values()??[])];
    for(const reference of references)this.removeProofSupport(reference.predicate,reference.tupleId,reference.proofId);
  }
  private retractProvenanceSources(sources:readonly string[]):void{
    const removed=new Set(sources);
    for(const [predicate,facts] of [...this.proofs]){
      for(const [tupleId,supports] of [...facts]){
        for(const [proofId,provenance] of [...supports])if(provenance.some((source)=>removed.has(source)))this.removeProofSupport(predicate,tupleId,proofId);
      }
    }
    this.stats={iterations:0,ruleVariants:0,candidateFactsExamined:0,newFactsOrProofs:0,compiledHeadEvaluations:0,memoizationHits:0,memoizationMisses:0,memoizedPredicateRows:0};
  }
  private removeRelationTuple(predicate:string,tupleId:string):void{
    const rows=this.relations.get(predicate),tuple=rows?.get(tupleId);
    if(!rows||!tuple)return;
    rows.delete(tupleId);this.factCount--;
    if(this.collectingNegationInvalidations&&this.hasNegation){
      const separator=predicate.lastIndexOf("/"),goal:Goal={kind:"call",predicate:{name:predicate.slice(0,separator),args:tuple}};
      const token="absence:"+groundedGoalIdentity(goal,new Map());
      for(const ruleIndex of this.negationRuleDependencies.get(token)??[])this.pendingNegationRules.add(ruleIndex);
    }
    const relationIndexes=this.indexes.get(predicate);
    tuple.forEach((term,position)=>{
      const positionIndex=relationIndexes?.get(position),ids=positionIndex?.get(termKey(term));
      ids?.delete(tupleId);
      if(ids?.size===0)positionIndex?.delete(termKey(term));
      if(positionIndex?.size===0)relationIndexes?.delete(position);
    });
    if(rows.size===0)this.relations.delete(predicate);
    if(relationIndexes?.size===0)this.indexes.delete(predicate);
    const composite=this.compositeIndexes.get(predicate);
    for(const positions of this.declaredIndexes.get(predicate)??[]){
      const index=composite?.get(positions.join(",")),valueKey=compositeValueKey(tuple,positions),ids=index?.get(valueKey);
      ids?.delete(tupleId);if(ids?.size===0)index?.delete(valueKey);if(index?.size===0)composite?.delete(positions.join(","));
    }
    if(composite?.size===0)this.compositeIndexes.delete(predicate);
    this.rebuildFunctionalDependencyValues(predicate);
  }  private rebuildFunctionalDependencyValues(predicate:string):void{
    const dependencies=this.functionalDependencies.get(predicate);if(!dependencies?.length)return;
    const states=new Map<string,Map<string,string>>();
    for(const tuple of this.relations.get(predicate)?.values()??[])for(const dependency of dependencies){
      const fdKey=dependency.determinant.join(",")+"->"+dependency.dependent.join(","),values=states.get(fdKey)??new Map<string,string>();
      values.set(compositeValueKey(tuple,dependency.determinant),compositeValueKey(tuple,dependency.dependent));states.set(fdKey,values);
    }
    if(states.size)this.functionalDependencyValues.set(predicate,states);else this.functionalDependencyValues.delete(predicate);
  }
  private rememberBaseFact(relation:string,tuple:readonly Term[]):void{
    const rows=this.baseFacts.get(relation)??new Map<string,readonly Term[]>();
    rows.set(tupleIdentity(tuple),tuple);this.baseFacts.set(relation,rows);
  }
  private rebuildFromBaseFacts():void{
    this.relations.clear();this.factCount=0;this.proofs.clear();this.absenceWatchers.clear();this.negationRuleDependencies.clear();this.pendingNegationRules.clear();this.indexes.clear();this.compositeIndexes.clear();this.functionalDependencyValues.clear();this.evaluated=false;
    for(const [relation,rows] of this.baseFacts){
      for(const [id,tuple] of rows)this.addFact(tuple,relation,["input:"+relation+":"+id]);
    }
  }
  private rebuildAffectedPredicates(changed:ReadonlySet<string>):void{
    const reverse=new Map<string,Set<string>>();
    for(const edge of dependencies(this.program)){
      const dependents=reverse.get(edge.to)??new Set<string>();dependents.add(edge.from);reverse.set(edge.to,dependents);
    }
    const affected=new Set(changed),pending=[...changed];
    while(pending.length){
      const dependency=pending.pop()!;
      for(const dependent of reverse.get(dependency)??[])if(!affected.has(dependent)){affected.add(dependent);pending.push(dependent);}
    }
    for(const predicate of changed){
      if(this.derivedPredicates.has(predicate))continue;
      for(const tupleId of [...(this.relations.get(predicate)?.keys()??[])])this.removeRelationTuple(predicate,tupleId);
      for(const [tupleId,supports] of [...(this.proofs.get(predicate)??[])])for(const [proofId,provenance] of [...supports])this.untrackAbsenceProof(predicate,tupleId,proofId,provenance);
      this.proofs.delete(predicate);
      for(const [id,tuple] of this.baseFacts.get(predicate)??[])this.addFact(tuple,predicate,["input:"+predicate+":"+id]);
    }
    const affectedDerived=new Set([...affected].filter((predicate)=>this.derivedPredicates.has(predicate)));
    if(!affectedDerived.size){this.evaluated=true;return;}
    for(const predicate of affectedDerived){
      for(const tupleId of [...(this.relations.get(predicate)?.keys()??[])])this.removeRelationTuple(predicate,tupleId);
      for(const [tupleId,supports] of [...(this.proofs.get(predicate)??[])])for(const [proofId,provenance] of [...supports])this.untrackAbsenceProof(predicate,tupleId,proofId,provenance);
      this.proofs.delete(predicate);
      for(const [id,tuple] of this.baseFacts.get(predicate)??[])this.addFact(tuple,predicate,["input:"+predicate+":"+id]);
    }
    this.stats={iterations:0,ruleVariants:0,candidateFactsExamined:0,newFactsOrProofs:0,compiledHeadEvaluations:0,memoizationHits:0,memoizationMisses:0,memoizedPredicateRows:0};
    this.collectingStats=true;
    const maxStratum=Math.max(0,...this.strata.values());
    for(let stratum=0;stratum<=maxStratum;stratum++){
      const rules=this.rules.map((rule,index)=>({rule,index})).filter(({rule})=>affectedDerived.has(key(rule.head))&&(this.strata.get(key(rule.head))??0)===stratum);
      const recursiveIndexes=(rule:Clause):number[]=>rule.body.flatMap((goal,index)=>goal.kind==="call"&&affectedDerived.has(key(goal.predicate))&&(this.strata.get(key(goal.predicate))??0)===stratum?[index]:[]);
      for(const {rule,index} of rules)if(recursiveIndexes(rule).length===0){this.stats.ruleVariants++;this.deriveRule(rule,index,undefined,undefined);}
      let delta=this.snapshotAffectedStratum(stratum,affectedDerived),iteration=0;
      while(delta.size){
        if(++iteration>this.maxIterations)throw new Error("Dependency-directed fixpoint iteration limit exceeded in stratum "+stratum);
        this.stats.iterations++;
        const old=this.withoutDelta(this.snapshotAffectedStratum(stratum,affectedDerived),delta);
        const nextDelta=new Map<string,Map<string,readonly Term[]>>();
        for(const {rule,index} of rules){
          const recursive=recursiveIndexes(rule);
          for(const selectedIndex of recursive){
            const overrides=this.buildDeltaOverrides(rule,recursive,selectedIndex,old,delta);
            this.stats.ruleVariants++;this.deriveRule(rule,index,overrides,nextDelta);
          }
        }
        delta=nextDelta;
      }
    }
    this.collectingStats=false;this.evaluated=true;
  }
  private snapshotAffectedStratum(stratum:number,affected:ReadonlySet<string>):Map<string,Map<string,readonly Term[]>>{
    const snapshot=new Map<string,Map<string,readonly Term[]>>();
    for(const predicate of affected){
      if((this.strata.get(predicate)??0)!==stratum)continue;
      const rows=this.relations.get(predicate);if(rows)snapshot.set(predicate,new Map(rows));
    }
    return snapshot;
  }
  private snapshotDeltaRelations(delta:Map<string,Map<string,readonly Term[]>>):Map<string,Map<string,readonly Term[]>>{
    const current=new Map<string,Map<string,readonly Term[]>>();
    for(const predicate of delta.keys())current.set(predicate,new Map(this.relations.get(predicate)??[]));
    return current;
  }
  private evaluateIncremental(initialDelta:Map<string,Map<string,readonly Term[]>>):void{
    this.stats={iterations:0,ruleVariants:0,candidateFactsExamined:0,newFactsOrProofs:0,compiledHeadEvaluations:0,memoizationHits:0,memoizationMisses:0,memoizedPredicateRows:0};
    this.collectingStats=true;
    const maxStratum=Math.max(0,...this.strata.values());
    for(let stratum=0;stratum<=maxStratum;stratum++){
      let delta=new Map([...initialDelta].filter(([predicate])=>(this.strata.get(predicate)??0)===stratum));
      let iteration=0;
      while(delta.size>0){
        if(++iteration>this.maxIterations)throw new Error("Incremental fixpoint iteration limit exceeded in stratum "+stratum);
        this.stats.iterations++;
        const old=this.withoutDelta(this.snapshotDeltaRelations(delta),delta);
        const nextDelta=new Map<string,Map<string,readonly Term[]>>();
        for(const [ruleIndex,rule] of this.rules.entries()){
          if((this.strata.get(key(rule.head))??0)!==stratum)continue;
          const changedIndexes:number[]=[];
          rule.body.forEach((goal,index)=>{
            if(goal.kind==="call"&&delta.has(key(goal.predicate)))changedIndexes.push(index);
          });
          for(const selectedIndex of changedIndexes){
            const overrides=this.buildDeltaOverrides(rule,changedIndexes,selectedIndex,old,delta);
            this.stats.ruleVariants++;
            this.deriveRule(rule,ruleIndex,overrides,nextDelta);
          }
        }
        delta=nextDelta;
      }
    }
    this.collectingStats=false;
  }
  get lastEvaluationStats():FixpointEvaluationStats{return {...this.stats};}
  evaluate():ReadonlyMap<string,readonly (readonly Term[])[]>{
    this.ensureEvaluated();
    return new Map([...this.relations].map(([k,rows])=>[k,[...rows.values()]]));
  }
  private ensureEvaluated():void{
    if(!this.evaluated){
      this.stats={iterations:0,ruleVariants:0,candidateFactsExamined:0,newFactsOrProofs:0,compiledHeadEvaluations:0,memoizationHits:0,memoizationMisses:0,memoizedPredicateRows:0};
      this.collectingStats=true;
      const maxStratum=Math.max(0,...this.strata.values());
      for(let stratum=0;stratum<=maxStratum;stratum++){
        const stratumRules=this.rules.flatMap((rule,ruleIndex)=>
          (this.strata.get(key(rule.head))??0)===stratum
            ? [{rule,ruleIndex,recursive:this.sameStratumCalls(rule.body,stratum)}] : []);
        for(const {rule,ruleIndex,recursive} of stratumRules){
          if(recursive.length)continue;
          this.stats.ruleVariants++;
          this.deriveRule(rule,ruleIndex,undefined,undefined);
        }
        let delta=this.snapshotStratum(stratum);
        let iteration=0;
        while(delta.size>0){
          if(++iteration>this.maxIterations)throw new Error("Fixpoint iteration limit exceeded in stratum "+stratum);
          this.stats.iterations++;
          const old=this.withoutDelta(this.snapshotStratum(stratum),delta);
          const nextDelta=new Map<string,Map<string,readonly Term[]>>();
          for(const {rule,ruleIndex,recursive} of stratumRules){
            for(const selectedIndex of recursive){
              const goal=rule.body[selectedIndex]!;
              if(goal.kind!=="call"||!delta.has(key(goal.predicate)))continue;
              const overrides=this.buildDeltaOverrides(rule,recursive,selectedIndex,old,delta);
              this.stats.ruleVariants++;
              this.deriveRule(rule,ruleIndex,overrides,nextDelta);
            }
          }
          delta=nextDelta;
        }
      }
      this.evaluated=true;
      this.collectingStats=false;
    }
  }
  private sameStratumCalls(goals:readonly Goal[],stratum:number):number[]{
    const indexes:number[]=[];
    goals.forEach((goal,index)=>{
      if(goal.kind==="call"&&this.derivedPredicates.has(key(goal.predicate))&&(this.strata.get(key(goal.predicate))??0)===stratum)indexes.push(index);
    });
    return indexes;
  }
  private snapshotStratum(stratum:number):Map<string,Map<string,readonly Term[]>>{
    const snapshot=new Map<string,Map<string,readonly Term[]>>();
    for(const [predicate,rows] of this.relations){
      if(!this.derivedPredicates.has(predicate)||(this.strata.get(predicate)??0)!==stratum)continue;
      snapshot.set(predicate,new Map(rows));
    }
    return snapshot;
  }
  private withoutDelta(
    current:Map<string,Map<string,readonly Term[]>>,
    delta:Map<string,Map<string,readonly Term[]>>
  ):Map<string,Map<string,readonly Term[]>>{
    const old=new Map<string,Map<string,readonly Term[]>>();
    for(const [predicate,rows] of current){
      const previous=new Map(rows);
      for(const id of delta.get(predicate)?.keys()??[])previous.delete(id);
      old.set(predicate,previous);
    }
    return old;
  }
  private buildDeltaOverrides(
    rule:Clause,
    recursiveIndexes:readonly number[],
    selectedIndex:number,
    old:Map<string,Map<string,readonly Term[]>>,
    delta:Map<string,Map<string,readonly Term[]>>
  ):GoalRelationOverrides{
    const overrides=new Map<Goal,RelationRows>();
    for(const index of recursiveIndexes){
      const goal=rule.body[index]!;
      if(goal.kind!=="call")continue;
      const predicate=key(goal.predicate);
      if(index<selectedIndex)overrides.set(goal,old.get(predicate)??new Map());
      else if(index===selectedIndex)overrides.set(goal,delta.get(predicate)??new Map());
      else overrides.set(goal,this.relations.get(predicate)??new Map());
    }
    return overrides;
  }
  private deriveRule(
    rule:Clause,
    ruleIndex:number,
    overrides:GoalRelationOverrides|undefined,
    deltaTarget:Map<string,Map<string,readonly Term[]>>|undefined
  ):void{
    for(const proof of this.solveProofGoals(rule.body,{substitution:new Map(),provenance:new Set()},0,overrides,undefined,ruleIndex)){
      const evaluator=this.headEvaluators.get(ruleIndex);
      const tuple=evaluator
        ? (this.stats.compiledHeadEvaluations++,evaluator(proof.substitution,reify))
        : rule.head.args.map((x)=>reify(x,proof.substitution));
      if(tuple.some((x)=>!isGround(x,emptySubstitution)))throw new Error("Rule "+key(rule.head)+" produced a non-ground head tuple");
      if(this.addFact(tuple,key(rule.head),[...proof.provenance])){
        this.stats.newFactsOrProofs++;
        if(deltaTarget){
          const predicate=key(rule.head),id=tupleIdentity(tuple);
          const rows=deltaTarget.get(predicate)??new Map<string,readonly Term[]>();
          rows.set(id,tuple);deltaTarget.set(predicate,rows);
        }
      }
    }
  }
  query(goalSource:string):QueryResult[]{
    const results=this.queryProofResults(goalSource),seen=new Set<string>(),unique:QueryResult[]=[];
    for(const result of results){
      const id=bindingsIdentity(result.bindings)+"|"+JSON.stringify((result.constraints??[]).map(([left,right])=>[termKey(left),termKey(right)]));
      if(!seen.has(id)){seen.add(id);unique.push({bindings:result.bindings,...(result.constraints?{constraints:result.constraints}:{}),...(result.finiteDomains?{finiteDomains:result.finiteDomains}:{})});}
    }
    return unique;
  }
  queryWithProvenance(goalSource:string):QueryProofResult[]{
    if(!this.trackProvenance)throw new Error("Provenance is disabled for this engine");
    return this.queryProofResults(goalSource);
  }
  private queryProofResults(goalSource:string):QueryProofResult[]{
    this.ensureEvaluated();
    const goals=parse(`query_result :- ${goalSource}.`).clauses[0]!.body;
    const variables=new Set<string>();for(const goal of goals)collectVariables(goal,variables);
    const results:QueryProofResult[]=[],seen=new Set<string>();
    for(const proof of this.solveProofGoals(goals,{substitution:new Map(),provenance:new Set()},0)){
      const bindings:Record<string,Term>={};
      for(const name of variables){const value=reify({kind:"variable",name},proof.substitution);if(value.kind!=="variable"||value.name!==name)bindings[name]=value;}
      const provenance=[...proof.provenance].sort();
      const constraints=(proof.constraints??[]).map(([left,right])=>[reify(left,proof.substitution),reify(right,proof.substitution)] as const);
      const constraintId=constraints.map(([left,right])=>[termKey(left),termKey(right)]);
      const finiteDomains=Object.fromEntries(proof.fd?.domains??[]);
      const id=bindingsIdentity(bindings)+"|"+JSON.stringify(constraintId)+"|"+JSON.stringify(finiteDomains)+"|"+JSON.stringify(provenance);
      if(!seen.has(id)){seen.add(id);results.push({bindings,...(constraints.length?{constraints}:{}),...(Object.keys(finiteDomains).length?{finiteDomains}:{}),provenance});}
    }
    return results;
  }
  rankCandidates(options:WeightedQueryOptions):WeightedCandidateResult[]{
    if(!this.trackProvenance)throw new Error("Weighted ranking requires provenance");
    this.ensureEvaluated();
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
      if(tuple.length!==7&&tuple.length!==8&&tuple.length!==9&&tuple.length!==10)throw new Error("Evidence relation "+options.evidence+" must have arity 7, 8, 9 or 10: candidate, id, feature, weight, value, reliability, provenance, optional correlation group, coefficient and pairwise correlations");
      const candidateId=termKey(tuple[0]!);
      if(!candidateTerms.has(candidateId))throw new Error("Evidence references unknown candidate "+candidateId);
      const explicit=provenanceTerm(tuple[6]!);
      const derivations=this.proofs.get(options.evidence)?.get(tupleId);
      const supports=derivations?.size?[...derivations.values()]:[[]];
      supports.sort((a,b)=>{
        const left=JSON.stringify(a),right=JSON.stringify(b);
        return a.length-b.length||(left<right?-1:left>right?1:0);
      });
      const support=supports[0]??[];
      const provenance=[...new Set([...explicit,...support])];
      const baseId=atomOrString(tuple[1]!,"Evidence ID");
      const group=tuple.length>=8?atomOrString(tuple[7]!,"Evidence correlation group"):undefined;
      const correlation=tuple.length>=9?numberTerm(tuple[8]!,"Evidence correlation coefficient"):undefined;
      const correlations=tuple.length===10?correlationPairsTerm(tuple[9]!):undefined;
      const list=evidenceByCandidate.get(candidateId)??[];
      list.push({
        id:baseId,
        feature:atomOrString(tuple[2]!,"Evidence feature"),
        weight:numberTerm(tuple[3]!,"Evidence weight"),
        value:numberTerm(tuple[4]!,"Evidence value"),
        reliability:numberTerm(tuple[5]!,"Evidence reliability"),
        provenance,
        ...(group?{correlationGroup:group}:{}),
        ...(correlation!==undefined?{correlation}:{}),
        ...(correlations!==undefined?{correlations}:{})
      });
      evidenceByCandidate.set(candidateId,list);
    }    const priors=new Map<string,number>();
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
    if(tuple.some((term)=>!isGround(term,emptySubstitution)))throw new Error("Facts and derived relation tuples must be ground");
    validatePredicateArguments(this.predicateTypes,predicateKey,tuple);
    const id=tupleIdentity(tuple);
    const rows=this.relations.get(predicateKey)??new Map<string,readonly Term[]>();
    const tupleAdded=!rows.has(id);
    if(tupleAdded){
      for(const dependency of this.functionalDependencies.get(predicateKey)??[]){
        const fdKey=dependency.determinant.join(",")+"->"+dependency.dependent.join(","),values=this.functionalDependencyValues.get(predicateKey)?.get(fdKey);
        const previous=values?.get(compositeValueKey(tuple,dependency.determinant));
        if(previous!==undefined&&previous!==compositeValueKey(tuple,dependency.dependent))throw new Error("Functional dependency violation for "+predicateKey+" ("+fdKey+")");
      }
      if(this.factCount>=this.maxFacts)throw new Error("Maximum derived fact count exceeded");
      rows.set(id,tuple);this.relations.set(predicateKey,rows);this.factCount++;
      const relationIndexes=this.indexes.get(predicateKey)??new Map<number,Map<string,Set<string>>>();
      tuple.forEach((term,position)=>{
        const positionIndex=relationIndexes.get(position)??new Map<string,Set<string>>();
        const valueKey=termKey(term),ids=positionIndex.get(valueKey)??new Set<string>();
        ids.add(id);positionIndex.set(valueKey,ids);relationIndexes.set(position,positionIndex);
      });
      this.indexes.set(predicateKey,relationIndexes);
      for(const positions of this.declaredIndexes.get(predicateKey)??[]){
        const indexName=positions.join(","),indexes=this.compositeIndexes.get(predicateKey)??new Map<string,Map<string,Set<string>>>();
        const values=indexes.get(indexName)??new Map<string,Set<string>>(),valueKey=compositeValueKey(tuple,positions),ids=values.get(valueKey)??new Set<string>();
        ids.add(id);values.set(valueKey,ids);indexes.set(indexName,values);this.compositeIndexes.set(predicateKey,indexes);
      }
      const dependencies=this.functionalDependencies.get(predicateKey)??[];
      if(dependencies.length){
        const states=this.functionalDependencyValues.get(predicateKey)??new Map<string,Map<string,string>>();
        for(const dependency of dependencies){
          const fdKey=dependency.determinant.join(",")+"->"+dependency.dependent.join(","),values=states.get(fdKey)??new Map<string,string>();
          const determinant=compositeValueKey(tuple,dependency.determinant),dependent=compositeValueKey(tuple,dependency.dependent);
          values.set(determinant,dependent);states.set(fdKey,values);
        }
        this.functionalDependencyValues.set(predicateKey,states);
      }
    }
    if(!this.trackProvenance)return tupleAdded;
    const relationProofs=this.proofs.get(predicateKey)??new Map<string,Map<string,readonly string[]>>();
    const factProofs=relationProofs.get(id)??new Map<string,readonly string[]>();
    if(tupleAdded&&this.absenceWatchers.size){
      const separator=predicateKey.lastIndexOf("/");
      const goal:Goal={kind:"call",predicate:{name:predicateKey.slice(0,separator),args:tuple}};
      this.invalidateAbsence("absence:"+groundedGoalIdentity(goal,new Map()));
    }
    const normalized=[...new Set(provenance)].sort(),proofId=JSON.stringify(normalized);
    if(factProofs.has(proofId))return tupleAdded;
    if(factProofs.size>=this.maxProofsPerFact)throw new Error("Maximum proof count per fact exceeded for "+predicateKey);
    factProofs.set(proofId,normalized);relationProofs.set(id,factProofs);this.proofs.set(predicateKey,relationProofs);
    let referenceId:string|undefined;
    for(const source of normalized)if(source.startsWith("absence:")){
      referenceId??=JSON.stringify([predicateKey,id,proofId]);
      const watchers=this.absenceWatchers.get(source)??new Map<string,{predicate:string;tupleId:string;proofId:string}>();
      watchers.set(referenceId,{predicate:predicateKey,tupleId:id,proofId});this.absenceWatchers.set(source,watchers);
    }
    return true;
  }
  private modeEligible(predicate:Predicate,substitution:Substitution):boolean{
    const modes=this.predicateModes.get(key(predicate));if(!modes)return true;
    return predicate.args.every((argument,index)=>{
      const mode=modes[index]??"any";
      return mode!=="in"&&mode!=="inout"||isGround(reify(argument,substitution),emptySubstitution);
    });
  }
  private estimateCall(predicate:Predicate,substitution:Substitution,sourceRows?:RelationRows):number{
    if(sourceRows){
      if(!sourceRows.size)return 0;
      const constraints=groundConstraints(predicate.args,substitution);
      if(!constraints.length)return sourceRows.size;
      let count=0;
      for(const tuple of sourceRows.values())if(matchesConstraints(tuple,constraints))count++;
      return count;
    }
    const relation=this.relations.get(key(predicate));
    if(!relation)return 0;
    const constraints=groundConstraints(predicate.args,substitution);
    let smallest:number|undefined;
    const relationIndexes=this.indexes.get(key(predicate));
    predicate.args.forEach((arg,position)=>{
      const value=reify(arg,substitution);
      if(!isGround(value,emptySubstitution))return;
      const ids=relationIndexes?.get(position)?.get(termKey(value));
      const size=ids?.size??0;
      if(smallest===undefined||size<smallest)smallest=size;
    });
    for(const positions of this.declaredIndexes.get(key(predicate))??[]){
      if(positions.some(position=>!constraints.some(([index])=>index===position-1)))continue;
      const valueKey=compositeConstraintsKey(constraints,positions),size=this.compositeIndexes.get(key(predicate))?.get(positions.join(","))?.get(valueKey)?.size??0;
      if(smallest===undefined||size<smallest)smallest=size;
    }
    return smallest??relation.size;
  }
  private *candidateTuples(
    predicateKey:string,
    args:readonly Term[],
    substitution:Substitution,
    sourceRows?:RelationRows
  ):IterableIterator<readonly Term[]>{
    if(sourceRows){
      if(!sourceRows.size)return;
      const constraints=groundConstraints(args,substitution);
      for(const tuple of sourceRows.values()){
        if(this.collectingStats)this.stats.candidateFactsExamined++;
        if(matchesConstraints(tuple,constraints))yield tuple;
      }
      return;
    }
    const relation=this.relations.get(predicateKey);
    if(!relation)return;
    const constraints=groundConstraints(args,substitution);
    const relationIndexes=this.indexes.get(predicateKey);
    let selected:Set<string>|undefined;
    args.forEach((arg,position)=>{
      const value=reify(arg,substitution);
      if(!isGround(value,emptySubstitution))return;
      const ids=relationIndexes?.get(position)?.get(termKey(value))??new Set<string>();
      if(selected===undefined||ids.size<selected.size)selected=ids;
    });
    for(const positions of this.declaredIndexes.get(predicateKey)??[]){
      if(positions.some(position=>!constraints.some(([index])=>index===position-1)))continue;
      const valueKey=compositeConstraintsKey(constraints,positions),ids=this.compositeIndexes.get(predicateKey)?.get(positions.join(","))?.get(valueKey)??new Set<string>();
      if(selected===undefined||ids.size<selected.size)selected=ids;
    }
    const ids:Iterable<string>=selected??relation.keys();
    if(this.collectingStats)this.stats.candidateFactsExamined+=selected?.size??relation.size;
    for(const id of ids){const tuple=relation.get(id);if(tuple)yield tuple;}
  }
  explainQueryPlan(goalSource:string):readonly string[]{
    this.ensureEvaluated();
    const goals=parse("query_result :- "+goalSource+".").clauses[0]!.body;
    const planned=[...goals];
    let start=0;
    while(start<planned.length){
      if(planned[start]!.kind!=="call" || ["member/2","true/0","fail/0","dif/2","in/2","all_different/1","fd_eq/2","fd_neq/2","fd_lt/2","fd_le/2","fd_gt/2","fd_ge/2","fd_add/3","fd_sub/3","fd_mul/3","labeling/1"].includes(key((planned[start] as Extract<Goal,{kind:"call"}>).predicate)) || this.foreignPredicates.has(key((planned[start] as Extract<Goal,{kind:"call"}>).predicate))){start++;continue;}
      let end=start;
      while(end<planned.length&&planned[end]!.kind==="call"&&!["member/2","true/0","fail/0","dif/2","in/2","all_different/1","fd_eq/2","fd_neq/2","fd_lt/2","fd_le/2","fd_gt/2","fd_ge/2","fd_add/3","fd_sub/3","fd_mul/3","labeling/1"].includes(key((planned[end] as Extract<Goal,{kind:"call"}>).predicate)))end++;
      const segment=planned.slice(start,end) as Extract<Goal,{kind:"call"}>[];
      segment.sort((a,b)=>this.estimateCall(a.predicate,new Map())-this.estimateCall(b.predicate,new Map()));
      planned.splice(start,segment.length,...segment);start=end;
    }
    return planned.map((goal)=>goal.kind==="call"?key(goal.predicate):goal.kind);
  }  private *solveProofGoals(goals:readonly Goal[],state:ProofState,depth:number,relationOverrides?:GoalRelationOverrides,remainingMask?:number,ruleIndex?:number):Iterable<ProofState>{
    if(depth>512)throw new Error("Maximum query goal depth exceeded");
    const useMask=goals.length<=30;
    const activeMask=useMask?(remainingMask??((1<<goals.length)-1)):0;
    if(useMask?activeMask===0:goals.length===0){yield state;return;}
    let goalIndex=0;
    if(useMask)while((activeMask&(1<<goalIndex))===0)goalIndex++;
    if(goals[goalIndex]!.kind==="call" && !["member/2","true/0","fail/0","dif/2","in/2","all_different/1","fd_eq/2","fd_neq/2","fd_lt/2","fd_le/2","fd_gt/2","fd_ge/2","fd_add/3","fd_sub/3","fd_mul/3","labeling/1"].includes(key((goals[goalIndex] as Extract<Goal,{kind:"call"}>).predicate)) && !this.foreignPredicates.has(key((goals[goalIndex] as Extract<Goal,{kind:"call"}>).predicate))){
      const first=goals[goalIndex] as Extract<Goal,{kind:"call"}>;
      let best=Number.POSITIVE_INFINITY,bestIsDelta=false,selected=false;
      for(let i=goalIndex;i<goals.length;i++){
        if(useMask&&(activeMask&(1<<i))===0)continue;
        const candidate=goals[i]!;
        if(candidate.kind!=="call" || ["member/2","true/0","fail/0","dif/2","in/2","all_different/1","fd_eq/2","fd_neq/2","fd_lt/2","fd_le/2","fd_gt/2","fd_ge/2","fd_add/3","fd_sub/3","fd_mul/3","labeling/1"].includes(key(candidate.predicate)) || this.foreignPredicates.has(key(candidate.predicate)))break;
        if(!this.modeEligible(candidate.predicate,state.substitution))continue;
        const isDelta=Boolean(relationOverrides?.has(candidate));
        const estimate=this.estimateCall(candidate.predicate,state.substitution,relationOverrides?.get(candidate));
        if(!selected||estimate<best||(estimate===best&&isDelta&&!bestIsDelta)){best=estimate;bestIsDelta=isDelta;goalIndex=i;selected=true;}
      }
      if(!selected&&!this.modeEligible(first.predicate,state.substitution))throw new Error("No eligible predicate mode in join segment; check predicate_mode declarations");
    }
    const goal=goals[goalIndex];if(!goal)return;
    const nextMask=useMask?activeMask&~(1<<goalIndex):0;
    const rest=useMask?goals:[...goals.slice(0,goalIndex),...goals.slice(goalIndex+1)];
    const continueWith=(next:ProofState)=>useMask?this.solveProofGoals(goals,next,depth,relationOverrides,nextMask,ruleIndex):this.solveProofGoals(rest,next,depth,relationOverrides,undefined,ruleIndex);
    if(goal.kind==="unify"){
      const next=unify(goal.left,goal.right,state.substitution),constraints=next&&propagateDisequalityConstraints(state.constraints??[],next),fd=next&&constraints&&propagateFDConstraints(state.fd??emptyFDState,next);
      if(next&&constraints&&fd)yield* continueWith({...state,substitution:next,constraints,fd});return;
    }
    if(goal.kind==="is"){
      const value=evaluateArithmetic(goal.expression,state.substitution,this.foreignFunctions);
      const next=unify(goal.target,{kind:"number",value},state.substitution),constraints=next&&propagateDisequalityConstraints(state.constraints??[],next),fd=next&&constraints&&propagateFDConstraints(state.fd??emptyFDState,next);
      if(next&&constraints&&fd)yield* continueWith({...state,substitution:next,constraints,fd});return;
    }
    if(goal.kind==="compare"){
      const a=reify(goal.left,state.substitution),b=reify(goal.right,state.substitution);
      if(goal.operator==="="){
        const next=unify(a,b,state.substitution),constraints=next&&propagateDisequalityConstraints(state.constraints??[],next),fd=next&&constraints&&propagateFDConstraints(state.fd??emptyFDState,next);
        if(next&&constraints&&fd)yield* continueWith({...state,substitution:next,constraints,fd});return;
      }
      if(goal.operator==="\\="){if(!unify(a,b,state.substitution))yield* continueWith(state);return;}
      if(!isGround(a,state.substitution)||!isGround(b,state.substitution))throw new Error("Comparison operands must be ground");
      const x=numeric(a,state.substitution),y=numeric(b,state.substitution);
      const ok=goal.operator==="<"?x<y:goal.operator==="=<"?x<=y:goal.operator===">"?x>y:x>=y;
      if(ok)yield* continueWith(state);return;
    }
    if(goal.kind==="not"){
      const vars=new Set<string>();collectVariables(goal.goal,vars);
      for(const name of vars)if(!isGround({kind:"variable",name},state.substitution))throw new Error("Negation requires all variables to be ground");
      if(this.trackProvenance&&ruleIndex!==undefined&&goal.goal.kind==="call"){
        const token="absence:"+groundedGoalIdentity(goal.goal,state.substitution),rules=this.negationRuleDependencies.get(token)??new Set<number>();
        rules.add(ruleIndex);this.negationRuleDependencies.set(token,rules);
      }
      const found=this.solveProofGoals([goal.goal],{substitution:new Map(state.substitution),provenance:new Set(),constraints:state.constraints??[],fd:state.fd??emptyFDState},depth+1)[Symbol.iterator]().next();
      if(found.done){
        if(!this.trackProvenance)yield* continueWith(state);
        else {
          const absence="absence:"+groundedGoalIdentity(goal.goal,state.substitution);
          yield* continueWith({...state,provenance:mergeProvenance(state.provenance,new Set([absence]))});
        }
      }
      return;
    }
    const predicate=goal.predicate,k=key(predicate);
    if(k==="dif/2"){
      const constraints=addDisequalityConstraint(predicate.args[0]!,predicate.args[1]!,state.substitution,state.constraints??[]);
      if(constraints)yield* continueWith({...state,constraints});
      return;
    }
    if(k==="labeling/1"){
      const list=predicate.args[0]!;if(list.kind!=="list"||list.tail)throw new Error("labeling/1 expects a proper list of finite-domain variables");
      const label=function*(index:number,s:Substitution,fdState:FiniteDomainState):Iterable<{substitution:Substitution;fd:FiniteDomainState}> {
        if(index>=list.items.length){yield {substitution:s,fd:fdState};return;}
        const value=reify(list.items[index]!,s);
        if(value.kind==="number"){yield* label(index+1,s,fdState);return;}
        if(value.kind!=="variable")throw new Error("labeling/1 accepts only integer variables");
        const domain=fdState.domains.get(value.name);if(!domain)throw new Error("labeling/1 variable has no finite domain: "+value.name);
        for(const n of domain){const next=unify(value,{kind:"number",value:n},s),pending=next&&propagateDisequalityConstraints(state.constraints??[],next),nextFD=next&&pending&&propagateFDConstraints(fdState,next);if(next&&pending&&nextFD)yield* label(index+1,next,nextFD);}
      };
      for(const result of label(0,state.substitution,state.fd??emptyFDState))yield* continueWith({...state,substitution:result.substitution,fd:result.fd});
      return;
    }
    if(["in/2","all_different/1","fd_eq/2","fd_neq/2","fd_lt/2","fd_le/2","fd_gt/2","fd_ge/2","fd_add/3","fd_sub/3","fd_mul/3","labeling/1"].includes(k)){
      const fd=postFDConstraint(predicate.name,predicate.args,state.substitution,state.fd??emptyFDState);
      if(fd)yield* continueWith({...state,fd});
      return;
    }
    if(k==="true/0"){yield* continueWith(state);return;}
    if(k==="fail/0")return;
    const foreignPredicate=this.foreignPredicates.get(k);
    if(foreignPredicate){
      const resolvedArgs=predicate.args.map((arg)=>reify(arg,state.substitution));
      const modes=this.foreignPredicateModes.get(k)??this.pureForeignPredicateModes.get(k)??[];
      for(let index=0;index<modes.length;index++)if((modes[index]==="in"||modes[index]==="inout")&&!isGround(resolvedArgs[index]!,emptySubstitution))throw new Error("Foreign predicate "+k+" requires argument "+(index+1)+" to be ground ("+modes[index]+")");
      // Only predicates explicitly declared pure are memoized. Cache keys contain
      // every input/inout argument; output arguments are deliberately excluded.
      // An "any" argument is cacheable only when it is already ground.
      const declaredPure=this.pureForeignPredicateModes.has(k);
      let memoKey:string|undefined;
      let memoArgs:readonly Term[]|undefined;
      if(declaredPure&&modes.length===predicate.args.length&&resolvedArgs.every((arg,index)=>{
        const mode=modes[index]!;
        return mode==="out"||isGround(arg,emptySubstitution);
      })){
        // Tabulate the complete relation for a given input tuple. Output slots
        // are made fresh variables even when the caller supplied a bound value;
        // the original call is then applied as a normal unification filter.
        memoArgs=resolvedArgs.map((arg,index)=>modes[index]==="out"
          ? {kind:"variable" as const,name:"__memo_"+index}
          : arg);
        memoKey=k+"|"+JSON.stringify(resolvedArgs.map((arg,index)=>modes[index]==="out"?null:termKey(arg)));
      }
      let rows=memoKey?this.foreignPredicateMemo.get(memoKey):undefined;
      if(rows)this.stats.memoizationHits++;
      else {
        if(memoKey)this.stats.memoizationMisses++;
        rows=Array.from(foreignPredicate(memoArgs??resolvedArgs));
        // Bound both cache cardinality and per-entry fan-out. Large enumerations
        // are returned normally but are not retained.
        if(memoKey&&rows.length<=256){
          if(this.foreignPredicateMemo.size>=10000)this.foreignPredicateMemo.delete(this.foreignPredicateMemo.keys().next().value!);
          this.foreignPredicateMemo.set(memoKey,rows);this.stats.memoizedPredicateRows+=rows.length;
        }
      }
      for(const row of rows){
        if(row.length!==predicate.args.length)throw new Error("Foreign predicate "+k+" returned an incorrect tuple arity");
        validatePredicateArguments(this.predicateTypes,k,row);
        let next:Substitution|null=new Map(state.substitution);
        for(let index=0;index<predicate.args.length&&next;index++)next=unify(predicate.args[index]!,row[index]!,next);
        const constraints=next&&propagateDisequalityConstraints(state.constraints??[],next),fd=next&&constraints&&propagateFDConstraints(state.fd??emptyFDState,next);
        if(next&&constraints&&fd){
          if(!this.trackProvenance)yield* continueWith({...state,substitution:next,constraints,fd});
          else {
            const source="ffi:"+k+":"+tupleIdentity(row);
            yield* continueWith({...state,substitution:next,constraints,fd,provenance:mergeProvenance(state.provenance,new Set([source]))});
          }
        }
      }
      return;
    }
    const projectedArgs=predicate.args.map((arg)=>reify(arg,state.substitution));
    if(k==="member/2"){
      const list=projectedArgs[1]!;if(list.kind!=="list")throw new Error("member/2 expects a list");
      for(const item of list.items){
        const next=unify(projectedArgs[0]!,item,state.substitution),constraints=next&&propagateDisequalityConstraints(state.constraints??[],next),fd=next&&constraints&&propagateFDConstraints(state.fd??emptyFDState,next);
        if(next&&constraints&&fd)yield* continueWith({...state,substitution:next,constraints,fd});
      }return;
    }
    for(const tuple of this.candidateTuples(k,projectedArgs,state.substitution,relationOverrides?.get(goal))){
      let next:Substitution|null=new Map(state.substitution);
      for(let i=0;i<projectedArgs.length&&next;i++)next=unify(projectedArgs[i]!,tuple[i]!,next);
      const constraints=next&&propagateDisequalityConstraints(state.constraints??[],next),fd=next&&constraints&&propagateFDConstraints(state.fd??emptyFDState,next);
      if(!next||!constraints||!fd)continue;
      if(!this.trackProvenance){yield* continueWith({...state,substitution:next,constraints,fd});continue;}
      const tupleId=tupleIdentity(tuple),supports=this.proofs.get(k)?.get(tupleId);
      for(const support of supports?.values()??[[]]){
        yield* continueWith({...state,substitution:next,constraints,fd,provenance:mergeProvenance(state.provenance,new Set(support))});
      }
    }
  }
}
export function evaluateFixpoint(programSource:string,options?:FixpointOptions):FixpointEngine{
  return new FixpointEngine(parse(programSource),options);
}
