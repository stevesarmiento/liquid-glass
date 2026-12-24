// The thumb pass: the lifted thumb of a switch or a slider, drawn as a lens
// over the scene behind it. One rounded shape, no displacement map: the bend,
// the lighting, the hairline and the shadow all come from the shape's signed
// distance.
//
// Ported from unzoid/liquid-glass's glass.frag.glsl (composeThumb and what it
// calls), MIT, (c) 2026 Glass HQ, (c) 2026 unzoid; see THIRD_PARTY_NOTICES.md.
// Names follow that shader. src/thumb/shade.ts is the same math in
// TypeScript: keep the two in step.
//
// Not ported: opticsAt, the library's own lens (src/thumb/optics.ts has it
// in TypeScript), which a look can lay over the thumb's bend, the colour
// separation along the whole bend, and a glass tint (src/thumb/tint.ts). All
// are off unless asked for, and the pass then draws exactly what the ported
// shader does.
//
// Coordinates are CSS px in the scene, y down. Functions keep a single
// return and set every out parameter up front (D3D11's compiler rejects
// early returns in the distance function).
//
// Output is premultiplied. Inside the lens it is opaque; outside, the
// shadow and the hairline are black with the alpha that darkens whatever is
// behind by the right amount, so the canvas can sit over the live page.
//
// Compiled twice. With SURFACE 0 it is the thumb pass above. With SURFACE 1
// it is the surface pass: a button, a menu or a dialog as one body of glass
// (the same shader's groundAt and bodyColor for a lone body), over a
// frosted scene, with the same lens and tint laid over it. Its twin is
// src/surface/shade.ts. The two share the shape, the lighting, the hairline
// and the library's lens; uniforms marked "surface:" mean something else
// there.
precision highp float;
precision highp int;

uniform sampler2D u_scene;
uniform vec2 u_sceneSize;
// Where the scene sits in u_scene: scene uv * xy + zw.
uniform vec4 u_sceneUv;
uniform vec2 u_viewportOrigin;
uniform vec2 u_viewportSize;
// Rectangle this pass draws into, in framebuffer pixels: xy = bottom-left
// corner, zw = size.
uniform vec4 u_outputRect;
// The lens: centre and half size.
uniform vec4 u_box;
// Corner radius, corner smoothing (0 circular, 1 continuous), CSS px per
// output pixel.
uniform vec3 u_corner;
// lift, alpha, 1 for a switch (0 for a slider), 1 for dark glass
// surface: how far towards white a press's light takes the face, alpha, dim
uniform vec4 u_state;
#if SURFACE
// The face's tone: lift, gain, curve, saturation
uniform vec4 u_tone;
// A colour laid over the face, and how much of it
uniform vec4 u_colour;
// The shadow: offset x and y, sigma, spread (its strength is u_shadow.x)
uniform vec4 u_cast;
#else
// Switch: outward pinch on x and y, contraction of the long axis, ease-in depth
uniform vec4 u_pinch;
// Slider: rim band, rim bend, dispersion. Then the switch's rim reflection.
uniform vec4 u_rim;
// veil, vivid, shoulder shade, end shade
uniform vec4 u_face;
#endif
// specular rims, sheen, hairline on the flanks, hairline kept at top and bottom
uniform vec4 u_lighting;
// strength, offset, sigma, ring width (the last three for a lens 84 px tall)
// surface: strength
uniform vec4 u_shadow;
// hairline width, shade of the outermost pixel
// surface: hairline width, the power that undoes the gamma the frost was averaged in
uniform vec2 u_edge;
// The rim's bend at rest: depth (px), pull, falloff, colour split
// surface: the rim's bend
uniform vec4 u_rest;
// 1 when the library's lens is on; the colour separation along the bend
uniform vec2 u_opticsMode;
// The library's lens: displacement along x and y (px), depth (px), splay
uniform vec4 u_optics;
// Its dome: radius along x and y (0 for a flat ramp), what the slope is multiplied by
uniform vec4 u_opticsDome;
// Its light: glow, edge, where the glow starts along the light's axis, over how much it rises
uniform vec4 u_opticsLight;
// glow exponent, edge exponent, the light's axis
uniform vec4 u_opticsLightShape;
// 1 when the lens is tinted; the saturation of what is seen through it
uniform vec2 u_tintMode;
// The tint's fill and its border, straight RGBA
uniform vec4 u_tintFill;
uniform vec4 u_tintBorder;
// Its interior highlight, straight RGBA
uniform vec4 u_tintGlow;
// The highlight's centre and radii, as fractions of the lens's box
uniform vec4 u_tintGlowBox;
// The highlight's core and spread, the cosine and sine of its hot spot's rotation
uniform vec4 u_tintGlowShape;
// The colour of the lens's shadow, what its strength is multiplied by
uniform vec4 u_tintShadow;

