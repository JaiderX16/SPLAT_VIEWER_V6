import { SplatViewerToolbar } from "glisse";
import { useState } from "react";

const icon = (d: string) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

export default function Example() {
  const [appearance, setAppearance] = useState(false);
  const [performance, setPerformance] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [navigation, setNavigation] = useState(false);
  const [information, setInformation] = useState(false);

  return (
    <SplatViewerToolbar
      defaultOpen
      direction="up"
      openIcon={icon("M2 4h12M2 8h12M2 12h12")}
      closeIcon={icon("M4 4l8 8m0-8-8 8")}
      items={[
        [
          { id: "theme", label: "Change appearance", icon: icon("M8 1.5v2m0 9v2M1.5 8h2m9 0h2M3.4 3.4l1.4 1.4m6.4 6.4 1.4 1.4m0-9.2-1.4 1.4m-6.4 6.4-1.4 1.4"), pressed: appearance, onSelect: () => setAppearance((value) => !value) },
          { id: "fullscreen", label: "Fullscreen", icon: icon("M2 6V2h4m4 0h4v4M2 10v4h4m8-4v4h-4"), pressed: fullscreen, onSelect: () => setFullscreen((value) => !value) },
          { id: "reset", label: "Reset view", icon: icon("M8 1.5v2m0 9v2M1.5 8h2m9 0h2"), onSelect: () => { setFullscreen(false); setNavigation(false); } },
        ],
        [
          { id: "navigation", label: "Navigation", icon: icon("M13.5 2.5 9.8 13.5 7.5 8.5 2.5 6.2z"), pressed: navigation, onSelect: () => setNavigation((value) => !value) },
          { id: "performance", label: "Performance", icon: icon("M1.5 8h2l2-5 3 10 2-5h4"), pressed: performance, onSelect: () => setPerformance((value) => !value) },
          { id: "information", label: "Scene information", icon: icon("M8 7.5v4m0-7h.01M14.5 8A6.5 6.5 0 1 1 1.5 8a6.5 6.5 0 0 1 13 0Z"), pressed: information, onSelect: () => setInformation((value) => !value) },
        ],
      ]}
    />
  );
}
