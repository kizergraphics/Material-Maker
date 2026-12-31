import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

async function importTypeScriptModule(path, replacements = new Map()) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  let javascript = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  for (const [specifier, replacement] of replacements) {
    javascript = javascript.replaceAll(`"${specifier}"`, `"${replacement}"`);
  }
  const url = `data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`;
  return { module: await import(url), url };
}

const volumeImport = await importTypeScriptModule("../app/core/volume.ts");
const registryImport = await importTypeScriptModule(
  "../app/core/material-node-registry.ts",
  new Map([["./volume", volumeImport.url]]),
);
const compilerImport = await importTypeScriptModule(
  "../app/core/material-graph-compiler.ts",
  new Map([["./material-node-registry", registryImport.url]]),
);
const dependencies = new Map([["./volume", volumeImport.url], ["./material-node-registry", registryImport.url]]);
for (const name of ["graph-shaders","graph-gpu-compiler","graph-gpu"]) {
  const dependency = await importTypeScriptModule(`../app/core/${name}.ts`, dependencies);
  dependencies.set("./" + name, dependency.url);
}
const { module: evaluator } = await importTypeScriptModule(
  "../app/core/material-evaluator.ts",
  new Map([
    ["./material-node-registry", registryImport.url],
    ["./material-graph-compiler", compilerImport.url],
    ["./graph-gpu", dependencies.get("./graph-gpu")],
  ]),
);
const { createMaterialNodeData } = registryImport.module;

function node(id, kind, values = {}) {
  return {
    id,
    type: "materialNode",
    position: { x: 0, y: 0 },
    data: createMaterialNodeData(kind, { values }),
  };
}

function edge(id, source, sourceHandle, target, targetHandle) {
  return { id, source, sourceHandle, target, targetHandle };
}

function firstChannels(pixels) {
  const values = [];
  for (let offset = 0; offset < pixels.length; offset += 4) {
    values.push(pixels[offset]);
  }
  return values;
}

test("gravel mixes geometry reproducibly with periodic outputs and an isolated bed", () => {
  const gravel = registryImport.module.getMaterialNodeDefinition("gravel");
  const values = { ...gravel.defaultValues, scale: 7, presetB: "sandstone" };
  const sample = (u, v) => gravel.evaluate({ u, v, values });
  const tile = () => Array.from({ length: 256 }, (_, i) => sample((i % 16) / 16, Math.floor(i / 16) / 16));
  const start = tile();
  values.mix = 0.5;
  const middle = tile();
  for (let i = 0; i < 16; i++) {
    assert.deepEqual(sample(0, i / 16), sample(1, i / 16));
    assert.deepEqual(sample(i / 16, 0), sample(i / 16, 1));
    assert.deepEqual(sample(-0.125, i / 16), sample(0.875, i / 16));
  }
  values.mix = 1;
  const end = tile();
  assert.notDeepEqual(start, middle);
  assert.notDeepEqual(middle, end);
  values.presetA = "sandstone";
  values.presetB = "river";
  values.mix = 0;
  assert.deepEqual(tile(), end);
  values.mix = 0.5;
  assert.deepEqual(tile(), middle);
  values.mix = 1;
  assert.deepEqual(tile(), start);
  values.seed++;
  assert.notDeepEqual(tile(), start);
  values.seed--;
  assert.deepEqual(tile(), start);
  values.coverage = 0;
  assert.ok(tile().every((pixel) => pixel.mask[0] === 0));
});

test("gravel projects matching stone masks, relief and roughness into the PBR bake", () => {
  const project = {
    nodes: [node("bed", "gravel", { grain: 0 }), node("n", "normal", { strength: 4 }), node("out", "output")],
    edges: [
      ...["baseColor", "height", "roughness"].map((port) => edge(port, "bed", port, "out", port)),
      edge("mask", "bed", "mask", "out", "metallic"),
      edge("relief", "bed", "height", "n", "height"),
      edge("normal", "n", "normal", "out", "normal"),
    ],
  };
  const result = evaluator.evaluateMaterial(project, 64);
  assert.deepEqual(result.warnings, []);
  for (const map of [result.albedo, result.heightMap, result.roughness, result.normal, result.ambientOcclusion]) {
    assert.ok(new Set(firstChannels(map)).size > 1);
  }
  const mask = firstChannels(result.metallic);
  assert.ok(mask.includes(0) && mask.includes(255));
  mask.forEach((value, i) => {
    if (value === 0) assert.equal(result.roughness[i * 4], 232);
    if (value === 255) assert.equal(result.roughness[i * 4], 92);
  });
});

