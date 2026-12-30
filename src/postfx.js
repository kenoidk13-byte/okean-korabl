import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { CircularBloomPass } from './circularBloom.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

export function createPostFX(renderer, scene, camera) {
  const size = renderer.getSize(new THREE.Vector2());
  const pr = renderer.getPixelRatio();
  const rt = new THREE.WebGLRenderTarget(Math.floor(size.x * pr), Math.floor(size.y * pr), {
    type: THREE.HalfFloatType,
    samples: 4,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  });

  const composer = new EffectComposer(renderer, rt);
  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);

  // Smooth separable Gaussian bloom: perfectly round sun/moon halo with no
  // radial spokes or teeth, no square/diamond mip artifacts, and cheap on GPU.
  const bloom = new CircularBloomPass(
    new THREE.Vector2(Math.floor(size.x * pr), Math.floor(size.y * pr)),
    0.55,   // strength (driven per-frame by applyCelestialLighting)
    0.75,   // radius
    1.45    // threshold (driven per-frame by applyCelestialLighting)
  );
  composer.addPass(bloom);

  // Single final pass: ACES tone mapping + sRGB + subtle grade/grain/vignette.
  // Merging grade into OutputPass removes a full-screen HalfFloat round-trip.
  const output = new OutputPass();
  output.uniforms.uTime = { value: 0 };
  output.uniforms.uVignette = { value: 0.34 };
  output.uniforms.uGrain = { value: 0.028 };
  output.uniforms.uInvRes = { value: new THREE.Vector2(1 / (size.x * pr), 1 / (size.y * pr)) };
  // x: strength (0..1), y: reduceMul, z: spanMax (px), w: early-out min luma delta
  output.uniforms.uFxaa = { value: new THREE.Vector4(1.0, 1 / 16, 6.0, 0.035) };
  output.setSize = (w, h) => {
    if (w > 0 && h > 0) output.uniforms.uInvRes.value.set(1 / w, 1 / h);
  };
  output.material.fragmentShader = /* glsl */`
    precision highp float;

    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uVignette;
    uniform float uGrain;
    uniform vec2 uInvRes;
    uniform vec4 uFxaa;

    #include <tonemapping_pars_fragment>
    #include <colorspace_pars_fragment>

    varying vec2 vUv;

    float gradeHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

    // Display-referred color (ACES + sRGB) for perceptual edge detection
    vec3 displayColor(vec2 uv) {
      vec4 c = texture2D(tDiffuse, uv);
      #ifdef LINEAR_TONE_MAPPING
        c.rgb = LinearToneMapping(c.rgb);
      #elif defined( REINHARD_TONE_MAPPING )
        c.rgb = ReinhardToneMapping(c.rgb);
      #elif defined( CINEON_TONE_MAPPING )
        c.rgb = CineonToneMapping(c.rgb);
      #elif defined( ACES_FILMIC_TONE_MAPPING )
        c.rgb = ACESFilmicToneMapping(c.rgb);
      #elif defined( AGX_TONE_MAPPING )
        c.rgb = AgXToneMapping(c.rgb);
      #elif defined( NEUTRAL_TONE_MAPPING )
        c.rgb = NeutralToneMapping(c.rgb);
      #endif
      #ifdef SRGB_TRANSFER
        c = sRGBTransferOETF(c);
      #endif
      return c.rgb;
    }

    float fxLuma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

    // FXAA 3.11 (console / 9-tap): blends strictly along local edge direction,
    // removing stair-step teeth on rigging, sails, foam and wave crests everywhere.
    // On an axis-aligned horizontal/vertical edge the direction collapses to zero,
    // so the dead-straight horizon keeps its exact 1-pixel sharpness.
    vec3 fxaaColor(vec2 uv) {
      vec3 rgbM = displayColor(uv);
      if (uFxaa.x <= 0.001) return rgbM;

      vec3 rgbNW = displayColor(uv + vec2(-1.0, -1.0) * uInvRes);
      vec3 rgbNE = displayColor(uv + vec2( 1.0, -1.0) * uInvRes);
      vec3 rgbSW = displayColor(uv + vec2(-1.0,  1.0) * uInvRes);
      vec3 rgbSE = displayColor(uv + vec2( 1.0,  1.0) * uInvRes);

      float lNW = fxLuma(rgbNW), lNE = fxLuma(rgbNE);
      float lSW = fxLuma(rgbSW), lSE = fxLuma(rgbSE), lM = fxLuma(rgbM);
      float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
      float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
      if (lMax - lMin < max(uFxaa.w, lMax * 0.06)) return rgbM;

      vec2 dir = vec2(
        -((lNW + lNE) - (lSW + lSE)),
         ((lNW + lSW) - (lNE + lSE))
      );
      float dirReduce = max((lNW + lNE + lSW + lSE) * 0.25 * uFxaa.y, 1.0 / 128.0);
      float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
      dir = min(vec2(uFxaa.z), max(vec2(-uFxaa.z), dir * rcpDirMin)) * uInvRes;

      vec3 rgbA = 0.5 * (
        displayColor(uv + dir * (1.0 / 3.0 - 0.5)) +
        displayColor(uv + dir * (2.0 / 3.0 - 0.5)));
      vec3 rgbB = rgbA * 0.5 + 0.25 * (
        displayColor(uv + dir * (0.0 / 3.0 - 0.5)) +
        displayColor(uv + dir * (3.0 / 3.0 - 0.5)));
      float lB = fxLuma(rgbB);
      vec3 outC = ((lB < lMin) || (lB > lMax)) ? rgbA : rgbB;
      return mix(rgbM, outC, uFxaa.x);
    }

    void main() {
      // Anti-alias display-space edges first, then apply the same cinematic grade
      gl_FragColor = vec4(fxaaColor(vUv), 1.0);
      vec3 gc = gl_FragColor.rgb;
      gc = mix(gc, gc * gc * (3.0 - 2.0 * gc), 0.08);
      float gl = dot(gc, vec3(0.299, 0.587, 0.114));
      gc += (1.0 - gl) * vec3(-0.006, 0.004, 0.012);
      gc += gl * vec3(0.012, 0.004, -0.008);
      vec2 gq = vUv - 0.5;
      float gv = 1.0 - smoothstep(0.35, 0.95, length(gq) * 1.42) * uVignette;
      gc *= gv;
      float gg = (gradeHash(vUv * 1024.0 + fract(uTime) * 91.7) - 0.5) * uGrain;
      gc += gg;
      gl_FragColor = vec4(gc, 1.0);
    }`;
  composer.addPass(output);

  // Backward-compatible handle (tests/UI access postfx.grade.uniforms.uGrain / enabled)
  const grade = {
    uniforms: {
      uTime: output.uniforms.uTime,
      uVignette: output.uniforms.uVignette,
      uGrain: output.uniforms.uGrain,
    },
    get enabled() { return output.enabled; },
    set enabled(v) { output.enabled = v; },
  };

  function setSize(w, h) {
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(w, h);
  }

  // Adaptive MSAA: drop multisampling first on weak GPUs, keeping full-frame FXAA.
  function setSamples(n) {
    for (const target of [composer.renderTarget1, composer.renderTarget2]) {
      target.samples = n;
      target.dispose();
    }
    const size = renderer.getSize(new THREE.Vector2());
    setSize(size.x, size.y);
  }

  function update(time) {
    output.uniforms.uTime.value = time;
  }

  return {
    composer, bloom, grade, setSize, setSamples, update,
    get samples() { return composer.renderTarget1.samples; },
  };
}
