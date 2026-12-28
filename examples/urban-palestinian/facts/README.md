# Urban Palestinian Datalog facts

The build-time compiler loads every `.pl` and `.json` file in this directory (recursively, in deterministic path order) and combines it with `../urban-palestinian.pl`. These files are source inputs; the browser consumes the generated `../urban-palestinian-program.js` module.

## JSON format

A JSON file is an object mapping predicate names to arrays of facts. A scalar item represents a unary fact; an array item represents the arguments of a multi-argument fact. Strings, finite numbers and booleans are supported.

```json
{
  "explicit_monophthong_stem": ["بيت", "يوم"],
  "lexical_diphthong": [["بيت", "ay"], ["يوم", "aw"]],
  "short_e_stem": [["لازم", 2]]
}
```

Keep declarative rules, derived relations and predicates whose clauses contain bodies in `urban-palestinian.pl`. Put static lexical inventories and string-valued enumerations in JSON when the data is easier to inspect as structured lists. Feature-key enumerations whose values must be Prolog atoms remain in `.pl`, because JSON strings are distinct terms. Use `.pl` for facts that need Prolog syntax, directives or explanatory local rule structure.

## Files

- `consonants.json` — inherited reflexes, lexical stems and consonant exceptions.
- `vowels.json` — diphthong/monophthong inventories and lexical short-vowel patterns.
- `imala.json` — feminine imala lexicon and trigger/blocker consonant sets.
- `orthography.json` — sun/moon letter inventories.
- `lexical.json` — common article nouns, lexicalized tanwin and nominal POS values.
- `maknuune-masculine-possessives.json` — selected masculine possessive surface forms.

## Data provenance

`maknuune-masculine-possessives.json` contains the selected suffix-h-silent surface forms derived from Maknuune v1.0.1 (CC BY-SA 4.0). Maknuune is by Shahd Salah Uddin Dibas, Christian Khairallah, Nizar Habash, Omar Fayez Sadi, Tariq Sairafy, Karmel Sarabta and Abrar Ardah. Citation: Dibas et al. (2022), “Maknuune: A Large Open Palestinian Arabic Lexicon,” WANLP 2022, pp. 131–141, DOI: 10.18653/v1/2022.wanlp-1.13. Source: https://sites.google.com/nyu.edu/palestine-lexicon . The extracted subset is adapted data: changes/selection are indicated by the file name and this notice; the subset remains under CC BY-SA 4.0. Do not remove this attribution or relicense the derived subset incompatibly.

The other JSON files are manually curated rule inventories and are not exports of the Maknuune corpus. See the research repository's `docs/data-sources.md` and `docs/maknuune-analysis.md` for broader source and licensing context.

The `ثاني` → `tāni` consonant exception follows the recorded Palestinian ordinal pronunciation. [Numbers in Palestinian Arabic](https://resources.lingualism.com/levantine-arabic/numbers-3/)
