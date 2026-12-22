// math.js - vectors, matrices, noise and springs. No dependencies.
'use strict';
window.SURF = window.SURF || {};
(function (S) {
  const V = {
    add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
    sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
    mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
    mad: (a, b, s) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s],
    dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    len: (a) => Math.hypot(a[0], a[1], a[2]),
    norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
    mix: (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t],
    dist: (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
    // remove the component of a along unit n, then normalise
    ortho: (a, n) => V.norm(V.mad(a, n, -V.dot(a, n))),
    // rotate v about unit axis k by angle t
    rot: (v, k, t) => {
      const c = Math.cos(t), s = Math.sin(t), d = V.dot(k, v) * (1 - c), x = V.cross(k, v);
      return [v[0] * c + x[0] * s + k[0] * d, v[1] * c + x[1] * s + k[1] * d, v[2] * c + x[2] * s + k[2] * d];
    },
  };

  // column-major 4x4 matrices, as WebGL wants them
  const M = {
    ident: () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    mul(a, b) {
      const o = new Float32Array(16);
      for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++)
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      return o;
    },
    // basis columns x,y,z and origin p
    basis: (x, y, z, p) => new Float32Array([x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, p[0], p[1], p[2], 1]),
    // reversed-Z is not available in WebGL2 without clip control, so use a tight standard projection
    persp(fovy, asp, n, f) {
      const t = 1 / Math.tan(fovy / 2), o = new Float32Array(16);
      o[0] = t / asp; o[5] = t; o[10] = (f + n) / (n - f); o[11] = -1; o[14] = 2 * f * n / (n - f);
      return o;
    },
    ortho(l, r, b, t, n, f) {
      const o = new Float32Array(16);
      o[0] = 2 / (r - l); o[5] = 2 / (t - b); o[10] = -2 / (f - n);
      o[12] = -(r + l) / (r - l); o[13] = -(t + b) / (t - b); o[14] = -(f + n) / (f - n); o[15] = 1;
      return o;
    },
    look(eye, at, up) {
      const z = V.norm(V.sub(eye, at)), x = V.norm(V.cross(up, z)), y = V.cross(z, x);
      return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -V.dot(x, eye), -V.dot(y, eye), -V.dot(z, eye), 1]);
    },
    point: (m, p) => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]],
    dir: (m, p) => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2], m[1] * p[0] + m[5] * p[1] + m[9] * p[2], m[2] * p[0] + m[6] * p[1] + m[10] * p[2]],
    invRigid(m) {
      const o = new Float32Array(16);
      o[0] = m[0]; o[1] = m[4]; o[2] = m[8]; o[4] = m[1]; o[5] = m[5]; o[6] = m[9]; o[8] = m[2]; o[9] = m[6]; o[10] = m[10]; o[15] = 1;
      o[12] = -(m[0] * m[12] + m[1] * m[13] + m[2] * m[14]);
      o[13] = -(m[4] * m[12] + m[5] * m[13] + m[6] * m[14]);
      o[14] = -(m[8] * m[12] + m[9] * m[13] + m[10] * m[14]);
      return o;
    },
    invert(m) {
      const a = Array.from(m), inv = new Float32Array(16);
      const b = [];
      for (let r = 0; r < 4; r++) b.push([a[r], a[4 + r], a[8 + r], a[12 + r], r === 0 ? 1 : 0, r === 1 ? 1 : 0, r === 2 ? 1 : 0, r === 3 ? 1 : 0]);
      for (let i = 0; i < 4; i++) {
        let p = i; for (let r = i + 1; r < 4; r++) if (Math.abs(b[r][i]) > Math.abs(b[p][i])) p = r;
        [b[i], b[p]] = [b[p], b[i]];
        const d = b[i][i] || 1e-12; for (let c = 0; c < 8; c++) b[i][c] /= d;
        for (let r = 0; r < 4; r++) if (r !== i) { const f = b[r][i]; for (let c = 0; c < 8; c++) b[r][c] -= f * b[i][c]; }
      }
      for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) inv[c * 4 + r] = b[r][4 + c];
      return inv;
    },
  };

  const clamp = (x, a = 0, b = 1) => x < a ? a : x > b ? b : x;
  const mix = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
  // frame-rate independent exponential approach
  const damp = (a, b, rate, dt) => b + (a - b) * Math.exp(-rate * dt);
  const dampV = (a, b, rate, dt) => { const k = Math.exp(-rate * dt); return [b[0] + (a[0] - b[0]) * k, b[1] + (a[1] - b[1]) * k, b[2] + (a[2] - b[2]) * k]; };
  const angDiff = (a, b) => { let d = (b - a) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; };

  // mulberry32
  const rng = (seed) => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const gauss = (r) => { let u = 0; while (u < 1e-9) u = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(6.283185307 * r()); };

  // smooth 1D value noise, used for hand-held camera sway and wave sections
  const h1 = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
  const noise1 = (x) => { const i = Math.floor(x), f = x - i, u = f * f * f * (f * (f * 6 - 15) + 10); return mix(h1(i), h1(i + 1), u) * 2 - 1; };
  const fbm1 = (x, o = 3) => { let a = 0.5, s = 0; for (let i = 0; i < o; i++) { s += a * noise1(x); x = x * 2.03 + 17.3; a *= 0.5; } return s; };

  // critically damped spring for scalars or arrays
  class Spring {
    constructor(v, freq = 4, zeta = 1) { this.x = Array.isArray(v) ? v.slice() : v; this.v = Array.isArray(v) ? v.map(() => 0) : 0; this.f = freq; this.z = zeta; }
    step(target, dt) {
      const w = this.f * 6.283185307, n = Math.max(1, Math.ceil(dt * w / 0.5)), h = dt / n;
      for (let k = 0; k < n; k++) {
        if (Array.isArray(this.x)) for (let i = 0; i < this.x.length; i++) { this.v[i] += (w * w * (target[i] - this.x[i]) - 2 * this.z * w * this.v[i]) * h; this.x[i] += this.v[i] * h; }
        else { this.v += (w * w * (target - this.x) - 2 * this.z * w * this.v) * h; this.x += this.v * h; }
      }
      return this.x;
    }
    set(v) { if (Array.isArray(v)) { this.x = v.slice(); this.v = v.map(() => 0); } else { this.x = v; this.v = 0; } return this; }
  }

  Object.assign(S, { V, M, clamp, mix, smooth, damp, dampV, angDiff, rng, gauss, noise1, fbm1, Spring });
})(window.SURF);
