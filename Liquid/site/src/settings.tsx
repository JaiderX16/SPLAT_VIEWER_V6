import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";

type CornerShape = "round" | "squircle";
type PressStretch = "normal" | "none";

export const LENS_CONTROLS = [
  { name: "size", label: "Size", min: 80, max: 240, step: 2, from: 150, places: 0 },
  { name: "depth", label: "Depth", min: 0.05, max: 1, step: 0.01, from: 0.55, places: 2 },
  { name: "bend", label: "Bend", min: -1, max: 3, step: 0.05, from: 1.7, places: 2 },
  { name: "dispersion", label: "Dispersion", min: 0, max: 3, step: 0.05, from: 1.4, places: 2 },
  { name: "zoom", label: "Zoom", min: 1, max: 2, step: 0.01, from: 1.29, places: 2 },
  { name: "blur", label: "Frost", min: 0, max: 12, step: 0.5, from: 0, places: 1 },
] as const;

export type LensParameter = (typeof LENS_CONTROLS)[number]["name"];
export type LensSettings = Record<LensParameter, number>;
type LensTuning = Omit<LensSettings, "size">;

const DEFAULT_LENS_SETTINGS = Object.fromEntries(LENS_CONTROLS.map(({ name, from }) => [name, from])) as LensSettings;

interface SiteSettings {
  refraction: boolean;
  setRefraction: (enabled: boolean) => void;
  cornerShape: CornerShape;
  setCornerShape: (shape: CornerShape) => void;
  pressStretch: PressStretch;
  setPressStretch: (stretch: PressStretch) => void;
  lens: LensSettings;
  setLensValue: (name: LensParameter, value: number) => void;
}

const SettingsContext = createContext<SiteSettings | null>(null);

function readSetting(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    // The settings use their defaults when storage is unavailable.
    return null;
  }
}

function writeSetting(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Private browsing: settings are still applied for this page.
  }
}

function isLensTuning(value: unknown): value is LensTuning {
  if (typeof value !== "object" || value === null) return false;
  const settings = value as Partial<Record<keyof LensTuning, unknown>>;
  return LENS_CONTROLS.every(({ name, min, max }) => {
    if (name === "size") return true;
    const setting = settings[name];
    return typeof setting === "number" && Number.isFinite(setting) && setting >= min && setting <= max;
  });
}

function readLensSettings(): { lens: LensSettings; configured: boolean } {
  const saved = readSetting("glisse-lens-settings");
  let tuning: LensTuning | null = null;
  if (saved !== null) {
    try {
      const parsed: unknown = JSON.parse(saved);
      if (isLensTuning(parsed)) tuning = parsed;
    } catch {
      // Invalid saved values fall back to the defaults.
    }
  }

  const rawSize = Number(readSetting("glisse-lens-size"));
  const size = Number.isFinite(rawSize) && rawSize >= 80 && rawSize <= 240 ? rawSize : DEFAULT_LENS_SETTINGS.size;
  return {
    lens: { ...DEFAULT_LENS_SETTINGS, ...tuning, size },
    configured: tuning !== null,
  };
}

export function SiteSettingsProvider({ children }: { children: ReactNode }) {
  const [refraction, setRefraction] = useState(() => readSetting("glisse-refraction") !== "off");
  const [cornerShape, setCornerShape] = useState<CornerShape>(() => (readSetting("glisse-corner-shape") === "squircle" ? "squircle" : "round"));
  const [pressStretch, setPressStretch] = useState<PressStretch>(() => (readSetting("glisse-press-stretch") === "none" ? "none" : "normal"));
  const [initialLens] = useState(readLensSettings);
  const [lens, setLens] = useState(initialLens.lens);
  const [lensConfigured, setLensConfigured] = useState(initialLens.configured);

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (refraction) {
      root.removeAttribute("data-glisse-refraction");
      writeSetting("glisse-refraction", null);
    } else {
      root.setAttribute("data-glisse-refraction", "off");
      writeSetting("glisse-refraction", "off");
    }
  }, [refraction]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (cornerShape === "round") {
      root.style.removeProperty("--lg-corner-shape");
      writeSetting("glisse-corner-shape", null);
    } else {
      root.style.setProperty("--lg-corner-shape", cornerShape);
      writeSetting("glisse-corner-shape", cornerShape);
    }
  }, [cornerShape]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (pressStretch === "normal") {
      root.style.removeProperty("--lg-press-stretch");
      writeSetting("glisse-press-stretch", null);
    } else {
      root.style.setProperty("--lg-press-stretch", pressStretch);
      writeSetting("glisse-press-stretch", pressStretch);
    }
  }, [pressStretch]);

  useLayoutEffect(() => {
    if (lens.size === DEFAULT_LENS_SETTINGS.size) writeSetting("glisse-lens-size", null);
    else writeSetting("glisse-lens-size", String(lens.size));
  }, [lens.size]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (!lensConfigured) {
      for (const property of ["--lg-glass-depth", "--lg-glass-bend", "--lg-glass-dispersion", "--lg-glass-zoom", "--lg-blur"]) {
        root.style.removeProperty(property);
      }
      writeSetting("glisse-lens-settings", null);
      return;
    }
    root.style.setProperty("--lg-glass-depth", String(lens.depth));
    root.style.setProperty("--lg-glass-bend", String(lens.bend));
    root.style.setProperty("--lg-glass-dispersion", String(lens.dispersion));
    root.style.setProperty("--lg-glass-zoom", String(lens.zoom));
    root.style.setProperty("--lg-blur", `${lens.blur}px`);
    const { depth, bend, dispersion, zoom, blur } = lens;
    writeSetting("glisse-lens-settings", JSON.stringify({ depth, bend, dispersion, zoom, blur }));
  }, [lens, lensConfigured]);

  const setLensValue = (name: LensParameter, value: number) => {
    setLens((current) => ({ ...current, [name]: value }));
    if (name !== "size") setLensConfigured(true);
  };

  return (
    <SettingsContext.Provider
      value={{ refraction, setRefraction, cornerShape, setCornerShape, pressStretch, setPressStretch, lens, setLensValue }}
    >
      {children}
    </SettingsContext.Provider>
  );
}

export function useSiteSettings(): SiteSettings {
  const settings = useContext(SettingsContext);
  if (!settings) throw new Error("useSiteSettings must be used within SiteSettingsProvider");
  return settings;
}
