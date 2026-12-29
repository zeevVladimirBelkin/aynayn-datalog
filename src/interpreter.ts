import { bindingsIdentity, termIdentity, type ArithmeticExpression, type Clause, type Goal, type Predicate, type Program, type Term } from "./ast.js";
import { parse } from "./parser.js";
import { lowerLanguageSyntax } from "./language.js";
import { emptyFDState, postFDConstraint, propagateFDConstraints, type FiniteDomainState } from "./constraints.js";
import { TermInterner } from "./term-interner.js";

export interface Substitution extends Iterable<[string, Term]> {
  readonly size: number;
  get(key: string): Term | undefined;
  has(key: string): boolean;
  set(key: string, value: Term): this;
  delete(key: string): boolean;
  clear(): void;
  keys(): IterableIterator<string>;
  values(): IterableIterator<Term>;
  entries(): IterableIterator<[string, Term]>;
  forEach(callbackfn: (value: Term, key: string, map: Substitution) => void, thisArg?: unknown): void;
}

interface VariableSlots {
  readonly indexes: Map<string, number>;
  readonly names: string[];
}

/**
 * Array-backed branch-local substitutions. Variable names are interned once
 * into a shared slot table; each branch stores only a compact value array.
 * This avoids allocating a Map entry for every binding while retaining the
 * familiar Map-like API used by arithmetic, constraints and foreign calls.
 */
export class PackedSubstitution implements Substitution {
  private boundCount: number;
  private readonly valuesBySlot: (Term | undefined)[];

  constructor(
    private readonly slots: VariableSlots = { indexes: new Map(), names: [] },
    values: (Term | undefined)[] = [],
    boundCount = 0
  ) {
    this.valuesBySlot = values;
    this.boundCount = boundCount;
  }

  get size(): number { return this.boundCount; }
  get [Symbol.toStringTag](): string { return "PackedSubstitution"; }

  has(name: string): boolean {
    const slot = this.slots.indexes.get(name);
    return slot !== undefined && this.valuesBySlot[slot] !== undefined;
  }

  get(name: string): Term | undefined {
    const slot = this.slots.indexes.get(name);
    return slot === undefined ? undefined : this.valuesBySlot[slot];
  }

  set(name: string, value: Term): this {
    let slot = this.slots.indexes.get(name);
    if (slot === undefined) {
      slot = this.slots.names.length;
      this.slots.indexes.set(name, slot);
      this.slots.names.push(name);
    }
    if (this.valuesBySlot[slot] === undefined) this.boundCount++;
    this.valuesBySlot[slot] = value;
    return this;
  }

  delete(name: string): boolean {
    const slot = this.slots.indexes.get(name);
    if (slot === undefined || this.valuesBySlot[slot] === undefined) return false;
    this.valuesBySlot[slot] = undefined;
    this.boundCount--;
    return true;
  }

  clear(): void {
    this.valuesBySlot.fill(undefined);
    this.boundCount = 0;
  }

  clone(): PackedSubstitution {
    // The registry is shared across sibling branches; only the dense binding
    // vector is copied. New variable slots are safely appended by any branch.
    return new PackedSubstitution(this.slots, this.valuesBySlot.slice(), this.boundCount);
  }

  *keys(): IterableIterator<string> {
    for (let slot = 0; slot < this.slots.names.length; slot++)
      if (this.valuesBySlot[slot] !== undefined) yield this.slots.names[slot]!;
  }

  *values(): IterableIterator<Term> {
    for (let slot = 0; slot < this.slots.names.length; slot++) {
      const value = this.valuesBySlot[slot];
      if (value !== undefined) yield value;
    }
  }

  *entries(): IterableIterator<[string, Term]> {
    for (let slot = 0; slot < this.slots.names.length; slot++) {
      const value = this.valuesBySlot[slot];
      if (value !== undefined) yield [this.slots.names[slot]!, value];
    }
  }

  [Symbol.iterator](): IterableIterator<[string, Term]> { return this.entries(); }

  forEach(callbackfn: (value: Term, key: string, map: Substitution) => void, thisArg?: unknown): void {
    for (const [key, value] of this) callbackfn.call(thisArg, value, key, this);
  }
}

export type SubstitutionStorageMode = "map" | "packed";
export function createSubstitution(mode: SubstitutionStorageMode = "map"): Substitution {
  return mode === "packed" ? new PackedSubstitution() : new Map<string, Term>();
}
export function cloneSubstitution(input: Substitution): Substitution {
  return input instanceof PackedSubstitution ? input.clone() : new Map(input);
}

