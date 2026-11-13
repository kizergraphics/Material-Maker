"use client";

import {
  ArcRotateCamera,
  Color3,
  Color4,
  CubeTexture,
  DefaultRenderingPipeline,
  DirectionalLight,
  RawTexture,
  Engine,
  HemisphericLight,
  ImageProcessingConfiguration,
  MaterialPluginBase,
  Mesh,
  MeshBuilder,
  MirrorTexture,
  PBRMaterial,
  Plane,
  Scene,
  ShaderLanguage,
  ShadowGenerator,
  StandardMaterial,
  Texture,
  Vector3,
} from "@babylonjs/core";
import type {
  BaseTexture,
  MaterialDefines,
  UniformBuffer,
} from "@babylonjs/core";
import { useEffect, useRef, useState } from "react";
import { createPreviewMesh, type PreviewMeshGroup } from "../core/preview-mesh";
import { PREVIEW_SHAPE_LABELS } from "../core/material-types";
import type { MaterialEvaluation } from "../core/material-evaluator";
import type {
  MapGenerationSettings,
  PreviewChannel,
  PreviewSceneSettings,
  PreviewShape,
} from "../core/material-types";

type Props = {
  evaluation: MaterialEvaluation;
  floorEvaluation?: MaterialEvaluation;
  shape: PreviewShape;
  channel: PreviewChannel;
  showGrid: boolean;
  autoRotate: boolean;
  uvTiling: UvTiling;
  onUvTilingChange: (tiling: UvTiling) => void;
  sceneSettings: PreviewSceneSettings;
  mapSettings: MapGenerationSettings;
  className?: string;
};

function environmentFace(top: string, bottom: string, highlight?: string) {
  const canvas = document.createElement("canvas");
  canvas.width = 96;
  canvas.height = 96;
  const context = canvas.getContext("2d");
  if (!context) return "";
  const gradient = context.createLinearGradient(0, 0, 0, 96);
  gradient.addColorStop(0, top);
  gradient.addColorStop(1, bottom);
  context.fillStyle = gradient;
  context.fillRect(0, 0, 96, 96);
  if (highlight) {
    const softbox = context.createRadialGradient(29, 22, 2, 29, 22, 43);
    softbox.addColorStop(0, highlight);
    softbox.addColorStop(1, "rgba(255,255,255,0)");
    context.fillStyle = softbox;
    context.fillRect(0, 0, 96, 96);
  }
  return canvas.toDataURL("image/png");
}

function createStudioEnvironment(scene: Scene) {
  const environment = CubeTexture.CreateFromImages([
    environmentFace("#d89d69", "#182331", "rgba(255,244,220,.92)"),
    environmentFace("#6884ad", "#121820", "rgba(190,218,255,.7)"),
    environmentFace("#d9e2e7", "#68727c", "rgba(255,255,255,.96)"),
    environmentFace("#20272d", "#070a0c"),
    environmentFace("#8093a8", "#151a20", "rgba(218,234,255,.55)"),
    environmentFace("#b88056", "#11171c", "rgba(255,225,190,.6)"),
  ], scene, false);
  environment.name = "procedural-studio-environment";
  environment.gammaSpace = true;
  environment.level = 0.74;
  scene.environmentTexture = environment;
  scene.environmentIntensity = 0.82;
}

type TriPlanarTextures = {
  albedo?: BaseTexture;
  normal?: BaseTexture;
  orm?: BaseTexture;
};

type UploadedTexture = {
  texture: RawTexture;
  pixels: Uint8ClampedArray;
};

type OrmSources = {
  ambientOcclusion: Uint8ClampedArray;
  roughness: Uint8ClampedArray;
  metallic: Uint8ClampedArray;
};

type PreviewGpuState = {
  structureKey: string;
  albedo?: UploadedTexture;
  normal?: UploadedTexture;
  orm?: UploadedTexture;
  ormSources?: OrmSources;
};

type PreviewMappingMode = "uv" | "triplanar";
type UvTiling = 1 | 2 | 4;

class TriPlanarPBRPlugin extends MaterialPluginBase {
  private readonly textures: TriPlanarTextures;
  private readonly heightDepth: number;

  constructor(material: PBRMaterial, textures: TriPlanarTextures, heightDepth = 0) {
    // Babylon inspects custom shader code while a plugin is registered. Defer
    // registration until subclass state exists so getCustomCode can read it.
    super(material, "seamless-triplanar", 200, {}, false, false, true);
    this.textures = textures;
    this.heightDepth = heightDepth;
    this._pluginManager._addPlugin(this);
    this._enable(true);
  }

  override getClassName() {
    return "TriPlanarPBRPlugin";
  }

  override isCompatible(shaderLanguage: ShaderLanguage) {
    return shaderLanguage === ShaderLanguage.GLSL;
  }

  override prepareDefinesBeforeAttributes(defines: MaterialDefines) {
    defines._needNormals = true;
  }

  override getSamplers(samplers: string[]) {
    if (this.textures.albedo) samplers.push("triAlbedoSampler");
    if (this.textures.normal) samplers.push("triNormalSampler");
    if (this.textures.orm) samplers.push("triOrmSampler");
  }

  override bindForSubMesh(uniformBuffer: UniformBuffer) {
    if (this.textures.albedo) uniformBuffer.setTexture("triAlbedoSampler", this.textures.albedo);
    if (this.textures.normal) uniformBuffer.setTexture("triNormalSampler", this.textures.normal);
    if (this.textures.orm) uniformBuffer.setTexture("triOrmSampler", this.textures.orm);
  }

  override getActiveTextures(activeTextures: BaseTexture[]) {
    for (const texture of Object.values(this.textures)) {
      if (texture) activeTextures.push(texture);
    }
  }

  override hasTexture(texture: BaseTexture) {
    return Object.values(this.textures).includes(texture);
  }

  override dispose(forceDisposeTextures?: boolean) {
    if (!forceDisposeTextures) return;
    for (const texture of new Set(Object.values(this.textures))) texture?.dispose();
  }