test("graph height-derived normals use signed RGB encoding on every axis", () => {
  const project = {
    nodes: [node("height", "checker", { scale: 4 }), node("normal", "normal", { strength: 4 }), node("output", "output")],
    edges: [
      edge("height-normal", "height", "out", "normal", "height"),
      edge("normal-output", "normal", "normal", "output", "normal"),
    ],
  };
  const result = evaluator.evaluateMaterial(project, 16);
  assert.deepEqual(evaluator.evaluateNodeMap(project, "normal", 16), result.normal);
  let slopedPixels = 0;
  for (let offset = 0; offset < result.normal.length; offset += 4) {
    const vector = Array.from(result.normal.slice(offset, offset + 3), (byte) => byte / 255 * 2 - 1);
    if (vector[2] < 0.9) slopedPixels += 1;
    assert.ok(vector[2] > 0);
    assert.ok(Math.abs(Math.hypot(...vector) - 1) < 0.012);
  }
  assert.ok(slopedPixels > 0, "exercise non-flat normals");
});

test("an unconnected Normal from height node produces a neutral normal", () => {
  const project = {
    nodes: [node("normal", "normal"), node("output", "output")],
    edges: [edge("normal-output", "normal", "normal", "output", "normal")],
  };
  const result = evaluator.evaluateMaterial(project, 1);
  assert.deepEqual([...result.normal], [128, 128, 255, 255]);
  assert.ok(result.warnings.some((warning) => warning.includes("Height")));
});

test("procedural generators produce distinct patterns through the material output", () => {
  for (const kind of ["noise", "checker", "voronoi", "gradient", "brick"]) {
    const project = {
      nodes: [node("pattern", kind), node("output", "output")],
      edges: [edge("pattern-output", "pattern", "out", "output", "height")],
    };
    const result = evaluator.evaluateMaterial(project, 32);
    const values = firstChannels(result.heightMap);
    assert.ok(Math.max(...values) - Math.min(...values) > 25, `${kind} should produce a visible pattern`);
    assert.deepEqual(evaluator.evaluateNodeMap(project, "pattern", 32), result.heightMap);
  }
});

test("levels, invert, threshold and color ramp preserve the expected graph signal", () => {
  const project = {
    nodes: [
      node("input", "value", { value: 0.25 }),
      node("levels", "levels", { minimum: 0, maximum: 0.5, gamma: 0.5 }),
      node("invert", "invert"),
      node("threshold", "threshold", { threshold: 0.6 }),
      node("ramp", "colorRamp", { colorA: "#000000", colorB: "#ff8000" }),
      node("output", "output"),
    ],
    edges: [
      edge("value-levels", "input", "out", "levels", "in"),
      edge("levels-invert", "levels", "out", "invert", "in"),
      edge("invert-threshold", "invert", "out", "threshold", "in"),
      edge("threshold-ramp", "threshold", "out", "ramp", "in"),
      edge("ramp-output", "ramp", "out", "output", "baseColor"),
    ],
  };
  assert.deepEqual([...evaluator.evaluateMaterial(project, 1).albedo], [255, 128, 0, 255]);
  project.nodes[3] = node("threshold", "threshold", { threshold: 0.9 });
  assert.deepEqual([...evaluator.evaluateMaterial(project, 1).albedo], [0, 0, 0, 255]);
});

test("blend and masked blend keep alpha available to Split Channels", () => {
  for (const kind of ["blend", "maskedBlend"]) {
    const project = {
      nodes: [node("zero", "value", { value: 0 }), node("mask", "value", { value: 0.5 }),
        node("transparent", "combineChannels"), node("opaque", "color", { color: "#ffffff" }),
        node("mix", kind, { opacity: 0.5 }), node("split", "channels"), node("output", "output")],
      edges: [
        ...["r", "g", "b", "a"].map((port) => edge(`zero-${port}`, "zero", "out", "transparent", port)),
        edge("base", "transparent", "out", "mix", "a"),
        edge("layer", "opaque", "out", "mix", "b"),
        ...(kind === "maskedBlend" ? [edge("mask", "mask", "out", "mix", "mask")] : []),
        edge("mix-split", "mix", "out", "split", "in"),
        edge("alpha-output", "split", "a", "output", "height"),
      ],
    };
    const expected = kind === "blend" ? 128 : 64;
    assert.deepEqual([...evaluator.evaluateMaterial(project, 1).heightMap], [expected, expected, expected, 255]);
  }
});

