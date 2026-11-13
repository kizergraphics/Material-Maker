import type { Edge, Node } from "@xyflow/react";
import { createMaterialNodeData } from "./material-node-registry";
import type {
  MaterialNodeCategory,
  MaterialNodeKind,
  NodeValueMap,
  TextureMapChannel,
} from "./material-node-registry";

export type {
  MaterialNodeCategory,
  MaterialNodeKind,
  NodeValueMap,
  TextureMapChannel,
} from "./material-node-registry";

export const PROJECT_SCHEMA_VERSION = 4 as const;

export const PREVIEW_SHAPES = ["sphere", "cube", "plane", "unity"] as const;
export type PreviewShape = (typeof PREVIEW_SHAPES)[number];
export const DEFAULT_PREVIEW_SHAPE: PreviewShape = "sphere";
export const PREVIEW_SHAPE_LABELS: Record<PreviewShape, string> = {
  sphere: "Original model",
  cube: "Cube",
  plane: "Plane",
  unity: "Unity Inspector sphere",
};
export type PreviewChannel = "material" | TextureMapChannel;

export interface PreviewLightSettings {
  intensity: number;
  color: string;
}

export interface PreviewSceneSettings {
  modelHeight: number;
  groundHeight: number;
  environmentIntensity: number;
  ground: {
    material: "studio" | "active" | "library";
    materialProjectId: string | null;
    color: string;
    roughness: number;
    metallic: number;
    reflection: number;
  };
  lights: {
    key: PreviewLightSettings;
    fill: PreviewLightSettings;
    rim: PreviewLightSettings;
  };
}

export const DEFAULT_PREVIEW_SCENE_SETTINGS: PreviewSceneSettings = {
  modelHeight: 0,
  groundHeight: -1.58,
  environmentIntensity: 0.82,
  ground: {
    material: "studio",
    materialProjectId: null,
    color: "#252a2f",
    roughness: 0.24,
    metallic: 0.45,
    reflection: 0.72,
  },
  lights: {
    key: { intensity: 4.1, color: "#ffd6ad" },
    fill: { intensity: 1.15, color: "#94b8ff" },
    rim: { intensity: 2.2, color: "#598cff" },
  },
};

export interface SourceTextureAsset {
  name: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  dataUrl: string;
  width: number;
  height: number;
  sizeBytes: number;
  fingerprint?: string;
}

export interface MapGenerationSettings {
  baseColor: {
    enabled: boolean;
    brightness: number;
    contrast: number;
    saturation: number;
    hue: number;
  };
  height: {
    enabled: boolean;
    depth: number;
    contrast: number;
    bias: number;
    blur: number;
    invert: boolean;
  };
  normal: {
    enabled: boolean;
    strength: number;
    detail: number;
    invertY: boolean;
  };
  roughness: {
    enabled: boolean;
    base: number;
    variation: number;
    invert: boolean;
  };
  metallic: {
    enabled: boolean;
    base: number;
    variation: number;
    invert: boolean;
  };
  ao: {
    enabled: boolean;
    strength: number;
    radius: number;
    bias: number;
  };
}

export type ExportResolution = "original" | 512 | 1024 | 2048;

export function getExportDimensions(
  source: Pick<SourceTextureAsset, "width" | "height">,
  resolution: ExportResolution,
) {
  if (resolution === "original") {
    return { width: source.width, height: source.height };
  }
  const scale = resolution / Math.max(source.width, source.height);
  return {
    width: Math.max(1, Math.round(source.width * scale)),
    height: Math.max(1, Math.round(source.height * scale)),
  };
}

export const DEFAULT_MAP_SETTINGS: MapGenerationSettings = {
  baseColor: { enabled: true, brightness: 0, contrast: 1, saturation: 1, hue: 0 },
  height: { enabled: true, depth: 0.008, contrast: 1.18, bias: 0, blur: 1, invert: false },
  normal: { enabled: true, strength: 2.2, detail: 1, invertY: false },
  roughness: { enabled: true, base: 0.62, variation: 0.34, invert: false },
  metallic: { enabled: true, base: 0, variation: 0, invert: false },
  ao: { enabled: true, strength: 1.2, radius: 4, bias: 0 },
};