  override getCustomCode(shaderType: string): Record<string, string> {
    if (shaderType === "vertex") {
      return {
        CUSTOM_VERTEX_DEFINITIONS: `
          varying vec3 triPosition;
          varying vec3 triNormal;
          varying vec3 triWorldAxisX;
          varying vec3 triWorldAxisY;
          varying vec3 triWorldAxisZ;
        `,
        CUSTOM_VERTEX_UPDATE_WORLDPOS: `
          triPosition = positionUpdated;
          triNormal = normalize(normalUpdated);
          triWorldAxisX = normalize(normalWorld * vec3(1.0, 0.0, 0.0));
          triWorldAxisY = normalize(normalWorld * vec3(0.0, 1.0, 0.0));
          triWorldAxisZ = normalize(normalWorld * vec3(0.0, 0.0, 1.0));
        `,
      };
    }

    const samplerDeclarations = [
      this.textures.albedo ? "uniform sampler2D triAlbedoSampler;" : "",
      this.textures.normal ? "uniform sampler2D triNormalSampler;" : "",
      this.textures.orm ? "uniform sampler2D triOrmSampler;" : "",
    ].join("\n");

    return {
      CUSTOM_FRAGMENT_DEFINITIONS: `
        ${samplerDeclarations}
        varying vec3 triPosition;
        varying vec3 triNormal;
        varying vec3 triWorldAxisX;
        varying vec3 triWorldAxisY;
        varying vec3 triWorldAxisZ;

        vec3 seamlessTriWeights(vec3 surfaceNormal) {
          vec3 weights = pow(max(abs(surfaceNormal) - 0.025, vec3(0.0)), vec3(5.0));
          return weights / max(weights.x + weights.y + weights.z, 0.00001);
        }

        vec2 seamlessTriUv(vec2 uv, vec2 viewDirection) {
          ${this.textures.normal && this.heightDepth > 0 ? `
            float height = texture2D(triNormalSampler, uv).a;
            return uv - ${this.heightDepth.toFixed(6)} * viewDirection * height;
          ` : "return uv;"}
        }

        vec3 seamlessTriViewDirection() {
          vec3 worldView = normalize(vEyePosition.xyz - vPositionW);
          return vec3(
            dot(worldView, normalize(triWorldAxisX)),
            dot(worldView, normalize(triWorldAxisY)),
            dot(worldView, normalize(triWorldAxisZ))
          );
        }

        vec4 seamlessTriSample(sampler2D map, vec3 position, vec3 surfaceNormal) {
          vec3 axisSign = step(vec3(0.0), surfaceNormal) * 2.0 - 1.0;
          vec3 weights = seamlessTriWeights(surfaceNormal);
          float scale = 0.72;
          vec3 viewDirection = seamlessTriViewDirection();
          vec4 projectionX = texture2D(map, seamlessTriUv(position.zy * vec2(axisSign.x, 1.0) * scale, viewDirection.zy * vec2(axisSign.x, 1.0)));
          vec4 projectionY = texture2D(map, seamlessTriUv(position.xz * vec2(axisSign.y, 1.0) * scale, viewDirection.xz * vec2(axisSign.y, 1.0)));
          vec4 projectionZ = texture2D(map, seamlessTriUv(position.xy * vec2(-axisSign.z, 1.0) * scale, viewDirection.xy * vec2(-axisSign.z, 1.0)));
          return projectionX * weights.x + projectionY * weights.y + projectionZ * weights.z;
        }

        vec3 seamlessTriNormal(sampler2D map, vec3 position, vec3 surfaceNormal) {
          vec3 axisSign = step(vec3(0.0), surfaceNormal) * 2.0 - 1.0;
          vec3 weights = seamlessTriWeights(surfaceNormal);
          float scale = 0.72;
          vec3 viewDirection = seamlessTriViewDirection();
          vec3 normalX = texture2D(map, seamlessTriUv(position.zy * vec2(axisSign.x, 1.0) * scale, viewDirection.zy * vec2(axisSign.x, 1.0))).xyz * 2.0 - 1.0;
          vec3 normalY = texture2D(map, seamlessTriUv(position.xz * vec2(axisSign.y, 1.0) * scale, viewDirection.xz * vec2(axisSign.y, 1.0))).xyz * 2.0 - 1.0;
          vec3 normalZ = texture2D(map, seamlessTriUv(position.xy * vec2(-axisSign.z, 1.0) * scale, viewDirection.xy * vec2(-axisSign.z, 1.0))).xyz * 2.0 - 1.0;
          normalX.x *= axisSign.x;
          normalY.x *= axisSign.y;
          normalZ.x *= -axisSign.z;
          // Whiteout blending preserves the mesh normal for a flat normal map.
          normalX = vec3(normalX.xy + surfaceNormal.zy, normalX.z * surfaceNormal.x);
          normalY = vec3(normalY.xy + surfaceNormal.xz, normalY.z * surfaceNormal.y);
          normalZ = vec3(normalZ.xy + surfaceNormal.xy, normalZ.z * surfaceNormal.z);
          return normalize(
            normalX.zyx * weights.x +
            normalY.xzy * weights.y +
            normalZ.xyz * weights.z
          );
        }
      `,
      CUSTOM_FRAGMENT_UPDATE_ALBEDO: this.textures.albedo
        ? "surfaceAlbedo = toLinearSpace(seamlessTriSample(triAlbedoSampler, triPosition, normalize(triNormal)).rgb);"
        : "",
      CUSTOM_FRAGMENT_BEFORE_LIGHTS: this.textures.normal
        ? `
            vec3 triObjectNormal = seamlessTriNormal(triNormalSampler, triPosition, normalize(triNormal));
            normalW = normalize(
              triWorldAxisX * triObjectNormal.x +
              triWorldAxisY * triObjectNormal.y +
              triWorldAxisZ * triObjectNormal.z
            );
          `
        : "",
      CUSTOM_FRAGMENT_UPDATE_METALLICROUGHNESS: this.textures.orm
        ? `
            vec4 triOrm = seamlessTriSample(triOrmSampler, triPosition, normalize(triNormal));
            metallicRoughness = vec2(triOrm.b, triOrm.g);
          `
        : "",
      CUSTOM_FRAGMENT_BEFORE_FINALCOLORCOMPOSITION: this.textures.orm
        ? `
            float triOcclusion = seamlessTriSample(triOrmSampler, triPosition, normalize(triNormal)).r;
            finalAmbient *= triOcclusion;
            #ifdef REFLECTION
              finalIrradiance *= mix(1.0, triOcclusion, 0.8);
            #endif
          `
        : "",
    };
  }
}

