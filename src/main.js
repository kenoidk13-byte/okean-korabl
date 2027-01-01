import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createSky, skyPaletteJS, skyMoonVisJS } from './sky.js?v=20270101_scattering';
import { createVolumetricLighting } from './volumetric.js?v=20270101_single_horizon';
import { createOcean } from './ocean.js?v=20270101_no_teeth';
import { createPlanarReflection } from './waterReflection.js?v=20270101_water_optics';
import { createGerstnerSimulation } from './gerstnerSim.js?v=20270101_gerstner_sim';
import { createInstancing } from './instancing.js?v=20270101_feather_glsl';
import { createPostFX } from './postfx.js';
import { createOceanSound } from './sound.js';

const $ = (id) => document.getElementById(id);

function sstep(x, a, b) {
  const t = THREE.MathUtils.clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}
function lerp(a, b, t) { return a + (b - a) * t; }

// Non-overlapping smoothstep interpolation over sorted knots
function sampleStops(x, xs, cols, out) {
  const n = xs.length;
  if (x <= xs[0]) return out.setRGB(cols[0][0], cols[0][1], cols[0][2]);
  if (x >= xs[n - 1]) return out.setRGB(cols[n - 1][0], cols[n - 1][1], cols[n - 1][2]);
  for (let i = 0; i < n - 1; i++) {
    if (x <= xs[i + 1]) {
      const t = sstep(x, xs[i], xs[i + 1]);
      return out.setRGB(
        lerp(cols[i][0], cols[i + 1][0], t),
        lerp(cols[i][1], cols[i + 1][1], t),
        lerp(cols[i][2], cols[i + 1][2], t)
      );
    }
  }
  return out.setRGB(1, 1, 1);
}

// ---------------------------------------------------------------------------
// Renderer / scene / camera
// ---------------------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({
  antialias: false,
  powerPreference: 'high-performance',
  stencil: false,
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = false; // open ocean + birds only: no shadow casters
renderer.info.autoReset = false;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x6d7c88, 0.0008);

const camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 0.25, 4200);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.055;
controls.minDistance = 10;
controls.maxDistance = 220;
controls.enablePan = false;
controls.enableZoom = false;
// Кадр зафиксирован по вертикали: мышь и касание вращают панораму только на 360°
// по горизонтали, без наклона вверх/вниз. Не трогаем min/maxPolarAngle, чтобы
// кинематографические перелёты камеры к Солнцу/Луне не дёргались по завершении.
// Прямое отключение _rotateUp перекрывает все пути (мышь, тач, инерция демпфирования).
controls._rotateUp = () => {};
controls.minAzimuthAngle = -Infinity;
controls.maxAzimuthAngle = Infinity;
// Auto-camera tracks the Sun/Moon azimuth along the real day/night arc
// (set below in animate); no independent pan that could fight the solar transit.
controls.autoRotate = false;

// ---------------------------------------------------------------------------
// Lights: separate smooth Sun and Moon directional lights (no handoff jumps)
// ---------------------------------------------------------------------------
const sunDir = new THREE.Vector3(0, 0.3, 1).normalize();
const moonDir = new THREE.Vector3(0, 0.4, -1).normalize();
const sunColor = new THREE.Color(1.0, 0.7, 0.4);
const oceanSunColor = new THREE.Color();
const moonKeyColor = new THREE.Color(0.50, 0.66, 1.0);

const sunLight = new THREE.DirectionalLight(0xffc78a, 3.0);
sunLight.castShadow = false;
scene.add(sunLight, sunLight.target);

const moonLight = new THREE.DirectionalLight(0x88aaff, 0.0);
moonLight.castShadow = false;
scene.add(moonLight, moonLight.target);

const hemi = new THREE.HemisphereLight(0x8fb6cf, 0x1d2b30, 0.6);
scene.add(hemi);
const fill = new THREE.DirectionalLight(0x4a7cb8, 0.2);
fill.position.set(-25, 20, -30);
scene.add(fill);

const sky = createSky();
scene.add(sky.mesh);

const volumetric = createVolumetricLighting({ sunDir, moonDir, sunColor });
scene.add(volumetric.mesh);

// ---------------------------------------------------------------------------
// World (open ocean — no ship, no rocks, no debris)
// ---------------------------------------------------------------------------
const ocean = createOcean({ sunDir, sunColor });
scene.add(ocean.mesh);

const gerstner = createGerstnerSimulation();
if (ocean.setGerstnerSim) ocean.setGerstnerSim(gerstner, 1.0);

const inst = createInstancing();
scene.add(inst.group);

const planarReflection = createPlanarReflection({ resolutionScale: 0.5, maxSize: 1024 });
planarReflection.setSize(window.innerWidth, window.innerHeight);

const oceanSound = createOceanSound();

