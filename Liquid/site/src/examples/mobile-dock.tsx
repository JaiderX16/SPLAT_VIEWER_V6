import { Button, MobileDock, SearchField, type MobileDockItem } from "glisse";
import { useState } from "react";

const HomeIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 10.5 12 3l9 7.5" />
    <path d="M5 9.5V20h14V9.5" />
  </svg>
);

const LayersIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="m12 3 9 5-9 5-9-5 9-5Z" />
    <path d="m3 12 9 5 9-5" />
    <path d="m3 16 9 5 9-5" />
  </svg>
);

const SearchIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.8-3.8" />
  </svg>
);

const CollapseIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="m6 9 6 6 6-6" />
  </svg>
);

export default function Example() {
  const [expanded, setExpanded] = useState(false);
  const items: MobileDockItem[] = [
    { id: "home", label: "Home", icon: <HomeIcon />, filled: true },
    {
      id: "search",
      label: "Search",
      icon: <SearchIcon />,
      height: 300,
      content: (
        <div style={{ display: "grid", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <SearchField aria-label="Search places" placeholder="City, street or place…" style={{ maxWidth: "none" }} />
            <Button icon={<CollapseIcon />} aria-label="Close search" onClick={() => setExpanded(false)} />
          </div>
          <p style={{ margin: 0, padding: "0 16px", fontSize: 13, opacity: 0.72 }}>Explore places, events and recent searches.</p>
        </div>
      ),
    },
    { id: "library", label: "Library", icon: <LayersIcon /> },
  ];

  return (
    <div style={{ position: "absolute", inset: 0 }}>
      <MobileDock
        items={items}
        defaultValue="home"
        expanded={expanded}
        onExpandedChange={setExpanded}
        aria-label="Main navigation"
      />
    </div>
  );
}