test("generated maps retain every texel at non-power-of-two dimensions", () => {
  const width = 22;
  const height = 7;
  const albedo = Uint8ClampedArray.from({ length: width * height * 4 }, (_, index) => index % 4 === 3 ? 255 : Math.floor(index / 4));
  const neutral = new Uint8ClampedArray(albedo.length);
  const textureInputs = { width, height, albedo, heightMap: neutral, normal: neutral, roughness: neutral, metallic: neutral, ambientOcclusion: neutral };
  const project = {
    nodes: [node("map", "textureMap", { mapChannel: "baseColor" }), node("output", "output")],
    edges: [edge("map-output", "map", "out", "output", "baseColor")],
  };
  assert.deepEqual(evaluator.evaluateMaterial(project, width, textureInputs).albedo, albedo);
  project.nodes[0] = node("map", "textureMap", { mapChannel: "baseColor", enabled: false });
  assert.ok(firstChannels(evaluator.evaluateMaterial(project, width, textureInputs).albedo).every((value) => value === 128));
});

test("all six graph outputs evaluate independently per pixel", () => {
  const nodes = [
    node("color", "color", { color: "#ff0000" }),
    node("noise", "noise", { scale: 5, contrast: 0.72, seed: 19 }),
    node("height", "roughness", { value: 0.2 }),
    node("normal", "normal", { strength: 2 }),
    node("ao", "roughness", { value: 0.25 }),
    node("output", "output"),
  ];
  const edges = [
    edge("base", "color", "out", "output", "baseColor"),
    edge("height", "height", "out", "output", "height"),
    edge("normal-height", "noise", "out", "normal", "height"),
    edge("normal", "normal", "normal", "output", "normal"),
    edge("roughness", "noise", "out", "output", "roughness"),
    edge("metallic", "noise", "out", "output", "metallic"),
    edge("ao", "ao", "out", "output", "ao"),
  ];

  const result = evaluator.evaluateMaterial({ nodes, edges }, 16);
  const albedo = firstChannels(result.albedo);
  const height = firstChannels(result.heightMap);
  const normalX = firstChannels(result.normal);
  const roughness = firstChannels(result.roughness);
  const metallic = firstChannels(result.metallic);
  const ao = firstChannels(result.ambientOcclusion);

  assert.deepEqual(new Set(albedo), new Set([255]));
  assert.deepEqual(new Set(height), new Set([51]));
  assert.ok(new Set(normalX).size > 1, "normal output should vary from its own height input");
  assert.ok(new Set(roughness).size > 1, "roughness should evaluate per pixel");
  assert.ok(new Set(metallic).size > 1, "metallic should evaluate per pixel");
  assert.deepEqual(roughness, metallic);
  assert.deepEqual(new Set(ao), new Set([64]));
  assert.deepEqual(result.warnings, []);

  const roughnessPixelAverage =
    roughness.reduce((total, value) => total + value, 0) /
    roughness.length /
    255;
  assert.ok(Math.abs(result.roughnessValue - roughnessPixelAverage) <= 1 / 255);
  assert.ok(Math.abs(result.metallicValue - roughnessPixelAverage) <= 1 / 255);
});

test("unconnected optional outputs use neutral PBR defaults", () => {
  const nodes = [
    node("color", "color", { color: "#808080" }),
    node("output", "output"),
  ];
  const edges = [
    edge("base", "color", "out", "output", "baseColor"),
  ];
  const result = evaluator.evaluateMaterial({ nodes, edges }, 2);

  assert.deepEqual(new Set(firstChannels(result.heightMap)), new Set([128]));
  assert.deepEqual(
    [...result.normal.slice(0, 4)],
    [128, 128, 255, 255],
  );
  assert.deepEqual(new Set(firstChannels(result.roughness)), new Set([153]));
  assert.deepEqual(new Set(firstChannels(result.metallic)), new Set([0]));
  assert.deepEqual(
    new Set(firstChannels(result.ambientOcclusion)),
    new Set([255]),
  );
  assert.equal(result.roughnessValue, 0.6);
  assert.equal(result.metallicValue, 0);
});

