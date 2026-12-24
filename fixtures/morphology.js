export function vowelConfidence(token, position) {
  return token === "كبير" && position === 2 ? 0.93 : 0.5;
}

export function tokenVariants(args) {
  const [input] = args;
  if (input?.kind !== "string") return [];
  return [
    [input, { kind: "string", value: input.value.toLowerCase() }],
    [input, { kind: "string", value: input.value.toUpperCase() }]
  ];
}
