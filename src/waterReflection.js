import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Planar reflection renderer for the open ocean (plane y = 0).
//
// Renders only above-water geometry (birds) from a camera mirrored across the
// sea surface into an HDR RGBA target with zero alpha background, so the ocean
// shader can composite real reflected silhouettes over the analytic sky
// reflection without altering the approved sky/horizon radiance.
// ---------------------------------------------------------------------------

export function createPlanarReflection({ resolutionScale = 0.5, maxSize = 1024 } = {}) {
  const size = new THREE.Vector2();
  const target = new THREE.WebGLRenderTarget(256, 256, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
  });

  const virtualCamera = new THREE.PerspectiveCamera();
  const matrix = new THREE.Matrix4();
  const forward = new THREE.Vector3();
  const camPos = new THREE.Vector3();
  const lookPos = new THREE.Vector3();
  const upVec = new THREE.Vector3();
  const prevClear = new THREE.Color();
  let enabled = true;

  function setSize(w, h) {
    const scale = Math.min(resolutionScale, maxSize / Math.max(w, h, 1));
    const rw = Math.max(128, Math.floor(w * scale));
    const rh = Math.max(128, Math.floor(h * scale));
    if (rw !== size.x || rh !== size.y) {
      size.set(rw, rh);
      target.setSize(rw, rh);
    }
  }

  function update(renderer, camera, objects) {
    if (!enabled || !objects) return;
    camera.updateMatrixWorld();

    // Mirror camera position, look-at target and up vector about y = 0.
    camPos.setFromMatrixPosition(camera.matrixWorld);
    forward.set(0, 0, -1).applyQuaternion(camera.quaternion);
    lookPos.copy(camPos).add(forward);
    upVec.set(0, 1, 0).applyQuaternion(camera.quaternion);

    virtualCamera.fov = camera.fov;
    virtualCamera.aspect = camera.aspect;
    virtualCamera.near = camera.near;
    virtualCamera.far = camera.far;
    virtualCamera.projectionMatrix.copy(camera.projectionMatrix);
    virtualCamera.position.set(camPos.x, -camPos.y, camPos.z);
    virtualCamera.up.set(upVec.x, -upVec.y, upVec.z);
    virtualCamera.lookAt(lookPos.x, -lookPos.y, lookPos.z);
    virtualCamera.updateMatrixWorld();
    matrix.multiplyMatrices(virtualCamera.projectionMatrix, virtualCamera.matrixWorldInverse);

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevAlpha = renderer.getClearAlpha();
    renderer.getClearColor(prevClear);

    renderer.setRenderTarget(target);
    renderer.autoClear = true;
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.render(objects, virtualCamera);

    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(prevClear, prevAlpha);
    renderer.autoClear = prevAutoClear;
  }

  return {
    update,
    setSize,
    setEnabled(v) { enabled = !!v; },
    get enabled() { return enabled; },
    get texture() { return target.texture; },
    get matrix() { return matrix; },
    get width() { return size.x; },
    get height() { return size.y; },
  };
}
