// The glass pass. One file, two programs: TypeScript compiles it once with
// MERGED 0 and once with MERGED 1 (see glassFragmentSource in
// ../webgl/shaders.ts), and each program holds only what its draws use.
//
//   MERGED 0: the mask is one rounded rectangle and there is no chrome. This
//             is what every component-local glass node draws with.
//   MERGED 1: the mask is the signed distance a merged multi-lens map carries
//             in its alpha channel, and the "chrome" (tint, glow, border, rim
//             highlight, drop shadow) is drawn from that same distance.
precision highp float;
uniform sampler2D u_scene;
uniform sampler2D u_map;
uniform vec2 u_sceneSize;
// Where the scene sits in u_scene: scene uv * xy + zw (the blur stage may
// hand over a padded texture). (1, 1, 0, 0) when the texture is the scene.
uniform vec4 u_sceneUv;
uniform vec2 u_viewportOrigin;
uniform vec2 u_viewportSize;
// Rectangle this pass draws into, in framebuffer pixels: xy = bottom-left
// corner (the GL viewport origin), zw = size.
uniform vec4 u_outputRect;
uniform vec2 u_lensOrigin;
uniform vec2 u_lensSize;
uniform vec2 u_ratio;
// Displacement scale of the red, green and blue channel (equal when there is
// no chromatic separation).
uniform vec3 u_chromaScale;
#if MERGED
// Half-range (px) of the signed-distance band encoded in the merged map's
// alpha channel: d = (0.5 - alpha) * 2 * u_alphaDistRange (d < 0 inside).
uniform float u_alphaDistRange;
// Chrome (zero alphas / zero strength make it a no-op).
uniform vec4 u_tintColor;        // straight (non-premultiplied) alpha
uniform vec4 u_borderColor;      // straight alpha
uniform float u_borderWidth;     // px, inward from the blob edge
uniform vec3 u_highlightColor;
uniform float u_highlightStrength;
uniform vec2 u_lightDir;         // CSS-space unit vector toward the light
uniform float u_highlightSpread; // ~0..1, larger = wider angular lobe
uniform float u_highlightCore;   // 0..1, tighter boosted core lobe
uniform vec2 u_highlightAniso;   // width/height stretch of the lobe (1,1 = round)
// Interior highlight glow: per-lens replica of the CSS
// chrome's background radial-gradient + blurred ::before hot-spot. Lens
// rects are (center.xy, half.xy) in region px; count 0 (or glow alpha 0)
// disables the glow entirely.
uniform int u_glassLensCount;    // 0..4 lenses contributing a glow
uniform vec4 u_glassLensRect[4]; // xy = lens center, zw = half size (region px)
uniform vec4 u_glowColor;        // straight alpha; a = 0 disables the glow
uniform vec2 u_glowAnchor;       // gradient anchor as fractions of the lens box
uniform vec2 u_glowRadii;        // gradient radii as fractions of lens w/h
uniform float u_glowRotation;    // hot-spot rotation in radians (CSS clockwise)
uniform float u_saturation;      // backdrop saturation; 1 = no-op
// Press illumination: a uniform brightness lift inside
// the blob ("the light turns on") plus a pointer-anchored interior light.
// Both are evaluated inside the blob mask, so they are clipped by (and
// morph with) the deformed glass, unlike a DOM overlay.
uniform float u_innerBrightness; // 0 = no-op; 0..1 lift toward white
uniform vec4 u_innerLight;       // rgb light color, a = strength (0 disables)
uniform vec2 u_innerLightPos;    // light center in region px (CSS space)
uniform float u_innerLightRadius; // falloff radius in px
uniform vec4 u_shadowColor;      // straight alpha; a = 0 disables the shadow
uniform vec2 u_shadowOffset;     // CSS px offset the shadow is cast toward
uniform float u_shadowBlur;      // px fade of the shadow past the blob edge
#else
uniform float u_radius;
#endif
out vec4 o_color;

#if !MERGED
// Same SDF as the engine's roundedRectSdf (src/engine/ts-engine.ts).
float roundedRectSdf(vec2 p, vec2 halfSize, float radius) {
  vec2 q = abs(p) - halfSize + radius;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
}
#endif

// Where the scene position `cssPos` (CSS px) is in u_scene.
vec2 sceneUv(vec2 cssPos) {
  return clamp(cssPos / u_sceneSize, 0.0, 1.0) * u_sceneUv.xy + u_sceneUv.zw;
}

