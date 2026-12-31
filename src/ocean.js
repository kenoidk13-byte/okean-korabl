import * as THREE from 'three';
import { SKY_GLSL } from './sky.js';

// Single source of truth for Gerstner waves: shared by GLSL and CPU buoyancy.
// 12 components from long ocean swell (68 m) down to wind chop (1.25 m).
const WAVES = [
  { angle: 0.35, wavelength: 68.0, amplitude: 0.76, steepness: 0.34, speed: 0.92 },
  { angle: -0.62, wavelength: 41.0, amplitude: 0.50, steepness: 0.32, speed: 1.04 },
  { angle: 1.18, wavelength: 25.0, amplitude: 0.30, steepness: 0.30, speed: 1.10 },
  { angle: -1.42, wavelength: 16.5, amplitude: 0.18, steepness: 0.28, speed: 1.16 },
  { angle: 2.35, wavelength: 11.2, amplitude: 0.11, steepness: 0.25, speed: 1.22 },
  { angle: -2.75, wavelength: 8.1, amplitude: 0.072, steepness: 0.22, speed: 1.26 },
  { angle: 0.82, wavelength: 5.9, amplitude: 0.045, steepness: 0.20, speed: 1.30 },
  { angle: -0.25, wavelength: 4.3, amplitude: 0.030, steepness: 0.18, speed: 1.34 },
  { angle: 1.95, wavelength: 3.2, amplitude: 0.020, steepness: 0.16, speed: 1.38 },
  { angle: -1.95, wavelength: 2.4, amplitude: 0.013, steepness: 0.14, speed: 1.42 },
  { angle: 0.15, wavelength: 1.75, amplitude: 0.0085, steepness: 0.12, speed: 1.46 },
  { angle: 2.85, wavelength: 1.25, amplitude: 0.0055, steepness: 0.10, speed: 1.50 },
];

const G = 9.81;

function waveParams(w) {
  const k = (Math.PI * 2) / w.wavelength;
  const c = Math.sqrt(G / k) * w.speed;
  const dx = Math.cos(w.angle);
  const dz = Math.sin(w.angle);
  return { k, c, dx, dz, a: w.amplitude, q: (w.steepness * 1.55) / (k * w.amplitude * WAVES.length) };
}

const PARAMS = WAVES.map(waveParams);

// Accurate Gerstner surface sampling with horizontal-displacement inversion.
export function sampleOcean(x, z, time, scale = 1) {
  let px = x, pz = z;
  for (let iter = 0; iter < 3; iter++) {
    let ox = 0, oz = 0;
    for (let i = 0; i < PARAMS.length; i++) {
      const w = PARAMS[i];
      const f = w.k * (w.dx * px + w.dz * pz - w.c * time);
      ox += w.q * w.a * scale * w.dx * Math.cos(f);
      oz += w.q * w.a * scale * w.dz * Math.cos(f);
    }
    px = x - ox;
    pz = z - oz;
  }
  let y = 0;
  let tx = 1, ty = 0, tz = 0;
  let bx = 0, by = 0, bz = 1;
  for (let i = 0; i < PARAMS.length; i++) {
    const w = PARAMS[i];
    const a = w.a * scale;
    const qa = w.q * a;
    const f = w.k * (w.dx * px + w.dz * pz - w.c * time);
    const s = Math.sin(f), c = Math.cos(f);
    y += a * s;
    tx += -qa * w.k * w.dx * w.dx * s;
    ty += a * w.k * w.dx * c;
    tz += -qa * w.k * w.dx * w.dz * s;
    bx += -qa * w.k * w.dx * w.dz * s;
    by += a * w.k * w.dz * c;
    bz += -qa * w.k * w.dz * w.dz * s;
  }
  const nx = by * tz - bz * ty;
  const ny = bz * tx - bx * tz;
  const nz = bx * ty - by * tx;
  const inv = 1 / Math.hypot(nx, ny, nz);
  return {
    height: y,
    normal: new THREE.Vector3(nx * inv, ny * inv, nz * inv),
  };
}

