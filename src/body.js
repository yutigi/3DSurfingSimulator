// body.js - the surfer and the board as geometry. The figure is sculpted as signed distance fields
// (muscle groups, clothes, hair as separate layers), polygonised with surface nets, and skinned automatically.
'use strict';
(function (S) {
  const { V, M, clamp, mix, smooth } = S;

  // ---- skeleton in bind pose: facing +Z, up +Y, the figure's left is +X --------------------------------
  const J = {
    pelvis: [0, .955, 0], spine: [0, 1.075, -.004], chest: [0, 1.245, -.012], neck: [0, 1.49, -.022], head: [0, 1.57, .004],
    shoulderL: [.178, 1.428, -.016], elbowL: [.378, 1.228, -.024], wristL: [.556, 1.050, -.004], fingerL: [.684, .922, .008],
    hipL: [.094, .925, 0], kneeL: [.104, .508, .014], ankleL: [.110, .088, -.022], toeL: [.126, .022, .150],
  };
  for (const k of Object.keys(J)) if (k.endsWith('L')) J[k.slice(0, -1) + 'R'] = [-J[k][0], J[k][1], J[k][2]];
  const B = ['pelvis', 'spine', 'chest', 'neck', 'head', 'uarmL', 'farmL', 'handL', 'uarmR', 'farmR', 'handR', 'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR', 'kneeL', 'kneeR', 'elbowL', 'elbowR', 'shldL', 'shldR', 'hipL', 'hipR'];
  const BI = Object.fromEntries(B.map((n, i) => [n, i]));

  // ---- SDF primitives: each is {f(p), bone, k} ---------------------------------------------------------
  const cone = (a, b, ra, rb, bone, k = .02) => {
    const ba = V.sub(b, a), l2 = V.dot(ba, ba), rr = ra - rb, a2 = l2 - rr * rr, il2 = 1 / l2;
    return { bone, k, f: (x, y, z) => {
      const px = x - a[0], py = y - a[1], pz = z - a[2], yy = px * ba[0] + py * ba[1] + pz * ba[2], zz = yy - l2;
      const qx = px * l2 - ba[0] * yy, qy = py * l2 - ba[1] * yy, qz = pz * l2 - ba[2] * yy, x2 = qx * qx + qy * qy + qz * qz, y2 = yy * yy * l2, z2 = zz * zz * l2;
      const kk = Math.sign(rr) * rr * rr * x2;
      if (Math.sign(zz) * a2 * z2 > kk) return Math.sqrt(x2 + z2) * il2 - rb;
      if (Math.sign(yy) * a2 * y2 < kk) return Math.sqrt(x2 + y2) * il2 - ra;
      return (Math.sqrt(x2 * a2 * il2) + yy * rr) * il2 - ra;
    } };
  };
  const ell = (c, r, bone, k = .02, rotX = 0, rotZ = 0) => {
    const cx = Math.cos(rotX), sx = Math.sin(rotX), cz = Math.cos(rotZ), sz = Math.sin(rotZ);
    return { bone, k, f: (x, y, z) => {
      let px = x - c[0], py = y - c[1], pz = z - c[2]; let t = px * cz + py * sz; py = -px * sz + py * cz; px = t; t = py * cx + pz * sx; pz = -py * sx + pz * cx; py = t;
      const a = px / r[0], b = py / r[1], d = pz / r[2], k0 = Math.sqrt(a * a + b * b + d * d), e = px / (r[0] * r[0]), g = py / (r[1] * r[1]), h = pz / (r[2] * r[2]), k1 = Math.sqrt(e * e + g * g + h * h);
      return k1 < 1e-9 ? -Math.min(r[0], r[1], r[2]) : k0 * (k0 - 1) / k1;
    } };
  };
  const ball = (c, r, bone, k = .02) => cone(c, [c[0], c[1] + 1e-4, c[2]], r, r, bone, k);
  const flip = (list) => list.concat(list.map((p) => ({ k: p.k, bone: p.bone.replace(/L$/, 'R'), f: (x, y, z) => p.f(-x, y, z) })));
  const at = (a, b, t, o = [0, 0, 0]) => V.add(V.mix(a, b, t), o);

  const torso = [
    ell([0, 1.275, -.012], [.142, .185, .098], 'chest', .05), cone([-.115, 1.415, -.024], [.115, 1.415, -.024], .062, .062, 'chest', .05),
    ell([0, 1.09, .002], [.120, .15, .084], 'spine', .05), ell([0, 1.0, -.004], [.132, .10, .092], 'pelvis', .05), ell([0, .945, -.008], [.150, .095, .100], 'pelvis', .04),
    cone([0, 1.445, -.028], [0, 1.52, -.012], .060, .054, 'neck', .035),
    ...flip([ell([.070, 1.338, .056], [.078, .058, .040], 'chest', .035, .2), ell([.102, 1.235, -.045], [.055, .135, .055], 'chest', .05, 0, .12), ell([.070, 1.345, -.078], [.068, .092, .032], 'chest', .04),
      cone([.02, 1.495, -.036], [.125, 1.438, -.03], .042, .044, 'chest', .04), ell([.066, .915, -.060], [.080, .086, .066], 'hipL', .04), ell([.05, 1.12, .07], [.045, .13, .022], 'spine', .04)]),
  ];
  const arm = flip([
    ell([.186, 1.410, -.016], [.060, .066, .060], 'shldL', .06, 0, -.5), cone(J.shoulderL, J.elbowL, .050, .038, 'uarmL', .03),
    cone(at(J.shoulderL, J.elbowL, .35, [0, 0, .014]), at(J.shoulderL, J.elbowL, .78, [0, 0, .010]), .040, .034, 'uarmL', .03), cone(at(J.shoulderL, J.elbowL, .28, [0, 0, -.018]), at(J.shoulderL, J.elbowL, .75, [0, 0, -.012]), .041, .034, 'uarmL', .03),
    ball(J.elbowL, .0385, 'elbowL', .03), cone(J.elbowL, J.wristL, .040, .0255, 'farmL', .03), cone(at(J.elbowL, J.wristL, .14, [.004, .006, .004]), at(J.elbowL, J.wristL, .5), .042, .032, 'farmL', .03),
  ]);
  const leg = flip([
    cone([.094, .90, -.002], J.kneeL, .083, .054, 'thighL', .04), cone([.100, .80, .026], [.108, .60, .026], .064, .050, 'thighL', .04), cone([.086, .82, -.03], [.100, .60, -.018], .066, .046, 'thighL', .04),
    ball([.104, .508, .020], .053, 'kneeL', .03), cone(J.kneeL, J.ankleL, .048, .033, 'shinL', .03), cone([.098, .43, -.022], [.106, .30, -.026], .047, .038, 'shinL', .035), cone([.110, .47, .012], [.112, .15, .000], .036, .029, 'shinL', .03),
  ]);
  const foot = [
    cone(J.kneeL, J.ankleL, .048, .034, 'shinL', .03), cone([.110, .47, .012], [.112, .15, .000], .036, .029, 'shinL', .03), ell([.110, .044, -.046], [.032, .040, .036], 'footL', .025), cone([.111, .078, -.012], [.120, .036, .085], .034, .026, 'footL', .03), ell([.121, .022, .098], [.044, .020, .042], 'footL', .022),
    ell([.110, .012, .03], [.034, .012, .085], 'footL', .02), cone([.104, .017, .125], [.103, .015, .158], .0155, .0145, 'footL', .008),
    ...[0, 1, 2, 3].map((i) => cone([.124 + i * .0125, .016, .122 - i * .008], [.126 + i * .0135, .012, .152 - i * .011], .0112 - i * .0006, .0102 - i * .0006, 'footL', .006)),
    ball([.144, .078, -.024], .012, 'shinL', .02), ball([.080, .084, -.022], .012, 'shinL', .02),
  ];
  const hand = (() => {
    const d = V.norm(V.sub(J.fingerL, J.wristL)), up = [0, 0, 1], side = V.norm(V.cross(d, up)), nrm = V.cross(side, d);   // side: toward thumb/little finger, nrm: back of hand
    const P = (a, b, c = 0) => V.add(J.wristL, V.add(V.mul(d, a), V.add(V.mul(nrm, b), V.mul(side, c)))), o = [cone(at(J.elbowL, J.wristL, .82), J.wristL, .0275, .0245, 'farmL', .02)];
    // palm lies in the d-nrm plane so the hand is edge-on to the ground in bind pose
    for (let i = 0; i < 4; i++) { const y = -.027 + i * .018; o.push(cone(P(.012, y * .7), P(.082, y), .0145, .0125, 'handL', .012)); const l = [.062, .078, .084, .076][i]; o.push(cone(P(.082, y), P(.082 + l * .52, y * 1.12, .006), .0100, .0090, 'handL', .006)); o.push(cone(P(.082 + l * .52, y * 1.12, .006), P(.082 + l, y * 1.2, .018), .0088, .0074, 'handL', .005)); }
    o.push(cone(P(.018, .024, .004), P(.052, .048, .012), .0150, .0115, 'handL', .012), cone(P(.052, .048, .012), P(.084, .058, .020), .0112, .0088, 'handL', .006));
    return o;
  })();
  const hc = 1.664;
  const face = [
    cone([0, 1.45, -.026], [0, 1.585, .000], .058, .053, 'neck', .03), ell([0, hc + .038, -.012], [.0755, .090, .096], 'head', .03), ell([0, hc - .030, .026], [.0585, .078, .066], 'head', .035), ell([0, hc - .083, .058], [.027, .022, .024], 'head', .03),
    cone([-.030, hc + .020, .082], [.030, hc + .020, .082], .0135, .0135, 'head', .018), cone([0, hc + .012, .090], [0, hc - .022, .110], .0085, .0125, 'head', .012), ...flip([ball([.0095, hc - .026, .098], .0085, 'head', .008), ell([.044, hc - .020, .058], [.024, .020, .026], 'head', .025), ell([.0775, hc - .006, -.006], [.010, .030, .019], 'head', .008, .15), cone([.040, hc - .068, .028], [.054, hc - .035, -.004], .020, .022, 'head', .03)]),
    ell([0, hc - .055, .084], [.024, .0065, .012], 'head', .008), ell([0, hc - .066, .081], [.021, .0070, .012], 'head', .008),
  ];
  const sockets = flip([ell([.0305, hc + .001, .0965], [.0165, .0088, .0140], 'head', .010)]), eyes = flip([ball([.0300, hc + .001, .0742], .0117, 'head', .002)]);
  const lids = flip([cone([.0190, hc + .0082, .0848], [.0405, hc + .0066, .0790], .0046, .0044, 'head', .005), cone([.0200, hc - .0072, .0838], [.0395, hc - .0064, .0788], .0034, .0032, 'head', .005)]);
  // wet hair pushed back: overlapping locks that leave the hairline and sweep over the skull
  const hair = (() => {
    const o = [ell([0, hc + .046, -.020], [.0815, .090, .098], 'head', .012)], r = S.rng(77);
    for (let i = 0; i < 110; i++) {
      // each lock follows a meridian from the hairline (front) over the crown to the nape
      const u = (i % 11 / 10 * 2 - 1) * .96 + (r() - .5) * .16, th = u * 1.42, lift = r(), a0 = .84 + .16 * Math.abs(u) + r() * .5, a1 = 3.35 - .62 * Math.abs(u) - r() * .7, wob = r() * 6.28;
      const p = (t) => { const ph = a0 + (a1 - a0) * t, w = th + .10 * Math.sin(t * 5 + wob), rad = 1.0 + .045 * lift + .018 * Math.sin(t * 8 + wob); return [Math.sin(ph) * Math.sin(w) * .0815 * rad, hc + .046 + Math.sin(ph) * Math.cos(w) * .092 * rad, -.020 + Math.cos(ph) * .100 * rad]; };
      const n = 6; for (let k = 0; k < n; k++) { const w = (x) => .0098 * (1 - .6 * x) * (.75 + .5 * lift); o.push(cone(p(k / n), p((k + 1) / n), w(k / n), w((k + 1) / n), 'head', .0035)); }
    }
    return o;
  })();

  // polynomial smooth-min over a list
  // (smooth-min needs a stable order, so filtering keeps list order)
  let REG = [];
  const field = (list, inflate = 0) => {
    const F = { list, act: list }; REG.push(F);
    return (x, y, z) => { let d = 1e3; const a = F.act; for (let i = 0; i < a.length; i++) { const p = a[i], e = p.f(x, y, z); if (e - d > p.k) continue; const h = Math.max(p.k - Math.abs(d - e), 0) / p.k; d = Math.min(d, e) - h * h * h * p.k / 6; } return d - inflate; };
  };
  const focus = (fields, c, r) => fields.map((F) => { let mn = 1e9; const d = F.list.map((p) => { const e = p.f(c[0], c[1], c[2]); if (e < mn) mn = e; return e; }); return F.act = F.list.filter((p, i) => d[i] < mn + 2.6 * r + p.k); });
  const cut = (f, g) => (x, y, z) => { const a = f(x, y, z), b = g(x, y, z), k = .006, h = Math.max(k - Math.abs(a - b), 0) / k; return Math.max(a, b) + h * h * h * k / 6; };
  const carve = (f, list) => (x, y, z) => { let d = f(x, y, z); if (d > .06) return d; for (const p of list) { const e = -p.f(x, y, z), k = p.k, h = Math.max(k - Math.abs(d - e), 0) / k; d = Math.max(d, e) + h * h * h * k / 6; } return d; };

  // sdf, primitives used for skinning, bounds, cell size, material id
  const PARTS = [
    () => ({ mat: 1, prims: [...torso, ...arm], cell: .0105, lo: [-.62, .955, -.17], hi: [.62, 1.54, .15], f: (() => { const t = field([...torso, ...arm], .0035); const hem = (x, y) => .985 + .012 * Math.cos(x * 9) - y, neck = (x, y, z) => y - 1.506 - z * .35, cuff = (x, y) => Math.abs(x) * .7071 - y * .7071 - (J.wristL[0] * .7071 - J.wristL[1] * .7071) + .012; return cut(cut(cut(t, hem), neck), cuff); })() }),
    () => ({ mat: 2, prims: [...torso.slice(2), ...leg, ...flip([ell([.098, .86, .01], [.09, .06, .09], 'hipL', .04)])], cell: .0095, lo: [-.27, .53, -.19], hi: [.27, 1.05, .17], f: (() => {
      const w = field([ell([0, .985, -.004], [.140, .10, .100], 'pelvis', .04), ell([0, .930, -.012], [.158, .105, .112], 'pelvis', .04), ...flip([ell([.066, .910, -.058], [.090, .092, .072], 'hipL', .04), cone([.098, .87, .002], [.116, .60, .010], .098, .092, 'thighL', .03)])]);
      const wr = (x, y, z) => w(x, y, z) - .0035 * Math.sin(x * 46 + y * 15 + Math.sin(z * 30) * 1.6) * smooth(.95, .62, y) - .003 * Math.sin(z * 60 + y * 34) * smooth(.95, .7, y);
      return cut(cut(wr, (x, y, z) => .580 + .012 * Math.sin(z * 14 + x * 9) - y), (x, y) => y - 1.022); })() }),
    () => ({ mat: 0, prims: leg, cell: .0095, lo: [-.22, .10, -.13], hi: [.22, .74, .13], f: cut(cut(field(leg), (x, y) => y - .70), (x, y) => .125 - y) }),
    () => ({ mat: 0, prims: foot, cell: .0046, lo: [.05, -.004, -.105], hi: [.20, .165, .19], mirror: true, f: cut(field(foot), (x, y) => y - .150) }),
    () => ({ mat: 0, prims: hand, cell: .0040, lo: [.49, .86, -.07], hi: [.74, 1.11, .09], mirror: true, f: field(hand) }),
    () => ({ mat: 0, prims: face, cell: .0042, lo: [-.105, 1.465, -.125], hi: [.105, 1.805, .135], f: (() => { const a = carve(cut(field(face), (x, y) => 1.475 - y), sockets), l = field(lids); return (x, y, z) => { const p = a(x, y, z), q = l(x, y, z), k = .004, h = Math.max(k - Math.abs(p - q), 0) / k; return Math.min(p, q) - h * h * h * k / 6; }; })() }),
    () => ({ mat: 4, prims: eyes, cell: .0030, lo: [-.05, hc - .015, .060], hi: [.05, hc + .02, .095], f: field(eyes) }),
    () => ({ mat: 3, prims: hair, cell: .0044, lo: [-.120, 1.55, -.160], hi: [.120, 1.835, .110], f: cut(field(hair), (x, y, z) => .037 - (y - hc) * .75 - (.066 - z) * .75 - Math.abs(x) * .10 + .006 * Math.sin(x * 190) * Math.sin(x * 71 + 1)) }),
  ];

  // naive surface nets with block culling, vertices relaxed onto the true surface
  function polygonise(part) {
    const { f, lo, hi, cell: h, fields } = part, n = [0, 1, 2].map((i) => Math.ceil((hi[i] - lo[i]) / h) + 2), [nx, ny, nz] = n, g = new Float32Array(nx * ny * nz).fill(1), BL = 6, acts = new Map(), bkey = (x, y, z) => ((Math.floor(z / BL) * 512 + Math.floor(y / BL)) * 512 + Math.floor(x / BL)), blk = [];
    for (let bz = 0; bz < nz; bz += BL) for (let by = 0; by < ny; by += BL) for (let bx = 0; bx < nx; bx += BL) {
      const bc = [lo[0] + (bx + BL / 2) * h, lo[1] + (by + BL / 2) * h, lo[2] + (bz + BL / 2) * h]; acts.set(bkey(bx, by, bz), focus(fields, bc, h * (BL * .87 + 2))); const c = f(bc[0], bc[1], bc[2]); if (Math.abs(c) > h * BL * 1.05 + .008) { const s = c < 0 ? -1 : 1; if (s < 0) for (let z = bz; z < Math.min(nz, bz + BL); z++) for (let y = by; y < Math.min(ny, by + BL); y++) for (let x = bx; x < Math.min(nx, bx + BL); x++) g[(z * ny + y) * nx + x] = -1; continue; }
      for (let z = bz; z < Math.min(nz, bz + BL); z++) for (let y = by; y < Math.min(ny, by + BL); y++) for (let x = bx; x < Math.min(nx, bx + BL); x++) g[(z * ny + y) * nx + x] = f(lo[0] + x * h, lo[1] + y * h, lo[2] + z * h);
    }
    const id = new Int32Array(nx * ny * nz).fill(-1), pos = [], idx = [], sx = 1, sy = nx, sz = nx * ny, E = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
    for (let z = 0; z < nz - 1; z++) for (let y = 0; y < ny - 1; y++) for (let x = 0; x < nx - 1; x++) {
      const o = (z * ny + y) * nx + x, v = [g[o], g[o + sx], g[o + sy], g[o + sx + sy], g[o + sz], g[o + sx + sz], g[o + sy + sz], g[o + sx + sy + sz]]; let m = 0; for (let i = 0; i < 8; i++) if (v[i] < 0) m |= 1 << i; if (m === 0 || m === 255) continue;
      let px = 0, py = 0, pz = 0, c = 0; for (const [a, b] of E) if ((v[a] < 0) !== (v[b] < 0)) { const t = v[a] / (v[a] - v[b]); px += mix(a & 1, b & 1, t); py += mix((a >> 1) & 1, (b >> 1) & 1, t); pz += mix(a >> 2, b >> 2, t); c++; }
      id[o] = pos.length / 3; blk.push(bkey(x, y, z)); pos.push(lo[0] + (x + px / c) * h, lo[1] + (y + py / c) * h, lo[2] + (z + pz / c) * h);
    }
    const quad = (a, b, c, d, fl) => { if (a < 0 || b < 0 || c < 0 || d < 0) return; fl ? idx.push(a, c, b, b, c, d) : idx.push(a, b, c, b, d, c); };
    for (let z = 1; z < nz - 1; z++) for (let y = 1; y < ny - 1; y++) for (let x = 1; x < nx - 1; x++) {
      const o = (z * ny + y) * nx + x, s = g[o] < 0;
      if (s !== (g[o + sx] < 0)) quad(id[o - sy - sz], id[o - sz], id[o - sy], id[o], !s);
      if (s !== (g[o + sy] < 0)) quad(id[o - sx - sz], id[o - sz], id[o - sx], id[o], s);
      if (s !== (g[o + sz] < 0)) quad(id[o - sx - sy], id[o - sy], id[o - sx], id[o], !s);
    }
    const nv = pos.length / 3, nrm = new Float32Array(nv * 3), e = h * .35;
    for (let i = 0; i < nv; i++) { const ac = acts.get(blk[i]); fields.forEach((F, k) => { F.act = ac[k]; }); for (let it = 0; it < 3; it++) {
      const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2], d = f(x, y, z), gx = f(x + e, y, z) - f(x - e, y, z), gy = f(x, y + e, z) - f(x, y - e, z), gz = f(x, y, z + e) - f(x, y, z - e), l = Math.hypot(gx, gy, gz) || 1, s = clamp(d, -h, h) * .8;
      if (it < 2) { pos[i * 3] -= gx / l * s; pos[i * 3 + 1] -= gy / l * s; pos[i * 3 + 2] -= gz / l * s; } else { nrm[i * 3] = gx / l; nrm[i * 3 + 1] = gy / l; nrm[i * 3 + 2] = gz / l; }
    } }
    return { pos, nrm, idx };
  }

  // bone weights fall off with distance to each muscle group, so joints blend where the anatomy meets
  function skin(part, pos) {
    const nv = pos.length / 3, wi = new Uint8Array(nv * 4), ww = new Uint8Array(nv * 4), acc = new Float64Array(B.length), one = part.prims.every((p) => p.bone === part.prims[0].bone) ? BI[part.prims[0].bone] : -1;
    if (one >= 0) { for (let i = 0; i < nv; i++) { wi[i * 4] = one; ww[i * 4] = 255; } return { wi, ww }; }
    for (let i = 0; i < nv; i++) {
      const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2]; acc.fill(0); const best = new Map();
      for (const p of part.prims) { const d = p.f(x, y, z), b = BI[p.bone]; if (!best.has(b) || best.get(b) > d) best.set(b, d); }
      const mn = Math.min(...best.values()); for (const [b, d] of best) acc[b] = Math.exp(-(d - mn) * 62);
      // spine and hip helpers smooth the big joints
      const top = [...best.keys()].sort((a, b) => acc[b] - acc[a]).slice(0, 4); const sum = top.reduce((s, b) => s + acc[b], 0); let left = 255;
      top.forEach((b, k) => { const w = k === top.length - 1 ? left : Math.min(left, Math.round(acc[b] / sum * 255)); wi[i * 4 + k] = b; ww[i * 4 + k] = w; left -= w; }); if (top.length < 4 && left > 0) ww[i * 4] += left;
    }
    return { wi, ww };
  }

  const Body = { J, B, BI };
  Body.build = function* () {
    const P = [], N = [], T = [], WI = [], WW = [], I = []; let base = 0;
    for (const make of PARTS) {
      REG = []; const part = make(); part.fields = REG;
      const m = polygonise(part), s = skin(part, m.pos);
      const add = (mir) => {
        const nv = m.pos.length / 3; for (let i = 0; i < nv; i++) { const q = mir ? -1 : 1; P.push(q * m.pos[i * 3], m.pos[i * 3 + 1], m.pos[i * 3 + 2]); N.push(q * m.nrm[i * 3], m.nrm[i * 3 + 1], m.nrm[i * 3 + 2]); T.push(part.mat); for (let k = 0; k < 4; k++) { let b = s.wi[i * 4 + k]; if (mir) b = BI[B[b].replace(/L$/, 'R')] ?? b; WI.push(b); WW.push(s.ww[i * 4 + k]); } }
        for (let i = 0; i < m.idx.length; i += 3) mir ? I.push(base + m.idx[i], base + m.idx[i + 2], base + m.idx[i + 1]) : I.push(base + m.idx[i], base + m.idx[i + 1], base + m.idx[i + 2]); base += nv;
      };
      add(false); if (part.mirror) add(true); yield;
    }
    Body.mesh = { pos: new Float32Array(P), nrm: new Float32Array(N), mat: new Float32Array(T), wi: new Uint8Array(WI), ww: new Uint8Array(WW), idx: new Uint32Array(I) };
  };

  // ---- surfboard ---------------------------------------------------------------------------------------
  // local frame: +Z nose, +Y deck, origin under the rider. Attributes: position, normal, uv-ish (t, side, part)
  const Board = { L: 1.87, W: .485, tail: -.86 };
  Board.half = (t) => { const w = Board.W / 2; if (t > .47) { const q = (t - .47) / .53; return w * Math.pow(Math.max(0, 1 - Math.pow(q, 2.25)), .74); } const q = (.47 - t) / .47; return w * (1 - .36 * Math.pow(q, 2.1)) * Math.pow(clamp(t / .012 + .02, 0, 1), .35); };
  Board.rocker = (t) => (t < .5 ? .050 * Math.pow((.5 - t) / .5, 2.5) : .118 * Math.pow((t - .5) / .5, 2.8));
  Board.thick = (t) => .010 + .050 * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(t - .46) / .55, 2.9)), .85);
  Board.build = function () {
    const nt = 84, nu = 22, P = [], T = [], I = [];
    const ring = nu * 2; for (let i = 0; i <= nt; i++) {
      const c = i / nt, t = .5 - .5 * Math.cos(Math.PI * c), w = Board.half(t), th = Board.thick(t), r = Board.rocker(t), z = Board.tail + t * Board.L;
      for (let k = 0; k < ring; k++) {
        const deck = k < nu, u = (deck ? k / nu : 1 - (k - nu) / nu) * 2 - 1, a = Math.sin(u * Math.PI / 2), q = Math.abs(a);
        const rail = th * .40, y = deck ? r + rail + (th - rail) * Math.pow(Math.max(0, 1 - Math.pow(q, 2.7)), .62) : r + rail - rail * Math.pow(Math.max(0, 1 - Math.pow(q, 5)), .55) + .006 * (1 - q * q) * smooth(.15, .4, t) * smooth(.95, .6, t);
        P.push(a * w, y, z); T.push(t, a, deck ? 0 : 1);
      }
    }
    for (let i = 0; i < nt; i++) for (let k = 0; k < ring; k++) { const a = i * ring + k, b = i * ring + (k + 1) % ring, c = a + ring, d = b + ring; I.push(a, c, b, b, c, d); }
    // thruster fins: swept foils
    const fin = (x, z, h, base, cant, toe, part) => {
      const o = P.length / 3, n = 12, m = 8; for (let j = 0; j <= m; j++) for (let k = 0; k < n; k++) { const v = j / m, ch = base * Math.pow(1 - v * v * .985, .62), le = -.62 * base * Math.pow(v, 1.5) * 1.35, an = k / n * 2 * Math.PI, cx = .5 + .5 * Math.cos(an), foil = .072 * base * Math.sin(an) * Math.pow(cx, .45) * (1 - .6 * v);
        const lz = le + (cx - .5) * ch + base * .12, lx = foil, ly = -v * h, ct = Math.cos(cant), st = Math.sin(cant), X = lx * ct - ly * st * -1, Y = lx * st * -1 + ly * ct, cz = Math.cos(toe), sz = Math.sin(toe), zt = (z - Board.tail) / Board.L; P.push(x + X * cz + lz * sz, Y + Board.rocker(zt) + .004, z + lz * cz - X * sz); T.push(v, 0, part); }
      for (let j = 0; j < m; j++) for (let k = 0; k < n; k++) { const a = o + j * n + k, b = o + j * n + (k + 1) % n, c = a + n, d = b + n; I.push(a, b, c, b, d, c); }
    };
    fin(0, -.775, .112, .105, 0, 0, 2); fin(.150, -.560, .114, .112, .11, -.05, 2); fin(-.150, -.560, .114, .112, -.11, .05, 2);
    // smooth normals
    const N = new Float32Array(P.length); for (let i = 0; i < I.length; i += 3) { const [a, b, c] = [I[i] * 3, I[i + 1] * 3, I[i + 2] * 3], e = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], f = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]], n = V.cross(e, f); for (const v of [a, b, c]) for (let k = 0; k < 3; k++) N[v + k] += n[k]; }
    for (let i = 0; i < N.length; i += 3) { const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1; N[i] /= l; N[i + 1] /= l; N[i + 2] /= l; }
    // orient outward: check a deck vertex
    const mid = Math.floor(nt / 2) * ring + Math.floor(nu / 2); if (N[mid * 3 + 1] < 0) for (let i = 0; i < N.length; i++) N[i] *= -1;
    Board.mesh = { pos: new Float32Array(P), nrm: N, uv: new Float32Array(T), idx: new Uint32Array(I) };
  };
  S.Body = Body; S.Board = Board;
})(window.SURF);
