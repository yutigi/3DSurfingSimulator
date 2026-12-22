// wave.js - the breaking wave.
//
// A heightfield cannot overhang, so the wave is a parametric surface P(X, s):
//   X  distance along the crest measured from the curl (+X = unbroken shoulder ahead, -X = already broken)
//   s  0..1 across the wave: flat water in front -> trough -> face -> ceiling -> lip tip -> back of lip -> crest -> back
// In the frame that travels with the curl the shape is steady and the water flows THROUGH it, so the whole
// surface can be baked once into textures that the GPU and the physics both read. Same numbers, no mismatch.
//
// Cross-sections are cubic B-splines (curvature-continuous, so reflections stay clean) and the control points
// are carried along the crest by natural cubic splines. The thrown lip follows a ballistic arc.
'use strict';
(function (S) {
  const { clamp, mix, smooth } = S;
  const NS = 512, NP = 320, NC = 30;            // samples across, samples along, control points per section
  const X_MIN = -90, X_MAX = 140, X_MID = -5, X_K = 7;
  const A0 = Math.asinh((X_MIN - X_MID) / X_K), A1 = Math.asinh((X_MAX - X_MID) / X_K);
  const xToP = (X) => (Math.asinh((clamp(X, X_MIN, X_MAX) - X_MID) / X_K) - A0) / (A1 - A0);
  const pToX = (p) => X_MID + X_K * Math.sinh(A0 + (A1 - A0) * p);

  const G = 9.81;
  const C = 9.0;                                // wave speed toward shore, m/s
  const LANDMARK = { trough: 7, mid: 10, ceil: 13, tip: 17, crest: 21 }; // control point indices
  const sOf = (i) => clamp((i - 1) / (NC - 3), 0, 1);

  // ---- control nets --------------------------------------------------------------------------------------
  // Every row: [h, y] pairs, h = metres toward shore, y = metres above still water.
  const FRONT = [[30, 0], [22, 0], [16, 0], [11.5, -.02], [8.4, -.08], [6.0, -.16], [4.2, -.24]];
  const BACK = (y25, y26) => [[-10.8, y25], [-16.2, y26], [-23, y26 * .22], [-31, 0], [-40, 0]];
  const sec = (front, mid, y25, y26) => [...FRONT.slice(0, 7 - front.length), ...front, ...mid, ...BACK(y25, y26)];

  const SWELL = sec([[4.5, -.2]], [[2.8, -.17], [1.2, .02], [-.3, .36], [-1.6, .85], [-2.7, 1.38], [-3.6, 1.82], [-4.25, 2.1], [-4.7, 2.27], [-5.0, 2.37], [-5.3, 2.44], [-5.6, 2.5],
    [-5.9, 2.54], [-6.25, 2.57], [-6.65, 2.58], [-7.15, 2.56], [-7.8, 2.47], [-8.6, 2.28], [-9.6, 1.96]], 1.56, .5);
  const STEEP = sec([], [[2.5, -.28], [1.4, -.02], [.45, .52], [-.35, 1.32], [-1.0, 2.2], [-1.5, 2.95], [-1.88, 3.45], [-2.12, 3.72], [-2.3, 3.88], [-2.46, 4.0], [-2.62, 4.09],
    [-2.8, 4.16], [-3.0, 4.21], [-3.3, 4.24], [-3.75, 4.21], [-4.6, 4.03], [-6.0, 3.5], [-8.1, 2.6]], 1.62, .62);
  const VERT = sec([], [[2.2, -.32], [1.12, .0], [.24, .66], [-.42, 1.56], [-.84, 2.52], [-1.03, 3.32], [-1.08, 3.84], [-1.1, 4.07], [-1.12, 4.21], [-1.16, 4.32], [-1.25, 4.42],
    [-1.4, 4.5], [-1.64, 4.55], [-1.98, 4.57], [-2.5, 4.52], [-3.4, 4.3], [-5.0, 3.72], [-7.3, 2.78]], 1.7, .66);
  const THROW1 = sec([], [[2.2, -.32], [1.02, .02], [.06, .7], [-.64, 1.6], [-1.05, 2.6], [-1.12, 3.42], [-.82, 3.9], [-.44, 4.06], [-.06, 4.06], [.28, 3.98], [.62, 3.84],
    [.56, 4.16], [.18, 4.42], [-.4, 4.64], [-1.25, 4.74], [-2.55, 4.52], [-4.4, 3.9], [-7.0, 2.9]], 1.75, .68);
  const THROW2 = sec([], [[2.2, -.32], [.98, .05], [-.06, .76], [-.8, 1.68], [-1.16, 2.7], [-1.0, 3.56], [-.38, 4.03], [.36, 4.1], [1.06, 3.84], [1.62, 3.3], [2.1, 2.5],
    [2.22, 3.0], [1.86, 3.74], [1.08, 4.42], [-.08, 4.77], [-1.7, 4.66], [-3.9, 4.05], [-6.7, 2.98]], 1.78, .7);
  const TUBE = sec([], [[2.3, -.3], [.98, .08], [-.16, .8], [-.92, 1.76], [-1.2, 2.8], [-.9, 3.68], [-.02, 4.14], [1.1, 3.98], [2.14, 3.14], [2.92, 1.7], [3.42, -.9],
    [3.6, 1.1], [3.2, 2.78], [2.24, 4.05], [.9, 4.7], [-1.0, 4.74], [-3.4, 4.14], [-6.4, 3.02]], 1.78, .7);
  const TUBE2 = sec([[12.4, 0], [9.0, .25], [6.7, 1.15], [5.1, 1.8], [4.15, 1.2]], [[2.3, -.22], [1.0, .1], [-.12, .8], [-.85, 1.72], [-1.1, 2.7], [-.82, 3.5], [0, 3.94], [1.06, 3.8], [2.05, 3.0], [2.9, 1.6], [3.75, -.5],
    [4.6, 1.2], [3.75, 2.9], [2.45, 4.0], [.95, 4.52], [-.95, 4.55], [-3.3, 3.98], [-6.3, 2.92]], 1.75, .7);
  const CLOSE = sec([[14, .05], [10.6, .5], [8.1, 1.55], [6.1, 2.4], [4.9, 2.5]], [[4.2, 1.7], [3.0, 1.0], [2.0, 1.1], [1.4, 1.5], [1.3, 1.95], [1.6, 2.3], [2.1, 2.45], [2.65, 2.35], [3.1, 2.05], [3.8, 1.7], [4.9, 1.6],
    [5.5, 2.3], [4.5, 3.15], [3.1, 3.66], [1.4, 3.86], [-.7, 3.76], [-3.2, 3.3], [-6.3, 2.45]], 1.52, .65);
  const BORE = sec([[14.5, .1], [11.6, .55], [9.4, 1.35], [7.6, 1.85], [6.2, 2.05]], [[5.5, 1.8], [5.0, 1.45], [4.6, 1.35], [4.4, 1.4], [4.35, 1.48], [4.4, 1.55], [4.5, 1.6], [4.65, 1.6], [4.85, 1.58], [5.4, 1.6], [6.2, 1.6],
    [6.7, 1.95], [5.4, 2.4], [3.6, 2.5], [1.5, 2.55], [-.6, 2.45], [-3.2, 2.1], [-6.5, 1.55]], 1.0, .45);
  const SPENT = sec([[14.5, .05], [11.8, .32], [9.8, .78], [8, 1.05], [6.8, 1.14]], [[6.1, 1.02], [5.7, .88], [5.4, .85], [5.2, .87], [5.15, .9], [5.2, .93], [5.3, .95], [5.4, .95], [5.55, .95], [6.0, .92], [6.7, .92],
    [7.2, 1.08], [5.8, 1.32], [3.8, 1.38], [1.3, 1.38], [-.8, 1.3], [-3.4, 1.1], [-6.6, .8]], .52, .24);

  // a softer, crumbling wall for carving: the lip spills instead of throwing
  const S_STEEP = sec([], [[2.7, -.26], [1.6, -.02], [.6, .46], [-.25, 1.16], [-1.0, 1.96], [-1.6, 2.66], [-2.05, 3.14], [-2.35, 3.4], [-2.56, 3.55], [-2.74, 3.66], [-2.92, 3.75],
    [-3.1, 3.82], [-3.32, 3.87], [-3.64, 3.9], [-4.1, 3.87], [-4.95, 3.7], [-6.3, 3.2], [-8.3, 2.38]], 1.52, .6);
  const S_PEAK = sec([], [[2.4, -.3], [1.3, 0], [.38, .58], [-.4, 1.42], [-.98, 2.32], [-1.32, 3.02], [-1.45, 3.48], [-1.46, 3.72], [-1.44, 3.86], [-1.44, 3.96], [-1.52, 4.06],
    [-1.68, 4.15], [-1.94, 4.2], [-2.3, 4.22], [-2.85, 4.17], [-3.75, 3.96], [-5.3, 3.42], [-7.6, 2.55]], 1.6, .62);
  const S_CRUMB = sec([], [[2.4, -.3], [1.28, .02], [.34, .6], [-.44, 1.46], [-.96, 2.34], [-1.2, 2.98], [-1.14, 3.36], [-.92, 3.5], [-.68, 3.5], [-.5, 3.46], [-.36, 3.5],
    [-.42, 3.76], [-.72, 4.02], [-1.26, 4.2], [-2.05, 4.24], [-3.2, 4.05], [-5.0, 3.5], [-7.5, 2.62]], 1.62, .63);
  const S_ROLL = sec([[4.3, -.18]], [[2.7, -.12], [1.7, .14], [.95, .56], [.4, 1.06], [.05, 1.55], [-.1, 1.92], [0, 2.14], [.24, 2.18], [.5, 2.1], [.74, 2.08], [.96, 2.24],
    [.96, 2.68], [.62, 3.2], [-.16, 3.66], [-1.32, 3.9], [-2.85, 3.84], [-4.85, 3.38], [-7.4, 2.56]], 1.6, .63);
  const S_SPILL = sec([[8.8, -.02], [6.9, .15], [5.6, .62]], [[4.7, 1.1], [4.1, 1.32], [3.7, 1.35], [3.45, 1.38], [3.35, 1.46], [3.38, 1.55], [3.45, 1.62], [3.55, 1.65], [3.68, 1.68], [4.2, 1.5], [4.8, 1.5],
    [4.6, 2.0], [2.95, 2.75], [1.2, 3.18], [-.3, 3.35], [-2.2, 3.26], [-4.5, 2.88], [-7.2, 2.2]], 1.42, .6);

  // foam coverage (0..1) and turbulence height (m) per control point
  const zeros = () => new Array(NC).fill(0);
  const F = (o) => { const a = zeros(); for (const k in o) { const [i, j] = k.split('-').map(Number); for (let n = i; n <= (j ?? i); n++) a[n] = o[k]; } return a; };
  const stationsA = [
    { X: 140, net: SWELL, k: .62, f: F({}), t: F({}) },
    { X: 78, net: SWELL, k: .84, f: F({}), t: F({}) },
    { X: 44, net: SWELL, k: 1.08, f: F({}), t: F({}) },
    { X: 25, net: [SWELL, STEEP, .5], k: 1, f: F({}), t: F({}) },
    { X: 14, net: [SWELL, STEEP, .84], k: 1, f: F({}), t: F({}) },
    { X: 7.5, net: [STEEP, VERT, .35], k: 1, f: F({ '16-18': .04 }), t: F({}) },
    { X: 3, net: VERT, k: 1, f: F({ '15-19': .2 }), t: F({ '16-18': .02 }) },
    { X: 0, net: THROW1, k: 1, f: F({ '16': .3, '17': .6, '18': .5, '19': .16 }), t: F({ '16-18': .05 }) },
    { X: -2.8, net: THROW2, k: 1, f: F({ '16': .4, '17': .75, '18': .55, '19': .2, '20': .06 }), t: F({ '16-18': .07 }) },
    { X: -6, net: TUBE, k: 1, f: F({ '3': .1, '4': .3, '5-6': .7, '7': .2, '15': .08, '16': .5, '17': .95, '18': .8, '19': .3, '20': .12, '21': .06 }), t: F({ '4-6': .14, '17-18': .16 }) },
    { X: -10, net: TUBE2, k: 1, f: F({ '2': .35, '3': .95, '4-6': 1, '7': .5, '8': .2, '9': .06, '14': .06, '15': .2, '16': .66, '17-18': 1, '19': .62, '20': .3, '21': .2, '22': .2, '23-25': .22 }), t: F({ '3': .2, '4-6': .42, '17-18': .3, '19': .12 }) },
    { X: -14, net: [TUBE2, CLOSE, .42], k: 1, f: F({ '2': .5, '3': 1, '4-6': 1, '7': 1, '8-12': .92, '13-15': .9, '16-19': 1, '20': .8, '21': .55, '22': .42, '23-26': .32, '27': .1 }), t: F({ '3': .25, '4-6': .5, '7-15': .12, '16-19': .38, '20-21': .22 }) },
    { X: -20, net: CLOSE, k: 1, f: F({ '2': .55, '3-20': 1, '21': .9, '22': .66, '23': .5, '24-26': .38, '27': .16 }), t: F({ '3': .25, '4-19': .5, '20': .42, '21': .34, '22': .22, '23': .12 }) },
    { X: -34, net: BORE, k: 1, f: F({ '2': .5, '3-20': 1, '21': .86, '22': .66, '23': .52, '24-26': .4, '27': .16 }), t: F({ '3': .2, '4-19': .4, '20': .32, '21': .25, '22': .16, '23': .1 }) },
    { X: -56, net: [BORE, SPENT, .6], k: 1, f: F({ '2': .45, '3-20': .96, '21': .74, '22': .56, '23-26': .36, '27': .12 }), t: F({ '3': .15, '4-19': .28, '20-22': .15 }) },
    { X: -90, net: SPENT, k: 1, f: F({ '2': .4, '3-20': .9, '21': .6, '22-26': .32, '27': .1 }), t: F({ '4-19': .2, '20-22': .1 }) },
  ];
  const stationsB = [
    { X: 140, net: SWELL, k: .62, f: F({}), t: F({}) },
    { X: 78, net: SWELL, k: .84, f: F({}), t: F({}) },
    { X: 44, net: SWELL, k: 1.08, f: F({}), t: F({}) },
    { X: 25, net: [SWELL, S_STEEP, .55], k: 1, f: F({}), t: F({}) },
    { X: 13, net: S_STEEP, k: 1, f: F({}), t: F({}) },
    { X: 6, net: [S_STEEP, S_PEAK, .6], k: 1, f: F({ '16-19': .06 }), t: F({}) },
    { X: 1.5, net: S_PEAK, k: 1, f: F({ '15-20': .4 }), t: F({ '16-19': .05 }) },
    { X: -2, net: S_CRUMB, k: 1, f: F({ '13': .3, '14-19': .95, '20': .5, '21': .2 }), t: F({ '14-19': .16, '20': .06 }) },
    { X: -7, net: S_ROLL, k: 1, f: F({ '9': .15, '10': .3, '11': .6, '12-19': 1, '20': .72, '21': .45, '22': .32, '23-25': .26 }), t: F({ '11': .08, '12-19': .32, '20': .16, '21': .08 }) },
    { X: -14, net: S_SPILL, k: 1, f: F({ '3': .2, '4': .6, '5-19': 1, '20': .92, '21': .7, '22': .5, '23-26': .34, '27': .1 }), t: F({ '4': .1, '5-19': .42, '20': .28, '21': .16 }) },
    { X: -24, net: [S_SPILL, BORE, .6], k: 1, f: F({ '2': .4, '3': .9, '4-20': 1, '21': .84, '22': .64, '23': .5, '24-26': .38, '27': .14 }), t: F({ '3': .14, '4-19': .42, '20': .3, '21': .2, '22': .12 }) },
    { X: -38, net: BORE, k: .94, f: F({ '2': .5, '3-20': 1, '21': .86, '22': .66, '23': .52, '24-26': .4, '27': .16 }), t: F({ '3': .2, '4-19': .38, '20': .3, '21': .2, '22': .12 }) },
    { X: -58, net: [BORE, SPENT, .6], k: 1, f: F({ '2': .45, '3-20': .96, '21': .74, '22': .56, '23-26': .36, '27': .12 }), t: F({ '3': .15, '4-19': .28, '20-22': .15 }) },
    { X: -90, net: SPENT, k: 1, f: F({ '2': .4, '3-20': .9, '21': .6, '22-26': .32, '27': .1 }), t: F({ '4-19': .2, '20-22': .1 }) },
  ];

  // The crest line bows: the shoulder wraps toward shore (a bowl), the broken section lags behind.
  const bend = (X) => X > 0 ? .0042 * X * X / (1 + X / 45) : -.06 * (Math.sqrt(X * X + 400) - 20);

  // natural cubic spline through (xs, ys), evaluated at sorted or unsorted queries
  function natural(xs, ys) {
    const n = xs.length, y2 = new Float64Array(n), u = new Float64Array(n);
    for (let i = 1; i < n - 1; i++) {
      const sig = (xs[i] - xs[i - 1]) / (xs[i + 1] - xs[i - 1]), p = sig * y2[i - 1] + 2;
      y2[i] = (sig - 1) / p;
      const d = (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]) - (ys[i] - ys[i - 1]) / (xs[i] - xs[i - 1]);
      u[i] = (6 * d / (xs[i + 1] - xs[i - 1]) - sig * u[i - 1]) / p;
    }
    for (let k = n - 2; k >= 0; k--) y2[k] = y2[k] * y2[k + 1] + u[k];
    return (x) => {
      let lo = 0, hi = n - 1;
      if (x <= xs[0]) return ys[0]; if (x >= xs[n - 1]) return ys[n - 1];
      while (hi - lo > 1) { const m = (hi + lo) >> 1; if (xs[m] > x) hi = m; else lo = m; }
      const h = xs[hi] - xs[lo], a = (xs[hi] - x) / h, b = (x - xs[lo]) / h;
      return a * ys[lo] + b * ys[hi] + ((a * a * a - a) * y2[lo] + (b * b * b - b) * y2[hi]) * h * h / 6;
    };
  }

  // bake one wave type: pos = [h, y, material v, flow sign], nrm = [nx, ny, nz, foam], aux = [turbulence, speed, arc length, 0]
  function bake(stations) {
    const st = stations.slice().sort((a, b) => a.X - b.X);
    // interpolate in the warped coordinate so stations are close to evenly spaced
    for (const q of st) if ((q.net.length === 3 ? q.net[0] : q.net).length !== NC) throw new Error('wave section at X=' + q.X + ' needs ' + NC + ' points');
    const xs = st.map((q) => xToP(q.X));
    const nets = st.map((q) => {
      const n = q.net.length === 3 && typeof q.net[2] === 'number' ? q.net[0].map((c, i) => [mix(c[0], q.net[1][i][0], q.net[2]), mix(c[1], q.net[1][i][1], q.net[2])]) : q.net;
      return n.map((c) => [c[0], c[1] * q.k]);
    });
    const spl = [];
    for (let i = 0; i < NC; i++) spl.push([natural(xs, nets.map((n) => n[i][0])), natural(xs, nets.map((n) => n[i][1])), natural(xs, st.map((q) => q.f[i])), natural(xs, st.map((q) => q.t[i]))]);

    const pos = new Float32Array(NS * NP * 4), nrm = new Float32Array(NS * NP * 4), aux = new Float32Array(NS * NP * 4);
    const cp = new Float64Array(NC * 4);
    for (let j = 0; j < NP; j++) {
      const p = j / (NP - 1), X = pToX(p), b = bend(X);
      for (let i = 0; i < NC; i++) { cp[i * 4] = spl[i][0](p) + b; cp[i * 4 + 1] = spl[i][1](p); cp[i * 4 + 2] = spl[i][2](p); cp[i * 4 + 3] = spl[i][3](p); }
      let v = 0, ph = 0, py = 0, arc = 0;
      for (let k = 0; k < NS; k++) {
        const u = k / (NS - 1) * (NC - 3), i = Math.min(NC - 4, Math.floor(u)), f = u - i;
        const w0 = (1 - f) ** 3 / 6, w1 = (3 * f * f * f - 6 * f * f + 4) / 6, w2 = (-3 * f * f * f + 3 * f * f + 3 * f + 1) / 6, w3 = f * f * f / 6;
        const e = (c) => w0 * cp[i * 4 + c] + w1 * cp[i * 4 + 4 + c] + w2 * cp[i * 4 + 8 + c] + w3 * cp[i * 4 + 12 + c];
        const h = e(0), y = e(1), o = (j * NS + k) * 4;
        // Bernoulli in the wave frame: q^2 = c^2 - 2 g y. Integrating dt = ds/q gives a coordinate that rides
        // with the water, so foam and ripples get drawn up the face at the right speed for free.
        const q = Math.sqrt(Math.max(C * C - 2 * G * y, 9.5));
        const cpI = u + 1, sign = cpI > LANDMARK.tip && cpI < LANDMARK.crest ? -1 : 1;
        const ds = k ? Math.hypot(h - ph, y - py) : 0; arc += ds;
        if (k === 0) { v = -h; arc = -h; } else v += sign * ds * Math.min(C / q, 2.2);
        ph = h; py = y;
        pos[o] = h; pos[o + 1] = y; pos[o + 2] = v; pos[o + 3] = sign;
        nrm[o + 3] = clamp(e(2)); aux[o] = Math.max(0, e(3)); aux[o + 1] = q; aux[o + 2] = arc;
      }
    }
    // the lip's material coordinate is only defined up to a shift; fade the mirrored part in with lip length
    // normals from central differences of the smooth surface (Z = -h)
    for (let j = 0; j < NP; j++) for (let k = 0; k < NS; k++) {
      const ja = Math.max(0, j - 1), jb = Math.min(NP - 1, j + 1), ka = Math.max(0, k - 1), kb = Math.min(NS - 1, k + 1);
      const a = (j * NS + ka) * 4, b = (j * NS + kb) * 4, c = (ja * NS + k) * 4, d = (jb * NS + k) * 4, o = (j * NS + k) * 4;
      const ty = pos[b + 1] - pos[a + 1], tz = -(pos[b] - pos[a]);
      const dx = pToX(jb / (NP - 1)) - pToX(ja / (NP - 1)), dy = pos[d + 1] - pos[c + 1], dz = -(pos[d] - pos[c]);
      // n = T_s x T_X, pointing out of the water
      let nx = ty * dz - tz * dy, ny = tz * dx, nz = -ty * dx;
      const l = Math.hypot(nx, ny, nz) || 1; nrm[o] = nx / l; nrm[o + 1] = ny / l; nrm[o + 2] = nz / l;
    }
    return { pos, nrm, aux };
  }

  const Wave = {
    NS, NP, C, G, LANDMARK, sOf, xToP, pToX, X_MIN, X_MAX, X_MID, X_K, A0, A1,
    ready: false,
    xCurl: 0,          // world x of the curl
    zCrest: 0,         // world z of the wave
    time: 0,
    peel: 7.6,         // current peel speed along the crest
    build() {
      this.A = bake(stationsA); this.B = bake(stationsB); this.ready = true;
    },
    // How soft (0 = throwing tube, 1 = crumbling wall) the reef makes the wave at world x.
    // Sections are fixed to the reef, so you see one coming before you reach it.
    softAt(xw) {
      const s = .5 + .5 * Math.sin(xw * .0262 + 2.2 + .9 * Math.sin(xw * .0071));
      return smooth(.4, .78, s);
    },
    // gentle swell-height variation along the reef
    ampAt(xw) { return 1 + .045 * Math.sin(xw * .083 + 1.3) + .035 * Math.sin(xw * .031 + .4); },
    override: null,    // {soft} for tests
    // sample the surface at curl-frame X and s. Returns position (curl frame), normal, flow.
    sample(X, s, out) {
      out = out || {};
      const p = xToP(X) * (NP - 1), j = Math.min(NP - 2, Math.floor(p)), fp = p - j;
      const u = clamp(s) * (NS - 1), k = Math.min(NS - 2, Math.floor(u)), fu = u - k;
      const w00 = (1 - fp) * (1 - fu), w01 = (1 - fp) * fu, w10 = fp * (1 - fu), w11 = fp * fu;
      const a = (j * NS + k) * 4, b = a + 4, c = a + NS * 4, d = c + 4;
      const xw = X + this.xCurl, soft = this.override?.soft ?? this.softAt(xw), amp = this.ampAt(xw);
      const L = (T, i) => T[a + i] * w00 + T[b + i] * w01 + T[c + i] * w10 + T[d + i] * w11;
      const { A, B } = this, m = (n, i) => mix(L(A[n], i), L(B[n], i), soft);
      out.h = m('pos', 0); out.y = m('pos', 1) * amp; out.v = m('pos', 2); out.sign = m('pos', 3);
      out.x = X; out.z = -out.h;
      const nx = m('nrm', 0), ny = m('nrm', 1), nz = m('nrm', 2), l = Math.hypot(nx, ny, nz) || 1;
      out.n = [nx / l, ny / l, nz / l];
      out.foam = m('nrm', 3); out.turb = m('aux', 0); out.q = m('aux', 1); out.soft = soft; out.s = s;
      return out;
    },
    // cross-section polyline at X as flat [h0,y0,h1,y1,...]
    section(X, step = 4) {
      const o = [], t = {};
      for (let k = 0; k < NS; k += step) { this.sample(X, k / (NS - 1), t); o.push(t.h, t.y); }
      return o;
    },
    // nearest point on the section to (h,y), and whether (h,y) is under water
    probe(X, h, y, s0 = 0, s1 = 1, step = 3) {
      let best = 1e9, bs = 0, cross = 0, t = {}, ph = 0, py = 0;
      const k0 = Math.floor(s0 * (NS - 1)), k1 = Math.ceil(s1 * (NS - 1));
      for (let k = k0; k <= k1; k += step) {
        this.sample(X, k / (NS - 1), t);
        const d = (t.h - h) ** 2 + (t.y - y) ** 2; if (d < best) { best = d; bs = k / (NS - 1); }
        if (k > k0 && (ph > h) !== (t.h > h)) { const yc = py + (t.y - py) * (h - ph) / (t.h - ph); if (yc > y) cross++; }
        ph = t.h; py = t.y;
      }
      return { d: Math.sqrt(best), s: bs, inside: (cross & 1) === 1 };
    },
    advance(dt) { this.time += dt; this.xCurl += this.peel * dt; this.zCrest -= C * dt; },
  };

  // GLSL twin of Wave.sample. Needs `uniform highp sampler2DArray uWave; uniform float uXCurl, uSoft;`
  Wave.glsl = /* glsl */`
  const float X_MID=${X_MID.toFixed(1)}, X_K=${X_K.toFixed(1)}, XA0=${A0.toFixed(6)}, XA1=${A1.toFixed(6)};
  float xToP(float X){ return (asinh((clamp(X,${X_MIN.toFixed(1)},${X_MAX.toFixed(1)})-X_MID)/X_K)-XA0)/(XA1-XA0); }
  float softAt(float xw){ if(uSoft>=0.) return uSoft; float s=.5+.5*sin(xw*.0262+2.2+.9*sin(xw*.0071)); return smoothstep(.4,.78,s); }
  float ampAt(float xw){ return 1.+.045*sin(xw*.083+1.3)+.035*sin(xw*.031+.4); }
  vec2 waveUV(float X,float s){ return vec2((s*${(NS - 1).toFixed(1)}+.5)/${NS.toFixed(1)},(xToP(X)*${(NP - 1).toFixed(1)}+.5)/${NP.toFixed(1)}); }
  // xy: h (toward shore), y ; z: material coordinate ; w: flow sign
  vec4 wavePos(float X,float s){ vec2 uv=waveUV(X,s); float xw=X+uXCurl; vec4 r=mix(textureLod(uWave,vec3(uv,0.),0.),textureLod(uWave,vec3(uv,3.),0.),softAt(xw)); r.y*=ampAt(xw); return r; }
  // xyz normal, w foam
  vec4 waveNrm(float X,float s){ vec2 uv=waveUV(X,s); vec4 r=mix(textureLod(uWave,vec3(uv,1.),0.),textureLod(uWave,vec3(uv,4.),0.),softAt(X+uXCurl)); r.xyz=normalize(r.xyz); return r; }
  vec4 waveAux(float X,float s){ vec2 uv=waveUV(X,s); return mix(textureLod(uWave,vec3(uv,2.),0.),textureLod(uWave,vec3(uv,5.),0.),softAt(X+uXCurl)); }
  `;
  S.Wave = Wave;
})(window.SURF);