out vec4 o_color;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
const float SQUIRCLE = 0.8125;
const float HALF_PI = 1.5707963;
// The light comes from straight above (y is down).
const vec2 LIGHT_AXIS = vec2(0.0, -1.0);
const float BEVEL = 1.2;
const float SHADE_DEPTH = 18.0;
const float SHEEN_DEPTH = 6.0;
const float SHADE = 0.019;

// A transition of smoothing s, at polar angle psi from the edge's own axis: rho / r and its
// derivative with psi. psi runs from the arc's end (pi/2 - pi/4 s) to the edge (pi/2 + atan s).
vec2 transition(float s, float psi) {
  float pa = HALF_PI - 0.7853982 * s;
  vec2 result = vec2(1.0, 0.0);
  if (s >= 1e-3 && psi > pa) {
    float span = HALF_PI + atan(s) - pa;
    float invSpan = 1.0 / span;
    float root = sqrt(1.0 + s * s);
    float m1 = s * root * span;
    float s2 = s * s;
    float k1 = s2 * (-0.76417 + s * (0.00658 + s * (1.63745 - 0.77474 * s)));
    float k2 = s2 * (0.29963 + s * (-0.15395 + s * (0.60184 + 0.57503 * s)));
    float u = clamp((psi - pa) * invSpan, 0.0, 1.0);
    float u2 = u * u;
    float v = 1.0 - u;
    float rootMinus1 = root - 1.0;
    float hermite = 1.0 + u2 * ((3.0 - 2.0 * u) * rootMinus1 + (u - 1.0) * m1);
    float dHermite = u * (6.0 * v * rootMinus1 + (3.0 * u - 2.0) * m1);
    float bump = u2 * v * v;
    float dBump = 2.0 * u * v * v - 2.0 * u2 * v;
    float value = hermite + k1 * bump + k2 * bump * u;
    float slope = dHermite + k1 * dBump + k2 * (dBump * u + bump);
    result = vec2(value, slope * invSpan);
  }
  return result;
}

// Where a point lies against the shape: in the frame of the corner that owns it (q: the point
// measured from that corner's arc centre, r in from both edges).
struct Corner {
  vec2 q;
  vec2 side;
  float r;
  float sTop;
  float sSide;
  float edge;
  float span;
};

Corner cornerOf(vec2 p) {
  vec2 rel = p - u_box.xy;
  vec2 h = u_box.zw;
  Corner c;
  c.r = min(u_corner.x, min(h.x, h.y));
  float most = SQUIRCLE * clamp(u_corner.y, 0.0, 1.0);
  // Smoothing along the horizontal edge (it eases into the top or bottom) and the vertical one.
  c.sTop = c.r > 1e-3 ? clamp(h.x / c.r - 1.0, 0.0, most) : 0.0;
  c.sSide = c.r > 1e-3 ? clamp(h.y / c.r - 1.0, 0.0, most) : 0.0;
  c.side = vec2(rel.x < 0.0 ? -1.0 : 1.0, rel.y < 0.0 ? -1.0 : 1.0);
  c.q = rel * c.side - (h - c.r);
  c.edge = max(c.q.x, c.q.y) - c.r;
  c.span = length(c.q);
  return c;
}

// The corner lies between the rays (1, -sSide) and (-sTop, 1).
bool inCurve(Corner c) {
  return c.r > 1e-3 && c.span > 1e-4 && c.q.y >= -c.sSide * c.q.x && c.q.x >= -c.sTop * c.q.y;
}

// Circular on both sides, the curve is the arc itself: rho = r, no slope.
bool circular(Corner c) {
  return c.sTop < 1e-3 && c.sSide < 1e-3;
}

