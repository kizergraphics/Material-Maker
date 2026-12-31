# Forge Material Studio

<p align="center">
  <img src="public/og.png" alt="Forge Material Studio — procedural PBR, local-first" width="100%">
</p>

Forge Material Studio is a local-first procedural PBR material authoring tool. Build materials with a typed node graph, generate a six-map PBR set from an image, inspect the result in a live Babylon.js preview, and export portable `.mmpack` packages—all without uploading source images or projects.

The application runs on your own computer. It has no account system, telemetry, material upload service, D1 database, or R2 bucket.

## Download and try it

The Windows release includes `Material Maker.exe` and the project files it needs. Download the latest `Forge-Material-Studio-*-Windows-x64.zip` from [GitHub Releases](https://github.com/kizergraphics/Material-Maker/releases/latest), extract the entire folder, and keep the executable beside the project files.

The launcher requires [Node.js 22.13 or newer](https://nodejs.org/), the [.NET 8 Desktop Runtime](https://dotnet.microsoft.com/download/dotnet/8.0), and Microsoft Edge or Google Chrome. On first launch it installs the locked npm dependencies and creates a local production build.

> [!IMPORTANT]
> `Material Maker.exe` is an unsigned, open-source launcher built directly from [`launcher/Program.cs`](launcher/Program.cs). Windows may display a SmartScreen warning because the file has no commercial code-signing certificate. The launcher contains no known malicious behavior: it starts Forge only on your computer, does not upload projects or textures, installs no background service, and stops its local processes when its window closes. Verify the accompanying `SHA256SUMS.txt` checksum before running it.

### Run from source

1. Select **Code → Download ZIP** on GitHub and extract the folder.
2. Install Node.js 22.13 or newer.
3. Open a terminal in the extracted folder and run:

```bash
npm install
npm run dev
```

Open `http://localhost:3000` for the studio or `http://localhost:3000/viewer` for the package viewer. Everything remains on the local device.

## What you can do

- Build tileable materials with cloud noise, checker, Voronoi, gradient, brick, color-ramp, threshold, transform, math, blend, masked-blend, channel, and normal nodes.
- Turn a PNG, JPEG, or WebP albedo into editable base-color, height, normal, roughness, metallic, and ambient-occlusion maps.
- Preview materials on a sphere, cube, plane, or production-style model with beauty and individual-channel inspection.
- Work at 512, 1024, or 2048 pixels while preserving the source aspect ratio.
- Save projects in IndexedDB with recovery, generated-map caching, undo/redo, and keyboard save shortcuts.
- Export individual PNG maps or a validated `.mmpack` containing baked maps, the source graph, manifest, and export report.
- Open `.mmpack` files in the standalone viewer entirely in browser memory.

### Build a layered material

1. In Graph, add **Surface Mix** and choose two presets. Try Loose earth and Moss at Mix 0.35. The slider changes the shape, color, relief, and roughness of the same seeded arrangement. **Swap A/B** reverses the controls and preserves the appearance.
2. Click **Use as output** to connect color, height, roughness, metallic, and a Normal from height node. This replaces existing output connections after confirmation and derives AO from height. Undo restores the previous graph.
3. Click **Stack above** to insert a Surface Mix and Stack Layers into the selected branch. Its outgoing wires now use the composite. Set the new surface to Autumn leaves, then adjust coverage and seed. Select Stack Layers to adjust height offset, edge softness, and opacity.
4. To add another layer over the full result, select the compositor and click **Stack above**. To work on just one branch, select that branch instead.

The green square Layer ports carry color, height, roughness, metallic, and mask. Connect existing graph channels to **Pack Layer** to use them in a stack. Its mask defaults to full coverage. Stack Layers uses the top mask unless a scalar mask override is connected. A higher bottom surface can occlude the top. Increase the height offset to lift it or set opacity to zero to inspect the bottom.

**Save mix** stores the selected generator settings in this browser. Open Saved mixes to recall or remove them. **Explore** scores 48 variations using a local similarity model trained from the saved settings for that generator. Without saved mixes it varies the current settings. Next seed changes placements only. Project files and packages store active parameters and links independently of the local favorites list.

### Simulate a volume

Add **Volume Growth** in Graph and select **Use as output**, or connect its Layer to Stack Layers. The generator runs a Gray–Scott reaction–diffusion simulation in a 48 × 48 × 48 grid. Two concentrations evolve through all six neighboring faces of each voxel. The field repeats in X and Y and has closed Z boundaries.

- Seed and Growth sites place the initial concentrations. Simulation steps controls how long they evolve, up to 160 steps. Feed and Removal change the reaction rates.
- Set View depth to zero and move Cut plane to inspect individual slices. Increase View depth to integrate more slices toward the back. Density changes opacity. The mask records accumulated coverage and height records the opacity-weighted depth of the growth.
- The simulation is deterministic for a given set of controls and backend. Changing projection or colors reuses the solved field. Baking at higher resolution adds output pixels while keeping the same voxel grid.

The volume is projected to material channels before stacking. Surface Mix and Layered Gravel keep their existing projected shapes. The project format remains version 4. Older builds need an update to edit projects containing the new node kinds.

### Graph acceleration and fallback

The studio status bar shows **GPU graph · WebGL2** or **CPU graph** for the current graph preview. Forge compiles reachable graph branches, including image maps and transformed samples, into shaders. It runs the volume solver in alternating floating-point textures and calculates wrapped normals and AO in a second pass. The CPU prepares seeds and cell placements, uploads inputs, and packs the resulting pixels for export.

WebGL2 acceleration requires OffscreenCanvas and floating-point render targets. Incomplete graphs, unsupported hardware, excessive shader or texture requirements, and GPU failures use the CPU evaluator. GPU floating-point rounding can differ, especially near hard thresholds. The image-to-map preprocessing pipeline runs separately.

For an optional browser parity test, install playwright-core locally, set `FORGE_GPU_TEST=1`, and run `node --test tests/graph-gpu.test.mjs`. Set `FORGE_BROWSER` to the installed Chromium channel if using a browser other than Edge. This check forces the GPU path and compares all six maps to CPU output.

### Try Layered Gravel

Add **Layered Gravel** from Generators. Choose River pebbles, Slate chips, or Sandstone for A and B. Mix changes the stone shapes, relief, palette, and roughness while keeping the same stone centers. Change Seed for a new arrangement. Set Stone coverage to zero to isolate the ground.

Connect Base color, Height, and Roughness to their matching material outputs. Also route Height through **Normal from height** to Normal. Leave AO unconnected to derive it from height. The Stone mask is white on stones and black on exposed ground, so you can use it in a masked blend.

## Screenshots

### Image-to-material Map Lab

![Six generated PBR texture maps and a live material preview](docs/images/map-lab.png)

### Procedural node graph

![Generated maps connected to the PBR material output in the node editor](docs/images/node-graph.png)

### Local package viewer

![A marble material displayed in the local package viewer](docs/images/material-viewer.png)

## Generate maps from an image

1. Choose **Add albedo texture** in the Library, or select **Map Lab** in the project toolbar.
2. Open a PNG, JPEG, or WebP file. Forge generates an editable six-map material set in the browser.
3. Select a map card or preview channel to tune it independently. Metallic defaults to a dielectric value because metal cannot be identified reliably from color alone.
4. Choose **Send maps to graph** to continue procedurally, download individual PNGs, or select **Bake & export** to create an `.mmpack`.

The **Unity Inspector sphere** preview uses the `sphere` mesh from `Previews/PreviewMaterials.fbx` in Unity 6000.3.18f1, loaded through the [Unity Material Inspector’s editor resource path](https://github.com/Unity-Technologies/UnityCsReference/blob/master/Editor/Mono/Inspector/MaterialEditor.cs#L2382-L2396).

## Windows launcher

The local Windows launcher installs dependencies, creates an optimized build when project files change, and opens Forge in a dedicated browser window. Closing that window also stops the local service.

`Material Maker.exe` is intentionally excluded from source control and distributed as a versioned GitHub Release asset instead. To build it locally, install the .NET 8 SDK and run:

```powershell
powershell -ExecutionPolicy Bypass -File .\launcher\build-launcher.ps1
```

Keep the generated `Material Maker.exe` in the project root.

## Development and validation

```bash
npm install
npm run lint
npm test
npx tsc --noEmit
```

## License

Forge Material Studio is free and open-source software released under the [MIT License](LICENSE). You may use, copy, modify, and distribute it, including commercially, provided the copyright and license notice remain with the software.
