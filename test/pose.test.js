'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Pose = require('../public/js/pose.js');

const DEG = Math.PI / 180;

/** Generatore pseudo-casuale deterministico (mulberry32). */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(random) {
  const u = Math.max(random(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];

/**
 * Modello diretto indipendente dal solver: proietta punti geografici con una
 * fotocamera definita da posizione, heading/pitch/roll e focale.
 */
function makeCamera({ lat, lng, alt, heading, pitch, roll = 0, focalPx, width, height }) {
  const C = Pose.geodeticToEcef(lat, lng, alt);
  const enu = Pose.enuMatrix(lat, lng); // righe: est, nord, su in ECEF
  const toEcef = (v) => [0, 1, 2].map((k) => enu[0][k] * v[0] + enu[1][k] * v[1] + enu[2][k] * v[2]);
  const h = heading * DEG;
  const p = pitch * DEG;
  const r = roll * DEG;
  const forward = [Math.sin(h) * Math.cos(p), Math.cos(h) * Math.cos(p), Math.sin(p)];
  const right0 = cross(forward, [0, 0, 1]);
  const n = Math.hypot(...right0);
  const r0 = right0.map((value) => value / n);
  const d0 = cross(forward, r0);
  const right = r0.map((value, k) => Math.cos(r) * value + Math.sin(r) * d0[k]);
  const down = cross(forward, right);
  const axes = [toEcef(right), toEcef(down), toEcef(forward)];
  return {
    project(point) {
      const X = Pose.geodeticToEcef(point.lat, point.lng, point.alt);
      const d = [X[0] - C[0], X[1] - C[1], X[2] - C[2]];
      const z = dot(axes[2], d);
      return {
        u: width / 2 + (focalPx * dot(axes[0], d)) / z,
        v: height / 2 + (focalPx * dot(axes[1], d)) / z,
        depth: z
      };
    }
  };
}

/** Punto a (est, nord) metri da un'origine, a quota data. */
function offsetPoint(origin, east, north, alt) {
  const metersPerDegLat = 111132;
  const metersPerDegLng = 111320 * Math.cos(origin.lat * DEG);
  return {
    lat: origin.lat + north / metersPerDegLat,
    lng: origin.lng + east / metersPerDegLng,
    alt
  };
}

function horizontalDistance(a, b) {
  const A = Pose.geodeticToEcef(a.lat, a.lng, 0);
  const B = Pose.geodeticToEcef(b.lat, b.lng, 0);
  return Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]);
}

function angleDiff(a, b) {
  return Math.abs(((a - b + 540) % 360) - 180);
}

const WIDTH = 4000;
const HEIGHT = 3000;
const TARGET = { lat: 48.85837, lng: 2.29448 };

function scenario({ camera, layout, noise = 0, seed = 1 }) {
  const random = rng(seed);
  const cam = makeCamera({ ...camera, width: WIDTH, height: HEIGHT });
  const points = [];
  layout.forEach(([east, north, alt], index) => {
    const world = offsetPoint(TARGET, east, north, alt);
    const image = cam.project(world);
    assert.ok(image.depth > 0, 'il punto di test deve stare davanti alla fotocamera');
    points.push({
      id: index + 1,
      u: image.u + noise * gaussian(random),
      v: image.v + noise * gaussian(random),
      ...world
    });
  });
  return points;
}

const CAMERA = {
  ...offsetPoint(TARGET, -180, -260, 0),
  alt: 62,
  heading: 34,
  pitch: -9,
  roll: 2.5,
  focalPx: 3100
};

const LAYOUT_3D = [
  [-60, 20, 35],
  [40, -30, 36],
  [10, 60, 150],
  [-20, 90, 90],
  [80, 40, 60],
  [-90, -10, 48],
  [0, 0, 330],
  [55, 110, 40],
  [-45, 70, 200]
];

const LAYOUT_GROUND = [
  [-80, -20, 35],
  [60, -40, 35],
  [90, 70, 35],
  [-30, 120, 35],
  [10, 30, 35],
  [-110, 60, 35],
  [40, 150, 35],
  [120, -10, 35]
];

test('conversioni geodetiche: andata e ritorno', () => {
  for (const [lat, lng, alt] of [
    [48.85837, 2.29448, 35],
    [-33.8568, 151.2153, 4],
    [0, 0, 0],
    [78.2, -15.6, 1200],
    [45.4642, 9.19, 9000]
  ]) {
    const back = Pose.ecefToGeodetic(Pose.geodeticToEcef(lat, lng, alt));
    assert.ok(Math.abs(back.lat - lat) < 1e-9, `lat ${lat}`);
    assert.ok(Math.abs(back.lng - lng) < 1e-9, `lng ${lng}`);
    assert.ok(Math.abs(back.alt - alt) < 1e-4, `alt ${alt}`);
  }
});

