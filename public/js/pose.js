/*
 * pose.js — stima della posa di una fotocamera da corrispondenze 2D ↔ 3D.
 *
 * Modulo senza dipendenze, utilizzabile sia nel browser (window.PoseSolver)
 * sia in Node (require), così la matematica è testabile senza interfaccia.
 *
 * Convenzioni:
 *  - punti mondo in lat/lng (gradi, WGS84) e quota ellissoidica in metri;
 *  - punti immagine in pixel, origine in alto a sinistra, y verso il basso;
 *  - camera: x a destra, y in basso, z in avanti. x_cam = R · (X − C);
 *  - pixel quadrati, punto principale al centro dell'immagine.
 *
 * Pipeline:
 *  1. i punti mondo vengono portati in un riferimento locale ENU centrato sul
 *     loro baricentro (lavorare in ECEF grezzo, con valori ~6e6, rovina il
 *     condizionamento numerico);
 *  2. stima iniziale: DLT normalizzata (≥ 6 punti non complanari) oppure
 *     omografia del piano (punti complanari, tipico di chi clicca sul terreno);
 *  3. raffinamento Levenberg–Marquardt dell'errore di riproiezione su
 *     rotazione, posizione e — se richiesto — lunghezza focale.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PoseSolver = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const WGS84_A = 6378137.0;
  const WGS84_E2 = 6.69437999014e-3;
  const DEG = Math.PI / 180;
  const FULL_FRAME_DIAGONAL_MM = Math.hypot(36, 24);

  class PoseError extends Error {
    constructor(code, message) {
      super(message || code);
      this.name = 'PoseError';
      this.code = code;
    }
  }

  // ---------------------------------------------------------------- vettori

  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const norm = (a) => Math.hypot(a[0], a[1], a[2]);
  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];
  function normalize(a) {
    const n = norm(a);
    return n > 0 ? scale(a, 1 / n) : [0, 0, 0];
  }
  const matVec = (M, v) => [dot(M[0], v), dot(M[1], v), dot(M[2], v)];
  const transpose3 = (M) => [
    [M[0][0], M[1][0], M[2][0]],
    [M[0][1], M[1][1], M[2][1]],
    [M[0][2], M[1][2], M[2][2]]
  ];
  function matMul3(A, B) {
    const Bt = transpose3(B);
    return A.map((row) => [dot(row, Bt[0]), dot(row, Bt[1]), dot(row, Bt[2])]);
  }
  const det3 = (M) => dot(M[0], cross(M[1], M[2]));

  /** Rotazione da vettore asse-angolo (formula di Rodrigues). */
  function rodrigues(w) {
    const theta = norm(w);
    if (theta < 1e-12) {
      return [
        [1, -w[2], w[1]],
        [w[2], 1, -w[0]],
        [-w[1], w[0], 1]
      ];
    }
    const [x, y, z] = scale(w, 1 / theta);
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    const t = 1 - c;
    return [
      [t * x * x + c, t * x * y - s * z, t * x * z + s * y],
      [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
      [t * x * z - s * y, t * y * z + s * x, t * z * z + c]
    ];
  }

  /** Riporta una matrice quasi-ortogonale a una rotazione propria (righe ortonormali). */
  function orthonormalizeRows(M) {
    const r3 = normalize(M[2]);
    const r2 = normalize(sub(M[1], scale(r3, dot(M[1], r3))));
    const r1 = cross(r2, r3);
    return [r1, r2, r3];
  }

  // ------------------------------------------------------- algebra lineare

  /** Autovalori/autovettori di una matrice simmetrica (Jacobi ciclico). */
  function jacobiEigen(input) {
    const n = input.length;
    const A = input.map((row) => row.slice());
    const V = Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))
    );
    for (let sweep = 0; sweep < 100; sweep++) {
      let off = 0;
      let diag = 0;
      for (let i = 0; i < n; i++) {
        diag += A[i][i] * A[i][i];
        for (let j = i + 1; j < n; j++) off += A[i][j] * A[i][j];
      }
      if (off <= 1e-30 * (diag + off) || off === 0) break;
      for (let p = 0; p < n - 1; p++) {
        for (let q = p + 1; q < n; q++) {
          if (Math.abs(A[p][q]) < 1e-300) continue;
          const theta = (A[q][q] - A[p][p]) / (2 * A[p][q]);
          const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
          const c = 1 / Math.sqrt(t * t + 1);
          const s = t * c;
          for (let k = 0; k < n; k++) {
            const akp = A[k][p];
            const akq = A[k][q];
            A[k][p] = c * akp - s * akq;
            A[k][q] = s * akp + c * akq;
          }
          for (let k = 0; k < n; k++) {
            const apk = A[p][k];
            const aqk = A[q][k];
            A[p][k] = c * apk - s * aqk;
            A[q][k] = s * apk + c * aqk;
          }
          for (let k = 0; k < n; k++) {
            const vkp = V[k][p];
            const vkq = V[k][q];
            V[k][p] = c * vkp - s * vkq;
            V[k][q] = s * vkp + c * vkq;
          }
        }
      }
    }
    const order = Array.from({ length: n }, (_, i) => i).sort((i, j) => A[i][i] - A[j][j]);
    return {
      values: order.map((i) => A[i][i]),
      vectors: order.map((i) => V.map((row) => row[i]))
    };
  }

  /** Vettore (norma 1) che minimizza |A·x|: autovettore minimo di AᵀA. */
  function nullVector(rows) {
    const m = rows[0].length;
    const AtA = Array.from({ length: m }, () => new Array(m).fill(0));
    for (const row of rows) {
      for (let i = 0; i < m; i++) {
        if (row[i] === 0) continue;
        for (let j = i; j < m; j++) AtA[i][j] += row[i] * row[j];
      }
    }
    for (let i = 0; i < m; i++) for (let j = 0; j < i; j++) AtA[i][j] = AtA[j][i];
    return jacobiEigen(AtA).vectors[0];
  }

  /** Risolve A·x = b con eliminazione di Gauss e pivot parziale. */
  function solveLinear(Ain, bin) {
    const n = bin.length;
    const A = Ain.map((row, i) => row.concat(bin[i]));
    for (let col = 0; col < n; col++) {
      let pivot = col;
      for (let r = col + 1; r < n; r++) {
        if (Math.abs(A[r][col]) > Math.abs(A[pivot][col])) pivot = r;
      }
      if (Math.abs(A[pivot][col]) < 1e-300) return null;
      [A[col], A[pivot]] = [A[pivot], A[col]];
      for (let r = col + 1; r < n; r++) {
        const factor = A[r][col] / A[col][col];
        if (factor === 0) continue;
        for (let k = col; k <= n; k++) A[r][k] -= factor * A[col][k];
      }
    }
    const x = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
      let sum = A[i][n];
      for (let k = i + 1; k < n; k++) sum -= A[i][k] * x[k];
      x[i] = sum / A[i][i];
    }
    return x.every(Number.isFinite) ? x : null;
  }

  // ---------------------------------------------------------------- geodesia

  function geodeticToEcef(latDeg, lngDeg, alt) {
    const lat = latDeg * DEG;
    const lng = lngDeg * DEG;
    const sinLat = Math.sin(lat);
    const cosLat = Math.cos(lat);
    const N = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
    return [
      (N + alt) * cosLat * Math.cos(lng),
      (N + alt) * cosLat * Math.sin(lng),
      (N * (1 - WGS84_E2) + alt) * sinLat
    ];
  }

  function ecefToGeodetic(p) {
    const [x, y, z] = p;
    const b = WGS84_A * Math.sqrt(1 - WGS84_E2);
    const ep2 = (WGS84_A * WGS84_A - b * b) / (b * b);
    const rho = Math.hypot(x, y);
    const lng = Math.atan2(y, x);
    let lat = Math.atan2(z * WGS84_A, rho * b);
    // Bowring, iterato: converge in 2–3 passi anche a quote elevate.
    for (let i = 0; i < 5; i++) {
      const beta = Math.atan2(b * Math.sin(lat), WGS84_A * Math.cos(lat));
      const next = Math.atan2(
        z + ep2 * b * Math.sin(beta) ** 3,
        rho - WGS84_E2 * WGS84_A * Math.cos(beta) ** 3
      );
      const done = Math.abs(next - lat) < 1e-14;
      lat = next;
      if (done) break;
    }
    const sinLat = Math.sin(lat);
    const N = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
    const alt =
      Math.abs(Math.cos(lat)) > 1e-6
        ? rho / Math.cos(lat) - N
        : Math.abs(z) - N * (1 - WGS84_E2);
    return { lat: lat / DEG, lng: lng / DEG, alt };
  }

  /** Righe = versori est, nord, su espressi in ECEF. enu = M · (ecef − origine). */
  function enuMatrix(latDeg, lngDeg) {
    const lat = latDeg * DEG;
    const lng = lngDeg * DEG;
    const sinLat = Math.sin(lat);
    const cosLat = Math.cos(lat);
    const sinLng = Math.sin(lng);
    const cosLng = Math.cos(lng);
    return [
      [-sinLng, cosLng, 0],
      [-sinLat * cosLng, -sinLat * sinLng, cosLat],
      [cosLat * cosLng, cosLat * sinLng, sinLat]
    ];
  }

  // ---------------------------------------------------------- focale / FOV

  function focalFromFov(fovDeg, sizePx) {
    return sizePx / 2 / Math.tan((fovDeg * DEG) / 2);
  }

  function fovFromFocal(focalPx, sizePx) {
    return (2 * Math.atan(sizePx / 2 / focalPx)) / DEG;
  }

  /** Focale in pixel da focale equivalente 35 mm (tag EXIF FocalLengthIn35mmFilm). */
  function focalFrom35mm(focal35, width, height) {
    return (Math.hypot(width, height) * focal35) / FULL_FRAME_DIAGONAL_MM;
  }

  // ------------------------------------------------------- stime iniziali

  /** Normalizzazione di Hartley: baricentro nell'origine, distanza media √dim. */
  function hartley(points, dim) {
    const n = points.length;
    const mean = new Array(dim).fill(0);
    for (const p of points) for (let k = 0; k < dim; k++) mean[k] += p[k] / n;
    let dist = 0;
    for (const p of points) {
      let d = 0;
      for (let k = 0; k < dim; k++) d += (p[k] - mean[k]) ** 2;
      dist += Math.sqrt(d) / n;
    }
    const s = dist > 0 ? Math.sqrt(dim) / dist : 1;
    return {
      mean,
      s,
      points: points.map((p) => p.map((value, k) => (value - mean[k]) * s))
    };
  }

  /** Analisi della distribuzione dei punti mondo: piano di best-fit e planarità. */
  function analyzeGeometry(worldPoints) {
    const n = worldPoints.length;
    const centroid = [0, 0, 0];
    for (const p of worldPoints) for (let k = 0; k < 3; k++) centroid[k] += p[k] / n;
    const cov = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0]
    ];
    for (const p of worldPoints) {
      const d = sub(p, centroid);
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cov[i][j] += (d[i] * d[j]) / n;
    }
    const eig = jacobiEigen(cov);
    const sigma = eig.values.map((value) => Math.sqrt(Math.max(0, value)));
    const e1 = normalize(eig.vectors[2]);
    const e2 = normalize(eig.vectors[1]);
    return {
      centroid,
      e1,
      e2,
      normal: cross(e1, e2),
      spread: sigma[2],
      // rapporto fra lo spessore fuori piano e l'estensione maggiore
      planarity: sigma[2] > 0 ? sigma[0] / sigma[2] : 0,
      // quasi allineati: nemmeno un piano è ben definito
      collinearity: sigma[2] > 0 ? sigma[1] / sigma[2] : 0
    };
  }

  /**
   * DLT normalizzata. Restituisce R, C e la focale implicita.
   * Richiede ≥ 6 punti non complanari.
   */
  function initFromDlt(obs) {
    const world = hartley(obs.map((o) => o.X), 3);
    const image = hartley(obs.map((o) => o.x), 2);
    const rows = [];
    for (let i = 0; i < obs.length; i++) {
      const [X, Y, Z] = world.points[i];
      const [u, v] = image.points[i];
      rows.push([X, Y, Z, 1, 0, 0, 0, 0, -u * X, -u * Y, -u * Z, -u]);
      rows.push([0, 0, 0, 0, X, Y, Z, 1, -v * X, -v * Y, -v * Z, -v]);
    }
    const h = nullVector(rows);
    // P' mappa coordinate normalizzate → normalizzate; si torna a quelle reali.
    const Pn = [h.slice(0, 4), h.slice(4, 8), h.slice(8, 12)];
    const denorm = Pn.map((row, r) => {
      const base = r < 2 ? row.map((value) => value / image.s) : row.slice();
      const offset = r < 2 ? image.mean[r] : 0;
      return base.map((value, c) => value + offset * Pn[2][c]);
    });
    const P = denorm.map((row) => {
      const m = [row[0] * world.s, row[1] * world.s, row[2] * world.s];
      return [m[0], m[1], m[2], row[3] - dot(m, world.mean)];
    });
    let M = P.map((row) => row.slice(0, 3));
    let p4 = P.map((row) => row[3]);
    if (det3(M) < 0) {
      M = M.map((row) => scale(row, -1));
      p4 = p4.map((value) => -value);
    }
    const negC = solveLinear(M, p4);
    if (!negC) return null;
    const C = scale(negC, -1);
    // Decomposizione RQ: M = K·R con K triangolare superiore.
    const R = orthonormalizeRows(M);
    const k22 = norm(M[2]);
    const k11 = Math.abs(dot(M[1], R[1]));
    const k00 = Math.abs(dot(M[0], R[0]));
    const f = (k00 + k11) / 2 / k22;
    if (!Number.isFinite(f) || f <= 0) return null;
    return { R, C, f };
  }

  /** Omografia piano → immagine (coordinate immagine centrate sul punto principale). */
  function planeHomography(obs, geometry) {
    const planePoints = obs.map((o) => {
      const d = sub(o.X, geometry.centroid);
      return [dot(d, geometry.e1), dot(d, geometry.e2)];
    });
    const plane = hartley(planePoints, 2);
    const image = hartley(obs.map((o) => o.x), 2);
    const rows = [];
    for (let i = 0; i < obs.length; i++) {
      const [s, t] = plane.points[i];
      const [u, v] = image.points[i];
      rows.push([s, t, 1, 0, 0, 0, -u * s, -u * t, -u]);
      rows.push([0, 0, 0, s, t, 1, -v * s, -v * t, -v]);
    }
    const h = nullVector(rows);
    const Hn = [h.slice(0, 3), h.slice(3, 6), h.slice(6, 9)];
    // H = T_img⁻¹ · Hn · T_piano
    const left = [
      Hn[0].map((value, c) => value / image.s + image.mean[0] * Hn[2][c]),
      Hn[1].map((value, c) => value / image.s + image.mean[1] * Hn[2][c]),
      Hn[2].slice()
    ];
    return left.map((row) => [
      row[0] * plane.s,
      row[1] * plane.s,
      row[2] - plane.s * (row[0] * plane.mean[0] + row[1] * plane.mean[1])
    ]);
  }

  /**
   * Focale da una singola omografia: le prime due colonne di K⁻¹H devono essere
   * ortogonali e di pari norma. Degenere se il piano è quasi parallelo al sensore.
   */
  function focalFromHomography(H) {
    const a1 = -(H[0][0] * H[0][1] + H[1][0] * H[1][1]);
    const b1 = H[2][0] * H[2][1];
    const a2 = H[0][0] ** 2 + H[1][0] ** 2 - H[0][1] ** 2 - H[1][1] ** 2;
    const b2 = H[2][1] ** 2 - H[2][0] ** 2;
    const denominator = b1 * b1 + b2 * b2;
    const scaleRef = (H[2][0] ** 2 + H[2][1] ** 2) ** 2;
    if (!(denominator > 1e-6 * scaleRef) || denominator === 0) return null;
    const f2 = (a1 * b1 + a2 * b2) / denominator;
    return f2 > 0 && Number.isFinite(f2) ? Math.sqrt(f2) : null;
  }

  /** Posa da omografia con focale nota. */
  function initFromHomography(H, geometry, f) {
    let h1 = [H[0][0] / f, H[1][0] / f, H[2][0]];
    let h2 = [H[0][1] / f, H[1][1] / f, H[2][1]];
    let h3 = [H[0][2] / f, H[1][2] / f, H[2][2]];
    const lambda = 2 / (norm(h1) + norm(h2));
    if (!Number.isFinite(lambda)) return null;
    // il baricentro del piano deve stare davanti alla fotocamera
    const sign = h3[2] < 0 ? -1 : 1;
    h1 = scale(h1, lambda * sign);
    h2 = scale(h2, lambda * sign);
    h3 = scale(h3, lambda * sign);
    // Colonne della rotazione piano → camera, ortonormalizzate.
    const c1 = normalize(h1);
    const c2 = normalize(sub(h2, scale(c1, dot(h2, c1))));
    const c3 = cross(c1, c2);
    const Rpc = transpose3([c1, c2, c3]);
    const B = [geometry.e1, geometry.e2, geometry.normal]; // mondo → piano
    const R = matMul3(Rpc, B);
    const C = sub(geometry.centroid, matVec(transpose3(R), h3));
    return { R, C, f };
  }

  // ---------------------------------------------------------- raffinamento

  function project(R, C, f, X) {
    const p = matVec(R, sub(X, C));
    return { x: (f * p[0]) / p[2], y: (f * p[1]) / p[2], depth: p[2] };
  }

  function residuals(state, obs) {
    const out = new Array(obs.length * 2);
    for (let i = 0; i < obs.length; i++) {
      const p = project(state.R, state.C, state.f, obs[i].X);
      if (p.depth <= 1e-9) {
        // punto dietro la fotocamera: penalità grande ma finita
        out[2 * i] = 1e6;
        out[2 * i + 1] = 1e6;
      } else {
        out[2 * i] = p.x - obs[i].x[0];
        out[2 * i + 1] = p.y - obs[i].x[1];
      }
    }
    return out;
  }

  function applyDelta(state, delta, steps) {
    return {
      R: orthonormalizeRows(matMul3(rodrigues(delta.slice(0, 3)), state.R)),
      C: add(state.C, scale(delta.slice(3, 6), steps.position)),
      f: delta.length > 6 ? state.f * Math.exp(delta[6]) : state.f
    };
  }

  const sumSquares = (values) => values.reduce((acc, value) => acc + value * value, 0);

  function numericJacobian(state, obs, nParams, steps) {
    const m = obs.length * 2;
    const J = Array.from({ length: m }, () => new Array(nParams).fill(0));
    const h = 1e-6;
    for (let k = 0; k < nParams; k++) {
      const delta = new Array(nParams).fill(0);
      delta[k] = h;
      const plus = residuals(applyDelta(state, delta, steps), obs);
      delta[k] = -h;
      const minus = residuals(applyDelta(state, delta, steps), obs);
      for (let i = 0; i < m; i++) J[i][k] = (plus[i] - minus[i]) / (2 * h);
    }
    return J;
  }

  function normalEquations(J, r) {
    const n = J[0].length;
    const JtJ = Array.from({ length: n }, () => new Array(n).fill(0));
    const Jtr = new Array(n).fill(0);
    for (let i = 0; i < J.length; i++) {
      for (let a = 0; a < n; a++) {
        Jtr[a] += J[i][a] * r[i];
        for (let b = a; b < n; b++) JtJ[a][b] += J[i][a] * J[i][b];
      }
    }
    for (let a = 0; a < n; a++) for (let b = 0; b < a; b++) JtJ[a][b] = JtJ[b][a];
    return { JtJ, Jtr };
  }

  /** Levenberg–Marquardt sull'errore di riproiezione. */
  function refine(initial, obs, freeFocal) {
    const nParams = freeFocal ? 7 : 6;
    let state = { R: orthonormalizeRows(initial.R), C: initial.C.slice(), f: initial.f };
    let r = residuals(state, obs);
    let cost = sumSquares(r);
    let lambda = 1e-3;
    let steps = { position: 1 };
    for (let iteration = 0; iteration < 200; iteration++) {
      // la posizione viene scalata sulla distanza dalla scena: passi comparabili
      const distance = obs.reduce((acc, o) => acc + norm(sub(o.X, state.C)), 0) / obs.length;
      steps = { position: Math.max(distance, 1e-3) };
      const J = numericJacobian(state, obs, nParams, steps);
      const { JtJ, Jtr } = normalEquations(J, r);
      let improved = false;
      for (let attempt = 0; attempt < 12; attempt++) {
        const A = JtJ.map((row, i) =>
          row.map((value, j) => (i === j ? value * (1 + lambda) + 1e-12 : value))
        );
        const delta = solveLinear(A, Jtr.map((value) => -value));
        if (delta) {
          const candidate = applyDelta(state, delta, steps);
          const candidateResiduals = residuals(candidate, obs);
          const candidateCost = sumSquares(candidateResiduals);
          if (Number.isFinite(candidateCost) && candidateCost < cost) {
            const gain = (cost - candidateCost) / Math.max(cost, 1e-300);
            state = candidate;
            r = candidateResiduals;
            cost = candidateCost;
            lambda = Math.max(lambda / 10, 1e-12);
            improved = gain > 1e-12;
            break;
          }
        }
        lambda *= 10;
      }
      if (!improved || cost < 1e-20) break;
    }

    // Incertezza: covarianza = σ² (JᵀJ)⁻¹, σ² dalla somma dei residui.
    let positionCovariance = null;
    const dof = obs.length * 2 - nParams;
    if (dof > 0) {
      const J = numericJacobian(state, obs, nParams, steps);
      const { JtJ } = normalEquations(J, r);
      const sigma2 = cost / dof;
      const columns = [3, 4, 5].map((k) => {
        const unit = new Array(nParams).fill(0);
        unit[k] = 1;
        return solveLinear(JtJ, unit);
      });
      if (columns.every(Boolean)) {
        const s2 = steps.position * steps.position;
        positionCovariance = [0, 1, 2].map((i) =>
          [0, 1, 2].map((j) => columns[j][3 + i] * sigma2 * s2)
        );
      }
    }
    return { ...state, cost, residuals: r, positionCovariance };
  }

  // ------------------------------------------------------------------ API

  /**
   * @param {object} input
   * @param {Array<{id:*, u:number, v:number, lat:number, lng:number, alt:number}>} input.points
   * @param {number} input.width   larghezza immagine (px)
   * @param {number} input.height  altezza immagine (px)
   * @param {number} [input.focalPx] focale nota o ipotizzata (px)
   * @param {boolean} [input.estimateFocal=true] se stimare la focale dai punti
   */
  function solvePose(input) {
    const { points, width, height } = input;
    const estimateFocal = input.estimateFocal !== false;
    if (!(width > 0) || !(height > 0)) {
      throw new PoseError('NO_IMAGE', 'Dimensioni immagine non valide.');
    }
    const valid = (points || []).filter((p) =>
      [p.u, p.v, p.lat, p.lng, p.alt].every(Number.isFinite)
    );
    if (valid.length < 4) {
      throw new PoseError('TOO_FEW_POINTS', 'Servono almeno 4 corrispondenze complete.');
    }
    const guessFocal =
      input.focalPx > 0 && Number.isFinite(input.focalPx)
        ? input.focalPx
        : focalFromFov(65, Math.max(width, height));
    if (!estimateFocal && !(input.focalPx > 0)) {
      throw new PoseError('NO_FOCAL', 'Con la focale bloccata serve un valore di focale.');
    }

    // 1. riferimento locale ENU centrato sul baricentro dei punti
    const ecefPoints = valid.map((p) => geodeticToEcef(p.lat, p.lng, p.alt));
    const originEcef = [0, 1, 2].map(
      (k) => ecefPoints.reduce((acc, p) => acc + p[k], 0) / ecefPoints.length
    );
    const originGeo = ecefToGeodetic(originEcef);
    const toEnu = enuMatrix(originGeo.lat, originGeo.lng);
    const cx = width / 2;
    const cy = height / 2;
    const obs = valid.map((p, i) => ({
      id: p.id,
      X: matVec(toEnu, sub(ecefPoints[i], originEcef)),
      x: [p.u - cx, p.v - cy]
    }));

    const geometry = analyzeGeometry(obs.map((o) => o.X));
    if (!(geometry.spread > 0) || geometry.collinearity < 0.02) {
      throw new PoseError(
        'DEGENERATE_POINTS',
        'I punti sulla mappa sono coincidenti o quasi allineati: distribuiscili meglio.'
      );
    }
    const imageGeometry = hartley(obs.map((o) => o.x), 2);
    if (!(imageGeometry.s < 1e6)) {
      throw new PoseError('DEGENERATE_POINTS', 'I punti sulla foto sono coincidenti.');
    }

    const planar = geometry.planarity < 0.02;
    const warnings = [];

    // 2. stime iniziali candidate
    const candidates = [];
    if (!planar && obs.length >= 6) {
      const dlt = initFromDlt(obs);
      if (dlt) {
        candidates.push({ ...dlt, f: estimateFocal ? dlt.f : guessFocal, method: 'dlt' });
      }
    }
    const H = planeHomography(obs, geometry);
    const focalCandidates = estimateFocal ? [] : [guessFocal];
    if (estimateFocal) {
      const fromH = focalFromHomography(H);
      const diagonal = Math.hypot(width, height);
      if (fromH && fromH > diagonal * 0.15 && fromH < diagonal * 15) focalCandidates.push(fromH);
      focalCandidates.push(guessFocal);
    }
    for (const f of focalCandidates) {
      const init = initFromHomography(H, geometry, f);
      if (init) candidates.push({ ...init, method: 'homography' });
    }
    if (!candidates.length) {
      throw new PoseError('NO_SOLUTION', 'Impossibile inizializzare la stima della posa.');
    }

    // 3. raffinamento. La focale è libera solo se i dati la vincolano davvero.
    const freeFocal = estimateFocal && obs.length >= 5;
    let best = null;
    for (const candidate of candidates) {
      const refined = refine(candidate, obs, freeFocal);
      const inFront = obs.every((o) => project(refined.R, refined.C, refined.f, o.X).depth > 0);
      if (!inFront || !Number.isFinite(refined.cost)) continue;
      if (!best || refined.cost < best.cost) best = { ...refined, method: candidate.method };
    }
    if (!best) {
      throw new PoseError(
        'NO_SOLUTION',
        'Nessuna posa coerente: controlla che ogni punto foto sia abbinato al punto giusto sulla mappa.'
      );
    }

    // 4. risultati
    const fromEnu = transpose3(toEnu);
    const cameraEcef = add(originEcef, matVec(fromEnu, best.C));
    const cameraGeo = ecefToGeodetic(cameraEcef);
    const Rt = transpose3(best.R); // colonne = assi camera nel riferimento ENU dei punti
    const directionEcef = normalize(matVec(fromEnu, Rt.map((row) => row[2])));
    const rightEcef = normalize(matVec(fromEnu, Rt.map((row) => row[0])));
    const downEcef = normalize(matVec(fromEnu, Rt.map((row) => row[1])));
    // angoli nel riferimento ENU locale della fotocamera
    const cameraEnu = enuMatrix(cameraGeo.lat, cameraGeo.lng);
    const forward = matVec(cameraEnu, directionEcef);
    const right = matVec(cameraEnu, rightEcef);
    const heading = (Math.atan2(forward[0], forward[1]) / DEG + 360) % 360;
    const pitch = Math.asin(Math.max(-1, Math.min(1, forward[2]))) / DEG;
    let roll = 0;
    const levelRight = cross(forward, [0, 0, 1]);
    if (norm(levelRight) > 1e-6) {
      const r0 = normalize(levelRight);
      const d0 = cross(forward, r0);
      roll = Math.atan2(dot(right, d0), dot(right, r0)) / DEG;
    }

    const perPoint = obs.map((o, i) => {
      const p = project(best.R, best.C, best.f, o.X);
      const dx = best.residuals[2 * i];
      const dy = best.residuals[2 * i + 1];
      return {
        id: o.id,
        u: p.x + cx,
        v: p.y + cy,
        error: Math.hypot(dx, dy),
        distance: norm(sub(o.X, best.C))
      };
    });
    const rms = Math.sqrt(best.cost / obs.length);
    const meanError = perPoint.reduce((acc, p) => acc + p.error, 0) / perPoint.length;
    const diagonal = Math.hypot(width, height);

    let sigma = null;
    if (best.positionCovariance) {
      const cov = best.positionCovariance;
      const horizontal = Math.sqrt(Math.max(0, cov[0][0] + cov[1][1]));
      const vertical = Math.sqrt(Math.max(0, cov[2][2]));
      if (Number.isFinite(horizontal) && Number.isFinite(vertical)) sigma = { horizontal, vertical };
    }

    if (planar) warnings.push('PLANAR');
    if (planar && freeFocal) warnings.push('FOCAL_WEAK');
    if (!freeFocal && estimateFocal) warnings.push('FOCAL_ASSUMED');
    if (obs.length < 6) warnings.push('FEW_POINTS');
    if (rms > diagonal * 0.01) warnings.push('HIGH_ERROR');
    const hfov = fovFromFocal(best.f, width);
    if (hfov < 5 || hfov > 140) warnings.push('ODD_FOCAL');
    if (imageGeometry.s > Math.SQRT2 / (diagonal * 0.08)) warnings.push('CLUSTERED');

    return {
      camera: {
        lat: cameraGeo.lat,
        lng: cameraGeo.lng,
        alt: cameraGeo.alt,
        heading,
        pitch,
        roll,
        // convenzione "mappa": 0° = verso il basso, 90° = orizzonte
        tilt: 90 + pitch
      },
      focalPx: best.f,
      focalEstimated: freeFocal,
      focal35mm: (best.f * FULL_FRAME_DIAGONAL_MM) / diagonal,
      hfov,
      vfov: fovFromFocal(best.f, height),
      rms,
      meanError,
      points: perPoint,
      planar,
      planarity: geometry.planarity,
      method: best.method,
      sigma,
      warnings,
      ecef: {
        position: cameraEcef,
        direction: directionEcef,
        up: scale(downEcef, -1),
        right: rightEcef
      }
    };
  }

  return {
    solvePose,
    PoseError,
    geodeticToEcef,
    ecefToGeodetic,
    enuMatrix,
    focalFromFov,
    fovFromFocal,
    focalFrom35mm,
    // esposti per i test
    _internal: { jacobiEigen, nullVector, solveLinear, rodrigues, analyzeGeometry }
  };
});