// The curve in polar form around the arc's centre, at the point: rho and its slope relative to rho.
vec2 curveAt(Corner c) {
  float phi = atan(c.q.y, c.q.x);
  // The top's transition is measured from the x axis, the side's (mirrored) from the y axis.
  bool useTop = phi > 0.7853982;
  vec2 shape = transition(useTop ? c.sTop : c.sSide, useTop ? phi : HALF_PI - phi);
  return vec2(c.r * shape.x, (useTop ? shape.y : -shape.y) / shape.x);
}

// Signed distance to the shape and the outward normal of its nearest edge. Exact along the
// straight edges; in a corner, the distance to the curve along its normal, to first order, and
// never deeper than the nearest edge's line.
float shapeDistance(vec2 p, out vec2 normal, out float radius) {
  Corner c = cornerOf(p);
  radius = c.r;
  normal = vec2(0.0, -1.0);
  float d = c.edge;
  if (inCurve(c)) {
    vec2 u = c.q / c.span;
    if (circular(c)) {
      normal = u * c.side;
      d = max(c.span - c.r, c.edge);
    } else {
      vec2 curve = curveAt(c);
      float invStretch = inversesqrt(1.0 + curve.y * curve.y);
      normal = (u - curve.y * vec2(-u.y, u.x)) * invStretch * c.side;
      d = max((c.span - curve.x) * invStretch, c.edge);
    }
  } else if (max(c.q.x, c.q.y) > 0.0) {
    // Beside one straight edge.
    normal = (c.q.x > c.q.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0)) * c.side;
  } else {
    // Along the straight edges, lean towards every edge that is nearly as close, so the bend
    // turns smoothly around tight corners instead of folding along the diagonal.
    vec2 w = exp((c.q - max(c.q.x, c.q.y)) / max(u_rest.x * 0.35, 1.0));
    normal = normalize(w * c.side);
  }
  return d;
}

// The same distance as shapeDistance, without the normal.
float shapeDistanceOnly(vec2 p) {
  Corner c = cornerOf(p);
  float d = c.edge;
  if (inCurve(c)) {
    if (circular(c)) {
      d = max(c.span - c.r, c.edge);
    } else {
      vec2 curve = curveAt(c);
      d = max((c.span - curve.x) * inversesqrt(1.0 + curve.y * curve.y), c.edge);
    }
  }
  return d;
}

float gaussianEdge(float x) {
  float a = abs(x) * 0.70710678;
  float t = 1.0 + a * (0.278393 + a * (0.230389 + a * (0.000972 + a * 0.078108)));
  float e = 1.0 - 1.0 / (t * t * t * t);
  return 0.5 * (1.0 + sign(x) * e);
}

float coverage(float d) {
  // A soft pixel footprint in CSS px, including at fractional display scales.
  return 1.0 - smoothstep(-0.8 * u_corner.z, 0.8 * u_corner.z, d);
}

// Coverage of a thin stroke that fades from the boundary toward positive d. Average
// three nested strokes to approximate a smoothstep falloff across its width. Subtract
// the same silhouette each time so the stroke never overlaps the opposite side.
float rimCoverage(float d, float width) {
  float stroke = 0.0;
  if (d > -0.8 * u_corner.z && d < width + 0.8 * u_corner.z) {
    float inner = coverage(d - width * 0.173);
    float middle = coverage(d - width * 0.5);
    float outer = coverage(d - width * 0.827);
    stroke = max((7.0 * (inner + outer) + 16.0 * middle) / 30.0 - coverage(d), 0.0);
  }
  return stroke;
}

// The scene behind the glass at a CSS position (blurred, when the look asks for a blur).
vec3 sharpAt(vec2 cssPos) {
  vec2 uv = clamp(cssPos / u_sceneSize, 0.0, 1.0) * u_sceneUv.xy + u_sceneUv.zw;
#if SURFACE
  // The frost is averaged in a gamma (see blur.ts): undo it. 1 when there is none.
  vec3 frost = textureLod(u_scene, uv, 0.0).rgb;
  return u_edge.y == 1.0 ? frost : pow(frost, vec3(u_edge.y));
#else
  return textureLod(u_scene, uv, 0.0).rgb;
#endif
}

