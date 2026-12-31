// Optional real WebGL2 check. Run with FORGE_GPU_TEST=1 and playwright-core installed.
import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import fs from "node:fs";
test(
  "GPU graph and volume bake parity in WebGL2",
  { skip: !process.env.FORGE_GPU_TEST },
  async () => {
    const { chromium } = await import(
      process.env.FORGE_PLAYWRIGHT ?? "playwright-core"
    );
    const b = await chromium.launch({
      channel: process.env.FORGE_BROWSER ?? "msedge",
      headless: true,
    });
    try {
      const page = await b.newPage();
      page.on("console", (m) => {
        if (m.type() === "error") console.log(m.text().slice(0, 500));
      });
      const mods = {};
      for (const name of [
        "volume",
        "material-node-registry",
        "graph-shaders",
        "graph-gpu-compiler",
        "graph-gpu",
        "material-graph-compiler",
        "material-evaluator",
      ]) {
        mods[name] = ts.transpileModule(
          fs.readFileSync("app/core/" + name + ".ts", "utf8"),
          {
            compilerOptions: {
              target: ts.ScriptTarget.ES2022,
              module: ts.ModuleKind.ESNext,
            },
          },
        ).outputText;
      }
      const result = await page.evaluate(async (mods) => {
        const urls = {};
        for (const [name, js] of Object.entries(mods)) {
          urls[name] = URL.createObjectURL(
            new Blob(
              [
                js.replace(/"\.\/([\w-]+)"/g, (_, k) =>
                  JSON.stringify(urls[k]),
                ),
              ],
              { type: "text/javascript" },
            ),
          );
        }
        const r = await import(urls["material-node-registry"]),
          e = await import(urls["material-evaluator"]);
        const node = (id, kind, values) => ({
          id,
          data: r.createMaterialNodeData(kind, { values }),
        });
        const edge = (source, sourceHandle, target, targetHandle) => ({
          id: target + "-" + targetHandle,
          source,
          sourceHandle,
          target,
          targetHandle,
        });
        const run = (nodes, edges, inputs, size = 64) => {
          const g = { nodes, edges };
          const cpu = e.evaluateMaterial(g, size, inputs, "cpu"),
            gpu = e.evaluateMaterial(g, size, inputs, "gpu");
          let max = 0,
            errors = 0;
          for (const k of [
            "albedo",
            "heightMap",
            "normal",
            "metallic",
            "roughness",
            "ambientOcclusion",
          ]) {
            for (let i = 0; i < cpu[k].length; i++) {
              const delta = Math.abs(cpu[k][i] - gpu[k][i]);
              if (delta > 1) errors++;
              max = Math.max(max, delta);
            }
          }
          return { max, errors };
        };
        const report = {};
        const output = node("o", "output"),
          normal = node("n", "normal");
        const out = (id, handle) => [
          edge(id, handle, "o", "baseColor"),
          edge(id, handle, "o", "height"),
          edge(id, handle, "n", "height"),
          edge("n", "normal", "o", "normal"),
        ];
        for (const kind of [
          "color",
          "value",
          "checker",
          "gradient",
          "brick",
          "noise",
          "voronoi",
          "gravel",
          "surface",
          "volume",
          "roughness",
          "metallic",
        ]) {
          const a = node("a", kind);
          const port = r.getMaterialNodeDefinition(kind).outputs[0].id;
          const edges = out("a", port);
          if (["surface", "gravel", "volume"].includes(kind)) {
            edges[1].sourceHandle = edges[2].sourceHandle = "height";
            edges.push(
              edge("a", "roughness", "o", "roughness"),
              edge("a", "mask", "o", "metallic"),
            );
          }
          try {
            report[kind] = run([a, normal, output], edges);
          } catch (error) {
            return { kind, error: error.message };
          }
        }
        const nodes = [
          node("a", "surface"),
          node("b", "volume", { steps: 85 }),
          node("s", "stack"),
          normal,
          output,
        ];
        const edges = [
          edge("a", "layer", "s", "bottom"),
          edge("b", "layer", "s", "top"),
          ...out("s", "baseColor"),
          edge("s", "roughness", "o", "roughness"),
        ];
        edges[3].sourceHandle = edges[4].sourceHandle = "height";
        report.stack = run(nodes, edges);
        for (const operation of r.MATERIAL_MATH_OPERATIONS) {
          const ns = [
            node("a", "noise", { seed: 83 }),
            node("b", "gradient", { gradientMode: "radial" }),
            node("m", "math", { operation }),
            normal,
            output,
          ];
          const es = [
            edge("a", "out", "m", "a"),
            edge("b", "out", "m", "b"),
            ...out("m", "out"),
          ];
          report["math_" + operation] = run(ns, es);
        }
        const effects = [
          node("source", "noise"),
          node("c", "color"),
          node("t", "transform2d", { rotation: 23, scaleX: 1.25 }),
          node("l", "levels"),
          node("r", "colorRamp"),
          node("i", "invert"),
          node("f", "threshold", { softness: 0.12 }),
          node("b", "blend"),
          node("m", "maskedBlend"),
          node("split", "channels"),
          node("join", "combineChannels"),
          node("p", "packLayer"),
          output,
          normal,
        ];
        const chain = [
          edge("source", "out", "t", "in"),
          edge("t", "out", "l", "in"),
          edge("l", "out", "r", "in"),
          edge("r", "out", "i", "in"),
          edge("i", "out", "f", "in"),
          edge("source", "out", "b", "a"),
          edge("c", "out", "b", "b"),
          edge("b", "out", "m", "a"),
          edge("r", "out", "m", "b"),
          edge("f", "out", "m", "mask"),
          edge("m", "out", "split", "in"),
          ...["r", "g", "b", "a"].map((k, i) =>
            edge("split", "grba"[i], "join", k),
          ),
          edge("join", "out", "p", "colorIn"),
          edge("l", "out", "p", "heightIn"),
          edge("p", "baseColor", "o", "baseColor"),
          edge("p", "height", "o", "height"),
          edge("i", "out", "n", "height"),
          edge("n", "normal", "o", "normal"),
        ];
        report.effects = run(effects, chain);
        const maps = r.MATERIAL_TEXTURE_CHANNELS;
        const inputs = e.evaluateMaterial(
          { nodes, edges },
          37,
          undefined,
          "cpu",
        );
        inputs.width = 41;
        inputs.height = 27;
        for (const key of [
          "albedo",
          "normal",
          "heightMap",
          "roughness",
          "metallic",
          "ambientOcclusion",
        ]) {
          inputs[key] = Uint8ClampedArray.from(
            { length: 41 * 27 * 4 },
            (_, i) => i % 251,
          );
        }
        report.textures = run(
          [
            output,
            ...maps.map((k) => node(k, "textureMap", { mapChannel: k })),
          ],
          maps.map((k) => edge(k, "out", "o", k)),
          inputs,
        );
        for (const scaleX of [1, 2, 3]) {
          report["image transform " + scaleX] = run(
            [
              output,
              node("image", "textureMap", { mapChannel: "baseColor" }),
              node("uv", "transform2d", { scaleX, scaleY: scaleX }),
            ],
            [
              edge("image", "out", "uv", "in"),
              edge("uv", "out", "o", "baseColor"),
            ],
            inputs,
          );
        }
        for (const gradientMode of ["angular", "linear", "radial"])
          report[gradientMode] = run(
            [
              node("g", "gradient", { gradientMode, scale: 2.4 }),
              normal,
              output,
            ],
            out("g", "out"),
          );
        for (const v of [
          { steps: 0 },
          { steps: 160, feed: 0.07, kill: 0.047 },
          { slice: 0.5, depth: 0 },
        ]) {
          report[JSON.stringify(v)] = run(
            [node("x", "volume", v), normal, output],
            out("x", "baseColor"),
          );
        }
        // Check a warm shader with a changed mix and an independent volume cut.
        nodes[0].data.values.mix = 0.8;
        nodes[1].data.values.slice = 0.27;
        report.warm = run(nodes, edges);
        report.large = run(
          [node("a", "noise", { scale: 32, seed: 98 }), normal, output],
          out("a", "out"),
          undefined,
          512,
        );
        return report;
      }, mods);
      assert.ok(!result.error, result.kind + " " + result.error);
      for (const [name, stats] of Object.entries(result)) {
        assert.equal(
          stats.errors,
          0,
          name + ": max byte difference " + stats.max,
        );
      }
    } finally {
      await b.close();
    }
  },
);
