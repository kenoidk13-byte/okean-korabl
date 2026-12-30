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
  const geo = new THREE.BufferGeometry();
  const verts = [
    0, 0, 0.35,   -0.09, -0.04, -0.32,   0.09, -0.04, -0.32,
    0, 0, 0.12,   -0.85, 0.03, -0.05,   -0.08, -0.02, -0.18,
    0, 0, 0.12,    0.08, -0.02, -0.18,   0.85, 0.03, -0.05,
  ];
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  return geo;
}

export function createInstancing() {
  const rand = mulberry(20261230);
  const dummy = new THREE.Object3D();
  const tmpV = new THREE.Vector3();

  const params = { birds: 42, birdSize: 1.0 };

  const birdGeo = makeBirdGeometry();
  const phaseAttr = new Float32Array(MAX_BIRDS);
  for (let i = 0; i < MAX_BIRDS; i++) phaseAttr[i] = rand() * Math.PI * 2;
  birdGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phaseAttr, 1));

  const birdMat = new THREE.MeshStandardMaterial({
    color: 0x2b343e, roughness: 0.85, side: THREE.DoubleSide,
  });
  birdMat.onBeforeCompile = (shader) => {
    shader.uniforms.uBirdTime = { value: 0 };
    birdMat.userData.shader = shader;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute float aPhase;\nuniform float uBirdTime;`)
      .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        float flap = sin(uBirdTime * 6.5 + aPhase);
        transformed.y += abs(transformed.x) * flap * 0.55;
      `);
  };

  const birds = new THREE.InstancedMesh(birdGeo, birdMat, MAX_BIRDS);
  birds.frustumCulled = false;
  birds.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  birds.castShadow = false;

  const birdData = Array.from({ length: MAX_BIRDS }, () => ({
    radius: 24 + rand() * 58,
    angle: rand() * Math.PI * 2,
    speed: (0.11 + rand() * 0.14) * (rand() > 0.5 ? 1 : -1),
    height: 11 + rand() * 24,
    bob: rand() * 6.28,
    scale: 0.75 + rand() * 0.6,
  }));
  for (let i = 0; i < MAX_BIRDS; i++) {
    birds.setColorAt(i, new THREE.Color().setHSL(0.58, 0.12, 0.55 + rand() * 0.25));
  }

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

  function update(dt, time, camera, centerPos) {
    if (!enabled) return;
    if (birdMat.userData.shader) birdMat.userData.shader.uniforms.uBirdTime.value = time;
    for (let i = 0; i < birds.count; i++) {
      const b = birdData[i];
      b.angle += b.speed * dt;
      const cx = centerPos.x + Math.cos(b.angle) * b.radius;
      const cz = centerPos.z + Math.sin(b.angle) * b.radius;
      const cy = b.height + Math.sin(time * 0.7 + b.bob) * 1.6;
      dummy.position.set(cx, cy, cz);
      tmpV.set(-Math.sin(b.angle) * Math.sign(b.speed), 0, Math.cos(b.angle) * Math.sign(b.speed));
      dummy.lookAt(cx + tmpV.x, cy, cz + tmpV.z);
      dummy.rotateZ(-Math.sign(b.speed) * 0.22);
      dummy.scale.setScalar(b.scale * params.birdSize);
      dummy.updateMatrix();
      birds.setMatrixAt(i, dummy.matrix);
    }
    birds.instanceMatrix.needsUpdate = true;
  }

  refreshCount();

  return { group, setParam, enable, update, getTotalInstances, setDayActivity, systems, params };
}
