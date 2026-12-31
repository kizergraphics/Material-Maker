import { getMaterialNodeDefinition, normalizeMaterialNodeValues, type NodeValueMap } from "./material-node-registry";

export type SurfaceKind = "surface" | "gravel";

// Kernel density estimate over saved recipes. Seeds change placement, not style.
// Compare categorical endpoints by their contribution so swapping A/B is invariant.
function similarity(a: NodeValueMap, b: NodeValueMap) {
  const weight = (v: NodeValueMap, key: string) =>
    (v.presetA === key ? 1 - v.mix! : 0) + (v.presetB === key ? v.mix! : 0);
  let distance = ((a.scale! - b.scale!) / 15) ** 2 +
    ((a.coverage! - b.coverage!) / 0.4) ** 2 + ((a.grain! - b.grain!) / 0.5) ** 2;
  for (const key of new Set([a.presetA!, a.presetB!, b.presetA!, b.presetB!])) {
    distance += 2 * (weight(a, key) - weight(b, key)) ** 2;
  }
  return Math.exp(-distance);
}

export function exploreSurface(kind: SurfaceKind, current: NodeValueMap, favorites: NodeValueMap[], random = Math.random) {
  const selector = getMaterialNodeDefinition(kind).parameters.find((p) => p.key === "presetA");
  if (selector?.control !== "select") return current;
  const options = selector.options;
  const pick = () => options[Math.floor(random() * options.length)].value;
  const vary = (n: number, range: number) => Math.round((n + (random() - 0.5) * range) * 100) / 100;
  const start = normalizeMaterialNodeValues(kind, current);
  const examples = favorites.map((v) => normalizeMaterialNodeValues(kind, v));
  let best = start;
  let score = -Infinity;
  for (let i = 0; i < 48; i++) {
    const parent = examples.length && i % 2 ? examples[Math.floor(i / 2) % examples.length] : start;
    const presetA = random() < 0.22 ? pick() : parent.presetA;
    const presetB = random() < 0.35 ? pick() : parent.presetB;
    const candidate = normalizeMaterialNodeValues(kind, {
      presetA,
      presetB: presetB === presetA ? options.find((o) => o.value !== presetA)?.value : presetB,
      mix: vary(parent.mix!, 1.1), scale: Math.round(vary(parent.scale!, 16)),
      coverage: vary(parent.coverage!, 0.55), grain: vary(parent.grain!, 0.8),
      seed: Math.floor(random() * 10000),
    });
    const preference = examples.reduce((sum, v) => sum + similarity(candidate, v), 0);
    const rank = preference / Math.max(1, examples.length) +
      0.25 * (1 - similarity(start, candidate)) + random() * 0.18;
    if (rank > score) {
      score = rank;
      best = candidate;
    }
  }
  return best;
}
