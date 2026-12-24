import type { ArithmeticExpression, Goal, Program, Term } from "./ast.js";
import type { ForeignFunctionDeclaration } from "./ffi.js";

export type DatalogType = "any" | "term" | "atom" | "string" | "number" | "integer" | "float" | "boolean" | "list";
export class TypeCheckError extends Error {
  constructor(message:string){super(message);this.name="TypeCheckError";}
}
type Signature=readonly DatalogType[];
const supported=new Set<DatalogType>(["any","term","atom","string","number","integer","float","boolean","list"]);
function parseType(term:Term):DatalogType {
  if(term.kind!=="atom" && term.kind!=="string")throw new TypeCheckError("Type names must be atoms or strings");
  if(!supported.has(term.value as DatalogType))throw new TypeCheckError("Unsupported Datalog type: "+term.value);
  return term.value as DatalogType;
}
function typeOf(term:Term):DatalogType {
  if(term.kind==="atom")return term.value==="true"||term.value==="false"?"boolean":"atom";
  if(term.kind==="string")return "string";
  if(term.kind==="number")return Number.isInteger(term.value)?"integer":"float";
  if(term.kind==="list")return "list";
  return "term";
}
function compatible(actual:DatalogType,expected:DatalogType):boolean {
  if(actual==="any"||expected==="any"||expected==="term"||actual==="term")return true;
  if(expected==="number")return actual==="integer"||actual==="float"||actual==="number";
  if(expected==="float")return actual==="integer"||actual==="float"||actual==="number";
  if(expected==="integer")return actual==="integer";
  return actual===expected;
}
function unifyTypes(a:DatalogType,b:DatalogType):DatalogType {
  if(compatible(a,b))return a==="any"||a==="term"?b:a;
  if(compatible(b,a))return b==="any"||b==="term"?a:b;
  throw new TypeCheckError("Incompatible types: "+a+" and "+b);
}
function readSignatures(program:Program):Map<string,Signature>{
  const signatures=new Map<string,Signature>();
  for(const directive of program.directives){
    if(directive.name!=="predicate_type")continue;
    if(directive.args.length!==2)throw new TypeCheckError("predicate_type/2 expected");
    const name=directive.args[0]!;
    if(name.kind!=="atom"&&name.kind!=="string")throw new TypeCheckError("Predicate name in predicate_type/2 must be an atom");
    const types=directive.args[1]!;
    if(types.kind!=="list")throw new TypeCheckError("predicate_type/2 expects a list of argument types");
    const signature=types.items.map(parseType);
    const id=name.value+"/"+signature.length;
    if(signatures.has(id))throw new TypeCheckError("Duplicate predicate type declaration: "+id);
    signatures.set(id,signature);
  }
  return signatures;
}
export function validateProgramTypes(program:Program,foreign:readonly ForeignFunctionDeclaration[]):void {
  const signatures=readSignatures(program);
  const foreignMap=new Map(foreign.map((fn)=>[fn.name+"/"+fn.argumentTypes.length,fn]));
  const validType=(value:string):DatalogType=>{
    if(!supported.has(value as DatalogType))throw new TypeCheckError("Unsupported foreign function type: "+value);
    return value as DatalogType;
  };
  for(const fn of foreign){for(const type of fn.argumentTypes)validType(type);validType(fn.returnType);}
  for(const clause of program.clauses){
    const vars=new Map<string,DatalogType>();
    const constrain=(term:Term,expected:DatalogType,where:string):void=>{
      if(term.kind==="variable"){
        const previous=vars.get(term.name);
        vars.set(term.name,previous?unifyTypes(previous,expected):expected);
        return;
      }
      const actual=typeOf(term);
      if(!compatible(actual,expected))throw new TypeCheckError(where+": expected "+expected+", got "+actual);
      if(term.kind==="compound"&&!compatible("term",expected))throw new TypeCheckError(where+": compound term is not "+expected);
      if(term.kind==="list"&&expected==="list"){
        return;
      }
    };
    const checkPredicate=(name:string,args:readonly Term[],where:string):void=>{
      const signature=signatures.get(name+"/"+args.length);
      if(!signature)return;
      args.forEach((arg,index)=>constrain(arg,signature[index]!,where+" argument "+(index+1)));
    };
    const checkExpression=(expression:ArithmeticExpression,where:string):DatalogType=>{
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
          if(!compatible(a,b))throw new TypeCheckError("Unification between incompatible types "+a+" and "+b);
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
