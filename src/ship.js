import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// ---------------------------------------------------------------------------
// Procedural RMS Titanic-style ocean liner
// Local forward = +Z (bow), stern = -Z, waterline = y 0, length ~44 units.
// ---------------------------------------------------------------------------

const HULL_LEN = 44;
const Z_STERN = -22;
const Z_BOW = Z_STERN + HULL_LEN;
const lerp = (a, b, t) => a + (b - a) * t;

function halfBeam(t) {
  return lerp(3.05, 0.20, Math.pow(t, 3.1)) + 1.65 * Math.pow(Math.max(0, Math.sin(Math.PI * t)), 0.9);
}
function sheerY(t) {
  return 3.15 + 0.95 * Math.pow(1 - t, 3.0) + 1.25 * Math.pow(t, 4.0);
}
function keelY(t) {
  return -3.15 + 0.55 * Math.pow(1 - t, 2.0) + 4.10 * Math.pow(t, 3.4);
}
function hullPoint(t, s, side) {
  const hb = halfBeam(t);
  const tumble = 1 - 0.06 * Math.max(0, (s - 0.82) / 0.18);
  const x = side * hb * Math.pow(Math.sin(s * Math.PI * 0.5), 0.62) * tumble;
  const y = lerp(keelY(t), sheerY(t), Math.pow(s, 0.88));
  return new THREE.Vector3(x, y, Z_STERN + HULL_LEN * t);
}

function buildGridGeometry(nu, nv, pointFn, flip = false, uvScale = [1, 1]) {
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= nu; i++) {
    for (let j = 0; j <= nv; j++) {
      const p = pointFn(i / nu, j / nv);
      pos.push(p.x, p.y, p.z);
      uv.push((i / nu) * uvScale[0], (j / nv) * uvScale[1]);
    }
  }
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const a = i * (nv + 1) + j, b = (i + 1) * (nv + 1) + j;
      const c = a + 1, d = b + 1;
      if (flip) idx.push(a, c, b, b, c, d);
      else idx.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const steelGeos = [];
const mastGeos = [];
function tubeInto(list, a, b, radius, sides = 7) {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const geo = new THREE.CylinderGeometry(radius, radius, len, sides, 1);
  geo.applyMatrix4(new THREE.Matrix4().compose(
    new THREE.Vector3().copy(a).addScaledVector(dir, 0.5),
    new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()),
    new THREE.Vector3(1, 1, 1)
  ));
  list.push(geo);
}
function addSteelTube(a, b, radius, sides = 7) {
  tubeInto(steelGeos, a, b, radius, sides);
}
function addMastTube(a, b, radius, sides = 8) {
  tubeInto(mastGeos, a, b, radius, sides);
}
function addSteelBox(w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) {
  const geo = new THREE.BoxGeometry(w, h, d);
  geo.applyMatrix4(new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(1, 1, 1)
  ));
  steelGeos.push(geo);
}

function createFlag(width, height, material, phase) {
  const geo = new THREE.PlaneGeometry(width, height, 12, 4);
  geo.translate(width * 0.5, 0, 0);
  const mesh = new THREE.Mesh(geo, material);
  const base = Float32Array.from(geo.attributes.position.array);
  return {
    mesh,
    update(t, wind) {
      const attr = geo.attributes.position, arr = attr.array;
      for (let i = 0; i < arr.length; i += 3) {
        const u = base[i] / width;
        arr[i + 2] = Math.sin(t * 5.2 - u * 7.5 + phase) * 0.30 * u * (0.5 + wind * 0.6);
        arr[i + 1] = base[i + 1] + Math.sin(t * 3.4 - u * 5.0 + phase) * 0.10 * u;
      }
      attr.needsUpdate = true;
      geo.computeVertexNormals();
    },
  };
}

function smokeTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 31);
  g.addColorStop(0, 'rgba(220,215,210,0.65)');
  g.addColorStop(0.45, 'rgba(180,178,176,0.28)');
  g.addColorStop(1, 'rgba(140,140,145,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function createMaterials(tex) {
  const pbr = (set, opts = {}) => new THREE.MeshStandardMaterial({
    map: set.map,
    normalMap: set.normalMap,
    normalScale: new THREE.Vector2(1.1, 1.1),
    roughnessMap: set.roughnessMap,
    metalnessMap: set.metalnessMap || null,
    roughness: 0.72,
    metalness: 0.25,
    envMapIntensity: 1.0,
    ...opts,
  });
  const windowMat = (set, intensity = 3.6) => new THREE.MeshStandardMaterial({
    map: set.map, emissiveMap: set.emissiveMap,
    emissive: 0xffb45c, emissiveIntensity: intensity,
    roughness: 0.24, metalness: 0.08, side: THREE.DoubleSide,
  });
  return {
    hull: pbr(tex.hullSteel, { roughness: 0.48, metalness: 0.72, envMapIntensity: 1.25, color: 0xaab4be }),
    boot: new THREE.MeshStandardMaterial({ color: 0x6e201b, roughness: 0.62, metalness: 0.35 }),
    painted: pbr(tex.painted, { roughness: 0.46, metalness: 0.08, envMapIntensity: 0.95 }),
    funnel: pbr(tex.funnel, { roughness: 0.52, metalness: 0.14, envMapIntensity: 0.9 }),
    deck: pbr(tex.deck, { roughness: 0.68, metalness: 0.0, envMapIntensity: 0.55 }),
    brass: pbr(tex.metal, { roughness: 0.28, metalness: 0.92, color: 0xe2bc72, envMapIntensity: 1.4 }),
    iron: pbr(tex.metal, { roughness: 0.52, metalness: 0.82, color: 0x606970, envMapIntensity: 1.0 }),
    rail: new THREE.MeshStandardMaterial({ color: 0xd8d2c4, roughness: 0.5, metalness: 0.25, envMapIntensity: 1.0 }),
    mast: new THREE.MeshStandardMaterial({ color: 0x282b2e, roughness: 0.46, metalness: 0.62, envMapIntensity: 0.9 }),
    lifeboat: new THREE.MeshStandardMaterial({ color: 0xe8e2d2, roughness: 0.56, metalness: 0.06 }),
    cover: new THREE.MeshStandardMaterial({ color: 0xc9bfa8, roughness: 0.88, metalness: 0.0 }),
    cabinWin: windowMat(tex.cabinWindows, 3.2),
    sternWin: windowMat(tex.sternWindows, 4.4),
    porthole: new THREE.MeshStandardMaterial({
      color: 0xffd596, emissive: 0xffa745, emissiveIntensity: 4.2, roughness: 0.16, metalness: 0.1,
    }),
    lampWarm: new THREE.MeshStandardMaterial({ color: 0xffe3ad, emissive: 0xff9d38, emissiveIntensity: 7.5, roughness: 0.1 }),
    lampRed: new THREE.MeshStandardMaterial({ color: 0xff6b6b, emissive: 0xff1e1e, emissiveIntensity: 10.0, roughness: 0.1 }),
    lampGreen: new THREE.MeshStandardMaterial({ color: 0x7dffb0, emissive: 0x1aff68, emissiveIntensity: 10.0, roughness: 0.1 }),
    flag: new THREE.MeshStandardMaterial({ map: tex.flag, roughness: 0.9, side: THREE.DoubleSide, emissive: 0x201008, emissiveIntensity: 0.12 }),
  };
}

