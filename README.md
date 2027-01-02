# MemorIA Splat Viewer

A React + TypeScript viewer for 3D Gaussian Splatting scenes. `.splat`, `.spz` and `.lods` files render through a custom **WebGPU** renderer built on [vgpu](https://github.com/vercel-labs/vgpu); other formats, and browsers without WebGPU, fall back to [GaussianSplats3D](https://github.com/mkkellogg/GaussianSplats3D) (WebGL), loaded on demand.

## Install

```bash
npm i @memoria-labs/splat-viewer
```

Requires React 18+ and a browser with WebGPU for `.splat`, `.spz` and `.lods` files.

```jsx
import { SplatViewer } from '@memoria-labs/splat-viewer';
import '@memoria-labs/splat-viewer/style.css';

// Fills its parent: give the container a size.
<div style={{ height: '100dvh' }}>
  <SplatViewer />
</div>

// Just the scene, no sidebar / dock / panels (keyboard shortcuts still work):
<SplatViewer showUI={false} src="https://example.com/scene.splat" />
```

| Prop | Default | |
|---|---|---|
| `showUI` | `true` | Sidebar, dock and panels. |
| `src` | — | Scene URL to load on mount. |
| `initialNavigation` | `'orbit'` | Mode once `src` loads: `'orbit'` (circle an exterior) or `'interior'` (walk inside at eye height). |

All styles are scoped to the viewer's root (`.msv`), so they don't leak into the host page. With Vite, keep the package out of dependency pre-bundling (its worker is loaded with `new URL(..., import.meta.url)`):

```js
// vite.config.js
optimizeDeps: {
  exclude: ['@memoria-labs/splat-viewer'],
  include: [
    '@memoria-labs/splat-viewer > react',
    '@memoria-labs/splat-viewer > react/jsx-runtime',
    '@memoria-labs/splat-viewer > react-dom',
  ],
},
```

## Features

- **WebGPU renderer** — indexed quads (4 vertices per splat, batched 128 per instance), 20-byte packed splats (positions quantized per 256-splat block, half-float scales), on-demand rendering (an idle scene costs ~0 GPU).
- **Progressive loading in a Web Worker** — the `.splat` file is streamed, parsed, and packed off the main thread; the first splats render while the rest downloads.
- **Scenes in parts (`.lods`)** — a blurry version of the whole scene shows first, then the detail of what the camera sees comes with HTTP range requests; see [Lighter scenes](#lighter-scenes). The GPU room of replaced parts is used again, and past a limit (lower on phones) parts out of view go back to their light version.
- **Culling and depth sort on the GPU** — the worker only walks the LOD tree and lists groups of splats; compute shaders drop each splat the camera doesn't see and radix-sort the rest for the current view, so the order never lags behind the camera.
- **Hierarchical LOD** — an octree over the scene merges far splats smaller than 1–2 px into one splat that keeps their mass, center, color, and shape (presets: Alta / Media / Rápida, plus an optional splat budget per view). The walk stops at nodes that are drawn whole, and keeps its merge size while the camera moves.
- **Hide what the camera can't see** — splats off screen or behind walls (a voxel occlusion grid) are skipped, per splat and per LOD node; scan noise (giant and needle splats) and what lies under the floor are hidden too (on by default, switchable).
- **Front to back, in layers** — each splat is projected once per frame in compute; then they are drawn nearest first, and pixels that are already opaque are closed with the depth test, so what lies behind is not painted. The barely visible edge of each splat (under 2/255) is left out, and GPUs with `shader-f16` carry less data to each pixel.
- **Adaptive quality** — while the camera moves, a GPU that can't keep up draws at a lower resolution (enlarged with a sharp Catmull-Rom filter), then with fewer splats; full quality returns as soon as it rests (on by default, switchable). The panels also drop their background blur while the view moves.
- **Fluid camera** — damped orbit, pan, dolly, and pinch; cinematic intro with auto-orbit that stops on interaction (skipped when the system asks for reduced motion).
- **Interior navigation** — walk through the place at eye height, over furniture and never through walls; WASD, touch gestures, tap-to-go and gyroscope look (key `V` switches between orbit and interior).
- **Cinematic reveal** — splats stream in as points and a wave grows them into the full scene, outward from the origin.
- **Click to navigate** — click a surface to fly toward it; in the editor view (minimap) click to glide the orbit pivot there.
- **Editor view** — picture-in-picture overview with grid, the camera frustum, and the splats currently being drawn.
- **Advanced controls** — view presets (keys `0`–`6`), orthographic/perspective, FOV, grid and axes, scene background.
- **Light / dark theme** — frosted pearl-gray light mode and smoke-glass dark mode; follows the OS until the user picks one (`localStorage` key `memoria-theme`).
- **Accessible** — keyboard focus ring in both themes, status text at WCAG AA contrast, 44 px touch targets down to 320 px screens, page zoom allowed (a pinch on the scene still moves the camera), Spanish labels throughout.
- **Performance pill** — FPS, and the active splats inside a ring that fills with the share of the scene on screen; it expands to the full benchmark (exact GPU buffer memory, draw calls, render DPR) scored against a 2026 mid-range mobile target.

## Architecture

```
src/
├── pages/Home.tsx                 App shell: backend selection, theme, panels, dock
├── components/
│   ├── WebGPUSplatViewer.tsx      React shell around the WebGPU renderer
│   ├── GaussianSplatViewer.tsx    WebGL fallback (lazy-loaded with three.js)
│   └── …                          Sidebar, panels, uploader, loader, shadcn/ui primitives
├── hooks/useTheme.ts              Light/dark theme (class on <html>)
└── lib/
    ├── viewerHandle.ts            Backend-agnostic viewer contract shared by both renderers, load error messages
    ├── mountSignal.ts             Lets calls wait for a lazily loaded viewer to mount
    ├── sceneSearch.ts, motion.ts  Accent-insensitive search, reduced-motion check
    ├── monitoring.ts              Optional Sentry error reporting
    ├── performanceBenchmark.ts    Benchmark targets and scoring
    ├── editorOverlay.ts           Editor view for the WebGL backend
    └── webgpu-splat/
        ├── SplatRenderer.ts       vgpu device, buffers, frame loop, click navigation
        ├── splat.worker.ts        Streaming parser, packer, LOD walk, part downloads, ray picking
        ├── GpuSort.ts             GPU culling and sort (cull.wgsl, radix.wgsl)
        ├── LayeredPass.ts         Front-to-back drawing in layers (layers.wgsl)
        ├── records.ts, spz.ts     `.splat` and SPZ files
        ├── parts.ts               Scenes in parts (`.lods`): reading and writing
        ├── ranges.ts              Reuse of the GPU room of replaced parts
        ├── quads.ts              Indexed quad batches
        ├── adaptive.ts           Quality while the camera moves
        ├── splat.wgsl             EWA splat rasterizer
        ├── upscale.wgsl           Enlarges frames drawn at a lower resolution
        ├── pack.ts                20-byte GPU splat format
        ├── lod.ts                 LOD octree and merged splats
        ├── frustum.ts, occlusion.ts  What the camera can't see
        ├── collision.ts           Voxel grid: floor, walls, walking
        ├── noise.ts               Giant and needle splats
        ├── EditorView.ts          Picture-in-picture minimap
        ├── orbitControls.ts       Damped orbit controls and camera travel
        ├── *.check.ts             Self-checks (npm test)
        └── protocol.ts, math.ts, helpers.wgsl, overlay.wgsl
```

Design notes and measurements: [docs/occlusion-culling-plan.md](docs/occlusion-culling-plan.md).

Both renderers implement `SplatViewerHandle` (`src/lib/viewerHandle.ts`), so the UI never touches renderer internals. Append `?renderer=webgl` to the URL to force the fallback for A/B comparisons.

## Getting started

The interface uses [Glisse](https://github.com/JaiderX16/Liquid), whose source is in `Liquid/` and is compiled with the
viewer: there is nothing to build first, and changes to it show at once in development.

```bash
npm install
npm run dev      # http://localhost:5182
npm run build
npm run lint
npm test         # self-checks: packing, LOD and culling math, load errors, search, CSP hash (Node 23.6+)
npm run test:e2e # end-to-end tests in Chromium, desktop and phone (Playwright)
```

`npm run test:e2e` builds the app, serves it with `vite preview` and runs `e2e/` in three projects: a 1280×800 desktop
and a Pixel 7 on WebGL, and a desktop with WebGPU on (`--enable-unsafe-webgpu`). Demo scene downloads are answered with
a generated scene, so the tests need no network; without a GPU both renderers are drawn by SwiftShader (there the WebGPU
device is usually lost, which also tests the move to WebGL). They cover loading, switching and searching scenes, load
errors and Reintentar, local files, the theme, keyboard focus, 44 px touch targets at 320×568, 375×667 and 568×320,
and reduced motion. Install the browser once with `npx playwright install chromium`.

In development the library also lists `model/scene.splat`, a local scene kept out of git.

Shaders are prepared at build time by the `@vgpu/wgsl` Vite plugin. Validate them against a real WebGPU device with:

```bash
npx vgpu check src/lib/webgpu-splat/splat.wgsl --require-validation
```

## Configuration

Every setting is optional and read at build time; copy `.env.example` to `.env.local` to set them.

| Variable | |
|---|---|
| `VITE_SENTRY_DSN` | Sentry DSN. When set, uncaught errors are reported (no tracing, no cookies, headers or user data); when empty, no Sentry code is built in. |
| `VITE_SENTRY_ENVIRONMENT` | Environment name in Sentry; defaults to the Vite mode. |

Nothing secret belongs in these: Vite puts `VITE_` variables in the bundle.

## Deploying

The app is static (`npm run build` → `dist/`). On Vercel, `vercel.json` adds:

- **Security headers** — a Content-Security-Policy, HSTS, `X-Content-Type-Options`, `X-Frame-Options`, Referrer-Policy,
  COOP and a Permissions-Policy. The CSP allows the inline theme script in `index.html` by its hash: change that script
  and update the hash, or the theme will not apply (`npm test` checks they match). Scenes may come from any `https:`
  host, so `connect-src` allows them all.
- **Caching** — `assets/` (hashed names) for a year, `index.html` always revalidated.

`public/` holds the icons, `manifest.webmanifest`, `robots.txt` and a Spanish `404.html` that Vercel serves for unknown
paths. Once the production domain is known, add `og:url`, `og:image`, a canonical link and a sitemap.

## Lighter scenes

In the viewer, the tools bar has **Convertir a .lods**: drop a `.splat` or `.spz`, then download the result or open it. It runs in the browser; the file is not uploaded.

`npm run convert` (Node 23.6+) does the same from a terminal: it turns a `.splat` or `.spz` into a lighter file; the original training output is not needed:

```bash
npm run convert -- scene.splat scene.lods   # in parts: for the web
npm run convert -- scene.splat scene.spz    # one compressed file, readable by other viewers
```

| Scene | `.splat` | `.spz` | `.lods` | Needed for the first full view |
|---|---|---|---|---|
| Oficina (3.4 M splats) | 150 MB | 51 MB | 66 MB | 3.8 MB |
| Lago Azul (1.6 M splats) | 50 MB | 26 MB | 31 MB | 2 MB |

Splats fainter than alpha 8 (the viewer's own threshold) are left out; pass another minimum as a third argument. Upload the `.lods` anywhere that supports range requests (HuggingFace does); on a server without them it still works, but downloads whole. `.lods` needs WebGPU: the WebGL fallback can't read it. SPZ versions 2 and 3 are read, without spherical harmonics. SPZ rounds splat sizes to steps of 6 %, so a few splats can fall on the other side of the noise filter.

## Controls

| Action | Control |
|---|---|
| Orbit | Drag |
| Pan | Right-drag, or Shift + drag |
| Zoom | Wheel or pinch |
| Fly to a point | Click the scene |
| Move the pivot | Click inside the editor view |
| View presets | Keys `1`–`6`, `0` to reset |

## Demo scenes

Fuente de Apata (and HD), Constitución, Huamanmarca, Lago Azul, Taza, Torre, Parque Constitución, and Oficina (HuggingFace, JaiderX16); Zapatilla Nike, Tren, and Peluche (Nike Shoe, Train and Plush Toy, HuggingFace, cakewalk).

## Credits

- [vgpu](https://github.com/vercel-labs/vgpu) — WebGPU rendering toolkit
- [GaussianSplats3D](https://github.com/mkkellogg/GaussianSplats3D) by Mark Kellogg — vendored (with patches) in `src/vendor/`
- [three.js](https://threejs.org/)

## License

MIT
