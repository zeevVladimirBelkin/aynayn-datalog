import { resolve, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import type { Predicate, Program, Term } from "./ast.js";

export interface ForeignFunctionDeclaration {
  readonly module: string;
  readonly name: string;
  readonly exportName: string;
  readonly argumentTypes: readonly string[];
  readonly returnType: string;
  readonly pure: boolean;
  readonly deterministic: boolean;
  readonly asynchronous: boolean;
}
export interface ForeignModuleConfig { readonly [logicalName: string]: string }
export type ForeignFunction = (...args: unknown[]) => unknown;
export type ForeignRegistry = ReadonlyMap<string, ForeignFunction>;

function atom(term: Term | undefined, description: string): string {
  if (!term || (term.kind !== "atom" && term.kind !== "string")) throw new Error(`Expected ${description} to be an atom or string`);
  return term.value;
}
function list(term: Term | undefined, description: string): readonly Term[] {
  if (!term || term.kind !== "list") throw new Error(`Expected ${description} to be a list`);
  return term.items;
}
function typeName(term:Term):string{
  if(term.kind==="compound"&&term.functor==="list"&&term.args.length===1)return "list("+typeName(term.args[0]!)+")";
  return atom(term,"type name");
}
function optionNames(term: Term, allowMode=false): { flags: Set<string>; exportName?: string } {
  const flags = new Set<string>(); let exportName: string | undefined;
  for (const option of list(term, "foreign function options")) {
    if (option.kind === "atom") flags.add(option.value);
    else if (option.kind === "compound" && option.functor === "export" && option.args.length === 1) exportName = atom(option.args[0], "export name");
    else if (allowMode && option.kind === "compound" && option.functor === "mode" && option.args.length === 1) continue;
    else throw new Error("Unsupported foreign function option");
  }
  return { flags, ...(exportName ? { exportName } : {}) };
}
export function readForeignDeclarations(program: Program): ForeignFunctionDeclaration[] {
  const declaredModules = new Set<string>();
  const declarations: ForeignFunctionDeclaration[] = [];
  for (const directive of program.directives) {
    if (directive.name === "foreign_module") {
      if (directive.args.length !== 1) throw new Error("foreign_module/1 expected");
      declaredModules.add(atom(directive.args[0], "module name"));
      continue;
    }
    if (directive.name !== "foreign_function") continue;
    if (directive.args.length !== 5) throw new Error("foreign_function/5 expected");
    const module = atom(directive.args[0], "logical module name");
    const name = atom(directive.args[1], "function name");
    const argumentTypes = list(directive.args[2], "argument types").map((x) => atom(x, "argument type"));
    const returnType = atom(directive.args[3], "return type");
    const { flags, exportName } = optionNames(directive.args[4]!);
    declarations.push({
      module, name, exportName: exportName ?? name, argumentTypes, returnType,
      pure: flags.has("pure"),
      deterministic: !flags.has("nondeterministic"),
      asynchronous: flags.has("async")
    });
  }
  for (const declaration of declarations) if (!declaredModules.has(declaration.module)) throw new Error(`Foreign module ${declaration.module} was not declared`);
  return declarations;
}
function moduleSpecifier(specifier: string): string {
  if (specifier.startsWith("file:")) return specifier;
  if (specifier.startsWith(".") || isAbsolute(specifier)) return pathToFileURL(resolve(specifier)).href;
  return specifier;
}
export async function loadForeignFunctions(program: Program, modules: ForeignModuleConfig): Promise<ForeignRegistry> {
  const declarations = readForeignDeclarations(program);
  const namespaces = new Map<string, Record<string, unknown>>();
  for (const declaration of declarations) {
    const specifier = modules[declaration.module];
    if (!specifier) throw new Error(`No module mapping configured for ${declaration.module}`);
    if (!namespaces.has(declaration.module)) namespaces.set(declaration.module, await import(moduleSpecifier(specifier)) as Record<string, unknown>);
  }
  const registry = new Map<string, ForeignFunction>();
  for (const declaration of declarations) {
    const namespace = namespaces.get(declaration.module)!;
    const fn = namespace[declaration.exportName];
    if (typeof fn !== "function") throw new Error(`Export ${declaration.exportName} not found in module ${declaration.module}`);
    registry.set(`${declaration.name}/${declaration.argumentTypes.length}`, fn as ForeignFunction);
  }
  return registry;
}
export function foreignFunctionKey(predicate: Predicate): string { return `${predicate.name}/${predicate.args.length}`; }

export interface ForeignPredicateDeclaration {
  readonly module: string;
  readonly name: string;
  readonly exportName: string;
  readonly argumentTypes: readonly string[];
  readonly argumentModes: readonly ForeignArgumentMode[];
  readonly pure: boolean;
  readonly deterministic: boolean;
}
export type ForeignArgumentMode = "any" | "in" | "out" | "inout";
export type ForeignPredicate = (args: readonly Term[]) => Iterable<readonly Term[]>;
export type ForeignPredicateRegistry = ReadonlyMap<string, ForeignPredicate>;

function foreignPredicateOptions(term:Term):{flags:Set<string>;exportName?:string;modes?:ForeignArgumentMode[]} {
  const parsed=optionNames(term,true);
  let modes:ForeignArgumentMode[]|undefined;
  for(const option of list(term,"foreign predicate options")){
    if(option.kind!=="compound"||option.functor!=="mode"||option.args.length!==1)continue;
    if(modes)throw new Error("Duplicate foreign predicate mode declaration");
    modes=list(option.args[0],"foreign predicate argument modes").map((item)=>{
      const value=atom(item,"foreign predicate argument mode");
      if(value!=="in"&&value!=="out"&&value!=="inout")throw new Error("Unsupported foreign predicate argument mode: "+value);
      return value;
    });
  }
  return {...parsed,...(modes?{modes}:{})};
}

export function readForeignPredicateDeclarations(program:Program):ForeignPredicateDeclaration[]{
  const declaredModules=new Set<string>();
  const declarations:ForeignPredicateDeclaration[]=[];
  const keys=new Set<string>();
  for(const directive of program.directives){
    if(directive.name==="foreign_module"){
      if(directive.args.length!==1)throw new Error("foreign_module/1 expected");
      declaredModules.add(atom(directive.args[0],"module name"));
      continue;
    }
    if(directive.name!=="foreign_predicate")continue;
    if(directive.args.length!==4)throw new Error("foreign_predicate/4 expected");
    const module=atom(directive.args[0],"logical module name");
    const name=atom(directive.args[1],"predicate name");
    const argumentTypes=list(directive.args[2],"predicate argument types").map(typeName);
    const predicateKey=name+"/"+argumentTypes.length;
    if(keys.has(predicateKey))throw new Error("Duplicate foreign predicate declaration: "+predicateKey);
    keys.add(predicateKey);
    const {flags,exportName,modes}=foreignPredicateOptions(directive.args[3]!);
    if(flags.has("async"))throw new Error("Asynchronous foreign predicates are not supported by this runtime");
    if(modes&&modes.length!==argumentTypes.length)throw new Error("Foreign predicate "+predicateKey+" mode count must match its arity");
    declarations.push({
      module,name,exportName:exportName??name,argumentTypes,
      argumentModes:modes??argumentTypes.map(()=>"any"),
      pure:flags.has("pure"),
      deterministic:!flags.has("nondeterministic")
    });
  }
  for(const declaration of declarations)if(!declaredModules.has(declaration.module))throw new Error(`Foreign module ${declaration.module} was not declared`);
  return declarations;
}
export async function loadForeignPredicates(program:Program,modules:ForeignModuleConfig):Promise<ForeignPredicateRegistry>{
  const declarations=readForeignPredicateDeclarations(program);
  const namespaces=new Map<string,Record<string,unknown>>();
  for(const declaration of declarations){
    const specifier=modules[declaration.module];
    if(!specifier)throw new Error(`No module mapping configured for ${declaration.module}`);
    if(!namespaces.has(declaration.module))namespaces.set(declaration.module,await import(moduleSpecifier(specifier)) as Record<string,unknown>);
  }
  const registry=new Map<string,ForeignPredicate>();
  for(const declaration of declarations){
    const namespace=namespaces.get(declaration.module)!;
    const predicate=namespace[declaration.exportName];
    if(typeof predicate!=="function")throw new Error(`Export ${declaration.exportName} not found in module ${declaration.module}`);
    registry.set(`${declaration.name}/${declaration.argumentTypes.length}`,predicate as ForeignPredicate);
  }
  return registry;
}