/** Reusable scratch arrays for unification. The workspace is synchronous and
 * must not be shared by overlapping/re-entrant unification calls. */
export class UnificationWorkspace {
  readonly left: Term[] = [];
  readonly right: Term[] = [];
  readonly trailNames: string[] = [];
  readonly trailValues: (Term | undefined)[] = [];
  readonly trailHadValues: boolean[] = [];
  busy = false;

  push(left: Term, right: Term): void { this.left.push(left); this.right.push(right); }
  reset(): void {
    this.left.length = 0; this.right.length = 0;
    this.trailNames.length = 0; this.trailValues.length = 0; this.trailHadValues.length = 0;
    this.busy = false;
  }
}

export type Builtin = (args: readonly Term[], substitution: Substitution) => Iterable<Substitution>;
export interface QueryResult {
  readonly bindings: Readonly<Record<string, Term>>;
  /** Residual constructive disequalities, reified in the returned bindings. */
  readonly constraints?: readonly DisequalityConstraint[];
  readonly finiteDomains?: Readonly<Record<string, readonly number[]>>;
}
export interface InterpreterOptions { readonly maxDepth?: number; readonly maxSolutions?: number; readonly foreignFunctions?: ReadonlyMap<string, (...args: unknown[]) => unknown> }

function dereference(term: Term, substitution: Substitution): Term {
  let current = term;
  while (current.kind === "variable" && substitution.has(current.name)) current = substitution.get(current.name)!;
  return current;
}
function occurs(name: string, term: Term, substitution: Substitution): boolean {
  const value = dereference(term, substitution);
  if (value.kind === "variable") return value.name === name;
  if (value.kind === "compound") return value.args.some((x) => occurs(name, x, substitution));
  if (value.kind === "list") return value.items.some((x) => occurs(name, x, substitution)) || (value.tail ? occurs(name, value.tail, substitution) : false);
  return false;
}
export function unify(left: Term, right: Term, input: Substitution, workspace = new UnificationWorkspace()): Substitution | null {
  const substitution = cloneSubstitution(input);
  if (workspace.busy) throw new Error("Unification workspace is already in use");
  workspace.busy = true;
  workspace.push(left, right);
  return unifyPending(workspace, substitution);
}

/** Unify a complete tuple with one branch-local substitution copy. */
export function unifyTuple(left: readonly Term[], right: readonly Term[], input: Substitution,
    workspace = new UnificationWorkspace()): Substitution | null {
  if (left.length !== right.length) return null;
  const substitution = cloneSubstitution(input);
  if (workspace.busy) throw new Error("Unification workspace is already in use");
  workspace.busy = true;
  for (let i = left.length - 1; i >= 0; i--) workspace.push(left[i]!, right[i]!);
  return unifyPending(workspace, substitution);
}

/**
 * Unify against a columnar row by resolving each cell ID directly. This avoids
 * constructing a JavaScript tuple array (and its term references) for every
 * candidate row. The ID array is read synchronously before this call returns.
 */
export interface TermIdAccessor {
  readonly length: number;
  termIdAt(position: number): number;
}
export function unifyTupleFromIds(left: readonly Term[], rightIds: TermIdAccessor, interner: TermInterner,
    input: Substitution, workspace = new UnificationWorkspace()): Substitution | null {
  if (left.length !== rightIds.length) return null;
  const substitution = cloneSubstitution(input);
  if (workspace.busy) throw new Error("Unification workspace is already in use");
  workspace.busy = true;
  for (let i = left.length - 1; i >= 0; i--) workspace.push(left[i]!, interner.term(rightIds.termIdAt(i)));
  return unifyPending(workspace, substitution);
}

/** The hot loop uses parallel reusable stacks rather than allocating a pair
 * array for every compound/list child. A trail restores branch-local bindings
 * if any later pair fails, including when the input is a packed substitution. */
