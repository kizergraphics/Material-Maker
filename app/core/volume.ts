import type { NodeValueMap } from "./material-node-registry";

// Flatten Z slices into rows so the CPU and WebGL2 use identical voxel indices.
export const SIDE = 48;
const plane = SIDE * SIDE;
const count = plane * SIDE;
const wrap = (i: number) => ((i % SIDE) + SIDE) % SIDE;
const sat = (x: number) => Math.min(1, Math.max(0, x));

export function volumeParameters(v: NodeValueMap) {
  return {
    seed: Math.round(v.seed ?? 75),
    sites: Math.round(Math.min(120, Math.max(1, v.sites ?? 50))),
    steps: Math.round(Math.min(160, Math.max(0, v.steps ?? 48))),
    feed: v.feed ?? 0.035,
    kill: v.kill ?? 0.06,
  };
}

type Parameters = ReturnType<typeof volumeParameters>;

export function initialVolume({ seed, sites }: Parameters) {
  let state = seed;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const data = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) data[2 * i] = 1;
  for (let site = 0; site < sites; site++) {
    const cx = Math.floor(random() * SIDE);
    const cy = Math.floor(random() * SIDE);
    const cz = Math.floor(random() * SIDE);
    const r = 2.5 + random() * 2.5;
    for (let z = Math.max(0, cz - 5); z <= Math.min(SIDE - 1, cz + 5); z++) {
      for (let y = -5; y <= 5; y++)
        for (let x = -5; x <= 5; x++) {
          if (x * x + y * y + (z - cz) ** 2 > r * r) continue;
          const i = 2 * (wrap(cx + x) + SIDE * wrap(cy + y) + plane * z);
          data[i] = 0.45;
          data[i + 1] = 0.35 + 0.25 * random();
        }
    }
  }
  return data;
}

// Gray-Scott reaction diffusion. A and B diffuse through all six faces.
// X/Y repeat, while the two Z boundaries have zero outward flux.
export function simulateVolume(params: Parameters) {
  let a = initialVolume(params);
  let b = new Float32Array(a.length);
  for (let step = 0; step < params.steps; step++) {
    for (let i = 0; i < count; i++) {
      const x = i % SIDE;
      const y = Math.floor(i / SIDE) % SIDE;
      const j = 2 * i;
      const l = x === 0 ? j + 2 * (SIDE - 1) : j - 2;
      const r = x === SIDE - 1 ? j - 2 * (SIDE - 1) : j + 2;
      const d = y === 0 ? j + 2 * (plane - SIDE) : j - 2 * SIDE;
      const u = y === SIDE - 1 ? j - 2 * (plane - SIDE) : j + 2 * SIDE;
      const back = i < plane ? j : j - 2 * plane;
      const front = i >= count - plane ? j : j + 2 * plane;
      const A = a[j],
        B = a[j + 1],
        reaction = A * B * B;
      const lapA = a[l] + a[r] + a[d] + a[u] + a[back] + a[front] - 6 * A;
      const lapB =
        a[l + 1] +
        a[r + 1] +
        a[d + 1] +
        a[u + 1] +
        a[back + 1] +
        a[front + 1] -
        6 * B;
      b[j] = sat(A + 0.12 * lapA - reaction + params.feed * (1 - A));
      b[j + 1] = sat(
        B + 0.06 * lapB + reaction - (params.feed + params.kill) * B,
      );
    }
    [a, b] = [b, a];
  }
  return a;
}

const fields = new Map<string, Float32Array>();
const nodeFields = new WeakMap<
  NodeValueMap,
  { values: NodeValueMap; data: Float32Array }
>();
function fieldFor(v: NodeValueMap) {
  const previous = nodeFields.get(v);
  const old = previous?.values;
  if (
    previous &&
    old &&
    old.seed === v.seed &&
    old.steps === v.steps &&
    old.sites === v.sites &&
    old.feed === v.feed &&
    old.kill === v.kill
  )
    return previous.data;
  const params = volumeParameters(v);
  const key = [
    params.seed,
    params.sites,
    params.steps,
    params.feed,
    params.kill,
  ].join("/");
  let data = fields.get(key);
  if (!data) {
    data = simulateVolume(params);
    if (fields.size >= 12) fields.delete(fields.keys().next().value!);
    fields.set(key, data);
  }
  nodeFields.set(v, { values: { ...v }, data });
  return data;
}

export function sampleVolume(v: NodeValueMap, u: number, w: number) {
  const data = fieldFor(v);
  const x = (u - Math.floor(u)) * SIDE,
    y = (w - Math.floor(w)) * SIDE;
  const x0 = Math.floor(x),
    y0 = Math.floor(y);
  const x1 = (x0 + 1) % SIDE,
    y1 = (y0 + 1) % SIDE;
  const fx = x - x0,
    fy = y - y0;
  const cut = Math.round((v.slice ?? 1) * (SIDE - 1));
  const end = Math.max(0, cut - Math.round((v.depth ?? 1) * (SIDE - 1)));
  let alpha = 0,
    height = 0,
    density = 0;
  for (let z = cut; z >= end && alpha < 0.9999; z--) {
    const row = 2 * (z * plane + y0 * SIDE) + 1,
      next = 2 * (z * plane + y1 * SIDE) + 1;
    const front = data[row + 2 * x0] * (1 - fx) + data[row + 2 * x1] * fx;
    const back = data[next + 2 * x0] * (1 - fx) + data[next + 2 * x1] * fx;
    const b = front * (1 - fy) + back * fy;
    const weight = (1 - alpha) * sat(b * (v.density ?? 2));
    height += (weight * (z + 1)) / SIDE;
    density += weight * b;
    alpha += weight;
  }
  return { alpha, height, density };
}
