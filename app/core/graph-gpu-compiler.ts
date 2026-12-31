import {
  getMaterialNodeDefinition,
  hexToColor,
  prepareSurface,
  type NodeValueMap,
  type TextureMapChannel,
} from "./material-node-registry";
import type {
  CompiledMaterialGraph,
  MaterialGraphSource,
} from "./material-graph-compiler";
import { common } from "./graph-shaders";
import { SIDE } from "./volume";

export type Binding =
  | { kind: "texture"; channel: TextureMapChannel }
  | { kind: "cells"; field: ReturnType<typeof prepareSurface> }
  | { kind: "volume"; values: NodeValueMap };

// Emit each (node, coordinate space) once. A Transform needs its own upstream
// sample, even if another branch reads that same node at the original UV.
export function compileGpuGraph(graph: CompiledMaterialGraph) {
  if (
    !graph.isValid ||
    !graph.outputNode ||
    graph.diagnostics.some((d) => d.code === "missing-required-input")
  )
    throw new Error("Graph requires CPU diagnostics");
  const lines: string[] = [];
  const symbols = new Map<string, string>();
  const bindings: Binding[] = [];
  const samplers = new Map<string, string>();
  const params: number[] = [];
  const f = (n: number) => {
    if (!Number.isFinite(n)) throw new Error("Invalid numeric parameter");
    return `p[${params.push(n) - 1}]`;
  };
  const integer = (n: number) => `int(${f(Math.round(n))})`;
  const color = (c: string | undefined) =>
    `vec4(${hexToColor(c).map(f).join(",")})`;
  function bind(key: string, spec: Binding) {
    if (!samplers.has(key))
      samplers.set(key, "tex" + (bindings.push(spec) - 1));
    return samplers.get(key)!;
  }
  function emit(type: string, expr: string) {
    if (lines.length > 1024) throw new Error("Shader expansion limit");
    const name = "v" + lines.length;
    lines.push(`${type} ${name}=${expr};`);
    return name;
  }
  function read(
    src: MaterialGraphSource | undefined,
    uv = "uv",
    fallback = "gray(.5)",
  ): string {
    if (!src) return fallback;
    const { nodeId: id, portId: port } = src;
    const key = uv + ":" + id;
    const node = graph.nodesById.get(id)!;
    const kind = node.data.kind;
    const def = getMaterialNodeDefinition(kind);
    const v = { ...def.defaultValues, ...node.data.values };
    const source = (k: string) => graph.inputSourceFor(id, k);
    const input = (k: string, missing?: string) => read(source(k), uv, missing);
    const scalar = (k: string, missing?: string) => input(k, missing) + ".r";
    const rotate = (coord: string, degrees: number) => {
      const angle = (degrees * Math.PI) / 180,
        c = f(Math.cos(angle)),
        s = f(Math.sin(angle));
      return emit("vec2", `mat2(${c},${s},-${s},${c})*(${coord}-.5)+.5`);
    };
    function build(): string {
      const vec = (expr: string) => emit("vec4", expr);
      const gray = (expr: string) => vec("gray(" + expr + ")");
      switch (kind) {
        case "color":
          return vec(color(v.color));
        case "value":
        case "roughness":
        case "metallic":
          return gray(f(v.value!));
        case "noise":
          return gray(
            `sat((clouds(${uv},${integer(v.scale!)},${integer(v.seed!)})-.5)*${f(0.45 + v.contrast! * 2.1)}+.5)`,
          );
        case "voronoi":
          return gray(
            `sat((voronoi(${uv},${integer(v.scale!)},${integer(v.seed!)})-.5)*${f(v.contrast!)}+.5)`,
          );
        case "checker": {
          const q = emit(
            "vec2",
            `floor(${rotate("fract(" + uv + ")", v.rotation!)}*${f(Math.max(2, Math.round(v.scale! / 2) * 2))})`,
          );
          return gray(`mod(${q}.x+${q}.y,2.)`);
        }
        case "brick":
          return gray(
            `brick(${uv},vec2(${f(Math.round(v.columns!))},${f(Math.round(v.rows! / 2) * 2)}),${f(v.stagger!)},${f(v.mortar!)})`,
          );
        case "gradient": {
          const scale = f(v.scale!);
          const q = emit("vec2", `(${rotate(uv, v.rotation!)}-.5)*${scale}`);
          return gray(
            v.gradientMode === "radial"
              ? `sat(length(${q})*2.)`
              : v.gradientMode === "angular"
                ? `angular(${q},${scale})`
                : `sat(${q}.x+.5)`,
          );
        }
        case "transform2d": {
          if (v.rotation === 0 && v.offsetX === 0 && v.offsetY === 0) {
            if (v.scaleX === 1 && v.scaleY === 1) return read(source("in"), uv);
            // Keep integral repeats in texel space until after wrapping. On
            // odd-sized images a rounded UV can otherwise sample the last
            // column instead of the first at an exact repeat boundary.
            if (
              uv === "uv" &&
              Number.isInteger(v.scaleX) &&
              Number.isInteger(v.scaleY)
            ) {
              const scale = emit(
                "vec2",
                `vec2(${f(v.scaleX!)},${f(v.scaleY!)})`,
              );
              const q = emit(
                "vec2",
                `mod(floor(gl_FragCoord.xy)*${scale}+resolution*(.5-.5*${scale}),resolution)/resolution`,
              );
              return read(source("in"), q);
            }
          }
          const q = emit(
            "vec2",
            `fract((${rotate(uv, -v.rotation!)}-.5)*vec2(${f(v.scaleX!)},${f(v.scaleY!)})+.5+vec2(${f(v.offsetX!)},${f(v.offsetY!)}))`,
          );
          return read(source("in"), q);
        }
        case "surface":
        case "gravel": {
          const a = prepareSurface(v);
          const cells = bind("cells:" + id, { kind: "cells", field: a });
          return emit(
            "Layer",
            `surfaceAt(${cells},${uv},${integer(a.size)},${integer(a.seed)},vec3(${a.bed.slice(0, 3).map(f)}),vec3(${a.stone.slice(0, 3).map(f)}),${f(a.leaf)},${f(a.ground)},${f(v.coverage!)},${f(v.grain!)},${f(a.roughness)})`,
          );
        }
        case "volume": {
          const field = bind("volume:" + id, { kind: "volume", values: v });
          const cut = Math.round(v.slice! * (SIDE - 1)),
            end = Math.max(0, cut - Math.round(v.depth! * (SIDE - 1)));
          return emit(
            "Layer",
            `volumeAt(${field},${uv},${integer(cut)},${integer(end)},${f(v.density!)},${color(v.colorA)},${color(v.colorB)})`,
          );
        }
        case "packLayer":
          return emit(
            "Layer",
            `Layer(${input("colorIn")},clamp(vec4(${scalar("heightIn")},${scalar("roughIn", "gray(.6)")},${scalar("metalIn", "gray(0.)")},${scalar("maskIn", "gray(1.)")}),0.,1.))`,
          );
        case "stack": {
          const a = input("bottom"),
            b = input("top");
          return emit(
            "Layer",
            `stackLayers(${a},${b},${source("override") ? scalar("override") : b + ".props.w"},${f(v.offsetY!)},${f(v.softness!)},${f(v.opacity!)})`,
          );
        }
        case "levels": {
          const a = input("in");
          return vec(
            `vec4(pow(clamp((${a}.rgb-${f(v.minimum!)})/${f(Math.max(0.001, v.maximum! - v.minimum!))},0.,1.),vec3(${f(1 / Math.max(0.05, v.gamma!))})),${a}.a)`,
          );
        }
        case "colorRamp":
          return vec(
            `mix(${color(v.colorA)},${color(v.colorB)},ramp(sat(${scalar("in")}),${f(Math.min(0.999, Math.max(0.001, v.midpoint!)))}))`,
          );
        case "invert":
          return vec(`vec4(1.-${input("in")}.rgb,${input("in")}.a)`);
        case "threshold": {
          const a = emit(
            "float",
            `dot(${input("in")}.rgb,vec3(.2126,.7152,.0722))`,
          );
          return gray(
            v.softness! > 0
              ? `ease((${a}-${f(v.threshold! - v.softness!)})/${f(2 * v.softness!)})`
              : `step(${f(v.threshold!)},${a})`,
          );
        }
        case "math": {
          const a = input("a"),
            b = input("b", "vec4(1.)");
          const result = ["r", "g", "b"].map((k) => {
            const x = a + "." + k,
              y = b + "." + k;
            switch (v.operation) {
              case "add":
                return x + "+" + y;
              case "subtract":
                return x + "-" + y;
              case "divide":
                return `abs(${y})<1e-6?0.:${x}/${y}`;
              case "minimum":
                return `min(${x},${y})`;
              case "maximum":
                return `max(${x},${y})`;
              case "power":
                return `${y}==0.?1.:(${x}<=0.?0.:pow(${x},${y}))`;
              case "absolute":
                return `abs(${x})`;
              default:
                return x + "*" + y;
            }
          });
          return vec(
            `vec4(${result.map((r) => "finiteOrZero(" + r + ")")},${a}.a)`,
          );
        }
        case "blend":
        case "maskedBlend":
          return vec(
            `mix(${input("a")},${input("b")},sat(${f(v.opacity!)}*${kind === "blend" ? "1." : scalar("mask")}))`,
          );
        case "channels":
          return input("in");
        case "combineChannels":
          return vec(
            `vec4(${scalar("r")},${scalar("g")},${scalar("b")},${scalar("a", "vec4(1.)")})`,
          );
        case "textureMap": {
          const channel = v.mapChannel ?? "baseColor";
          if (v.enabled === false)
            return vec(
              {
                baseColor: "gray(.5)",
                height: "gray(.5)",
                normal: "vec4(.5,.5,1.,1.)",
                roughness: "gray(.6)",
                metallic: "gray(0.)",
                ao: "gray(1.)",
              }[channel],
            );
          const t = bind("map:" + channel, { kind: "texture", channel });
          const coord =
            uv === "uv"
              ? "ivec2(gl_FragCoord.xy)"
              : `ivec2(fract(${uv})*resolution+resolution*1.2e-7)`;
          return vec(`texelFetch(${t},min(${coord},ivec2(resolution)-1),0)`);
        }
        default:
          throw new Error("Unexpected GPU node " + kind);
      }
    }
    if (!symbols.has(key)) symbols.set(key, build());
    const name = symbols.get(key)!;
    if (kind === "channels") {
      if (!["r", "g", "b", "a"].includes(port))
        throw new Error("Unknown channel");
      return "gray(" + name + "." + port + ")";
    }
    if (def.outputs.some((o) => o.type === "layer")) {
      if (port === "layer") return name;
      if (port === "baseColor") return name + ".color";
      return (
        "gray(" +
        name +
        ".props[" +
        ["height", "roughness", "metallic", "mask"].indexOf(port) +
        "])"
      );
    }
    return name;
  }
  const src = (k: string) => graph.inputSourceFor(graph.outputNode!.id, k);
  const n = src("normal");
  const normalNode = n && graph.nodesById.get(n.nodeId);
  const nh =
    normalNode?.data.kind === "normal"
      ? graph.inputSourceFor(normalNode.id, "height")
      : undefined;
  const h = src("height") ?? nh;
  const normal = nh ? "vec4(.5,.5,1.,1.)" : read(n, "uv", "vec4(.5,.5,1.,1.)");
  const base = read(src("baseColor"));
  const props = [
    read(h),
    read(src("roughness"), "uv", "gray(.6)"),
    read(src("metallic"), "uv", "gray(0.)"),
    read(nh),
  ].map((e) => e + ".r");
  const ao = read(src("ao"), "uv", "gray(1.)");
  const shader =
    common +
    `
uniform vec2 resolution;
uniform float p[${Math.max(1, params.length)}];
${bindings.map((_, i) => "uniform sampler2D tex" + i + ";").join("\n")}
layout(location=0) out vec4 baseColor;
layout(location=1) out vec4 properties;
layout(location=2) out vec4 aux;
layout(location=3) out float aoOut;
void main(){
  vec2 uv=floor(gl_FragCoord.xy)/resolution;
  ${lines.join("\n  ")}
  baseColor=${base};
  properties=clamp(vec4(${props}),0.,1.);
  aux=${normal};
  aoOut=${ao}.r;
}`;
  return {
    shader,
    bindings,
    params,
    deriveNormal: !!nh,
    deriveAO: !!h && !src("ao"),
    strength: normalNode?.data.values.strength ?? 1,
  };
}