test("multi-output nodes can branch distinct ports into material channels", () => {
  const nodes = [
    node("color", "color", { color: "#336699" }),
    node("channels", "channels"),
    node("output", "output"),
  ];
  const edges = [
    edge("color", "color", "out", "channels", "in"),
    edge("base", "color", "out", "output", "baseColor"),
    edge("red", "channels", "r", "output", "roughness"),
    edge("green", "channels", "g", "output", "metallic"),
    edge("blue", "channels", "b", "output", "ao"),
  ];

  const result = evaluator.evaluateMaterial({ nodes, edges }, 2);

  assert.deepEqual(new Set(firstChannels(result.roughness)), new Set([51]));
  assert.deepEqual(new Set(firstChannels(result.metallic)), new Set([102]));
  assert.deepEqual(
    new Set(firstChannels(result.ambientOcclusion)),
    new Set([153]),
  );
  assert.equal(result.roughnessValue, 0.2);
  assert.equal(result.metallicValue, 0.4);
  assert.deepEqual(result.warnings, []);
});

test("generated texture maps flow through the compiled graph at source dimensions", () => {
  const nodes = [
    node("generated-base", "textureMap", { mapChannel: "baseColor" }),
    node("levels", "levels", { minimum: 0, maximum: 1, gamma: 1 }),
    node("generated-height", "textureMap", { mapChannel: "height" }),
    node("generated-normal", "textureMap", { mapChannel: "normal" }),
    node("generated-rough", "textureMap", { mapChannel: "roughness" }),
    node("generated-metal", "textureMap", { mapChannel: "metallic" }),
    node("generated-ao", "textureMap", { mapChannel: "ao" }),
    node("output", "output"),
  ];
  const edges = [
    edge("base-levels", "generated-base", "out", "levels", "in"),
    edge("base", "levels", "out", "output", "baseColor"),
    edge("height", "generated-height", "out", "output", "height"),
    edge("normal", "generated-normal", "out", "output", "normal"),
    edge("rough", "generated-rough", "out", "output", "roughness"),
    edge("metal", "generated-metal", "out", "output", "metallic"),
    edge("ao", "generated-ao", "out", "output", "ao"),
  ];
  const textureInputs = {
    width: 2,
    height: 1,
    albedo: new Uint8ClampedArray([
      255, 0, 0, 255,
      0, 255, 0, 255,
    ]),
    heightMap: new Uint8ClampedArray([
      64, 64, 64, 255,
      192, 192, 192, 255,
    ]),
    normal: new Uint8ClampedArray([
      128, 128, 255, 255,
      96, 160, 240, 255,
    ]),
    roughness: new Uint8ClampedArray([
      32, 32, 32, 255,
      224, 224, 224, 255,
    ]),
    metallic: new Uint8ClampedArray([
      0, 0, 0, 255,
      255, 255, 255, 255,
    ]),
    ambientOcclusion: new Uint8ClampedArray([
      200, 200, 200, 255,
      100, 100, 100, 255,
    ]),
    roughnessValue: 0.5,
    metallicValue: 0.5,
    warnings: [],
  };

  const result = evaluator.evaluateMaterial(
    { nodes, edges },
    8,
    textureInputs,
  );

  assert.equal(result.width, 2);
  assert.equal(result.height, 1);
  assert.deepEqual(result.albedo, textureInputs.albedo);
  assert.deepEqual(result.heightMap, textureInputs.heightMap);
  assert.deepEqual(result.normal, textureInputs.normal);
  assert.deepEqual(result.roughness, textureInputs.roughness);
  assert.deepEqual(result.metallic, textureInputs.metallic);
  assert.deepEqual(
    result.ambientOcclusion,
    textureInputs.ambientOcclusion,
  );
  assert.equal(result.roughnessValue, 128 / 255);
  assert.equal(result.metallicValue, 0.5);
  assert.deepEqual(result.warnings, []);
});

