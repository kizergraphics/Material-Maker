"use client";

import { useState } from "react";
import { useReactFlow } from "@xyflow/react";
import { useMaterialStore } from "../core/material-store";
import { normalizeMaterialNodeValues, type NodeValueMap } from "../core/material-node-registry";
import { exploreSurface, type SurfaceKind } from "../core/surface-exploration";
import type { MaterialGraphNode } from "../core/material-types";

type Favorite = { name: string; values: NodeValueMap };

function SurfaceLibrary({ kind, values, update }: {
  kind: SurfaceKind;
  values: NodeValueMap;
  update: (values: NodeValueMap) => void;
}) {
  const key = "forge.surface-library.v1." + kind;
  const [favorites, setFavorites] = useState<Favorite[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "[]");
      if (!Array.isArray(saved)) return [];
      return saved.filter((item) => typeof item?.name === "string" && item.values)
        .map((item) => ({ name: item.name, values: normalizeMaterialNodeValues(kind, item.values) }));
    } catch { return []; }
  });
  const [error, setError] = useState("");
  const save = (list: Favorite[]) => {
    try {
      localStorage.setItem(key, JSON.stringify(list));
      setFavorites(list);
      setError("");
    } catch { setError("Could not save presets to browser storage."); }
  };
  return <>
    <div className="layer-actions">
      <button onClick={() => update({ presetA: values.presetB, presetB: values.presetA, mix: Number((1 - values.mix!).toFixed(8)) })}>Swap A/B</button>
      <button onClick={() => update({ seed: ((values.seed ?? 0) + 1) % 10000 })}>Next seed</button>
      <button onClick={() => update(exploreSurface(kind, values, favorites.map((f) => f.values)))}>Explore</button>
      <button onClick={() => {
        const name = window.prompt("Save this mix on this device as")?.trim();
        if (!name) return;
        if (favorites.some((f) => f.name === name) && !window.confirm("Replace this saved mix?")) return;
        save([...favorites.filter((f) => f.name !== name), { name, values: normalizeMaterialNodeValues(kind, values) }]);
      }}>Save mix</button>
    </div>
    <details>
      <summary>Saved mixes ({favorites.length})</summary>
      <p>Explore suggests variations based on mixes saved on this device.</p>
      {favorites.map((f) => <div className="saved-mix" key={f.name}>
        <button title={f.name} onClick={() => update(f.values)}>{f.name}</button>
        <button aria-label={"Remove " + f.name} onClick={() => {
          if (window.confirm("Remove this saved mix?")) save(favorites.filter((item) => item !== f));
        }}>×</button>
      </div>)}
    </details>
    {error && <p role="alert">{error}</p>}
  </>;
}

export function LayerControls({ node }: { node: MaterialGraphNode }) {
  const flow = useReactFlow();
  const layerAction = useMaterialStore((s) => s.layerAction);
  const update = useMaterialStore((s) => s.updateNodeValue);
  const connected = useMaterialStore((s) => s.edges.some((edge) =>
    edge.target === s.nodes.find((n) => n.data.kind === "output")?.id));
  const { kind, values } = node.data;
  const run = (action: "stack" | "output") => {
    if (connected && action === "output" && !window.confirm("Replace all material output links with this layer? You can undo this change.")) return;
    layerAction(node.id, action);
    window.setTimeout(() => flow.fitView({ padding: 0.18, duration: 250 }), 50);
  };
  return <div className="layer-tools">
    <div className="layer-actions">
      <button onClick={() => run("stack")}>Stack above</button>
      <button onClick={() => run("output")}>Use as output</button>
    </div>
    {kind === "surface" || kind === "gravel"
      ? <SurfaceLibrary key={kind} kind={kind} values={values} update={(patch) => update(node.id, patch)} />
      : <p>{kind === "volume" ? "Growth diffuses through a 48³ grid. Set View depth to zero and move Cut plane to inspect individual slices." : kind === "stack" ? "Top uses its own mask unless you connect a mask override. Raise the offset to expose more of the top layer." : "Connect existing maps here. The mask controls coverage when stacked on top."}</p>}
  </div>;
}
