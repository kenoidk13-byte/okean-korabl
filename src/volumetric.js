import * as THREE from 'three';
import { SKY_GLSL } from './sky.js?v=20270101_scattering';

// ---------------------------------------------------------------------------
// Volumetric lighting: single-scattering raymarch through a marine haze layer.
// Henyey-Greenstein phase (Mie forward scatter) + Beer-Lambert extinction,
// with cloud-veil shadowing projected onto the cloud plane so crepuscular rays
// line up with the actual clouds in sky.js. Rendered as an additive layer above
// the sky (depth-tested against ocean/birds) — water and horizon stay untouched.
// ---------------------------------------------------------------------------

const VERT = /* glsl */ `
varying vec4 vClip;
void main() {
  vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vClip = clip;
  gl_Position = vec4(clip.xy, clip.w, clip.w); // far plane, same as sky dome
}
`;

const FRAG = /* glsl */ `
precision highp float;
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform vec3 uSunColor;
uniform vec3 uCamPos;
uniform float uTime;
uniform float uDusk;
uniform float uIntensity;
uniform int uStepCount;
uniform mat4 uInvProj;
uniform mat3 uCamRot;
varying vec4 vClip;

${SKY_GLSL}

// Henyey-Greenstein phase function: forward-peaked Mie scattering in haze.
float hgPhase(float cosTheta, float g) {
  float g2 = g * g;
  float denom = max(1.0 + g2 - 2.0 * g * cosTheta, 1e-4);
  return (1.0 - g2) / (12.5663706 * denom * sqrt(denom));
}

// Cloud opacity above a medium point P along the sun ray (projected to the
// cloud plane, same procedural veil family as sky.js).
float cloudOcclusion(vec3 P, vec3 L, float t, float day) {
  const float CLOUD_H = 1250.0;
  float tc = clamp((CLOUD_H - P.y) / max(L.y, 0.09), 0.0, 5500.0);
  vec3 Q = P + L * tc;
  vec2 uv = Q.xz * 0.0014 + vec2(t * 0.0011, -t * 0.0005);
  float veil = skyCloudFbm3(uv);
  return smoothstep(0.35, 0.64, veil) * mix(0.14, 0.68, day);
}

void main() {
  vec2 ndc = vClip.xy / vClip.w;
  vec4 view = uInvProj * vec4(ndc, 1.0, 1.0);
  vec3 d = normalize(uCamRot * normalize(view.xyz / view.w));
  if (d.y <= -0.002) discard; // skip rays below the sea horizon
  // Smoothly fade the additive haze in just above the geometric horizon: a hard
  // cutoff here drew a second horizontal line a few pixels over the ocean rim.
  float horizonFade = smoothstep(-0.002, 0.014, d.y);

  vec3 L = normalize(uSunDir);
  vec3 M = normalize(uMoonDir);
  float sunH = L.y;
  float day = smoothstep(0.04, 0.30, sunH);
  float sunVis = smoothstep(-0.04, 0.06, sunH);
  float duskK = mix(0.78, 1.0, clamp(uDusk, 0.0, 1.0));
  float cosT = dot(d, L);

  // Scattering is strongly forward-peaked; skip the raymarch off-axis.
  float phase = hgPhase(cosT, 0.76);
  vec3 col = vec3(0.0);

  if (phase > 0.045 && sunVis > 0.002) {
    const float MAX_DIST = 1750.0;
    const float SCALE_H = 410.0;     // exponential haze scale height (m)
    const float EXTINCT = 1.0 / 1500.0;

    float trans = 1.0;
    float scatter = 0.0;
    int steps = uStepCount;
    for (int i = 0; i < 16; i++) {
      if (i >= steps) break;
      float f0 = float(i) / float(steps);
      float f1 = float(i + 1) / float(steps);
      float s0 = MAX_DIST * f0 * f0;
      float s1 = MAX_DIST * f1 * f1;
      float ds = s1 - s0;
      vec3 P = uCamPos + d * (0.5 * (s0 + s1));
      float rho = exp(-max(P.y, 0.0) / SCALE_H);
      float occ = cloudOcclusion(P, L, uTime, day);
      // Direct sunlight survives cloud shadow; a little diffuse sky fill remains.
      float sunTrans = 0.08 + 0.92 * exp(-4.2 * occ);
      scatter += trans * rho * sunTrans * ds;
      trans *= exp(-rho * ds * EXTINCT);
    }

    // Bounded HDR contribution: soft warm shafts, never a blown-out halo.
    float shaft = min(scatter / 1100.0 * phase * uIntensity * duskK, 0.42);
    col += uSunColor * shaft * sunVis;
    // Broad Mie forward veil that connects the shafts smoothly to the sky.
    col += uSunColor * pow(max(cosT, 0.0), 10.0) * 0.045 * sunVis * duskK;
  }

  // Faint silver volumetric moonlight at night.
  float moonVis = skyMoonVis(sunH, M.y);
  if (moonVis > 0.004) {
    float moonPhase = hgPhase(dot(d, M), 0.70);
    col += vec3(0.62, 0.74, 1.0) * min(moonPhase * 0.012, 0.06) * moonVis;
  }

  gl_FragColor = vec4(col * horizonFade, 1.0);
}
`;

export function createVolumetricLighting({ sunDir, moonDir, sunColor }) {
  const uniforms = {
    uSunDir: { value: sunDir.clone() },
    uMoonDir: { value: moonDir.clone() },
    uSunColor: { value: sunColor.clone() },
    uCamPos: { value: new THREE.Vector3() },
    uTime: { value: 0 },
    uDusk: { value: 1.0 },
    uIntensity: { value: 0.070 },
    uStepCount: { value: 12 },
    uInvProj: { value: new THREE.Matrix4() },
    uCamRot: { value: new THREE.Matrix3() },
    uMoonTex: { value: new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1) },
    uMoonTexReady: { value: 0.0 },
  };
  uniforms.uMoonTex.value.needsUpdate = true;

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERT,
    fragmentShader: FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    transparent: true,
    blending: THREE.AdditiveBlending,
    fog: false,
    toneMapped: false,
  });

  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), material);
  mesh.frustumCulled = false;
  // Draw after the sky dome (renderOrder 10) so additive shafts land on top of
  // the sky, while ocean/birds depth still occludes them.
  mesh.renderOrder = 11;

  const camRot = new THREE.Matrix3();

  return {
    mesh,
    uniforms,
    setSun(dir, color) {
      uniforms.uSunDir.value.copy(dir).normalize();
      if (color) uniforms.uSunColor.value.copy(color);
    },
    setMoonDir(dir) { uniforms.uMoonDir.value.copy(dir).normalize(); },
    setDusk(v) { uniforms.uDusk.value = v; },
    setTime(t) { uniforms.uTime.value = t; },
    setQuality(steps) { uniforms.uStepCount.value = Math.max(4, Math.min(16, steps | 0)); },
    updateCamera(camera) {
      mesh.position.copy(camera.position);
      uniforms.uCamPos.value.copy(camera.position);
      uniforms.uInvProj.value.copy(camera.projectionMatrixInverse);
      camRot.setFromMatrix4(camera.matrixWorld);
      uniforms.uCamRot.value.copy(camRot);
    },
  };
}
