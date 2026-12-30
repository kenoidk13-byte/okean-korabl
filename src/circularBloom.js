import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

// Isotropic radial-disc bloom: no separable x/y blur and no coarse mip pyramid,
// so a point light source (sun, moon, specular glint) always gets a round halo.
// Both blur passes run at quarter resolution -> ~2 full-res fetches per pixel,
// fast enough to stay comfortably inside a 60 Hz frame budget.
const QUAD_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const BRIGHT_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tDiffuse;
uniform float uThreshold;
uniform float uKnee;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tDiffuse, vUv).rgb;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float soft = clamp(l - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  soft = soft * soft / (4.0 * uKnee + 1e-5);
  float w = max(soft, l - uThreshold) / max(l, 1e-5);
  gl_FragColor = vec4(c * w, 1.0);
}
`;

// Golden-angle spiral over a disc -> circular Gaussian-like kernel, no axis bias.
const BLUR_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tDiffuse;
uniform vec2 uTexel;
uniform float uRadius;
varying vec2 vUv;
void main() {
  const int N = 16;
  vec3 acc = texture2D(tDiffuse, vUv).rgb * 0.9;
  float wsum = 0.9;
  for (int i = 0; i < N; i++) {
    float fi = float(i);
    float a = fi * 2.39996323;
    float r = sqrt((fi + 0.5) / float(N));
    vec2 off = vec2(cos(a), sin(a)) * (r * uRadius) * uTexel;
    float w = exp(-2.4 * r * r);
    acc += texture2D(tDiffuse, vUv + off).rgb * w;
    wsum += w;
  }
  gl_FragColor = vec4(acc / wsum, 1.0);
}
`;

const COMPOSITE_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tDiffuse;
uniform sampler2D tTight;
uniform sampler2D tWide;
uniform float uStrength;
varying vec2 vUv;
void main() {
  vec3 base = texture2D(tDiffuse, vUv).rgb;
  vec3 glow = texture2D(tTight, vUv).rgb * 0.62 + texture2D(tWide, vUv).rgb * 0.38;
  gl_FragColor = vec4(base + glow * uStrength, 1.0);
}
`;

export class CircularBloomPass extends Pass {
  constructor(width, height, strength = 0.55, radius = 0.55, threshold = 1.4) {
    super();
    this.strength = strength;
    this.radius = radius;
    this.threshold = threshold;
    this.needsSwap = true;

    const opts = {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    };
    this.rtBright = new THREE.WebGLRenderTarget(1, 1, opts);
    this.rtTight = new THREE.WebGLRenderTarget(1, 1, opts);
    this.rtWide = new THREE.WebGLRenderTarget(1, 1, opts);

    this.brightMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uThreshold: { value: threshold },
        uKnee: { value: 0.35 },
      },
      vertexShader: QUAD_VERT,
      fragmentShader: BRIGHT_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.blurMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uTexel: { value: new THREE.Vector2(1, 1) },
        uRadius: { value: 4 },
      },
      vertexShader: QUAD_VERT,
      fragmentShader: BLUR_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.compMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tTight: { value: this.rtTight.texture },
        tWide: { value: this.rtWide.texture },
        uStrength: { value: strength },
      },
      vertexShader: QUAD_VERT,
      fragmentShader: COMPOSITE_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.fsQuad = new FullScreenQuad(null);
    this.setSize(width, height);
  }

  setSize(width, height) {
    const w4 = Math.max(1, Math.floor(width / 4));
    const h4 = Math.max(1, Math.floor(height / 4));
    this.rtBright.setSize(w4, h4);
    this.rtTight.setSize(w4, h4);
    this.rtWide.setSize(w4, h4);
    this.w4 = w4; this.h4 = h4;
  }

  render(renderer, writeBuffer, readBuffer) {
    const quad = this.fsQuad;

    // 1. Bright pass into quarter-res buffer
    this.brightMat.uniforms.tDiffuse.value = readBuffer.texture;
    this.brightMat.uniforms.uThreshold.value = this.threshold;
    quad.material = this.brightMat;
    renderer.setRenderTarget(this.rtBright);
    renderer.clear();
    quad.render(renderer);

    // 2. Tight circular blur at quarter res
    this.blurMat.uniforms.tDiffuse.value = this.rtBright.texture;
    this.blurMat.uniforms.uTexel.value.set(1 / this.w4, 1 / this.h4);
    this.blurMat.uniforms.uRadius.value = 3.2 + 3.0 * this.radius;
    quad.material = this.blurMat;
    renderer.setRenderTarget(this.rtTight);
    renderer.clear();
    quad.render(renderer);

    // 3. Wide circular blur at quarter res
    this.blurMat.uniforms.tDiffuse.value = this.rtTight.texture;
    this.blurMat.uniforms.uTexel.value.set(1 / this.w4, 1 / this.h4);
    this.blurMat.uniforms.uRadius.value = 5.0 + 5.0 * this.radius;
    renderer.setRenderTarget(this.rtWide);
    renderer.clear();
    quad.render(renderer);

    // 4. Additive composite in linear HDR space
    this.compMat.uniforms.tDiffuse.value = readBuffer.texture;
    this.compMat.uniforms.uStrength.value = this.strength;
    quad.material = this.compMat;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    if (this.clear) renderer.clear();
    quad.render(renderer);
  }
}
