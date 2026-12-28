% SPDX-License-Identifier: CPAL-1.0
%
% The contents of this file are subject to the Common Public Attribution
% License Version 1.0 (the “License”); you may not use this file except in
% compliance with the License. You may obtain a copy of the License at
% https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla
% Public License Version 1.1 but Sections 14 and 15 have been added to cover
% use of software over a computer network and provide for limited attribution
% for the Original Developer.
% In addition, Exhibit A has been modified to be consistent with Exhibit B.
%
% Software distributed under the License is distributed on an “AS IS” basis,
% WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for
% the specific language governing rights and limitations under the License.
%
% The Original Code is AynAyn Lookup.
% The Initial Developer of the Original Code is Zeev Belkin. All portions of
% the code written by Zeev Belkin are Copyright (c) 2009, 2010, 2011, 2026
% Zeev Belkin. All Rights Reserved.
%
% Urban Palestinian pronunciation rules for AynAyn.
% Lexical facts are deliberately conservative; the runtime supplies token,
% point, article and morphology facts from the existing MSA analysis.
% Static lexical inventories are maintained in facts/*.json. See facts/README.md for provenance.

:- foreign_module(morphology).
:- foreign_predicate(morphology, ref_field, [ref(any), atom, term],
    [pure, nondeterministic, mode([in, out, out]), export(referenceField)]).
:- foreign_predicate(morphology, ref_fields, [ref(any), list(atom), term],
    [pure, mode([in, in, out]), export(referenceFields)]).
:- predicate_type(token_ref, [ref(token)]).
:- predicate_type(analysis, [ref(morph_analysis)]).

% The host supplies one opaque token reference per source character. Character
% observations are plain immutable snapshots, so the generic field reader does
% not need to invoke getters on AynAyn's CharacterAttributes objects.
token(P, Letter) :- token_ref(P), ref_field(P, letter, Letter).
feature(P, Feature) :-
    token_ref(P), ref_field(P, features, Features),
    ref_field(Features, Feature, true).

analysis_pos(Id, Pos) :- analysis(Id), ref_field(Id, partOfSpeech, Pos).
analysis_features(Id, Features) :- analysis(Id), ref_field(Id, features, Features).
analysis_feature(Id, Name, Value) :- analysis_features(Id, Features), ref_field(Features, Name, Value).
analysis_state(Id, State) :- analysis_feature(Id, state, State).
analysis_lemma(Id, Lemma) :- analysis(Id), ref_field(Id, lemma, Lemma).
analysis_pattern(Id, Pattern) :- analysis_feature(Id, pattern, Pattern).
analysis_suffix(Id, Suffix) :- analysis_feature(Id, suffix, Suffix).
analysis_prefix(Id, Prefix) :- analysis_feature(Id, prefix, Prefix).
analysis_stem(Id, Stem) :- analysis_feature(Id, stem, Stem).
analysis_root(Id, Root) :- analysis_feature(Id, root, Root).
analysis_pronoun(Id, Pronoun) :- analysis_feature(Id, pronoun, Pronoun).
analysis_has_article(Id) :- analysis_feature(Id, has_article, true).


consonant_exception_for(Stem, Letter) :- consonant_exception(Stem, Letter, Output, Latin).

analysis_exists :- analysis(Analysis).

% Per-mark MSA provenance. A deterministic phonetic rule may rely only on
% source harakat or the unconditional first stage, never a model-only guess.
reliable_vowel(P, V) :- vowel_source(P, V, "original").
reliable_vowel(P, V) :- vowel_source(P, V, "unconditional").
% Statistical marks are admitted only when their calibrated support reaches
% the same threshold used by the MSA restoration filter.
reliable_vowel(P, V) :- high_confidence_vowel(P, V).
computed_vowel(P, V) :- vowel_source(P, V, "statistical").
computed_vowel(P, V) :- vowel_source(P, V, "predicted").
computed_vowel(P, V) :- vowel_source(P, V, "rawi_confirmed").
computed_vowel(P, V) :- vowel_source(P, V, "rawi_unfiltered").
reliable_sukun(P) :- sukun_source(P, "original").
reliable_sukun(P) :- sukun_source(P, "unconditional").
computed_sukun(P) :- sukun_source(P, "statistical").
computed_sukun(P) :- sukun_source(P, "predicted").
computed_sukun(P) :- sukun_source(P, "rawi_confirmed").
computed_sukun(P) :- sukun_source(P, "rawi_unfiltered").
unambiguous_vowel(P, "a") :- reliable_vowel(P, "a"), not reliable_vowel(P, "i"), not reliable_vowel(P, "u").
unambiguous_vowel(P, "i") :- reliable_vowel(P, "i"), not reliable_vowel(P, "a"), not reliable_vowel(P, "u").
unambiguous_vowel(P, "u") :- reliable_vowel(P, "u"), not reliable_vowel(P, "a"), not reliable_vowel(P, "i").

valid_absolute_state_analysis(Id) :- analysis_state(Id, "definite").
valid_absolute_state_analysis(Id) :- analysis_state(Id, "indefinite").
invalid_absolute_state_analysis :-
    analysis(Id), not valid_absolute_state_analysis(Id).
absolute_state :- syntax_absolute_state.
absolute_state :- analysis_exists, not invalid_absolute_state_analysis,
    not syntax_construct_state, not syntax_ambiguous_state, not syntax_unknown_state.
valid_construct_state_analysis(Id) :- analysis_state(Id, "construct").
invalid_construct_state_analysis :-
    analysis(Id), not valid_construct_state_analysis(Id).
construct_state :- analysis_exists, not invalid_construct_state_analysis,
    not syntax_absolute_state, not syntax_ambiguous_state, not syntax_unknown_state.
construct_state :- syntax_construct_state.
ta_marbuta_state(P, "never") :-
    last(P), token(P, "ة"), ta_marbuta_system("invariant-h").
ta_marbuta_state(P, "pronounced") :-
    last(P), token(P, "ة"), ta_marbuta_system("alternating"), construct_state.
ta_marbuta_state(P, "silent") :-
    last(P), token(P, "ة"), ta_marbuta_system("alternating"), absolute_state.

lemma_candidate(Lemma) :- analysis_lemma(Id, Lemma).
invalid_lemma_analysis(Lemma) :-
    lemma_candidate(Lemma), analysis(Id), not analysis_lemma(Id, Lemma).
confirmed_lemma(Lemma) :- lemma_candidate(Lemma), not invalid_lemma_analysis(Lemma).
stem_candidate(Stem) :- analysis_stem(Id, Stem).
invalid_stem_analysis(Stem) :-
    stem_candidate(Stem), stem_candidate(OtherStem), OtherStem \= Stem.
confirmed_stem(Stem) :- stem_candidate(Stem), not invalid_stem_analysis(Stem).
stem(Stem) :- confirmed_stem(Stem).

valid_regular_feminine_ending_analysis(Id) :-
    analysis(Id), analysis_pos(Id, Pos), nominal_pos(Pos),
    analysis_features(Id, Features),
    ref_fields(Features, [gender, number, pronoun], values("feminine", "singular", "none")).
invalid_regular_feminine_ending_analysis :-
    analysis(Id), not valid_regular_feminine_ending_analysis(Id).
confirmed_regular_feminine_ending :- analysis_exists, not invalid_regular_feminine_ending_analysis.
regular_feminine_ending :- confirmed_regular_feminine_ending.
regular_feminine_ending :- no_analyses, last(P), token(P, "ة").

valid_masculine_possessive_analysis(Id) :-
    analysis(Id), analysis_pos(Id, Pos), nominal_pos(Pos),
    analysis_features(Id, Features), ref_fields(Features, [pronoun], values("ه")).
invalid_masculine_possessive_analysis :-
    analysis(Id), not valid_masculine_possessive_analysis(Id).
confirmed_3ms_suffix :- analysis_exists, not invalid_masculine_possessive_analysis.

valid_regular_feminine_analysis(Id) :-
    analysis(Id), analysis_pos(Id, Pos), nominal_pos(Pos),
    analysis_features(Id, Features),
    ref_fields(Features, [gender, number, derivation, pronoun],
        values("feminine", "singular", "nisba", "none")).
valid_regular_feminine_analysis(Id) :-
    analysis(Id), analysis_pos(Id, Pos), nominal_pos(Pos),
    analysis_features(Id, Features),
    ref_fields(Features, [gender, number, derivation, root_exists, root_starts_waw, pronoun],
        values("feminine", "singular", "participle", true, false, "none")).
valid_regular_feminine_analysis(Id) :-
    analysis(Id), analysis_pos(Id, Pos), nominal_pos(Pos),
    analysis_features(Id, Features),
    ref_fields(Features, [gender, number, derivation, root_exists, root_starts_waw, pronoun],
        values("feminine", "singular", "place", true, false, "none")).
invalid_regular_feminine_analysis :-
    analysis(Id), not valid_regular_feminine_analysis(Id).
regular_feminine :- analysis_exists, not invalid_regular_feminine_analysis.

valid_nominal_case_analysis(Id) :-
    analysis(Id), analysis_pos(Id, Pos), nominal_pos(Pos),
    analysis_features(Id, Features),
    ref_fields(Features, [pronoun, inflectable, has_cases], values("none", true, true)).
invalid_nominal_case_analysis :-
    analysis(Id), not valid_nominal_case_analysis(Id).
nominal_case :- analysis_exists, not invalid_nominal_case_analysis.

valid_perfect_3ms_analysis(Id) :-
    analysis(Id), analysis_pos(Id, "verb"), analysis_features(Id, Features),
    ref_fields(Features, [gender, number, pronoun, aspect, person],
        values("masculine", "singular", "none", "perfect", "3")).
invalid_perfect_3ms_analysis :-
    analysis(Id), not valid_perfect_3ms_analysis(Id).
perfect_3ms :- analysis_exists, not invalid_perfect_3ms_analysis.

masculine_possessive :- confirmed_3ms_suffix.
masculine_possessive :- word(Word), masculine_possessive_form(Word).

fallback_article(Alif) :- candidate_article, fallback_stem(Stem),
    first(Alif), token(Alif, "ا"), next(Alif, Lam), token(Lam, "ل"),
    next(Lam, StemStart), token(StemStart, Letter), moon_letter(Letter),
    imala_stem(Stem).
fallback_article(Alif) :- candidate_article, fallback_stem(Stem),
    first(Alif), token(Alif, "ا"), next(Alif, Lam), token(Lam, "ل"),
    next(Lam, StemStart), token(StemStart, Letter), moon_letter(Letter),
    common_article_noun(Stem).
fallback_article_found :- fallback_article(P).
article(unprefixed, P) :- fallback_article(P).

stem(Stem) :- base_stem(Stem), not fallback_article_found, not masculine_possessive.
stem(Stem) :- base_stem_without_suffix(Stem), not fallback_article_found, masculine_possessive.
stem(Stem) :- fallback_stem(Stem), fallback_article_found, not masculine_possessive.
stem(Stem) :- fallback_stem_without_suffix(Stem), fallback_article_found, masculine_possessive.
stem_position(Relative, Position) :- base_stem_position(Relative, Position), not fallback_article_found.
stem_position(Relative, Position) :- fallback_stem_position(Relative, Position), fallback_article_found.

article_nominal :- article(unprefixed, Unused81), regular_feminine.
article_nominal :- article(unprefixed, Unused82), no_analyses, stem(Stem), imala_stem(Stem).
article_nominal :- article(unprefixed, Unused83), no_analyses, stem(Stem), common_article_noun(Stem).

% Datalog decisions. The host supplies opaque token/analysis references,
% positional relations and per-mark provenance; the rules inspect snapshots
% through ref_field/3 and return the same token references as actions.
consonant_action(P, Letter, Latin, "urban-consonant-reflex") :-
    token(P, Letter), stem_position(Relative, P), stem(Stem), inherited_stem(Stem),
    consonant_reflex(Letter, Unused84, Latin),
    not consonant_exception_for(Stem, Letter).
consonant_action(P, Output, Latin, "urban-consonant-reflex") :-
    token(P, Letter), stem_position(Relative, P), word(Word),
    consonant_exception(Word, Letter, Output, Latin).
consonant_action(P, Output, Latin, "urban-consonant-reflex") :-
    token(P, Letter), stem_position(Relative, P), base_stem(Stem),
    consonant_exception(Stem, Letter, Output, Latin).
consonant_action(P, Output, Latin, "urban-consonant-reflex") :-
    token(P, Letter), stem_position(Relative, P), stem(Stem),
    consonant_exception(Stem, Letter, Output, Latin).
consonant_action(P, "ج", "ž", "urban-jim-zh") :-
    option(jim_as_zh), stem_position(Relative, P), token(P, "ج").

lexical_short_e_action(P) :-
    stem(Stem), short_e_stem(Stem, Relative), stem_position(Relative, P),
    feature(P, single_kasrah), feature(P, no_shadda).

lexical_long_i_action(Owner) :-
    stem("جزيرة"), stem_position(1, Owner), stem_position(2, Mater),
    token(Mater, "ي"), next(Owner, Mater),
    feature(Owner, no_sounding_vowel), feature(Owner, no_sukoon),
    feature(Owner, no_tanwin), feature(Owner, no_shadda),
    feature(Mater, no_sounding_vowel), feature(Mater, no_sukoon),
    feature(Mater, no_shadda), feature(Mater, no_hamza).

confirmed_ay(P, Q) :-
    next(P, Q), token(Q, "ي"), feature(P, single_fatha),
    unambiguous_vowel(P, "a"), feature(Q, sukoon), reliable_sukun(Q),
    feature(Q, no_shadda), feature(Q, no_hamza), feature(Q, no_dead_mother).
confirmed_aw(P, Q) :-
    next(P, Q), token(Q, "و"), feature(P, single_fatha),
    unambiguous_vowel(P, "a"), feature(Q, sukoon), reliable_sukun(Q),
    feature(Q, no_shadda), feature(Q, no_hamza), feature(Q, no_dead_mother).
confirmed_mater(Q) :-
    previous(Q, P), token(Q, "ا"), feature(Q, bare_mater), unambiguous_vowel(P, "a").
confirmed_mater(Q) :-
    previous(Q, P), token(Q, "ي"), feature(Q, bare_mater), unambiguous_vowel(P, "i").
confirmed_mater(Q) :-
    previous(Q, P), token(Q, "و"), feature(Q, bare_mater), unambiguous_vowel(P, "u").

vowel_action(P, "e", "diphthong-monophthongization", "a", true) :-
    stem(Stem), diphthong_stem(Stem), stem_position(Relative, P),
    confirmed_ay(P, Q), next(Q, R).
vowel_action(P, "o", "diphthong-monophthongization", "a", true) :-
    stem(Stem), diphthong_stem(Stem), stem_position(Relative, P),
    confirmed_aw(P, Q), next(Q, R).
vowel_action(P, "e", "diphthong-monophthongization", "i", true) :-
    stem(Stem), explicit_monophthong_stem(Stem), stem_position(Relative, P),
    next(P, Q), token(Q, "ي"), next(Q, R),
    reliable_vowel(P, "i"), confirmed_mater(Q).
vowel_action(P, "o", "diphthong-monophthongization", "u", true) :-
    stem(Stem), explicit_monophthong_stem(Stem), stem_position(Relative, P),
    next(P, Q), token(Q, "و"), next(Q, R),
    reliable_vowel(P, "u"), confirmed_mater(Q).

% R16: restore a lexical glide only when every MSA analysis agrees on its
% lemma and the unpointed carrier is otherwise compatible with that glide.
vowel_action(P, "e", "diphthong-monophthongization", "a", true) :-
    stem(Stem), lexical_diphthong(Stem, "ay"), confirmed_stem(Stem),
    stem_position(Relative, P), next(P, Q), token(Q, "ي"),
    feature(P, single_fatha), unambiguous_vowel(P, "a"),
    feature(Q, bare_mater), feature(Q, no_shadda), feature(Q, no_hamza).
vowel_action(P, "o", "diphthong-monophthongization", "a", true) :-
    stem(Stem), lexical_diphthong(Stem, "aw"), confirmed_stem(Stem),
    stem_position(Relative, P), next(P, Q), token(Q, "و"),
    feature(P, single_fatha), unambiguous_vowel(P, "a"),
    feature(Q, bare_mater), feature(Q, no_shadda), feature(Q, no_hamza).

long_vowel_carrier(P) :-
    previous(P, Owner), token(P, "ا"), feature(P, bare_mater), reliable_vowel(Owner, "a").
long_vowel_carrier(P) :-
    previous(P, Owner), token(P, "ي"), feature(P, bare_mater), reliable_vowel(Owner, "i").
long_vowel_carrier(P) :-
    previous(P, Owner), token(P, "و"), feature(P, bare_mater), reliable_vowel(Owner, "u").

vowel_action(Prev, "o", "masculine-possessive-suffix", "u", false) :-
    masculine_possessive, last(Last), token(Last, "ه"),
    previous(Last, Prev), feature(Last, single_damma), unambiguous_vowel(Last, "u"),
    not long_vowel_carrier(Prev).
vowel_action(Prev, "o", "masculine-possessive-suffix", "", false) :-
    masculine_possessive, last(Last), token(Last, "ه"),
    previous(Last, Prev), feature(Last, no_sounding_vowel), feature(Last, no_sukoon),
    not long_vowel_carrier(Prev).
suffix_action(Last) :-
    masculine_possessive, last(Last), token(Last, "ه"),
    previous(Last, Prev), feature(Last, single_damma), unambiguous_vowel(Last, "u"),
    not long_vowel_carrier(Prev).
suffix_action(Last) :-
    masculine_possessive, last(Last), token(Last, "ه"),
    previous(Last, Prev), feature(Last, no_sounding_vowel), feature(Last, no_sukoon),
    not long_vowel_carrier(Prev).

short_o_owner(P) :- feature(P, single_damma).
short_o_owner(P) :-
    feature(P, no_sounding_vowel), feature(P, no_sukoon),
    feature(P, no_tanwin), feature(P, no_hamza).
short_o_waw(P) :-
    feature(P, no_shadda), feature(P, no_hamza),
    feature(P, no_madda), feature(P, no_madda_above),
    feature(P, no_dead_mother).
short_o_action(Owner, Waw, "final-short-o", "u") :-
    stem(Stem), final_short_o_stem(Stem),
    last(Waw), previous(Waw, Owner), token(Waw, "و"),
    short_o_owner(Owner), short_o_waw(Waw).
short_o_action(Owner, Waw, "final-short-o", "") :-
    stem(Stem), final_short_o_stem(Stem),
    last(Waw), previous(Waw, Owner), token(Waw, "و"),
    feature(Owner, no_sounding_vowel), feature(Owner, no_sukoon),
    feature(Owner, no_tanwin), feature(Owner, no_hamza),
    short_o_waw(Waw).
short_o_action(Owner, Waw, "medial-short-o", "u") :-
    stem(Stem), medial_short_o_stem(Stem, OwnerRelative, WawRelative),
    stem_position(OwnerRelative, Owner), stem_position(WawRelative, Waw),
    token(Waw, "و"), short_o_owner(Owner), short_o_waw(Waw).
short_o_action(Owner, Waw, "medial-short-o", "") :-
    stem(Stem), medial_short_o_stem(Stem, OwnerRelative, WawRelative),
    stem_position(OwnerRelative, Owner), stem_position(WawRelative, Waw),
    token(Waw, "و"),
    feature(Owner, no_sounding_vowel), feature(Owner, no_sukoon),
    feature(Owner, no_tanwin), feature(Owner, no_hamza),
    short_o_waw(Waw).

front_r(Last, Prev) :-
    previous(Last, Prev), token(Prev, "ر"),
    previous(Prev, Yud), token(Yud, "ي"),
    previous(Yud, Owner), feature(Owner, single_kasrah),
    feature(Yud, no_shadda), feature(Yud, no_sounding_vowel),
    feature(Yud, no_hamza).
front_r(Last, Prev) :-
    previous(Last, Prev), token(Prev, "ر"),
    previous(Prev, Yud), token(Yud, "ي"),
    previous(Yud, Owner), lexical_long_i_action(Owner),
    feature(Yud, no_shadda), feature(Yud, no_sounding_vowel),
    feature(Yud, no_hamza).

lexical_feminine_imala(Prev) :-
    stem(Stem), imala_stem(Stem), not imala_exception(Stem),
    last(Last), token(Last, "ة"), previous(Last, Prev),
    not token(Prev, "ر").
lexical_feminine_imala(Prev) :-
    stem(Stem), imala_stem(Stem), not imala_exception(Stem),
    last(Last), token(Last, "ة"), front_r(Last, Prev).

feminine_suffix_vowel(P, "a") :- feature(P, single_fatha).
feminine_suffix_vowel(P, "i") :- feature(P, single_kasrah).
feminine_suffix_vowel(P, "") :- feature(P, unknown_vowel).

feminine_imala_action(Prev, From) :-
    lexical_feminine_imala(Prev), feminine_suffix_vowel(Prev, From).
feminine_imala_action(Prev, "a") :-
    regular_feminine, stem(Stem), not imala_exception(Stem),
    last(Last), token(Last, "ة"), previous(Last, Prev),
    feature(Prev, single_fatha), previous(Last, Before),
    token(Before, Letter), front_consonant(Letter).
feminine_imala_action(Prev, "i") :-
    regular_feminine, stem(Stem), not imala_exception(Stem),
    last(Last), token(Last, "ة"), previous(Last, Prev),
    feature(Prev, single_kasrah), previous(Last, Before),
    token(Before, Letter), front_consonant(Letter).
feminine_imala_action(Prev, "a") :-
    stem(Stem), not imala_exception(Stem),
    last(Last), token(Last, "ة"), previous(Last, Prev),
    feature(Prev, single_kasrah), previous(Last, Before),
    token(Before, Letter), front_consonant(Letter).
feminine_imala_action(Prev, "i") :-
    stem(Stem), not imala_exception(Stem),
    last(Last), token(Last, "ة"), previous(Last, Prev),
    feature(Prev, single_kasrah), front_r(Last, Prev).

vowel_action(Prev, "e", "feminine-imala", From, false) :-
    feminine_imala_action(Prev, UnusedFrom), vowel(Prev, From),
    unambiguous_vowel(Prev, From), not feminine_lexical_override.
vowel_action(Prev, "e", "feminine-imala", From, false) :-
    lexical_feminine_imala(Prev), feminine_suffix_vowel(Prev, From),
    not feminine_lexical_override.

special_feminine_ara :-
    regular_feminine_ending,
    last(Last), token(Last, "ة"), previous(Last, R), token(R, "ر"),
    previous(R, Alif), token(Alif, "ا"), confirmed_mater(Alif).
special_feminine_ura :-
    regular_feminine_ending,
    last(Last), token(Last, "ة"), previous(Last, R), token(R, "ر"),
    previous(R, Waw), token(Waw, "و"), confirmed_mater(Waw).
% Tāʾ marbūṭa is retained by default. Do not infer deletion from absolute state.
% Any dialect-specific idafa exception must be lexical and independently evidenced.

candidate_vowel(P, "a", "R13") :-
    stem(Stem), feminine_lexical_vowel(Stem, "a"),
    last(Last), token(Last, "ة"), previous(Last, P).
candidate_vowel(P, "a", "R11") :-
    special_feminine_ara,
    last(Last), previous(Last, P), not feminine_lexical_override.
candidate_vowel(P, "a", "R12") :-
    special_feminine_ura,
    last(Last), previous(Last, P), not feminine_lexical_override.
candidate_vowel(P, "e", "R09") :-
    regular_feminine_ending, not special_feminine_ara,
    not special_feminine_ura, not feminine_lexical_override,
    stem(Stem), not imala_exception(Stem),
    last(Last), token(Last, "ة"), previous(Last, P),
    token(P, Letter), imala_trigger(Letter).
candidate_vowel(P, "a", "R10") :-
    regular_feminine_ending, not special_feminine_ara,
    not special_feminine_ura, not feminine_lexical_override,
    stem(Stem), not imala_exception(Stem),
    last(Last), token(Last, "ة"), previous(Last, P),
    token(P, Letter), imala_blocker(Letter).
feminine_lexical_override :-
    stem(Stem), feminine_lexical_vowel(Stem, Vowel).

vowel_action(P, To, Rule, From, false) :-
    candidate_vowel(P, To, Rule), vowel(P, From), unambiguous_vowel(P, From).
% A confirmed regular feminine formation supplies independent evidence for
% imala when the source vowel is unwritten or only proposed by the vocalizer.
vowel_action(P, "e", "R09", From, false) :-
    candidate_vowel(P, "e", "R09"), regular_feminine, feminine_suffix_vowel(P, From).

vowel_action(P, "e", "definite-article", "a", false) :-
    article(unprefixed, P), feature(P, single_fatha).
vowel_action(P, "e", "definite-article", "i", false) :-
    article(unprefixed, P), feature(P, single_kasrah).
vowel_action(P, "e", "definite-article", "", false) :-
    article(unprefixed, P), feature(P, unvowelled_article).
article_initial(P) :- article(unprefixed, P).

consume_action(P, "prefixed-article-elision", false, "") :-
    article(prefixed, P), previous(P, Prior),
    feature(P, bare_mater), feature(P, no_sukoon),
    feature(Prior, single_fatha).
consume_action(P, "prefixed-article-elision", false, "") :-
    article(prefixed, P), previous(P, Prior),
    feature(P, bare_mater), feature(P, no_sukoon),
    feature(Prior, single_kasrah).
consume_action(P, "prefixed-article-elision", false, "") :-
    article(prefixed, P), previous(P, Prior),
    feature(P, bare_mater), feature(P, no_sukoon),
    feature(Prior, single_damma).

article_assimilation(Lam) :-
    article_assimilation_allowed, article(Unused85, Alif), next(Alif, Lam), token(Lam, "ل"),
    next(Lam, Sun), token(Sun, Letter), sun_letter(Letter),
    not article_shared_lam.

remove_ending_action(P, "perfect-3ms-ending") :-
    last(P), perfect_3ms, feature(P, single_fatha),
    feature(P, single_case_marker), feature(P, eligible_case_ending).
remove_ending_action(P, "nominal-case-ending") :-
    last(P), nominal_case,
    feature(P, single_case_marker), feature(P, eligible_case_ending),
    word(Word), not lexicalized_tanwin(Word).
remove_ending_action(P, "nominal-case-ending") :-
    last(P), article_nominal,
    feature(P, single_case_marker), feature(P, eligible_case_ending),
    word(Word), not lexicalized_tanwin(Word).
remove_ending_action(P, "productive-tanwin") :-
    next(P, Alif), last(Alif), token(Alif, "ا"),
    feature(P, tanwin_fath), nominal_case,
    word(Word), not lexicalized_tanwin(Word).
consume_action(Alif, "accusative-tanwin-alif", false, "") :-
    next(P, Alif), last(Alif), token(Alif, "ا"),
    feature(P, tanwin_fath), nominal_case,
    word(Word), not lexicalized_tanwin(Word).

final_shortening(Owner, Carrier, "a", "ā") :-
    min_three_letters, last(Carrier), previous(Carrier, Owner), token(Carrier, "ا"),
    feature(Owner, single_fatha), not has_vowel_quality(Owner),
    feature(Carrier, bare_mater), not has_any_reading(Carrier).
final_shortening(Owner, Carrier, "a", "ā") :-
    min_three_letters, last(Carrier), previous(Carrier, Owner), token(Carrier, "ى"),
    feature(Owner, single_fatha), not has_vowel_quality(Owner),
    feature(Carrier, bare_mater), not has_any_reading(Carrier).
final_shortening(Owner, Carrier, "i", "ī") :-
    min_three_letters, last(Carrier), previous(Carrier, Owner), token(Carrier, "ي"),
    feature(Owner, single_kasrah), not has_vowel_quality(Owner),
    feature(Carrier, bare_mater), not has_any_reading(Carrier).
final_shortening(Owner, Carrier, "u", "ū") :-
    min_three_letters, last(Carrier), previous(Carrier, Owner), token(Carrier, "و"),
    feature(Owner, single_damma), not has_vowel_quality(Owner),
    feature(Carrier, bare_mater), not has_any_reading(Carrier).
final_shortening_plural(Owner, Waw, Alif) :-
    min_three_letters, last(Alif), previous(Alif, Waw), previous(Waw, Owner),
    token(Alif, "ا"), token(Waw, "و"),
    feature(Owner, single_damma), not has_vowel_quality(Owner),
    feature(Waw, bare_mater), feature(Alif, bare_mater),
    not has_any_reading(Alif).

consume_action(Q, "diphthong-monophthongization", false, "") :-
    vowel_action(P, Quality, "diphthong-monophthongization", From, true), next(P, Q).
consume_action(Waw, "short-o-orthographic-waw", true, "و") :-
    short_o_action(Owner, Waw, Rule, From).
consume_action(Carrier, "unstressed-final-vowel", false, "") :-
    final_shortening(Owner, Carrier, Quality, From).
consume_action(Waw, "unstressed-final-vowel", false, "") :-
    final_shortening_plural(Owner, Waw, Alif).
consume_action(Alif, "unstressed-final-vowel", false, "") :-
    final_shortening_plural(Owner, Waw, Alif).

has_vowel_quality(P) :- vowel_action(P, Quality, Rule, From, Long).
has_vowel_quality(P) :- lexical_short_e_action(P).
has_vowel_quality(P) :- short_o_action(P, Waw, Rule, From).
has_any_reading(P) :- consonant_action(P, Letter, Latin, Rule).
has_any_reading(P) :- vowel_action(P, Quality, Rule, From, Long).
has_any_reading(P) :- lexical_short_e_action(P).
has_any_reading(P) :- lexical_long_i_action(P).
has_any_reading(P) :- suffix_action(P).
has_any_reading(P) :- short_o_action(Owner, P, Rule, From).
has_any_reading(P) :- article_initial(P).
has_any_reading(P) :- article_assimilation(P).
has_any_reading(P) :- remove_ending_action(P, Rule).
pre_final_consumed(P) :- article(prefixed, P), previous(P, Prior), feature(P, bare_mater), feature(P, no_sukoon), feature(Prior, single_fatha).
pre_final_consumed(P) :- article(prefixed, P), previous(P, Prior), feature(P, bare_mater), feature(P, no_sukoon), feature(Prior, single_kasrah).
pre_final_consumed(P) :- article(prefixed, P), previous(P, Prior), feature(P, bare_mater), feature(P, no_sukoon), feature(Prior, single_damma).
pre_final_consumed(Q) :- vowel_action(P, Quality, "diphthong-monophthongization", From, true), next(P, Q).
pre_final_consumed(Waw) :- short_o_action(Owner, Waw, Rule, From).
has_any_reading(P) :- pre_final_consumed(P).
