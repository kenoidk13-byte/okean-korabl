import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Procedural PBR texture factory (albedo + normal + roughness + emissive)
// Everything is generated at runtime on 2D canvases — no external image files.
// Titanic material set: riveted black hull steel, painted superstructure,
// teak deck, buff-and-black funnels, brass, glowing cabin windows.
// ---------------------------------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(x, y, seed) {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const smooth = (t) => t * t * (3 - 2 * t);

function noise2(x, y, period, seed) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = smooth(x - xi), yf = smooth(y - yi);
  const x0 = ((xi % period) + period) % period;
  const x1 = (x0 + 1) % period;
  const y0 = ((yi % period) + period) % period;
  const y1 = (y0 + 1) % period;
  const a = hash2(x0, y0, seed), b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed), d = hash2(x1, y1, seed);
  return (a + (b - a) * xf) * (1 - yf) + (c + (d - c) * xf) * yf;
}

function fbm(u, v, basePeriod, octaves, seed) {
  let sum = 0, amp = 0.5, norm = 0, p = basePeriod;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise2(u * p, v * p, p, seed + i * 97);
    norm += amp; amp *= 0.5; p *= 2;
  }
  return sum / norm;
}

function canvasOf(size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return c;
}

function makeTexture(canvas, isColor = false, repeat = [1, 1]) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat[0], repeat[1]);
  tex.anisotropy = 8;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function normalFromHeight(height, size, strength) {
  const c = canvasOf(size);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size, yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size, xp = (x + 1) % size;
      const dx = (height[y * size + xp] - height[y * size + xm]) * strength;
      const dy = (height[yp * size + x] - height[ym * size + x]) * strength;
      let nx = -dx, ny = -dy, nz = 1;
      const inv = 1 / Math.hypot(nx, ny, nz);
      nx *= inv; ny *= inv; nz *= inv;
      const i = (y * size + x) * 4;
      d[i] = (nx * 0.5 + 0.5) * 255;
      d[i + 1] = (ny * 0.5 + 0.5) * 255;
      d[i + 2] = (nz * 0.5 + 0.5) * 255;
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function grayCanvas(values, size) {
  const c = canvasOf(size);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const v = Math.max(0, Math.min(255, values[i] * 255));
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

// Horizontal riveted steel plates with weathered streaks
function makeHullSteel(size = 512, seed = 1207) {
  const col = canvasOf(size), cctx = col.getContext('2d');
  const cimg = cctx.createImageData(size, size);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  const metal = new Float32Array(size * size);
  const rows = 8, cols = 4;
  const rand = mulberry32(seed);
  const panelTone = Array.from({ length: rows * cols }, () => 0.88 + rand() * 0.24);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const rf = v * rows, ri = Math.floor(rf), rv = rf - ri;
    const seamV = Math.min(rv, 1 - rv);
    const grooveV = Math.min(1, seamV / 0.018);
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const cf = u * cols + (ri % 2) * 0.5;
      const ci = Math.floor(cf) % cols, cv = cf - Math.floor(cf);
      const grooveH = Math.min(1, Math.min(cv, 1 - cv) / 0.010);
      const seam = Math.min(grooveV, grooveH);
      const grain = fbm(u, v, 24, 4, seed);
      const patina = fbm(u * 2.0, v * 0.6, 6, 4, seed + 33);
      // Vertical rust streaks below rivets / portholes
      const streak = Math.pow(Math.max(0, fbm(u * 3.0, v * 0.15, 10, 3, seed + 77) - 0.56) * 2.6, 1.6);
      // Rivet bumps along plate seams
      const rivetX = (u * 96) % 1;
      const nearSeam = 1 - Math.min(1, seamV / 0.035);
      const rivet = nearSeam * Math.exp(-Math.pow((rivetX - 0.5) * 8, 2));
      const shade = (0.72 + grain * 0.30) * panelTone[ri * cols + ci] * (0.62 + 0.38 * seam);
      const i = y * size + x, k = i * 4;
      cimg.data[k]     = Math.min(255, 26 * shade + 74 * streak + 18 * rivet);
      cimg.data[k + 1] = Math.min(255, 33 * shade + 34 * streak + 18 * rivet);
      cimg.data[k + 2] = Math.min(255, 41 * shade + 16 * streak + 18 * rivet);
      cimg.data[k + 3] = 255;
      height[i] = seam * 0.55 + grain * 0.15 + rivet * 0.45;
      rough[i] = Math.min(0.98, 0.36 + patina * 0.28 + streak * 0.32 - rivet * 0.05);
      metal[i] = Math.max(0.18, 0.72 - streak * 0.58 - patina * 0.12);
    }
  }
  cctx.putImageData(cimg, 0, 0);
  return { map: makeTexture(col, true), normalMap: makeTexture(normalFromHeight(height, size, 3.0)), roughnessMap: makeTexture(grayCanvas(rough, size)), metalnessMap: makeTexture(grayCanvas(metal, size)) };
}