const postfx = createPostFX(renderer, scene, camera);

// ---------------------------------------------------------------------------
// Celestial mechanics (North Atlantic, latitude 41.7° N, spring).
// World azimuth rotated so sunset happens straight ahead of the default view.
// ---------------------------------------------------------------------------
const LOCATION = { latitude: 41.7, longitude: -70.0, dayOfYear: 108 }; // North Atlantic, 18 April
const LAT = THREE.MathUtils.degToRad(LOCATION.latitude);
// Cooper's equation: real solar declination from the calendar date
// (dayOfYear 108 -> +10.51°, preserving the approved solar arc).
const SUN_DEC = THREE.MathUtils.degToRad(23.45) *
  Math.sin(THREE.MathUtils.degToRad((360 * (284 + LOCATION.dayOfYear)) / 365));
const MOON_DEC = THREE.MathUtils.degToRad(-28.0);
const MOON_HA_OFFSET = 3.011; // moon near meridian (full moon) around 00:30 local

function sunAltitudeSin(hour) {
  const H = ((hour - 12) / 12) * Math.PI;
  return Math.sin(LAT) * Math.sin(SUN_DEC) + Math.cos(LAT) * Math.cos(SUN_DEC) * Math.cos(H);
}
function hourAngleForAltitude(altDeg) {
  const h = THREE.MathUtils.degToRad(altDeg);
  const c = (Math.sin(h) - Math.sin(LAT) * Math.sin(SUN_DEC)) / (Math.cos(LAT) * Math.cos(SUN_DEC));
  return Math.acos(THREE.MathUtils.clamp(c, -1, 1));
}
const H0 = hourAngleForAltitude(0);
const H_CIVIL = hourAngleForAltitude(-6); // civil twilight: solar center 6° below horizon
const SUNRISE_H = 12 - (H0 * 12) / Math.PI;
const SUNSET_H = 12 + (H0 * 12) / Math.PI;
const CIVIL_DAWN_H = 12 - (H_CIVIL * 12) / Math.PI;
const CIVIL_DUSK_H = 12 + (H_CIVIL * 12) / Math.PI;
const UP_AXIS = new THREE.Vector3(0, 1, 0);

function celestialLocal(hourAngle, dec, out) {
  const sinAlt = Math.sin(LAT) * Math.sin(dec) + Math.cos(LAT) * Math.cos(dec) * Math.cos(hourAngle);
  const U = THREE.MathUtils.clamp(sinAlt, -1, 1);
  const E = -Math.cos(dec) * Math.sin(hourAngle);
  const N = Math.sin(dec) * Math.cos(LAT) - Math.cos(dec) * Math.sin(LAT) * Math.cos(hourAngle);
  return out.set(E, U, -N).normalize();
}

const WORLD_ROT = (() => {
  const v = celestialLocal(H0, SUN_DEC, new THREE.Vector3());
  const phiS = Math.atan2(v.z, v.x);
  const phiT = Math.atan2(0.774, -0.633);
  return phiS - phiT;
})();

function sunAtHour(hour, out) {
  const H = ((hour - 12) / 12) * Math.PI;
  return celestialLocal(H, SUN_DEC, out).applyAxisAngle(UP_AXIS, WORLD_ROT).normalize();
}
function moonAtHour(hour, out) {
  const H = ((hour - 12) / 12) * Math.PI;
  return celestialLocal(H + MOON_HA_OFFSET, MOON_DEC, out).applyAxisAngle(UP_AXIS, WORLD_ROT).normalize();
}
function computeCelestials(hour) {
  sunAtHour(hour, sunDir);
  moonAtHour(hour, moonDir);
}

// ---------------------------------------------------------------------------
// Camera azimuth schedule: the view pans SLOWER than the sky, so the Sun and
// Moon visibly rise on the left, arc across the frame and set on the right
// instead of being pinned to the centre by an azimuth-locked chase camera.
// Handoffs between sunset and moonrise / moonset and sunrise are smooth, never
// a 180-degree whip at twilight. Camera height, pitch and horizon are fixed.
// ---------------------------------------------------------------------------
const _tmpDir = new THREE.Vector3();
const azOf = (fn, h) => Math.atan2(fn(h, _tmpDir).x, fn(h, _tmpDir).z);
const angleDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const smooth01 = (t) => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); };

function findAltitudeCrossing(fn, from, to, rising) {
  const steps = 240;
  let prev = fn(from, _tmpDir).y;
  for (let i = 1; i <= steps; i++) {
    const h = from + ((to - from) * i) / steps;
    const y = fn(h, _tmpDir).y;
    if (rising ? prev <= 0 && y > 0 : prev >= 0 && y < 0) {
      return from + ((to - from) * (i - 1 + prev / (prev - y))) / steps;
    }
    prev = y;
  }
  return rising ? to : from;
}

