// One direction of the separable Gaussian over the cell grid. Output pixel
// (x, y) reads source texel (x, y) and its neighbours along `u_direction`;
// `u_offsets[i]` (in texels) sits between two texels so one bilinear fetch
// reads both with the right weights. Coordinates are clamped to
// `u_uvMin`..`u_uvMax`, the centres of the outermost texels in use, which is
// CLAMP_TO_EDGE for a source that only fills part of its texture (the shared
// scratch buffer).
precision highp float;
uniform sampler2D u_source;
uniform vec2 u_texel;
uniform vec2 u_uvMin;
uniform vec2 u_uvMax;
uniform vec2 u_direction;
uniform float u_offsets[MAX_BLUR_PAIRS + 1];
uniform float u_weights[MAX_BLUR_PAIRS + 1];
uniform int u_taps;
out vec4 o_color;
void main() {
  vec2 uv = gl_FragCoord.xy * u_texel;
  vec4 acc = textureLod(u_source, uv, 0.0) * u_weights[0];
  for (int i = 1; i <= MAX_BLUR_PAIRS; i += 1) {
    if (i >= u_taps) break;
    vec2 offset = u_direction * u_offsets[i];
    acc += (
      textureLod(u_source, clamp(uv + offset, u_uvMin, u_uvMax), 0.0) +
      textureLod(u_source, clamp(uv - offset, u_uvMin, u_uvMax), 0.0)
    ) * u_weights[i];
  }
  o_color = acc;
}
