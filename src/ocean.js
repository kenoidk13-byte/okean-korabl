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
  addWave(vec2(${w.dx.toFixed(6)}, ${w.dz.toFixed(6)}), ${w.k.toFixed(6)}, ${w.a.toFixed(6)}, ${w.q.toFixed(6)}, ${w.c.toFixed(6)}, aCell);
`).join('');

// Static non-uniform grid centered on the camera focus: ~0.20 m cells in the foreground,
// smoothly expanding toward a 1850 m rim (well inside camera far plane) so fog saturates.
function createGradedGrid(halfSize = 1850, segments = 512, centerStep = 0.20, power = 5.0) {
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
  // Stretch ONLY the outermost boundary ring far out (all inner rings untouched):
  // the far water edge then sits at depression ~0.0002 rad, i.e. right on the true
  // astronomical horizon (no gap of below-horizon sky visible under the sea line).
  axis[0] = -60000;
  axis[n - 1] = 60000;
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
varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vCrest;
varying float vSteep;

vec3 disp;
vec3 tangent = vec3(1.0, 0.0, 0.0);
vec3 binormal = vec3(0.0, 0.0, 1.0);

void addWave(vec2 d, float k, float a0, float q0, float c, float cell) {
  float lambda = 6.2831853 / k;
  // Nyquist-safe LOD from true grid cell size: fade waves the mesh cannot resolve
  float lod = clamp((lambda - cell * 4.5) / (lambda * 0.75), 0.0, 1.0);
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
  ${WAVE_GLSL}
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
uniform vec3 uCamFwd;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec2 uRes;
uniform float uPixTan;

vec3 pixelDir(vec2 fragXY) {
  vec2 pxOff = fragXY - 0.5 * uRes;
  return uCamFwd + (uCamRight * pxOff.x + uCamUp * pxOff.y) * uPixTan;
}

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vCrest;
varying float vSteep;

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

void addCapillary(inout vec2 g, vec2 p, float t, vec2 dir, float fr, float amp, float phase, float fw, float decay, float phMod) {
  float w = clamp(1.0 - fw * fr * 0.45, 0.0, 1.0) * exp(-decay);
  if (w <= 0.002) return;
  float ph = dot(p, dir) * fr + t * sqrt(9.81 * fr) + phase + phMod;
  g += dir * cos(ph) * amp * w;
}

// Multi-scale capillary normal perturbation with footprint AA and phase decorrelation
vec3 rippleNormal(vec2 p, float t, float camDist, float fw) {
  vec2 g = vec2(0.0);
  float phMod = (skyNoise(p * 0.21) - 0.5) * 5.2; // breaks sine-grating periodicity (1 lookup for all wavelets)
  float d2 = exp(-camDist * 0.004), d3 = exp(-camDist * 0.011);

  addCapillary(g, p, t, vec2(0.94, 0.34), 1.9, 0.016, 0.0, fw, camDist * 0.0012, phMod);
  addCapillary(g, p, t, vec2(0.42, -0.91), 2.8, 0.014, 1.7, fw, camDist * 0.0018, phMod * 1.3);
  addCapillary(g, p, t, vec2(-0.31, 0.95), 4.1, 0.013, 3.1, fw, camDist * 0.0028, phMod * 0.8);
  addCapillary(g, p, t, vec2(-0.91, -0.41), 5.7, 0.013, 0.6, fw, camDist * 0.0045, phMod * 1.6);
  addCapillary(g, p, t, vec2(0.72, 0.69), 8.3, 0.013, 2.4, fw, camDist * 0.008, phMod * 1.1);
  addCapillary(g, p, t, vec2(-0.68, 0.73), 11.6, 0.013, 4.2, fw, camDist * 0.014, phMod * 2.0);
  addCapillary(g, p, t, vec2(0.99, -0.12), 16.2, 0.014, 5.5, fw, camDist * 0.022, phMod * 1.4);
  addCapillary(g, p, t, vec2(-0.12, -0.99), 22.5, 0.014, 1.2, fw, camDist * 0.035, phMod * 2.4);
  // Extra near-field micro-wavelets (2-5 px scale in foreground)
  addCapillary(g, p, t, vec2(0.58, -0.81), 30.0, 0.013, 3.8, fw, camDist * 0.055, phMod * 3.1);
  addCapillary(g, p, t, vec2(-0.77, -0.64), 41.0, 0.012, 2.9, fw, camDist * 0.085, phMod * 1.9);

  // Flowing gradient-noise chop (2 octaves, finite differences; boosted near camera)
  if (fw < 2.0) {
    vec2 drift1 = vec2(t * 0.38, -t * 0.24);
    float e1 = max(0.09, fw * 0.7);
    float n0a = skyNoise((p + drift1) * 0.85);
    float nxa = skyNoise((p + vec2(e1, 0.0) + drift1) * 0.85);
    float nza = skyNoise((p + vec2(0.0, e1) + drift1) * 0.85);
    g += vec2(nxa - n0a, nza - n0a) / e1 * 0.072 * clamp(1.0 - fw * 0.5, 0.0, 1.0) * (0.35 + 0.65 * d2);
  }

  if (fw < 0.5) {
    vec2 drift2 = vec2(-t * 0.52, t * 0.31);
    float e2 = max(0.05, fw * 0.6);
    float n0b = skyNoise((p - drift2) * 3.4);
    float nxb = skyNoise((p + vec2(e2, 0.0) - drift2) * 3.4);
    float nzb = skyNoise((p + vec2(0.0, e2) - drift2) * 3.4);
    g += vec2(nxb - n0b, nzb - n0b) / e2 * 0.032 * clamp(1.0 - fw * 2.0, 0.0, 1.0) * d3;
  }

  return normalize(vec3(-g.x, 1.0, -g.y));
}

float D_GGX(float NoH, float rough) {
  float a = rough * rough;
  float a2 = a * a;
  float d = NoH * NoH * (a2 - 1.0) + 1.0;
  return a2 / max(3.14159265 * d * d, 1e-5);
}


vec3 filteredGerstner(vec2 p, vec2 uAlong, float lenX, float lenY, float filterK,
                      out float varAlong, out float varCross, out float crestF, out float steepF) {
  vec2 uCross = vec2(-uAlong.y, uAlong.x);
  vec3 tangent = vec3(1.0, 0.0, 0.0);
  vec3 binormal = vec3(0.0, 0.0, 1.0);
  varAlong = 0.0; varCross = 0.0; crestF = 0.0;
  
  {
    vec2 d = vec2(0.939373, 0.342898);
    float k = 0.092400;
    float q = 0.625381;
    float aFull = 0.760000 * uWaveScale;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * k * k * footD2 * filterK * filterK);
    float a = aFull * g;
    float f = k * (dot(d, p) - 9.479531 * uTime);
    float s = sin(f), co = cos(f);
    tangent += vec3(-q * a * k * d.x * d.x * s, a * k * d.x * co, -q * a * k * d.x * d.y * s);
    binormal += vec3(-q * a * k * d.x * d.y * s, a * k * d.y * co, -q * a * k * d.y * d.y * s);
    crestF += a * s;
    float dv = 0.5 * (aFull * k) * (aFull * k) * (1.0 - g * g);
    varAlong += dv * pA * pA;
    varCross += dv * pC * pC;
  }

  {
    vec2 d = vec2(0.813878, -0.581035);
    float k = 0.153248;
    float q = 0.539429;
    float aFull = 0.500000 * uWaveScale;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * k * k * footD2 * filterK * filterK);
    float a = aFull * g;
    float f = k * (dot(d, p) - 8.320891 * uTime);
    float s = sin(f), co = cos(f);
    tangent += vec3(-q * a * k * d.x * d.x * s, a * k * d.x * co, -q * a * k * d.x * d.y * s);
    binormal += vec3(-q * a * k * d.x * d.y * s, a * k * d.y * co, -q * a * k * d.y * d.y * s);
    crestF += a * s;
    float dv = 0.5 * (aFull * k) * (aFull * k) * (1.0 - g * g);
    varAlong += dv * pA * pA;
    varCross += dv * pC * pC;
  }

  {
    vec2 d = vec2(0.380925, 0.924606);
    float k = 0.251327;
    float q = 0.513938;
    float aFull = 0.300000 * uWaveScale;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * k * k * footD2 * filterK * filterK);
    float a = aFull * g;
    float f = k * (dot(d, p) - 6.872381 * uTime);
    float s = sin(f), co = cos(f);
    tangent += vec3(-q * a * k * d.x * d.x * s, a * k * d.x * co, -q * a * k * d.x * d.y * s);
    binormal += vec3(-q * a * k * d.x * d.y * s, a * k * d.y * co, -q * a * k * d.y * d.y * s);
    crestF += a * s;
    float dv = 0.5 * (aFull * k) * (aFull * k) * (1.0 - g * g);
    varAlong += dv * pA * pA;
    varCross += dv * pC * pC;
  }

  {
    vec2 d = vec2(0.150225, -0.988652);
    float k = 0.380799;
    float q = 0.527643;
    float aFull = 0.180000 * uWaveScale;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * k * k * footD2 * filterK * filterK);
    float a = aFull * g;
    float f = k * (dot(d, p) - 5.887685 * uTime);
    float s = sin(f), co = cos(f);
    tangent += vec3(-q * a * k * d.x * d.x * s, a * k * d.x * co, -q * a * k * d.x * d.y * s);
    binormal += vec3(-q * a * k * d.x * d.y * s, a * k * d.y * co, -q * a * k * d.y * d.y * s);
    crestF += a * s;
    float dv = 0.5 * (aFull * k) * (aFull * k) * (1.0 - g * g);
    varAlong += dv * pA * pA;
    varCross += dv * pC * pC;
  }

  {
    vec2 d = vec2(-0.702713, 0.711473);
    float k = 0.560999;
    float q = 0.523282;
    float aFull = 0.110000 * uWaveScale;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * k * k * footD2 * filterK * filterK);
    float a = aFull * g;
    float f = k * (dot(d, p) - 5.101682 * uTime);
    float s = sin(f), co = cos(f);
    tangent += vec3(-q * a * k * d.x * d.x * s, a * k * d.x * co, -q * a * k * d.x * d.y * s);
    binormal += vec3(-q * a * k * d.x * d.y * s, a * k * d.y * co, -q * a * k * d.y * d.y * s);
    crestF += a * s;
    float dv = 0.5 * (aFull * k) * (aFull * k) * (1.0 - g * g);
    varAlong += dv * pA * pA;
    varCross += dv * pC * pC;
  }

  {
    vec2 d = vec2(-0.924302, -0.381661);
    float k = 0.775702;
    float q = 0.508798;
    float aFull = 0.072000 * uWaveScale;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * k * k * footD2 * filterK * filterK);
    float a = aFull * g;
    float f = k * (dot(d, p) - 4.480821 * uTime);
    float s = sin(f), co = cos(f);
    tangent += vec3(-q * a * k * d.x * d.x * s, a * k * d.x * co, -q * a * k * d.x * d.y * s);
    binormal += vec3(-q * a * k * d.x * d.y * s, a * k * d.y * co, -q * a * k * d.y * d.y * s);
    crestF += a * s;
    float dv = 0.5 * (aFull * k) * (aFull * k) * (1.0 - g * g);
    varAlong += dv * pA * pA;
    varCross += dv * pC * pC;
  }

  {
    vec2 d = vec2(0.682221, 0.731146);
    float k = 1.064947;
    float q = 0.539064;
    float aFull = 0.045000 * uWaveScale;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * k * k * footD2 * filterK * filterK);
    float a = aFull * g;
    float f = k * (dot(d, p) - 3.945608 * uTime);
    float s = sin(f), co = cos(f);
    tangent += vec3(-q * a * k * d.x * d.x * s, a * k * d.x * co, -q * a * k * d.x * d.y * s);
    binormal += vec3(-q * a * k * d.x * d.y * s, a * k * d.y * co, -q * a * k * d.y * d.y * s);
    crestF += a * s;
    float dv = 0.5 * (aFull * k) * (aFull * k) * (1.0 - g * g);
    varAlong += dv * pA * pA;
    varCross += dv * pC * pC;
  }

  {
    vec2 d = vec2(0.968912, -0.247404);
    float k = 1.461206;
    float q = 0.530384;
    float aFull = 0.030000 * uWaveScale;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * k * k * footD2 * filterK * filterK);
    float a = aFull * g;
    float f = k * (dot(d, p) - 3.472031 * uTime);
    float s = sin(f), co = cos(f);
    tangent += vec3(-q * a * k * d.x * d.x * s, a * k * d.x * co, -q * a * k * d.x * d.y * s);
    binormal += vec3(-q * a * k * d.x * d.y * s, a * k * d.y * co, -q * a * k * d.y * d.y * s);
    crestF += a * s;
    float dv = 0.5 * (aFull * k) * (aFull * k) * (1.0 - g * g);
    varAlong += dv * pA * pA;
    varCross += dv * pC * pC;
  }

  {
    vec2 d = vec2(-0.370181, 0.928960);
    float k = 1.963495;
    float q = 0.526272;
    float aFull = 0.020000 * uWaveScale;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * k * k * footD2 * filterK * filterK);
    float a = aFull * g;
    float f = k * (dot(d, p) - 3.084599 * uTime);
    float s = sin(f), co = cos(f);
    tangent += vec3(-q * a * k * d.x * d.x * s, a * k * d.x * co, -q * a * k * d.x * d.y * s);
    binormal += vec3(-q * a * k * d.x * d.y * s, a * k * d.y * co, -q * a * k * d.y * d.y * s);
    crestF += a * s;
    float dv = 0.5 * (aFull * k) * (aFull * k) * (1.0 - g * g);
    varAlong += dv * pA * pA;
    varCross += dv * pC * pC;
  }

  {
    vec2 d = vec2(-0.370181, -0.928960);
    float k = 2.617994;
    float q = 0.531333;
    float aFull = 0.013000 * uWaveScale;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * k * k * footD2 * filterK * filterK);
    float a = aFull * g;
    float f = k * (dot(d, p) - 2.748771 * uTime);
    float s = sin(f), co = cos(f);
    tangent += vec3(-q * a * k * d.x * d.x * s, a * k * d.x * co, -q * a * k * d.x * d.y * s);
    binormal += vec3(-q * a * k * d.x * d.y * s, a * k * d.y * co, -q * a * k * d.y * d.y * s);
    crestF += a * s;
    float dv = 0.5 * (aFull * k) * (aFull * k) * (1.0 - g * g);
    varAlong += dv * pA * pA;
    varCross += dv * pC * pC;
  }

  {
    vec2 d = vec2(0.988771, 0.149438);
    float k = 3.590392;
    float q = 0.507892;
    float aFull = 0.008500 * uWaveScale;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * k * k * footD2 * filterK * filterK);
    float a = aFull * g;
    float f = k * (dot(d, p) - 2.413329 * uTime);
    float s = sin(f), co = cos(f);
    tangent += vec3(-q * a * k * d.x * d.x * s, a * k * d.x * co, -q * a * k * d.x * d.y * s);
    binormal += vec3(-q * a * k * d.x * d.y * s, a * k * d.y * co, -q * a * k * d.y * d.y * s);
    crestF += a * s;
    float dv = 0.5 * (aFull * k) * (aFull * k) * (1.0 - g * g);
    varAlong += dv * pA * pA;
    varCross += dv * pC * pC;
  }

  {
    vec2 d = vec2(-0.957787, 0.287478);
    float k = 5.026548;
    float q = 0.467216;
    float aFull = 0.005500 * uWaveScale;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * k * k * footD2 * filterK * filterK);
    float a = aFull * g;
    float f = k * (dot(d, p) - 2.095515 * uTime);
    float s = sin(f), co = cos(f);
    tangent += vec3(-q * a * k * d.x * d.x * s, a * k * d.x * co, -q * a * k * d.x * d.y * s);
    binormal += vec3(-q * a * k * d.x * d.y * s, a * k * d.y * co, -q * a * k * d.y * d.y * s);
    crestF += a * s;
    float dv = 0.5 * (aFull * k) * (aFull * k) * (1.0 - g * g);
    varAlong += dv * pA * pA;
    varCross += dv * pC * pC;
  }
  float jac = tangent.x * binormal.z - tangent.z * binormal.x;
  steepF = clamp((1.0 - jac) * 1.35, 0.0, 2.0);
  return normalize(cross(binormal, tangent));
}

void filteredCapillary(vec2 p, vec2 uAlong, float lenX, float lenY, float camDist, float capK,
                       out vec2 gGrad, out float varMA, out float varMC) {
  vec2 uCross = vec2(-uAlong.y, uAlong.x);
  float phMod = (skyNoise(p * 0.21) - 0.5) * 5.2;
  gGrad = vec2(0.0); varMA = 0.0; varMC = 0.0;
  
  {
    vec2 d = vec2(0.940376, 0.340136);
    float fr = 1.90000;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * capK * capK * fr * fr * footD2);
    float aBase = 0.016000 * exp(-camDist * 0.001200);
    float a = aBase * g;
    float ph = dot(p, d) * fr + uTime * 4.31729 + 0.00000 + phMod * 1.00;
    gGrad += d * (cos(ph) * a);
    float dv = 0.5 * aBase * aBase * (1.0 - g * g);
    varMA += dv * pA * pA;
    varMC += dv * pC * pC;
  }

  {
    vec2 d = vec2(0.419058, -0.907959);
    float fr = 2.80000;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * capK * capK * fr * fr * footD2);
    float aBase = 0.014000 * exp(-camDist * 0.001800);
    float a = aBase * g;
    float ph = dot(p, d) * fr + uTime * 5.24099 + 1.70000 + phMod * 1.30;
    gGrad += d * (cos(ph) * a);
    float dv = 0.5 * aBase * aBase * (1.0 - g * g);
    varMA += dv * pA * pA;
    varMC += dv * pC * pC;
  }

  {
    vec2 d = vec2(-0.310217, 0.950666);
    float fr = 4.10000;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * capK * capK * fr * fr * footD2);
    float aBase = 0.013000 * exp(-camDist * 0.002800);
    float a = aBase * g;
    float ph = dot(p, d) * fr + uTime * 6.34200 + 3.10000 + phMod * 0.80;
    gGrad += d * (cos(ph) * a);
    float dv = 0.5 * aBase * aBase * (1.0 - g * g);
    varMA += dv * pA * pA;
    varMC += dv * pC * pC;
  }

  {
    vec2 d = vec2(-0.911734, -0.410781);
    float fr = 5.70000;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * capK * capK * fr * fr * footD2);
    float aBase = 0.013000 * exp(-camDist * 0.004500);
    float a = aBase * g;
    float ph = dot(p, d) * fr + uTime * 7.47777 + 0.60000 + phMod * 1.60;
    gGrad += d * (cos(ph) * a);
    float dv = 0.5 * aBase * aBase * (1.0 - g * g);
    varMA += dv * pA * pA;
    varMC += dv * pC * pC;
  }

  {
    vec2 d = vec2(0.721988, 0.691905);
    float fr = 8.30000;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * capK * capK * fr * fr * footD2);
    float aBase = 0.013000 * exp(-camDist * 0.008000);
    float a = aBase * g;
    float ph = dot(p, d) * fr + uTime * 9.02347 + 2.40000 + phMod * 1.10;
    gGrad += d * (cos(ph) * a);
    float dv = 0.5 * aBase * aBase * (1.0 - g * g);
    varMA += dv * pA * pA;
    varMC += dv * pC * pC;
  }

  {
    vec2 d = vec2(-0.681604, 0.731722);
    float fr = 11.60000;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * capK * capK * fr * fr * footD2);
    float aBase = 0.013000 * exp(-camDist * 0.014000);
    float a = aBase * g;
    float ph = dot(p, d) * fr + uTime * 10.66752 + 4.20000 + phMod * 2.00;
    gGrad += d * (cos(ph) * a);
    float dv = 0.5 * aBase * aBase * (1.0 - g * g);
    varMA += dv * pA * pA;
    varMC += dv * pC * pC;
  }

  {
    vec2 d = vec2(0.992734, -0.120331);
    float fr = 16.20000;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * capK * capK * fr * fr * footD2);
    float aBase = 0.014000 * exp(-camDist * 0.022000);
    float a = aBase * g;
    float ph = dot(p, d) * fr + uTime * 12.60643 + 5.50000 + phMod * 1.40;
    gGrad += d * (cos(ph) * a);
    float dv = 0.5 * aBase * aBase * (1.0 - g * g);
    varMA += dv * pA * pA;
    varMC += dv * pC * pC;
  }

  {
    vec2 d = vec2(-0.120331, -0.992734);
    float fr = 22.50000;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * capK * capK * fr * fr * footD2);
    float aBase = 0.014000 * exp(-camDist * 0.035000);
    float a = aBase * g;
    float ph = dot(p, d) * fr + uTime * 14.85682 + 1.20000 + phMod * 2.40;
    gGrad += d * (cos(ph) * a);
    float dv = 0.5 * aBase * aBase * (1.0 - g * g);
    varMA += dv * pA * pA;
    varMC += dv * pC * pC;
  }

  {
    vec2 d = vec2(0.582187, -0.813055);
    float fr = 30.00000;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * capK * capK * fr * fr * footD2);
    float aBase = 0.013000 * exp(-camDist * 0.055000);
    float a = aBase * g;
    float ph = dot(p, d) * fr + uTime * 17.15517 + 3.80000 + phMod * 3.10;
    gGrad += d * (cos(ph) * a);
    float dv = 0.5 * aBase * aBase * (1.0 - g * g);
    varMA += dv * pA * pA;
    varMC += dv * pC * pC;
  }

  {
    vec2 d = vec2(-0.769039, -0.639201);
    float fr = 41.00000;
    float pA = dot(d, uAlong), pC = dot(d, uCross);
    float footD2 = lenY * lenY * pA * pA + lenX * lenX * pC * pC;
    float g = exp(-0.5 * capK * capK * fr * fr * footD2);
    float aBase = 0.012000 * exp(-camDist * 0.085000);
    float a = aBase * g;
    float ph = dot(p, d) * fr + uTime * 20.05517 + 2.90000 + phMod * 1.90;
    gGrad += d * (cos(ph) * a);
    float dv = 0.5 * aBase * aBase * (1.0 - g * g);
    varMA += dv * pA * pA;
    varMC += dv * pC * pC;
  }
}


const float roughAddK = 0.0008;
const float roadSigMul = 1.0;

vec3 shadeFarBody(vec3 Pw, vec3 macroN, float crT, float stT, float camD,
                  float causticMul, float foamMul, float varSigN, float varSigR, vec3 reflIn, vec3 L, vec3 M) {
  vec3 V = normalize(cameraPosition - Pw);
  vec3 N = macroN;
  float sigN2 = varSigN;
  float sigR2 = varSigR;
  float NoV = max(dot(N, V), 0.001);
  float NoL = max(dot(N, L), 0.0);

  // Schlick Fresnel with water F0 = 0.02 (full 0.98 grazing reflectance)
  float fres = 0.02 + 0.98 * pow(1.0 - NoV, 5.0);

  // Sky reflection (includes clouds, aureole and night stars)
  vec3 R = reflect(-V, N);
  R.y = max(R.y, 0.004);
  R = normalize(R);
  // Sub-pixel sea roughness beyond geometric wave LOD (>250 m): real swell slopes
  // average grazing reflections over several degrees of elevation, so far water
  // reflects a blend of haze and higher sky instead of mirroring the bright horizon
  // haze like a flat mirror. Single smooth sky lookup (no clouds/stars on rough far
  // water -> skips skyColor entirely beyond 1.8 km, cheap and zero shimmer).
  vec3 reflection = reflIn;
  // Water body: absorption + subsurface scattering + caustics, scaled by daylight
  vec3 deepCol = vec3(0.0018, 0.015, 0.032);
  vec3 shallowCol = vec3(0.005, 0.075, 0.105);
  float slopeTilt = 1.0 - clamp(macroN.y, 0.0, 1.0);
  float heightT = smoothstep(-1.6, 1.6, crT) * 0.55 + slopeTilt * 2.2 + (1.0 - NoV) * 0.25;
  vec3 body = mix(deepCol, shallowCol, clamp(heightT, 0.0, 1.0));

  float caustic = 0.0;
  if (causticMul > 0.001 && camD < 700.0) {
    vec2 cuv = Pw.xz * 0.9 + macroN.xz * 1.6;
    float ca1 = skyNoise(cuv + vec2(uTime * 0.32, -uTime * 0.21));
    float ca2 = skyNoise(cuv * 1.7 - vec2(uTime * 0.26, uTime * 0.35));
    caustic = pow(clamp(1.0 - abs(ca1 - ca2) * 2.0, 0.0, 1.0), 3.0) * (1.0 - smoothstep(450.0, 700.0, camD));
  }
  caustic *= causticMul;
  float bodyDay = clamp(uDayFactor + 0.25 * exp(-uSunDir.y * uSunDir.y * 60.0), 0.0, 1.0);
  body *= (0.82 + caustic * 0.45) * bodyDay;

  // Ambient skylight on wave faces + moonlit ambient
  body += vec3(0.012, 0.030, 0.045) * max(macroN.y, 0.0) * bodyDay * 0.9;
  body += vec3(0.0010, 0.0022, 0.0050) * max(macroN.y, 0.0) * uMoonStrength;

  // Backlit subsurface scattering through crests (daylight/sunset translucency)
  vec3 Hsss = normalize(L + N * 0.45);
  float sss = pow(max(dot(V, -Hsss), 0.0), 3.0) * smoothstep(-0.3, 1.5, crT);
  float thinness = smoothstep(0.15, 0.95, stT);
  body += vec3(0.08, 0.32, 0.26) * sss * (0.45 + 0.55 * clamp(L.y * 2.5, 0.0, 1.0)) * (0.6 + 0.8 * thinness) * bodyDay;

  vec3 col = mix(body, reflection, fres);

  // Direct sun dual-lobe specular + sparkling sun glitter road on wave facets (HDR bounded).
  // Direct sunlight on water scales with the fraction of solar disc above the horizon:
  // full at L.y >= 0.016, half at L.y = 0, strictly zero once last limb sets (L.y <= -0.019).
  float sunAbove = smoothstep(-0.019, 0.016, L.y);
  vec3 H = normalize(V + L);
  float NoH = max(dot(N, H), 0.0);
  float rough0 = mix(0.030, 0.075, clamp(stT * 0.5, 0.0, 1.0));
  float aOld = rough0 * rough0;
  float aNew = sqrt(aOld * aOld + roughAddK * varSigN);
  float rough = sqrt(clamp(aNew, 0.0004, 0.09));
  float s520 = 1.0 + 520.0 * sigN2;
  float s80 = 1.0 + 80.0 * sigN2;
  float spec = min(D_GGX(NoH, rough) * 0.004, 12.0) + (pow(NoH, 520.0 / s520) * 2.2 / s520 + pow(NoH, 80.0 / s80) * 0.018 / s80);
  col += uSunColor * spec * NoL * (0.15 + 0.85 * fres) * 1.4 * sunAbove;

  float RdotL = max(dot(R, L), 0.0);
  float s160 = 1.0 + 160.0 * sigR2 * roadSigMul;
  float s48 = 1.0 + 48.0 * sigR2 * roadSigMul;
  float sunRoad = pow(RdotL, 160.0 / s160) * 1.5 / s160 + pow(RdotL, 48.0 / s48) * 0.08 / s48;
  col += uSunColor * sunRoad * sunAbove * (0.35 + 0.65 * clamp(NoL * 3.0, 0.0, 1.0)) * 1.35;

  // Moonlight silver road on water at night (tight sparkling lobes, dark sea between glints)
  if (uMoonStrength > 0.005) {
    vec3 Hm = normalize(V + M);
    float mNoH = max(dot(N, Hm), 0.0);
    float m900s = 1.0 + 900.0 * sigN2;
    float m260s = 1.0 + 260.0 * sigN2;
    float m70s = 1.0 + 70.0 * sigN2;
    float mSpec = pow(mNoH, 900.0 / m900s) * 0.55 / m900s + pow(mNoH, 260.0 / m260s) * 0.06 / m260s + pow(mNoH, 70.0 / m70s) * 0.003 / m70s;
    float RdotM = max(dot(R, M), 0.0);
    float m420s = 1.0 + 420.0 * sigR2 * roadSigMul;
    float m140s = 1.0 + 140.0 * sigR2 * roadSigMul;
    float moonRoad = pow(RdotM, 420.0 / m420s) * 0.45 / m420s + pow(RdotM, 140.0 / m140s) * 0.018 / m140s;
    col += vec3(0.55, 0.72, 1.0) * (mSpec + moonRoad) * uMoonStrength * 0.75;
  }

  // ---- Natural whitecap foam (no ship wake) ----
  // Skip fbm/noise entirely where both crestFoam and lace are mathematically 0
  // (flat far water & gentle slopes): exact same result, much less ALU far out.
  float foam = 0.0, bubbleTex = 0.5;
  if (foamMul > 0.001 && (stT > 0.05 || crT > 0.15)) {
    float nFoam = fbm3(Pw.xz * 0.38 + vec2(uTime * 0.16, -uTime * 0.11));
    float nDetail = skyNoise(Pw.xz * 2.4 - vec2(uTime * 0.9, uTime * 0.5));
    float waveN = crT / max(uWaveScale, 0.001);
    float foamDrive = waveN * 0.22 + stT * 0.62 + nFoam * 0.45 - 0.36;

    bubbleTex = nDetail;
    if (camD < 120.0 && (foamDrive > 0.50 || (stT > 0.08 && nFoam > 0.32))) {
      float nFine = skyNoise(Pw.xz * 7.5 + vec2(-uTime * 1.7, uTime * 1.1));
      float bubbles = voronoi(Pw.xz * 5.2 - vec2(uTime * 0.4, uTime * 0.25));
      bubbleTex = mix(nFine, smoothstep(0.05, 0.45, bubbles), exp(-camD * 0.016) * 0.78);
    }

    float crestFoam = smoothstep(0.52, 0.92, foamDrive);
    crestFoam *= smoothstep(0.28, 0.70, nFoam * 0.50 + nDetail * 0.28 + bubbleTex * 0.22);
    float lace = smoothstep(0.58, 0.88, nFoam * 0.65 + bubbleTex * 0.35) * smoothstep(0.08, 0.58, stT) * 0.30;
    foam = clamp(crestFoam + lace, 0.0, 1.0);
  }

  foam *= foamMul;
  float foamShade = 0.72 + 0.28 * smoothstep(0.1, 0.5, bubbleTex);
  vec3 foamCol = uFoamLight * foamShade + reflection * 0.12;
  col = mix(col, foamCol, foam * 0.88);

  // Aerial perspective: far sea fades into the exact horizon sky tone as the
  // view ray approaches y = 0, so there is no dark "water layer" step at the
  // horizon. Density stays low (long marine visibility), so haze only builds
  // over the last few kilometres and near water remains clear.
  float fog = clamp(1.0 - exp(-pow(camD * uFogDensity, 2.0)), 0.0, 1.0);
  vec3 toFrag = Pw - cameraPosition;
  float down = max(cameraPosition.y, 0.0) / max(length(toFrag.xz), 1.0);
  fog = mix(1.0, fog, smoothstep(0.0, 0.006, down));
  if (fog > 0.001) {
    vec3 horizDir = normalize(vec3(toFrag.x, 0.0, toFrag.z) + vec3(1e-5, 0.0, 0.0));
    col = mix(col, skyAtmosphere(horizDir, L, M, uTime), fog);
  }


  return col;
}

vec3 shadeNearBody(vec3 Pw, vec3 macroN, vec2 microXZ, float crT, float stT, float camD,
                   float causticMul, float foamMul, vec3 L, vec3 M) {
  vec3 V = normalize(cameraPosition - Pw);
  vec3 N = normalize(macroN + vec3(microXZ.x, 0.0, microXZ.y));
  float NoV = max(dot(N, V), 0.001);
  float NoL = max(dot(N, L), 0.0);

  // Schlick Fresnel with water F0 = 0.02 (full 0.98 grazing reflectance)
  float fres = 0.02 + 0.98 * pow(1.0 - NoV, 5.0);

  // Sky reflection (includes clouds, aureole and night stars)
  vec3 R = reflect(-V, N);
  R.y = max(R.y, 0.004);
  R = normalize(R);
  // Sub-pixel sea roughness beyond geometric wave LOD (>250 m): real swell slopes
  // average grazing reflections over several degrees of elevation, so far water
  // reflects a blend of haze and higher sky instead of mirroring the bright horizon
  // haze like a flat mirror. Single smooth sky lookup (no clouds/stars on rough far
  // water -> skips skyColor entirely beyond 1.8 km, cheap and zero shimmer).
  float farRough = smoothstep(250.0, 1800.0, camD);
  vec3 reflection = vec3(0.0);
  if (farRough < 0.999) reflection = skyColor(R, L, M, uTime, false) * 0.92;
  if (farRough > 0.001) {
    vec3 rh = normalize(vec3(R.x, 0.0, R.z) + vec3(1e-4, 0.0, 0.0));
    vec3 rSide = cross(vec3(0.0, 1.0, 0.0), rh);
    vec3 dRough = normalize(rh + rSide * 0.018 + vec3(0.0, max(R.y, 0.0) + 0.048, 0.0));
    vec3 roughRefl = skyAtmosphere(dRough, L, M, uTime) * 0.92;
    reflection = mix(reflection, roughRefl, farRough);
  }

  // Water body: absorption + subsurface scattering + caustics, scaled by daylight
  vec3 deepCol = vec3(0.0018, 0.015, 0.032);
  vec3 shallowCol = vec3(0.005, 0.075, 0.105);
  float slopeTilt = 1.0 - clamp(macroN.y, 0.0, 1.0);
  float heightT = smoothstep(-1.6, 1.6, crT) * 0.55 + slopeTilt * 2.2 + (1.0 - NoV) * 0.25;
  vec3 body = mix(deepCol, shallowCol, clamp(heightT, 0.0, 1.0));

  float caustic = 0.0;
  if (camD < 700.0) {
    vec2 cuv = Pw.xz * 0.9 + macroN.xz * 1.6;
    float ca1 = skyNoise(cuv + vec2(uTime * 0.32, -uTime * 0.21));
    float ca2 = skyNoise(cuv * 1.7 - vec2(uTime * 0.26, uTime * 0.35));
    caustic = pow(clamp(1.0 - abs(ca1 - ca2) * 2.0, 0.0, 1.0), 3.0) * (1.0 - smoothstep(450.0, 700.0, camD));
  }
  caustic *= causticMul;
  float bodyDay = clamp(uDayFactor + 0.25 * exp(-uSunDir.y * uSunDir.y * 60.0), 0.0, 1.0);
  body *= (0.82 + caustic * 0.45) * bodyDay;

  // Ambient skylight on wave faces + moonlit ambient
  body += vec3(0.012, 0.030, 0.045) * max(macroN.y, 0.0) * bodyDay * 0.9;
  body += vec3(0.0010, 0.0022, 0.0050) * max(macroN.y, 0.0) * uMoonStrength;

  // Backlit subsurface scattering through crests (daylight/sunset translucency)
  vec3 Hsss = normalize(L + N * 0.45);
  float sss = pow(max(dot(V, -Hsss), 0.0), 3.0) * smoothstep(-0.3, 1.5, crT);
  float thinness = smoothstep(0.15, 0.95, stT);
  body += vec3(0.08, 0.32, 0.26) * sss * (0.45 + 0.55 * clamp(L.y * 2.5, 0.0, 1.0)) * (0.6 + 0.8 * thinness) * bodyDay;

  vec3 col = mix(body, reflection, fres);

  // Direct sun dual-lobe specular + sparkling sun glitter road on wave facets (HDR bounded).
  // Direct sunlight on water scales with the fraction of solar disc above the horizon:
  // full at L.y >= 0.016, half at L.y = 0, strictly zero once last limb sets (L.y <= -0.019).
  float sunAbove = smoothstep(-0.019, 0.016, L.y);
  vec3 H = normalize(V + L);
  float NoH = max(dot(N, H), 0.0);
  float rough = mix(0.030, 0.075, clamp(stT * 0.5, 0.0, 1.0));
  float spec = min(D_GGX(NoH, rough) * 0.004, 12.0) + pow(NoH, 520.0) * 2.2 + pow(NoH, 80.0) * 0.018;
  col += uSunColor * spec * NoL * (0.15 + 0.85 * fres) * 1.4 * sunAbove;

  float RdotL = max(dot(R, L), 0.0);
  float sunRoad = pow(RdotL, 160.0) * 1.5 + pow(RdotL, 48.0) * 0.08;
  col += uSunColor * sunRoad * sunAbove * (0.35 + 0.65 * clamp(NoL * 3.0, 0.0, 1.0)) * 1.35;

  // Moonlight silver road on water at night (tight sparkling lobes, dark sea between glints)
  if (uMoonStrength > 0.005) {
    vec3 Hm = normalize(V + M);
    float mNoH = max(dot(N, Hm), 0.0);
    float mSpec = pow(mNoH, 900.0) * 0.55 + pow(mNoH, 260.0) * 0.06 + pow(mNoH, 70.0) * 0.003;
    float RdotM = max(dot(R, M), 0.0);
    float moonRoad = pow(RdotM, 420.0) * 0.45 + pow(RdotM, 140.0) * 0.018;
    col += vec3(0.55, 0.72, 1.0) * (mSpec + moonRoad) * uMoonStrength * 0.75;
  }

  // ---- Natural whitecap foam (no ship wake) ----
  // Skip fbm/noise entirely where both crestFoam and lace are mathematically 0
  // (flat far water & gentle slopes): exact same result, much less ALU far out.
  float foam = 0.0, bubbleTex = 0.5;
  if (stT > 0.05 || crT > 0.15) {
    float nFoam = fbm3(Pw.xz * 0.38 + vec2(uTime * 0.16, -uTime * 0.11));
    float nDetail = skyNoise(Pw.xz * 2.4 - vec2(uTime * 0.9, uTime * 0.5));
    float waveN = crT / max(uWaveScale, 0.001);
    float foamDrive = waveN * 0.22 + stT * 0.62 + nFoam * 0.45 - 0.36;

    bubbleTex = nDetail;
    if (camD < 120.0 && (foamDrive > 0.50 || (stT > 0.08 && nFoam > 0.32))) {
      float nFine = skyNoise(Pw.xz * 7.5 + vec2(-uTime * 1.7, uTime * 1.1));
      float bubbles = voronoi(Pw.xz * 5.2 - vec2(uTime * 0.4, uTime * 0.25));
      bubbleTex = mix(nFine, smoothstep(0.05, 0.45, bubbles), exp(-camD * 0.016) * 0.78);
    }

    float crestFoam = smoothstep(0.52, 0.92, foamDrive);
    crestFoam *= smoothstep(0.28, 0.70, nFoam * 0.50 + nDetail * 0.28 + bubbleTex * 0.22);
    float lace = smoothstep(0.58, 0.88, nFoam * 0.65 + bubbleTex * 0.35) * smoothstep(0.08, 0.58, stT) * 0.30;
    foam = clamp(crestFoam + lace, 0.0, 1.0);
  }

  foam *= foamMul;
  float foamShade = 0.72 + 0.28 * smoothstep(0.1, 0.5, bubbleTex);
  vec3 foamCol = uFoamLight * foamShade + reflection * 0.12;
  col = mix(col, foamCol, foam * 0.88);

  // Aerial perspective: far sea fades into the exact horizon sky tone as the
  // view ray approaches y = 0, so there is no dark "water layer" step at the
  // horizon. Density stays low (long marine visibility), so haze only builds
  // over the last few kilometres and near water remains clear.
  float fog = clamp(1.0 - exp(-pow(camD * uFogDensity, 2.0)), 0.0, 1.0);
  vec3 toFrag = Pw - cameraPosition;
  float down = max(cameraPosition.y, 0.0) / max(length(toFrag.xz), 1.0);
  fog = mix(1.0, fog, smoothstep(0.0, 0.006, down));
  if (fog > 0.001) {
    vec3 horizDir = normalize(vec3(toFrag.x, 0.0, toFrag.z) + vec3(1e-5, 0.0, 0.0));
    col = mix(col, skyAtmosphere(horizDir, L, M, uTime), fog);
  }


  return col;
}

void main() {
  float camDist = length(cameraPosition - vWorldPos);
  float detailFade = exp(-camDist * 0.0045);
  float fw = max(fwidth(vWorldPos.x), fwidth(vWorldPos.z)) + 1e-4;
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);
  vec3 M = normalize(uMoonDir);
  vec3 rDir = pixelDir(gl_FragCoord.xy);
  float tHit = cameraPosition.y / max(-rDir.y, 1e-5);
  vec2 pWater = cameraPosition.xz + rDir.xz * tHit;
  vec2 toP = pWater - cameraPosition.xz;
  float horizDist = length(toP);

  // Beyond 110 m (fully filtered past 180 m) analytic pixel-footprint wave filtering
  // replaces unresolvable sub-pixel wave slopes with filtered normals + reflected-ray
  // sky quadrature + energy-conserving widened sun/moon glitter lobes. Near water
  // (horizDist <= 110 m) runs the exact original fragment path unchanged.
  float wFoot = smoothstep(110.0, 180.0, horizDist);
  if (wFoot <= 0.0) {
  vec3 macroN = normalize(vNormal);
  vec3 microN = rippleNormal(vWorldPos.xz, uTime, camDist, fw);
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
  // Sub-pixel sea roughness beyond geometric wave LOD (>250 m): real swell slopes
  // average grazing reflections over several degrees of elevation, so far water
  // reflects a blend of haze and higher sky instead of mirroring the bright horizon
  // haze like a flat mirror. Single smooth sky lookup (no clouds/stars on rough far
  // water -> skips skyColor entirely beyond 1.8 km, cheap and zero shimmer).
  float farRough = smoothstep(250.0, 1800.0, camDist);
  vec3 reflection = vec3(0.0);
  if (farRough < 0.999) reflection = skyColor(R, L, M, uTime, false) * 0.92;
  if (farRough > 0.001) {
    vec3 rh = normalize(vec3(R.x, 0.0, R.z) + vec3(1e-4, 0.0, 0.0));
    vec3 rSide = cross(vec3(0.0, 1.0, 0.0), rh);
    vec3 dRough = normalize(rh + rSide * 0.018 + vec3(0.0, max(R.y, 0.0) + 0.048, 0.0));
    vec3 roughRefl = skyAtmosphere(dRough, L, M, uTime) * 0.92;
    reflection = mix(reflection, roughRefl, farRough);
  }

  // Water body: absorption + subsurface scattering + caustics, scaled by daylight
  vec3 deepCol = vec3(0.0018, 0.015, 0.032);
  vec3 shallowCol = vec3(0.005, 0.075, 0.105);
  float slopeTilt = 1.0 - clamp(macroN.y, 0.0, 1.0);
  float heightT = smoothstep(-1.6, 1.6, vCrest) * 0.55 + slopeTilt * 2.2 + (1.0 - NoV) * 0.25;
  vec3 body = mix(deepCol, shallowCol, clamp(heightT, 0.0, 1.0));

  float caustic = 0.0;
  if (camDist < 700.0) {
    vec2 cuv = vWorldPos.xz * 0.9 + macroN.xz * 1.6;
    float ca1 = skyNoise(cuv + vec2(uTime * 0.32, -uTime * 0.21));
    float ca2 = skyNoise(cuv * 1.7 - vec2(uTime * 0.26, uTime * 0.35));
    caustic = pow(clamp(1.0 - abs(ca1 - ca2) * 2.0, 0.0, 1.0), 3.0) * (1.0 - smoothstep(450.0, 700.0, camDist));
  }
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

  // Direct sun dual-lobe specular + sparkling sun glitter road on wave facets (HDR bounded).
  // Direct sunlight on water scales with the fraction of solar disc above the horizon:
  // full at L.y >= 0.016, half at L.y = 0, strictly zero once last limb sets (L.y <= -0.019).
  float sunAbove = smoothstep(-0.019, 0.016, L.y);
  vec3 H = normalize(V + L);
  float NoH = max(dot(N, H), 0.0);
  float rough = mix(0.030, 0.075, clamp(vSteep * 0.5, 0.0, 1.0));
  float spec = min(D_GGX(NoH, rough) * 0.004, 12.0) + pow(NoH, 520.0) * 2.2 + pow(NoH, 80.0) * 0.018;
  col += uSunColor * spec * NoL * (0.15 + 0.85 * fres) * 1.4 * sunAbove;

  float RdotL = max(dot(R, L), 0.0);
  float sunRoad = pow(RdotL, 160.0) * 1.5 + pow(RdotL, 48.0) * 0.08;
  col += uSunColor * sunRoad * sunAbove * (0.35 + 0.65 * clamp(NoL * 3.0, 0.0, 1.0)) * 1.35;

  // Moonlight silver road on water at night (tight sparkling lobes, dark sea between glints)
  if (uMoonStrength > 0.005) {
    vec3 Hm = normalize(V + M);
    float mNoH = max(dot(N, Hm), 0.0);
    float mSpec = pow(mNoH, 900.0) * 0.55 + pow(mNoH, 260.0) * 0.06 + pow(mNoH, 70.0) * 0.003;
    float RdotM = max(dot(R, M), 0.0);
    float moonRoad = pow(RdotM, 420.0) * 0.45 + pow(RdotM, 140.0) * 0.018;
    col += vec3(0.55, 0.72, 1.0) * (mSpec + moonRoad) * uMoonStrength * 0.75;
  }

  // ---- Natural whitecap foam (no ship wake) ----
  // Skip fbm/noise entirely where both crestFoam and lace are mathematically 0
  // (flat far water & gentle slopes): exact same result, much less ALU far out.
  float foam = 0.0, bubbleTex = 0.5;
  if (vSteep > 0.05 || vCrest > 0.15) {
    float nFoam = fbm3(vWorldPos.xz * 0.38 + vec2(uTime * 0.16, -uTime * 0.11));
    float nDetail = skyNoise(vWorldPos.xz * 2.4 - vec2(uTime * 0.9, uTime * 0.5));
    float waveN = vCrest / max(uWaveScale, 0.001);
    float foamDrive = waveN * 0.22 + vSteep * 0.62 + nFoam * 0.45 - 0.36;

    bubbleTex = nDetail;
    if (camDist < 120.0 && (foamDrive > 0.50 || (vSteep > 0.08 && nFoam > 0.32))) {
      float nFine = skyNoise(vWorldPos.xz * 7.5 + vec2(-uTime * 1.7, uTime * 1.1));
      float bubbles = voronoi(vWorldPos.xz * 5.2 - vec2(uTime * 0.4, uTime * 0.25));
      bubbleTex = mix(nFine, smoothstep(0.05, 0.45, bubbles), exp(-camDist * 0.016) * 0.78);
    }

    float crestFoam = smoothstep(0.52, 0.92, foamDrive);
    crestFoam *= smoothstep(0.28, 0.70, nFoam * 0.50 + nDetail * 0.28 + bubbleTex * 0.22);
    float lace = smoothstep(0.58, 0.88, nFoam * 0.65 + bubbleTex * 0.35) * smoothstep(0.08, 0.58, vSteep) * 0.30;
    foam = clamp(crestFoam + lace, 0.0, 1.0);
  }

  float foamShade = 0.72 + 0.28 * smoothstep(0.1, 0.5, bubbleTex);
  vec3 foamCol = uFoamLight * foamShade + reflection * 0.12;
  col = mix(col, foamCol, foam * 0.88);

  // Real marine haze (~65 km visibility, NOT ~1 km): at the horizon distance the
  // water already has its own sea tone (from farRough sky average), so the sky -> sea
  // transition is a single crisp 1-px step exactly at geometric y = 0 (no soft haze
  // band below the line where the eye misplaces the horizon, and the sun sets INTO it).
  float fog = clamp(1.0 - exp(-pow(camDist * uFogDensity, 2.0)), 0.0, 1.0);
  if (fog > 0.001) {
    vec3 toFrag = vWorldPos - cameraPosition;
    vec3 horizDir = normalize(vec3(toFrag.x, 0.0, toFrag.z) + vec3(1e-5, 0.0, 0.0));
    col = mix(col, skyAtmosphere(horizDir, L, M, uTime), fog);
  }

  gl_FragColor = vec4(col, 1.0);
    return;
  }

  vec3 dDx = uCamRight * uPixTan;
  vec3 dDy = uCamUp * uPixTan;
  float dtX = cameraPosition.y / (rDir.y * rDir.y) * dDx.y;
  float dtY = cameraPosition.y / (rDir.y * rDir.y) * dDy.y;
  vec2 dPx = tHit * dDx.xz + dtX * rDir.xz;
  vec2 dPy = tHit * dDy.xz + dtY * rDir.xz;
  float lenX = max(length(dPx), 1e-4);
  float lenY = max(length(dPy), 1e-4);
  vec2 uAlong = toP / max(horizDist, 1e-4);

  float camD2 = length(vec3(pWater.x, 0.0, pWater.y) - cameraPosition);
  float detailFadeF = exp(-camD2 * 0.0045);

  float varA, varC, crestF, steepF;
  vec3 NfMacro = filteredGerstner(pWater, uAlong, lenX, lenY, 3.2, varA, varC, crestF, steepF);
  vec2 gCap; float varMA, varMC;
  filteredCapillary(pWater, uAlong, lenX, lenY, camD2, 3.2, gCap, varMA, varMC);
  float microStrF = mix(0.65, 1.22, detailFadeF);
  vec2 microXZF = gCap * microStrF;
  vec3 Nf = normalize(NfMacro + vec3(microXZF.x, 0.0, microXZF.y));

  float varLostA = varA + varMA * microStrF * microStrF;
  float varLostC = varC + varMC * microStrF * microStrF;

  vec3 PwF = vec3(pWater.x, crestF * 0.6, pWater.y);
  vec3 VF = normalize(cameraPosition - PwF);
  vec3 Rm = reflect(-VF, Nf);
  vec3 rh = normalize(vec3(Rm.x, 0.0, Rm.z) + vec3(1e-5, 0.0, 0.0));

  float sigE = sqrt(0.000144 + 4.0 * varLostA);
  float farRoughF = smoothstep(250.0, 1800.0, camD2);
  float uCenter = mix(max(Rm.y, 0.0), max(Rm.y, 0.0) + 0.024, farRoughF);

  float u1 = uCenter + 1.355626 * sigE, u2 = uCenter - 1.355626 * sigE;
  float u3 = uCenter + 2.856970 * sigE, u4 = uCenter - 2.856970 * sigE;
  float h1 = max(u1, 0.004), h2 = max(u2, 0.004), h3 = max(u3, 0.004), h4 = max(u4, 0.004);
  float h0 = max(uCenter, 0.004);

  // 5-point Gauss-Hermite quadrature over reflected elevation distribution
  // (skyAtmosphere only: smooth analytic atmosphere + aureole, no cloud/star noise)
  vec3 reflFar = (
      skyAtmosphere(normalize(vec3(rh.x, h0, rh.z)), L, M, uTime) * 0.533333 +
      (skyAtmosphere(normalize(vec3(rh.x, h1, rh.z)), L, M, uTime) + skyAtmosphere(normalize(vec3(rh.x, h2, rh.z)), L, M, uTime)) * 0.222076 +
      (skyAtmosphere(normalize(vec3(rh.x, h3, rh.z)), L, M, uTime) + skyAtmosphere(normalize(vec3(rh.x, h4, rh.z)), L, M, uTime)) * 0.011257
    ) * 0.92;

  float foamMul = 1.0 - smoothstep(95.0, 160.0, horizDist);
  float causticMul = 1.0 - smoothstep(95.0, 150.0, horizDist);

  float varSigN = 0.5 * (varLostA + varLostC);
  float varSigR = 4.0 * varLostA;

  vec3 colFar = shadeFarBody(PwF, Nf, crestF, steepF, camD2,
                             causticMul, foamMul, varSigN, varSigR, reflFar, L, M);
  vec3 col = colFar;
  if (wFoot < 1.0) {
    vec3 macroN0 = normalize(vNormal);
    vec3 microN0 = rippleNormal(vWorldPos.xz, uTime, camDist, fw);
    float microStr0 = mix(0.65, 1.22, detailFade);
    vec3 colB = shadeNearBody(vWorldPos, macroN0, microN0.xz * microStr0, vCrest, vSteep, camDist, 1.0, 1.0, L, M);
    col = mix(colB, colFar, wFoot);
  }
  gl_FragColor = vec4(col, 1.0);
  return;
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
    uFogDensity: { value: 0.0009 },
    uFoamLight: { value: new THREE.Color(0.8, 0.85, 0.9) },
    uCamFwd: { value: new THREE.Vector3(0, 0, -1) },
    uCamRight: { value: new THREE.Vector3(1, 0, 0) },
    uCamUp: { value: new THREE.Vector3(0, 1, 0) },
    uRes: { value: new THREE.Vector2(1280, 800) },
    uPixTan: { value: 0.001 },
  };

  const geometry = createGradedGrid(1850, 512, 0.20, 5.0);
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
    setCamera(camera, renderer) {
      const e = camera.matrixWorld.elements;
      uniforms.uCamRight.value.set(e[0], e[1], e[2]).normalize();
      uniforms.uCamUp.value.set(e[4], e[5], e[6]).normalize();
      uniforms.uCamFwd.value.set(-e[8], -e[9], -e[10]).normalize();
      renderer.getDrawingBufferSize(uniforms.uRes.value);
      uniforms.uPixTan.value = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5)) / Math.max(uniforms.uRes.value.y, 1);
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
