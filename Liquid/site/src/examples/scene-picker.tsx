import { ScenePicker, type ScenePickerItem } from "glisse";
import { useState } from "react";

const scenes: ScenePickerItem[] = [
  { id: "scene", name: "Scene", type: "SPLAT" },
  { id: "fountain", name: "Apata Fountain", type: "SPLAT" },
];

export default function Example() {
  const [value, setValue] = useState("scene");
  return (
    <div style={{ position: "absolute", inset: 0 }}>
      <ScenePicker items={scenes} value={value} onSelect={(scene) => setValue(scene.id)} defaultOpen />
    </div>
  );
}
