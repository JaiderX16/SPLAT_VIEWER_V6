// Takes the splats, drawn offscreen, to the canvas; `fs_main` enlarges those of a frame at a lower resolution
// (adaptive.ts). Catmull-Rom keeps edges sharper than
// the browser's own bilinear stretch; the result stays within the four nearest pixels, so edges get no halos.
// The 16 texels it needs come from 9 bilinear samples.

@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var linear: sampler;

struct VertexOut {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
}

@vertex
fn vs_main(@builtin(vertex_index) i: u32) -> VertexOut {
  let corner = vec2f(select(-1.0, 3.0, i == 1u), select(-1.0, 3.0, i == 2u));
  return VertexOut(vec4f(corner, 0.5, 1.0), vec2f(corner.x * 0.5 + 0.5, 0.5 - corner.y * 0.5));
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(source));
  let at = in.uv * size;
  let mid = floor(at - 0.5) + 0.5; // center of the nearest texel up and to the left
  let f = at - mid;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  let w3 = f * f * (-0.5 + 0.5 * f);
  let w12 = w1 + w2;
  let p0 = (mid - 1.0) / size;
  let p1 = (mid + w2 / w12) / size;
  let p3 = (mid + 2.0) / size;

  var sum = textureSampleLevel(source, linear, p0, 0.0) * w0.x * w0.y;
  sum += textureSampleLevel(source, linear, vec2f(p1.x, p0.y), 0.0) * w12.x * w0.y;
  sum += textureSampleLevel(source, linear, vec2f(p3.x, p0.y), 0.0) * w3.x * w0.y;
  sum += textureSampleLevel(source, linear, vec2f(p0.x, p1.y), 0.0) * w0.x * w12.y;
  sum += textureSampleLevel(source, linear, p1, 0.0) * w12.x * w12.y;
  sum += textureSampleLevel(source, linear, vec2f(p3.x, p1.y), 0.0) * w3.x * w12.y;
  sum += textureSampleLevel(source, linear, vec2f(p0.x, p3.y), 0.0) * w0.x * w3.y;
  sum += textureSampleLevel(source, linear, vec2f(p1.x, p3.y), 0.0) * w12.x * w3.y;
  sum += textureSampleLevel(source, linear, p3, 0.0) * w3.x * w3.y;

  let last = vec2i(size) - 1;
  let t = vec2i(mid);
  let a = textureLoad(source, clamp(t, vec2i(0), last), 0);
  let b = textureLoad(source, clamp(t + vec2i(1, 0), vec2i(0), last), 0);
  let c = textureLoad(source, clamp(t + vec2i(0, 1), vec2i(0), last), 0);
  let d = textureLoad(source, clamp(t + vec2i(1, 1), vec2i(0), last), 0);
  return clamp(sum, min(min(a, b), min(c, d)), max(max(a, b), max(c, d)));
}

/** At the same resolution: pixel by pixel. */
@fragment
fn fs_copy(in: VertexOut) -> @location(0) vec4f {
  return textureLoad(source, vec2i(in.position.xy), 0);
}