export type MaterialNodeData = Record<string, unknown> & {
  label: string;
  kind: MaterialNodeKind;
  category: MaterialNodeCategory;
  version: number;
  values: NodeValueMap;
};

export type MaterialGraphNode = Node<MaterialNodeData, "materialNode">;
export type MaterialGraphEdge = Edge;

export function usesMaterialGraph({ nodes, edges }: { nodes: MaterialGraphNode[]; edges: MaterialGraphEdge[] }) {
  const output = nodes.find((node) => node.data.kind === "output");
  return nodes.some((node) => node.data.kind === "textureMap") ||
    edges.some((edge) => edge.target === output?.id);
}

export function updateGeneratedMapSettings(
  state: Pick<MaterialProject, "nodes" | "edges" | "mapSettings">,
  map: TextureMapChannel,
  values: Record<string, number | boolean>,
) {
  const mapSettings = {
    ...state.mapSettings,
    [map]: { ...state.mapSettings[map], ...values },
  };
  const generatedNodeId = `generated-map-${map}`;
  const generatedEdgeId = `generated-map-edge-${map}`;
  const { enabled } = values;
  const generatedNode = state.nodes.find((node) => node.id === generatedNodeId && node.data.kind === "textureMap");
  if (typeof enabled !== "boolean" || !generatedNode || (generatedNode.data.values.enabled !== false) === enabled) {
    return { nodes: state.nodes, edges: state.edges, mapSettings };
  }

  const nodes = state.nodes.map((node) => node === generatedNode
    ? { ...node, data: { ...node.data, values: { ...node.data.values, enabled } } }
    : node);
  const edges = state.edges.filter((edge) => edge.id !== generatedEdgeId);
  const output = state.nodes.find((node) => node.data.kind === "output");
  if (enabled && output && !edges.some((edge) => edge.target === output.id && edge.targetHandle === map)) {
    edges.push({ id: generatedEdgeId, source: generatedNodeId, sourceHandle: "out", target: output.id, targetHandle: map });
  }
  return { nodes, edges, mapSettings };
}

export interface PreviewSettings {
  shape: PreviewShape;
  channel: PreviewChannel;
  showGrid: boolean;
  autoRotate: boolean;
  tiled: boolean;
  uvTiling: 1 | 2 | 4;
  scene: PreviewSceneSettings;
}

export interface MaterialProject {
  schemaVersion: typeof PROJECT_SCHEMA_VERSION;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  nodes: MaterialGraphNode[];
  edges: MaterialGraphEdge[];
  preview: PreviewSettings;
  sourceTexture: SourceTextureAsset | null;
  mapSettings: MapGenerationSettings;
  exportResolution: ExportResolution;
}

export interface MaterialPackManifest {
  format: "forge-material-pack";
  formatVersion: 1;
  createdAt: string;
  generator: "Forge Material Studio";
  projectName: string;
  projectFile: "material.json";
  privacy: "local-only";
}

export function createStarterProject(): MaterialProject {
  const now = new Date().toISOString();

  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: "untitled-material",
    name: "Untitled Material",
    createdAt: now,
    updatedAt: now,
    nodes: [
      {
        id: "material-output",
        type: "materialNode",
        position: { x: 80, y: 40 },
        data: createMaterialNodeData("output"),
      },
    ],
    edges: [],
    preview: {
      shape: DEFAULT_PREVIEW_SHAPE,
      channel: "material",
      showGrid: true,
      autoRotate: true,
      tiled: true,
      uvTiling: 1,
      scene: structuredClone(DEFAULT_PREVIEW_SCENE_SETTINGS),
    },
    sourceTexture: null,
    mapSettings: structuredClone(DEFAULT_MAP_SETTINGS),
    exportResolution: 1024,
  };
}
