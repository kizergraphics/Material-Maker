import type { CompiledMaterialGraph } from "./material-graph-compiler";
import type { MaterialEvaluation } from "./material-evaluator";
import { compileGpuGraph, type Binding } from "./graph-gpu-compiler";
import { evolve, header, resolveMaps } from "./graph-shaders";
import { SIDE, initialVolume, volumeParameters } from "./volume";

const vertex =
  header +
  `
void main(){
  vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  gl_Position=vec4(p*2.-1.,0.,1.);
}`;

class Device {
  programs = new Map<string, WebGLProgram>();
  volumes = new Map<string, WebGLTexture>();
  constructor(readonly gl: WebGL2RenderingContext) {
    gl.disable(gl.DITHER);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  }
  program(source: string) {
    const gl = this.gl;
    let program = this.programs.get(source);
    if (!program) {
      const created = gl.createProgram();
      if (!created) throw Error("Program allocation failed");
      try {
        for (const [kind, code] of [
          [gl.VERTEX_SHADER, vertex],
          [gl.FRAGMENT_SHADER, source],
        ] as const) {
          const shader = gl.createShader(kind);
          if (!shader) throw Error("Shader allocation failed");
          gl.shaderSource(shader, code);
          gl.compileShader(shader);
          gl.attachShader(created, shader);
          gl.deleteShader(shader);
          if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
            throw Error(gl.getShaderInfoLog(shader) || "Compile failed");
        }
        gl.linkProgram(created);
        if (!gl.getProgramParameter(created, gl.LINK_STATUS))
          throw Error(gl.getProgramInfoLog(created) || "Link failed");
      } catch (e) {
        gl.deleteProgram(created);
        throw e;
      }
      if (this.programs.size >= 12) {
        const oldest = this.programs.keys().next().value!;
        gl.deleteProgram(this.programs.get(oldest)!);
        this.programs.delete(oldest);
      }
      program = created;
      this.programs.set(source, program);
    }
    gl.useProgram(program);
    return program;
  }
}

let device: Device | null | undefined;
function getDevice() {
  if (device === undefined || device?.gl.isContextLost()) {
    const gl = new OffscreenCanvas(1, 1).getContext("webgl2", {
      depth: false,
      antialias: false,
    });
    device = gl?.getExtension("EXT_color_buffer_float") ? new Device(gl) : null;
  }
  return device;
}