function applyMaterialToPreviewGroup(
  group: PreviewMeshGroup | null,
  material: PBRMaterial | StandardMaterial | null,
) {
  for (const mesh of group?.meshes ?? []) mesh.material = material;
}

function pixelBuffersEqual(
  previous: Uint8ClampedArray,
  next: Uint8ClampedArray,
) {
  if (previous === next) return true;
  if (previous.length !== next.length) return false;
  for (let index = 0; index < next.length; index += 1) {
    if (previous[index] !== next[index]) return false;
  }
  return true;
}

function createTexture(
  scene: Scene,
  name: string,
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): UploadedTexture {
  // Height occupies alpha in the bump texture. A canvas premultiplies RGB by
  // alpha, destroying normal vectors in black (zero-height) texels.
  const texture = RawTexture.CreateRGBATexture(
    pixels,
    width,
    height,
    scene,
    true,
    false,
    Texture.TRILINEAR_SAMPLINGMODE,
  );
  texture.name = name;
  texture.gammaSpace = true;
  texture.wrapU = Texture.WRAP_ADDRESSMODE;
  texture.wrapV = Texture.WRAP_ADDRESSMODE;
  texture.anisotropicFilteringLevel = 16;
  return { texture, pixels };
}

function applyUvTiling(texture: RawTexture, tiling: UvTiling) {
  texture.uScale = tiling;
  texture.vScale = tiling;
}

function previewResolutionLabel(width: number, height: number) {
  const maxEdge = Math.max(width, height);
  if (maxEdge >= 2048) return "2K";
  if (maxEdge >= 1024) return "1K";
  return `${maxEdge}`;
}

function updateTexture(
  uploaded: UploadedTexture | undefined,
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
) {
  if (!uploaded) return;
  if (pixels.length !== width * height * 4) {
    throw new Error("Preview texture dimensions do not match its pixel data.");
  }
  if (!pixelBuffersEqual(uploaded.pixels, pixels)) {
    uploaded.texture.update(pixels);
  }
  uploaded.pixels = pixels;
}

function packOrmTexture(
  sources: OrmSources,
  width: number,
  height: number,
  enabled: {
    ambientOcclusion: boolean;
    roughness: boolean;
    metallic: boolean;
  },
) {
  const packed = new Uint8ClampedArray(width * height * 4);
  for (let offset = 0; offset < packed.length; offset += 4) {
    packed[offset] = enabled.ambientOcclusion
      ? sources.ambientOcclusion[offset]
      : 255;
    packed[offset + 1] = enabled.roughness
      ? sources.roughness[offset]
      : 153;
    packed[offset + 2] = enabled.metallic
      ? sources.metallic[offset]
      : 0;
    packed[offset + 3] = 255;
  }
  return packed;
}

function packNormalHeightTexture(
  normal: Uint8ClampedArray,
  heightMap: Uint8ClampedArray,
  width: number,
  height: number,
  enabled: { normal: boolean; height: boolean },
) {
  const packed = new Uint8ClampedArray(width * height * 4);
  for (let offset = 0; offset < packed.length; offset += 4) {
    packed[offset] = enabled.normal ? normal[offset] : 128;
    packed[offset + 1] = enabled.normal ? normal[offset + 1] : 128;
    packed[offset + 2] = enabled.normal ? normal[offset + 2] : 255;
    packed[offset + 3] = enabled.height ? heightMap[offset] : 255;
  }
  return packed;
}

function ormSourcesEqual(
  previous: OrmSources | undefined,
  next: OrmSources,
) {
  return Boolean(
    previous &&
    pixelBuffersEqual(previous.ambientOcclusion, next.ambientOcclusion) &&
    pixelBuffersEqual(previous.roughness, next.roughness) &&
    pixelBuffersEqual(previous.metallic, next.metallic),
  );
}

