/**
 * Whether WebGPU can be used, without loading the renderer: the app checks this on first load and only then
 * downloads SplatRenderer and vgpu.
 */

/** True when the browser exposes a usable WebGPU adapter. */
export async function isWebGPUAvailable(): Promise<boolean> {
  const nav = navigator as Navigator & { gpu?: GPU };
  if (!nav.gpu) return false;
  try {
    return (await nav.gpu.requestAdapter()) !== null;
  } catch {
    return false;
  }
}