const MOONRISE_H = findAltitudeCrossing(moonAtHour, 18, 22, true);
const MOONSET_H = findAltitudeCrossing(moonAtHour, 3, 6, false);
const MOON_FOLLOW_END_H = MOONSET_H - 2.5;
const SUNRISE_AZ = azOf(sunAtHour, SUNRISE_H);
const SUNSET_AZ = azOf(sunAtHour, SUNSET_H);
const MOONRISE_AZ = azOf(moonAtHour, MOONRISE_H);
const MOON_HANDOFF_AZ = azOf(moonAtHour, MOON_FOLLOW_END_H);

function desiredCameraAzimuth(hour) {
  const h = ((hour % 24) + 24) % 24;
  const DAY_LEAD = 0.38;   // ~22 deg: sun rises left of centre, sets right of centre
  const NIGHT_LEAD = 0.35; // ~20 deg: same for the moon
  if (h >= SUNRISE_H && h <= SUNSET_H) {
    const p = (h - SUNRISE_H) / (SUNSET_H - SUNRISE_H);
    return azOf(sunAtHour, h) + THREE.MathUtils.lerp(-DAY_LEAD, DAY_LEAD, p);
  }
  if (h > SUNSET_H && h < MOONRISE_H) {
    const from = SUNSET_AZ + DAY_LEAD;
    const to = MOONRISE_AZ - NIGHT_LEAD;
    return from + angleDiff(to, from) * smooth01((h - SUNSET_H) / (MOONRISE_H - SUNSET_H));
  }
  const nightEnd = MOON_FOLLOW_END_H + 24;
  if (h >= MOONRISE_H || h <= MOON_FOLLOW_END_H) {
    const hn = h >= MOONRISE_H ? h : h + 24;
    const p = (hn - MOONRISE_H) / (nightEnd - MOONRISE_H);
    return azOf(moonAtHour, hn) + THREE.MathUtils.lerp(-NIGHT_LEAD, NIGHT_LEAD, p);
  }
  // Pre-dawn handoff: moon sets out of frame on the right while the view turns
  // gently toward the sunrise azimuth before the disc clears the sea.
  const from = MOON_HANDOFF_AZ + NIGHT_LEAD;
  const to = SUNRISE_AZ - DAY_LEAD;
  return from + angleDiff(to, from) * smooth01((h - MOON_FOLLOW_END_H) / (SUNRISE_H - MOON_FOLLOW_END_H));
}

// Smooth solar color vs altitude (red-orange on horizon -> warm gold -> white)
const SUN_H_XS = [-0.03, 0.015, 0.07, 0.18, 0.45];
const SUN_H_COLS = [
  [1.0, 0.27, 0.06],
  [1.0, 0.43, 0.12],
  [1.0, 0.61, 0.25],
  [1.0, 0.80, 0.52],
  [1.0, 0.96, 0.88],
];

const foamLightCol = new THREE.Color();
const _skyTint = new THREE.Color();
let currentSunH = 0.15;