export function MaterialPreview({
  evaluation,
  floorEvaluation,
  shape,
  channel,
  showGrid,
  autoRotate,
  uvTiling,
  onUvTilingChange,
  sceneSettings,
  mapSettings,
  className,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<Engine | null>(null);
  const pipelineRef = useRef<DefaultRenderingPipeline | null>(null);
  const sceneRef = useRef<Scene | null>(null);
  const previewGroupRef = useRef<PreviewMeshGroup | null>(null);
  const groundRef = useRef<Mesh | null>(null);
  const groundMaterialRef = useRef<PBRMaterial | null>(null);
  const activeGroundMaterialRef = useRef<PBRMaterial | StandardMaterial | null>(null);
  const activeGroundTexturesRef = useRef<BaseTexture[]>([]);
  const mirrorTextureRef = useRef<MirrorTexture | null>(null);
  const keyLightRef = useRef<DirectionalLight | null>(null);
  const fillLightRef = useRef<HemisphericLight | null>(null);
  const rimLightRef = useRef<DirectionalLight | null>(null);
  const shadowRef = useRef<ShadowGenerator | null>(null);
  const materialRef = useRef<PBRMaterial | StandardMaterial | null>(null);
  const gpuStateRef = useRef<PreviewGpuState | null>(null);
  const autoRotateRef = useRef(autoRotate);
  const sceneSettingsRef = useRef(sceneSettings);
  const isPointerInteractingRef = useRef(false);
  const [fps, setFps] = useState(60);
  const [modelError, setModelError] = useState<string | null>(null);
  const [mappingMode, setMappingMode] = useState<PreviewMappingMode>("uv");

  useEffect(() => {
    autoRotateRef.current = autoRotate;
  }, [autoRotate]);

  useEffect(() => {
    sceneSettingsRef.current = sceneSettings;
  }, [sceneSettings]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = new Engine(canvas, true, {
      preserveDrawingBuffer: false,
      stencil: true,
      antialias: true,
      powerPreference: "high-performance",
    }, true);
    const scene = new Scene(engine);
    scene.clearColor = new Color4(0.025, 0.029, 0.033, 1);
    scene.ambientColor = new Color3(0.035, 0.042, 0.05);
    scene.imageProcessingConfiguration.toneMappingEnabled = true;
    scene.imageProcessingConfiguration.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
    scene.imageProcessingConfiguration.exposure = 1.08;
    scene.imageProcessingConfiguration.contrast = 1.16;
    createStudioEnvironment(scene);

    const camera = new ArcRotateCamera(
      "preview-camera",
      -Math.PI / 2.4,
      Math.PI / 2.25,
      5.4,
      new Vector3(0, 0.05, 0),
      scene,
    );
    camera.lowerRadiusLimit = 3.3;
    camera.upperRadiusLimit = 8;
    camera.wheelPrecision = 50;
    camera.panningSensibility = 0;
    camera.angularSensibilityX = 1100;
    camera.angularSensibilityY = 1100;
    camera.inertia = 0.78;
    camera.minZ = 0.05;
    camera.wheelDeltaPercentage = 0.01;
    camera.useNaturalPinchZoom = true;
    camera.attachControl(canvas, true);

    const pipeline = new DefaultRenderingPipeline(
      "preview-rendering-pipeline",
      true,
      scene,
      [camera],
    );
    pipeline.samples = 4;
    pipeline.fxaaEnabled = true;
    pipeline.bloomEnabled = true;
    pipeline.bloomThreshold = 0.92;
    pipeline.bloomWeight = 0.1;
    pipeline.bloomKernel = 40;
    pipelineRef.current = pipeline;

    const keyLight = new DirectionalLight(
      "key-light",
      new Vector3(-0.6, -1, 0.55),
      scene,
    );
    keyLight.position = new Vector3(4, 6, -4);
    keyLight.intensity = 4.1;
    keyLight.diffuse = new Color3(1, 0.84, 0.68);
    keyLight.shadowMinZ = 0.1;
    keyLight.shadowMaxZ = 20;
    keyLightRef.current = keyLight;

    const shadows = new ShadowGenerator(1024, keyLight);
    shadows.useBlurExponentialShadowMap = true;
    shadows.blurKernel = 24;
    shadows.bias = 0.0007;
    shadows.normalBias = 0.025;
    shadows.setDarkness(0.34);
    shadowRef.current = shadows;

    const fill = new HemisphericLight(
      "fill-light",
      new Vector3(0.25, 1, -0.25),
      scene,
    );
    fill.intensity = 1.15;
    fill.diffuse = new Color3(0.58, 0.72, 1);
    fill.groundColor = new Color3(0.035, 0.04, 0.052);
    fillLightRef.current = fill;

    const rim = new DirectionalLight(
      "rim-light",
      new Vector3(0.75, -0.2, -0.8),
      scene,
    );
    rim.intensity = 2.2;
    rim.diffuse = new Color3(0.35, 0.55, 1);
    rimLightRef.current = rim;

    const ground = MeshBuilder.CreateGround(
      "studio-floor",
      { width: 12, height: 12 },
      scene,
    );
    ground.position.y = sceneSettingsRef.current.groundHeight;
    const mirrorTexture = new MirrorTexture(
      "floor-reflection",
      512,
      scene,
      true,
    );
    mirrorTexture.mirrorPlane = Plane.FromPositionAndNormal(
      new Vector3(0, ground.position.y, 0),
      Vector3.Down(),
    );
    mirrorTexture.level = sceneSettingsRef.current.ground.reflection;
    mirrorTextureRef.current = mirrorTexture;

    const groundMaterial = new PBRMaterial("floor-material", scene);
    groundMaterial.albedoColor = Color3.FromHexString(
      sceneSettingsRef.current.ground.color,
    );
    groundMaterial.roughness = sceneSettingsRef.current.ground.roughness;
    groundMaterial.metallic = sceneSettingsRef.current.ground.metallic;
    groundMaterial.environmentIntensity = sceneSettingsRef.current.ground.reflection;
    groundMaterial.reflectionTexture = mirrorTexture;
    ground.material = groundMaterial;
    ground.receiveShadows = true;
    groundRef.current = ground;
    groundMaterialRef.current = groundMaterial;

    engineRef.current = engine;
    sceneRef.current = scene;

    const beginPointerInteraction = () => {
      isPointerInteractingRef.current = true;
    };
    const endPointerInteraction = () => {
      isPointerInteractingRef.current = false;
    };
    canvas.addEventListener("pointerdown", beginPointerInteraction);
    window.addEventListener("pointerup", endPointerInteraction);
    window.addEventListener("pointercancel", endPointerInteraction);

    scene.onBeforeRenderObservable.add(() => {
      if (previewGroupRef.current && autoRotateRef.current && !isPointerInteractingRef.current) {
        previewGroupRef.current.root.rotation.y += engine.getDeltaTime() * 0.00012;
      }
    });

    engine.runRenderLoop(() => scene.render());
    const resizeObserver = new ResizeObserver(() => engine.resize());
    resizeObserver.observe(canvas);
    const fpsTimer = window.setInterval(
      () => setFps(Math.round(engine.getFps() || 0)),
      1000,
    );

    return () => {
      window.clearInterval(fpsTimer);
      resizeObserver.disconnect();
      canvas.removeEventListener("pointerdown", beginPointerInteraction);
      window.removeEventListener("pointerup", endPointerInteraction);
      window.removeEventListener("pointercancel", endPointerInteraction);
      previewGroupRef.current?.dispose();
      previewGroupRef.current = null;
      scene.dispose();
      engine.dispose();
      sceneRef.current = null;
      engineRef.current = null;
      pipelineRef.current = null;
      shadowRef.current = null;
      groundRef.current = null;
      groundMaterialRef.current = null;
      activeGroundMaterialRef.current = null;
      activeGroundTexturesRef.current = [];
      mirrorTextureRef.current = null;
      keyLightRef.current = null;
      fillLightRef.current = null;
      rimLightRef.current = null;
      materialRef.current = null;
      gpuStateRef.current = null;
    };
  }, []);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    let cancelled = false;
    const camera = scene.activeCamera;
    if (camera instanceof ArcRotateCamera) {
      camera.beta = shape === "plane" ? Math.PI / 4 : Math.PI / 2.25;
      camera.inertialBetaOffset = 0;
    }
    for (const mesh of previewGroupRef.current?.meshes ?? []) {
      shadowRef.current?.removeShadowCaster(mesh);
    }
    if (mirrorTextureRef.current) mirrorTextureRef.current.renderList = [];
    // The material and GPU textures are reused by the replacement mesh.
    previewGroupRef.current?.dispose();
    previewGroupRef.current = null;

    void createPreviewMesh(scene, shape)
      .then((group) => {
        if (cancelled || scene.isDisposed) {
          group.dispose();
          return;
        }
        setModelError(null);
        for (const mesh of group.meshes) {
          mesh.material = materialRef.current;
          shadowRef.current?.addShadowCaster(mesh, true);
        }
        group.root.position.y = sceneSettingsRef.current.modelHeight;
        if (mirrorTextureRef.current) {
          mirrorTextureRef.current.renderList = group.meshes;
        }
        group.root.setEnabled(true);
        previewGroupRef.current = group;
      })
      .catch((error: unknown) => {
        if (cancelled || scene.isDisposed) return;
        console.error(`Unable to load the ${PREVIEW_SHAPE_LABELS[shape]} preview model.`, error);
        setModelError(`${PREVIEW_SHAPE_LABELS[shape]} could not load. Showing a sphere.`);
        const fallback = MeshBuilder.CreateSphere(
          "preview-mesh-fallback",
          { diameter: 2.75, segments: 96 },
          scene,
        );
        fallback.material = materialRef.current;
        shadowRef.current?.addShadowCaster(fallback, true);
        fallback.position.y = sceneSettingsRef.current.modelHeight;
        if (mirrorTextureRef.current) {
          mirrorTextureRef.current.renderList = [fallback];
        }
        previewGroupRef.current = { root: fallback, meshes: [fallback], dispose: () => fallback.dispose(false, false) };
      });

    return () => {
      cancelled = true;
    };
  }, [shape]);

  useEffect(() => {
    const scene = sceneRef.current;
    const ground = groundRef.current;
    const groundMaterial = groundMaterialRef.current;
    const mirrorTexture = mirrorTextureRef.current;

    if (previewGroupRef.current) {
      previewGroupRef.current.root.position.y = sceneSettings.modelHeight;
    }
    if (ground) ground.position.y = sceneSettings.groundHeight;
    if (mirrorTexture) {
      mirrorTexture.mirrorPlane = Plane.FromPositionAndNormal(
        new Vector3(0, sceneSettings.groundHeight, 0),
        Vector3.Down(),
      );
      mirrorTexture.level = sceneSettings.ground.reflection;
    }
    if (groundMaterial) {
      groundMaterial.albedoColor = Color3.FromHexString(sceneSettings.ground.color);
      groundMaterial.roughness = sceneSettings.ground.roughness;
      groundMaterial.metallic = sceneSettings.ground.metallic;
      groundMaterial.environmentIntensity = sceneSettings.ground.reflection;
    }
    if (scene) scene.environmentIntensity = sceneSettings.environmentIntensity;
    if (keyLightRef.current) {
      keyLightRef.current.intensity = sceneSettings.lights.key.intensity;
      keyLightRef.current.diffuse = Color3.FromHexString(sceneSettings.lights.key.color);
    }
    if (fillLightRef.current) {
      fillLightRef.current.intensity = sceneSettings.lights.fill.intensity;
      fillLightRef.current.diffuse = Color3.FromHexString(sceneSettings.lights.fill.color);
    }
    if (rimLightRef.current) {
      rimLightRef.current.intensity = sceneSettings.lights.rim.intensity;
      rimLightRef.current.diffuse = Color3.FromHexString(sceneSettings.lights.rim.color);
    }
  }, [sceneSettings]);

  useEffect(() => {
    if (groundRef.current) groundRef.current.isVisible = showGrid;
  }, [showGrid]);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    const beauty = channel === "material";
    scene.imageProcessingConfiguration.toneMappingEnabled = beauty;
    scene.imageProcessingConfiguration.exposure = beauty ? 1.08 : 1;
    scene.imageProcessingConfiguration.contrast = beauty ? 1.16 : 1;
    if (pipelineRef.current) pipelineRef.current.bloomEnabled = beauty;
  }, [channel]);

  const previewAlbedo =
    channel === "material" || channel === "baseColor" ? evaluation.albedo : null;
  const previewHeight = channel === "height" ? evaluation.heightMap : null;
  const previewNormal =
    channel === "material" || channel === "normal" ? evaluation.normal : null;
  const previewRoughness =
    channel === "material" || channel === "roughness" ? evaluation.roughness : null;
  const previewMetallic =
    channel === "material" || channel === "metallic" ? evaluation.metallic : null;
  const previewAo =
    channel === "material" || channel === "ao" ? evaluation.ambientOcclusion : null;
  const materialBaseColorEnabled =
    channel === "material" && mapSettings.baseColor.enabled;
  const materialNormalEnabled =
    channel === "material" && mapSettings.normal.enabled;
  const materialHeightEnabled =
    channel === "material" && mapSettings.height.enabled;
  const materialHeightDepth = materialHeightEnabled
    ? mapSettings.height.depth
    : 0;
  const materialRoughnessEnabled =
    channel === "material" && mapSettings.roughness.enabled;
  const materialMetallicEnabled =
    channel === "material" && mapSettings.metallic.enabled;
  const materialAoEnabled =
    channel === "material" && mapSettings.ao.enabled;
  const materialStructureKey = [
    channel,
    mappingMode,
    uvTiling,
    evaluation.width,
    evaluation.height,
    materialBaseColorEnabled,
    materialNormalEnabled,
    materialHeightEnabled,
    materialHeightDepth,
    materialRoughnessEnabled,
    materialMetallicEnabled,
    materialAoEnabled,
  ].join(":");

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    const currentGpuState = gpuStateRef.current;

    if (currentGpuState?.structureKey === materialStructureKey) {
      if (channel === "material") {
        if (materialBaseColorEnabled) {
          updateTexture(
            currentGpuState.albedo,
            evaluation.albedo,
            evaluation.width,
            evaluation.height,
          );
        }
        if (materialNormalEnabled || materialHeightEnabled) {
          updateTexture(
            currentGpuState.normal,
            packNormalHeightTexture(
              evaluation.normal,
              evaluation.heightMap,
              evaluation.width,
              evaluation.height,
              {
                normal: materialNormalEnabled,
                height: materialHeightEnabled,
              },
            ),
            evaluation.width,
            evaluation.height,
          );
        }
        const ormSources = {
          ambientOcclusion: evaluation.ambientOcclusion,
          roughness: evaluation.roughness,
          metallic: evaluation.metallic,
        };
        if (!ormSourcesEqual(currentGpuState.ormSources, ormSources)) {
          updateTexture(
            currentGpuState.orm,
            packOrmTexture(
              ormSources,
              evaluation.width,
              evaluation.height,
              {
                ambientOcclusion: materialAoEnabled,
                roughness: materialRoughnessEnabled,
                metallic: materialMetallicEnabled,
              },
            ),
            evaluation.width,
            evaluation.height,
          );
        }
        currentGpuState.ormSources = ormSources;
      } else {
        const pixels = channel === "baseColor"
          ? evaluation.albedo
          : channel === "height"
            ? evaluation.heightMap
            : channel === "normal"
              ? evaluation.normal
              : channel === "roughness"
                ? evaluation.roughness
                : channel === "metallic"
                  ? evaluation.metallic
                  : evaluation.ambientOcclusion;
        updateTexture(
          currentGpuState.albedo,
          pixels,
          evaluation.width,
          evaluation.height,
        );
      }
      return;
    }

    materialRef.current?.dispose(true, true);
    const nextGpuState: PreviewGpuState = {
      structureKey: materialStructureKey,
    };

    let material: PBRMaterial;
    if (channel === "normal") {
      const normal = createTexture(
        scene,
        "generated-normal",
        previewNormal!,
        evaluation.width,
        evaluation.height,
      );
      const diagnostic = new PBRMaterial("normal-diagnostic", scene);
      diagnostic.unlit = true;
      diagnostic.albedoColor = Color3.White();
      nextGpuState.albedo = normal;
      if (mappingMode === "triplanar") {
        new TriPlanarPBRPlugin(diagnostic, { albedo: normal.texture });
      } else {
        applyUvTiling(normal.texture, uvTiling);
        diagnostic.albedoTexture = normal.texture;
      }
      material = diagnostic;
    } else if (
      channel === "height" ||
      channel === "roughness" ||
      channel === "metallic" ||
      channel === "ao"
    ) {
      const pixels = channel === "height"
        ? previewHeight!
        : channel === "roughness"
          ? previewRoughness!
          : channel === "metallic"
            ? previewMetallic!
            : previewAo!;
      const diagnosticTexture = createTexture(
        scene,
        `${channel}-diagnostic`,
        pixels,
        evaluation.width,
        evaluation.height,
      );
      const diagnostic = new PBRMaterial(`${channel}-diagnostic`, scene);
      diagnostic.unlit = true;
      diagnostic.albedoColor = Color3.White();
      nextGpuState.albedo = diagnosticTexture;
      if (mappingMode === "triplanar") {
        new TriPlanarPBRPlugin(diagnostic, {
          albedo: diagnosticTexture.texture,
        });
      } else {
        applyUvTiling(diagnosticTexture.texture, uvTiling);
        diagnostic.albedoTexture = diagnosticTexture.texture;
      }
      material = diagnostic;
    } else {
      const pbr = new PBRMaterial("generated-pbr", scene);
      const triPlanarTextures: TriPlanarTextures = {};
      if (channel !== "material" || materialBaseColorEnabled) {
        const albedo = createTexture(
          scene,
          "generated-albedo",
          previewAlbedo!,
          evaluation.width,
          evaluation.height,
        );
        nextGpuState.albedo = albedo;
        if (mappingMode === "triplanar") {
          triPlanarTextures.albedo = albedo.texture;
        } else {
          applyUvTiling(albedo.texture, uvTiling);
          pbr.albedoTexture = albedo.texture;
        }
      } else {
        pbr.albedoColor = new Color3(0.5, 0.5, 0.5);
      }
      if (channel === "material") {
        const ormSources = {
          ambientOcclusion: previewAo!,
          roughness: previewRoughness!,
          metallic: previewMetallic!,
        };
        const orm = createTexture(
          scene,
          "generated-orm",
          packOrmTexture(
            ormSources,
            evaluation.width,
            evaluation.height,
            {
              ambientOcclusion: materialAoEnabled,
              roughness: materialRoughnessEnabled,
              metallic: materialMetallicEnabled,
            },
          ),
          evaluation.width,
          evaluation.height,
        );
        nextGpuState.orm = orm;
        nextGpuState.ormSources = ormSources;
        pbr.metallic = 1;
        pbr.roughness = 1;
        orm.texture.gammaSpace = false;
        if (mappingMode === "triplanar") {
          triPlanarTextures.orm = orm.texture;
        } else {
          applyUvTiling(orm.texture, uvTiling);
          pbr.metallicTexture = orm.texture;
          pbr.useAmbientOcclusionFromMetallicTextureRed = true;
          pbr.useRoughnessFromMetallicTextureAlpha = false;
          pbr.useRoughnessFromMetallicTextureGreen = true;
          pbr.useMetallnessFromMetallicTextureBlue = true;
        }
        if (materialNormalEnabled || materialHeightEnabled) {
          const normal = createTexture(
            scene,
            "generated-normal-height",
            packNormalHeightTexture(
              evaluation.normal,
              evaluation.heightMap,
              evaluation.width,
              evaluation.height,
              {
                normal: materialNormalEnabled,
                height: materialHeightEnabled,
              },
            ),
            evaluation.width,
            evaluation.height,
          );
          nextGpuState.normal = normal;
          normal.texture.gammaSpace = false;
          normal.texture.hasAlpha = materialHeightEnabled;
          if (mappingMode === "triplanar") {
            triPlanarTextures.normal = normal.texture;
          } else {
            applyUvTiling(normal.texture, uvTiling);
            pbr.bumpTexture = normal.texture;
            pbr.useParallax = materialHeightDepth > 0;
            // Occlusion parallax produces extreme UV distortion at grazing
            // angles on curved preview meshes. Shallow regular parallax keeps
            // the height relief without smearing the base color.
            pbr.useParallaxOcclusion = false;
            pbr.parallaxScaleBias = materialHeightDepth;
          }
        }
      } else {
        pbr.unlit = true;
        pbr.metallic = 0;
        pbr.roughness = 0.76;
      }
      if (mappingMode === "triplanar") {
        new TriPlanarPBRPlugin(pbr, triPlanarTextures, materialHeightDepth);
      }
      pbr.environmentIntensity = 0.9;
      pbr.directIntensity = 1.08;
      pbr.specularIntensity = 1.12;
      pbr.metallicF0Factor = 0.88;
      pbr.usePhysicalLightFalloff = true;
      pbr.enableSpecularAntiAliasing = true;
      pbr.clearCoat.isEnabled = false;
      material = pbr;
    }

    materialRef.current = material;
    gpuStateRef.current = nextGpuState;
    applyMaterialToPreviewGroup(previewGroupRef.current, material);
  }, [
    channel,
    evaluation.albedo,
    evaluation.ambientOcclusion,
    evaluation.height,
    evaluation.heightMap,
    evaluation.metallic,
    evaluation.normal,
    evaluation.roughness,
    evaluation.width,
    materialAoEnabled,
    materialBaseColorEnabled,
    materialHeightEnabled,
    materialHeightDepth,
    materialMetallicEnabled,
    materialNormalEnabled,
    materialRoughnessEnabled,
    materialStructureKey,
    mappingMode,
    previewAlbedo,
    previewAo,
    previewHeight,
    previewMetallic,
    previewNormal,
    previewRoughness,
    uvTiling,
  ]);

  useEffect(() => {
    const ground = groundRef.current;
    const studioGroundMaterial = groundMaterialRef.current;
    if (!ground || !studioGroundMaterial) return;

    activeGroundMaterialRef.current?.dispose(false, false);
    activeGroundMaterialRef.current = null;
    for (const texture of activeGroundTexturesRef.current) texture.dispose();
    activeGroundTexturesRef.current = [];

    if (sceneSettings.ground.material === "active" && materialRef.current) {
      const sourceMaterial = materialRef.current;
      let activeGroundMaterial: PBRMaterial | StandardMaterial;

      if (sourceMaterial instanceof PBRMaterial) {
        const floorMaterial = new PBRMaterial("active-floor-material", sourceMaterial.getScene());
        const gpuTextures = gpuStateRef.current;
        floorMaterial.albedoColor = sourceMaterial.albedoColor.clone();
        floorMaterial.albedoTexture = sourceMaterial.albedoTexture
          ?? gpuTextures?.albedo?.texture
          ?? null;
        floorMaterial.bumpTexture = sourceMaterial.bumpTexture
          ?? gpuTextures?.normal?.texture
          ?? null;
        floorMaterial.metallicTexture = sourceMaterial.metallicTexture
          ?? gpuTextures?.orm?.texture
          ?? null;
        floorMaterial.useAmbientOcclusionFromMetallicTextureRed =
          sourceMaterial.useAmbientOcclusionFromMetallicTextureRed;
        floorMaterial.useRoughnessFromMetallicTextureAlpha = false;
        floorMaterial.useRoughnessFromMetallicTextureGreen = false;
        floorMaterial.useMetallnessFromMetallicTextureBlue = false;
        floorMaterial.useParallax = sourceMaterial.useParallax;
        floorMaterial.useParallaxOcclusion = false;
        floorMaterial.parallaxScaleBias = sourceMaterial.parallaxScaleBias;
        floorMaterial.invertNormalMapX = sourceMaterial.invertNormalMapX;
        floorMaterial.invertNormalMapY = sourceMaterial.invertNormalMapY;
        floorMaterial.directIntensity = sourceMaterial.directIntensity;
        floorMaterial.specularIntensity = sourceMaterial.specularIntensity;
        floorMaterial.usePhysicalLightFalloff = sourceMaterial.usePhysicalLightFalloff;
        floorMaterial.enableSpecularAntiAliasing = true;
        floorMaterial.backFaceCulling = false;
        floorMaterial.twoSidedLighting = true;
        floorMaterial.unlit = sourceMaterial.unlit;
        activeGroundMaterial = floorMaterial;
      } else {
        const floorMaterial = new StandardMaterial(
          "active-floor-material",
          sourceMaterial.getScene(),
        );
        floorMaterial.diffuseColor = sourceMaterial.diffuseColor.clone();
        floorMaterial.diffuseTexture = sourceMaterial.diffuseTexture
          ?? gpuStateRef.current?.albedo?.texture
          ?? null;
        floorMaterial.bumpTexture = sourceMaterial.bumpTexture
          ?? gpuStateRef.current?.normal?.texture
          ?? null;
        floorMaterial.backFaceCulling = false;
        floorMaterial.twoSidedLighting = true;
        activeGroundMaterial = floorMaterial;
      }

      if (activeGroundMaterial instanceof PBRMaterial) {
        activeGroundMaterial.reflectionTexture = mirrorTextureRef.current;
        activeGroundMaterial.environmentIntensity = sceneSettings.ground.reflection;
        activeGroundMaterial.roughness = sceneSettings.ground.roughness;
        activeGroundMaterial.metallic = sceneSettings.ground.metallic;
      } else if (activeGroundMaterial instanceof StandardMaterial) {
        activeGroundMaterial.reflectionTexture = mirrorTextureRef.current;
      }
      activeGroundMaterialRef.current = activeGroundMaterial;
      ground.material = activeGroundMaterial;
    } else if (
      sceneSettings.ground.material === "library"
      && floorEvaluation
      && sceneRef.current
    ) {
      const floorMaterial = new PBRMaterial(
        "library-floor-material",
        sceneRef.current,
      );
      const albedo = createTexture(
        sceneRef.current,
        "library-floor-albedo",
        floorEvaluation.albedo,
        floorEvaluation.width,
        floorEvaluation.height,
      ).texture;
      const normal = createTexture(
        sceneRef.current,
        "library-floor-normal",
        packNormalHeightTexture(
          floorEvaluation.normal,
          floorEvaluation.heightMap,
          floorEvaluation.width,
          floorEvaluation.height,
          { normal: true, height: true },
        ),
        floorEvaluation.width,
        floorEvaluation.height,
      ).texture;
      const orm = createTexture(
        sceneRef.current,
        "library-floor-orm",
        packOrmTexture(
          {
            ambientOcclusion: floorEvaluation.ambientOcclusion,
            roughness: floorEvaluation.roughness,
            metallic: floorEvaluation.metallic,
          },
          floorEvaluation.width,
          floorEvaluation.height,
          { ambientOcclusion: true, roughness: false, metallic: false },
        ),
        floorEvaluation.width,
        floorEvaluation.height,
      ).texture;
      normal.gammaSpace = false;
      normal.hasAlpha = true;
      orm.gammaSpace = false;
      floorMaterial.albedoTexture = albedo;
      floorMaterial.bumpTexture = normal;
      floorMaterial.metallicTexture = orm;
      floorMaterial.useAmbientOcclusionFromMetallicTextureRed = true;
      floorMaterial.useRoughnessFromMetallicTextureAlpha = false;
      floorMaterial.useRoughnessFromMetallicTextureGreen = false;
      floorMaterial.useMetallnessFromMetallicTextureBlue = false;
      floorMaterial.useParallax = true;
      floorMaterial.useParallaxOcclusion = false;
      floorMaterial.parallaxScaleBias = 0.008;
      floorMaterial.reflectionTexture = mirrorTextureRef.current;
      floorMaterial.environmentIntensity = sceneSettings.ground.reflection;
      floorMaterial.roughness = sceneSettings.ground.roughness;
      floorMaterial.metallic = sceneSettings.ground.metallic;
      floorMaterial.enableSpecularAntiAliasing = true;
      floorMaterial.backFaceCulling = false;
      floorMaterial.twoSidedLighting = true;
      activeGroundTexturesRef.current = [albedo, normal, orm];
      activeGroundMaterialRef.current = floorMaterial;
      ground.material = floorMaterial;
    } else {
      ground.material = studioGroundMaterial;
    }

    return () => {
      if (ground.material === activeGroundMaterialRef.current) {
        ground.material = studioGroundMaterial;
      }
      activeGroundMaterialRef.current?.dispose(false, false);
      activeGroundMaterialRef.current = null;
      for (const texture of activeGroundTexturesRef.current) texture.dispose();
      activeGroundTexturesRef.current = [];
    };
  }, [
    evaluation,
    floorEvaluation,
    materialStructureKey,
    sceneSettings.ground.material,
    sceneSettings.ground.metallic,
    sceneSettings.ground.reflection,
    sceneSettings.ground.roughness,
  ]);

  return (
    <div className={`material-preview ${className ?? ""}`}>
      <canvas
        ref={canvasRef}
        className="material-preview__canvas"
        aria-label="Interactive three-dimensional material preview"
      />
      <div className="material-preview__badges" aria-hidden="true">
        <span>{previewResolutionLabel(evaluation.width, evaluation.height)} PREVIEW</span>
        <span>{fps} FPS</span>
        {shape !== "cube" && shape !== "plane" ? (
          <span>{mappingMode === "uv" ? "MODEL UVS" : "SEAMLESS TRI-PLANAR"}</span>
        ) : null}
        {channel !== "material" && !mapSettings[channel].enabled ? <span>MAP OFF</span> : null}
      </div>
      <div className="material-preview__mapping-tools">
        <div className="material-preview__mapping" role="group" aria-label="Texture mapping mode">
          <button
            type="button"
            className={mappingMode === "uv" ? "is-active" : ""}
            onClick={() => setMappingMode("uv")}
            aria-pressed={mappingMode === "uv"}
          >Model UVs</button>
          <button
            type="button"
            className={mappingMode === "triplanar" ? "is-active" : ""}
            onClick={() => setMappingMode("triplanar")}
            aria-pressed={mappingMode === "triplanar"}
          >Tri-planar</button>
        </div>
        {mappingMode === "uv" ? (
          <label className="material-preview__uv-tiling">
            <span>UV tile</span>
            <select
              aria-label="UV texture tiling"
              value={uvTiling}
              onChange={(event) =>
                onUvTilingChange(Number(event.target.value) as UvTiling)
              }
            >
              <option value={1}>1×</option>
              <option value={2}>2×</option>
              <option value={4}>4×</option>
            </select>
          </label>
        ) : null}
      </div>
      <div className="material-preview__hint" role={modelError ? "status" : undefined}>
        {modelError ?? `${PREVIEW_SHAPE_LABELS[shape]} · Drag to orbit · Scroll to zoom`}
      </div>
    </div>
  );
}