// Cream-white painted superstructure panels with subtle grime & seams
function makePaintedSteel(size = 512, seed = 515) {
  const col = canvasOf(size), cctx = col.getContext('2d');
  const cimg = cctx.createImageData(size, size);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  const rows = 6, cols = 6;
  const rand = mulberry32(seed);
  const tone = Array.from({ length: rows * cols }, () => 0.94 + rand() * 0.09);
  for (let y = 0; y < size; y++) {
    const v = y / size, rf = v * rows, ri = Math.floor(rf), rv = rf - ri;
    const seamV = Math.min(1, Math.min(rv, 1 - rv) / 0.014);
    for (let x = 0; x < size; x++) {
      const u = x / size, cf = u * cols, ci = Math.floor(cf) % cols, cv = cf - Math.floor(cf);
      const seamH = Math.min(1, Math.min(cv, 1 - cv) / 0.010);
      const seam = Math.min(seamV, seamH);
      const dirt = fbm(u, v, 8, 4, seed);
      const streak = Math.pow(Math.max(0, fbm(u * 3.0, v * 0.25, 12, 3, seed + 19) - 0.56) * 2.4, 1.4);
      const shade = (0.92 + dirt * 0.14) * tone[ri * cols + ci] * (0.76 + 0.24 * seam) - streak * 0.22;
      const i = y * size + x, k = i * 4;
      cimg.data[k]     = Math.min(255, 232 * shade);
      cimg.data[k + 1] = Math.min(255, 223 * shade);
      cimg.data[k + 2] = Math.min(255, 202 * shade);
      cimg.data[k + 3] = 255;
      height[i] = seam * 0.6 + dirt * 0.15;
      rough[i] = Math.min(0.95, 0.42 + dirt * 0.22 + streak * 0.25);
    }
  }
  cctx.putImageData(cimg, 0, 0);
  return { map: makeTexture(col, true), normalMap: makeTexture(normalFromHeight(height, size, 2.0)), roughnessMap: makeTexture(grayCanvas(rough, size)) };
}

// Buff (ochre) funnel with black top band and white hull stripe
function makeFunnelSet(size = 512) {
  const col = canvasOf(size), ctx = col.getContext('2d');
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  const cimg = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    const v = y / size; // v=0 top of texture maps to top of funnel when UV set appropriately
    const inBlack = v < 0.24;
    const inWhite = v > 0.30 && v < 0.36;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const soot = Math.pow(Math.max(0, fbm(u, v * 0.5, 8, 3, 811) - 0.5) * 2.0, 1.5) * (inBlack ? 0.2 : 0.55);
      const grime = fbm(u, v, 16, 3, 631);
      let r, g, b;
      if (inBlack) { r = 24; g = 25; b = 27; }
      else if (inWhite) { r = 228; g = 220; b = 202; }
      else { r = 174; g = 118; b = 58; } // White Star Line buff
      const shade = (0.86 + grime * 0.22) * (1 - soot * 0.55);
      const i = y * size + x, k = i * 4;
      cimg.data[k] = Math.min(255, r * shade);
      cimg.data[k + 1] = Math.min(255, g * shade);
      cimg.data[k + 2] = Math.min(255, b * shade);
      cimg.data[k + 3] = 255;
      height[i] = grime * 0.3 + (inBlack || inWhite ? 0.08 : 0);
      rough[i] = 0.45 + grime * 0.28 + soot * 0.2;
    }
  }
  ctx.putImageData(cimg, 0, 0);
  return { map: makeTexture(col, true), normalMap: makeTexture(normalFromHeight(height, size, 1.6)), roughnessMap: makeTexture(grayCanvas(rough, size)) };
}

