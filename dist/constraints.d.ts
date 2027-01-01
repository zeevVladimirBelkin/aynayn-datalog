import { type Term } from "./ast.js";
import type { Substitution } from "./interpreter.js";
export type FDRelation = {
    readonly name: "eq" | "neq" | "lt" | "le" | "gt" | "ge" | "add" | "sub" | "mul";
    readonly args: readonly Term[];
};
export interface FiniteDomainState {
    readonly domains: ReadonlyMap<string, readonly number[]>;
    readonly relations: readonly FDRelation[];
    readonly allDifferent: readonly (readonly Term[])[];
}
export declare const emptyFDState: FiniteDomainState;
export declare function postFDConstraint(name: string, args: readonly Term[], s: Substitution, state: FiniteDomainState): FiniteDomainState | null;
export declare function propagateFDConstraints(state: FiniteDomainState, s: Substitution): FiniteDomainState | null;
//# sourceMappingURL=constraints.d.ts.map