function unifyPending(workspace: UnificationWorkspace, substitution: Substitution): Substitution | null {
  const trailStart = workspace.trailNames.length;
  let success = false;
  try {
    while (workspace.left.length) {
      // Pop the parallel stacks directly: returning a tuple here would
      // allocate one short-lived pair object for every decomposed term.
      const a0 = workspace.left.pop()!;
      const b0 = workspace.right.pop()!;
      const a = dereference(a0, substitution), b = dereference(b0, substitution);
      if (a.kind === "variable") {
        if (b.kind === "variable" && a.name === b.name) continue;
        if (occurs(a.name, b, substitution)) return null;
        workspace.trailNames.push(a.name);
        workspace.trailValues.push(substitution.get(a.name));
        workspace.trailHadValues.push(substitution.has(a.name));
        substitution.set(a.name, b);
        continue;
      }
      if (b.kind === "variable") {
        if (occurs(b.name, a, substitution)) return null;
        workspace.trailNames.push(b.name);
        workspace.trailValues.push(substitution.get(b.name));
        workspace.trailHadValues.push(substitution.has(b.name));
        substitution.set(b.name, a);
        continue;
      }
      if (a.kind !== b.kind) return null;
      if (a.kind === "atom" && b.kind === "atom" && a.value === b.value) continue;
      if (a.kind === "string" && b.kind === "string" && a.value === b.value) continue;
      if (a.kind === "number" && b.kind === "number" && a.value === b.value) continue;
      if (a.kind === "reference" && b.kind === "reference" && a.type === b.type && a.id === b.id) continue;
      if (a.kind === "compound" && b.kind === "compound" && a.functor === b.functor && a.args.length === b.args.length) {
        for (let i = 0; i < a.args.length; i++) workspace.push(a.args[i]!, b.args[i]!);
        continue;
      }
      if (a.kind === "list" && b.kind === "list" && a.items.length === b.items.length && Boolean(a.tail) === Boolean(b.tail)) {
        for (let i = 0; i < a.items.length; i++) workspace.push(a.items[i]!, b.items[i]!);
        if (a.tail && b.tail) workspace.push(a.tail, b.tail);
        continue;
      }
      return null;
    }
    success = true;
    return substitution;
  } finally {
    if (!success) {
      for (let i = workspace.trailNames.length - 1; i >= trailStart; i--) {
        const name = workspace.trailNames[i]!;
        if (workspace.trailHadValues[i]) substitution.set(name, workspace.trailValues[i]!);
        else substitution.delete(name);
      }
    }
    workspace.reset();
  }
}
function freshTerm(term: Term, suffix: string): Term {
  if (term.kind === "variable") return { ...term, name: term.name === "_" ? `_anon${suffix}_${Math.random()}` : `${term.name}#${suffix}` };
  if (term.kind === "compound") return { ...term, args: term.args.map((x)=>freshTerm(x,suffix)) };
  if (term.kind === "list") return { ...term, items: term.items.map((x)=>freshTerm(x,suffix)), ...(term.tail ? {tail:freshTerm(term.tail,suffix)} : {}) };
  return term;
}
function freshClause(clause: Clause, id: number): Clause {
  const suffix = String(id);
  return { ...clause, head: { ...clause.head, args: clause.head.args.map((x)=>freshTerm(x,suffix)) }, body: clause.body.map((goal)=>freshGoal(goal,suffix)) };
}
function freshGoal(goal: Goal, suffix: string): Goal {
  const term = (x: Term) => freshTerm(x,suffix);
  switch(goal.kind) {
    case "call": return { kind:"call", predicate:{...goal.predicate,args:goal.predicate.args.map(term)} };
    case "not": return { kind:"not", goal:freshGoal(goal.goal,suffix) };
    case "unify": return { ...goal, left:term(goal.left), right:term(goal.right) };
    case "compare": return { ...goal, left:term(goal.left), right:term(goal.right) };
    case "is": return { ...goal, target:term(goal.target), expression:freshExpression(goal.expression,suffix) };
  }
}
function freshExpression(e: ArithmeticExpression, suffix: string): ArithmeticExpression {
  if (e.kind === "variable") return { ...e, name: `${e.name}#${suffix}` };
  if (e.kind === "call") return { ...e, args:e.args.map((x)=>freshTerm(x,suffix)) };
  if (e.kind === "binary") return { ...e, left:freshExpression(e.left,suffix), right:freshExpression(e.right,suffix) };
  if (e.kind === "unary") return { ...e, operand:freshExpression(e.operand,suffix) };
  return e;
}function numeric(term: Term, substitution: Substitution): number {
  const value = dereference(term, substitution);
  if (value.kind !== "number") throw new Error("Expected a bound numeric term");
  return value.value;
}
function termToJs(term:Term, substitution:Substitution):unknown {
  const value=reify(term,substitution);
  if(value.kind==="atom" || value.kind==="string")return value.value;
  if(value.kind==="number")return value.value;
  if(value.kind==="reference")return value.value;
  if(value.kind==="list")return value.items.map((x)=>termToJs(x,substitution));
  if(value.kind==="compound")return {functor:value.functor,args:value.args.map((x)=>termToJs(x,substitution))};
  throw new Error("Foreign function arguments must be ground");
}
export function evaluateArithmetic(e: ArithmeticExpression, s: Substitution, foreign:ReadonlyMap<string,(...args:unknown[])=>unknown> = new Map()): number {
  if (e.kind === "number") return e.value;
  if (e.kind === "variable") return numeric({kind:"variable",name:e.name},s);
  if (e.kind === "call") {
    const fn=foreign.get(`${e.name}/${e.args.length}`);
    if(!fn)throw new Error(`Foreign function ${e.name}/${e.args.length} is not registered`);
    const result=fn(...e.args.map((x)=>termToJs(x,s)));
    if(result && typeof result === "object" && "then" in result)throw new Error("Async foreign functions are not supported by the synchronous reference interpreter");
    if(typeof result!=="number" || !Number.isFinite(result))throw new Error(`Foreign function ${e.name} must return a finite number in an arithmetic expression`);
    return result;
  }
  if (e.kind === "unary") { const v=evaluateArithmetic(e.operand,s,foreign); return e.operator === "-" ? -v : v; }
  const a=evaluateArithmetic(e.left,s,foreign), b=evaluateArithmetic(e.right,s,foreign);
  if (e.operator === "+") return a+b; if (e.operator === "-") return a-b; if (e.operator === "*") return a*b;
  if (b === 0) throw new RangeError("Division by zero");
  return a/b;
}
export function isGround(term: Term, s: Substitution): boolean {
  const t=dereference(term,s);
  if (t.kind === "variable") return false;
  if (t.kind === "compound") return t.args.every((x)=>isGround(x,s));
  if (t.kind === "list") return t.items.every((x)=>isGround(x,s)) && (!t.tail || isGround(t.tail,s));
  return true;
}
export function reify(term: Term, s: Substitution): Term {
  const t=dereference(term,s);
  if (t.kind === "compound") return { ...t, args:t.args.map((x)=>reify(x,s)) };
  if (t.kind === "list") return { ...t, items:t.items.map((x)=>reify(x,s)), ...(t.tail ? {tail:reify(t.tail,s)} : {}) };
  return t;
}
export type DisequalityConstraint = readonly [Term, Term];

