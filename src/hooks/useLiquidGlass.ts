import { useCallback, useState } from 'react';

const STORAGE_KEY = 'memoria-liquid-glass';

/**
 * Whether the panels' glass bends what lies behind it (Glisse's refraction). Off by default: the panels are plain
 * frosted glass, lighter to draw, until the user turns it on; the choice is remembered.
 */
export function useLiquidGlass() {
  const [liquidGlass, setLiquidGlass] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) === 'on';
    } catch {
      return false; // storage blocked
    }
  });

  const toggleLiquidGlass = useCallback(() => {
    const next = !liquidGlass;
    try {
      localStorage.setItem(STORAGE_KEY, next ? 'on' : 'off');
    } catch {
      // storage blocked: the choice lasts for this session only
    }
    setLiquidGlass(next);
  }, [liquidGlass]);

  return { liquidGlass, toggleLiquidGlass };
}