// The lighting on the face: a faint shade inside the lit edge and along the flanks, a sheen
// screen-blended just inside the top and bottom, and two thin specular rims on the bevel.
vec3 finish(vec3 seen, vec2 n, float d) {
  if (d > -SHADE_DEPTH) {
    float within = max(-d, 0.0);
    float facing = dot(n, LIGHT_AXIS);
    float alignment = abs(facing);
    // Only one of the opposing lights contributes at a time.
    float shine = alignment * alignment * alignment;
    float flank = 1.0 - alignment;
    float bump = smoothstep(0.0, 7.0, within) * (1.0 - smoothstep(7.0, SHADE_DEPTH, within));
    float flankBand = 1.0 - smoothstep(5.0, 17.0, within);
    seen *= 1.0 - (SHADE * max(facing, 0.0) * bump + SHADE * flank * flankBand);
    // Keep the highlight's weight relative to the covered part of the pixel.
    float bevel = rimCoverage(-d, 0.85 * BEVEL) / max(coverage(d), 1e-4);
    float gleam = u_lighting.x * shine * bevel;
    float carried = 1.0 - clamp(within / SHEEN_DEPTH, 0.0, 1.0);
    float sheen = u_lighting.y * shine * carried;
    seen += (1.0 - seen) * sheen;
    seen = min(seen + gleam, vec3(1.0));
  }
  return seen;
}

// Darken only the part of the pixel occupied by the outer hairline. Bound the opacity
// before weighting it, so shades near black cannot turn a sliver into a solid dot.
float hairline(vec2 p, vec2 n, float d) {
  float band = rimCoverage(d, u_edge.x);
  float dark = 0.0;
  if (band > 0.0) {
    float flank = 1.0 - abs(dot(n, LIGHT_AXIS));
    float strength = u_lighting.z * mix(u_lighting.w, 1.0, flank);
    float luma = dot(sharpAt(p), LUMA);
    dark = band * min(strength / max(luma, 0.35), 0.9);
  }
  return dark;
}

// How far the rim pulls a point inward, at `within` px inside an edge of corner radius `radius`.
float rimPull(float within, float radius) {
  float band = clamp(u_rest.x, 1.0, radius);
  float depth = clamp(within / band, 0.0, 1.0);
  // Past the band the pull is pow(0, falloff) = 0 (falloff >= 0.5): the whole interior.
  return depth < 1.0 ? radius * u_rest.y * pow(1.0 - depth, u_rest.z) : 0.0;
}

// Same SDF as the engine's roundedRectSdf (src/engine/ts-engine.ts).
float roundedRectSdf(vec2 p, vec2 halfSize, float radius) {
  vec2 q = abs(p) - halfSize + radius;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
}

// The library's own lens at `rel` (px from the lens's centre), for a box of corner radius
// `radius`: xy is how far the scene is looked up from there (px), z how far towards white its
// light takes the pixel. What the engine bakes into a displacement map, worked out here.
vec3 opticsAt(vec2 rel, float radius) {
  vec2 h = u_box.zw;
  vec3 result = vec3(0.0);
  float outer = roundedRectSdf(rel, h, radius);
  if (outer < 0.0) {
    vec2 a = abs(rel);
    vec2 base = clamp(rel / h, -1.0, 1.0);
    vec2 g = base;
    if (u_opticsDome.x > 0.0) {
      vec2 v = min(a, 0.999 * u_opticsDome.xy);
      g = sign(rel) * (v / sqrt(u_opticsDome.xy * u_opticsDome.xy - v * v)) * u_opticsDome.zw;
    }
    if (u_optics.w < 0.999) {
      // Near an edge the bend turns to face it, keeping its length.
      float minHalf = max(1.0, min(h.x, h.y));
      vec2 edge = max(vec2(0.0), 1.0 - (h - a) / minHalf) * (1.0 - u_optics.w);
      float before = length(g);
      g *= 1.0 - edge.yx;
      float after = length(g);
      if (after > 0.001) {
        g *= before / after;
      }
    }
    // The displacement falls away over `depth` px in from the edge.
    float depth = u_optics.z;
    vec2 innerHalf = max(h - depth, 0.0);
    float innerRadius = max(0.0, min(radius, min(innerHalf.x, innerHalf.y)));
    float inner = roundedRectSdf(rel, innerHalf, innerRadius);
    float invSigma = depth > 0.0 ? 1.0 / (depth * 1.4142135624) : 1e6;
    // Past 10 tanh is 1 in single precision, and some GPUs overflow working it out.
    float falloff = 0.5 * (1.0 + tanh(clamp(1.7724538509 * inner * invSigma, -10.0, 10.0)));
    // A map's byte holds no more than the whole bend either way; a steep dome asks for more.
    result.xy = -0.5 * clamp(g * falloff, -1.0, 1.0) * u_optics.xy;

    float axis = abs(dot(base, u_opticsLightShape.zw));
    float light = 0.0;
    if (u_opticsLight.x > 0.0) {
      float t = clamp((axis - u_opticsLight.z) / u_opticsLight.w, 0.0, 1.0);
      light += u_opticsLight.x * pow(t, u_opticsLightShape.x) * falloff;
    }
    if (u_opticsLight.y > 0.0) {
      light += u_opticsLight.y * max(0.0, 1.0 + outer / 3.0) * pow(axis, u_opticsLightShape.y);
    }
    result.z = 0.52 * min(1.0, light);
  }
  return result;
}