test("Transform 2D resamples its upstream graph at transformed UV coordinates", () => {
  const nodes = [
    node("checker", "checker", { scale: 2, rotation: 0 }),
    node("transform", "transform2d", {
      scaleX: 1,
      scaleY: 1,
      offsetX: 0.25,
      offsetY: 0,
      rotation: 0,
    }),
  ];
  const edges = [
    edge("checker-transform", "checker", "out", "transform", "in"),
  ];

  const transformed = evaluator.evaluateNodeMap(
    { nodes, edges },
    "transform",
    4,
  );

  assert.deepEqual(firstChannels(transformed).slice(0, 4), [0, 255, 255, 0]);
});

test("Transform 2D repeats a linear gradient instead of clamping it outside the first tile", () => {
  const project = {
    nodes: [node("gradient", "gradient"), node("tile", "transform2d", { scaleX: 2 })],
    edges: [edge("gradient-tile", "gradient", "out", "tile", "in")],
  };
  assert.deepEqual(firstChannels(evaluator.evaluateNodeMap(project, "tile", 4)).slice(0, 4), [128, 0, 128, 0]);
});

test("Angular Gradient scale changes the pattern", () => {
  const graph = (scale) => ({ nodes: [node("gradient", "gradient", { gradientMode: "angular", scale })], edges: [] });
  assert.notDeepEqual(evaluator.evaluateNodeMap(graph(1), "gradient", 16), evaluator.evaluateNodeMap(graph(2), "gradient", 16));
});

test("Math operations and scalar material inputs work through the output node", () => {
  for (const [operation, expected] of Object.entries({
    add: 0.75, subtract: 0.25, multiply: 0.125, divide: 1,
    minimum: 0.25, maximum: 0.5, power: 0.5 ** 0.25, absolute: 0.5,
  })) {
    const project = {
      nodes: [node("rough", "roughness", { value: 0.5 }), node("metal", "metallic", { value: 0.25 }),
        node("math", "math", { operation }), node("output", "output")],
      edges: [edge("rough-a", "rough", "out", "math", "a"), edge("metal-b", "metal", "out", "math", "b"),
        edge("math-output", "math", "out", "output", "height")],
    };
    assert.equal(evaluator.evaluateMaterial(project, 1).heightMap[0], Math.round(expected * 255), operation);
  }
});

test("typed layers carry channels through height selection, masks, and repeated stacking", () => {
  const nodes = [
    node("bottom", "packLayer"), node("top", "packLayer"),
    node("red", "color", {color:"#ff0000"}), node("blue", "color", {color:"#0000ff"}),
    node("high", "value", {value:0.8}), node("low", "value", {value:0.2}),
    node("zero", "value", {value:0}), node("stack", "stack"), node("second", "stack", {opacity:0}),
    node("output", "output"),
  ];
  const edges = [
    edge("red", "red", "out", "bottom", "colorIn"), edge("blue", "blue", "out", "top", "colorIn"),
    edge("high", "high", "out", "bottom", "heightIn"), edge("low", "low", "out", "top", "heightIn"),
    edge("metal", "high", "out", "top", "metalIn"), edge("rough", "low", "out", "top", "roughIn"),
    edge("b", "bottom", "layer", "stack", "bottom"), edge("t", "top", "layer", "stack", "top"),
    edge("next", "stack", "layer", "second", "bottom"), edge("t2", "bottom", "layer", "second", "top"),
    ...["baseColor","height","roughness","metallic"].map((p) => edge(p,"second",p,"output",p)),
  ];
  const bake = () => evaluator.evaluateMaterial({nodes, edges}, 1);
  assert.deepEqual(bake().warnings, []);
  assert.deepEqual([...bake().albedo], [255,0,0,255]);
  const controls = nodes.find((n) => n.id === "stack").data.values;
  controls.offsetY = 0.8;
  const visible = bake();
  assert.deepEqual([...visible.albedo], [0,0,255,255]);
  assert.equal(visible.heightMap[0], 255);
  assert.equal(visible.roughness[0], 51);
  assert.equal(visible.metallic[0], 204);
  controls.opacity = 0.5;
  assert.deepEqual([...bake().albedo], [128,0,128,255]);
  edges.push(edge("mask", "zero", "out", "stack", "override"));
  assert.deepEqual([...bake().albedo], [255,0,0,255]);
});

