#include <metal_stdlib>
using namespace metal;

struct Uniforms {
  float2 dims;
  float2 shape;
  float4 mid;
  float4 end;
  float time;
  float intensity;
  float level;
  float glowRef;
  float noiseRef;
  float strokeLength;
  float opacity;
  float radius;
};

struct VOut {
  float4 position [[position]];
};

vertex VOut energy_vertex(uint vid [[vertex_id]]) {
  const float2 pos[3] = {float2(-1.0, -1.0), float2(3.0, -1.0), float2(-1.0, 3.0)};
  VOut o;
  o.position = float4(pos[vid], 0.0, 1.0);
  return o;
}

// GLSL mod (floored), which fmod is not for negative x.
static inline float glmod(float x, float y) { return x - y * floor(x / y); }
static inline float2 glmod2(float2 x, float2 y) { return x - y * floor(x / y); }

static inline float roundedBox(float2 p, float2 b, float r) {
  float2 q = abs(p) - b + r;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

static inline float hash2d(float2 p) {
  const float2 c1 = float2(5.3983, 5.4427);
  const float2 c2 = float2(21.5351, 14.3137);
  p = fract(p * c1);
  p += dot(p.yx, p.xy + c2);
  return fract(p.x * p.y * 95.4337);
}

static inline float valueNoiseTiled2d(float2 p, float2 size) {
  float2 block = floor(p);
  float2 u = fract(p);
  u = u * u * (3.0 - 2.0 * u);
  float h0 = hash2d(glmod2(block + float2(0.0, 0.0), size));
  float h1 = hash2d(glmod2(block + float2(1.0, 0.0), size));
  float h2 = hash2d(glmod2(block + float2(0.0, 1.0), size));
  float h3 = hash2d(glmod2(block + float2(1.0, 1.0), size));
  return mix(mix(h0, h1, u.x), mix(h2, h3, u.x), u.y);
}

static inline float getNoise(float2 uv) {
  const float2 size = float2(8.0);
  return valueNoiseTiled2d(uv * size.x, size);
}

static inline float3 getNoise3(float time, float2 p) {
  const float speed = 0.03;
  float fractTime = fract(time * speed);
  float2 displace = float2(fractTime);
  float2 normP = p * 0.2 + 0.2;
  float3 noise;
  noise.x = getNoise(fract(normP * 2.0 + displace));
  noise.y = getNoise(fract(normP * 2.3 - displace));
  noise.z = smoothstep(0.0, 1.0, (noise.x + noise.y) * 0.5);
  return noise;
}

static inline float linearstep(float a, float b, float x) {
  return clamp((x - a) / (b - a), 0.0, 1.0);
}

// Where round the perimeter p is, 0...1: 0 and 1 meet at the top centre
// and 0.5 is the bottom centre.
static inline float getArcU(float2 p, float2 size, float radius) {
  float W = size.x;
  float H = size.y;
  float r = max(radius, 0.00001);
  float topLen = max(2.0 * W - 2.0 * r, 0.00001);
  float sideLen = max(2.0 * H - 2.0 * r, 0.00001);
  float arcLen = 1.57079632679 * r;
  float p1 = topLen;
  float p2 = p1 + arcLen;
  float p3 = p2 + sideLen;
  float p4 = p3 + arcLen;
  float p5 = p4 + topLen;
  float p6 = p5 + arcLen;
  float p7 = p6 + sideLen;
  float totalPerimeter = p7 + arcLen;
  float2 s = step(float2(0.0), p);
  float2 signP = s * 2.0 - 1.0;
  float2 center = signP * (size - r);
  float2 d = (p - center) * signP;
  float cond1 = 1.0 - step(d.x, 0.0);
  float isArc = cond1 * (1.0 - step(d.y, 0.0));
  float cond2 = step(0.0, -d.x) * step(0.0, -d.y) * (1.0 - step(abs(p.x) * H, abs(p.y) * W));
  float isXEdge = (1.0 - isArc) * clamp(cond1 + cond2, 0.0, 1.0);
  float isYEdge = 1.0 - isArc - isXEdge;
  float baseArc = mix(mix(p5, p3, s.x), mix(p7, p1, s.x), s.y);
  float useSwapped = abs(s.x - s.y);
  float2 v = mix(d.xy, d.yx, useSwapped);
  float sum = v.x + v.y;
  float z = sum < 0.00001 ? 0.0 : v.y / sum;
  float t = z * (0.48 + z * (1.56 - 1.04 * z));
  float distArc = baseArc + (1.0 - t) * arcLen;
  float distRight = p2 + clamp(H - r - p.y, 0.0, sideLen);
  float distLeft = p6 + clamp(p.y - (-H + r), 0.0, sideLen);
  float distXEdge = mix(distLeft, distRight, s.x);
  float distTop = clamp(p.x - (-W + r), 0.0, topLen);
  float distBottom = p4 + clamp(W - r - p.x, 0.0, topLen);
  float distYEdge = mix(distBottom, distTop, s.y);
  float dist = (isArc * distArc) + (isXEdge * distXEdge) + (isYEdge * distYEdge);
  float shiftedDist = glmod((dist - 0.5 * topLen) + totalPerimeter, totalPerimeter);
  return 1.0 - clamp(shiftedDist / max(totalPerimeter, 0.00001), 0.0, 1.0);
}

// How deep p is in the band between the shape's edge and the inner
// boundary: 0.5 on the edge, falling to 0 at the inner boundary.
static inline float getArcV(float sd, float sdInner, float sdOuter, float maxInnerDepth) {
  float dOuter = max(sd - sdOuter, 0.00001);
  float valOuter =
      0.5 + 0.5 * clamp(sd / dOuter, 0.0, 1.0) * (1.0 - step(sd - sdOuter, 0.00001));
  float dInner = sdInner - sd;
  float denInner = max(dInner, 0.00001);
  float b = 0.5 * mix(1.0, clamp(sdInner / denInner, 0.0, 1.0), 1.0 - step(dInner, 0.00001));
  float diff = max(maxInnerDepth, 0.00001);
  float a = 0.5 * clamp(sdInner / diff, 0.0, 1.0);
  float valInner = mix(a, b, clamp(b * b * 4.0, 0.0, 1.0));
  return mix(valInner, valOuter, step(0.0, sd));
}

static inline float getTaper(float V, float stroke, float pixelWidthV, float feather) {
  float v = abs(stroke - 0.5) * 2.0;
  float v2 = v * v;
  float W = 1.0 - v2 * v2;
  float distEdge = abs(V - 0.5);
  float minYEdge = 0.875 * pixelWidthV;
  float yEdge = max(0.5 * W, minYEdge);
  float opacity = clamp(1.0 - distEdge / yEdge, 0.0, 1.0);
  opacity *= clamp(W / pixelWidthV, 0.0, 1.0);
  return pow(opacity, feather);
}

static inline float getShapeEdge(float sd, float invPixelWidth) {
  return clamp(0.5 - sd * invPixelWidth, 0.0, 1.0);
}

fragment float4 energy_fragment(VOut in [[stage_in]], constant Uniforms &u [[buffer(0)]]) {
  // Pixels from the shape's centre, y up (as the GLSL original has them).
  float2 p = float2(in.position.x - u.dims.x * 0.5, u.dims.y * 0.5 - in.position.y);
  float2 halfSize = u.shape * 0.5;
  float shorterHalf = min(halfSize.x, halfSize.y);
  float fx = u.level;

  // SMALL_RECEIVING, scaled by the level as the original scales it.
  float strokeInnerSize = mix(0.35, 1.0, u.intensity) * (fx * 0.68 + 0.32);
  float strokeLength = min(1.0, u.strokeLength * (fx * 0.62 + 0.38));
  float gradLength = mix(0.4, 1.0, u.intensity) * (fx * 0.8 + 0.2);
  float noiseDisplacement = 0.2 * (fx * 0.5 + 0.5);
  const float feather = 3.4;

  float radius = min(u.radius, shorterHalf);
  float sd = roundedBox(p, halfSize, radius);
  float fromBottom = p.y + halfSize.y;

  // Nothing is drawn outside the shape, or deeper inside it than the edge
  // band and the fog reach: skip the noise there (most of a display).
  float maxBand = min(u.glowRef * 0.4, shorterHalf * 0.8) + 2.0;
  float gradLen = max(u.glowRef * gradLength, 0.0001);
  float maxFog = gradLen + u.noiseRef * 0.02 + 2.0;
  if (sd > 1.0 || (sd < -maxBand && fromBottom > maxFog)) {
    return float4(0.0);
  }

  float3 noise3 = getNoise3(u.time, p / u.noiseRef);
  float wave = noise3.z * noiseDisplacement;
  float dInnerSize = clamp(strokeInnerSize - wave, 0.0, 1.0);
  float innerWidth = min(u.glowRef * 0.4 * dInnerSize, shorterHalf * 0.8);

  // The band between the shape's edge and the inner boundary, and where p
  // is in it (the outer size is 0: the glow never leaves the shape).
  float2 innerHalfSize = halfSize - innerWidth;
  float innerRadiusMax = min(innerHalfSize.x, innerHalfSize.y);
  // The original's floor (5% of the inner half-height, about a pixel on
  // its pill) capped at the same share of glowRef: on a display it would
  // round the inner corners far more than the outer ones and fill them.
  float innerRadiusMin = min(innerRadiusMax * 0.05, u.glowRef * 0.02);
  float innerRadius = max(radius - innerWidth, innerRadiusMin);
  float sdInner = roundedBox(p, innerHalfSize, innerRadius);
  float2 arcUv;
  arcUv.x = getArcU(p, innerHalfSize, innerRadiusMax);
  arcUv.y = getArcV(sd, sdInner, sd, innerWidth);

  float strokeHalfLength = strokeLength * 0.5;
  float stroke = linearstep(0.5 - strokeHalfLength, 0.5 + strokeHalfLength, arcUv.x);
  float strokeMask = step(0.0, stroke) - step(1.0, stroke);
  float strokeWidth = 2.0 * innerWidth * step(arcUv.y, 0.4999);
  float pixelWidthV = 2.0 / max(strokeWidth, 0.00001);
  float featherMask = getTaper(arcUv.y, stroke, pixelWidthV, feather);
  float shapeMask = getShapeEdge(sd, 0.5);
  float energyMask =
      getShapeEdge(sdInner, -0.5) * shapeMask * strokeMask * featherMask;

  // The fog rising from the bottom edge.
  float distortedY = fromBottom - ((noise3.x * 2.0) - 1.0) * noiseDisplacement * 0.1 * u.noiseRef;
  float gradT = 1.0 - clamp(distortedY / gradLen, 0.0, 1.0);
  float gradient = gradT * gradT * gradT;
  float innerFill = gradient * shapeMask * (1.0 - (noise3.y * 0.3));
  float bottomBias = clamp(gradient * 0.25 + noise3.z, 0.0, 1.0);
  float3 color = mix(u.mid.rgb, u.end.rgb, bottomBias);

  float alpha = (innerFill * (1.0 - energyMask) + energyMask) * u.opacity;
  // Premultiplied, as the layer expects.
  return float4(color * alpha, alpha);
}