// How much of the tint's highlight shows at `rel` (px from the lens's centre), 0..1: an
// ellipse that fades from its core to its spread, and a softer, rotated hot spot inside it
// (thumbGlowAt in src/thumb/tint.ts).
float tintGlowAt(vec2 rel) {
  vec2 size = 2.0 * u_box.zw;
  vec2 at = rel + u_box.zw - u_tintGlowBox.xy * size;
  vec2 radii = max(u_tintGlowBox.zw * size, vec2(1e-3));
  float fade = max(u_tintGlowShape.y - u_tintGlowShape.x, 1e-3);
  float lobe = clamp((u_tintGlowShape.y - length(at / radii)) / fade, 0.0, 1.0);
  vec2 hotRadii = max(vec2(0.480833, 0.551543) * radii, vec2(1e-3));
  vec2 turned = vec2(
    u_tintGlowShape.z * at.x + u_tintGlowShape.w * at.y,
    u_tintGlowShape.z * at.y - u_tintGlowShape.w * at.x
  );
  float soft = clamp(min(size.x, size.y) * 0.15, 2.0, 10.0) / max(min(hotRadii.x, hotRadii.y), 1.0);
  float hot = clamp((u_tintGlowShape.y + soft - length(turned / hotRadii)) / (fade + 2.0 * soft), 0.0, 1.0);
  return clamp(lobe + 0.62 * hot, 0.0, 1.0);
}

#if SURFACE
// The face's tone: a milky lift of the darks and a gain on luma, then saturation around the
// toned luma. Clear glass (no lift) is the identity.
vec3 face(vec3 seen) {
  vec3 toned = seen;
  if (u_tone.x != 0.0) {
    float l = dot(seen, LUMA);
    float tl = u_tone.x + l * (u_tone.y - u_tone.z * l);
    // Recover subtle colours lost to frost, easing off on vivid pixels before channels clip.
    float vivid = max(seen.r, max(seen.g, seen.b)) - min(seen.r, min(seen.g, seen.b));
    float saturation = u_tone.w * (1.0 - 0.38 * smoothstep(0.12, 0.72, vivid));
    toned = clamp(vec3(tl) + (seen - vec3(l)) * saturation, 0.0, 1.0);
  }
  return toned;
}