export function createShip(textures) {
  steelGeos.length = 0;
  mastGeos.length = 0;
  const M = createMaterials(textures);
  const root = new THREE.Group();
  const flags = [];
  const portholeMatrices = [];
  const winchGeos = [];

  // ---------------- Hull: boot-top + riveted black steel ----------------
  for (const side of [1, -1]) {
    for (const [s0, s1, mat] of [[0, 0.30, M.boot], [0.30, 1.0, M.hull]]) {
      const geo = buildGridGeometry(56, 10, (t, v) => hullPoint(t, lerp(s0, s1, v), side), side === 1, [7, 2.2]);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = mesh.receiveShadow = true;
      root.add(mesh);
    }
    // Sheer gold/white pinstripe and upper rub rail
    const stripePts = [];
    for (let i = 0; i <= 48; i++) {
      const p = hullPoint(i / 48, 0.94, side);
      p.x += side * 0.04;
      stripePts.push(p);
    }
    root.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(stripePts), 64, 0.065, 6, false), M.brass));
    // Bulwark above deck
    const bw = buildGridGeometry(56, 2, (t, v) => {
      const p = hullPoint(t, 1, side);
      p.y += v * 0.85;
      p.x += side * v * 0.06;
      return p;
    }, side === 1, [6, 0.5]);
    const bwMesh = new THREE.Mesh(bw, M.painted);
    bwMesh.castShadow = bwMesh.receiveShadow = true;
    root.add(bwMesh);
    root.add(new THREE.Mesh(new THREE.TubeGeometry(
      new THREE.CatmullRomCurve3(Array.from({ length: 48 }, (_, i) => {
        const p = hullPoint(i / 47, 1, side); p.y += 0.86; p.x += side * 0.06; return p;
      })), 64, 0.085, 6, false), M.rail));
  }

  // Stern transom (closes the hull aft, with boot-top and gallery windows)
  for (const [s0, s1, mat] of [[0, 0.30, M.boot], [0.30, 1.0, M.hull]]) {
    const geo = buildGridGeometry(16, 8, (u, v) => {
      const s = lerp(s0, s1, v);
      const x = (u * 2 - 1) * halfBeam(0) * Math.pow(Math.sin(s * Math.PI * 0.5), 0.62);
      const y = lerp(keelY(0), sheerY(0), Math.pow(s, 0.88));
      return new THREE.Vector3(x, y, Z_STERN - 0.22 * Math.sin(u * Math.PI));
    }, true, [2.2, 1.6]);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = mesh.receiveShadow = true;
    root.add(mesh);
  }

  // Main teak deck
  const deckGeo = buildGridGeometry(56, 14, (t, u) => {
    const hb = halfBeam(t) * 0.96;
    const x = (u * 2 - 1) * hb;
    return new THREE.Vector3(x, sheerY(t) - 0.04 + 0.14 * (1 - Math.pow(u * 2 - 1, 2)), Z_STERN + HULL_LEN * t);
  }, false, [10, 3]);
  const deck = new THREE.Mesh(deckGeo, M.deck);
  deck.receiveShadow = true;
  root.add(deck);

  // Keel, sternpost, curved stem, rudder
  const keel = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(
    Array.from({ length: 28 }, (_, i) => { const t = i / 27; return new THREE.Vector3(0, keelY(t) - 0.1, Z_STERN + HULL_LEN * t); })
  ), 48, 0.28, 6, false), M.iron);
  root.add(keel);
  const stem = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(
    Array.from({ length: 12 }, (_, i) => { const s = i / 11; return new THREE.Vector3(0, lerp(keelY(1), sheerY(1) + 1.6, s), lerp(Z_BOW, Z_BOW + 2.2, Math.pow(s, 1.6))); })
  ), 24, 0.32, 6, false), M.iron);
  root.add(stem);
  const rudder = new THREE.Mesh(new THREE.BoxGeometry(0.30, 4.4, 2.2), M.boot);
  rudder.position.set(0, -1.6, Z_STERN - 0.9);
  root.add(rudder);

  // ---------------- Portholes (procedural instancing on the hull) ----------------
  const ringGeo = new THREE.TorusGeometry(0.24, 0.055, 6, 12);
  const glassGeo = new THREE.CircleGeometry(0.20, 12);
  for (const side of [1, -1]) {
    for (let row = 0; row < 2; row++) {
      for (let i = 0; i < 24; i++) {
        const t = 0.14 + (i / 23) * 0.72;
        const p = hullPoint(t, 0.72 + row * 0.13, side);
        p.x += side * 0.06;
        const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(side, 0.08, 0).normalize());
        const m = new THREE.Matrix4().compose(p, q, new THREE.Vector3(1, 1, 1));
        portholeMatrices.push(m);
      }
    }
  }
  const portholeRings = new THREE.InstancedMesh(ringGeo, M.brass, portholeMatrices.length);
  const portholeGlass = new THREE.InstancedMesh(glassGeo, M.porthole, portholeMatrices.length);
  portholeMatrices.forEach((m, i) => { portholeRings.setMatrixAt(i, m); portholeGlass.setMatrixAt(i, m); });
  portholeRings.instanceMatrix.needsUpdate = portholeGlass.instanceMatrix.needsUpdate = true;
  root.add(portholeRings, portholeGlass);

  // ---------------- Superstructure tiers (A / B / Boat Deck) ----------------
  function addTier({ z0, z1, y0, y1, w0, w1, windowMat, winScale = [3, 1] }) {
    const zc = (z0 + z1) * 0.5, len = z1 - z0;
    const body = new THREE.Mesh(new THREE.BoxGeometry(w0, y1 - y0, len), M.painted);
    body.position.set(0, (y0 + y1) * 0.5, zc);
    body.castShadow = body.receiveShadow = true;
    root.add(body);
    // Sloped/rounded ends via corner posts
    for (const side of [1, -1]) {
      const wg = new THREE.Mesh(new THREE.PlaneGeometry(len * 0.96, (y1 - y0) * 0.76), windowMat);
      wg.position.set(side * (w0 * 0.5 + 0.02), (y0 + y1) * 0.5, zc);
      wg.rotation.y = side * Math.PI / 2;
      if (windowMat === M.cabinWin) {
        // Repeat the window ribbon cleanly along the hull
        const uv = wg.geometry.attributes.uv;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * winScale[0], uv.getY(i) * winScale[1]);
      }
      root.add(wg);
    }
    // Roof deck (teak)
    const roof = new THREE.Mesh(new THREE.BoxGeometry(w1, 0.14, len * 0.98), M.deck);
    roof.position.set(0, y1 + 0.06, zc);
    roof.receiveShadow = true;
    root.add(roof);
    return roof;
  }

  addTier({ z0: -19.5, z1: 16.5, y0: 3.35, y1: 5.45, w0: 8.3, w1: 7.8, windowMat: M.cabinWin, winScale: [3.2, 1] });
  addTier({ z0: -17.0, z1: 13.0, y0: 5.45, y1: 7.35, w0: 7.3, w1: 6.7, windowMat: M.cabinWin, winScale: [2.8, 1] });
  const boatDeck = addTier({ z0: -15.5, z1: 11.0, y0: 7.35, y1: 8.05, w0: 6.5, w1: 6.2, windowMat: M.painted });

  // Promenade railings along A and Boat Deck
  function addRailing(y, halfW, z0, z1, posts = 34) {
    for (const side of [1, -1]) {
      addSteelTube(new THREE.Vector3(side * halfW, y + 0.85, z0), new THREE.Vector3(side * halfW, y + 0.85, z1), 0.045);
      addSteelTube(new THREE.Vector3(side * halfW, y + 0.45, z0), new THREE.Vector3(side * halfW, y + 0.45, z1), 0.025);
      for (let i = 0; i <= posts; i++) {
        const z = lerp(z0, z1, i / posts);
        addSteelTube(new THREE.Vector3(side * halfW, y, z), new THREE.Vector3(side * halfW, y + 0.86, z), 0.028, 5);
      }
    }
  }
  addRailing(5.52, 3.72, -19.0, 16.0, 42);
  addRailing(8.12, 3.10, -15.0, 10.5, 32);

  // ---------------- Bridge, wheelhouse, windows ----------------
  const bridge = new THREE.Mesh(new THREE.BoxGeometry(6.2, 1.55, 3.2), M.painted);
  bridge.position.set(0, 8.85, 11.2);
  bridge.castShadow = true;
  root.add(bridge);
  const bridgeWin = new THREE.Mesh(new THREE.PlaneGeometry(5.9, 0.82), M.sternWin);
  bridgeWin.position.set(0, 9.05, 12.83);
  root.add(bridgeWin);
  const bridgeRoof = new THREE.Mesh(new THREE.BoxGeometry(6.6, 0.14, 3.6), M.deck);
  bridgeRoof.position.set(0, 9.68, 11.2);
  root.add(bridgeRoof);
  // Wheel + brass engine telegraphs on bridge
  const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.05, 8, 20), M.brass);
  wheel.position.set(0, 8.95, 11.8);
  root.add(wheel);
  for (let i = 0; i < 8; i++) {
    const sp = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 1.0, 5), M.brass);
    sp.position.copy(wheel.position);
    sp.rotation.z = (i / 8) * Math.PI;
    root.add(sp);
  }
  for (const x of [-1.3, 1.3]) {
    const tele = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.22, 0.55, 10), M.brass);
    tele.position.set(x, 9.0, 11.9);
    root.add(tele);
  }

  // ---------------- Four iconic buff-and-black funnels ----------------
  const FUNNEL_Z = [7.2, 1.0, -5.2, -11.4];
  FUNNEL_Z.forEach((fz, i) => {
    const g = new THREE.Group();
    g.position.set(0, 8.0, fz);
    const fh = 7.2 + (i === 1 || i === 2 ? 0.15 : 0);
    const funnel = new THREE.Mesh(new THREE.CylinderGeometry(1.32, 1.55, fh, 24, 1, true), M.funnel);
    funnel.scale.set(1.0, 1.0, 1.28); // oval section
    funnel.position.y = fh * 0.5;
    funnel.castShadow = true;
    g.add(funnel);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(1.33, 0.09, 8, 24), M.iron);
    rim.rotation.x = Math.PI / 2;
    rim.scale.set(1.0, 1.28, 1.0);
    rim.position.y = fh;
    g.add(rim);
    // Funnel stays to hull sides
    for (const side of [1, -1]) {
      addMastTube(new THREE.Vector3(side * 0.4, 8.0 + fh * 0.88, fz), new THREE.Vector3(side * 4.0, 3.7, fz + 1.5), 0.028, 5);
      addMastTube(new THREE.Vector3(side * 0.4, 8.0 + fh * 0.88, fz), new THREE.Vector3(side * 4.0, 3.7, fz - 1.5), 0.028, 5);
    }
    root.add(g);
  });

  // ---------------- Masts, crow's nest, rigging, wireless aerial ----------------
  const foreMast = new THREE.Vector3(0, 4.3, 17.5);
  const mainMast = new THREE.Vector3(0, 4.1, -15.8);
  const foreTop = new THREE.Vector3(0, 18.6, 17.5);
  const mainTop = new THREE.Vector3(0, 19.4, -15.8);
  addMastTube(foreMast, foreTop, 0.34, 10);
  addMastTube(mainMast, mainTop, 0.34, 10);
  // Cargo derricks
  addMastTube(new THREE.Vector3(0, 6.2, 17.5), new THREE.Vector3(0, 9.5, 21.2), 0.15, 8);
  addMastTube(new THREE.Vector3(0, 6.2, -15.8), new THREE.Vector3(0, 9.2, -19.6), 0.15, 8);
  // Crow's nest on foremast
  const nest = new THREE.Mesh(new THREE.CylinderGeometry(0.78, 0.55, 0.72, 12, 1, true), M.painted);
  nest.position.set(0, 16.4, 17.5);
  root.add(nest);
  // Stays + wireless aerial between mastheads
  addMastTube(foreTop, new THREE.Vector3(0, 4.6, Z_BOW + 1.2), 0.040, 5);
  addMastTube(mainTop, new THREE.Vector3(0, 4.6, Z_STERN - 0.3), 0.040, 5);
  for (const side of [1, -1]) {
    addMastTube(foreTop, new THREE.Vector3(side * 3.8, 4.2, 15.0), 0.036, 5);
    addMastTube(mainTop, new THREE.Vector3(side * 3.4, 4.2, -17.5), 0.036, 5);
    addMastTube(foreTop, mainTop, 0.026, 5);
  }

  // ---------------- Forecastle, poop, anchors, cranes ----------------
  const foreDeck = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.18, 6.4), M.deck);
  foreDeck.position.set(0, 4.35, 18.2);
  root.add(foreDeck);
  const poopDeck = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.18, 4.8), M.deck);
  poopDeck.position.set(0, 4.20, -19.8);
  root.add(poopDeck);
  // Stern illuminated gallery windows
  const sternWin = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 1.45), M.sternWin);
  sternWin.position.set(0, 2.85, Z_STERN - 0.32);
  sternWin.rotation.y = Math.PI;
  root.add(sternWin);
  const sternGallery = new THREE.Mesh(new THREE.BoxGeometry(6.0, 0.18, 0.95), M.painted);
  sternGallery.position.set(0, 1.95, Z_STERN - 0.55);
  root.add(sternGallery);
  // Anchors + windlass on forecastle
  for (const side of [1, -1]) {
    const anchor = new THREE.Mesh(new THREE.BoxGeometry(0.20, 1.25, 0.28), M.iron);
    anchor.position.set(side * 2.55, 2.95, 19.3);
    anchor.rotation.x = 0.35;
    root.add(anchor);
    const fluke = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.22, 1.05), M.iron);
    fluke.position.set(side * 2.55, 2.42, 19.55);
    fluke.rotation.x = 0.35;
    root.add(fluke);
  }
  const windlass = new THREE.Mesh(new THREE.CylinderGeometry(0.40, 0.40, 2.6, 12), M.iron);
  windlass.rotation.z = Math.PI / 2;
  windlass.position.set(0, 4.75, 18.6);
  root.add(windlass);

  // ---------------- Lifeboats (procedural instancing, 16 boats) ----------------
  const boatGeo = new THREE.CapsuleGeometry(0.42, 2.3, 4, 10);
  boatGeo.rotateX(Math.PI / 2);
  boatGeo.scale(1.0, 0.62, 1.0);
  const lifeboats = new THREE.InstancedMesh(boatGeo, M.lifeboat, 16);
  lifeboats.castShadow = true;
  const boatDummy = new THREE.Object3D();
  let bi = 0;
  for (let k = 0; k < 8; k++) {
    const z = -12.5 + k * 3.4;
    for (const side of [1, -1]) {
      boatDummy.position.set(side * 3.55, 8.55, z);
      boatDummy.rotation.set(0, 0, side * 0.08);
      boatDummy.scale.set(1, 1, 1);
      boatDummy.updateMatrix();
      lifeboats.setMatrixAt(bi++, boatDummy.matrix);
      // Davit arms
      addSteelTube(new THREE.Vector3(side * 3.1, 8.15, z - 1.1), new THREE.Vector3(side * 3.75, 9.2, z - 1.1), 0.05, 5);
      addSteelTube(new THREE.Vector3(side * 3.1, 8.15, z + 1.1), new THREE.Vector3(side * 3.75, 9.2, z + 1.1), 0.05, 5);
      addSteelTube(new THREE.Vector3(side * 3.75, 9.2, z - 1.1), new THREE.Vector3(side * 3.75, 9.2, z + 1.1), 0.04, 5);
    }
  }
  lifeboats.instanceMatrix.needsUpdate = true;
  root.add(lifeboats);

  // ---------------- Deck details: hatches, ventilators, bollards ----------------
  for (const hz of [13.2, -13.4]) {
    const hatch = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.34, 2.4), M.deck);
    hatch.position.set(0, 4.42, hz);
    root.add(hatch);
    const coaming = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.18, 2.6), M.painted);
    coaming.position.set(0, 4.36, hz);
    root.add(coaming);
  }
  for (const vz of [14.8, 9.0, -2.0, -8.5, -16.5]) {
    for (const side of [1, -1]) {
      const vent = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 1.15, 10), M.painted);
      vent.position.set(side * 2.4, 5.95, vz);
      root.add(vent);
      const cowl = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.18, 0.38, 10), M.brass);
      cowl.position.set(side * 2.55, 6.62, vz);
      cowl.rotation.z = side * 0.5;
      root.add(cowl);
    }
  }
  for (let i = 0; i < 14; i++) {
    const z = lerp(-18, 18, i / 13);
    const t = (z - Z_STERN) / HULL_LEN;
    const side = i % 2 ? 1 : -1;
    addSteelTube(new THREE.Vector3(side * halfBeam(t) * 0.80, sheerY(t), z), new THREE.Vector3(side * halfBeam(t) * 0.80, sheerY(t) + 0.42, z), 0.10, 8);
  }

  // ---------------- RGB navigation & accent lights ----------------
  // Port = red, starboard = green, masthead/stern = warm white (real maritime RGB)
  const navRed = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 10), M.lampRed);
  navRed.position.set(-3.3, 8.9, 11.2);
  root.add(navRed);
  const navGreen = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 10), M.lampGreen);
  navGreen.position.set(3.3, 8.9, 11.2);
  root.add(navGreen);
  const mastLamp = new THREE.Mesh(new THREE.SphereGeometry(0.26, 12, 10), M.lampWarm);
  mastLamp.position.set(0, 18.75, 17.5);
  root.add(mastLamp);
  const sternLamp = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 10), M.lampWarm);
  sternLamp.position.set(0, 5.0, Z_STERN - 0.6);
  root.add(sternLamp);

  const lightRed = new THREE.PointLight(0xff2d2d, 16, 16, 2);
  lightRed.position.copy(navRed.position);
  const lightGreen = new THREE.PointLight(0x28ff76, 16, 16, 2);
  lightGreen.position.copy(navGreen.position);
  const lightDeckWarm = new THREE.PointLight(0xffa44a, 26, 24, 2);
  lightDeckWarm.position.set(0, 9.3, 2);
  // User-controllable RGB accent light
  const rgbLight = new THREE.PointLight(0x5ea8ff, 0, 38, 2);
  rgbLight.position.set(0, 7.5, -2);
  root.add(lightRed, lightGreen, lightDeckWarm, rgbLight);

  // ---------------- Flags & funnel smoke ----------------
  const ensign = createFlag(3.4, 2.0, M.flag, 1.3);
  ensign.mesh.position.set(0, 6.2, Z_STERN - 0.2);
  ensign.mesh.rotation.y = Math.PI;
  root.add(ensign.mesh);
  flags.push(ensign);
  const pennant = createFlag(2.6, 0.5, M.flag, 0.0);
  pennant.mesh.position.set(0, 18.9, 17.5);
  root.add(pennant.mesh);
  flags.push(pennant);

  const SMOKE = 120;
  const smokeMat = new THREE.MeshBasicMaterial({
    map: smokeTexture(), transparent: true, depthWrite: false,
    side: THREE.DoubleSide, toneMapped: false, opacity: 0.55,
  });
  const smoke = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), smokeMat, SMOKE);
  smoke.frustumCulled = false;
  smoke.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const smokeData = Array.from({ length: SMOKE }, (_, i) => ({
    funnel: FUNNEL_Z[i % 4],
    age: (i / SMOKE) * 6.5,
    life: 5.0 + (i % 7) * 0.35,
    ox: ((i * 37) % 100) / 100 - 0.5,
    oy: ((i * 71) % 100) / 100 - 0.5,
  }));
  root.add(smoke);

  // Merge steel/railing and dark mast/rigging bars into two draw calls
  const mergedSteel = new THREE.Mesh(mergeGeometries(steelGeos, false), M.rail);
  mergedSteel.castShadow = true;
  root.add(mergedSteel);
  const mergedMasts = new THREE.Mesh(mergeGeometries(mastGeos, false), M.mast);
  mergedMasts.castShadow = true;
  root.add(mergedMasts);

  function setRgbLight(r, g, b, intensity = 1) {
    rgbLight.color.setRGB(r, g, b);
    rgbLight.intensity = intensity;
  }

  function update(time, wind = 1, camera = null) {
    for (const f of flags) f.update(time, wind);
    wheel.rotation.z = Math.sin(time * 0.3) * 0.10;
    if (camera) {
      const q = camera.quaternion;
      const dummy = new THREE.Object3D();
      for (let i = 0; i < SMOKE; i++) {
        const s = smokeData[i];
        const f = (s.age + time) % s.life / s.life;
        dummy.position.set(
          s.ox * (0.6 + f * 3.2) + f * 1.6,
          15.5 + f * 8.5 + s.oy * 0.6,
          s.funnel - f * 24.0
        );
        dummy.quaternion.copy(q);
        const sz = 1.0 + f * 5.5;
        dummy.scale.set(sz, sz, sz);
        dummy.updateMatrix();
        smoke.setMatrixAt(i, dummy.matrix);
      }
      smoke.instanceMatrix.needsUpdate = true;
    }
  }

  return {
    root,
    materials: M,
    update,
    setRgbLight,
    bowLocal: new THREE.Vector3(0, 1.4, 21.0),
    sternLocal: new THREE.Vector3(0, 1.4, -21.0),
    portLocal: new THREE.Vector3(-4.1, 1.4, 0),
    starboardLocal: new THREE.Vector3(4.1, 1.4, 0),
    rollSpan: 8.2,
    bowSprayLocal: new THREE.Vector3(0, 0.8, 21.5),
  };
}
