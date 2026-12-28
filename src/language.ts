import type { Clause, Goal, Program, Term } from "./ast.js";

export type PredicateMode = "any" | "in" | "out" | "inout";
export interface FunctionalDependency { readonly determinant: readonly number[]; readonly dependent: readonly number[] }
export interface LanguageDeclarations {
  readonly modes: ReadonlyMap<string, readonly PredicateMode[]>;
  readonly indexes: ReadonlyMap<string, readonly (readonly number[])[]>;
  readonly dependencies: ReadonlyMap<string, readonly FunctionalDependency[]>;
}
function atom(term:Term|undefined,label:string):string {
  if(!term||(term.kind!=="atom"&&term.kind!=="string"))throw new Error(label+" must be an atom or string");
  return term.value;
}
function positions(term:Term|undefined,label:string):number[] {
  if(!term||term.kind!=="list"||term.tail)throw new Error(label+" must be a proper list of positions");
  const values=term.items.map(item=>{if(item.kind!=="number"||!Number.isInteger(item.value)||item.value<1)throw new Error(label+" positions must be positive integers");return item.value;});
  if(new Set(values).size!==values.length)throw new Error(label+" contains duplicate positions");
  if(!values.length)throw new Error(label+" must not be empty");
  return values;
}
export function readLanguageDeclarations(program:Program):LanguageDeclarations {
  const modes=new Map<string,readonly PredicateMode[]>(),indexes=new Map<string,readonly (readonly number[])[]>(),dependencies=new Map<string,FunctionalDependency[]>();
  for(const directive of program.directives){
    if(directive.name==="predicate_mode"){
      if(directive.args.length!==2)throw new Error("predicate_mode/2 expected");
      const name=atom(directive.args[0],"Predicate name"),list=directive.args[1];
      if(!list||list.kind!=="list"||list.tail)throw new Error("predicate_mode/2 expects a list of modes");
      const values=list.items.map(item=>atom(item,"Predicate mode"));
      if(values.some(value=>!(["any","in","out","inout"] as string[]).includes(value)))throw new Error("Unsupported predicate mode");
      if(modes.has(name+"/"+values.length))throw new Error("Duplicate predicate_mode declaration: "+name+"/"+values.length);
      modes.set(name+"/"+values.length,values as PredicateMode[]);
    } else if(directive.name==="index"){
      if(directive.args.length!==3)throw new Error("index/3 expected: index(Predicate, Arity, Positions)");
      const name=atom(directive.args[0],"Index predicate name"),arity=directive.args[1];
      if(arity?.kind!=="number"||!Number.isInteger(arity.value)||arity.value<1)throw new Error("Index arity must be a positive integer");
      const positionsList=positions(directive.args[2],"Index");
      if(positionsList.some(position=>position>arity.value))throw new Error("Index position exceeds predicate arity");
      const key=name+"/"+arity.value,existing=indexes.get(key)??[];
      if(existing.some(value=>value.join(",")===positionsList.join(",")))throw new Error("Duplicate index declaration: "+name);
      indexes.set(key,[...existing,positionsList]);
    } else if(directive.name==="functional_dependency"){
      if(directive.args.length!==4)throw new Error("functional_dependency/4 expected: functional_dependency(Predicate, Arity, Determinant, Dependent)");
      const name=atom(directive.args[0],"Functional dependency predicate name"),arity=directive.args[1];
      if(arity?.kind!=="number"||!Number.isInteger(arity.value)||arity.value<1)throw new Error("Functional dependency arity must be a positive integer");
      const determinant=positions(directive.args[2],"Functional dependency determinant"),dependent=positions(directive.args[3],"Functional dependency dependent");
      if([...determinant,...dependent].some(position=>position>arity.value))throw new Error("Functional dependency position exceeds predicate arity");
      if(dependent.some(position=>determinant.includes(position)))throw new Error("Functional dependency determinant and dependent positions must be disjoint");
      const key=name+"/"+arity.value,list=dependencies.get(key)??[];
      if(list.some(item=>item.determinant.join(",")===determinant.join(",")&&item.dependent.join(",")===dependent.join(",")))throw new Error("Duplicate functional dependency: "+name);
      list.push({determinant,dependent});dependencies.set(key,list);
    }
  }
  return {modes,indexes,dependencies};
}