test("surface presets share a periodic field and preference search stays in range", async () => {
  const {getMaterialNodeDefinition,normalizeMaterialNodeValues} = registryImport.module;
  const surface = getMaterialNodeDefinition("surface");
  const {module: {exploreSurface}} = await importTypeScriptModule("../app/core/surface-exploration.ts",
    new Map([["./material-node-registry",registryImport.url]]));
  for (const {value} of surface.parameters[0].options) {
    const values = {...surface.defaultValues, presetA:value, mix:0.35};
    const at = (u,v) => surface.evaluate({u,v,values});
    for (let i=0;i<16;i++) {
      assert.deepEqual(at(i/16,0),at(i/16,1));
      assert.deepEqual(at(0,i/16),at(1,i/16));
      assert.ok(at(i/16,0.5).layer.every((v)=> v>=0 && v<=1));
    }
    const next = exploreSurface("surface",values,[values],()=>0.25);
    assert.deepEqual(next, normalizeMaterialNodeValues("surface",next));
    assert.notEqual(next.presetA,next.presetB);
  }
});

test("CPU bake keeps independent normal and AO inputs separate", () => {
  const nodes = [node("s","surface"),node("n","normal"),node("o","output")];
  const edges = [edge("in","s","height","n","height"),edge("out","n","normal","o","normal"),
    edge("h","s","height","o","height")];
  const fallback = "cpu";
  const first = evaluator.evaluateMaterial({nodes,edges},32,undefined,fallback);
  assert.equal(first.backend, "cpu");
  edges[2].sourceHandle = "mask";
  const second = evaluator.evaluateMaterial({nodes,edges},32,undefined,fallback);
  assert.equal(second.backend, "cpu");
  assert.deepEqual(first.normal,second.normal);
  assert.notDeepEqual(first.ambientOcclusion,second.ambientOcclusion);
});

test("volume evolves in depth, wraps in XY and replays its seed", () => {
  const {SIDE, volumeParameters, initialVolume, simulateVolume, sampleVolume} = volumeImport.module;
  const values = {seed:811,steps:12,sites:17,depth:0,slice:0.5};
  const params = volumeParameters(values);
  const initial = initialVolume(params);
  const evolved = simulateVolume(params);
  assert.equal(evolved.length,2*SIDE**3);
  assert.ok(evolved.every((x)=>Number.isFinite(x) && x>=0 && x<=1));
  assert.deepEqual(evolved,simulateVolume(params));
  assert.notDeepEqual(evolved,initial);
  let spread = 0;
  for(let i=1;i<initial.length;i+=2){
    if (initial[i]===0 && evolved[i]>0 && (initial[i+2*SIDE**2]>0 || initial[i-2*SIDE**2]>0)) spread++;
  }
  assert.ok(spread>0);
  const slice = () => Array.from({length:256},(_,i)=>sampleVolume(values,(i%16)/16,Math.floor(i/16)/16).alpha);
  const middle = slice();
  values.slice=1;
  assert.notDeepEqual(slice(),middle);
  values.depth=1;
  const projection=slice();
  assert.ok(projection.every((a,i)=>a+0.0001>=middle[i]));
  for (let i=0;i<16;i++){
    assert.deepEqual(sampleVolume(values,i/16,0),sampleVolume(values,i/16,1));
    assert.deepEqual(sampleVolume(values,-.25,i/16),sampleVolume(values,.75,i/16));
  }
  values.seed++;
  assert.notDeepEqual(slice(),projection);
  values.seed--;
  assert.deepEqual(slice(),projection);
});

test("unavailable WebGL falls back to a complete CPU graph with the same maps", () => {
  const project = {
    nodes:[node("v","volume",{steps:3}),node("s","stack"),node("b","surface"),node("o","output")],
    edges:[edge("base","b","layer","s","bottom"),edge("growth","v","layer","s","top"),
      ...["baseColor","height","roughness","metallic"].map((port)=>edge(port,"s",port,"o",port))],
  };
  const expected=evaluator.evaluateMaterial(project,32,undefined,"cpu");
  const previous=globalThis.OffscreenCanvas;
  try {
    globalThis.OffscreenCanvas=class {getContext(){return null;}};
    assert.throws(()=>evaluator.evaluateMaterial(project,32,undefined,"gpu"),/unavailable/);
    assert.deepEqual(evaluator.evaluateMaterial(project,32),expected);
  } finally {
    if(previous)globalThis.OffscreenCanvas=previous;
    else delete globalThis.OffscreenCanvas;
  }
});
