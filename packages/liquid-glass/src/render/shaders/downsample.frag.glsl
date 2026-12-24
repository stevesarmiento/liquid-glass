// Downsample pass: fits the source into the cell grid. Each cell is the
// average of the source texels around its centre, weighted by a tent that
// reaches `u_reach` texels either side (the spacing between cells, and never
// less than one texel, where the tent IS bilinear filtering). Texels are read
// two at a time: a pair's weights are folded into one bilinear fetch placed
// between them. `u_cells` cells cover the scene, with `u_pad` more on every
// side; reads are clamped to `u_borderMin`..`u_borderMax`, the scene's
// outermost pixels in source texels.
//
// `u_gamma` other than 1 averages in that power of the colour (a frosted
// surface's scene, see src/surface/look.ts): each fetch is raised to it, and
// whoever reads the result raises it to the inverse.
precision highp float;
uniform sampler2D u_source;
uniform vec2 u_cells;
uniform vec2 u_pad;
uniform vec2 u_uvScale;
uniform vec2 u_uvOffset;
uniform vec2 u_sourceSize;
uniform vec2 u_borderMin;
uniform vec2 u_borderMax;
uniform vec2 u_reach;
uniform vec2 u_pairs;
uniform float u_gamma;
out vec4 o_color;

// Tent weight of the texel with index `texel` (its centre is half a texel on).
float tent(float texel, float centre, float reach) {
  return max(0.0, 1.0 - abs(texel + 0.5 - centre) / reach);
}

void main() {
  // Cell centre in source texels, from the exact pixel centre. The first
  // u_pad cells lie before the scene's edge (and as many after its far edge).
  vec2 centre = (((gl_FragCoord.xy - u_pad) / u_cells) * u_uvScale + u_uvOffset) * u_sourceSize;
  // First texel the tent can touch.
  vec2 first = floor(centre - u_reach + 0.5);
  int pairsX = int(u_pairs.x);
  int pairsY = int(u_pairs.y);
  vec4 acc = vec4(0.0);
  float total = 0.0;
  for (int j = 0; j < MAX_DOWNSAMPLE_PAIRS; j += 1) {
    if (j >= pairsY) break;
    float y = first.y + float(j) * 2.0;
    float nearY = tent(y, centre.y, u_reach.y);
    float farY = tent(y + 1.0, centre.y, u_reach.y);
    float weightY = nearY + farY;
    if (weightY <= 0.0) continue;
    // Reads past the scene's border pixels land on them (edge repeat).
    float v = clamp(y + 0.5 + farY / weightY, u_borderMin.y, u_borderMax.y) / u_sourceSize.y;
    for (int i = 0; i < MAX_DOWNSAMPLE_PAIRS; i += 1) {
      if (i >= pairsX) break;
      float x = first.x + float(i) * 2.0;
      float nearX = tent(x, centre.x, u_reach.x);
      float farX = tent(x + 1.0, centre.x, u_reach.x);
      float weightX = nearX + farX;
      if (weightX <= 0.0) continue;
      float u = clamp(x + 0.5 + farX / weightX, u_borderMin.x, u_borderMax.x) / u_sourceSize.x;
      vec4 texel = textureLod(u_source, vec2(u, v), 0.0);
      if (u_gamma != 1.0) texel.rgb = pow(texel.rgb, vec3(u_gamma));
      acc += texel * (weightX * weightY);
      total += weightX * weightY;
    }
  }
  o_color = acc / max(total, 1e-6);
}
