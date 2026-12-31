import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Shared sky/atmosphere model for dome, ocean reflections and scene lighting.
// All colors are continuous, non-overlapping C1 piecewise-smoothstep ramps of
// sun altitude (sunDir.y). A single source of truth drives BOTH the GLSL ramps
// and the JS palette mirror -> sky, water, fog and lights never drift apart.
// Knots are sin(sun altitude):
//   -0.30 deep night | -0.20 end of twilight | -0.12 civil twilight
//   -0.045 first light / last glow | +0.015 sun on horizon | +0.09 golden hour
//   +0.26 morning / afternoon | +0.60 full day
// ---------------------------------------------------------------------------
const KNOTS = [-0.30, -0.20, -0.12, -0.045, 0.015, 0.09, 0.26, 0.60];

const ZENITH = [
  [0.0040, 0.0080, 0.0200], // deep night: deep navy, not pitch black
  [0.0060, 0.0120, 0.0300], // end of twilight
  [0.0090, 0.0220, 0.0650], // civil twilight: clean blue
  [0.0160, 0.0380, 0.1100], // twilight peak
  [0.0220, 0.0600, 0.1750], // sun at horizon
  [0.0250, 0.0950, 0.2800], // golden hour: clear blue overhead
  [0.0260, 0.1250, 0.3900], // low day sun
  [0.0260, 0.1300, 0.4000], // full day: natural marine blue
];

// Horizon base (anti-solar / neutral azimuth before warm sun glow is added)
const HORIZON = [
  [0.0080, 0.0140, 0.0300], // deep night
  [0.0120, 0.0200, 0.0420], // end of twilight
  [0.0280, 0.0420, 0.0850], // civil twilight: steel blue
  [0.0550, 0.0750, 0.1350], // twilight blue, no mauve
  [0.2800, 0.1900, 0.1450], // dawn/dusk warm peach around sky
  [0.4000, 0.3100, 0.2500], // golden hour warm haze
  [0.2900, 0.4700, 0.7500], // morning marine haze
  [0.3000, 0.4900, 0.7800], // clear marine day haze
];

// Warm glow toward solar azimuth (clean amber/gold, no pink cast)
const WARM = [
  [0.40, 0.07, 0.02],
  [0.60, 0.11, 0.03],
  [0.86, 0.20, 0.045],
  [1.00, 0.34, 0.07],
  [1.00, 0.50, 0.14],
  [1.00, 0.66, 0.26],
  [1.00, 0.80, 0.48],
  [1.00, 0.92, 0.72],
];

// Weight of solar warm azimuth glow at horizon (twilight afterglow fades fast
// once the disc is below the horizon; only upper-atmosphere scattering remains)
const WARM_W = [0.0, 0.015, 0.09, 0.42, 0.80, 0.58, 0.18, 0.02];

