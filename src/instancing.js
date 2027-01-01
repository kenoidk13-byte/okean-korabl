import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Procedural instancing: circling seabirds over open water (InstancedMesh +
// GPU wing-flap shader). No rocks, debris, cargo or ship-bound systems.
// ---------------------------------------------------------------------------

const MAX_BIRDS = 180;

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeBirdGeometry() {
  // Realistic distant seabird silhouette: small body + long narrow wings
  // with a slight backward sweep and distinct outer tip section.
  // Wing motion is driven in the vertex shader.
  const V = (x, y, z) => [x, y, z];
  const verts = [];
  const tri = (a, b, c) => { verts.push(...a, ...b, ...c); };
  const quad = (a, b, c, d) => { tri(a, b, c); tri(a, c, d); };

  // Compact body
  const beak = V(0.0, 0.0, 0.34);
  const head = V(0.0, 0.028, 0.18);
  const tail = V(0.0, 0.012, -0.30);
  const tailTip = V(0.0, 0.008, -0.38);
  const lBody = V(-0.045, 0.014, 0.02);
  const rBody = V(0.045, 0.014, 0.02);
  const lTail = V(-0.05, 0.010, -0.22);
  const rTail = V(0.05, 0.010, -0.22);
  const belly = V(0.0, -0.028, -0.02);

  quad(beak, rBody, head, lBody);
  quad(head, rBody, rTail, lTail);
  tri(lTail, rTail, tailTip);
  tri(beak, belly, rBody);
  tri(beak, lBody, belly);
  tri(lBody, lTail, belly);
  tri(rBody, belly, rTail);
  tri(lTail, tailTip, belly);
  tri(rTail, belly, tailTip);

  // Wings (right, mirrored left). Narrow chord, swept back.
  const wing = (s) => {
    const W = (x, y, z) => V(x * s, y, z);
    const rootF = W(0.04, 0.018, 0.10);
    const rootB = W(0.04, 0.014, -0.10);
    const midF  = W(0.42, 0.022, 0.03);
    const midB  = W(0.40, 0.016, -0.12);
    const bendF = W(0.72, 0.026, -0.05);
    const bendB = W(0.68, 0.020, -0.17);
    const tipF  = W(1.06, 0.030, -0.16);
    const tipB  = W(0.98, 0.024, -0.24);
    const tip   = W(1.14, 0.028, -0.22);
    quad(rootF, midF, midB, rootB);
    quad(midF, bendF, bendB, midB);
    quad(bendF, tipF, tipB, bendB);
    tri(tipF, tip, tipB);
  };
  wing(1);
  wing(-1);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  return geo;
}

export function createInstancing() {
  const rand = mulberry(20261230);
  const dummy = new THREE.Object3D();
  const tmpV = new THREE.Vector3();
  const forward = new THREE.Vector3();

  const params = { birds: 36, birdSize: 1.0 };

  const birdGeo = makeBirdGeometry();
  const phaseAttr = new Float32Array(MAX_BIRDS);
  for (let i = 0; i < MAX_BIRDS; i++) phaseAttr[i] = rand() * Math.PI * 2;
  birdGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phaseAttr, 1));

  // Physically based plumage: dielectric diffuse + soft grazing sheen driven by
  // the PMREM sky environment (scene.environment) and direct sun/moon light.
  // envMapIntensity damps the HDR solar disc in IBL so highlights stay natural.
  // Physical plumage: dielectric diffuse + grazing sheen from the PMREM sky
  // environment (scene.environment), plus GLSL feather detail and sun backlight.
  const birdMat = new THREE.MeshPhysicalMaterial({
    color: 0xd8dde3,
    roughness: 0.84,
    metalness: 0.0,
    sheen: 0.42,
    sheenRoughness: 0.70,
    sheenColor: new THREE.Color(0xfff4e2),
    envMapIntensity: 0.85,
    side: THREE.DoubleSide,
  });
  const birdSunDir = new THREE.Vector3(-0.6, 0.15, 0.78).normalize();
  const birdSunColor = new THREE.Color(1.0, 0.7, 0.4);
  birdMat.onBeforeCompile = (shader) => {
    shader.uniforms.uBirdTime = { value: 0 };
    shader.uniforms.uBirdSunDir = { value: birdSunDir.clone() };
    shader.uniforms.uBirdSunColor = { value: birdSunColor.clone() };
    birdMat.userData.shader = shader;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute float aPhase;\nuniform float uBirdTime;\nvarying float vBirdX;\nvarying float vBirdZ;\nvarying float vBirdTone;`)
      .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        float bSpeed = 3.8 + fract(aPhase * 0.318) * 1.4;
        float t = uBirdTime * bSpeed + aPhase;
        // Mostly gliding, occasional slow flap burst.
        float glide = smoothstep(-0.15, 0.35, sin(uBirdTime * 0.22 + aPhase * 1.7));
        float flapAmp = mix(1.0, 0.08, glide);
        float flap = sin(t) * flapAmp;
        float ax = abs(transformed.x);
        float mid = smoothstep(0.18, 0.55, ax);
        float tip = smoothstep(0.62, 1.08, ax);
        // Gull wing pose: inner wing slightly raised, outer wing/tips do the motion.
        float baseDihedral = 0.10 * ax;
        transformed.y += baseDihedral;
        transformed.y += flap * (0.10 * mid + 0.32 * tip) * ax;
        transformed.z += flap * tip * 0.06 * ax; // slight sweep when flapping
        // subtle body bob
        transformed.y += sin(t * 0.9) * (1.0 - mid) * 0.006;
        vBirdX = ax;
        vBirdZ = transformed.z;
        vBirdTone = fract(aPhase * 0.1591549);
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform vec3 uBirdSunDir;\nuniform vec3 uBirdSunColor;\nvarying float vBirdX;\nvarying float vBirdZ;\nvarying float vBirdTone;`)
      .replace('#include <color_fragment>', `
        #include <color_fragment>
        // Procedural gull plumage in object space: pale body, grey mantle,
        // dark primary wingtips with faint feather barring.
        float wingTip = smoothstep(0.66, 1.04, vBirdX);
        float trailing = (1.0 - smoothstep(-0.22, 0.08, vBirdZ)) * smoothstep(0.18, 0.9, vBirdX);
        float headMask = smoothstep(0.12, 0.28, vBirdZ) * (1.0 - smoothstep(0.0, 0.14, vBirdX));
        float featherBars = 0.5 + 0.5 * sin(vBirdX * 68.0 + vBirdZ * 14.0);
        vec3 tipCol = mix(vec3(0.13, 0.15, 0.19), vec3(0.25, 0.27, 0.31), featherBars * 0.32 * wingTip);
        diffuseColor.rgb = mix(diffuseColor.rgb, tipCol, clamp(wingTip * 0.95 + trailing * 0.38, 0.0, 1.0));
        diffuseColor.rgb *= mix(1.0, 0.84, headMask * 0.35);
        diffuseColor.rgb *= mix(0.94, 1.04, vBirdTone);
        // Fine plumage grain, faded by screen-space footprint to avoid shimmer
        float grainFade = 1.0 - smoothstep(0.015, 0.075, fwidth(vBirdX));
        float grain = fract(sin(dot(floor(vec2(vBirdX * 52.0, vBirdZ * 36.0)), vec2(127.1, 311.7))) * 43758.5453);
        diffuseColor.rgb *= mix(1.0, 0.94 + 0.12 * grain, grainFade);
      `)
      .replace('#include <opaque_fragment>', `
        // Thin-feather backlight: warm translucent rim when a bird crosses the low sun.
        vec3 birdSunV = normalize((viewMatrix * vec4(uBirdSunDir, 0.0)).xyz);
        float birdBack = pow(max(dot(-geometryViewDir, birdSunV), 0.0), 3.0);
        float birdRim = pow(1.0 - abs(dot(normal, geometryViewDir)), 2.0);
        float birdSunVis = smoothstep(-0.05, 0.10, uBirdSunDir.y);
        outgoingLight += uBirdSunColor * (0.09 * birdBack * (0.35 + 0.65 * birdRim) * birdSunVis);
        #include <opaque_fragment>
      `);
  };

  const birds = new THREE.InstancedMesh(birdGeo, birdMat, MAX_BIRDS);
  birds.frustumCulled = false;
  birds.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  birds.castShadow = false;
  birds.receiveShadow = false;

  const birdData = Array.from({ length: MAX_BIRDS }, () => ({
    radius: 28 + rand() * 75,
    angle: rand() * Math.PI * 2,
    speed: (0.07 + rand() * 0.10) * (rand() > 0.5 ? 1 : -1),
    height: 12 + rand() * 28,
    bob: rand() * 6.28,
    bobAmp: 0.5 + rand() * 0.9,
    scale: 0.75 + rand() * 0.45,
    bank: 0.14 + rand() * 0.08,
  }));
  for (let i = 0; i < MAX_BIRDS; i++) {
    // Slight natural variation: off-white to light grey.
    const l = 0.72 + rand() * 0.20;
    birds.setColorAt(i, new THREE.Color().setHSL(0.58, 0.02, l));
  }
  if (birds.instanceColor) birds.instanceColor.needsUpdate = true;

  const group = new THREE.Group();
  group.add(birds);
  const systems = { birds };

  let enabled = true;
  let dayActivity = 1.0;
  let activeCount = 0;

  function refreshCount() {
    // dayActivity is already 0 after sunset / all night -> birds never fly at night
    const a = THREE.MathUtils.clamp(dayActivity, 0, 1);
    activeCount = Math.min(MAX_BIRDS, Math.max(0, Math.round(params.birds * a)));
    birds.count = activeCount;
  }

  function setParam(key, value) {
    if (key in params) {
      params[key] = value;
      refreshCount();
    }
  }

  function enable(key, on) {
    if (key !== 'birds') return;
    enabled = on;
    birds.visible = on;
  }

  function setDayActivity(d) {
    dayActivity = THREE.MathUtils.clamp(d, 0, 1);
    refreshCount();
  }

  function getTotalInstances() {
    return birds.count;
  }

  function setSun(dir, color) {
    birdSunDir.copy(dir);
    if (color) birdSunColor.copy(color);
    const u = birdMat.userData.shader?.uniforms;
    if (u) {
      u.uBirdSunDir.value.copy(birdSunDir);
      u.uBirdSunColor.value.copy(birdSunColor);
    }
  }

  function update(dt, time, camera, centerPos) {
    if (!enabled) return;
    if (birdMat.userData.shader) birdMat.userData.shader.uniforms.uBirdTime.value = time;
    for (let i = 0; i < birds.count; i++) {
      const b = birdData[i];
      b.angle += b.speed * dt;
      const cx = centerPos.x + Math.cos(b.angle) * b.radius;
      const cz = centerPos.z + Math.sin(b.angle) * b.radius;
      const soar = Math.sin(time * 0.35 + b.bob) * b.bobAmp;
      const cy = b.height + soar;
      dummy.position.set(cx, cy, cz);
      forward.set(-Math.sin(b.angle) * Math.sign(b.speed), 0, Math.cos(b.angle) * Math.sign(b.speed));
      dummy.lookAt(cx + forward.x, cy + soar * 0.01, cz + forward.z);
      // Bank into the turn; a little extra when climbing/descending.
      const bank = -Math.sign(b.speed) * (b.bank + Math.cos(time * 0.35 + b.bob) * 0.04);
      dummy.rotateZ(bank);
      dummy.rotateX(-0.04 + Math.cos(time * 0.35 + b.bob) * 0.015);
      dummy.scale.setScalar(b.scale * params.birdSize);
      dummy.updateMatrix();
      birds.setMatrixAt(i, dummy.matrix);
    }
    birds.instanceMatrix.needsUpdate = true;
  }

  refreshCount();

  return { group, setParam, enable, update, getTotalInstances, setDayActivity, setSun, systems, params };
}
