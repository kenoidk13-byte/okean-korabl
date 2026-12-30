import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

// Smooth separable Gaussian bloom at quarter resolution.
// Unlike a few-tap radial-disc kernel, a separable Gaussian is isotropic and
// continuous in angle around small bright sources (sun, moon, glints), so the
// halo has no radial spokes or "teeth" — and uses fewer texture fetches.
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
  // Peak-channel threshold keeps saturated sunset reds/oranges emitting bloom
  // without washing their hue toward green/white.
  float m = max(c.r, max(c.g, c.b));
  float soft = clamp(m - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  soft = soft * soft / (4.0 * uKnee + 1e-5);
  float w = max(soft, m - uThreshold) / max(m, 1e-5);
  gl_FragColor = vec4(c * w, 1.0);
}
`;

// 5-tap linear-sampled Gaussian (sigma ~2 texels at uDir = 1 texel).
const BLUR_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tDiffuse;
uniform vec2 uDir;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tDiffuse, vUv).rgb * 0.2270270270;
  c += (texture2D(tDiffuse, vUv + uDir * 1.3846153846).rgb
      + texture2D(tDiffuse, vUv - uDir * 1.3846153846).rgb) * 0.3162162162;
  c += (texture2D(tDiffuse, vUv + uDir * 3.2307692308).rgb
      + texture2D(tDiffuse, vUv - uDir * 3.2307692308).rgb) * 0.0702702703;
  gl_FragColor = vec4(c, 1.0);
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
  vec3 glow = texture2D(tTight, vUv).rgb * 0.68 + texture2D(tWide, vUv).rgb * 0.50;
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
    this.rtTemp = new THREE.WebGLRenderTarget(1, 1, opts);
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
        uDir: { value: new THREE.Vector2(1, 0) },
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
    this.rtTemp.setSize(w4, h4);
    this.rtTight.setSize(w4, h4);
    this.rtWide.setSize(w4, h4);
    this.w4 = w4; this.h4 = h4;
  }

  _blur(renderer, src, dst, dx, dy) {
    this.blurMat.uniforms.tDiffuse.value = src.texture;
    this.blurMat.uniforms.uDir.value.set(dx, dy);
    this.fsQuad.material = this.blurMat;
    renderer.setRenderTarget(dst);
    renderer.clear();
    this.fsQuad.render(renderer);
  }

  render(renderer, writeBuffer, readBuffer) {
    const quad = this.fsQuad;
    const tx = 1 / this.w4, ty = 1 / this.h4;
    const tightScale = 1.0 + 0.9 * this.radius;
    const wideScale = 2.6 + 2.2 * this.radius;

    // 1. Bright pass into quarter-res buffer
    this.brightMat.uniforms.tDiffuse.value = readBuffer.texture;
    this.brightMat.uniforms.uThreshold.value = this.threshold;
    quad.material = this.brightMat;
    renderer.setRenderTarget(this.rtBright);
    renderer.clear();
    quad.render(renderer);

    // 2. Tight round halo: H + V Gaussian
    this._blur(renderer, this.rtBright, this.rtTemp, tx * tightScale, 0);
    this._blur(renderer, this.rtTemp, this.rtTight, 0, ty * tightScale);

    // 3. Wide round halo: H + V Gaussian on the tight result
    this._blur(renderer, this.rtTight, this.rtTemp, tx * wideScale, 0);
    this._blur(renderer, this.rtTemp, this.rtWide, 0, ty * wideScale);

    // 4. Additive composite in linear HDR space
    this.compMat.uniforms.tDiffuse.value = readBuffer.texture;
    this.compMat.uniforms.uStrength.value = this.strength;
    quad.material = this.compMat;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    if (this.clear) renderer.clear();
    quad.render(renderer);
  }
}