vec4 composeSurface(vec2 p) {
  vec2 n = vec2(0.0, -1.0);
  float d = 1e6;
  float r = 0.0;
  float alpha = clamp(u_state.y, 0.0, 1.0);
  float cover = 0.0;
  float hair = 0.0;
  bool tinted = u_tintMode.x > 0.5;

  // A lone body's distance is never less than how far the point is outside its box: beyond
  // the hairline only the shadow remains.
  vec2 outBox = abs(p - u_box.xy) - u_box.zw;
  if (max(outBox.x, outBox.y) <= u_edge.x + 2.0 * u_corner.z + 0.0625) {
    d = shapeDistance(p, n, r);
    cover = coverage(d) * alpha;
    hair = hairline(p, n, d) * alpha;
  }

  // The shadow fills the remaining area outside both the face and the hairline.
  float thrown = 0.0;
  float strength = tinted ? u_shadow.x * u_tintShadow.a : u_shadow.x;
  if (strength > 0.0 && cover < 1.0) {
    float castDistance = shapeDistanceOnly(p - u_cast.xy) - u_cast.w;
    float shade = u_cast.z > 0.0 ? 1.0 - gaussianEdge(castDistance / u_cast.z) : coverage(castDistance);
    thrown = clamp((1.0 - cover - hair) * strength * shade * alpha, 0.0, 1.0);
  }

  // Around the glass: black, or the tint's shadow colour beside a black hairline.
  vec4 result = vec4(tinted ? u_tintShadow.rgb * thrown : vec3(0.0), cover + hair + thrown);
  if (cover > 0.0) {
    // The body. The rim bends what is behind it inward, red and blue apart.
    float within = max(-d, 0.0);
    float radius = max(min(r, min(u_box.z, u_box.w)), 1.0);
    float pull = rimPull(within, radius);
    float spread = u_rest.w * pull / max(radius * u_rest.y, 1e-3);
    vec2 shift = -n * pull;
    float light = 0.0;
    if (u_opticsMode.x > 0.5) {
      // The library's own lens, over the surface's bend.
      vec3 ours = opticsAt(p - u_box.xy, r);
      shift += ours.xy;
      light = ours.z;
    }
    vec3 seen;
    if (spread <= 1e-3 && u_opticsMode.y <= 0.0) {
      seen = sharpAt(p + shift);
    } else {
      // Red is looked up short of the bend and blue past it; the library's colour separation
      // then takes red and green further along the whole bend.
      seen = vec3(
        sharpAt(p + shift * (1.0 - spread + 0.2 * u_opticsMode.y)).r,
        sharpAt(p + shift * (1.0 + 0.1 * u_opticsMode.y)).g,
        sharpAt(p + shift * (1.0 + spread)).b
      );
    }
    seen = face(seen * (1.0 - u_state.z));
    if (u_colour.a > 0.0) {
      // Coloured glass keeps some of the light and dark of what is behind it.
      float share = 0.75 + 0.5 * dot(seen, LUMA);
      seen = mix(seen, clamp(u_colour.rgb * share, 0.0, 1.0), u_colour.a);
    }
    if (tinted) {
      // A glass tint over the face: saturation, the fill, the highlight over the fill.
      seen = clamp(mix(vec3(dot(seen, LUMA)), seen, u_tintMode.y), 0.0, 1.0);
      seen = mix(seen, u_tintFill.rgb, u_tintFill.a);
      if (u_tintGlow.a > 0.0) {
        seen = mix(seen, u_tintGlow.rgb, tintGlowAt(p - u_box.xy) * u_tintGlow.a);
      }
    }
    // The library's lens's light, then the light a press gathers: both towards white.
    float lit = light + (1.0 - light) * u_state.x;
    if (lit > 0.0) {
      seen += (1.0 - seen) * lit;
    }
    seen = finish(seen, n, d);
    if (tinted && u_tintBorder.a > 0.0) {
      // The tint's border: a band 1 px wide just inside the edge, over the lighting.
      float band = min(rimCoverage(-d, 1.0) / max(coverage(d), 1e-4), 1.0);
      seen = mix(seen, u_tintBorder.rgb, band * u_tintBorder.a);
    }
    result.rgb += seen * cover;
  }
  return result;
}
#else
// On a thumb the whole face catches light. Keep saturated fills vivid through
// the glass, with a soft band of shade under the lit shoulder and at the ends.
vec3 thumbFace(vec3 seen, vec2 n, float depth, bool toggle) {
  float facing = dot(n, LIGHT_AXIS);
  float flank = 1.0 - abs(facing);
  float shoulder = smoothstep(0.0, 0.5, depth) * (1.0 - smoothstep(0.5, 0.94, depth));
  float shade = max(facing, 0.0) * shoulder;
  float ends = flank * (1.0 - smoothstep(0.16, 0.56, depth));
  vec3 chroma = seen - dot(seen, LUMA);
  seen = mix(seen, vec3(1.0), u_face.x) + u_face.y * chroma;
  if (toggle) {
    // Let dark backdrops keep their reflected light between the rail and rim.
    shade *= smoothstep(0.08, 0.26, dot(seen, LUMA));
  }
  seen = min(seen, vec3(1.0)) * (1.0 - u_face.z * shade - u_face.w * ends);
  return max(seen - 0.032 * shade, vec3(0.0));
}

