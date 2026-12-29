// Gaussian splat rasterizer (EWA splatting, back-to-front, premultiplied alpha).
//
// `order` holds the depth-sorted indices (GpuSort.ts), farthest first; each instance
// draws the next QUADS_PER_INSTANCE of them (quads.ts). Each splat is a
// screen-aligned quad (4 corners, two indexed triangles) covering ±2√2 σ of the projected 2D
// Gaussian, less for faint splats (only where they are visible); the fragment
// stage evaluates the falloff.

struct Camera {
  view: mat4x4f,
  proj: mat4x4f,
  // Render target size in physical pixels.
  viewport: vec2f,
  // Focal length in pixels (perspective) or pixels per world unit (orthographic).
  focal: vec2f,
  // x: splat scale, y: point-cloud mode (0/1), z: orthographic (0/1), w: tan(fov/2) clamp
  params: vec4f,
  // x: editor view (0/1), drawing only what the main camera draws; w: reveal active (0/1); y, z unused
  lod: vec4f,
  // Reveal waves centred on the origin. x: point wave radius (splats beyond it are hidden),
  // y: splat wave radius (splats beyond it are dots), z: point fade-in band, w: grow band.
  reveal: vec4f,
  // The main camera, for the editor view (lod.x): it mirrors that camera's own culling below.
  mainView: mat4x4f,
  mainProj: mat4x4f,
}

@group(0) @binding(0) var<uniform> camera: Camera;
// 5 × u32 per splat — layout documented in pack.ts — and per block of 256 splats its box: min, extent.
@group(0) @binding(1) var<storage, read> splats: array<u32>;
@group(0) @binding(2) var<storage, read> order: array<u32>;
@group(0) @binding(3) var<storage, read> blocks: array<vec4f>;
// The indirect draw's arguments, then the number of splats in `order`.
@group(0) @binding(4) var<storage, read> drawArgs: array<u32, 6>;

const SCALE_UNPACK: f32 = 1.0 / 64.0; // 1 / SCALE_PACK
const MAX_AXIS_PX: f32 = 1024.0;
// Must match quads.ts.
const QUADS_PER_INSTANCE: u32 = 128u;
// Half-axis of a dot (reveal and point-cloud mode), in px; the quad spans ±2 → ~1 px radius.
const DOT_PX: f32 = 0.5;

struct VertexOut {
  @builtin(position) position: vec4f,
  @location(0) color: vec4f,
  // Quad-local coordinate in units of √2 σ; |uv|² = 4 is the cutoff.
  @location(1) uv: vec2f,
  // x: 0 = full Gaussian, 1 = solid dot. y: reveal fade-in.
  @location(2) reveal: vec2f,
}

/** A splat on the screen: centre, half-axes in pixels (per √2 σ) and what the reveal does to it. */
struct Shape {
  drawn: bool,
  ndc: vec2f,
  major: vec2f,
  minor: vec2f,
  color: vec4f,
  // Not yet its full Gaussian: a dot, or growing out of one.
  growing: bool,
  // 0 = full Gaussian, 1 = solid dot.
  solid: f32,
  // Reveal fade-in.
  visible: f32,
}