function smoothstepJS(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function rampJS(stops, t) {
  // Exact non-overlapping smoothstep interpolation between adjacent knots
  let r = stops[stops.length - 1][0];
  let g = stops[stops.length - 1][1];
  let b = stops[stops.length - 1][2];
  for (let i = stops.length - 2; i >= 0; i--) {
    const w = 1 - smoothstepJS(KNOTS[i], KNOTS[i + 1], t);
    const s = stops[i];
    r = r + (s[0] - r) * w;
    g = g + (s[1] - g) * w;
    b = b + (s[2] - b) * w;
  }
  return [r, g, b];
}

export function skyMoonVisJS(sunH, moonY) {
  return smoothstepJS(0.0, 0.10, moonY) * (1 - smoothstepJS(-0.06, 0.14, sunH));
}

export function skySunVisJS(sunH) {
  return smoothstepJS(-0.05, 0.015, sunH);
}

// JS palette mirror for lights, fog and audio
export function skyPaletteJS(sunH) {
  const zenith = rampJS(ZENITH, sunH);
  const horizon = rampJS(HORIZON, sunH);
  const warm = rampJS(WARM, sunH);
  const warmW = (() => {
    const arr = WARM_W.map((v) => [v, v, v]);
    return rampJS(arr, sunH)[0];
  })();
  return { zenith, horizon, warm, warmW };
}

function glslRamp(name, stops, isScalar = false) {
  const fmt = (v) => (isScalar ? `${v.toFixed(4)}` : `vec3(${v.map((x) => x.toFixed(4)).join(',')})`);
  const last = fmt(stops[stops.length - 1]);
  const lines = [`vec3 ${name}(float h) {`, `  vec3 c = ${last};`];
  if (isScalar) {
    lines[0] = `float ${name}(float h) {`;
    lines[1] = `  float c = ${last};`;
  }
  for (let i = stops.length - 2; i >= 0; i--) {
    lines.push(`  c = mix(c, ${fmt(stops[i])}, 1.0 - smoothstep(${KNOTS[i].toFixed(4)}, ${KNOTS[i + 1].toFixed(4)}, h));`);
  }
  lines.push('  return c;');
  lines.push('}');
  return lines.join('\n');
}

export const SKY_GLSL = /* glsl */ `
uniform sampler2D uMoonTex;
uniform float uMoonTexReady;

float skyHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float skyNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = skyHash(i), b = skyHash(i + vec2(1.0, 0.0));
  float c = skyHash(i + vec2(0.0, 1.0)), d = skyHash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float skyFbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) {
    v += a * skyNoise(p);
    p = p * 2.04 + vec2(17.1, 9.2);
    a *= 0.5;
  }
  return v;
}
float skyCloudFbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * skyNoise(p);
    p = p * 2.03 + vec2(11.7, 5.3);
    a *= 0.5;
  }
  return v;
}
float skyCloudFbm3(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * skyNoise(p);
    p = p * 2.03 + vec2(11.7, 5.3);
    a *= 0.5;
  }
  return v;
}
// Soft, airy cloud veil: broad anisotropic wisps with feathered edges,
// no hard billows or sharp cutouts.
float skyCloudVeil(vec2 p) {
  float a = skyCloudFbm(p);
  float b = skyCloudFbm3(vec2(p.x * 0.45 + p.y * 0.14, p.y * 1.65));
  return a * 0.62 + b * 0.38;
}

// Phase weights kept for simple lighting modulation (smooth, overlapping-free via palette)
vec4 skyPhases(float sunH) {
  float day = smoothstep(0.06, 0.32, sunH);
  float golden = smoothstep(-0.03, 0.04, sunH) * (1.0 - smoothstep(0.07, 0.28, sunH));
  float twi = smoothstep(-0.20, -0.06, sunH) * (1.0 - smoothstep(-0.03, 0.04, sunH));
  float night = 1.0 - smoothstep(-0.19, -0.035, sunH);
  return vec4(day, golden, twi, night);
}

${glslRamp('skyZenithRamp', ZENITH)}
${glslRamp('skyHorizonRamp', HORIZON)}
${glslRamp('skyWarmRamp', WARM)}
${glslRamp('skyWarmWRamp', WARM_W, true)}

float skyMoonVis(float sunH, float moonY) {
  return smoothstep(0.0, 0.10, moonY) * (1.0 - smoothstep(-0.06, 0.14, sunH));
}

vec3 skyHorizonBase(vec3 dir, vec3 sunDir, vec3 moonDir, float time) {
  vec3 d = normalize(vec3(dir.x, 0.0, dir.z) + vec3(1e-6, 0.0, 0.0));
  float sunH = sunDir.y;
  vec3 base = skyHorizonRamp(sunH);

  vec3 sunHDir = normalize(vec3(sunDir.x, 0.0, sunDir.z) + vec3(1e-6, 0.0, 0.0));
  float sunAz = max(dot(d, sunHDir), 0.0);

  // Morning air is cleaner and cooler than evening haze at the same solar
  // altitude; dusk keeps the full warm glow (uDusk = 1).
  float duskK = mix(0.78, 1.0, clamp(uDusk, 0.0, 1.0));
  float ww = skyWarmWRamp(sunH) * (0.90 * pow(sunAz, 5.0) + 0.10 * pow(sunAz, 1.6)) * duskK;
  vec3 col = mix(base, skyWarmRamp(sunH), clamp(ww, 0.0, 1.0));

  vec3 moonHDir = normalize(vec3(moonDir.x, 0.0, moonDir.z) + vec3(1e-6, 0.0, 0.0));
  float moonAz = max(dot(d, moonHDir), 0.0);
  float mVis = skyMoonVis(sunH, moonDir.y);
  col += vec3(0.0025, 0.0045, 0.010) * pow(moonAz, 3.0) * mVis;
  return col;
}

// Continuous atmosphere (gradient + haze + tight solar/lunar aureole + Venus belt).
// C0-continuous in dir everywhere (including across dir.y = 0), so ocean fog along
// the view ray and sky dome pixels right above the far rim are identical.
vec3 skyAtmosphere(vec3 dir, vec3 sunDir, vec3 moonDir, float time) {
  vec3 dIn = normalize(dir);
  float up = max(dIn.y, 0.0);
  vec3 d = normalize(vec3(dIn.x, up, dIn.z) + vec3(0.0, 1e-6, 0.0));
  float sunH = sunDir.y;

  vec3 h = skyHorizonBase(d, sunDir, moonDir, time);
  vec3 zenith = skyZenithRamp(sunH);
  float duskK = mix(0.78, 1.0, clamp(uDusk, 0.0, 1.0));

  // Keep horizon haze and warm glow confined to the lower sky; higher up it is clean blue.
  float hFactor = pow(1.0 - clamp(up, 0.0, 1.0), 7.5);
  vec3 col = mix(zenith, h, hFactor);
  col = mix(col, h, exp(-up * 32.0) * 0.18);

  // Belt of Venus: faint warm band over the anti-solar horizon during civil twilight
  vec3 sunHDir = normalize(vec3(sunDir.x, 0.0, sunDir.z) + vec3(1e-6, 0.0, 0.0));
  float antiAz = max(dot(d, -sunHDir), 0.0);
  float venusAmt = smoothstep(-0.22, -0.10, sunH) * (1.0 - smoothstep(-0.035, 0.05, sunH));
  float belt = exp(-pow((up - 0.065) / 0.075, 2.0)) * pow(antiAz, 2.0) * venusAmt;
  col = mix(col, vec3(0.16, 0.095, 0.075), belt * 0.32);

  // Solar aureole: angular distance to the TRUE (unclamped) ray direction, so the
  // corona follows the sun down behind the sea instead of sticking to y = 0.
  // Near the horizon its tight core is warm amber and extinguishes as the solar
  // disc sets, leaving the bright disc cleanly separated above the sea line.
  float sunDot = max(dot(dIn, sunDir), 0.0);
  float sunVis = smoothstep(-0.06, 0.02, sunH);
  float lowSun = 1.0 - smoothstep(0.02, 0.28, sunH);
  col += vec3(0.55, 0.18, 0.035) * pow(sunDot, 40.0) * (0.05 + 0.08 * lowSun) * sunVis * duskK;
  // Broad warm sky glow toward the sun (replaces the wide golden spread that
  // a large bloated solar disc used to feed into bloom, with a physical disc).
  col += mix(vec3(1.0, 0.38, 0.10), vec3(1.0, 0.82, 0.55), smoothstep(0.04, 0.32, sunH))
       * pow(sunDot, 18.0) * 0.095 * sunVis * duskK;
  col += mix(vec3(1.0, 0.26, 0.04), vec3(1.0, 0.78, 0.46), smoothstep(0.04, 0.32, sunH)) * pow(sunDot, 420.0) * 0.62 * sunVis * duskK;
  col += mix(vec3(1.0, 0.36, 0.08), vec3(1.0, 0.88, 0.66), smoothstep(0.04, 0.32, sunH)) * pow(sunDot, 7000.0) * 1.4 * sunVis * duskK;

  // Lunar halo — strictly synced with moon visibility (fades at dawn, strengthens in dark)
  float moonVis = skyMoonVis(sunH, moonDir.y);
  if (moonVis > 0.004) {
    float moonDot = max(dot(dIn, moonDir), 0.0);
    float phaseIllum = clamp(0.5 - 0.5 * dot(normalize(sunDir), normalize(moonDir)), 0.0, 1.0);
    float haloK = moonVis * (0.35 + 0.65 * phaseIllum);
    col += vec3(0.0025, 0.0045, 0.0095) * pow(moonDot, 150.0) * haloK;
    col += vec3(0.014, 0.021, 0.036) * pow(moonDot, 420.0) * haloK;
    col += vec3(0.024, 0.035, 0.060) * pow(moonDot, 1100.0) * haloK;
  }
  return col;
}

// Spherical point stars: cube-face cell lookup + exact 3D angular distance on sphere.
// px (pixel footprint from fwidth) is computed in uniform control flow by caller.
vec3 skyStars(vec3 d, float sunH, float time, float px) {
  float dark = 1.0 - smoothstep(-0.18, -0.035, sunH);
  if (dark <= 0.002 || d.y <= 0.015) return vec3(0.0);

  vec3 ad = abs(d);
  vec2 uv;
  vec3 axisU, axisV, axisN;
  if (ad.x >= ad.y && ad.x >= ad.z) {
    float sx = d.x >= 0.0 ? 1.0 : -1.0;
    axisN = vec3(sx, 0.0, 0.0); axisU = vec3(0.0, 0.0, 1.0); axisV = vec3(0.0, 1.0, 0.0);
    uv = vec2(d.z, d.y) / ad.x;
  } else if (ad.y >= ad.z) {
    float sy = d.y >= 0.0 ? 1.0 : -1.0;
    axisN = vec3(0.0, sy, 0.0); axisU = vec3(1.0, 0.0, 0.0); axisV = vec3(0.0, 0.0, 1.0);
    uv = vec2(d.x, d.z) / ad.y;
  } else {
    float sz = d.z >= 0.0 ? 1.0 : -1.0;
    axisN = vec3(0.0, 0.0, sz); axisU = vec3(1.0, 0.0, 0.0); axisV = vec3(0.0, 1.0, 0.0);
    uv = vec2(d.x, d.y) / ad.z;
  }

  // Faint Milky Way band: soft textured glow + denser star field along the
  // galactic plane, with dark dust rifts. Kept dim so the night stays dark.
  vec3 galN = normalize(vec3(0.70, 0.35, 0.62));
  float galLat = abs(dot(d, galN));
  float band = exp(-pow(galLat / 0.24, 2.0));
  vec3 galU = normalize(cross(galN, vec3(0.0, 1.0, 0.0)));
  vec3 galV = cross(galN, galU);
  vec2 gp = vec2(dot(d, galU), dot(d, galV));
  float mwTex = skyFbm(gp * 3.2 + vec2(2.1, 5.7));
  float rift = smoothstep(0.36, 0.62, skyFbm(gp * 6.4 + vec2(9.3, 1.4)));
  float mw = band * (0.35 + 0.65 * mwTex) * (1.0 - 0.55 * rift);
  vec3 milkyWay = vec3(0.0018, 0.0020, 0.0025) * mw * dark * smoothstep(0.02, 0.14, d.y);

  const float CELLS = 42.0; // cells per face half-width -> ~42k cells on full sphere
  vec2 p = uv * CELLS + vec2(11.3, 7.7);
  vec2 cell = floor(p);
  float h0 = skyHash(cell + axisN.xy * 13.1 + axisN.z * 29.7);
  float occ = 0.055 + 0.065 * band; // naked-eye density, richer in the Milky Way
  if (h0 > occ) return milkyWay;

  float r1 = skyHash(cell + 17.3 + axisN.z * 5.1);
  float r2 = skyHash(cell + 41.9 + axisN.y * 3.7);
  float r3 = skyHash(cell + 73.1 + axisN.x * 2.3);

  // Star center kept well inside its cell -> never clipped at cell or cube-face edges
  vec2 jitter = (vec2(r1, r2) - 0.5) * 0.52;
  vec2 starUV = (cell - vec2(11.3, 7.7) + 0.5 + jitter) / CELLS;
  vec3 starDir = normalize(axisN + axisU * starUV.x + axisV * starUV.y);
  float ang = length(d - starDir);
  float rPix = ang / px;

  // Steep power-law luminosity function: many faint pinpoints, few bright stars.
  // Peak stays below bloom threshold -> crisp points, no blobby halos.
  float lum = 0.002 + 0.78 * pow(r3, 14.0);
  float sig = mix(0.48, 0.90, pow(r3, 6.0));
  float core = exp(-rPix * rPix / (2.0 * sig * sig));
  // Faint Airy-like halo only around the rare brightest stars
  core += smoothstep(0.88, 0.99, r3) * 0.030 * exp(-rPix * rPix * 0.06);

  // Irregular scintillation: calm at zenith, noticeably stronger near horizon
  float scint = 0.02 + 0.28 * (1.0 - smoothstep(0.03, 0.40, d.y));
  float sc = sin(time * (2.1 + 3.7 * r1) + r2 * 62.8)
           + 0.45 * sin(time * (5.3 + 6.1 * r2) + r3 * 41.3);
  float tw = clamp(1.0 + scint * sc * 0.6, 0.55, 1.45);

  // Spectral classes: blue-white -> white -> warm yellow -> orange-red
  float sp = fract(r1 * 7.31 + r2 * 3.17);
  vec3 tint = mix(vec3(0.70, 0.80, 1.00), vec3(0.92, 0.95, 1.00), smoothstep(0.0, 0.25, sp));
  tint = mix(tint, vec3(1.00, 0.98, 0.92), smoothstep(0.25, 0.65, sp));
  tint = mix(tint, vec3(1.00, 0.80, 0.60), smoothstep(0.65, 1.00, sp));

  // Airmass extinction and reddening toward the sea horizon
  float airmass = 1.0 / max(d.y + 0.05, 0.05);
  float extinct = exp(-0.20 * (airmass - 1.0)) * smoothstep(0.008, 0.06, d.y);
  tint = mix(tint, tint * vec3(1.0, 0.75, 0.55), (1.0 - smoothstep(0.03, 0.25, d.y)) * 0.7);

  return milkyWay + tint * core * (lum * tw * dark * extinct);
}

vec3 skyColor(vec3 dir, vec3 sunDir, vec3 moonDir, float time, bool withBodies) {
  vec3 d = normalize(dir);
  float up = max(d.y, 0.0);
  float sunH = sunDir.y;
  float night = 1.0 - smoothstep(-0.18, -0.04, sunH);

  vec3 col = skyAtmosphere(d, sunDir, moonDir, time);
  float px = max(length(fwidth(d)), 0.0005); // uniform control flow derivative

  // Celestial bodies are occluded physically by the ocean surface at the horizon
  // (sky renders after opaque ocean with depth = far plane).
  // Bright HDR solar disc (~3 deg) with an analytic 1-pixel edge; the soft
  // photographic glow around it comes from the bloom pass, whose strength is
  // controlled live by the "Эмиссивный блум" slider.
  if (withBodies) {
    const float SUN_R = 0.0260;
    float squash = mix(1.0, 0.90, exp(-max(sunH, 0.0) * 30.0));
    vec3 sRight = normalize(cross(vec3(0.0, 1.0, 0.0), sunDir) + vec3(1e-5, 0.0, 0.0));
    vec3 sUp = cross(sunDir, sRight);
    float rAng = length(vec2(dot(d, sRight), dot(d, sUp) / squash));
    float disk = 1.0 - smoothstep(SUN_R - px * 0.75, SUN_R + px * 0.75, rAng);
    float discVis = smoothstep(-0.045, -0.005, sunH);
    // Warm golden sun disc: orange at the sea line -> bright golden-white aloft.
    vec3 sunCore = mix(vec3(10.0, 2.5, 0.60), vec3(16.0, 13.5, 9.5), smoothstep(0.015, 0.30, sunH));
    col = mix(col, sunCore, disk * discVis);
  }

  // Moon disc with physical phase (outward surface normal is p.x*mu + p.y*mv - nz*moonDir)
  float moonVis = skyMoonVis(sunH, moonDir.y);
  if (withBodies && moonVis > 0.003) {
    const float MOON_R = 0.0260;
    vec3 mu = normalize(cross(moonDir, vec3(0.0, 1.0, 0.0)) + vec3(0.01, 0.0, 0.0));
    vec3 mv = cross(mu, moonDir);
    vec2 mp = vec2(dot(d, mu), dot(d, mv));
    float mr = length(mp);
    float mdisk = 1.0 - smoothstep(MOON_R - px * 0.75, MOON_R + px * 0.75, mr);
    if (mdisk > 0.001) {
      vec2 p = mp / MOON_R;
      float r2 = min(dot(p, p), 1.0);
      float nz = sqrt(max(0.0, 1.0 - r2));
      vec3 lightLocal = vec3(dot(sunDir, mu), dot(sunDir, mv), -dot(sunDir, moonDir));
      float lambert = dot(vec3(p, nz), lightLocal);
      // Physical phase terminator with mild regolith limb darkening + faint earthshine
      float lit = smoothstep(-0.045, 0.075, lambert) * (0.88 + 0.12 * sqrt(max(lambert, 0.0)));
      // Real photographic lunar albedo: maria, highlands, craters and ejecta rays
      vec3 texSurf = texture2D(uMoonTex, clamp(p * 0.5 + 0.5, 0.0, 1.0)).rgb * 5.8;
      // Procedural surface only as a fallback until the texture finishes loading
      float maria = skyFbm(p * 1.9 + vec2(4.2, 1.7)) * 0.75
                  + skyFbm(p * 4.2 - vec2(2.3, 5.8)) * 0.25;
      float basin = smoothstep(0.34, 0.44, maria);
      vec3 procSurf = mix(vec3(1.42, 1.40, 1.37), vec3(0.34, 0.36, 0.40), basin);
      vec3 surf = mix(procSurf, texSurf, uMoonTexReady);
      // Low moon turns warmer/creamier through thick atmosphere
      vec3 lowTint = mix(vec3(1.0, 0.88, 0.74), vec3(1.0), smoothstep(0.06, 0.32, moonDir.y));
      vec3 moonCol = surf * lowTint * (0.010 + 0.990 * lit) * mix(0.72, 1.0, smoothstep(0.02, 0.22, moonDir.y));
      col = mix(col, moonCol, mdisk * moonVis);
    }
  }

  // Airy, softly feathered clouds: two translucent veils of different scale
  // and drift, gently lit by the sky and sun. Both fade to zero at the horizon.
  float cloud = 0.0;
  float day = smoothstep(0.04, 0.30, sunH);
  float sunUp = smoothstep(-0.04, 0.12, sunH);
  vec3 horC = skyHorizonRamp(sunH);
  float sunDot = max(dot(d, sunDir), 0.0);
  float moonDot = max(dot(d, moonDir), 0.0);
  float cw = smoothstep(0.02, 0.28, up) * (1.0 - smoothstep(0.80, 1.0, up) * 0.30);

  if (cw > 0.002) {
    // High wispy veil (slow, slightly rotated drift)
    vec2 u1 = d.xz / (up + 0.26) * 0.34 + vec2(time * 0.0011, -time * 0.0005);
    float v1 = smoothstep(0.42, 0.62, skyCloudVeil(u1)) * cw;

    // Lower, broader airy veil
    vec2 u2 = d.xz / (up + 0.16) * 0.52 + vec2(time * 0.0020, time * 0.0008);
    float v2 = smoothstep(0.43, 0.64, skyCloudVeil(u2 + vec2(4.3, 2.1))) * cw;

    // Keep solar and lunar discs plus their immediate halos clear of cloud veil
    float bodyGap = 1.0 - smoothstep(0.990, 0.9995, max(sunDot, moonDot * night * moonVis));
    cloud = clamp(v1 * 0.30 + v2 * 0.70, 0.0, 1.0) * mix(0.10, 0.56, day) * bodyGap;

    vec3 veilCol = mix(horC * 0.85 + vec3(0.002, 0.003, 0.006),
                       mix(vec3(1.25, 0.98, 0.74), vec3(1.35, 1.35, 1.32), day), sunUp);
    // Gentle diffuse glow toward the sun, no hard rim
    veilCol += mix(vec3(0.25, 0.12, 0.05), vec3(0.10, 0.10, 0.10), day)
             * pow(sunDot, 3.0) * sunUp;
    veilCol += vec3(0.004, 0.006, 0.010) * night * moonVis * pow(moonDot, 6.0);

    if (withBodies) col = mix(col, veilCol, cloud);
  }

  // Stars (night/twilight only, occluded by clouds, fade out smoothly with dawn)
  if (withBodies) {
    col += skyStars(d, sunH, time, px) * (1.0 - cloud);
  }

  return col;
}
`;

// Analytic per-pixel ray reconstruction: view direction is computed from the
// inverse projection matrix and camera rotation in the fragment shader, never
// interpolated between sphere vertices. This makes the solar/lunar discs and
// their aureoles perfectly circular at any resolution or tessellation.
const VERT_ANALYTIC = /* glsl */ `
varying vec4 vClip;
void main() {
  vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vClip = clip;
  gl_Position = vec4(clip.xy, clip.w, clip.w);
}
`;

const FRAG_ANALYTIC = /* glsl */ `
precision highp float;
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform float uTime;
uniform float uDusk;
uniform mat4 uInvProj;
uniform mat3 uCamRot;
varying vec4 vClip;
${SKY_GLSL}
void main() {
  vec2 ndc = vClip.xy / vClip.w;
  vec4 view = uInvProj * vec4(ndc, 1.0, 1.0);
  vec3 d = normalize(uCamRot * normalize(view.xyz / view.w));
  gl_FragColor = vec4(skyColor(d, normalize(uSunDir), uMoonDir, uTime, true), 1.0);
}
`;

const VERT_ENV = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FRAG_ENV = /* glsl */ `
precision highp float;
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform float uTime;
uniform float uDusk;
varying vec3 vDir;
${SKY_GLSL}
void main() {
  vec3 d = normalize(vDir);
  gl_FragColor = vec4(skyColor(d, normalize(uSunDir), uMoonDir, uTime, true), 1.0);
}
`;

export function createSky() {
  const uniforms = {
    uSunDir: { value: new THREE.Vector3(-0.6, 0.15, 0.78).normalize() },
    uMoonDir: { value: new THREE.Vector3(0.5, 0.6, -0.6).normalize() },
    uTime: { value: 0 },
    uDusk: { value: 1.0 },
    uInvProj: { value: new THREE.Matrix4() },
    uCamRot: { value: new THREE.Matrix3() },
    uMoonTex: { value: new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1) },
    uMoonTexReady: { value: 0.0 },
  };
  uniforms.uMoonTex.value.needsUpdate = true;
  new THREE.TextureLoader().load('./assets/moon.jpg', (tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = 4;
    uniforms.uMoonTex.value = tex;
    uniforms.uMoonTexReady.value = 1.0;
  });

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERT_ANALYTIC,
    fragmentShader: FRAG_ANALYTIC,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    fog: false,
    toneMapped: false,
  });

  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 24), material);
  mesh.frustumCulled = false;
  // Draw sky AFTER opaque ocean/birds: gl_Position.z == w (far plane) so early-Z
  // rejects sky fragments hidden behind sea, saving half the atmosphere cost.
  mesh.renderOrder = 10;

  const envScene = new THREE.Scene();
  const envMaterial = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERT_ENV,
    fragmentShader: FRAG_ENV,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
    toneMapped: false,
  });
  const envMesh = new THREE.Mesh(new THREE.SphereGeometry(50, 32, 24), envMaterial);
  envScene.add(envMesh);

  const camRot = new THREE.Matrix3();

  let pmrem = null;
  let envTarget = null;

  return {
    mesh,
    uniforms,
    updateCamera(camera) {
      uniforms.uInvProj.value.copy(camera.projectionMatrixInverse);
      camRot.setFromMatrix4(camera.matrixWorld);
      uniforms.uCamRot.value.copy(camRot);
    },
    updateEnvironment(renderer) {
      if (!pmrem) pmrem = new THREE.PMREMGenerator(renderer);
      const prev = envTarget;
      envTarget = pmrem.fromScene(envScene, 0.035);
      if (prev) prev.dispose();
      return envTarget.texture;
    },
    setSunDir(dir) {
      uniforms.uSunDir.value.copy(dir).normalize();
    },
    setMoonDir(dir) {
      uniforms.uMoonDir.value.copy(dir).normalize();
    },
    setTime(t) {
      uniforms.uTime.value = t;
    },
    setDusk(v) {
      uniforms.uDusk.value = v;
    },
  };
}
