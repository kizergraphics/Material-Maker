import {
  LoadAssetContainerAsync,
  Mesh,
  MeshBuilder,
  TransformNode,
  VertexData,
  type Node,
  type Scene,
} from "@babylonjs/core";
import "@babylonjs/loaders/FBX";
import type { PreviewShape } from "./material-types";

export type PreviewMeshGroup = {
  root: TransformNode;
  meshes: Mesh[];
  dispose: () => void;
};

export const PREVIEW_MODEL_FILES = {
  sphere: "/models/preview-ball.fbx",
  unity: "/models/unity-inspector-sphere.json",
} as const;

type PreviewGeometry = Pick<VertexData, "positions" | "normals" | "tangents" | "uvs" | "indices">;

async function loadPreviewGeometry(path: string): Promise<PreviewGeometry> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Unable to load preview geometry (${response.status}).`);
  return response.json();
}

function primitiveGroup(mesh: Mesh): PreviewMeshGroup {
  return {
    root: mesh,
    meshes: [mesh],
    // Preview materials are owned by the renderer and shared across selections.
    dispose: () => mesh.dispose(false, false),
  };
}

function normalizeImportedPreviewRoot(root: TransformNode) {
  root.computeWorldMatrix(true);
  const bounds = root.getHierarchyBoundingVectors(true);
  const size = bounds.max.subtract(bounds.min);
  const largestDimension = Math.max(size.x, size.y, size.z);
  if (!Number.isFinite(largestDimension) || largestDimension <= 0) {
    throw new Error("The preview model has invalid bounds.");
  }
  root.scaling.scaleInPlace(2.75 / largestDimension);
  root.computeWorldMatrix(true);
  const normalizedBounds = root.getHierarchyBoundingVectors(true);
  root.position.subtractInPlace(normalizedBounds.min.add(normalizedBounds.max).scale(0.5));
  root.computeWorldMatrix(true);
}

export async function createPreviewMesh(
  scene: Scene,
  shape: PreviewShape,
  loadContainer: typeof LoadAssetContainerAsync = LoadAssetContainerAsync,
  loadGeometry = loadPreviewGeometry,
): Promise<PreviewMeshGroup> {
  if (shape === "cube") {
    const mesh = MeshBuilder.CreateBox("preview-cube", { size: 2.45 }, scene);
    mesh.rotation.y = Math.PI / 4;
    return primitiveGroup(mesh);
  }
  if (shape === "plane") {
    return primitiveGroup(MeshBuilder.CreateGround(
      "preview-plane", { width: 3.25, height: 3.25, subdivisions: 64 }, scene,
    ));
  }
  if (shape === "unity") {
    const geometry = await loadGeometry(PREVIEW_MODEL_FILES.unity);
    if (scene.isDisposed) throw new Error("The preview scene was closed.");
    const mesh = new Mesh("unity-inspector-sphere", scene);
    try {
      const vertexData = new VertexData();
      vertexData.positions = geometry.positions;
      vertexData.normals = geometry.normals;
      vertexData.tangents = geometry.tangents;
      vertexData.uvs = geometry.uvs;
      vertexData.indices = geometry.indices;
      vertexData.applyToMesh(mesh);
      normalizeImportedPreviewRoot(mesh);
      return primitiveGroup(mesh);
    } catch (error) {
      mesh.dispose();
      throw error;
    }
  }
  // Containers keep an in-flight import out of the rendered scene and own all
  // imported resources, including materials and textures we replace for preview.
  const container = await loadContainer(PREVIEW_MODEL_FILES[shape], scene);
  let root: TransformNode | undefined;
  try {
    if (scene.isDisposed) throw new Error("The preview scene was closed.");
    const meshes = container.meshes.filter(
      (mesh): mesh is Mesh => mesh instanceof Mesh && mesh.getTotalVertices() > 0,
    );
    if (!meshes.length) throw new Error("The preview model contains no renderable meshes.");
    container.addAllToScene();
    root = new TransformNode("primary-preview-root", scene);
    root.setEnabled(false);
    // Center the content, leaving the outer root free for height and rotation.
    const content = new TransformNode("preview-model-content", scene);
    content.parent = root;
    const importedNodes = new Set<Node>([...container.meshes, ...container.transformNodes]);
    for (const node of importedNodes) {
      // Preserve the FBX handedness-conversion root and its negative-Z transform.
      if (!node.parent || !importedNodes.has(node.parent)) node.parent = content;
    }
    for (const mesh of meshes) mesh.material = null;
    normalizeImportedPreviewRoot(content);
    const modelRoot = root;
    return {
      root: modelRoot,
      meshes,
      dispose: () => {
        container.dispose();
        modelRoot.dispose(false, false);
      },
    };
  } catch (error) {
    container.dispose();
    root?.dispose(false, false);
    throw error;
  }
}