// Teak promenade deck planking (fine caulked strips)
function makeTeakSet(size = 512, seed = 909) {
  const col = canvasOf(size), ctx = col.getContext('2d');
  const cimg = ctx.createImageData(size, size);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  const planks = 18;
  const rand = mulberry32(seed);
  const tones = Array.from({ length: planks }, () => 0.85 + rand() * 0.28);
  for (let y = 0; y < size; y++) {
    const v = y / size, pf = v * planks, pi = Math.floor(pf), pv = pf - pi;
    const groove = Math.min(1, Math.min(pv, 1 - pv) / 0.055);
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const grain = fbm(u * 0.4, v * 3.0, 24, 4, seed) + 0.5 * Math.sin((v * 60 + fbm(u, v, 8, 3, seed + 7) * 3) * Math.PI * 2) * 0.1;
      const shade = (0.62 + grain * 0.42) * tones[pi] * (0.40 + 0.60 * groove);
      const i = y * size + x, k = i * 4;
      cimg.data[k] = Math.min(255, 158 * shade);
      cimg.data[k + 1] = Math.min(255, 116 * shade);
      cimg.data[k + 2] = Math.min(255, 74 * shade);
      cimg.data[k + 3] = 255;
      height[i] = groove * 0.72 + grain * 0.20;
      rough[i] = 0.55 + (1 - groove) * 0.25 + (1 - grain) * 0.12;
    }
  }
  ctx.putImageData(cimg, 0, 0);
  return { map: makeTexture(col, true), normalMap: makeTexture(normalFromHeight(height, size, 2.6)), roughnessMap: makeTexture(grayCanvas(rough, size)) };
}

// Emissive cabin window ribbon: rows of lit gold portholes / rectangular windows
function makeCabinWindowSet(size = 512, rows = 3, cols = 16, seed = 3001) {
  const col = canvasOf(size), ctx = col.getContext('2d');
  const em = canvasOf(size), ectx = em.getContext('2d');
  ctx.fillStyle = '#efe6d0'; ctx.fillRect(0, 0, size, size);
  ectx.fillStyle = '#000000'; ectx.fillRect(0, 0, size, size);
  const rand = mulberry32(seed);
  const padX = size / cols, padY = size / rows;
  const ww = padX * 0.56, wh = padY * 0.54;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cx = (c + 0.5) * padX, cy = (r + 0.5) * padY;
      const lit = rand() > 0.13;
      ctx.fillStyle = '#2b241d';
      ctx.fillRect(cx - ww * 0.5 - 2, cy - wh * 0.5 - 2, ww + 4, wh + 4);
      if (lit) {
        const g = ctx.createLinearGradient(cx, cy - wh * 0.5, cx, cy + wh * 0.5);
        g.addColorStop(0, '#ffd38a'); g.addColorStop(1, '#b66524');
        ctx.fillStyle = g;
        ctx.fillRect(cx - ww * 0.5, cy - wh * 0.5, ww, wh);
        const b = 0.65 + rand() * 0.35;
        const eg = ectx.createRadialGradient(cx, cy, 1, cx, cy, ww);
        eg.addColorStop(0, `rgba(255,${Math.round(196 * b)},${Math.round(104 * b)},1)`);
        eg.addColorStop(1, `rgba(196,${Math.round(98 * b)},${Math.round(32 * b)},1)`);
        ectx.fillStyle = eg;
        ectx.fillRect(cx - ww * 0.5, cy - wh * 0.5, ww, wh);
      } else {
        ctx.fillStyle = '#101820';
        ctx.fillRect(cx - ww * 0.5, cy - wh * 0.5, ww, wh);
      }
      ctx.strokeStyle = '#3a2f24'; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(cx, cy - wh * 0.5); ctx.lineTo(cx, cy + wh * 0.5); ctx.stroke();
    }
  }
  return { map: makeTexture(col, true), emissiveMap: makeTexture(em, true) };
}

