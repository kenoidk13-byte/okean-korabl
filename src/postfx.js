import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { CircularBloomPass } from './circularBloom.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uVignette: { value: 0.34 },
    uGrain: { value: 0.028 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    precision highp float;
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uVignette;
    uniform float uGrain;
    varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      // Soft cinematic contrast curve
      c = mix(c, c * c * (3.0 - 2.0 * c), 0.08);
      // Subtle teal shadows / warm highlights split-tone
      float l = dot(c, vec3(0.299, 0.587, 0.114));
      c += (1.0 - l) * vec3(-0.006, 0.004, 0.012);
      c += l * vec3(0.012, 0.004, -0.008);
      // Vignette
      vec2 q = vUv - 0.5;
      float v = 1.0 - smoothstep(0.35, 0.95, length(q) * 1.42) * uVignette;
      c *= v;
      // Fine film grain
      float g = (hash(vUv * 1024.0 + fract(uTime) * 91.7) - 0.5) * uGrain;
      c += g;
      gl_FragColor = vec4(c, 1.0);
    }
  `,
};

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

  const bloom = new CircularBloomPass(
    Math.floor(size.x * pr),
    Math.floor(size.y * pr),
    0.55,   // strength
    0.55,   // radius (isotropic circular disc blur, no square halo)
    1.45    // threshold (only HDR emissive sources bloom)
  );
  composer.addPass(bloom);

  const output = new OutputPass();
  composer.addPass(output);

  const grade = new ShaderPass(GradeShader);
  composer.addPass(grade);

  function setSize(w, h) {
    composer.setSize(w, h);
    const pr = renderer.getPixelRatio();
    bloom.setSize(Math.floor(w * pr), Math.floor(h * pr));
  }

  function update(time) {
    grade.uniforms.uTime.value = time;
  }

  return { composer, bloom, grade, setSize, update };
}
