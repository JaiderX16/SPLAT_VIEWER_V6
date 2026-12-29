// The usual way to draw the splats (LayeredPass.ts), appended to splat.wgsl, whose `project` it shares.
// Each splat is projected once, in compute, instead of once per corner; then they are drawn nearest first, in a few
// layers, and between layers the pixels that are already opaque are closed with the depth test.

struct Projected {
  ndc: vec2f,
  // Half-axes in pixels, as pairs of half floats.
  major: u32,
  minor: u32,
  color: u32, // 0: nothing to draw
}

/** Per layer: drawIndexedIndirect arguments, and first instance; the dispatch of `cs_project` and the number of splats. */
struct Layers {
  draws: array<array<u32, 5>, MAX_LAYERS>,
  dispatch: array<u32, 3>,
  first: array<u32, MAX_LAYERS>,
  count: u32,
}

const MAX_LAYERS: u32 = 4u;
override LAYERS: u32 = 3u;

@group(0) @binding(5) var<storage, read_write> projectedOut: array<Projected>;
@group(0) @binding(6) var<storage, read_write> layersOut: Layers;

/** Share of the splats in front of the end of layer `i`: the nearest ones are few, big and hide the most. */
fn layerEnd(i: u32, instances: u32) -> u32 {
  if (i + 1u >= LAYERS) {
    return instances;
  }
  return min(instances, u32(ceil(f32(instances) * pow(LAYER_SHARE, f32(LAYERS - 1u - i)))));
}
override LAYER_SHARE: f32 = 0.4;

@compute @workgroup_size(1)
fn cs_layers() {
  let count = drawArgs[5];
  let instances = (count + QUADS_PER_INSTANCE - 1u) / QUADS_PER_INSTANCE;
  var start = 0u;
  for (var i = 0u; i < MAX_LAYERS; i++) {
    let to = select(start, layerEnd(i, instances), i < LAYERS);
    layersOut.draws[i] = array<u32, 5>(QUADS_PER_INSTANCE * 6u, to - start, 0u, 0u, 0u);
    layersOut.first[i] = start;
    start = to;
  }
  layersOut.count = count;
  layersOut.dispatch = array<u32, 3>((count + 255u) / 256u, 1u, 1u);
}

@compute @workgroup_size(256)
fn cs_project(@builtin(global_invocation_id) id: vec3u) {
  let count = drawArgs[5];
  if (id.x >= count) {
    return;
  }
  let s = project(order[count - 1u - id.x]); // nearest first
  projectedOut[id.x] = Projected(s.ndc, pack2x16float(s.major), pack2x16float(s.minor), select(0u, pack4x8unorm(s.color), s.drawn));
}

// ─── Drawing ───

@group(0) @binding(0) var<uniform> screen: vec4f; // render size in pixels
@group(0) @binding(1) var<storage, read> projected: array<Projected>;
@group(0) @binding(2) var<storage, read> layers: Layers;
@group(1) @binding(0) var<uniform> layer: vec4u;

/** Where a splat gets fainter than this it is not drawn: a step of 8 bits more than in splat.wgsl, over far fewer pixels. */
const FAINT: f32 = 2.0 / 255.0;

/** Half-size of the quad: up to where the splat is FAINT (see alphaExtent in splat.wgsl). */
fn drawnExtent(alpha: f32) -> f32 {
  return min(2.0, sqrt(max(log(alpha / FAINT), 0.0)) * 1.01 + 0.01);
}

// HalfColor (LayeredPass.ts) is half precision where the GPU has it: less to carry to each pixel. The falloff stays in
// full precision, or the rounding of hundreds of splats would brighten the image. Not @interpolate(flat): on Apple
// GPUs it takes twice as long.
struct LayerOut {
  @builtin(position) position: vec4f,
  @location(0) color: HalfColor,
  @location(1) uv: vec2f,
}

@vertex
fn vs_layer(@builtin(vertex_index) vertexIndex: u32, @builtin(instance_index) instanceIndex: u32) -> LayerOut {
  let slot = (layers.first[layer.x] + instanceIndex) * QUADS_PER_INSTANCE + (vertexIndex >> 2u);
  var out: LayerOut;
  out.position = vec4f(0.0, 0.0, 2.0, 1.0); // outside the clip volume
  if (slot >= layers.count) {
    return out;
  }
  let s = projected[slot];
  if (s.color == 0u) {
    return out;
  }
  let color = unpack4x8unorm(s.color);
  out.color = HalfColor(color);
  out.uv = quadCorner(vertexIndex) * drawnExtent(color.a);
  let offset = out.uv.x * unpack2x16float(s.major) + out.uv.y * unpack2x16float(s.minor);
  out.position = vec4f(s.ndc + offset * 2.0 / screen.xy, 0.5, 1.0);
  return out;
}

@fragment
fn fs_layer(in: LayerOut) -> @location(0) vec4f {
  let r2 = dot(in.uv, in.uv);
  let color = vec4f(in.color);
  let falloff = exp(-r2) * color.a;
  let alpha = select(0.0, falloff, r2 <= 4.0 && falloff >= FAINT);
  return vec4f(color.rgb * alpha, alpha);
}

// ─── Closing opaque pixels: a depth of 0 there, which no splat (at 0.5) passes ───

@group(0) @binding(0) var painted: texture_2d<f32>;

@vertex
fn vs_close(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(select(-1.0, 3.0, i == 1u), select(-1.0, 3.0, i == 2u), 0.0, 1.0);
}

@fragment
fn fs_close(@builtin(position) at: vec4f) {
  if (textureLoad(painted, vec2i(at.xy), 0).a < CLOSED) {
    discard;
  }
}
/** What is left to add over this could not change an 8-bit pixel by more than one step. */
const CLOSED: f32 = 1.0 - 1.0 / 255.0;
