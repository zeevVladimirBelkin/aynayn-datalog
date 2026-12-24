// SPDX-License-Identifier: MPL-2.0
import type { ArithmeticExpression, Goal, Program, Term } from "./ast.js";
import type { ForeignFunctionDeclaration, ForeignPredicateDeclaration } from "./ffi.js";

export type DatalogType = "any" | "term" | "atom" | "string" | "number" | "integer" | "float" | "boolean" | "list";
export type DatalogTypeSpec = DatalogType | { readonly kind: "list"; readonly item: DatalogTypeSpec } | { readonly kind: "variable"; readonly name: string };
export type PredicateTypeSignatures = ReadonlyMap<string, readonly DatalogTypeSpec[]>;

export class TypeCheckError extends Error {
  constructor(message:string){super(message);this.name="TypeCheckError";}
}
const supported=new Set<DatalogType>(["any","term","atom","string","number","integer","float","boolean","list"]);
function isListSpec(type:DatalogTypeSpec):type is {readonly kind:"list";readonly item:DatalogTypeSpec}{
  return typeof type==="object"&&type.kind==="list";
}
function isTypeVariable(type:DatalogTypeSpec):type is {readonly kind:"variable";readonly name:string}{
  return typeof type==="object"&&type.kind==="variable";
}
type TypeBindings=Map<string,DatalogTypeSpec>;
function instantiateType(type:DatalogTypeSpec,scope:string):DatalogTypeSpec{
  if(isTypeVariable(type))return {kind:"variable",name:scope+":"+type.name};
  return isListSpec(type)?{kind:"list",item:instantiateType(type.item,scope)}:type;
}
function resolveType(type:DatalogTypeSpec,bindings:TypeBindings):DatalogTypeSpec{
  if(isTypeVariable(type)){
    const bound=bindings.get(type.name);
    if(!bound)return type;
    const resolved=resolveType(bound,bindings);bindings.set(type.name,resolved);return resolved;
  }
  return isListSpec(type)?{kind:"list",item:resolveType(type.item,bindings)}:type;
}
function typeLabel(type:DatalogTypeSpec):string{
  return isListSpec(type)?"list("+typeLabel(type.item)+")":isTypeVariable(type)?type.name:type;
}
function parseType(term:Term):DatalogTypeSpec {
  if(term.kind==="variable")return {kind:"variable",name:term.name};
  if(term.kind==="compound"&&term.functor==="list"&&term.args.length===1){
    return {kind:"list",item:parseType(term.args[0]!)};
  }
  if(term.kind!=="atom"&&term.kind!=="string")throw new TypeCheckError("Type names must be atoms, strings, variables, or list(Type)");
  if(!supported.has(term.value as DatalogType))throw new TypeCheckError("Unsupported Datalog type: "+term.value);
  return term.value as DatalogType;
}
function typeOf(term:Term):DatalogTypeSpec {
  if(term.kind==="atom")return term.value==="true"||term.value==="false"?"boolean":"atom";
  if(term.kind==="string")return "string";
  if(term.kind==="number")return Number.isInteger(term.value)?"integer":"float";
  if(term.kind==="list"){
    if(term.items.length===0)return {kind:"list",item:"any"};
    let itemType=typeOf(term.items[0]!);
    for(const item of term.items.slice(1))itemType=unifyTypes(itemType,typeOf(item));
    return {kind:"list",item:itemType};
  }
  return "term";
}function compatible(actual:DatalogTypeSpec,expected:DatalogTypeSpec):boolean {
  if(isTypeVariable(actual)||isTypeVariable(expected))return true;
  if(actual==="any"||expected==="any"||expected==="term"||actual==="term")return true;
  if(isListSpec(expected)){
    if(actual==="list")return true;
    return isListSpec(actual)&&compatible(actual.item,expected.item);
  }
  if(isListSpec(actual))return expected==="list";
  if(expected==="number")return actual==="integer"||actual==="float"||actual==="number";
  if(expected==="float")return actual==="integer"||actual==="float"||actual==="number";
  if(expected==="integer")return actual==="integer";
  return actual===expected;
}
function unifyTypes(a:DatalogTypeSpec,b:DatalogTypeSpec,bindings:TypeBindings=new Map()):DatalogTypeSpec {
  a=resolveType(a,bindings);b=resolveType(b,bindings);
  if(isTypeVariable(a)){if(isTypeVariable(b)&&a.name===b.name)return a;bindings.set(a.name,b);return b;}
  if(isTypeVariable(b)){bindings.set(b.name,a);return a;}
  if(isListSpec(a)&&isListSpec(b))return {kind:"list",item:unifyTypes(a.item,b.item,bindings)};
  if(compatible(a,b))return a==="any"||a==="term"?b:a;
  if(compatible(b,a))return b==="any"||b==="term"?a:b;
  throw new TypeCheckError("Incompatible types: "+typeLabel(a)+" and "+typeLabel(b));
}
function validateValue(term:Term,expected:DatalogTypeSpec,where:string,bindings:TypeBindings=new Map()):void{
  const actual=typeOf(term);
  const unified=unifyTypes(actual,expected,bindings);
  if(isListSpec(unified)){
    if(term.kind!=="list")throw new TypeCheckError(where+": expected "+typeLabel(unified)+", got "+typeLabel(actual));
    term.items.forEach((item,index)=>validateValue(item,unified.item,where+" item "+(index+1),bindings));
    if(term.tail)validateValue(term.tail,unified,where+" tail",bindings);
  }
}
export function readPredicateTypeSignatures(program:Program):Map<string,readonly DatalogTypeSpec[]>{
  const signatures=new Map<string,readonly DatalogTypeSpec[]>();
  for(const directive of program.directives){
    if(directive.name!=="predicate_type"&&directive.name!=="foreign_predicate")continue;
    const expectedArity=directive.name==="predicate_type"?2:4;
    if(directive.args.length!==expectedArity)throw new TypeCheckError(directive.name+"/"+expectedArity+" expected");
    const nameTerm=directive.args[directive.name==="predicate_type"?0:1]!;
    if(nameTerm.kind!=="atom"&&nameTerm.kind!=="string")throw new TypeCheckError("Predicate name in "+directive.name+" must be an atom");
    const typesTerm=directive.args[directive.name==="predicate_type"?1:2]!;
    if(typesTerm.kind!=="list")throw new TypeCheckError(directive.name+" expects a list of argument types");
    const signature=typesTerm.items.map(parseType);
    const id=nameTerm.value+"/"+signature.length;
    if(signatures.has(id))throw new TypeCheckError("Duplicate predicate type declaration: "+id);
    signatures.set(id,signature);
  }
  return signatures;
}export function validatePredicateArguments(
  signatures:PredicateTypeSignatures,
  predicateKey:string,
  args:readonly Term[]
):void{
  const signature=signatures.get(predicateKey);
  if(!signature)return;
  if(signature.length!==args.length)throw new TypeCheckError("Predicate "+predicateKey+" expected arity "+signature.length+", got "+args.length);
  const bindings:TypeBindings=new Map();
  args.forEach((arg,index)=>validateValue(arg,signature[index]!,"Predicate "+predicateKey+" argument "+(index+1),bindings));
}
export function validateProgramTypes(program:Program,foreign:readonly ForeignFunctionDeclaration[],foreignPredicates:readonly ForeignPredicateDeclaration[]=[]):void {
  const signatures=readPredicateTypeSignatures(program);
  const foreignMap=new Map(foreign.map((fn)=>[fn.name+"/"+fn.argumentTypes.length,fn]));
  const foreignPredicateMap=new Map(foreignPredicates.map((fn)=>[fn.name+"/"+fn.argumentTypes.length,fn]));
  const validType=(value:string):DatalogTypeSpec=>{
    const nested=/^list\((.+)\)$/.exec(value);
    if(nested)return {kind:"list",item:validType(nested[1]!)};
    if(!supported.has(value as DatalogType))throw new TypeCheckError("Unsupported foreign function or predicate type: "+value);
    return value as DatalogType;
  };
  for(const fn of foreign){for(const type of fn.argumentTypes)validType(type);validType(fn.returnType);}
  for(const predicate of foreignPredicates)for(const type of predicate.argumentTypes)validType(type);
  for(const clause of program.clauses){
    const vars=new Map<string,DatalogTypeSpec>();
    const ruleTypeBindings:TypeBindings=new Map();
    let predicateInstantiation=0;
    const constrain=(term:Term,expected:DatalogTypeSpec,where:string,typeBindings:TypeBindings=ruleTypeBindings):void=>{
      if(term.kind==="variable"){
        const previous=vars.get(term.name);
        vars.set(term.name,previous?unifyTypes(previous,expected,typeBindings):resolveType(expected,typeBindings));
        return;
      }
      validateValue(term,expected,where,typeBindings);
    };
    const checkPredicate=(name:string,args:readonly Term[],where:string):void=>{
      const signature=signatures.get(name+"/"+args.length);
      if(!signature)return;
      const scope="predicate"+(predicateInstantiation++);
      args.forEach((arg,index)=>constrain(arg,instantiateType(signature[index]!,scope),where+" argument "+(index+1),ruleTypeBindings));
    };
    const checkExpression=(expression:ArithmeticExpression,where:string):DatalogTypeSpec=>{
      if(expression.kind==="number")return Number.isInteger(expression.value)?"integer":"float";
      if(expression.kind==="variable"){
        constrain({kind:"variable",name:expression.name},"number",where);
        return "number";
      }
      if(expression.kind==="call"){
        const declaration=foreignMap.get(expression.name+"/"+expression.args.length);
        if(!declaration)throw new TypeCheckError(where+": undeclared foreign function "+expression.name+"/"+expression.args.length);
        expression.args.forEach((arg,index)=>constrain(arg,validType(declaration.argumentTypes[index]!),where+" argument "+(index+1)));
        const result=validType(declaration.returnType);
        if(!compatible(result,"number"))throw new TypeCheckError(where+": foreign function "+expression.name+" returns "+result+", not a numeric type");
        return result;
      }
      if(expression.kind==="unary")return checkExpression(expression.operand,where);
      const left=checkExpression(expression.left,where),right=checkExpression(expression.right,where);
      if(!compatible(left,"number")||!compatible(right,"number"))throw new TypeCheckError(where+": arithmetic operands must be numeric");
      return "number";
    };
    checkPredicate(clause.head.name,clause.head.args,"Rule head "+clause.head.name);
    for(const goal of clause.body){
      if(goal.kind==="call"){checkPredicate(goal.predicate.name,goal.predicate.args,"Call "+goal.predicate.name);continue;}
      if(goal.kind==="is"){
        constrain(goal.target,"number","Arithmetic target");
        checkExpression(goal.expression,"Arithmetic expression");
        continue;
      }
      if(goal.kind==="unify"){
        const left=goal.left,right=goal.right;
        if(left.kind==="variable"&&right.kind!=="variable")constrain(left,typeOf(right),"Unification");
        else if(right.kind==="variable"&&left.kind!=="variable")constrain(right,typeOf(left),"Unification");
        else if(left.kind!=="variable"&&right.kind!=="variable"){
          const a=typeOf(left),b=typeOf(right);
          if(!compatible(a,b))throw new TypeCheckError("Unification between incompatible types "+typeLabel(a)+" and "+typeLabel(b));
        }
        continue;
      }
      if(goal.kind==="compare"&&goal.operator!=="="&&goal.operator!=="\\="){
        constrain(goal.left,"number","Comparison left operand");
        constrain(goal.right,"number","Comparison right operand");
      }
    }
  }
}
