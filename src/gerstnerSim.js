import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Real-time Gerstner wave simulation (wind-driven spectral energy balance).
//
// Each of the SIM_COUNT trochoidal components has wavevector k, deep-water
// dispersion omega = sqrt(g * k), amplitude A and steepness Q. Instead of fixed
// sine amplitudes, the simulation integrates a wave-energy balance ODE per
// component: wind input proportional to wind stress and wind-wave alignment,
// minus viscous/nonlinear dissipation, with a saturation cap. Wind itself
// evolves via a slow gust process, so the Gerstner spectrum breathes and never
// repeats periodically — real stateful dynamics on top of the approved swell.
//
// Steepness is normalized so sum(Q_i * k_i * A_i) <= 1: Gerstner crests never
// self-intersect (no looping trochoids).
// ---------------------------------------------------------------------------

const G = 9.81;
const SIM_COUNT = 8;

// Spectral bands: long swell -> short wind chop, with directional spread around
// the prevailing wind. Wavelengths overlap the existing 12-wave bank to add
// natural beating/interference rather than a separate visual layer.
const BANDS = [
  { wavelength: 56.0, angle:  0.52, steepness: 0.20, sat: 0.210 },
  { wavelength: 34.0, angle: -0.44, steepness: 0.19, sat: 0.150 },
  { wavelength: 21.0, angle:  1.02, steepness: 0.18, sat: 0.102 },
  { wavelength: 13.5, angle: -1.18, steepness: 0.17, sat: 0.070 },
  { wavelength:  9.2, angle:  2.14, steepness: 0.16, sat: 0.048 },
  { wavelength:  6.0, angle: -2.42, steepness: 0.15, sat: 0.033 },
  { wavelength:  3.8, angle:  0.88, steepness: 0.14, sat: 0.020 },
  { wavelength:  2.3, angle: -0.16, steepness: 0.13, sat: 0.013 },
];

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createGerstnerSimulation({ windAngle = 0.35, seed = 20270101 } = {}) {
  const rand = mulberry(seed);
  const comps = BANDS.map((b) => {
    const k = (Math.PI * 2) / b.wavelength;
    return {
      k,
      omega: Math.sqrt(G * k),
      angle: b.angle + (rand() - 0.5) * 0.16,
      steepness: b.steepness,
      sat: b.sat,
      phaseJitter: (rand() - 0.5) * 0.4,
      // Start near equilibrium so the first frame already looks natural
      energy: b.sat * b.sat * 0.5,
    };
  });

  // Packed uniforms consumed by the ocean vertex shader
  const dir = Array.from({ length: SIM_COUNT }, () => new THREE.Vector2());
  const params = Array.from({ length: SIM_COUNT }, () => new THREE.Vector4());

  const wind = new THREE.Vector2(Math.cos(windAngle), Math.sin(windAngle));
  let gust = 0;
  let gustVel = 0;
  let time = 0;

  function bake() {
    let qSum = 0;
    for (let i = 0; i < SIM_COUNT; i++) {
      const c = comps[i];
      const amp = Math.sqrt(Math.max(2 * c.energy, 0));
      dir[i].set(Math.cos(c.angle), Math.sin(c.angle));
      // Store k, amplitude, steepness Q, omega
      params[i].set(c.k, amp, c.steepness, c.omega);
      qSum += c.steepness * c.k * amp;
    }
    // Trochoid no-looping guard: scale steepness if the total Jacobian exceeds 1
    if (qSum > 1.0) {
      for (let i = 0; i < SIM_COUNT; i++) params[i].z /= qSum;
    }
  }
  bake();

  function update(dt) {
    const step = THREE.MathUtils.clamp(dt, 0, 0.05);
    time += step;

    // Slow gust process (damped random walk) modulates wind stress smoothly
    const target = 0.35 * Math.sin(time * 0.17) + 0.22 * Math.sin(time * 0.061 + 1.3);
    gustVel += ((target - gust) * 1.4 - gustVel * 1.8) * step;
    gust += gustVel * step;
    const stress = 1.0 + gust;

    const wx = Math.cos(windAngle + gust * 0.11);
    const wz = Math.sin(windAngle + gust * 0.11);
    wind.set(wx, wz);

    for (let i = 0; i < SIM_COUNT; i++) {
      const c = comps[i];
      const dx = Math.cos(c.angle), dz = Math.sin(c.angle);
      const align = Math.max(dx * wx + dz * wz, 0.0);
      const eMax = c.sat * c.sat * 0.5 * (0.72 + 0.56 * stress);
      const growth = 0.085 * stress * (0.25 + 0.75 * align) * Math.max(0.0, 1.0 - c.energy / eMax);
      const diss = (0.032 + 0.0008 * c.k) * c.omega * c.energy;
      c.energy = THREE.MathUtils.clamp(c.energy + (growth - diss) * step, 0, eMax);
    }
    bake();
  }

  return {
    count: SIM_COUNT,
    dir,
    params,
    wind,
    update,
    get gust() { return gust; },
  };
}