let generated=0;
const loweredPrograms=new WeakMap<Program,Program>();
const fresh=()=>({kind:"variable" as const,name:"__aynayn_pattern_"+(++generated)});
function lowerRecord(reference:Term,record:Term,extra:Goal[]):void {
  if(record.kind!=="compound"||record.functor!=="$record")throw new Error("Expected a structural record pattern");
  const fields=record.args.map(field=>{
    if(field.kind!=="compound"||field.functor!=="$field"||field.args.length!==2)throw new Error("Malformed structural record pattern");
    return {name:atom(field.args[0],"Record field"),value:field.args[1]!};
  });
  const names=fields.map(field=>({kind:"atom" as const,value:field.name}));
  const values=fields.map(field=>lowerTerm(field.value,extra));
  extra.unshift({kind:"call",predicate:{name:"ref_fields",args:[reference,{kind:"list",items:names},{kind:"compound",functor:"values",args:values}]}});
}
function lowerTerm(term:Term,extra:Goal[]):Term {
  if(term.kind==="compound"&&term.functor==="$record"){
    const reference=fresh();lowerRecord(reference,term,extra);return reference;
  }
  if(term.kind==="compound")return {...term,args:term.args.map(value=>lowerTerm(value,extra))};
  if(term.kind==="list")return {...term,items:term.items.map(value=>lowerTerm(value,extra)),...(term.tail?{tail:lowerTerm(term.tail,extra)}:{})};
  return term;
}
function expandGoal(goal:Goal):Goal[] {
  if(goal.kind==="not"){
    if(goalHasLanguageSyntax(goal.goal))throw new Error("Structural records and sequence/2 are not supported under negation");
    return [goal];
  }
  if(goal.kind==="unify"||goal.kind==="compare"){
    if(containsRecord(goal.left)||containsRecord(goal.right))throw new Error("Structural records must be used as positive predicate patterns");
    return [goal];
  }
  if(goal.kind==="is"){
    if(containsRecord(goal.target))throw new Error("Structural records must be used as positive predicate patterns");
    return [goal];
  }
  const {name,args}=goal.predicate;
  if(name==="record"){
    if(args.length!==2)throw new Error("record/2 expects record(Reference, {field: Value, ...})");
    const extra:Goal[]=[];lowerRecord(args[0]!,args[1]!,extra);return extra;
  }
  if(name==="sequence"){
    if(args.length!==2||args[1]!.kind!=="list"||args[1]!.tail)throw new Error("sequence/2 expects sequence(Start, [Item, ...])");
    const items=args[1]!.items;if(!items.length)throw new Error("sequence/2 requires at least one item");
    const result:Goal[]=[];let position=args[0]!;
    for(let i=0;i<items.length;i++){
      const sourceItem=items[i]!;
      const item=sourceItem.kind==="variable"&&sourceItem.name==="_"?fresh():sourceItem;
      result.push({kind:"call",predicate:{name:"token",args:[position,item]}});
      if(i<items.length-1){const next=fresh();result.push({kind:"call",predicate:{name:"next",args:[position,next]}});position=next;}
    }
    return result;
  }
  const extra:Goal[]=[];
  const lowered=args.map(arg=>lowerTerm(arg,extra));
  return [{kind:"call",predicate:{name,args:lowered}},...extra];
}
function goalHasLanguageSyntax(goal:Goal):boolean {
  if(goal.kind==="call")return goal.predicate.name==="sequence"&&goal.predicate.args.length===2
    ||goal.predicate.name==="record"&&goal.predicate.args.length===2
    ||goal.predicate.args.some(containsRecord);
  if(goal.kind==="not")return goalHasLanguageSyntax(goal.goal);
  if(goal.kind==="unify"||goal.kind==="compare")return containsRecord(goal.left)||containsRecord(goal.right);
  return containsRecord(goal.target);
}
export function lowerLanguageSyntax(program:Program):Program {
  const cached=loweredPrograms.get(program);if(cached)return cached;
  if(!program.clauses.some(clause=>clause.body.some(goalHasLanguageSyntax)||clause.head.args.some(containsRecord))){
    loweredPrograms.set(program,program);return program;
  }
  generated=0;
  const clauses:Clause[]=program.clauses.map(clause=>{
    const body=clause.body.flatMap(expandGoal);
    if(clause.head.args.some(containsRecord))throw new Error("Structural record patterns are supported in rule bodies, not rule heads");
    return {...clause,body};
  });
  const lowered={...program,clauses};loweredPrograms.set(program,lowered);return lowered;
}
function containsRecord(term:Term):boolean{return term.kind==="compound"&&(term.functor==="$record"||term.args.some(containsRecord))||term.kind==="list"&&(term.items.some(containsRecord)||Boolean(term.tail&&containsRecord(term.tail)));}