const WAVE_GLSL = PARAMS.map((w) => `
  addWave(vec2(${w.dx.toFixed(6)}, ${w.dz.toFixed(6)}), ${w.k.toFixed(6)}, ${w.a.toFixed(6)}, ${w.q.toFixed(6)}, ${w.c.toFixed(6)}, aCell, pxPerMeter, elev);
`).join('');

// Fragment-side twin of WAVE_GLSL: evaluates the same Gerstner spectrum with a
// smooth analytic pixel footprint instead of the grid's interpolated vNormal.
// On the graded mesh vNormal inherits triangle/quad aliasing, which reflects the
// tight solar aureole as square, pixel-aligned ripple on the sunlit water.
const MACRO_GLSL = PARAMS.map((w) => `
  addMacroWave(p, vec2(${w.dx.toFixed(6)}, ${w.dz.toFixed(6)}), ${w.k.toFixed(6)}, ${w.a.toFixed(6)}, ${w.q.toFixed(6)}, ${w.c.toFixed(6)}, fp, cell, t, tangent, binormal);
`).join('');

// Static non-uniform grid centered on the camera focus: ~0.20 m cells in the foreground,
// smoothly expanding to a 24 km rim so its depression from camera height is < 1 px
// and the sea meets the true astronomical horizon with no gap for the sun to leak through.
function createGradedGrid(halfSize = 24000, segments = 512, centerStep = 0.20, power = 5.0) {
  const aLin = centerStep * (segments / 2);
  const bPow = halfSize - aLin;
  const n = segments + 1;
  const pos = new Float32Array(n * n * 3);
  const cellAttr = new Float32Array(n * n);
  const axis = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const u = (i / segments) * 2 - 1;
    const s = Math.sign(u), a = Math.abs(u);
    axis[i] = s * (aLin * a + bPow * Math.pow(a, power));
  }
  for (let i = 0; i < n; i++) {
    const x = axis[i];
    const dx = Math.max(
      Math.abs(axis[Math.min(n - 1, i + 1)] - x),
      Math.abs(x - axis[Math.max(0, i - 1)])
    ) * 0.5 + 1e-4;
    for (let j = 0; j < n; j++) {
      const z = axis[j];
      const dz = Math.max(
        Math.abs(axis[Math.min(n - 1, j + 1)] - z),
        Math.abs(z - axis[Math.max(0, j - 1)])
      ) * 0.5 + 1e-4;
      const k = i * n + j;
      pos[k * 3] = x; pos[k * 3 + 1] = 0; pos[k * 3 + 2] = z;
      cellAttr[k] = Math.max(dx, dz);
    }
  }
  const idx = new Uint32Array(segments * segments * 6);
  let o = 0;
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < segments; j++) {
      const a = i * n + j, b = (i + 1) * n + j, c = a + 1, d = b + 1;
      idx[o++] = a; idx[o++] = c; idx[o++] = b;
      idx[o++] = b; idx[o++] = c; idx[o++] = d;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aCell', new THREE.BufferAttribute(cellAttr, 1));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

const VERTEX = /* glsl */ `
precision highp float;
attribute float aCell;
uniform float uTime;
uniform float uWaveScale;
uniform vec2 uRes;
varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vCrest;
varying float vSteep;
varying float vCell;

vec3 disp;
vec3 tangent = vec3(1.0, 0.0, 0.0);
vec3 binormal = vec3(0.0, 0.0, 1.0);

void addWave(vec2 d, float k, float a0, float q0, float c, float cell,
             float pxPerMeter, float elev) {
  float lambda = 6.2831853 / k;
  // Nyquist-safe LOD from true grid cell size: fade waves the mesh cannot resolve
  float lod = clamp((lambda - cell * 4.5) / (lambda * 0.75), 0.0, 1.0);
  // Screen-space Nyquist at grazing angles: wave phase projected to pixels falls
  // below 1 px near the horizon, turning the square grid into row moire / teeth.
  float phaseFoot = abs(d.x) + abs(d.y) / max(elev, 0.004);
  lod *= smoothstep(2.5, 7.0, lambda * pxPerMeter / phaseFoot);
  float a = a0 * uWaveScale * lod;
  float q = q0;
  float f = k * (dot(d, disp.xz) - c * uTime);
  float s = sin(f), co = cos(f);
  disp.x += q * a * d.x * co;
  disp.z += q * a * d.y * co;
  disp.y += a * s;
  tangent += vec3(-q * a * k * d.x * d.x * s, a * k * d.x * co, -q * a * k * d.x * d.y * s);
  binormal += vec3(-q * a * k * d.x * d.y * s, a * k * d.y * co, -q * a * k * d.y * d.y * s);
}

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  disp = wp.xyz;
  float dist = max(length(cameraPosition - wp.xyz), 1.0);
  float elev = max((cameraPosition.y - wp.y) / dist, 0.004);
  float pxPerMeter = 0.5 * uRes.y * projectionMatrix[1][1] / dist;
  ${WAVE_GLSL}
  vCell = aCell;
  vWorldPos = disp;
  vNormal = normalize(cross(binormal, tangent));
  vCrest = disp.y;
  // Gerstner Jacobian compression: positive where crests pinch together
  float jac = tangent.x * binormal.z - tangent.z * binormal.x;
  vSteep = clamp((1.0 - jac) * 1.35, 0.0, 2.0);
  gl_Position = projectionMatrix * viewMatrix * vec4(disp, 1.0);
}
`;

const FRAGMENT = /* glsl */ `
precision highp float;
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uMoonDir;
uniform float uDayFactor;
uniform float uMoonStrength;
uniform float uWaveScale;
uniform float uFogDensity;
uniform vec3 uFoamLight;
uniform float uFocal;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vCrest;
varying float vSteep;
varying float vCell;

${SKY_GLSL}

// Cellular bubble distance (F1) for lacy foam structure
float voronoi(vec2 p) {
  vec2 n = floor(p), f = fract(p);
  float md = 8.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = vec2(skyHash(n + g), skyHash(n + g + 19.7));
      vec2 r = g + o - f;
      md = min(md, dot(r, r));
    }
  }
  return sqrt(md);
}

float fbm3(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * skyNoise(p);
    p = p * 2.13 + vec2(11.7, 5.3);
    a *= 0.5;
  }
  return v / 0.875;
}

void addCapillary(inout vec2 g, vec2 p, float t, vec2 dir, float fr, float amp, float phase,
                  vec2 fp, float decay, float phMod, inout float varLost) {
  // Anisotropic footprint along the wavelet's phase direction: fade out any
  // capillary whose wavelength approaches the pixel footprint (Nyquist filter),
  // so sub-pixel ripples never alias into jagged "teeth" on the sun glitter road.
  float foot = dot(abs(dir), fp);
  float w = smoothstep(1.25, 0.35, fr * foot) * exp(-decay);
  varLost += 0.5 * amp * amp * (1.0 - w * w);
  if (w <= 0.002) return;
  float ph = dot(p, dir) * fr + t * sqrt(9.81 * fr) + phase + phMod;
  g += dir * cos(ph) * amp * w;
}

// Multi-scale capillary normal perturbation with footprint AA and phase decorrelation
vec3 rippleNormal(vec2 p, float t, float camDist, vec2 fp, float fw, out float varLost) {
  vec2 g = vec2(0.0);
  varLost = 0.0;
  float phMod = (skyNoise(p * 0.21) - 0.5) * 5.2; // breaks sine-grating periodicity (1 lookup for all wavelets)

  addCapillary(g, p, t, vec2(0.94, 0.34), 1.9, 0.016, 0.0, fp, camDist * 0.0012, phMod, varLost);
  addCapillary(g, p, t, vec2(0.42, -0.91), 2.8, 0.014, 1.7, fp, camDist * 0.0018, phMod * 1.3, varLost);
  addCapillary(g, p, t, vec2(-0.31, 0.95), 4.1, 0.013, 3.1, fp, camDist * 0.0028, phMod * 0.8, varLost);
  addCapillary(g, p, t, vec2(-0.91, -0.41), 5.7, 0.013, 0.6, fp, camDist * 0.0045, phMod * 1.6, varLost);
  addCapillary(g, p, t, vec2(0.72, 0.69), 8.3, 0.013, 2.4, fp, camDist * 0.008, phMod * 1.1, varLost);
  addCapillary(g, p, t, vec2(-0.68, 0.73), 11.6, 0.013, 4.2, fp, camDist * 0.014, phMod * 2.0, varLost);
  addCapillary(g, p, t, vec2(0.99, -0.12), 16.2, 0.014, 5.5, fp, camDist * 0.022, phMod * 1.4, varLost);
  addCapillary(g, p, t, vec2(-0.12, -0.99), 22.5, 0.014, 1.2, fp, camDist * 0.035, phMod * 2.4, varLost);
  // Extra near-field micro-wavelets (2-5 px scale in foreground)
  addCapillary(g, p, t, vec2(0.58, -0.81), 30.0, 0.013, 3.8, fp, camDist * 0.055, phMod * 3.1, varLost);
  addCapillary(g, p, t, vec2(-0.77, -0.64), 41.0, 0.012, 2.9, fp, camDist * 0.085, phMod * 1.9, varLost);

  // Lattice-free flowing chop: rotated, footprint-filtered wavelets. No value-noise
  // grid or finite-difference step remains anywhere in the normal, so no square or
  // pixel-aligned ripple can appear on screen.
  float chopVar = 0.0;
  addCapillary(g, p + vec2(t * 0.45, -t * 0.28), 0.0, vec2(0.81, 0.59), 0.85, 0.030, 0.4, fp, camDist * 0.0006, phMod, chopVar);
  addCapillary(g, p + vec2(-t * 0.32, t * 0.51), 0.0, vec2(-0.53, 0.85), 1.45, 0.024, 2.1, fp, camDist * 0.0011, phMod * 1.4, chopVar);
  addCapillary(g, p + vec2(t * 0.22, t * 0.37), 0.0, vec2(0.29, -0.96), 2.35, 0.018, 4.3, fp, camDist * 0.0018, phMod * 0.9, chopVar);
  addCapillary(g, p + vec2(-t * 0.48, -t * 0.19), 0.0, vec2(-0.92, -0.39), 3.60, 0.014, 1.2, fp, camDist * 0.0026, phMod * 1.7, chopVar);

  return normalize(vec3(-g.x, 1.0, -g.y));
}

void addMacroWave(vec2 p, vec2 d, float k, float a0, float q, float c,
                  vec2 fp, float cell, float t, inout vec3 tangent, inout vec3 binormal) {
  float lambda = 6.2831853 / k;
  float foot = dot(abs(d), fp) + 1e-4;
  // Fade each component once the mesh cell or the screen footprint can no longer
  // resolve its wavelength (same grid criterion as addWave, plus screen Nyquist).
  float lodGrid = clamp((lambda - cell * 10.0) / (lambda * 0.75), 0.0, 1.0);
  float lodScreen = smoothstep(7.0, 26.0, lambda / foot);
  float a = a0 * uWaveScale * lodGrid * lodScreen;
  float f = k * (dot(d, p) - c * t);
  float s = sin(f), co = cos(f);
  tangent += vec3(-q * a * k * d.x * d.x * s, a * k * d.x * co, -q * a * k * d.x * d.y * s);
  binormal += vec3(-q * a * k * d.x * d.y * s, a * k * d.y * co, -q * a * k * d.y * d.y * s);
}

vec3 gerstnerNormal(vec2 p, float t, vec2 fp, float cell) {
  vec3 tangent = vec3(1.0, 0.0, 0.0);
  vec3 binormal = vec3(0.0, 0.0, 1.0);
  ${MACRO_GLSL}
  return normalize(cross(binormal, tangent));
}

float D_GGX(float NoH, float rough) {
  float a = rough * rough;
  float a2 = a * a;
  float d = NoH * NoH * (a2 - 1.0) + 1.0;
  return a2 / max(3.14159265 * d * d, 1e-5);
}

void main() {
  float camDist = length(cameraPosition - vWorldPos);
  float detailFade = exp(-camDist * 0.0045);
  // Smooth analytic pixel footprint on the water plane (no fwidth: on a graded
  // mesh fwidth is constant per triangle and produces blocky filtering seams).
  vec3 toFragA = vWorldPos - cameraPosition;
  float distF = max(length(toFragA), 1.0);
  float elevF = max(-toFragA.y / distF, 0.002);
  float pxPerM = distF / uFocal;
  vec2 fwd = normalize(toFragA.xz + vec2(1e-5, 0.0));
  vec2 rgt = vec2(-fwd.y, fwd.x);
  vec2 fp = abs(rgt) * pxPerM + abs(fwd) * min(pxPerM / elevF, pxPerM * 45.0) + 1e-4;
  float fw = max(fp.x, fp.y);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);
  vec3 M = normalize(uMoonDir);
  vec3 macroN = gerstnerNormal(vWorldPos.xz, uTime, fp, vCell);
  float varLost;
  vec3 microN = rippleNormal(vWorldPos.xz, uTime, camDist, fp, fw, varLost);
  float microStrength = mix(0.65, 1.22, detailFade);
  vec3 N = normalize(macroN + vec3(microN.x, 0.0, microN.z) * microStrength);

  float NoV = max(dot(N, V), 0.001);
  float NoL = max(dot(N, L), 0.0);

  // Schlick Fresnel with water F0 = 0.02 (full 0.98 grazing reflectance)
  float fres = 0.02 + 0.98 * pow(1.0 - NoV, 5.0);

  // Sky reflection (includes clouds, aureole and night stars)
  vec3 R = reflect(-V, N);
  R.y = max(R.y, 0.004);
  R = normalize(R);
  vec3 reflection = skyColor(R, L, M, uTime, false) * 0.92;
  // Low sun paints the horizon sky strongly amber; real sea water scatters and
  // absorbs part of that warm reflection, so desaturate only the sunlit far
  // reflection slightly (daytime and near water stay untouched).
  float reflLum = dot(reflection, vec3(0.2126, 0.7152, 0.0722));
  reflection = mix(reflection, reflLum * vec3(0.92, 0.99, 1.09),
                   0.45 * (1.0 - smoothstep(0.02, 0.32, L.y)) * smoothstep(60.0, 700.0, camDist));

  // Water body: absorption + subsurface scattering + caustics, scaled by daylight
  vec3 deepCol = vec3(0.0018, 0.015, 0.032);
  vec3 shallowCol = vec3(0.005, 0.075, 0.105);
  float slopeTilt = 1.0 - clamp(macroN.y, 0.0, 1.0);
  float heightT = smoothstep(-1.6, 1.6, vCrest) * 0.55 + slopeTilt * 2.2 + (1.0 - NoV) * 0.25;
  vec3 body = mix(deepCol, shallowCol, clamp(heightT, 0.0, 1.0));

  vec2 cuv = vWorldPos.xz * 0.9 + macroN.xz * 1.6;
  float ca1 = skyNoise(cuv + vec2(uTime * 0.32, -uTime * 0.21));
  float ca2 = skyNoise(cuv * 1.7 - vec2(uTime * 0.26, uTime * 0.35));
  float caustic = pow(clamp(1.0 - abs(ca1 - ca2) * 2.0, 0.0, 1.0), 3.0);
  float bodyDay = clamp(uDayFactor + 0.25 * exp(-uSunDir.y * uSunDir.y * 60.0), 0.0, 1.0);
  body *= (0.82 + caustic * 0.45) * bodyDay;

  // Ambient skylight on wave faces + moonlit ambient
  body += vec3(0.012, 0.030, 0.045) * max(macroN.y, 0.0) * bodyDay * 0.9;
  body += vec3(0.0010, 0.0022, 0.0050) * max(macroN.y, 0.0) * uMoonStrength;

  // Backlit subsurface scattering through crests (daylight/sunset translucency)
  vec3 Hsss = normalize(L + N * 0.45);
  float sss = pow(max(dot(V, -Hsss), 0.0), 3.0) * smoothstep(-0.3, 1.5, vCrest);
  float thinness = smoothstep(0.15, 0.95, vSteep);
  body += vec3(0.08, 0.32, 0.26) * sss * (0.45 + 0.55 * clamp(L.y * 2.5, 0.0, 1.0)) * (0.6 + 0.8 * thinness) * bodyDay;

  vec3 col = mix(body, reflection, fres);

  // Specular anti-aliasing: slope variance of filtered-out capillary ripples
  // widens the glitter lobes instead of letting sub-pixel normals produce
  // single-pixel bright "teeth" along wave crests.
  float lostVar = varLost * microStrength * microStrength;
  float specAA = clamp(sqrt(lostVar) * 60.0 + fw * 4.0, 0.0, 1.0);

  // Direct sun dual-lobe specular + sparkling sun glitter road on wave facets (HDR bounded)
  vec3 H = normalize(V + L);
  float NoH = max(dot(N, H), 0.0);
  float rough0 = mix(0.030, 0.075, clamp(vSteep * 0.5, 0.0, 1.0));
  float rough = sqrt(rough0 * rough0 + lostVar * 10.0);
  // Exponent/energy compensation: widening a specular lobe divides its integral
  // by ~exponent, so scale amplitude proportionally to keep total glitter energy
  // (and overall water brightness) identical to the unfiltered shader.
  float spExp = mix(520.0, 48.0, specAA);
  float srExp = mix(160.0, 20.0, specAA);
  float spec = min(D_GGX(NoH, rough) * 0.004, 12.0)
             + pow(NoH, spExp) * (2.2 * spExp / 520.0)
             + pow(NoH, mix(80.0, 28.0, specAA)) * (0.018 * mix(80.0, 28.0, specAA) / 80.0);
  col += uSunColor * spec * NoL * (0.15 + 0.85 * fres) * 1.4;

  float RdotL = max(dot(R, L), 0.0);
  float sunRoad = pow(RdotL, srExp) * (1.5 * srExp / 160.0)
                + pow(RdotL, mix(48.0, 20.0, specAA)) * (0.08 * mix(48.0, 20.0, specAA) / 48.0);
  col += uSunColor * sunRoad * smoothstep(-0.035, 0.06, L.y) * (0.35 + 0.65 * clamp(NoL * 3.0, 0.0, 1.0)) * 1.35;

  // Moonlight silver road on water at night (tight sparkling lobes, dark sea between glints)
  if (uMoonStrength > 0.005) {
    vec3 Hm = normalize(V + M);
    float mNoH = max(dot(N, Hm), 0.0);
    float msExp = mix(900.0, 160.0, specAA), ms2Exp = mix(260.0, 70.0, specAA);
    float mSpec = pow(mNoH, msExp) * (0.55 * msExp / 900.0)
                + pow(mNoH, ms2Exp) * (0.06 * ms2Exp / 260.0)
                + pow(mNoH, 70.0) * 0.003;
    float RdotM = max(dot(R, M), 0.0);
    float mrExp = mix(420.0, 90.0, specAA), mr2Exp = mix(140.0, 48.0, specAA);
    float moonRoad = pow(RdotM, mrExp) * (0.45 * mrExp / 420.0)
                   + pow(RdotM, mr2Exp) * (0.018 * mr2Exp / 140.0);
    col += vec3(0.55, 0.72, 1.0) * (mSpec + moonRoad) * uMoonStrength * 0.75;
  }

  // ---- Natural whitecap foam (no ship wake) ----
  float nFoam = fbm3(vWorldPos.xz * 0.38 + vec2(uTime * 0.16, -uTime * 0.11));
  float nDetail = skyNoise(vWorldPos.xz * 2.4 - vec2(uTime * 0.9, uTime * 0.5));
  float bubbleTex = nDetail;
  if (camDist < 120.0) {
    float nFine = skyNoise(vWorldPos.xz * 7.5 + vec2(-uTime * 1.7, uTime * 1.1));
    float bubbles = voronoi(vWorldPos.xz * 5.2 - vec2(uTime * 0.4, uTime * 0.25));
    bubbleTex = mix(nFine, smoothstep(0.05, 0.45, bubbles), exp(-camDist * 0.016) * 0.78);
  }

  float waveN = vCrest / max(uWaveScale, 0.001);
  float foamDrive = waveN * 0.22 + vSteep * 0.62 + nFoam * 0.45 - 0.36;
  float crestFoam = smoothstep(0.52, 0.92, foamDrive);
  crestFoam *= smoothstep(0.28, 0.70, nFoam * 0.50 + nDetail * 0.28 + bubbleTex * 0.22);
  // Dissipating foam lace trailing off crests (advected downwind)
  float lace = smoothstep(0.58, 0.88, nFoam * 0.65 + bubbleTex * 0.35) * smoothstep(0.08, 0.58, vSteep) * 0.30;
  float foam = clamp(crestFoam + lace, 0.0, 1.0);

  float foamShade = 0.72 + 0.28 * smoothstep(0.1, 0.5, bubbleTex);
  vec3 foamCol = uFoamLight * foamShade + reflection * 0.12;
  col = mix(col, foamCol, foam * 0.88);

  // Atmospheric perspective with a crisp, straight sea horizon: fog rises smoothly
  // with distance (no hard clamp -> no curved saturation ring), but asymptotes to
  // 0.86 of the sky haze rather than matching it bit-for-bit. That leaves ~14%
  // of the darker sea surface at the far rim, giving the sky/sea boundary a natural
  // physical contrast instead of washing the horizon line away.
  float fog = 1.0 - exp(-pow(camDist * uFogDensity, 2.0));
  vec3 toFrag = vWorldPos - cameraPosition;
  vec3 horizDir = normalize(vec3(toFrag.x, 0.0, toFrag.z) + vec3(1e-5, 0.0, 0.0));
  vec3 fogRaw = skyAtmosphere(horizDir, L, M, uTime) * 0.84;
  float fogLum = dot(fogRaw, vec3(0.2126, 0.7152, 0.0722));
  vec3 horizonFog = mix(fogRaw, fogLum * vec3(0.91, 0.98, 1.10),
                        0.25 * (1.0 - smoothstep(0.02, 0.32, L.y)));
  col = mix(col, horizonFog, fog);

  // Statistical relief of unresolved distant swell. Past ~700 m the projected
  // wavelength of even the longest wave falls below a pixel, so individual
  // geometry cannot be drawn without aliasing; real sea still shows band-limited
  // horizontal streaks and a broken glitter column. Anisotropic angular noise
  // (band-limited in elevation, world-stable in azimuth) supplies that relief
  // right up to the horizon without feeding steep normals into the reflection.
  vec3 rayD = normalize(vWorldPos - cameraPosition);
  float el = max(-rayD.y, 0.0);
  vec2 az = normalize(rayD.xz + vec2(1e-5, 0.0));
  // Fade statistical relief in gradually below the horizon: unresolved swell
  // belongs to the visible sea surface, not to the haze band at the skyline,
  // where a low-frequency dark lobe would read as a strange stripe.
  float farSea = smoothstep(250.0, 700.0, camDist) * smoothstep(0.0, 0.0012, el)
               * smoothstep(0.003, 0.055, el);
  float warp = (skyNoise(az * 4.5 + vec2(uTime * 0.01, 0.0)) - 0.5) * 0.0024
             + (skyNoise(az * 15.0 - vec2(uTime * 0.02, 0.0)) - 0.5) * 0.0008;
  float ew = el + warp - uTime * 0.00018;
  vec2 q0 = vec2(ew * 85.0, az.x * 3.0 + az.y * 2.3);
  vec2 q1 = vec2(ew * 185.0 + 7.3, az.x * 7.0 - az.y * 5.0);
  vec2 q2 = vec2(ew * 340.0 + 13.1, az.x * 14.0 + az.y * 11.0);
  float band = ((skyNoise(q0) - 0.5) * 0.50
             + (skyNoise(q1) - 0.5) * 0.32
             + (skyNoise(q2) - 0.5) * 0.18) * 2.0
             + 0.28 * sin(ew * 175.0 + skyNoise(az * 6.0) * 4.0);
  col *= 1.0 + farSea * 0.30 * band;

  // Distant glitter lanes: unresolved wave facets scatter light into broken
  // horizontal streaks that survive haze up to the sea horizon.
  float glintLane = pow(max(dot(az, normalize(uSunDir.xz + vec2(1e-5, 0.0))), 0.0), 110.0);
  float glintStreak = smoothstep(0.12, 0.75, band * 0.5 + 0.5);
  float glint = glintLane * (0.25 + 0.75 * glintStreak)
              * smoothstep(-0.03, 0.04, uSunDir.y) * smoothstep(0.0, 0.0010, el);
  col += uSunColor * glint * 0.32 * farSea;
  float mGlintLane = pow(max(dot(az, normalize(uMoonDir.xz + vec2(1e-5, 0.0))), 0.0), 150.0);
  col += vec3(0.55, 0.72, 1.0) * mGlintLane * (0.25 + 0.75 * glintStreak)
       * uMoonStrength * 0.10 * farSea;

  gl_FragColor = vec4(col, 1.0);
}
`;

export function createOcean({ sunDir, sunColor }) {
  const uniforms = {
    uTime: { value: 0 },
    uWaveScale: { value: 1.0 },
    uSunDir: { value: sunDir.clone() },
    uSunColor: { value: sunColor.clone() },
    uMoonDir: { value: new THREE.Vector3(0.4, 0.6, -0.6).normalize() },
    uDayFactor: { value: 1.0 },
    uMoonStrength: { value: 0.0 },
    uFogDensity: { value: 0.00215 },
    uFoamLight: { value: new THREE.Color(0.8, 0.85, 0.9) },
    uRes: { value: new THREE.Vector2(window.innerWidth, window.innerHeight) },
    uFocal: { value: 0.5 * window.innerHeight * 2.35585 },
  };

  const geometry = createGradedGrid(24000, 512, 0.20, 5.0);
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    side: THREE.FrontSide,
    toneMapped: false,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;

  return {
    mesh,
    uniforms,
    setTime(t) { uniforms.uTime.value = t; },
    setSize(w, h, focal) {
      uniforms.uRes.value.set(w, h);
      if (focal) uniforms.uFocal.value = focal;
    },
    setWaveScale(s) { uniforms.uWaveScale.value = s; },
    setSun(dir, color) {
      uniforms.uSunDir.value.copy(dir);
      uniforms.uSunColor.value.copy(color);
    },
    setLighting({ moonDir, dayFactor, moonStrength, foamLight }) {
      if (moonDir) uniforms.uMoonDir.value.copy(moonDir);
      if (dayFactor !== undefined) uniforms.uDayFactor.value = dayFactor;
      if (moonStrength !== undefined) uniforms.uMoonStrength.value = moonStrength;
      if (foamLight) uniforms.uFoamLight.value.copy(foamLight);
    },
    sample(x, z, t) { return sampleOcean(x, z, t, uniforms.uWaveScale.value); },
  };
}