function makeFlagTexture(size = 256) {
  // White Star Line red ensign with union canton
  const c = canvasOf(size), ctx = c.getContext('2d');
  ctx.fillStyle = '#efe9d9'; ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = '#b52f2a'; ctx.lineWidth = size * 0.12;
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(size, size);
  ctx.moveTo(size, 0); ctx.lineTo(0, size); ctx.stroke();
  ctx.fillStyle = '#b52f2a'; ctx.fillRect(0, 0, size * 0.46, size * 0.46);
  ctx.strokeStyle = '#efe9d9'; ctx.lineWidth = size * 0.055;
  ctx.beginPath();
  ctx.moveTo(0, 0); ctx.lineTo(size * 0.46, size * 0.46);
  ctx.moveTo(size * 0.46, 0); ctx.lineTo(0, size * 0.46);
  ctx.stroke();
  ctx.lineWidth = size * 0.025;
  ctx.beginPath();
  ctx.moveTo(size * 0.23, 0); ctx.lineTo(size * 0.23, size * 0.46);
  ctx.moveTo(0, size * 0.23); ctx.lineTo(size * 0.46, size * 0.23);
  ctx.stroke();
  return makeTexture(c, true);
}

export function createTextures() {
  return {
    hullSteel: makeHullSteel(512),
    painted: makePaintedSteel(512),
    funnel: makeFunnelSet(512),
    deck: makeTeakSet(512),
    cabinWindows: makeCabinWindowSet(512, 3, 16, 3001),
    sternWindows: makeCabinWindowSet(256, 2, 6, 4123),
    flag: makeFlagTexture(256),
    rock: makeRockSet(256),
    metal: makeMetalSet(256),
  };
}

function makeRockSet(size = 256) {
  const seed = 777;
  const col = canvasOf(size), cctx = col.getContext('2d');
  const cimg = cctx.createImageData(size, size);
  const height = new Float32Array(size * size), rough = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const h = fbm(u, v, 6, 5, seed);
      const cracks = Math.abs(fbm(u, v, 10, 3, seed + 41) - 0.5);
      const moss = Math.max(0, fbm(u, v, 4, 3, seed + 88) - 0.56) * 2.2;
      const shade = 0.42 + h * 0.65 - Math.max(0, 0.08 - cracks) * 1.8;
      const i = y * size + x, k = i * 4;
      cimg.data[k] = Math.min(255, (64 * shade) * (1 - moss * 0.5) + 26 * moss);
      cimg.data[k + 1] = Math.min(255, (70 * shade) * (1 - moss * 0.35) + 48 * moss);
      cimg.data[k + 2] = Math.min(255, (72 * shade) * (1 - moss * 0.6) + 22 * moss);
      cimg.data[k + 3] = 255;
      height[i] = h * 0.75 + cracks * 0.4;
      rough[i] = 0.72 + (1 - h) * 0.22;
    }
  }
  cctx.putImageData(cimg, 0, 0);
  return { map: makeTexture(col, true), normalMap: makeTexture(normalFromHeight(height, size, 4.2)), roughnessMap: makeTexture(grayCanvas(rough, size)) };
}

function makeMetalSet(size = 256) {
  const seed = 909;
  const col = canvasOf(size), cctx = col.getContext('2d');
  const cimg = cctx.createImageData(size, size);
  const height = new Float32Array(size * size), rough = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const brush = fbm(u * 0.2, v * 4, 32, 3, seed);
      const rust = Math.max(0, fbm(u, v, 7, 4, seed + 13) - 0.58) * 2.4;
      const i = y * size + x, k = i * 4;
      cimg.data[k] = Math.min(255, 148 * brush * (1 - rust) + 108 * rust);
      cimg.data[k + 1] = Math.min(255, 122 * brush * (1 - rust) + 54 * rust);
      cimg.data[k + 2] = Math.min(255, 72 * brush * (1 - rust) + 28 * rust);
      cimg.data[k + 3] = 255;
      height[i] = brush * 0.4 + rust * 0.45;
      rough[i] = Math.min(1, 0.30 + rust * 0.55);
    }
  }
  cctx.putImageData(cimg, 0, 0);
  return { map: makeTexture(col, true), normalMap: makeTexture(normalFromHeight(height, size, 2.2)), roughnessMap: makeTexture(grayCanvas(rough, size)) };
}