void main() {
  // Position inside the output rectangle, from the exact pixel centre rather
  // than an interpolated varying: the subtraction is exact, so a draw comes
  // out bit-identical wherever its rectangle sits in the framebuffer (the
  // shared compositor packs many draws into one canvas).
  vec2 uv = (gl_FragCoord.xy - u_outputRect.xy) / u_outputRect.zw;
  // uv has v=0 at the bottom of the output rectangle; CSS-space scene
  // coordinates run top-down, so flip y once here.
  vec2 cssPos = u_viewportOrigin + vec2(uv.x, 1.0 - uv.y) * u_viewportSize;
  vec2 local = cssPos - u_lensOrigin;
  vec2 mapUv = clamp(local / u_lensSize, 0.0, 1.0);
  vec4 mapTexel = texture(u_map, mapUv);
  // Every derivative below is taken before the first divergent branch, so
  // it stays in uniform control flow.
#if MERGED
  // Merged maps encode a signed-distance band in alpha (region px units).
  float d = (0.5 - mapTexel.a) * (2.0 * u_alphaDistRange);
  float dAa = clamp(fwidth(d), 0.5, 2.0);
  // CSS-space SDF gradient: window y runs opposite to CSS y, so flip dFdy.
  vec2 dGrad = vec2(dFdx(d), -dFdy(d));
  float mask = 1.0 - smoothstep(0.0, dAa, d);
  // Drop shadow: decode the blob distance at the point the shadow is cast
  // from and fade it over the blur radius. Beyond the alpha band the decoded
  // distance saturates at +u_alphaDistRange, so the controller caps
  // |offset| + blur to the band range. The blur edge is kept strictly
  // positive so a zero-blur (no-chrome) draw stays NaN-free.
  vec2 shadowUv = clamp((local - u_shadowOffset) / u_lensSize, 0.0, 1.0);
  float dShadow = (0.5 - texture(u_map, shadowUv).a) * (2.0 * u_alphaDistRange);
  float shadowAlpha =
    u_shadowColor.a * (1.0 - smoothstep(-u_shadowBlur * 0.25, max(u_shadowBlur, 1e-3), dShadow));
  if (mask <= 0.0) {
    // Premultiplied shadow only.
    o_color = vec4(u_shadowColor.rgb * shadowAlpha, shadowAlpha);
    return;
  }
#else
  vec2 halfSize = u_lensSize * 0.5;
  float sdf = roundedRectSdf(local - halfSize, halfSize, u_radius);
  float aa = max(fwidth(sdf), 1e-4);
  float mask = clamp(0.5 - sdf / aa, 0.0, 1.0);
  if (mask <= 0.0) {
    o_color = vec4(0.0);
    return;
  }
#endif
  vec2 displacement = (mapTexel.rg - 0.5) * u_ratio;
  vec3 color;
  if (u_chromaScale.r == u_chromaScale.b) {
    // No chromatic separation (chroma 0, which is also what the quality
    // governor falls back to): the three channels refract alike, so one read
    // of the scene gives all of them. The branch is on a uniform, so every
    // pixel of a draw takes the same side.
    color = texture(u_scene, sceneUv(cssPos + displacement * u_chromaScale.b)).rgb;
  } else {
    color.r = texture(u_scene, sceneUv(cssPos + displacement * u_chromaScale.r)).r;
    color.g = texture(u_scene, sceneUv(cssPos + displacement * u_chromaScale.g)).g;
    color.b = texture(u_scene, sceneUv(cssPos + displacement * u_chromaScale.b)).b;
  }
  // Match render-utils specularAlpha: min(0.52, max(0, b*255 - 128) / 127 * 0.52).
  float spec = clamp((mapTexel.b * 255.0 - 128.0) / 127.0, 0.0, 1.0);
  float specAlpha = min(0.52, spec * 0.52);
  color = mix(color, vec3(1.0), specAlpha);
#if MERGED
  {
    // Backdrop saturation (the CSS chrome's backdrop-filter: saturate(...)),
    // applied to the refracted scene before tint compositing. Rec. 709 luma.
    float lum = dot(color, vec3(0.2126, 0.7152, 0.0722));
    color = mix(vec3(lum), color, u_saturation);
    // Tint fill: src-over the refracted color inside the blob.
    color = mix(color, u_tintColor.rgb, u_tintColor.a);
    // Interior highlight glow, src-over the tint and under the border. Per
    // lens this replicates the CSS chrome (see .glassChrome in the
    // playground):
    //   background: radial-gradient(ellipse W H at X Y,
    //     HL 0%, HL core, transparent spread), TINT_BG;
    // where W/H/X/Y/core/spread are fractions of the lens box (the CSS vars
    // are value*100%), so the gradient's ray parameter at point p is
    // r = |(p - anchor) / radii| with radii = glowRadii * lensSize and the
    // stop curve is linear from core to spread. The ::before hot-spot is a
    // box of half-extents (0.34*W, 0.39*H) centered on the same anchor
    // (left = X - 0.34W, width = 0.68W), rotated by the highlight rotation,
    // filled with HL at opacity 0.62 and masked by an ellipse-at-center
    // gradient whose default farthest-corner ending shape has radii
    // sqrt(2) * the box half-extents (same core/spread stops). Its CSS
    // blur(10px) is approximated by widening the core->spread fade band by
    // the blur in ray units (not an exact Gaussian).
    float glow = 0.0;
    if (u_glowColor.a > 0.0) {
      float glowFade = max(u_highlightSpread - u_highlightCore, 1e-3);
      // Rotate by -u_glowRotation (into the hot-spot's local frame); CSS
      // rotate() is clockwise in y-down screen space.
      float cr = cos(u_glowRotation);
      float sr = sin(u_glowRotation);
      mat2 unrotate = mat2(cr, -sr, sr, cr);
      for (int i = 0; i < 4; i += 1) {
        if (i >= u_glassLensCount) break;
        vec2 lensHalf = u_glassLensRect[i].zw;
        vec2 anchor = (u_glassLensRect[i].xy - lensHalf) + u_glowAnchor * (2.0 * lensHalf);
        vec2 radii = max(u_glowRadii * (2.0 * lensHalf), vec2(1e-3));
        vec2 rel = local - anchor;
        // Primary lobe: the background radial-gradient.
        float r1 = length(rel / radii);
        float t1 = clamp((u_highlightSpread - r1) / glowFade, 0.0, 1.0);
        // Hot-spot lobe: mask radii = sqrt(2) * (0.34, 0.39) * radii.
        vec2 hotRadii = max(vec2(0.480833, 0.551543) * radii, vec2(1e-3));
        float r2 = length((unrotate * rel) / hotRadii);
        float blurFrac = 10.0 / max(min(hotRadii.x, hotRadii.y), 1.0);
        float t2 = clamp((u_highlightSpread + blurFrac - r2) / (glowFade + 2.0 * blurFrac), 0.0, 1.0);
        glow = max(glow, clamp(t1 + 0.62 * t2, 0.0, 1.0));
      }
      color = mix(color, u_glowColor.rgb, glow * u_glowColor.a);
    }
    // Press illumination: the pointer-anchored light first (it has its own
    // radial falloff: the glass knows where the source is), then the
    // uniform brightness lift, so the whole blob reads as lit from within.
    if (u_innerLight.a > 0.0) {
      float lightR = max(u_innerLightRadius, 1.0);
      float fall = 1.0 - smoothstep(0.0, lightR, length(local - u_innerLightPos));
      color = mix(color, u_innerLight.rgb, fall * fall * u_innerLight.a);
    }
    if (u_innerBrightness > 0.0) {
      color = mix(color, vec3(1.0), u_innerBrightness);
    }
    // Border band -u_borderWidth < d < 0, antialiased on both edges (the
    // outer fade also tracks the blob mask itself).
    float band = (1.0 - smoothstep(0.0, dAa, d)) *
      smoothstep(-u_borderWidth - dAa, -u_borderWidth, d);
    // Rim highlight: outward surface normal from the SDF gradient, stretched
    // by the highlight's width/height so the lobe is anisotropic like the
    // CSS radial-gradient highlight ellipse.
    float gradLen = length(dGrad);
    vec2 n = gradLen > 1e-5 ? dGrad / gradLen : vec2(0.0);
    vec2 stretched = n / max(u_highlightAniso, vec2(0.01));
    float stretchedLen = length(stretched);
    vec2 nA = stretchedLen > 1e-5 ? stretched / stretchedLen : vec2(0.0);
    // Angular profile around the light direction: a wide lobe whose exponent
    // comes from the spread (wider spread = lower exponent), max'd with a
    // tighter, boosted core lobe so the peak reads as a bright catch-light.
    float c = clamp(dot(nA, u_lightDir), 0.0, 1.0);
    float lobe = pow(c, mix(8.0, 1.0, clamp(u_highlightSpread, 0.0, 1.0)));
    float coreLobe = pow(c, mix(64.0, 16.0, clamp(u_highlightCore, 0.0, 1.0))) *
      (1.0 + u_highlightCore);
    float rim = clamp(max(lobe, coreLobe) * u_highlightStrength, 0.0, 1.0);
    // Dark counter-lobe opposite the light (the CSS chrome's
    // "inset 0 -1px rgba(0, 0, 0, 0.16)" shade line; the CSS shows a dark
    // bottom inset, not a bright catch-light, so the counter-lobe darkens).
    float counter = clamp(dot(nA, -u_lightDir), 0.0, 1.0);
    vec3 borderRgb = mix(u_borderColor.rgb, u_highlightColor, rim);
    borderRgb = mix(borderRgb, vec3(0.0), counter * counter * 0.16);
    float borderAlpha = u_borderColor.a * band *
      mix(1.0, 0.55 + 0.45 * c, u_highlightStrength);
    color = mix(color, borderRgb, borderAlpha);
  }
  // Premultiplied-alpha output: glass over the drop shadow.
  float outAlpha = mask + shadowAlpha * (1.0 - mask);
  o_color = vec4(color * mask + u_shadowColor.rgb * shadowAlpha * (1.0 - mask), outAlpha);
#else
  // Premultiplied-alpha output.
  o_color = vec4(color * mask, mask);
#endif
}
