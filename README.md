# Forge Material Studio

Build tileable materials for physically based rendering (PBR) from a procedural graph, a single image, or both. Mix surfaces, grow patterns in 3D, and inspect the result on a live model. **Your images and projects stay on your computer.**

[Get started](#get-started) · [Map Lab](#map-lab) · [Graph](#edit-generated-maps-in-graph) · [Viewer](#preview-save-and-share) · [Layering](#build-a-forest-floor) · [Volume Growth](#volume-growth) · [Windows launcher](#windows-launcher)

![Three stages of the same tile, starting with mossy earth, adding river pebbles, then scattering orange leaves](docs/images/layer-stack.png)

*One graph, three stages. Loose earth and moss form the base. Pebbles rise through the soil, and fallen leaves settle between them.*

## Get started

**[Download Forge Material Studio v1.1.0 for Windows x64](https://github.com/kizergraphics/Material-Maker/releases/download/v1.1.0/Forge-Material-Studio-v1.1.0-Windows-x64.zip)** · [Release notes and checksums](https://github.com/kizergraphics/Material-Maker/releases/tag/v1.1.0)

Install [Node.js 22.13 or newer](https://nodejs.org/) and the [.NET 8 Desktop Runtime](https://dotnet.microsoft.com/download/dotnet/8.0). You'll also need Edge or Chrome. Extract the entire ZIP into a new folder and open `Material Maker.exe` from there. The first launch needs internet access to install dependencies and can take several minutes.

### Run from source

Install [Node.js 22.13 or newer](https://nodejs.org/), then run these commands in a terminal.

```bash
git clone https://github.com/kizergraphics/Material-Maker.git
cd Material-Maker
npm ci
npm run dev
```

Prefer to skip Git? [Download the source ZIP](https://github.com/kizergraphics/Material-Maker/archive/refs/heads/main.zip), extract it, and run the last two commands inside the extracted folder.

Open [Forge Studio](http://localhost:3000) and choose **Create new material**. If you already have a `.mmpack`, open it in the [standalone viewer](http://localhost:3000/viewer).

## Map Lab

Choose **Add albedo texture** and open a PNG, JPEG, or WebP. Forge generates **base color, height, normal, roughness, metallic, and ambient occlusion**. Metallic starts at zero because color alone cannot reliably identify metal.

![Map Lab showing six maps generated from a white and gold marble image, with the material preview on the right](docs/images/map-lab.png)

Select a map to tune it or download it as a PNG. Image exports preserve the source aspect ratio.

### Edit generated maps in Graph

Choose **Send maps to graph** to edit each channel independently. For example, insert a **Levels** node between the roughness map and the PBR material output to adjust reflections without changing the marble's color.

![Marble base color, normal, roughness, and ambient occlusion connected to the PBR output, with height and metallic disabled](docs/images/node-graph.png)

## Preview, save, and share

Inspect the full material or individual channels on the original model, a cube, a plane, or the Unity Inspector sphere. Switch between model UVs and tri-planar projection, then increase tiling to check seams.

![Standalone package viewer displaying the marble material on a sphere above a reflective floor, with channel controls and a local library](docs/images/material-viewer.png)

*The same marble material in the standalone viewer. Select a channel on the left to inspect it on the model.*

**Save to Library** keeps the project in this browser. **Bake & export** creates a portable `.mmpack` with baked maps, the editable graph, a manifest, and an export report. Export a package before changing browsers or clearing local storage. Saved mix collections stay in the original browser.

The project format remains at version 4. Existing graphs still open. Use a current build to edit packages that contain the new nodes.

## Build a forest floor

1. **Mix the soil.** In **Graph**, add **Surface Mix**. Choose **Loose earth** and **Moss**, set **Mix** to `0.35`, and set **Cells per tile** to `22`. Click **Use as output** to wire the material and derive normals and ambient occlusion from height.
2. **Add pebbles.** Select the soil node and click **Stack above**. On the new Surface Mix node, set **Preset A** to **River pebbles**, **Mix** to `0`, **Seed** to `234`, and **Coverage** to `0.72`.
3. **Scatter leaves.** Select **Stack Layers** so the next layer covers the whole result. Click **Stack above** again. Choose **Autumn leaves**, set **Seed** to `179`, **Cells per tile** to `9`, and **Coverage** to `0.61`.
4. **Adjust the overlap.** Select the newest **Stack Layers** node. Try a **Height offset** of `0.28` to lift the leaves over more stones. Lower **Opacity** to zero to inspect the layers underneath.

The green square **Layer** ports carry base color, height, roughness, metallic, and a mask on one wire. **Pack Layer** brings existing graph channels into a stack. Connect a **Mask override** to control where the top surface appears.

### Find a variation you like

![River pebbles, an equal mix, and slate chips with the same placement seed](docs/images/gravel-mix.png)

*River pebbles → 50% mix → Slate chips. The stones keep their centers as their shape, relief, color, and roughness change.*

**Surface Mix** offers seven presets. **Layered Gravel** focuses on River pebbles, Slate chips, and Sandstone. Set **Stone coverage** to zero to isolate the ground.

| Control | What changes |
| --- | --- |
| **Mix** | Interpolates between preset parameters while keeping the seeded layout. |
| **Swap A/B** | Reverses the slider direction and preserves the current appearance. |
| **Next seed** | Rearranges the elements while keeping your settings. |
| **Save mix** | Saves a named recipe in this browser for later use. |
| **Explore** | Ranks 48 variations using your saved mixes for that generator. With no saved mixes, it varies the current settings. |

## Volume Growth

![Two cross-sections at different depths and a shaded projection of the same green growth pattern](docs/images/volume-growth.png)

*Left and center show slices through the same volume. The right panel combines the visible depths into a material.*

Add **Volume Growth** and click **Use as output**, or wire its **Layer** port into a stack. The node simulates Gray–Scott reaction–diffusion on a 48 × 48 × 48 grid that wraps across the tile edges.

- **Growth sites** and **Seed** place the starting clusters. **Simulation steps**, **Feed**, and **Removal** control how the pattern develops.
- Set **View depth** to zero and move **Cut plane** to inspect a single slice. Increase **View depth** to combine slices, then adjust **Density** to change how much shows through.
- The node projects the volume into material channels before stacking. A larger export adds texture pixels while keeping the same simulation grid.

<details>
<summary>See Volume Growth in the editor</summary>

![Volume Growth wired to the material output and a Normal from height node, with its live preview and controls](docs/images/volume-editor.png)

</details>

## Windows launcher

To build the current desktop launcher, install the [.NET 8 SDK](https://dotnet.microsoft.com/download/dotnet/8.0) alongside Node.js. Run this command in PowerShell from the repository root.

```powershell
.\launcher\build-launcher.ps1
```

Keep `Material Maker.exe` beside the project files. The [launcher](launcher/Program.cs) checks dependencies, rebuilds changed files, and opens Forge in a dedicated Edge or Chrome window. Closing that window stops the local service.

The executable is unsigned and excluded from source control. For a [packaged Windows release](https://github.com/kizergraphics/Material-Maker/releases), verify the ZIP against its `SHA256SUMS.txt`, extract the entire folder, and install the .NET 8 Desktop Runtime if needed.

## GPU baking and CPU fallback

The status bar shows **GPU graph · WebGL2** or **CPU graph** for the current graph preview. Forge compiles connected graph branches into shaders, including transformed samples and image maps. It reuses compiled shaders and solved volumes as you edit.

GPU baking requires WebGL2, OffscreenCanvas, and floating-point render targets. When those are unavailable, a graph exceeds device limits, or a GPU pass fails, Forge evaluates the graph on the CPU. Rounding can differ near sharp thresholds. Map Lab processes source images separately.

<details>
<summary>Development and validation</summary>

```bash
npm run lint
npx tsc --noEmit
npm test
```

For the optional [WebGL2 parity test](tests/graph-gpu.test.mjs), install `playwright-core` locally and set `FORGE_GPU_TEST=1`. Run `node --test tests/graph-gpu.test.mjs` to compare all six GPU maps with CPU output. The test uses Edge by default. Set `FORGE_BROWSER` to another installed Chromium channel if needed.

</details>

## Credits and license

The Unity Inspector sphere comes from the `sphere` mesh in Unity 6000.3.18f1's `Previews/PreviewMaterials.fbx`. See the [Unity Material Inspector resource path](https://github.com/Unity-Technologies/UnityCsReference/blob/master/Editor/Mono/Inspector/MaterialEditor.cs#L2382-L2396).

Forge Material Studio is available under the [MIT License](LICENSE).