vec4 composeThumb(vec2 p) {
  bool toggle = u_state.z > 0.5;
  vec2 n = vec2(0.0, -1.0);
  float d = 1e6;
  float r = 0.0;
  float alpha = 0.0;
  float cover = 0.0;
  float halfMin = 1.0;
  float fit = 0.25;
  float lift = 0.0;
  float shade = 0.0;
  // How much of the shade is the ring's: a tint colours the ring, not the hairline over it.
  float ring = 0.0;
  bool tinted = u_tintMode.x > 0.5;

  bool skipLoneResting = false;
  if (u_state.x <= 0.0) {
    vec2 outLens = abs(p - u_box.xy) - u_box.zw;
    skipLoneResting = max(outLens.x, outLens.y) > u_edge.x + 2.0 * u_corner.z + 0.0625;
  }
  if (!skipLoneResting) {
    d = shapeDistance(p, n, r);
    // The hairline sits within the measured diameter.
    d += 0.5;
    alpha = clamp(u_state.y, 0.0, 1.0);
    cover = coverage(d) * alpha;
    halfMin = max(min(u_box.z, u_box.w), 1.0);
    // Lens numbers are tuned for a lens about 84 px tall and scale with it.
    fit = clamp(halfMin / 42.0, 0.25, 1.5);
    lift = clamp(u_state.x, 0.0, 1.0);
  }

  // A lifted lens casts a soft ring of shadow just past its edge, and a hairline around it so
  // it floats clear on light and dark backdrops alike.
  if (lift > 0.0 && cover < 1.0) {
    float sigma = max(u_shadow.z * fit, 1e-3);
    float drop = shapeDistanceOnly(p - vec2(0.0, u_shadow.y * fit));
    float width = min(u_shadow.w * fit, halfMin * 0.9);
    float thrown = gaussianEdge((drop + width) / sigma) - gaussianEdge(drop / sigma);
    float strength = tinted ? u_shadow.x * u_tintShadow.a : u_shadow.x;
    shade = clamp(strength * lift * alpha * thrown * (1.0 - cover), 0.0, 1.0);
    float weight = 1.45 + 0.6 * abs(n.y);
    float line = min(weight * hairline(p, n, d), 0.95) * alpha;
    ring = shade * (1.0 - line);
    shade += line * (1.0 - shade);
  }

  // Around the lens: black, or the tint's shadow colour under a black hairline.
  vec4 result = vec4(tinted ? u_tintShadow.rgb * ring : vec3(0.0), shade);
  if (cover > 0.0) {
    float within = max(-d, 0.0);
    float size = 2.0 * halfMin;
    // At rest a thumb bends like a body; lifted it bends like a lens.
    float bodyPull = rimPull(within, max(min(r, halfMin), 1.0));
    vec2 bodyShift = -n * bodyPull;
    vec2 lensShift;
    float dispersion = 0.0;
    if (toggle) {
      // At the shoulders the track pinches inward. Ease back to the original
      // sample at the boundary, where the rails meet the undistorted track.
      float depth = clamp(within / halfMin, 0.0, 1.0);
      float enter = smoothstep(0.0, u_pinch.w, depth);
      float bend = (1.0 - depth) * (1.0 - depth);
      lensShift = n * u_pinch.xy * size * bend;
      // The long axis also contracts through the centre. This keeps the end
      // of the track round where the glass normal points straight up or down.
      lensShift.x += u_pinch.z * (p.x - u_box.x);
      lensShift *= enter;
    } else {
      // Hard and only at the very rim, with color fringes there.
      float lensBand = max(u_rim.x * size, 1.0);
      float t = clamp(within / lensBand, 0.0, 1.0);
      float lensCurve = 1.0 - sqrt(max(t * (2.0 - t), 0.0));
      lensShift = -n * u_rim.y * size * lensCurve;
      dispersion = u_rim.z * size * lensCurve * lensCurve;
    }
    vec2 shift = mix(bodyShift, lensShift, lift);
    float light = 0.0;
    if (u_opticsMode.x > 0.5) {
      // The library's own lens comes in over the thumb's as the thumb lifts.
      vec3 ours = opticsAt(p - u_box.xy, r) * lift;
      shift += ours.xy;
      light = ours.z;
    }
    vec2 at = p + shift;
    float split = mix(u_rest.w * bodyPull, dispersion, lift);
    bool fringed = !toggle && abs(split) > 0.01;
    vec3 seen;
    if (u_opticsMode.y > 0.0) {
      // Red and green are looked up further along the whole bend than blue.
      vec2 fringe = fringed ? n * split : vec2(0.0);
      seen = vec3(
        sharpAt(p + shift * (1.0 + 0.2 * u_opticsMode.y) - fringe).r,
        sharpAt(p + shift * (1.0 + 0.1 * u_opticsMode.y)).g,
        sharpAt(at + fringe).b
      );
    } else if (fringed) {
      seen = vec3(sharpAt(at - n * split).r, sharpAt(at).g, sharpAt(at + n * split).b);
    } else {
      seen = sharpAt(at);
    }
    if (light > 0.0) {
      seen = mix(seen, vec3(1.0), light);
    }
    if (tinted) {
      // The body of the glass: what is seen through it saturated, the fill over that, the
      // tint's highlight over the fill. The thumb's own lighting falls on the result.
      seen = clamp(mix(vec3(dot(seen, LUMA)), seen, u_tintMode.y), 0.0, 1.0);
      seen = mix(seen, u_tintFill.rgb, u_tintFill.a);
      if (u_tintGlow.a > 0.0) {
        seen = mix(seen, u_tintGlow.rgb, tintGlowAt(p - u_box.xy) * u_tintGlow.a);
      }
    }
    seen = thumbFace(seen, n, within / halfMin, toggle);
    if (toggle && within < 1.2 + u_corner.z) {
      // Sample the local backdrop separately from the transmitted image. A
      // pixel-integrated bevel keeps the tint stable at fractional positions.
      float bevel = rimCoverage(-d, 1.2) / max(coverage(d), 1e-4);
      // Interpolate the light caught by the two shoulders along the flatter
      // edge. Follow the local color again as the rim turns around each end.
      float reach = max(0.28 * size * abs(n.y), u_corner.z);
      float x = p.x - u_box.x;
      float y = p.y - n.y * (0.135 * size);
      vec3 left = sharpAt(vec2(min(p.x, u_box.x - reach), y));
      vec3 right = sharpAt(vec2(max(p.x, u_box.x + reach), y));
      vec3 reflected = mix(left, right, smoothstep(-reach, reach, x));
      seen = mix(seen, reflected, bevel * abs(n.y) * lift * u_rim.w);
    }
    seen = finish(seen, n, d);
    if (tinted && u_tintBorder.a > 0.0) {
      // The tint's border: a band 1 px wide just inside the edge, over the lighting.
      // No more than the whole of what the lens covers (the division can round past it).
      float band = min(rimCoverage(-d, 1.0) / max(coverage(d), 1e-4), 1.0);
      seen = mix(seen, u_tintBorder.rgb, band * u_tintBorder.a);
    }
    float rim = rimCoverage(-d, u_corner.z * 0.9) / max(coverage(d), 1e-4);
    seen *= 1.0 - rim * mix(u_edge.y, u_edge.y * (1.0 - abs(n.y)), u_state.w);
    result = vec4(seen * cover, cover) + result * (1.0 - cover);
  }
  return result;
}

#endif

void main() {
  // Position inside the output rectangle, from the exact pixel centre (see
  // glass.frag.glsl): a draw comes out the same wherever its rectangle sits.
  vec2 uv = (gl_FragCoord.xy - u_outputRect.xy) / u_outputRect.zw;
  vec2 cssPos = u_viewportOrigin + vec2(uv.x, 1.0 - uv.y) * u_viewportSize;
#if SURFACE
  o_color = composeSurface(cssPos);
#else
  o_color = composeThumb(cssPos);
#endif
}