test('focale e campo visivo sono coerenti', () => {
  const f = Pose.focalFromFov(60, 4000);
  assert.ok(Math.abs(Pose.fovFromFocal(f, 4000) - 60) < 1e-9);
  // 3:2 pieno formato: 36 mm di larghezza ↔ focale 35 mm equivalente
  const f35 = Pose.focalFrom35mm(50, 6000, 4000);
  assert.ok(Math.abs(f35 - (50 / 36) * 6000) < 1e-6);
});

test('punti 3D senza rumore: posa e focale esatte', () => {
  const points = scenario({ camera: CAMERA, layout: LAYOUT_3D });
  const result = Pose.solvePose({ points, width: WIDTH, height: HEIGHT });
  assert.equal(result.planar, false);
  assert.ok(result.rms < 1e-3, `rms ${result.rms}`);
  assert.ok(horizontalDistance(result.camera, CAMERA) < 0.01);
  assert.ok(Math.abs(result.camera.alt - CAMERA.alt) < 0.01);
  assert.ok(angleDiff(result.camera.heading, CAMERA.heading) < 0.01);
  assert.ok(Math.abs(result.camera.pitch - CAMERA.pitch) < 0.01);
  assert.ok(Math.abs(result.camera.roll - CAMERA.roll) < 0.01);
  assert.ok(Math.abs(result.focalPx - CAMERA.focalPx) < 0.5);
  assert.equal(result.focalEstimated, true);
});

test('punti 3D con rumore di 2 px: errore di pochi metri', () => {
  const points = scenario({ camera: CAMERA, layout: LAYOUT_3D, noise: 2, seed: 7 });
  const result = Pose.solvePose({ points, width: WIDTH, height: HEIGHT });
  assert.ok(result.rms < 6, `rms ${result.rms}`);
  assert.ok(horizontalDistance(result.camera, CAMERA) < 8);
  assert.ok(Math.abs(result.camera.alt - CAMERA.alt) < 5);
  assert.ok(angleDiff(result.camera.heading, CAMERA.heading) < 1);
  assert.ok(result.sigma && result.sigma.horizontal > 0);
});

test('punti complanari (tutti a terra) con focale nota', () => {
  const camera = { ...CAMERA, alt: 180, pitch: -28 };
  const points = scenario({ camera, layout: LAYOUT_GROUND });
  const result = Pose.solvePose({
    points,
    width: WIDTH,
    height: HEIGHT,
    focalPx: camera.focalPx,
    estimateFocal: false
  });
  assert.equal(result.planar, true);
  assert.ok(result.warnings.includes('PLANAR'));
  assert.ok(result.rms < 1e-3, `rms ${result.rms}`);
  assert.ok(horizontalDistance(result.camera, camera) < 0.05);
  assert.ok(Math.abs(result.camera.alt - camera.alt) < 0.05);
  assert.ok(angleDiff(result.camera.heading, camera.heading) < 0.01);
  assert.ok(Math.abs(result.camera.pitch - camera.pitch) < 0.01);
});

test('punti complanari con focale da stimare', () => {
  const camera = { ...CAMERA, alt: 180, pitch: -28 };
  const points = scenario({ camera, layout: LAYOUT_GROUND });
  // ipotesi iniziale volutamente sbagliata: il solver deve correggerla
  const result = Pose.solvePose({ points, width: WIDTH, height: HEIGHT, focalPx: 2000 });
  assert.ok(result.warnings.includes('FOCAL_WEAK'));
  assert.ok(result.rms < 1e-2, `rms ${result.rms}`);
  assert.ok(Math.abs(result.focalPx - camera.focalPx) < 5, `focale ${result.focalPx}`);
  assert.ok(horizontalDistance(result.camera, camera) < 1);
});

test('quattro punti a terra: minimo indispensabile, focale nota', () => {
  const camera = { ...CAMERA, alt: 120, pitch: -24, roll: 0 };
  const points = scenario({ camera, layout: LAYOUT_GROUND.slice(0, 4) });
  const result = Pose.solvePose({
    points,
    width: WIDTH,
    height: HEIGHT,
    focalPx: camera.focalPx,
    estimateFocal: false
  });
  assert.ok(result.warnings.includes('FEW_POINTS'));
  assert.ok(horizontalDistance(result.camera, camera) < 0.1);
  assert.ok(Math.abs(result.camera.alt - camera.alt) < 0.1);
});

