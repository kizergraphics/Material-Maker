import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import { NullEngine, PBRMaterial, RawTexture, Scene, VertexBuffer } from "@babylonjs/core";
import { FBXFileLoader } from "@babylonjs/loaders/FBX/index.js";

const source = await readFile(new URL("../app/core/preview-mesh.ts", import.meta.url), "utf8");
const javascript = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText
  .replaceAll('"@babylonjs/core"', JSON.stringify(import.meta.resolve("@babylonjs/core")))
  .replaceAll('"@babylonjs/loaders/FBX"', JSON.stringify(import.meta.resolve("@babylonjs/loaders/FBX/index.js")));
const { createPreviewMesh } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`);

async function loadLocalModel(path, scene) {
  const bytes = await readFile(new URL(`../public${path}`, import.meta.url));
  return new FBXFileLoader().loadAssetContainerAsync(scene, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), "");
}

async function loadLocalGeometry(path) {
  return JSON.parse(await readFile(new URL(`../public${path}`, import.meta.url), "utf8"));
}

test("imported displays have UVs and preserve centering when raised", async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    for (const shape of ["sphere", "unity"]) {
      const group = await createPreviewMesh(scene, shape, loadLocalModel, loadLocalGeometry);
      assert.ok(group.meshes.length > 0);
      for (const mesh of group.meshes) {
        assert.ok(mesh.getVerticesData(VertexBuffer.UVKind)?.length > 0, `${shape} has UVs`);
        assert.ok(mesh.getVerticesData(VertexBuffer.NormalKind)?.every(Number.isFinite));
        if (shape === "unity") {
          assert.equal(mesh.isVisible, true);
          assert.equal(mesh.isEnabled(false), true);
          assert.equal(mesh.getTotalVertices(), 1118);
          assert.equal(mesh.getTotalIndices(), 1984 * 3);
          assert.equal(mesh.getVerticesData(VertexBuffer.TangentKind)?.length, 1118 * 4);
        }
      }
      group.root.setEnabled(true);
      group.root.position.y = 0.7;
      group.root.computeWorldMatrix(true);
      const { min, max } = group.root.getHierarchyBoundingVectors(true);
      const center = min.add(max).scale(0.5);
      const size = max.subtract(min);
      assert.ok(Math.abs(center.x) < 0.0001, `${shape} centered in X`);
      assert.ok(Math.abs(center.y - 0.7) < 0.0001, `${shape} centered at the requested height`);
      assert.ok(Math.abs(center.z) < 0.0001, `${shape} centered in Z`);
      assert.ok(Math.abs(Math.max(size.x, size.y, size.z) - 2.75) < 0.0001);
      group.dispose();
      assert.equal(scene.meshes.length, 0);
      assert.equal(scene.transformNodes.length, 0);
    }
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test("switching through every model releases geometry but retains shared material textures", async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const material = new PBRMaterial("shared-preview", scene);
  const texture = RawTexture.CreateRGBATexture(new Uint8Array([128, 128, 255, 0]), 1, 1, scene);
  material.bumpTexture = texture;
  let textureDisposed = false;
  texture.onDisposeObservable.add(() => { textureDisposed = true; });
  try {
    for (const shape of ["sphere", "cube", "plane", "unity", "sphere", "cube"]) {
      const group = await createPreviewMesh(scene, shape, loadLocalModel, loadLocalGeometry);
      for (const mesh of group.meshes) mesh.material = material;
      group.dispose();
      assert.equal(scene.meshes.length, 0, `${shape}: no stale meshes`);
      assert.equal(scene.geometries.length, 0, `${shape}: no stale geometry`);
      assert.equal(scene.transformNodes.length, 0, `${shape}: no stale transforms`);
      assert.ok(scene.materials.includes(material));
      assert.equal(textureDisposed, false, `${shape}: shared texture remains alive`);
      assert.equal(material.bumpTexture, texture);
    }
  } finally {
    scene.dispose();
    engine.dispose();
  }
});
