import { type ExternalReferenceTerm, type Term } from "./ast.js";
/** Values used by language-specific morphological feature maps. */
export type MorphFeatureValue = string | number | boolean | null | readonly MorphFeatureValue[];
/**
 * Language-neutral container for one candidate interpretation of a token.
 * Language-specific categories belong in features (e.g. case, state, binyan,
 * stem_class, person, aspect), not in the core schema.
 */
export interface MorphAnalysisData {
    readonly id: string;
    readonly token: ExternalReferenceTerm<"token">;
    readonly language: string;
    readonly lemma?: string;
    readonly partOfSpeech?: string;
    readonly features: Readonly<Record<string, MorphFeatureValue>>;
    readonly source?: string;
}
export type MorphAnalysisRef = ExternalReferenceTerm<"morph_analysis">;
/** Creates an immutable, typed reference to a candidate morphological analysis. */
export declare function createMorphAnalysis(data: MorphAnalysisData): MorphAnalysisRef;
/**
 * Relational FFI predicate ref_field(Reference, Field, Value).
 *
 * With Field bound it reads one own enumerable data property. With Field
 * unbound it enumerates own enumerable data properties. Accessors and
 * inherited properties are deliberately ignored, so reading a field never
 * invokes application getters or walks a prototype chain.
 */
export declare function referenceField(args: readonly Term[]): Iterable<readonly Term[]>;
/**
 * Relational projection ref_fields(Reference, Names, Values).
 * Names is a ground list of atom/string keys; Values is a values(...)
 * compound containing the corresponding Datalog terms. The compound permits
 * heterogeneous values. The row succeeds only when every requested own data
 * property exists. Accessors and inherited properties are never evaluated.
 */
export declare function referenceFields(args: readonly Term[]): Iterable<readonly Term[]>;
//# sourceMappingURL=references.d.ts.map