function applyCelestialLighting() {
  const sunH = sunDir.y;
  currentSunH = sunH;
  const pal = skyPaletteJS(sunH);

  sampleStops(sunH, SUN_H_XS, SUN_H_COLS, sunColor);
  // Direct sunlight follows the visible solar disc: atmospheric attenuation as
  // the sun lowers, then extinction exactly as the disc crosses the horizon.
  const sunOccl = sstep(sunH, -0.026, 0.026);
  const airMass = 0.55 + 0.45 * sstep(sunH, 0.02, 0.28);
  const sunKeyI = sunOccl * airMass * 3.3;
  oceanSunColor.copy(sunColor).multiplyScalar(sstep(sunH, -0.026, 0.026));

  sunLight.position.copy(sunDir).multiplyScalar(95);
  sunLight.color.copy(sunColor);
  sunLight.intensity = sunKeyI;

  // Lunar illumination fraction (0 = new moon, 1 = full moon)
  const phaseIllum = THREE.MathUtils.clamp(0.5 - 0.5 * sunDir.dot(moonDir), 0, 1);
  const moonVis = skyMoonVisJS(sunH, moonDir.y);
  const nightDark = 1 - sstep(sunH, -0.17, -0.02);
  const moonStrength = moonVis * nightDark * (0.35 + 0.65 * phaseIllum);
  const moonKeyI = moonVis * nightDark * phaseIllum * 0.42;

  moonLight.position.copy(moonDir).multiplyScalar(95);
  moonLight.color.copy(moonKeyColor);
  moonLight.intensity = moonKeyI;

  // Ambient sky tint follows real sky palette continuously
  const mixAmt = 0.55;
  const ar = lerp(pal.zenith[0], pal.horizon[0], mixAmt);
  const ag = lerp(pal.zenith[1], pal.horizon[1], mixAmt);
  const ab = lerp(pal.zenith[2], pal.horizon[2], mixAmt);
  const mx = Math.max(ar, ag, ab, 1e-5);
  hemi.color.setRGB((ar / mx) * 0.92, (ag / mx) * 0.92, (ab / mx) * 0.92);
  lerpColorFromArray(hemi.groundColor, [0.015, 0.025, 0.05], [0.13, 0.19, 0.23], sstep(sunH, -0.08, 0.35));
  hemi.intensity = 0.10 + 0.14 * sstep(sunH, -0.16, -0.02) + 0.72 * sstep(sunH, -0.04, 0.35);

  fill.intensity = 0.02 + 0.24 * sstep(sunH, -0.06, 0.35);

  // Scene fog for birds matches horizon haze continuously
  scene.fog.color.setRGB(pal.horizon[0], pal.horizon[1], pal.horizon[2]);

  // Exposure and bloom adapt smoothly (no jumps between phases)
  const dayW = sstep(sunH, -0.08, 0.32);
  renderer.toneMappingExposure = lerp(1.15, 0.96, dayW);
  postfx.bloom.strength = state.bloom * lerp(0.72, 0.94, 1 - nightDark);
  postfx.bloom.threshold = lerp(1.18, 1.32, dayW);

  sky.setSunDir(sunDir);
  sky.setMoonDir(moonDir);
  // Cleaner, cooler morning glow vs warmer evening glow at the same sun altitude
  const dusk = sstep(state.hour, 10.5, 14.5);
  sky.setDusk(dusk);
  ocean.setDusk(dusk);
  volumetric.setSun(sunDir, sunColor);
  volumetric.setMoonDir(moonDir);
  volumetric.setDusk(dusk);

  // Foam lighting: continuous sky luminance + warm sun tint + faint moonlight
  const lumH = 0.2126 * pal.horizon[0] + 0.7152 * pal.horizon[1] + 0.0722 * pal.horizon[2];
  const ambFoam = lumH * 1.75;
  _skyTint.setRGB(
    lerp(1.0, pal.horizon[0] / Math.max(mx, 1e-4), 0.25),
    lerp(1.0, pal.horizon[1] / Math.max(mx, 1e-4), 0.25),
    lerp(1.0, pal.horizon[2] / Math.max(mx, 1e-4), 0.25)
  );
  foamLightCol.setRGB(
    ambFoam * _skyTint.r + sunColor.r * sunKeyI * 0.13 + 0.028 * moonKeyI,
    ambFoam * _skyTint.g + sunColor.g * sunKeyI * 0.13 + 0.038 * moonKeyI,
    ambFoam * _skyTint.b + sunColor.b * sunKeyI * 0.13 + 0.062 * moonKeyI
  );

  ocean.setSun(sunDir, oceanSunColor);
  inst.setSun(sunDir, sunColor);
  ocean.setLighting({ moonDir, dayFactor: sstep(sunH, -0.06, 0.30), moonStrength, foamLight: foamLightCol });
  // Birds return to roost around sunset and never fly at night; appear after sunrise
  inst.setDayActivity(sstep(sunH, -0.015, 0.13));
}

function lerpColorFromArray(out, a, b, t) {
  out.setRGB(lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t));
  return out;
}

// Throttled PMREM environment regeneration (keeps IBL in sync with sky smoothly)
let lastEnvSunH = 999, lastEnvMoonY = 999, lastEnvMs = 0, envDebounce = null;
function refreshEnvironment() {
  scene.environment = sky.updateEnvironment(renderer);
  lastEnvSunH = sunDir.y;
  lastEnvMoonY = moonDir.y;
  lastEnvMs = performance.now();
}
function scheduleEnvRefresh(delay = 120) {
  clearTimeout(envDebounce);
  envDebounce = setTimeout(refreshEnvironment, delay);
}

// ---------------------------------------------------------------------------
// State & UI
// ---------------------------------------------------------------------------
const DAY_LENGTH_SEC = 600; // full 24 h cycle at 1.0x = 10 real minutes (25 s per hour)
const state = {
  waveScale: 1.0,
  bloom: 0.78,
  hour: 17.85, // start in warm golden hour (17:51); sunset follows shortly at 1x
  autoCycle: true,
  cycleSpeed: 1.0,
  paused: false,
  autoCamera: true,
  todScrub: null, // target hour while the time-of-day slider is under the pointer
};

// Smooth transitions (timed by wall clock, independent of cycleSpeed)
let timeTween = null; // { from, delta, target, start, dur, ease, kind, resumeCycle }
let camTween = null;  // polar azimuth + radius/height/target, start, dur