test('foto verticale, emisfero sud, vista verso ovest', () => {
  const origin = { lat: -33.8568, lng: 151.2153 };
  const width = 3000;
  const height = 4000;
  const camera = {
    lat: origin.lat + 0.0006,
    lng: origin.lng + 0.004,
    alt: 25,
    heading: 262,
    pitch: 4,
    roll: -3,
    focalPx: 3400
  };
  const cam = makeCamera({ ...camera, width, height });
  const layout = [
    [-40, -30, 5],
    [-10, 40, 60],
    [30, -10, 20],
    [-60, 10, 45],
    [0, 0, 67],
    [20, 50, 12],
    [-30, -60, 30]
  ];
  const metersPerDegLng = 111320 * Math.cos(origin.lat * DEG);
  const points = layout.map(([east, north, alt], index) => {
    const world = { lat: origin.lat + north / 111132, lng: origin.lng + east / metersPerDegLng, alt };
    const image = cam.project(world);
    assert.ok(image.depth > 0);
    return { id: index, u: image.u, v: image.v, ...world };
  });
  const result = Pose.solvePose({ points, width, height });
  assert.ok(horizontalDistance(result.camera, camera) < 0.05);
  assert.ok(angleDiff(result.camera.heading, camera.heading) < 0.01);
  assert.ok(Math.abs(result.camera.pitch - camera.pitch) < 0.01);
  assert.ok(Math.abs(result.camera.roll - camera.roll) < 0.01);
});

test('i vettori ECEF restituiti descrivono davvero la fotocamera', () => {
  const points = scenario({ camera: CAMERA, layout: LAYOUT_3D });
  const result = Pose.solvePose({ points, width: WIDTH, height: HEIGHT });
  const { direction, up, right } = result.ecef;
  assert.ok(Math.abs(Math.hypot(...direction) - 1) < 1e-9);
  assert.ok(Math.abs(dot(direction, up)) < 1e-9);
  // stessa convenzione di Cesium: destra = direzione × su
  const c = cross(direction, up);
  assert.ok(Math.hypot(c[0] - right[0], c[1] - right[1], c[2] - right[2]) < 1e-9);
  // i residui per punto riportano la riproiezione in pixel immagine
  for (const p of result.points) {
    const source = points.find((item) => item.id === p.id);
    assert.ok(Math.hypot(p.u - source.u, p.v - source.v) < 1e-2);
  }
});

test('un abbinamento sbagliato fa salire l\'errore e viene segnalato', () => {
  const points = scenario({ camera: CAMERA, layout: LAYOUT_3D });
  // scambio di due punti mappa
  [points[1].lat, points[4].lat] = [points[4].lat, points[1].lat];
  [points[1].lng, points[4].lng] = [points[4].lng, points[1].lng];
  let outcome;
  try {
    outcome = Pose.solvePose({ points, width: WIDTH, height: HEIGHT });
  } catch (error) {
    assert.ok(error instanceof Pose.PoseError);
    return;
  }
  assert.ok(outcome.warnings.includes('HIGH_ERROR'), `rms ${outcome.rms}`);
});

test('input insufficienti o degeneri producono errori espliciti', () => {
  const points = scenario({ camera: CAMERA, layout: LAYOUT_3D });
  assert.throws(
    () => Pose.solvePose({ points: points.slice(0, 3), width: WIDTH, height: HEIGHT }),
    (error) => error.code === 'TOO_FEW_POINTS'
  );
  assert.throws(
    () => Pose.solvePose({ points, width: 0, height: 0 }),
    (error) => error.code === 'NO_IMAGE'
  );
  const aligned = [0, 1, 2, 3, 4, 5].map((i) => ({
    id: i,
    u: 500 + i * 300,
    v: 1500,
    ...offsetPoint(TARGET, i * 20, i * 20, 35)
  }));
  assert.throws(
    () => Pose.solvePose({ points: aligned, width: WIDTH, height: HEIGHT }),
    (error) => error.code === 'DEGENERATE_POINTS'
  );
  assert.throws(
    () => Pose.solvePose({ points, width: WIDTH, height: HEIGHT, estimateFocal: false }),
    (error) => error.code === 'NO_FOCAL'
  );
});