// Throw on any error. The caller discards the entire attempt and evaluates
// the original graph on the CPU, never combining partial and fallback maps.
export function bakeGraph(
  graph: CompiledMaterialGraph,
  width: number,
  height: number,
  inputs: MaterialEvaluation | undefined,
  warnings: string[],
): MaterialEvaluation {
  const gpu = getDevice();
  if (!gpu) throw Error("Floating point render targets unavailable");
  const gl = gpu.gl;
  const plan = compileGpuGraph(graph);
  const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  if (
    Math.max(width, height) > limit ||
    plan.bindings.length > gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS)
  ) {
    throw Error("Graph exceeds device limits");
  }
  const newVolumes = new Map<string, WebGLTexture>();
  const textures = new Set<WebGLTexture>();
  const frames: WebGLFramebuffer[] = [];
  function texture(
    w: number,
    h: number,
    internal: number,
    format: number,
    type: number,
    data: Float32Array | Uint8Array | null = null,
  ) {
    const t = gl.createTexture();
    if (!t) throw Error("Texture allocation failed");
    textures.add(t);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
    return t;
  }
  function target(w: number, h: number, attachments: WebGLTexture[]) {
    const fb = gl.createFramebuffer();
    if (!fb) throw Error("Framebuffer allocation failed");
    frames.push(fb);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.drawBuffers(
      attachments.map((t, i) => {
        const slot = gl.COLOR_ATTACHMENT0 + i;
        gl.framebufferTexture2D(gl.FRAMEBUFFER, slot, gl.TEXTURE_2D, t, 0);
        return slot;
      }),
    );
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      throw Error("Incomplete GPU target");
    gl.viewport(0, 0, w, h);
    return fb;
  }
  function bind(
    program: WebGLProgram,
    name: string,
    unit: number,
    t: WebGLTexture,
  ) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.uniform1i(gl.getUniformLocation(program, name), unit);
  }
  function upload(spec: Binding) {
    if (spec.kind === "texture") {
      if (!inputs) throw Error("Missing image data");
      const key = (
        {
          baseColor: "albedo",
          height: "heightMap",
          ao: "ambientOcclusion",
          roughness: "roughness",
          metallic: "metallic",
          normal: "normal",
        } as const
      )[spec.channel];
      const map = inputs[key];
      if (map.length !== width * height * 4) throw Error("Incomplete image");
      return texture(
        width,
        height,
        gl.RGBA8,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        new Uint8Array(map.buffer, map.byteOffset, map.length),
      );
    }
    if (spec.kind === "cells") {
      const { size, cells } = spec.field;
      const data = new Float32Array(8 * cells.length);
      cells.forEach((c, i) => {
        data.set([c.x, c.y, c.cos, c.sin], i * 4);
        data.set([c.width, c.depth, c.height, c.tint], (i + cells.length) * 4);
      });
      return texture(size, size * 2, gl.RGBA32F, gl.RGBA, gl.FLOAT, data);
    }
    const params = volumeParameters(spec.values);
    const key = JSON.stringify(params);
    const existing = newVolumes.get(key) ?? gpu!.volumes.get(key);
    if (existing) return existing;
    const layers = [initialVolume(params), null].map((data) =>
      texture(SIDE, SIDE * SIDE, gl.RG32F, gl.RG, gl.FLOAT, data),
    );
    const passes = layers.map((t) => target(SIDE, SIDE * SIDE, [t]));
    const prog = gpu!.program(evolve);
    gl.uniform2f(
      gl.getUniformLocation(prog, "rates"),
      params.feed,
      params.kill,
    );
    for (let i = 0; i < params.steps; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, passes[(i + 1) % 2]);
      bind(prog, "field", 0, layers[i % 2]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    newVolumes.set(key, layers[params.steps % 2]);
    return layers[params.steps % 2];
  }
  const rgba = () =>
    texture(width, height, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
  const count = width * height;
  const read = (slot: number) => {
    const bytes = new Uint8ClampedArray(count * 4);
    gl.readBuffer(gl.COLOR_ATTACHMENT0 + slot);
    gl.readPixels(
      0,
      0,
      width,
      height,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array(bytes.buffer),
    );
    return bytes;
  };
  try {
    const sources = plan.bindings.map(upload);
    const properties = texture(width, height, gl.RGBA32F, gl.RGBA, gl.FLOAT);
    const normals = rgba(),
      ao = texture(width, height, gl.R8, gl.RED, gl.UNSIGNED_BYTE);
    target(width, height, [rgba(), properties, normals, ao]);
    const program = gpu.program(plan.shader);
    sources.forEach((t, i) => bind(program, "tex" + i, i, t));
    gl.uniform2f(gl.getUniformLocation(program, "resolution"), width, height);
    if (plan.params.length)
      gl.uniform1fv(gl.getUniformLocation(program, "p[0]"), plan.params);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const albedo = read(0);
    target(width, height, [rgba(), rgba()]);
    const post = gpu.program(resolveMaps);
    bind(post, "props", 0, properties);
    bind(post, "normalMap", 1, normals);
    bind(post, "aoMap", 2, ao);
    gl.uniform1f(gl.getUniformLocation(post, "strength"), plan.strength);
    gl.uniform1i(
      gl.getUniformLocation(post, "deriveNormal"),
      +plan.deriveNormal,
    );
    gl.uniform1i(gl.getUniformLocation(post, "deriveAO"), +plan.deriveAO);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const normal = read(0),
      maps = read(1);
    const err = gl.getError();
    if (err !== gl.NO_ERROR || gl.isContextLost())
      throw Error("WebGL bake failed: " + err);
    // Publish only successful simulations. Projection edits reuse the same 3D field.
    for (const [key, t] of newVolumes) {
      if (gpu.volumes.size >= 6) {
        const oldest = gpu.volumes.keys().next().value!;
        gl.deleteTexture(gpu.volumes.get(oldest)!);
        gpu.volumes.delete(oldest);
      }
      textures.delete(t);
      gpu.volumes.set(key, t);
    }
    const unpack = (channel: number) => {
      const pixels = new Uint8ClampedArray(count * 4);
      let total = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const value = maps[i + channel];
        pixels[i] = pixels[i + 1] = pixels[i + 2] = value;
        pixels[i + 3] = 255;
        total += value;
      }
      return { pixels, mean: total / (count * 255) };
    };
    const roughness = unpack(1),
      metallic = unpack(2);
    return {
      backend: "gpu",
      width,
      height,
      albedo,
      normal,
      heightMap: unpack(0).pixels,
      ambientOcclusion: unpack(3).pixels,
      roughness: roughness.pixels,
      metallic: metallic.pixels,
      roughnessValue: roughness.mean,
      metallicValue: metallic.mean,
      warnings,
    };
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    frames.forEach((fb) => gl.deleteFramebuffer(fb));
    textures.forEach((t) => gl.deleteTexture(t));
  }
}