function formatClock(h) {
  const totalMin = Math.floor(((h % 24) + 24) % 24 * 60 + 1e-6) % (24 * 60);
  const hh = Math.floor(totalMin / 60), mm = totalMin % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function phaseName(h) {
  // Phases derived from actual solar altitude and civil twilight (-6°),
  // so labels track the astronomical arc rather than fixed clock cutoffs.
  const deg = Math.asin(THREE.MathUtils.clamp(sunAltitudeSin(h), -1, 1)) * 180 / Math.PI;
  const morning = h < 12;
  if (deg < -12) return 'ночь';
  if (deg < 0) return morning ? 'рассвет' : 'сумерки';
  if (deg < 6) return morning ? 'рассвет' : 'закат';
  if (deg < 18) return morning ? 'утро' : 'золотой час';
  return 'день';
}

function updateTimeLabels(force = false) {
  if (!force && labelTimer < 0.08) return;
  labelTimer = 0;
  // Never write .value while the slider is under the pointer: it fights the drag.
  if (state.todScrub === null && !(timeTween && timeTween.kind === 'scrub')) {
    $('tod').value = state.hour.toFixed(2);
  }
  $('todOut').textContent = formatClock(state.hour);
  $('phaseOut').textContent = phaseName(state.hour);
}

function updateCycleChip() {
  $('cycleChip').classList.toggle('on', state.autoCycle);
}

// Zero OrbitControls damping inertia so a tween cannot be pulled off-course
// by residual sphericalDelta once the tween ends.
function flushControlsDamping() {
  const damping = controls.enableDamping;
  controls.enableDamping = false;
  controls.update();
  controls.enableDamping = damping;
}

// Interpolate the camera's azimuth in polar coordinates around controls.target:
// a linear lerp of positions cuts across the circle's chord and dives toward the
// target at large azimuth changes.
function startCameraTween(toPos, toTarget, dur = 2.2) {
  flushControlsDamping();
  const fx = camera.position.x - controls.target.x;
  const fz = camera.position.z - controls.target.z;
  const tx = toPos.x - toTarget.x;
  const tz = toPos.z - toTarget.z;
  const fromAz = Math.atan2(fz, fx);
  camTween = {
    fromAz,
    deltaAz: angleDiff(Math.atan2(tz, tx), fromAz),
    fromRadius: Math.hypot(fx, fz),
    toRadius: Math.hypot(tx, tz),
    fromY: camera.position.y,
    toY: toPos.y,
    fromTarget: controls.target.clone(),
    toTarget: toTarget.clone(),
    start: performance.now(),
    dur,
  };
}

function resetCamera(smooth = true) {
  const toPos = new THREE.Vector3(36, 13.5, -44);
  // Лёгкий подъём взгляда: линия горизонта опускается с ~366 до ~438 px из 800,
  // т.е. неба становится больше на ~20% без сдвига высоты камеры.
  const toTarget = new THREE.Vector3(0, 15.8, 0);
  if (!smooth) {
    camTween = null;
    controls.target.copy(toTarget);
    // Start already on the canonical azimuth schedule, otherwise autoCamera
    // spends the first seconds chasing it and the Sun appears to dart right.
    const want = desiredCameraAzimuth(state.hour);
    const radius = Math.hypot(toPos.x - toTarget.x, toPos.z - toTarget.z);
    camera.position.set(
      toTarget.x - Math.sin(want) * radius,
      toPos.y,
      toTarget.z - Math.cos(want) * radius
    );
    controls.update();
  } else {
    startCameraTween(toPos, toTarget, 1.4);
  }
}

const easeOutCubic = (s) => 1 - Math.pow(1 - s, 3);

function wrapHour(h) {
  return ((h % 24) + 24) % 24;
}
function shortestHourDelta(from, to) {
  const raw = wrapHour(to - from);
  return raw > 12 ? raw - 24 : raw;
}

// Single source of truth for animated time: state.hour is advanced every frame
// from this tween; all lighting/sky/water/uniforms are derived from it in animate().
// Restarting cancels any previous tween (no accumulated targets).
function startTimeTween(targetHour, opts = {}) {
  const {
    dur = 2.0,
    forwardOnly = true,
    ease = easeInOutCubic,
    resumeCycle = null,
    kind = 'preset',
  } = opts;
  targetHour = wrapHour(targetHour);
  const raw = wrapHour(targetHour - state.hour);
  const delta = forwardOnly ? raw : (raw > 12 ? raw - 24 : raw);

  if (Math.abs(delta) < 0.001) {
    timeTween = null;
    state.hour = targetHour;
    if (resumeCycle !== null) state.autoCycle = resumeCycle;
    computeCelestials(state.hour);
    applyCelestialLighting();
    updateTimeLabels(true);
    refreshEnvironment();
    return;
  }

  if (resumeCycle !== null) state.autoCycle = false;
  timeTween = {
    from: state.hour,
    delta,
    target: targetHour,
    start: performance.now(),
    dur,
    ease,
    kind,
    resumeCycle,
  };
}

// Preset / N-key switch: animate time forward along the 24-hour circle (Sun and
// Moon never run backwards), and glide the camera along its polar azimuth arc
// to the natural framing for the chosen hour.
function goToHour(targetHour, frameBody = true, cameraDurMax = 4.0) {
  targetHour = wrapHour(targetHour);
  const resumeCycle = state.autoCycle;
  state.todScrub = null;
  startTimeTween(targetHour, {
    dur: 2.0,
    forwardOnly: true,
    ease: easeInOutCubic,
    resumeCycle,
    kind: 'preset',
  });

  if (frameBody) {
    const offX = camera.position.x - controls.target.x;
    const offZ = camera.position.z - controls.target.z;
    const radius = Math.hypot(offX, offZ) || 58;
    const want = desiredCameraAzimuth(targetHour);
    const toPos = new THREE.Vector3(
      controls.target.x - Math.sin(want) * radius,
      camera.position.y,
      controls.target.z - Math.cos(want) * radius
    );
    startCameraTween(toPos, controls.target.clone(), Math.min(1.8, cameraDurMax));
    manualCamUntil = performance.now() + 2200;
  }
}

$('tod').addEventListener('input', (e) => {
  if (state.todScrub === null) $('tod').dataset.resumeCycle = state.autoCycle ? '1' : '0';
  state.todScrub = +e.target.value;
  state.autoCycle = false;
  const diff = shortestHourDelta(state.hour, state.todScrub);
  // easeOutCubic on continuous re-targeting avoids the zero-velocity stall of
  // restarting easeInOutCubic on every pointermove event.
  startTimeTween(state.todScrub, {
    dur: THREE.MathUtils.clamp(0.4 + Math.abs(diff) * 0.06, 0.4, 0.8),
    forwardOnly: false,
    ease: easeOutCubic,
    resumeCycle: null,
    kind: 'scrub',
  });
  updateCycleChip();
});
$('tod').addEventListener('change', () => {
  if (state.todScrub === null) return;
  const target = state.todScrub;
  const resumeCycle = $('tod').dataset.resumeCycle === '1';
  state.todScrub = null;
  const diff = shortestHourDelta(state.hour, target);
  startTimeTween(target, {
    dur: THREE.MathUtils.clamp(0.4 + Math.abs(diff) * 0.06, 0.4, 0.8),
    forwardOnly: false,
    ease: easeInOutCubic,
    resumeCycle,
    kind: 'scrub',
  });
  updateCycleChip();
});

document.querySelectorAll('.chip[data-tod]').forEach((el) => {
  el.addEventListener('click', () => {
    goToHour(+el.dataset.tod, true);
  });
});

$('cycleChip').addEventListener('click', () => {
  timeTween = null;
  state.todScrub = null;
  state.autoCycle = !state.autoCycle;
  updateCycleChip();
});

$('cycleSpeed').addEventListener('input', (e) => {
  state.cycleSpeed = +e.target.value;
  $('cycleSpeedOut').textContent = state.cycleSpeed.toFixed(1) + '×';
});

$('bloom').addEventListener('input', (e) => {
  state.bloom = +e.target.value;
  $('bloomOut').textContent = state.bloom.toFixed(2);
  applyCelestialLighting();
});
$('waves').addEventListener('input', (e) => {
  state.waveScale = +e.target.value;
  ocean.setWaveScale(state.waveScale);
  $('wavesOut').textContent = state.waveScale.toFixed(2);
});

const INST_SLIDERS = [
  ['birdCount', 'birdSize', 'birds', 'birdSize'],
];
function syncInstCount() {
  $('inst').textContent = String(inst.getTotalInstances());
}
for (const [countId, sizeId, countKey, sizeKey] of INST_SLIDERS) {
  const cEl = $(countId), sEl = $(sizeId);
  const apply = () => {
    inst.setParam(countKey, +cEl.value);
    inst.setParam(sizeKey, +sEl.value);
    $(countId + 'Out').textContent = cEl.value;
    $(sizeId + 'Out').textContent = (+sEl.value).toFixed(2);
    syncInstCount();
  };
  cEl.addEventListener('input', apply);
  sEl.addEventListener('input', apply);
}
syncInstCount();

document.querySelectorAll('.chip[data-sys]').forEach((el) => {
  el.addEventListener('click', () => {
    const on = !el.classList.contains('on');
    el.classList.toggle('on', on);
    inst.enable(el.dataset.sys, on);
  });
});

// Sound controls
function updateSoundChip() {
  $('soundChip').classList.toggle('on', oceanSound.state.enabled);
}
$('soundChip').addEventListener('click', () => {
  oceanSound.toggle();
  updateSoundChip();
});
$('soundVol').addEventListener('input', (e) => {
  const v = +e.target.value;
  oceanSound.setVolume(v);
  $('soundVolOut').textContent = Math.round(v * 100) + '%';
});
window.addEventListener('pointerdown', () => oceanSound.unlock(), { passive: true });
window.addEventListener('keydown', () => oceanSound.unlock());
updateSoundChip();

// Panel collapse / hide
function setCollapsed(on) {
  $('hud').classList.toggle('collapsed', on);
}
$('foldBtn').addEventListener('click', () => setCollapsed(!$('hud').classList.contains('collapsed')));
function setHidden(on) {
  $('hud').classList.toggle('hidden', on);
  $('fab').classList.toggle('show', on);
}
$('fab').addEventListener('click', () => setHidden(false));

$('camBtn').addEventListener('click', () => {
  state.autoCamera = !state.autoCamera;
  $('camBtn').textContent = state.autoCamera ? 'Камера: слежение' : 'Камера: ручная';
});

$('resetBtn').addEventListener('click', () => resetCamera(true));

// Manual pointer input cancels camera tween and gives full control for a few seconds
let manualCamUntil = 0;
renderer.domElement.addEventListener('pointerdown', () => {
  camTween = null;
  manualCamUntil = performance.now() + 5000;
}, { passive: true });
renderer.domElement.addEventListener('wheel', () => {
  camTween = null;
  manualCamUntil = performance.now() + 5000;
}, { passive: true });

const TIME_PRESETS = [6.0, 12.5, 18.3, 23.5];
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyH') setHidden(!$('hud').classList.contains('hidden'));
  if (e.code === 'KeyF') setCollapsed(!$('hud').classList.contains('collapsed'));
  if (e.code === 'Space') { e.preventDefault(); state.paused = !state.paused; }
  if (e.code === 'KeyC') $('camBtn').click();
  if (e.code === 'KeyR') resetCamera(true);
  if (e.code === 'KeyM') { oceanSound.toggle(); updateSoundChip(); }
  if (e.code === 'KeyN') {
    const from = timeTween ? timeTween.target : state.hour;
    const next = TIME_PRESETS.find((p) => p > from + 0.05) ?? TIME_PRESETS[0];
    goToHour(next, true);
  }
});