/** Add a constructive disequality. A potentially unifiable pair is delayed until
 * later bindings either make it definitely different or make the branch fail. */
export function addDisequalityConstraint(
  left: Term,
  right: Term,
  substitution: Substitution,
  constraints: readonly DisequalityConstraint[]
): readonly DisequalityConstraint[] | null {
  const a = reify(left, substitution), b = reify(right, substitution);
  if (termIdentity(a) === termIdentity(b)) return null;
  if (!unify(a, b, substitution)) return constraints;
  return [...constraints, [a, b] as const];
}

/** Propagate delayed disequalities after a substitution change. */
export function propagateDisequalityConstraints(
  constraints: readonly DisequalityConstraint[],
  substitution: Substitution
): readonly DisequalityConstraint[] | null {
  if(!constraints.length)return constraints;
  const pending: DisequalityConstraint[] = [];
  for (const [left, right] of constraints) {
    const a = reify(left, substitution), b = reify(right, substitution);
    if (termIdentity(a) === termIdentity(b)) return null;
    if (unify(a, b, substitution)) pending.push([a, b]);
  }
  return pending;
}
export class ReferenceInterpreter {
  private readonly index = new Map<string, Clause[]>();
  private readonly builtins = new Map<string, Builtin>();
  private freshId = 0;
  private readonly maxDepth: number;
  private readonly maxSolutions: number;
  private readonly foreignFunctions: ReadonlyMap<string, (...args: unknown[]) => unknown>;
  private readonly program: Program;
  constructor(program: Program, options: InterpreterOptions = {}) {
    this.program=lowerLanguageSyntax(program);
    this.maxDepth=options.maxDepth ?? 256; this.maxSolutions=options.maxSolutions ?? 10000; this.foreignFunctions=options.foreignFunctions ?? new Map();
    for (const clause of this.program.clauses) { const key=this.key(clause.head); const list=this.index.get(key) ?? []; list.push(clause); this.index.set(key,list); }
    this.installBuiltins();
  }
  registerBuiltin(name: string, arity: number, fn: Builtin): void { this.builtins.set(`${name}/${arity}`,fn); }
  query(goalSource: string): QueryResult[] {
    const parsedQuery=parse(`query_result :- ${goalSource}.`);
    const queryProgram=lowerLanguageSyntax({...parsedQuery,directives:this.program.directives});
    const goals=queryProgram.clauses[0]!.body;
    const variables=new Set<string>();
    const visit=(t:Term)=>{ if(t.kind==="variable" && t.name!=="_") variables.add(t.name); else if(t.kind==="compound") t.args.forEach(visit); else if(t.kind==="list") {t.items.forEach(visit); if(t.tail) visit(t.tail);} };
    for(const g of goals) this.visitGoal(g,visit);
    const results: QueryResult[]=[]; const seen=new Set<string>(); let count=0;
    for(const state of this.solve(goals,new Map(),0)) {
      if(count++ >= this.maxSolutions) throw new Error("Maximum query solution count exceeded");
      const s=state.substitution;
      const bindings:Record<string,Term>={}; for(const name of variables) { const value=reify({kind:"variable",name},s); if(value.kind!=="variable" || value.name!==name) bindings[name]=value; }
      const constraints=state.constraints.map(([left,right])=>[reify(left,s),reify(right,s)] as const);
      const key=bindingsIdentity(bindings)+"|"+JSON.stringify(constraints.map(([left,right])=>[termIdentity(left),termIdentity(right)]));
      const finiteDomains=Object.fromEntries(state.fd.domains);
      const fullKey=key+"|"+JSON.stringify(finiteDomains);
      if(!seen.has(fullKey)){seen.add(fullKey);results.push({bindings,...(constraints.length?{constraints}:{}),...(Object.keys(finiteDomains).length?{finiteDomains}:{})});}
    }
    return results;
  }
  private visitGoal(g:Goal, visit:(t:Term)=>void):void {
    if(g.kind==="call") g.predicate.args.forEach(visit);
    else if(g.kind==="not") this.visitGoal(g.goal,visit);
    else if(g.kind==="unify" || g.kind==="compare") {visit(g.left);visit(g.right);}
    else {visit(g.target); const walk=(e:ArithmeticExpression)=>{if(e.kind==="variable") visit({kind:"variable",name:e.name}); else if(e.kind==="binary"){walk(e.left);walk(e.right);} else if(e.kind==="unary") walk(e.operand); else if(e.kind==="call") e.args.forEach(visit);};walk(g.expression);}
  }
  private *solve(goals:readonly Goal[], substitution:Substitution, depth:number, constraints:readonly DisequalityConstraint[]=[], fd:FiniteDomainState=emptyFDState):Iterable<{readonly substitution:Substitution;readonly constraints:readonly DisequalityConstraint[];readonly fd:FiniteDomainState}> {
    if(depth>this.maxDepth) throw new Error("Maximum evaluation depth exceeded (possible recursion cycle)");
    if(!goals.length) { yield {substitution,constraints,fd}; return; }
    const [goal,...rest]=goals;
    if (!goal) return;
    if(goal.kind==="unify") {
      const s=unify(goal.left,goal.right,substitution),pending=s&&propagateDisequalityConstraints(constraints,s),nextFD=s&&pending&&propagateFDConstraints(fd,s);
      if(s&&pending&&nextFD) yield* this.solve(rest,s,depth,pending,nextFD); return;
    }
    if(goal.kind==="compare") {
      const a=reify(goal.left,substitution), b=reify(goal.right,substitution);
      if(goal.operator==="=") {const s=unify(a,b,substitution),pending=s&&propagateDisequalityConstraints(constraints,s),nextFD=s&&pending&&propagateFDConstraints(fd,s); if(s&&pending&&nextFD) yield* this.solve(rest,s,depth,pending,nextFD); return;}
      if(goal.operator==="\\=") {if(!unify(a,b,substitution)) yield* this.solve(rest,substitution,depth,constraints); return;}
      if(!isGround(a,substitution)||!isGround(b,substitution)) throw new Error("Comparison operands must be ground");
      const av=numeric(a,substitution), bv=numeric(b,substitution);
      const ok=goal.operator==="<"?av<bv:goal.operator==="=<"?av<=bv:goal.operator===">"?av>bv:av>=bv;
      if(ok) yield* this.solve(rest,substitution,depth,constraints); return;
    }
    if(goal.kind==="is") {
      const value=evaluateArithmetic(goal.expression,substitution,this.foreignFunctions),s=unify(goal.target,{kind:"number",value},substitution),pending=s&&propagateDisequalityConstraints(constraints,s),nextFD=s&&pending&&propagateFDConstraints(fd,s); if(s&&pending&&nextFD) yield* this.solve(rest,s,depth,pending,nextFD); return;
    }
    if(goal.kind==="not") {
      if(!this.goalVariablesGround(goal.goal,substitution)) throw new Error("Negation requires all variables to be ground (safe negation)");
      const iterator=this.solve([goal.goal],new Map(substitution),depth+1,constraints,fd)[Symbol.iterator]();
      if(iterator.next().done) yield* this.solve(rest,substitution,depth,constraints,fd);
      return;
    }
    const predicate=goal.predicate; const key=this.key(predicate);
    if(key==="dif/2") {
      const pending=addDisequalityConstraint(predicate.args[0]!,predicate.args[1]!,substitution,constraints);
      if(pending) yield* this.solve(rest,substitution,depth,pending);
      return;
    }
    if(key==="labeling/1") {
      const list=predicate.args[0]!;
      if(list.kind!=="list"||list.tail)throw new Error("labeling/1 expects a proper list of finite-domain variables");
      const label=function*(index:number,s:Substitution,d:FiniteDomainState):Iterable<{substitution:Substitution;fd:FiniteDomainState}> {
        if(index>=list.items.length){yield {substitution:s,fd:d};return;}
        const value=reify(list.items[index]!,s);
        if(value.kind==="number"){yield* label(index+1,s,d);return;}
        if(value.kind!=="variable")throw new Error("labeling/1 accepts only integer variables");
        const domain=d.domains.get(value.name);if(!domain)throw new Error("labeling/1 variable has no finite domain: "+value.name);
        for(const n of domain){
          const next=unify(value,{kind:"number",value:n},s),pending=next&&propagateDisequalityConstraints(constraints,next),nextFD=next&&pending&&propagateFDConstraints(d,next);
          if(next&&pending&&nextFD)yield* label(index+1,next,nextFD);
        }
      };
      for(const result of label(0,substitution,fd))yield* this.solve(rest,result.substitution,depth,constraints,result.fd);
      return;
    }
    if(["in/2","all_different/1","fd_eq/2","fd_neq/2","fd_lt/2","fd_le/2","fd_gt/2","fd_ge/2","fd_add/3","fd_sub/3","fd_mul/3"].includes(key)) {
      const next=postFDConstraint(predicate.name,predicate.args,substitution,fd);
      if(next)yield* this.solve(rest,substitution,depth,constraints,next);
      return;
    }
    const builtin=this.builtins.get(key);
    if(builtin) { for(const s of builtin(predicate.args,substitution)) {const pending=propagateDisequalityConstraints(constraints,s),nextFD=pending&&propagateFDConstraints(fd,s);if(pending&&nextFD)yield* this.solve(rest,s,depth,pending,nextFD);} return; }
    for(const clause of this.index.get(key) ?? []) {
      const fresh=freshClause(clause,++this.freshId);
      let s:Substitution|null=new Map(substitution);
      for(let i=0;i<predicate.args.length && s;i++) s=unify(predicate.args[i]!,fresh.head.args[i]!,s);
      const pending=s&&propagateDisequalityConstraints(constraints,s),nextFD=s&&pending&&propagateFDConstraints(fd,s);
      if(s&&pending&&nextFD) yield* this.solve([...fresh.body,...rest],s,depth+1,pending,nextFD);
    }
  }
  private goalVariablesGround(goal:Goal,s:Substitution):boolean {
    let ground=true; this.visitGoal(goal,(t)=>{if(!isGround(t,s)) ground=false;}); return ground;
  }
  private key(p:Predicate):string { return `${p.name}/${p.args.length}`; }
  private installBuiltins():void {
    this.registerBuiltin("true",0,(_args,s)=>[s]);
    this.registerBuiltin("fail",0,()=>[]);
    this.registerBuiltin("=",2,(a,s)=>{const result=unify(a[0]!,a[1]!,s);return result?[result]:[];});
    this.registerBuiltin("member",2,(a,s)=>{
      const list=reify(a[1]!,s); if(list.kind!=="list") throw new Error("member/2 currently expects a list");
      const out:Substitution[]=[]; for(const item of list.items){const next=unify(a[0]!,item,s);if(next)out.push(next);} return out;
    });
  }
}
export function run(programSource:string, goalSource:string, options?:InterpreterOptions):QueryResult[] {
  return new ReferenceInterpreter(parse(programSource),options).query(goalSource);
}
