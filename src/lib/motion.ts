/** The system asks for less motion: the camera then skips its fly-in and does not turn by itself. */
export const prefersReducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