fn project(index: u32) -> Shape {
  let w0 = splats[index * 5u];
  let w1 = splats[index * 5u + 1u];
  let w2 = splats[index * 5u + 2u];
  let block = (index >> 8u) * 2u;
  let quantized = vec3f(f32(w0 & 0xFFFFu), f32(w0 >> 16u), f32(w1 & 0xFFFFu));
  let center = blocks[block].xyz + blocks[block + 1u].xyz * quantized / 65535.0;

  // Editor view: skip what the main camera itself culls just below (behind it, far off screen). The sort keeps
  // extra splats around the camera's plane for motion; drawn from outside they showed as a line through the camera.
  if (camera.lod.x > 0.5) {
    let mainPos = camera.mainView * vec4f(center, 1.0);
    let mainClip = camera.mainProj * mainPos;
    if (mainPos.z > -0.05 || any(abs(mainClip.xy / mainClip.w) > vec2f(1.5))) {
      return Shape();
    }
  }

  let viewPos = camera.view * vec4f(center, 1.0);
  let clip = camera.proj * viewPos;
  let ortho = camera.params.z > 0.5;

  // Behind the eye: also applies to orthographic, whose volume would
  // otherwise include everything between the orbit pivot and the camera.
  if (viewPos.z > -0.05) {
    return Shape();
  }
  let ndc = clip.xy / clip.w;
  if (any(abs(ndc) > vec2f(1.5))) {
    return Shape();
  }

  let rgba = unpack4x8unorm(splats[index * 5u + 3u]);
  var major: vec2f;
  var minor: vec2f;
  var dotMix = 0.0;
  // How solid the disc is (1: a dot; 0: the plain Gaussian).
  var solid = 1.0;
  var visible = 1.0;
  // Splat wave position: < 0 ahead of the front (still a dot), 0..1 across the grow band.
  var wave = 1.0e9;
  if (camera.lod.w > 0.5) {
    let dist = length(center);
    wave = (camera.reveal.y - dist) / camera.reveal.w;
    visible = clamp((camera.reveal.x - dist) / camera.reveal.z, 0.0, 1.0);
    if (visible <= 0.0) {
      return Shape();
    }
    dotMix = 1.0 - smoothstep(0.0, 1.0, wave);
  }

  if (camera.params.y > 0.5 || dotMix >= 1.0) {
    // Point-cloud mode and unrevealed splats: fixed-size round dots.
    major = vec2f(DOT_PX, 0.0);
    minor = vec2f(0.0, DOT_PX);
  } else {
    // Σ = M Mᵀ with M = R · diag(σ): the quaternion's rotation, the axis scales (times the user's splat scale).
    let sigma = vec3f(unpack2x16float(w1).y, unpack2x16float(w2)) * (SCALE_UNPACK * camera.params.x);
    let q = normalize((unpack4x8unorm(splats[index * 5u + 4u]) * 255.0 - 128.0) / 128.0); // w, x, y, z
    let qw = q.x;
    let qx = q.y;
    let qy = q.z;
    let qz = q.w;
    let m = mat3x3f(
      vec3f(1.0 - 2.0 * (qy * qy + qz * qz), 2.0 * (qx * qy + qw * qz), 2.0 * (qx * qz - qw * qy)) * sigma.x,
      vec3f(2.0 * (qx * qy - qw * qz), 1.0 - 2.0 * (qx * qx + qz * qz), 2.0 * (qy * qz + qw * qx)) * sigma.y,
      vec3f(2.0 * (qx * qz + qw * qy), 2.0 * (qy * qz - qw * qx), 1.0 - 2.0 * (qx * qx + qy * qy)) * sigma.z,
    );
    let vrk = m * transpose(m);

    // Jacobian of the projection, in camera space (camera looks down −Z).
    var jac: mat3x3f;
    if (ortho) {
      jac = mat3x3f(
        vec3f(camera.focal.x, 0.0, 0.0),
        vec3f(0.0, camera.focal.y, 0.0),
        vec3f(0.0, 0.0, 0.0),
      );
    } else {
      let depth = -viewPos.z;
      // Clamp the lateral offset like the reference 3DGS rasterizer so splats
      // near the frustum edge do not explode.
      let lim = 1.3 * camera.params.w;
      let tx = clamp(viewPos.x / depth, -lim, lim) * depth;
      let ty = clamp(viewPos.y / depth, -lim, lim) * depth;
      jac = mat3x3f(
        vec3f(camera.focal.x / depth, 0.0, 0.0),
        vec3f(0.0, camera.focal.y / depth, 0.0),
        vec3f(camera.focal.x * tx / (depth * depth), camera.focal.y * ty / (depth * depth), 0.0),
      );
    }
    let rot = mat3x3f(camera.view[0].xyz, camera.view[1].xyz, camera.view[2].xyz);
    let t = jac * rot;
    let cov2d = t * vrk * transpose(t);

    // Low-pass filter (≈ one pixel) keeps sub-pixel splats from aliasing.
    let ca = cov2d[0][0] + 0.3;
    let cb = cov2d[0][1];
    let cc = cov2d[1][1] + 0.3;

    let mid = 0.5 * (ca + cc);
    let radius = length(vec2f(0.5 * (ca - cc), cb));
    let lambda1 = mid + radius;
    let lambda2 = mid - radius;
    if (lambda2 < 0.0) {
      return Shape();
    }
    let dv = vec2f(cb, lambda1 - ca);
    let dl = length(dv);
    let diag = select(vec2f(1.0, 0.0), dv / dl, dl > 1e-8);
    var majorLen = min(sqrt(2.0 * lambda1), MAX_AXIS_PX);
    var minorLen = min(sqrt(2.0 * lambda2), MAX_AXIS_PX);
    solid = 0.0;
    if (dotMix > 0.0) {
      // Behind the splat wave front: grow from a dot into the full splat evenly in log size, so a big splat
      // swells gradually instead of popping out as a disc, and stays solid only while it is dot-sized.
      majorLen = exp(mix(log(majorLen), log(DOT_PX), dotMix));
      minorLen = exp(mix(log(minorLen), log(DOT_PX), dotMix));
      solid = clamp(dotMix * 4.0, 0.0, 1.0) * clamp(2.0 * DOT_PX / majorLen, 0.0, 1.0);
    }
    major = majorLen * diag;
    minor = minorLen * vec2f(diag.y, -diag.x);
  }

  // Reveal look: the splat front is a bright, neutral line across the grow band (it keeps each splat's
  // own colour), marking where the scene ends and the dots begin. It is gone by the end of the band, so the
  // last splats are plain when the reveal switches off.
  var rgb = rgba.rgb;
  if (camera.lod.w > 0.5 && camera.params.y < 0.5) {
    let glow = exp(-(wave - 0.4) * (wave - 0.4) / 0.25) * (1.0 - smoothstep(0.6, 1.0, wave));
    rgb = mix(rgb, vec3f(1.0), glow * 0.6);
  }

  // Point-cloud mode draws dots whatever the reveal is at.
  let dots = camera.params.y > 0.5;
  return Shape(true, ndc, major, minor, vec4f(rgb, rgba.a), dots || dotMix > 0.0, solid, visible);
}