window.addEventListener('resize', () => {
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  postfx.setSize(w, h);
  planarReflection.setSize(w, h);
});

// ---------------------------------------------------------------------------
// Initial state & main loop
// ---------------------------------------------------------------------------
const anchorPos = new THREE.Vector3(0, 0, 0);
const clock = new THREE.Clock();
let simTime = 0;
let labelTimer = 0;
let fpsAcc = 0, fpsFrames = 0, lastInstCount = -1;

computeCelestials(state.hour);
applyCelestialLighting();
updateTimeLabels(true);
sky.setTime(0);
refreshEnvironment();
resetCamera(false);
scheduleEnvRefresh(600);

function easeInOutCubic(s) {
  return s < 0.5 ? 4 * s * s * s : 1 - Math.pow(-2 * s + 2, 3) / 2;
}

function animate() {
  requestAnimationFrame(animate);
  const rawDt = clock.getDelta();
  const dt = Math.min(rawDt, 0.05);
  const nowMs = performance.now();
  if (!state.paused) simTime += dt;
  const t = simTime;
  labelTimer += dt;

  let timeChanged = false;
  let forceLabels = false;

  // 1. Time tween (presets / N / slider follow / release); autoCycle is paused
  // while a tween runs so it never pulls state.hour off course.
  if (timeTween) {
    const s = Math.min((nowMs - timeTween.start) / (timeTween.dur * 1000), 1);
    const e = timeTween.ease(s);
    state.hour = wrapHour(timeTween.from + timeTween.delta * e);
    if (s >= 1) {
      const finished = timeTween;
      timeTween = null;
      state.hour = finished.target;
      forceLabels = true;
      if (finished.resumeCycle !== null) {
        state.autoCycle = finished.resumeCycle;
        updateCycleChip();
      }
    }
    timeChanged = true;
  } else if (state.autoCycle && !state.paused) {
    // 2. Continuous day/night cycle
    state.hour = wrapHour(state.hour + (dt * state.cycleSpeed * 24) / DAY_LENGTH_SEC);
    timeChanged = true;
  }

  if (timeChanged) {
    computeCelestials(state.hour);
    applyCelestialLighting();
    updateTimeLabels(forceLabels);
    // During a time tween refresh PMREM frequently (no 750 ms steps); outside
    // tweens keep the original altitude-delta throttle.
    const envDue = timeTween
      ? nowMs - lastEnvMs > 100
      : (Math.abs(sunDir.y - lastEnvSunH) > 0.020 || Math.abs(moonDir.y - lastEnvMoonY) > 0.030) && nowMs - lastEnvMs > 750;
    if (envDue || forceLabels) refreshEnvironment();
  }

  // Camera transitions: polar azimuth arc (constant-radius orbit, no chord dive)
  if (camTween) {
    const s = Math.min((nowMs - camTween.start) / (camTween.dur * 1000), 1);
    const e = easeInOutCubic(s);
    const a = camTween.fromAz + camTween.deltaAz * e;
    const r = THREE.MathUtils.lerp(camTween.fromRadius, camTween.toRadius, e);
    controls.target.lerpVectors(camTween.fromTarget, camTween.toTarget, e);
    camera.position.set(
      controls.target.x + Math.cos(a) * r,
      THREE.MathUtils.lerp(camTween.fromY, camTween.toY, e),
      controls.target.z + Math.sin(a) * r
    );
    camera.lookAt(controls.target);
    if (s >= 1) {
      camTween = null;
      flushControlsDamping();
    }
  } else {
    // Slow panoramic azimuth schedule: Sun/Moon rise on the left and set on the
    // right across the frame, gentle twilight handoffs, fixed horizon/pitch.
    if (state.autoCamera && state.autoCycle && nowMs > manualCamUntil) {
      const offX = camera.position.x - controls.target.x;
      const offZ = camera.position.z - controls.target.z;
      const radius = Math.hypot(offX, offZ);
      if (radius > 0.05) {
        const cur = Math.atan2(offZ, offX);
        const viewAz = desiredCameraAzimuth(state.hour);
        const want = Math.atan2(-Math.cos(viewAz), -Math.sin(viewAz));
        const diff = angleDiff(want, cur);
        const a = cur + THREE.MathUtils.clamp(diff, -0.09 * dt, 0.09 * dt);
        camera.position.x = controls.target.x + Math.cos(a) * radius;
        camera.position.z = controls.target.z + Math.sin(a) * radius;
        camera.lookAt(controls.target);
      }
    }
    controls.update();
  }

  gerstner.update(dt);
  if (ocean.setGerstnerSim) ocean.setGerstnerSim(gerstner, 1.0);
  ocean.setTime(t);
  sky.setTime(t);
  sky.mesh.position.copy(camera.position);
  camera.updateMatrixWorld();
  sky.updateCamera(camera);
  volumetric.setTime(t);
  volumetric.updateCamera(camera);

  inst.update(dt, t, camera, anchorPos);
  const curInst = inst.getTotalInstances();
  if (curInst !== lastInstCount) { lastInstCount = curInst; syncInstCount(); }
  planarReflection.update(renderer, camera, inst.group);
  ocean.setPlanarReflection(planarReflection);
  const nightF = 1 - sstep(currentSunH, -0.19, -0.035);
  oceanSound.update(dt, {
    sunH: currentSunH,
    dayF: sstep(currentSunH, -0.02, 0.32),
    nightF,
    waveScale: state.waveScale,
  });
  postfx.update(t);
  renderer.info.reset();
  postfx.composer.render();

  // Stats (use real elapsed time, not clamped physics dt, so FPS is truthful)
  fpsAcc += Math.min(rawDt, 0.25); fpsFrames++;
  if (fpsAcc >= 0.5) {
    const fps = Math.round(fpsFrames / fpsAcc);
    $('fps').textContent = String(fps);
    $('calls').textContent = String(renderer.info.render.calls);
    $('tris').textContent = (renderer.info.render.triangles / 1000).toFixed(1) + 'k';
    syncInstCount();
    // Quality is FIXED forever: never drop HDR MSAA, render scale, volumetric
    // steps or Gerstner components on low FPS. Downscaling / losing MSAA made
    // bright capillary highlights alias into jagged "teeth" on wave crests.
    fpsAcc = 0; fpsFrames = 0;
  }
}

window.__ocean = {
  state, camera, controls, sunDir, moonDir, postfx, renderer, ocean, sky, volumetric, inst, oceanSound, gerstner, planarReflection,
  location: LOCATION,
  civilTwilight: { sunrise: SUNRISE_H, sunset: SUNSET_H, dawn: CIVIL_DAWN_H, dusk: CIVIL_DUSK_H },
  sunAltitudeAt(h) { return Math.asin(THREE.MathUtils.clamp(sunAltitudeSin(h), -1, 1)) * 180 / Math.PI; },
  desiredCameraAzimuth,
  goToHour,
  setHour(h) {
    timeTween = null;
    state.hour = wrapHour(h);
    state.todScrub = null;
    computeCelestials(state.hour);
    applyCelestialLighting();
    updateTimeLabels(true);
    refreshEnvironment();
  },
  isTransitioning: () => !!(timeTween || camTween || state.todScrub !== null),
};

animate();
requestAnimationFrame(() => {
  setTimeout(() => $('loader').classList.add('done'), 350);
});
