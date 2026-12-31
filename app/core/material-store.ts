"use client";

import {
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  type Connection,
  type EdgeChange,
  type NodeChange,
  type XYPosition,
} from "@xyflow/react";
import { create } from "zustand";
import { validateMaterialConnection } from "./material-graph-compiler";
import {
  NODE_LIBRARY,
  createMaterialNodeData,
  type MaterialNodeKind,
  type NodeValueMap,
} from "./material-node-registry";
import {
  DEFAULT_MAP_SETTINGS,
  updateGeneratedMapSettings,
  DEFAULT_PREVIEW_SHAPE,
  DEFAULT_PREVIEW_SCENE_SETTINGS,
  PROJECT_SCHEMA_VERSION,
  createStarterProject,
  type MaterialGraphEdge,
  type MaterialGraphNode,
  type MaterialProject,
  type MapGenerationSettings,
  type ExportResolution,
  type PreviewChannel,
  type PreviewSettings,
  type PreviewSceneSettings,
  type PreviewShape,
  type SourceTextureAsset,
  type TextureMapChannel,
} from "./material-types";

type Snapshot = {
  nodes: MaterialGraphNode[];
  edges: MaterialGraphEdge[];
  preview: PreviewSettings;
  sourceTexture: SourceTextureAsset | null;
  mapSettings: MapGenerationSettings;
  exportResolution: ExportResolution;
};

type MaterialStore = {
  projectId: string | null;
  projectName: string;
  createdAt: string;
  hasActiveProject: boolean;
  nodes: MaterialGraphNode[];
  edges: MaterialGraphEdge[];
  preview: PreviewSettings;
  sourceTexture: SourceTextureAsset | null;
  mapSettings: MapGenerationSettings;
  exportResolution: ExportResolution;
  selectedNodeId: string | null;
  hydrated: boolean;
  past: Snapshot[];
  future: Snapshot[];
  setHydrated: (value: boolean) => void;
  setProjectName: (name: string) => void;
  setSelectedNode: (nodeId: string | null) => void;
  onNodesChange: (changes: NodeChange<MaterialGraphNode>[]) => void;
  onEdgesChange: (changes: EdgeChange<MaterialGraphEdge>[]) => void;
  onConnect: (connection: Connection) => void;
  layerAction: (id: string, action: "stack" | "output") => void;
  addNode: (kind: MaterialNodeKind, position?: XYPosition) => void;
  syncGeneratedMapsToGraph: (
    thumbnails?: Partial<Record<TextureMapChannel, string>>,
  ) => void;
  updateNodeValue: (nodeId: string, values: Partial<NodeValueMap>) => void;
  checkpoint: () => void;
  undo: () => void;
  redo: () => void;
  setShape: (shape: PreviewShape) => void;
  setChannel: (channel: PreviewChannel) => void;
  setUvTiling: (tiling: 1 | 2 | 4) => void;
  togglePreview: (key: "showGrid" | "autoRotate" | "tiled") => void;
  updatePreviewScene: (values: Partial<PreviewSceneSettings>) => void;
  setPersistentPreviewFloor: (ground: PreviewSceneSettings["ground"]) => void;
  setSourceTexture: (source: SourceTextureAsset) => void;
  removeSourceTexture: () => void;
  updateMapSettings: (
    map: keyof MapGenerationSettings,
    values: Record<string, number | boolean>,
  ) => void;
  resetMapSettings: () => void;
  setExportResolution: (resolution: ExportResolution) => void;
  replaceProject: (project: MaterialProject) => void;
  closeProject: () => void;
  newProject: () => void;
  toProject: () => MaterialProject;
};

const emptyPreview: PreviewSettings = {
  shape: DEFAULT_PREVIEW_SHAPE,
  channel: "material",
  showGrid: true,
  autoRotate: true,
  tiled: true,
  uvTiling: 1,
  scene: structuredClone(DEFAULT_PREVIEW_SCENE_SETTINGS),
};

function snapshot(
  state: Pick<
    MaterialStore,
    "nodes" | "edges" | "preview" | "sourceTexture" | "mapSettings" | "exportResolution"
  >,
) {
  return {
    nodes: structuredClone(state.nodes),
    edges: structuredClone(state.edges),
    preview: structuredClone(state.preview),
    // Source image data is immutable; retain the reference so slider history does
    // not duplicate a potentially large data URL dozens of times.
    sourceTexture: state.sourceTexture,
    mapSettings: structuredClone(state.mapSettings),
    exportResolution: state.exportResolution,
  };
}

function withCheckpoint(state: MaterialStore) {
  return {
    past: [...state.past.slice(-39), snapshot(state)],
    future: [],
  };
}