/** Corners (-1,-1) (1,-1) (1,1) (-1,1). */
fn quadCorner(vertexIndex: u32) -> vec2f {
  let c = vertexIndex & 3u;
  return vec2f(select(-1.0, 1.0, c == 1u || c == 2u), select(-1.0, 1.0, c >= 2u));
}

/**
 * Half-size of a splat's quad. ±2 covers the |uv|² ≤ 4 cutoff, but the fragment stage also drops α·e^-r² < 1/255: a
 * faint splat ends at r² = ln(255 α), so its quad shrinks to that (+1 % for rounding). Same pixels, fewer fragments.
 * frustum.ts alphaExtent mirrors this for the worker's culling.
 */
fn alphaExtent(alpha: f32) -> f32 {
  return min(2.0, sqrt(max(log(255.0 * alpha), 0.0)) * 1.01 + 0.01);
}

@vertex
fn vs_main(@builtin(vertex_index) vertexIndex: u32, @builtin(instance_index) instanceIndex: u32) -> VertexOut {
  var out: VertexOut;
  out.position = vec4f(0.0, 0.0, 2.0, 1.0); // outside the clip volume
  let slot = instanceIndex * QUADS_PER_INSTANCE + (vertexIndex >> 2u);
  if (slot >= drawArgs[5]) {
    return out; // the rest of the last instance
  }
  let s = project(order[slot]);
  if (!s.drawn) {
    return out;
  }
  // Dots (point cloud, reveal) are drawn at up to full opacity and keep the whole quad.
  let corner = quadCorner(vertexIndex) * select(alphaExtent(s.color.a), 2.0, s.growing);
  let offsetPx = corner.x * s.major + corner.y * s.minor;
  out.position = vec4f(s.ndc + offsetPx * 2.0 / camera.viewport, 0.5, 1.0);
  out.color = s.color;
  out.uv = corner;
  out.reveal = vec2f(s.solid, s.visible);
  return out;
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4f {
  let r2 = dot(in.uv, in.uv);
  if (r2 > 4.0) {
    discard;
  }
  // Dots are solid discs that soften into the Gaussian falloff as they grow.
  let alpha = mix(exp(-r2) * in.color.a, 1.0, in.reveal.x) * in.reveal.y;
  if (alpha < 1.0 / 255.0) {
    discard;
  }
  return vec4f(in.color.rgb * alpha, alpha);
}
