import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

// Smooth separable Gaussian bloom across three scales (1/4, 1/8, 1/16 res).
// Tent downsampling + unit-stride Gaussian passes keep a small bright disc
// radially symmetric at every scale: no square/diamond blocks, no axis-aligned
// stripes or "teeth" around the sun and moon.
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

// 4-tap tent downsample (bilinear samples at +/- half a destination texel).
// Averaging overlapping 2x2 bilinear footprints gives a [1,2,1]x[1,2,1] tent
// that never aliases a small bright disc into a square texel.
const DOWN_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tDiffuse;
uniform vec2 uStep;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tDiffuse, vUv + vec2(-uStep.x, -uStep.y)).rgb;
  c += texture2D(tDiffuse, vUv + vec2( uStep.x, -uStep.y)).rgb;
  c += texture2D(tDiffuse, vUv + vec2(-uStep.x,  uStep.y)).rgb;
  c += texture2D(tDiffuse, vUv + vec2( uStep.x,  uStep.y)).rgb;
  gl_FragColor = vec4(c * 0.25, 1.0);
}
`;

// 5-tap linear-sampled Gaussian at unit texel stride (sigma ~2 texels).
// Unit stride never skips source samples, so the result stays circular.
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
uniform sampler2D tMid;
uniform sampler2D tWide;
uniform float uStrength;
varying vec2 vUv;
void main() {
  vec3 base = texture2D(tDiffuse, vUv).rgb;
  vec3 glow = texture2D(tTight, vUv).rgb * 0.48
            + texture2D(tMid, vUv).rgb * 0.62
            + texture2D(tWide, vUv).rgb * 0.72;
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
    this.rtDown8 = new THREE.WebGLRenderTarget(1, 1, opts);
    this.rtTemp8 = new THREE.WebGLRenderTarget(1, 1, opts);
    this.rtMid = new THREE.WebGLRenderTarget(1, 1, opts);
    this.rtDown16 = new THREE.WebGLRenderTarget(1, 1, opts);
    this.rtTemp16 = new THREE.WebGLRenderTarget(1, 1, opts);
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
    this.downMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uStep: { value: new THREE.Vector2() },
      },
      vertexShader: QUAD_VERT,
      fragmentShader: DOWN_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.blurMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uDir: { value: new THREE.Vector2() },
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
        tMid: { value: this.rtMid.texture },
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
    const w8 = Math.max(1, Math.floor(width / 8));
    const h8 = Math.max(1, Math.floor(height / 8));
    const w16 = Math.max(1, Math.floor(width / 16));
    const h16 = Math.max(1, Math.floor(height / 16));
    this.rtBright.setSize(w4, h4);
    this.rtTemp.setSize(w4, h4);
    this.rtTight.setSize(w4, h4);
    this.rtDown8.setSize(w8, h8);
    this.rtTemp8.setSize(w8, h8);
    this.rtMid.setSize(w8, h8);
    this.rtDown16.setSize(w16, h16);
    this.rtTemp16.setSize(w16, h16);
    this.rtWide.setSize(w16, h16);
    this.w4 = w4; this.h4 = h4;
    this.w8 = w8; this.h8 = h8;
    this.w16 = w16; this.h16 = h16;
  }

  _pass(renderer, material, dst) {
    this.fsQuad.material = material;
    renderer.setRenderTarget(dst);
    renderer.clear();
    this.fsQuad.render(renderer);
  }

  _down(renderer, src, dst, tx, ty) {
    this.downMat.uniforms.tDiffuse.value = src.texture;
    this.downMat.uniforms.uStep.value.set(tx * 0.5, ty * 0.5);
    this._pass(renderer, this.downMat, dst);
  }

  _blur(renderer, src, dst, dx, dy) {
    this.blurMat.uniforms.tDiffuse.value = src.texture;
    this.blurMat.uniforms.uDir.value.set(dx, dy);
    this._pass(renderer, this.blurMat, dst);
  }

  render(renderer, writeBuffer, readBuffer) {
    const quad = this.fsQuad;
    const tx4 = 1 / this.w4, ty4 = 1 / this.h4;
    const tx8 = 1 / this.w8, ty8 = 1 / this.h8;
    const tx16 = 1 / this.w16, ty16 = 1 / this.h16;

    // 1. Bright pass into quarter-res buffer
    this.brightMat.uniforms.tDiffuse.value = readBuffer.texture;
    this.brightMat.uniforms.uThreshold.value = this.threshold;
    this._pass(renderer, this.brightMat, this.rtBright);

    // 2. Tight halo at 1/4 res
    this._blur(renderer, this.rtBright, this.rtTemp, tx4, 0);
    this._blur(renderer, this.rtTemp, this.rtTight, 0, ty4);

    // 3. Mid halo at 1/8 res (tent downsample + Gaussian)
    this._down(renderer, this.rtTight, this.rtDown8, tx8, ty8);
    this._blur(renderer, this.rtDown8, this.rtTemp8, tx8, 0);
    this._blur(renderer, this.rtTemp8, this.rtMid, 0, ty8);

    // 4. Broad halo at 1/16 res (two unit-stride iterations -> round, wide spread)
    this._down(renderer, this.rtMid, this.rtDown16, tx16, ty16);
    this._blur(renderer, this.rtDown16, this.rtTemp16, tx16, 0);
    this._blur(renderer, this.rtTemp16, this.rtWide, 0, ty16);
    this._blur(renderer, this.rtWide, this.rtTemp16, tx16 * 1.4, 0);
    this._blur(renderer, this.rtTemp16, this.rtWide, 0, ty16 * 1.4);

    // 5. Additive composite in linear HDR space
    this.compMat.uniforms.tDiffuse.value = readBuffer.texture;
    this.compMat.uniforms.uStrength.value = this.strength;
    quad.material = this.compMat;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    if (this.clear) renderer.clear();
    quad.render(renderer);
  }
}
