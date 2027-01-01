# Feature tour

Run from the repository root:

```sh
npm run example:tour
```

`run.mjs` compiles `grammar.pl`, which statically consults `facts.json`, then demonstrates:

1. recursive transitive closure (`ancestor/2`);
2. stratified negation (`eligible/1`);
3. finite-domain expansion and constructive disequality (`non_red_colour/1`);
4. weighted candidate ranking from `candidate/1` and `evidence/7`;
5. incremental insertion into a recursive relation;
6. opaque JavaScript object references (`ref(token)`).

The example deliberately keeps facts in JSON and rules in `.pl` source. It is a small executable starting point, not a complete application architecture. For FFI declarations, named relations, constraints, term macros, consult modes, provenance, and forest optimization, see the [Developer Guide](../../docs/guide.md).
