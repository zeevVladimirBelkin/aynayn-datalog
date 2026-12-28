// SPDX-License-Identifier: MPL-2.0
import { externalRef, getExternalValue } from "../dist/index.js";
import { referenceField, referenceFields } from "../dist/references.js";

export { referenceField, referenceFields };

export function vowelConfidence(token, position) {
  return token === "كبير" && position === 2 ? 0.93 : 0.5;
}

const sampleToken = Object.freeze({
  id: "fixture-token-1",
  text: "ܡܠܟܐ",
  language: "syr",
  score: 0.875
});

export function tokenSource() {
  return [[externalRef("token", sampleToken, sampleToken.id)]];
}

export function tokenText(args) {
  const token = getExternalValue(args[0], "token");
  return [[args[0], { kind: "string", value: token.text }]];
}

export function tokenScore(token) {
  return token.score;
}

export function tokenVariants(args) {
  const [input] = args;
  if (input?.kind !== "string") return [];
  return [
    [input, { kind: "string", value: input.value.toLowerCase() }],
    [input, { kind: "string", value: input.value.toUpperCase() }]
  ];
}