function ensureMaterialOutput(nodes: MaterialGraphNode[]) {
  if (nodes.some((node) => node.data.kind === "output")) return nodes;
  const rightmostX = nodes.reduce(
    (maximum, node) => Math.max(maximum, node.position.x),
    -240,
  );
  const output: MaterialGraphNode = {
    id: "material-output",
    type: "materialNode",
    position: { x: rightmostX + 320, y: 40 },
    data: createMaterialNodeData("output"),
  };
  return [...nodes, output];
}

export const useMaterialStore = create<MaterialStore>((set, get) => ({
  projectId: null,
  projectName: "",
  createdAt: "",
  hasActiveProject: false,
  nodes: [],
  edges: [],
  preview: emptyPreview,
  sourceTexture: null,
  mapSettings: structuredClone(DEFAULT_MAP_SETTINGS),
  exportResolution: 1024,
  selectedNodeId: null,
  hydrated: false,
  past: [],
  future: [],

  setHydrated: (value) => set({ hydrated: value }),
  setProjectName: (name) => set({ projectName: name.slice(0, 160) }),
  setSelectedNode: (nodeId) => set({ selectedNodeId: nodeId }),

  onNodesChange: (changes) => {
    const outputIds = new Set(
      get()
        .nodes.filter((node) => node.data.kind === "output")
        .map((node) => node.id),
    );
    const allowedChanges = changes.filter(
      (change) => !(change.type === "remove" && outputIds.has(change.id)),
    );
    const shouldCheckpoint = allowedChanges.some(
      (change) => change.type === "remove" || change.type === "add",
    );
    set((state) => ({
      ...(shouldCheckpoint ? withCheckpoint(state) : {}),
      nodes: applyNodeChanges(allowedChanges, state.nodes),
      selectedNodeId: allowedChanges.some(
        (change) => change.type === "remove" && change.id === state.selectedNodeId,
      )
        ? null
        : state.selectedNodeId,
    }));
  },

  onEdgesChange: (changes) => {
    const shouldCheckpoint = changes.some((change) => change.type === "remove");
    set((state) => ({
      ...(shouldCheckpoint ? withCheckpoint(state) : {}),
      edges: applyEdgeChanges(changes, state.edges),
    }));
  },

  onConnect: (connection) =>
    set((state) => {
      if (
        !validateMaterialConnection(
          { nodes: state.nodes, edges: state.edges },
          connection,
        ).valid
      ) {
        return state;
      }
      return {
        ...withCheckpoint(state),
        edges: addEdge(
          {
            ...connection,
            id: `edge-${crypto.randomUUID()}`,
            animated: false,
          },
          state.edges.filter(
            (edge) =>
              !(
                edge.target === connection.target &&
                edge.targetHandle === connection.targetHandle
              ),
          ),
        ),
      };
    }),

  addNode: (kind, position = { x: 20, y: 20 }) => {
    const definition = NODE_LIBRARY.find((item) => item.kind === kind);
    if (!definition) return;
    const node: MaterialGraphNode = {
      id: `${kind}-${crypto.randomUUID()}`,
      type: "materialNode",
      position,
      data: createMaterialNodeData(kind),
    };
    set((state) => ({
      ...withCheckpoint(state),
      nodes: [...state.nodes, node],
      selectedNodeId: node.id,
    }));
  },

  layerAction: (id, action) => set((state) => {
    const source = state.nodes.find((node) => node.id === id);
    const output = state.nodes.find((node) => node.data.kind === "output");
    if (!source || !output) return state;
    const nodes = [...state.nodes];
    let edges = [...state.edges];
    function insert(kind: MaterialNodeKind, x: number, y: number, values: NodeValueMap = {}) {
      while (nodes.some((node) => Math.abs(node.position.x - x) < 220 && Math.abs(node.position.y - y) < 235)) y += 245;
      const nodeId = `${kind}-${crypto.randomUUID()}`;
      nodes.push({ id: nodeId, type: "materialNode", position: { x, y }, data: createMaterialNodeData(kind, { values }) });
      return nodeId;
    }
    function wire(from: string, sourceHandle: string, target: string, targetHandle: string) {
      edges.push({ id: `edge-${crypto.randomUUID()}`, source: from, sourceHandle, target, targetHandle });
    }
    const { x, y } = source.position;
    let selectedNodeId = id;
    if (action === "stack") {
      // Open a column for the inserted compositor.
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        if (node.position.x > x + 100) nodes[i] = { ...node, position: { ...node.position, x: node.position.x + 265 } };
      }
      const seeds = new Set(nodes.map((node) => node.data.values.seed));
      let seed = ((source.data.values.seed ?? 42) + 137) % 10000;
      while (seeds.has(seed) && seeds.size < 10000) seed = (seed + 1) % 10000;
      const leaves = source.data.values.presetA === "autumn" || source.data.values.presetA === "litter";
      selectedNodeId = insert("surface", x, y + 245, {
        seed, presetA: leaves ? "moss" : "autumn", presetB: leaves ? "earth" : "litter",
        coverage: 0.7,
      });
      const stack = insert("stack", x + 265, y + 120);
      // Keep the current downstream wiring, including a normal-from-height branch.
      edges = edges.map((edge) => edge.source === id ? { ...edge, source: stack } : edge);
      wire(id, "layer", stack, "bottom");
      wire(selectedNodeId, "layer", stack, "top");
    } else {
      edges = edges.filter((edge) => edge.target !== output.id);
      for (const port of ["baseColor", "height", "roughness", "metallic"]) wire(id, port, output.id, port);
      const existing = edges.find((edge) => edge.source === id && edge.sourceHandle === "height" &&
        nodes.some((node) => node.id === edge.target && node.data.kind === "normal"));
      const normal = existing?.target ?? insert("normal", x + 260, y + 234);
      if (!existing) wire(id, "height", normal, "height");
      wire(normal, "normal", output.id, "normal");
    }
    return { ...withCheckpoint(state), nodes, edges, selectedNodeId };
  }),

  syncGeneratedMapsToGraph: (thumbnails = {}) => {
    const channels: Array<{ id: TextureMapChannel; label: string }> = [
      { id: "baseColor", label: "Generated albedo" },
      { id: "height", label: "Generated height" },
      { id: "normal", label: "Generated normal" },
      { id: "roughness", label: "Generated roughness" },
      { id: "metallic", label: "Generated metallic" },
      { id: "ao", label: "Generated AO" },
    ];
    set((state) => {
      if (!state.sourceTexture) return state;
      const existingOutput = state.nodes.find((node) => node.data.kind === "output");
      const output: MaterialGraphNode = existingOutput ?? {
        id: "material-output",
        type: "materialNode",
        position: { x: 80, y: 40 },
        data: createMaterialNodeData("output"),
      };
      const generatedIds = new Set(channels.map((channel) => `generated-map-${channel.id}`));
      const generatedNodes: MaterialGraphNode[] = channels.map((channel, index) => ({
        id: `generated-map-${channel.id}`,
        type: "materialNode",
        position: { x: output.position.x - 310, y: output.position.y - 72 + index * 96 },
        data: createMaterialNodeData("textureMap", {
          label: channel.label,
          values: {
            mapChannel: channel.id,
            enabled: state.mapSettings[channel.id].enabled,
            thumbnail: thumbnails[channel.id],
          },
        }),
      }));
      const outputHandles = new Set<TextureMapChannel>(channels.map((channel) => channel.id));
      const retainedEdges = state.edges.filter(
        (edge) =>
          !generatedIds.has(edge.source) &&
          !(edge.target === output.id && outputHandles.has(edge.targetHandle as TextureMapChannel)),
      );
      const generatedEdges: MaterialGraphEdge[] = channels
        .filter((channel) => state.mapSettings[channel.id].enabled)
        .map((channel) => ({
          id: `generated-map-edge-${channel.id}`,
          source: `generated-map-${channel.id}`,
          sourceHandle: "out",
          target: output.id,
          targetHandle: channel.id,
        }));
      return {
        ...withCheckpoint(state),
        nodes: [
          ...state.nodes.filter((node) => !generatedIds.has(node.id)),
          ...(existingOutput ? [] : [output]),
          ...generatedNodes,
        ],
        edges: [...retainedEdges, ...generatedEdges],
        selectedNodeId: "generated-map-baseColor",
      };
    });
  },

  updateNodeValue: (nodeId, values) =>
    set((state) => ({
      ...withCheckpoint(state),
      nodes: state.nodes.map((node) =>
        node.id === nodeId
          ? {
              ...node,
              data: {
                ...node.data,
                values: { ...node.data.values, ...values },
              },
            }
          : node,
      ),
    })),

  checkpoint: () => set((state) => withCheckpoint(state)),

  undo: () => {
    const state = get();
    const previous = state.past.at(-1);
    if (!previous) return;
    set({
      ...previous,
      preview: {
        ...previous.preview,
        scene: {
          ...previous.preview.scene,
          ground: state.preview.scene.ground,
        },
      },
      past: state.past.slice(0, -1),
      future: [snapshot(state), ...state.future].slice(0, 40),
    });
  },

  redo: () => {
    const state = get();
    const next = state.future[0];
    if (!next) return;
    set({
      ...next,
      preview: {
        ...next.preview,
        scene: {
          ...next.preview.scene,
          ground: state.preview.scene.ground,
        },
      },
      past: [...state.past, snapshot(state)].slice(-40),
      future: state.future.slice(1),
    });
  },

  setShape: (shape) =>
    set((state) => ({ preview: { ...state.preview, shape } })),
  setChannel: (channel) =>
    set((state) => ({ preview: { ...state.preview, channel } })),
  setUvTiling: (uvTiling) =>
    set((state) => ({ preview: { ...state.preview, uvTiling } })),
  togglePreview: (key) =>
    set((state) => ({
      preview: { ...state.preview, [key]: !state.preview[key] },
    })),
  updatePreviewScene: (values) =>
    set((state) => ({
      preview: {
        ...state.preview,
        scene: { ...state.preview.scene, ...values },
      },
    })),
  setPersistentPreviewFloor: (ground) =>
    set((state) => ({
      preview: {
        ...state.preview,
        scene: {
          ...state.preview.scene,
          ground: structuredClone(ground),
        },
      },
    })),

  setSourceTexture: (sourceTexture) =>
    set((state) => ({
      ...withCheckpoint(state),
      sourceTexture,
      preview: { ...state.preview, channel: "material" },
    })),

  removeSourceTexture: () =>
    set((state) => {
      const generatedIds = new Set(
        (["baseColor", "height", "normal", "roughness", "metallic", "ao"] as TextureMapChannel[])
          .map((channel) => `generated-map-${channel}`),
      );
      return {
        ...withCheckpoint(state),
        sourceTexture: null,
        nodes: state.nodes.filter((node) => !generatedIds.has(node.id)),
        edges: state.edges.filter((edge) => !generatedIds.has(edge.source)),
        preview: { ...state.preview, channel: "material" },
      };
    }),

  updateMapSettings: (map, values) =>
    set((state) => updateGeneratedMapSettings(state, map, values)),

  resetMapSettings: () => set((state) => {
    const maps = Object.keys(DEFAULT_MAP_SETTINGS) as TextureMapChannel[];
    const reset = maps.reduce(
      (current, map) => updateGeneratedMapSettings(current, map, DEFAULT_MAP_SETTINGS[map]),
      { nodes: state.nodes, edges: state.edges, mapSettings: state.mapSettings },
    );
    return { ...withCheckpoint(state), ...reset };
  }),

  setExportResolution: (exportResolution) => set({ exportResolution }),

  replaceProject: (project) =>
    set((state) => ({
      projectId: project.id,
      projectName: project.name,
      createdAt: project.createdAt,
      hasActiveProject: true,
      nodes: ensureMaterialOutput(project.nodes),
      edges: project.edges,
      preview: {
        ...project.preview,
        scene: {
          ...project.preview.scene,
          ground: structuredClone(state.preview.scene.ground),
        },
      },
      sourceTexture: project.sourceTexture,
      mapSettings: project.mapSettings,
      exportResolution: project.exportResolution,
      selectedNodeId: null,
      past: [],
      future: [],
    })),

  closeProject: () =>
    set((state) => ({
      projectId: null,
      projectName: "",
      createdAt: "",
      hasActiveProject: false,
      nodes: [],
      edges: [],
      preview: {
        ...structuredClone(emptyPreview),
        scene: {
          ...structuredClone(emptyPreview.scene),
          ground: structuredClone(state.preview.scene.ground),
        },
      },
      sourceTexture: null,
      mapSettings: structuredClone(DEFAULT_MAP_SETTINGS),
      exportResolution: 1024,
      selectedNodeId: null,
      past: [],
      future: [],
    })),

  newProject: () => {
    const project = createStarterProject();
    project.id = crypto.randomUUID();
    project.name = "Untitled Material";
    project.createdAt = new Date().toISOString();
    project.updatedAt = project.createdAt;
    get().replaceProject(project);
  },

  toProject: () => {
    const state = get();
    if (!state.hasActiveProject || !state.projectId || !state.createdAt) {
      throw new Error("Open or create a material first.");
    }
    return {
      schemaVersion: PROJECT_SCHEMA_VERSION,
      id: state.projectId,
      name: state.projectName.trim() || "Untitled Material",
      createdAt: state.createdAt,
      updatedAt: new Date().toISOString(),
      nodes: state.nodes,
      edges: state.edges,
      preview: state.preview,
      sourceTexture: state.sourceTexture,
      mapSettings: state.mapSettings,
      exportResolution: state.exportResolution,
    };
  },
}));
