// game.js - one session in the water: paddle in, ride, fall, go again. Turns the physics into a moving body,
// a wake, spray, light on the surfer and things worth hearing about.
'use strict';
(function (S) {
  const { V, M, Wave, Cam, Ride, Pilot, Rider, Board, clamp, mix, smooth, damp, Spring, noise1 } = S;
  const TIP = Wave.sOf(17), rnd = (a, b) => a + (b - a) * Math.random();

  const Game = {
    state: 'attract', t: 0, ride: new Ride(), pilot: new Pilot(11), auto: true, slow: 1, slowT: 1, tumble: null, inp: { steer: 0, pump: 0, stall: 0, pop: 0 }, bd: null, listeners: [], best: [], waves: 0, headV: null, flash: 0, spitT: 0,
    on(f) { this.listeners.push(f); }, say(e) { for (const f of this.listeners) f(e); },
  };
  const roll = new Spring(0, 3.4, .75), pitch = new Spring(.06, 3, .8), bump = new Spring([0, 0, 0], 5, .5);

  // ---- where the board is --------------------------------------------------------------------------------
  const near = {}; // surface point a short step away from the rider along a tangent vector
  function step(R, d, o) { const F = R.F, ds = V.dot(V.sub(d, V.mul(F.Px, d[0])), F.Ps) / (F.lenS * F.lenS); return Wave.sample(R.X + d[0], clamp(R.s + ds, .005, .995), o || near); }
  function boardFrame(R, dt) {
    let n = R.n, f = R.f, p = R.p; const riding = R.mode === 'ride' || R.mode === 'out' || R.mode === 'paddle';
    const white = riding ? smooth(.4, .9, R.F.foam || 0) : 0, t = R.t; const rl = roll.step(R.lean * (R.mode === 'air' ? .5 : .62) + noise1(t * 6.3) * .22 * white + (1 - R.balance) * .22 * noise1(t * 4.1 + 5), dt);
    const pt = pitch.step(R.mode === 'paddle' ? .035 : R.mode === 'air' ? .12 + .3 * clamp(R.v[1] / 6, -.6, 1) * (R.airT < .25 ? 1 : .4) : .055 + .13 * (Game.inp.stall || 0) + .05 * Math.abs(R.lean) + noise1(t * 5.1 + 30) * .10 * white, dt);
    if (riding) { // span the curve of the water between nose and tail instead of cutting into it
      const a = step(R, V.mul(f, .62), {}), A = [a.x, a.y, a.z], b = step(R, V.mul(f, -.58), {}), B = [b.x, b.y, b.z]; const ch = V.sub(A, B); if (V.dot(ch, f) > .4) { f = V.norm(V.mix(f, V.norm(ch), .75)); p = V.mix(p, V.mix(B, A, .5), .55); n = V.ortho(n, f); }
      p = V.mad(p, n, .012 - .02 * Math.abs(rl) + noise1(t * 3.3) * .006 + (R.mode === 'paddle' ? -.035 : 0));
    }
    const y0 = V.rot(n, f, rl), x = V.norm(V.cross(y0, f)), z = V.rot(f, x, -pt); return { p, x, y: V.cross(z, x), z };
  }

  // ---- lying down, paddling, standing up -----------------------------------------------------------------
  const at = (bd, l) => V.add(bd.p, V.add(V.add(V.mul(bd.x, l[0]), V.mul(bd.y, l[1])), V.mul(bd.z, l[2])));
  const dk = (z) => { const u = (z - Board.tail) / Board.L; return Board.rocker(u) + Board.thick(u); };
  function paddlePose(bd, t, k, stroke) {
    const o = { bend: -.62, head: -.95, headY: .12 * Math.sin(t * 1.3) }, ph = t * 5.4; const arm = (sg, a) => { const c = Math.cos(a), s = Math.sin(a); return [sg * (.31 + .10 * clamp(-s)), .12 - .34 * clamp(s) + .26 * clamp(-s), .42 + .56 * c]; };
    const rest = (sg) => [sg * .235, dk(.36) + .025, .36], L = V.mix(rest(1), arm(1, ph), stroke), Rr = V.mix(rest(-1), arm(-1, ph + Math.PI), stroke);
    o.handL = at(bd, L); o.handR = at(bd, Rr); o.elbowPL = V.add(bd.y, V.mul(bd.x, .8)); o.elbowPR = V.add(bd.y, V.mul(bd.x, -.8)); o.palmL = bd.y; o.palmR = bd.y;
    o.footL = at(bd, [.09, .165 + .02 * Math.sin(t * 4), -1.20]); o.footR = at(bd, [-.09, .165 - .02 * Math.sin(t * 4), -1.20]); o.toeL = o.toeR = V.norm(V.add(V.mul(bd.z, -1), V.mul(bd.y, -.25))); o.kneePL = o.kneePR = V.mul(bd.y, -1);
    const rollA = .07 * Math.sin(ph) * stroke, y = bd.z, z = V.rot(V.mul(bd.y, -1), bd.z, rollA); return { fr: { p: at(bd, [0, dk(-.33) + .115, -.36]), y, z, x: V.cross(y, z) }, o };
  }
  function popPose(rider, bd, u) { // u 0..1: hands plant, feet swing through, stand
    const a = paddlePose(bd, 0, 0, 0), e = smooth(.12, .85, u), W = (l) => at(bd, l); const toe = V.mul(bd.x, -1), p1 = W([.03, .56, -.10]); const y1 = V.norm(V.add(bd.y, V.add(V.mul(toe, .35), V.mul(bd.z, .35)))), z1 = V.ortho(V.norm(V.add(V.mul(toe, .62), V.mul(bd.z, .78))), y1);
    let p = V.mix(a.fr.p, p1, e); p = V.mad(p, bd.y, .20 * Math.sin(Math.PI * clamp(u * 1.15))); const y = V.norm(V.mix(a.fr.y, y1, e)), z = V.ortho(V.mix(a.fr.z, z1, e), y); const o = a.o;
    o.bend = mix(-.62, .75, e); o.head = mix(-.95, -.55, e); o.headY = 0; const hu = smooth(.45, .95, u); o.handL = V.mix(o.handL, W([-.30, .95, .62]), hu); o.handR = V.mix(o.handR, W([-.16, .92, -.55]), hu);
    const bf = smooth(.18, .62, u), ff = smooth(.30, .82, u), arc = (k) => .16 * Math.sin(Math.PI * k); o.footR = V.mad(V.mix(o.footR, W([.058, dk(-.485) + .084, -.485]), bf), bd.y, arc(bf)); o.footL = V.mad(V.mix(o.footL, W([.062, dk(.235) + .084, .235]), ff), bd.y, arc(ff));
    o.kneePL = V.add(V.mul(toe, .8), V.add(V.mul(bd.y, .5), V.mul(bd.z, .5))); o.kneePR = V.add(V.mul(toe, .8), V.add(V.mul(bd.y, .4), V.mul(bd.z, .3))); if (bf > .3) o.toeR = V.norm(V.add(toe, V.mul(bd.z, .1))); if (ff > .3) o.toeL = V.norm(V.add(toe, V.mul(bd.z, .7))); return { fr: { p, y, z, x: V.cross(y, z) }, o };
  }

  // ---- falling -------------------------------------------------------------------------------------------
  // Two loosely tied bodies: the surfer and the board. The water carries, stops and shakes them.
  class Tumble {
    constructor(R, rider, bd) {
      const P = rider.F.pelvis; this.b = { p: rider.pelvis.slice(), v: V.add(R.v, [rnd(-.6, .6), 1.6, -1.2]), x: P.x, y: P.y, z: P.z, w: V.add(V.mul(R.f, rnd(-2, 2)), V.mul(R.n, rnd(-3, 3))) };
      this.b.w = V.add(this.b.w, V.mul(V.norm(V.cross(V.norm(V.add(R.v, [.01, 0, 0])), [0, 1, 0])), -3.4)); this.d = { p: bd.p.slice(), v: V.add(R.v, [rnd(-1, 1), 3.2, rnd(-1.5, 1)]), x: bd.x, y: bd.y, z: bd.z, w: V.add(V.mul(bd.x, rnd(-5, 5)), V.mul(bd.z, rnd(-6, 6))) }; this.t = 0; this.wet = 0; this.splashed = false; this.dSplash = false; this.seed = Math.random() * 100;
    }
    body(o, dt, buoy, drag, k) {
      const pr = Wave.probe(o.p[0], -o.p[2], o.p[1], .01, .985, 5), F = S.surface(o.p[0], pr.s, {}), sub = clamp((pr.inside ? pr.d : -pr.d) * 3 + .4); const t = this.t * 3 + k * 17 + this.seed, tr = clamp(F.foam * 1.2) * sub;
      let a = [0, -9.81 + sub * buoy, 0]; // broken water is dragged along by the wave; green water streams through
      const carry = V.mix(F.w, [-Wave.peel * .8, 0, 1.5], smooth(.4, .9, F.foam) * .8); a = V.mad(a, V.sub(carry, o.v), drag * sub); a = V.add(a, V.mul([noise1(t), noise1(t + 40), noise1(t + 80)], 26 * tr)); o.v = V.mad(o.v, a, dt); o.p = V.mad(o.p, o.v, dt);
      if (pr.inside && pr.d > .55) o.p = V.mad(o.p, F.n, (pr.d - .55) * Math.min(1, dt * 5)); o.w = V.mad(o.w, V.add(V.mul([noise1(t * 1.3 + 7), noise1(t * 1.2 + 60), noise1(t * 1.1 + 90)], 40 * tr), V.mul(o.w, -(.5 + 2.2 * sub))), dt); const l = V.len(o.w); if (l > 1e-4) { const ax = V.mul(o.w, 1 / l), an = l * dt; o.y = V.norm(V.rot(o.y, ax, an)); o.z = V.ortho(V.rot(o.z, ax, an), o.y); o.x = V.cross(o.y, o.z); } o.sub = sub; o.F = F; return sub;
    }
    step(dt) {
      this.t += dt; const { b, d } = this; const s1 = this.body(b, dt, 10.6, 1.9, 0), s2 = this.body(d, dt, 24, 2.6, 1); if (s1 > .45 && !this.splashed) { this.splashed = true; splash(b.p, 1.5, b.F); S.Audio?.splash(1); Cam.bump(.8); } if (s2 > .45 && !this.dSplash) { this.dSplash = true; splash(d.p, .6, d.F); }
      const e = V.sub(d.p, b.p), l = V.len(e), mx = 2.3; if (l > mx) { const n = V.mul(e, 1 / l), k = (l - mx) * .5; b.p = V.mad(b.p, n, k * .25); d.p = V.mad(d.p, n, -k * 1.4); const rv = V.dot(V.sub(d.v, b.v), n); if (rv > 0) { d.v = V.mad(d.v, n, -rv * .85); b.v = V.mad(b.v, n, rv * .12); } }
      this.wet = damp(this.wet, s1, 6, dt);
    }
    pose(rider) {
      const { b, d } = this, t = this.t * 1.7 + this.seed, L = (l) => V.add(b.p, V.add(V.add(V.mul(b.x, l[0]), V.mul(b.y, l[1])), V.mul(b.z, l[2]))), n = (k) => noise1(t * 1.6 + k * 13.1), o = { bend: .35 + .5 * n(1), twist: .5 * n(2), head: .3 * n(3), headY: .3 * n(4) };
      o.handL = L([.50 + .18 * n(5), .55 + .42 * n(6), .22 + .4 * n(7)]); o.handR = L([-.50 + .18 * n(8), .55 + .42 * n(9), .22 + .4 * n(10)]); o.footL = L([.20 + .15 * n(11), -.62 + .16 * n(12), .18 + .34 * n(13)]); o.footR = L([-.20 + .15 * n(14), -.62 + .16 * n(15), .14 + .34 * n(16)]);
      rider.solveFree(b, o); return { p: d.p, x: d.x, y: d.y, z: d.z };
    }
  }

  // ---- water the board throws ----------------------------------------------------------------------------
  function splash(p, k, F) {
    const w = F ? V.add(F.w, [Wave.peel, 0, -Wave.C]) : [0, 0, 0], n = F ? F.n : [0, 1, 0]; for (let i = 0; i < 900 * k; i++) { const a = Math.random() * 6.283, r = .35 + .65 * Math.sqrt(Math.random()), jet = .55 + .45 * Math.sin(a * 5 + p[0] * 9) * Math.sin(a * 3 + 1), up = rnd(.8, 5.6) * (1.15 - r * .6) * jet, m = Math.random(), kind = m < .91 ? 0 : m < .992 ? 1 : 2; const o = [Math.cos(a) * r, 0, Math.sin(a) * r]; S.Spray.emit(p[0] + o[0] * .5, p[1] + .08, p[2] + o[2] * .5, w[0] + o[0] * rnd(2.4, 5) + n[0] * up, w[1] + up * (.35 + .65 * n[1]), w[2] + o[2] * rnd(2.4, 5) + n[2] * up * .7, rnd(.4, 1.1), kind === 0 ? .003 + .010 * Math.pow(Math.random(), 2) : kind === 1 ? rnd(.03, .10) : rnd(.25, .55), kind, .8); }
  }
  const FR = () => [Wave.peel, 0, -Wave.C]; let tailWas = null;
  function wake(R, bd, dt) {
    const c = [R.X + Wave.xCurl, (R.F.v ?? 0) + Wave.zCrest]; if (R.mode === 'wipe' && Game.tumble) { const b = Game.tumble.b; c[0] = b.p[0] + Wave.xCurl; c[1] = (b.F?.v ?? 0) + Wave.zCrest; }
    if (R.mode !== 'ride' && R.mode !== 'out' && R.mode !== 'paddle') { tailWas = null; S.Water.updateWake(dt, c, null); return; }
    const q = step(R, V.mul(R.f, -.70), {}), m = [q.x + Wave.xCurl, q.v + Wave.zCrest], L = Math.abs(R.lean), fast = smooth(4, 12, R.U), pad = R.mode === 'paddle';
    const st = tailWas ? { a: tailWas, b: m, foam: pad ? .28 : (.42 + .55 * L + .25 * R.slip) * (.35 + .65 * fast), dent: pad ? .015 : .035 + .065 * L * fast, w: pad ? .13 : .10 + .11 * L + .05 * R.slip, side: -Math.sign(R.lean) * L } : null; tailWas = m; S.Water.updateWake(dt, c, st); if (pad) return;
    // sheets off the rail: water is pushed to the outside of the turn, harder the faster the board changes direction
    const right = V.cross(R.f, R.n), sg = Math.sign(R.lean) || 1, wWorld = V.add(R.F.w, FR()), pow = Math.pow(L, 1.35) * Math.pow(clamp(R.U / 12, 0, 1.4), 2) * (.55 + .9 * R.slip + .4 * smooth(1.8, 3.2, R.F.y)); const N = (rate) => { const x = rate * dt * S.Spray.density; return Math.floor(x) + (Math.random() < x % 1 ? 1 : 0); };
    for (let i = N(7600 * pow); i--;) {
      const k = Math.random(), along = rnd(-.84, -.10 + .35 * L), P = V.add(bd.p, V.add(V.mul(bd.z, along), V.mul(right, -sg * rnd(-.1, .2)))), u = R.U * (.18 + .92 * k * k), hiT = smooth(1.2, 3.2, R.F.y); const m2 = Math.random(), kind = m2 < .905 ? 0 : m2 < .994 ? 1 : 2, lift = rnd(.10, .30 + .28 * hiT); const v = V.add(wWorld, V.add(V.mul(right, -sg * u * rnd(.46, .70)), V.add(V.mul(R.f, u * (.10 + .44 * (along + .84))), V.mul(R.n, u * lift))));
      S.Spray.emit(P[0], P[1] + .02, P[2], v[0] + rnd(-.4, .4), v[1] + rnd(-.3, .5), v[2] + rnd(-.4, .4), rnd(.35, .75 + .5 * hiT), kind === 0 ? .0022 + .0075 * Math.pow(Math.random(), 2.2) : kind === 1 ? rnd(.02, .065) * (.7 + .6 * pow) : rnd(.12, .3), kind, .9);
    }
    for (let i = N(260 * fast); i--;) { const e = Math.random() < .5 ? -1 : 1, P = V.add(bd.p, V.add(V.mul(bd.z, rnd(-.86, .1)), V.mul(bd.x, e * .21))), v = V.add(wWorld, V.add(V.mul(bd.x, e * rnd(.6, 2.4)), V.add(V.mul(R.f, rnd(0, 2)), V.mul(R.n, rnd(.4, 2.0))))); S.Spray.emit(P[0], P[1], P[2], v[0], v[1], v[2], rnd(.2, .55), rnd(.003, .007), 0, .8); }
  }

  // ---- light on the surfer -------------------------------------------------------------------------------
  const K = [.43, .104, .066], sq = {}; let lightT = 0; const lit = { k: [1, 1, 1], o: 1 };
  function light(p, cover, dt) {
    const sun = S.Sky.sunDir, l2 = Math.max(.34, Math.hypot(sun[1], sun[2])), Ly = sun[1] / l2, Lz = sun[2] / l2; let len = 0, hits = 0, pz = 0, py = 0; const X = p[0] + clamp(sun[0] / l2, -1.5, 1.5) * 1.2;
    for (let i = 0; i <= 70; i++) { Wave.sample(X, .05 + .9 * i / 70, sq); const z = -sq.h, y = sq.y; if (i) { const ez = z - pz, ey = y - py, d = Lz * ey - Ly * ez; if (Math.abs(d) > 1e-6) { const wz = pz - p[2], wy = py - p[1], t = (wz * ey - wy * ez) / d, u = (wz * Ly - wy * Lz) / d; if (u >= 0 && u < 1 && t > .02) { len += Math.sign(ez * Ly - ey * Lz) * t; hits++; } } } pz = z; py = y; }
    const tg = hits ? K.map((x) => .85 * Math.exp(-(x + .05) * clamp(len, 0, 30))) : [1, 1, 1]; lit.k = S.dampV(lit.k, tg, 9, dt); lit.o = damp(lit.o, 1 - .72 * cover, 5, dt); const { Surfer, Sky } = S; Surfer.sunK = lit.k; Surfer.open = lit.o;
    const sh = Sky.sh, up = [0, 1, 2].map((i) => Math.max(0, sh ? sh[i] * .282 + sh[3 + i] * .33 : .3)), sc = Sky.sunCol; const near = smooth(9, 1, p[2] + 6) * .5 + .5; Surfer.teal = [0, 1, 2].map((i) => (up[i] * [.05, .20, .23][i] + sc[i] * Math.max(0, sun[1]) * [.0016, .0085, .0100][i]) * (.5 + 1.1 * cover) * near + [.004, .034, .080][i] * (S.Render.glow || 0) * (.22 + .9 * cover));
  }

  // ---- one frame -----------------------------------------------------------------------------------------
  let popU = 9; const blendA = new Float32Array(S.Body.B.length * 16);
  Game.start = function (auto) {
    this.auto = auto; this.state = auto ? 'attract' : 'play'; this.tumble = null; this.ride.paddle(); this.pilot.reset(); if (!auto) this.waves++; popU = -1; S.Surfer.visible = true; S.Surfer.rider = new Rider(); S.Surfer.leash.fresh = true; tailWas = null; roll.set(0); pitch.set(.04); S.Water.resetWake?.(); this.wipeT = 0; this.slowT = 1; this.doneT = 0; this.ended = false; Cam.fresh = true; Cam.next = 0; this.clock = 0;
    // line the takeoff up with a section worth riding: a hollow one arrives a few seconds in
    if (Wave.override) return; const s = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => Wave.xCurl + i * 14); let bi = 0, bv = 9; s.forEach((x, i) => { const v = Wave.softAt(x + 75) + (1 - Wave.softAt(x + 45)) * .4; if (v < bv) { bv = v; bi = i; } }); Wave.xCurl = s[bi]; S.Spray.clear(); for (let i = 0; i < 150; i++) { S.Spray.tick(Wave.time - (150 - i) / 60); S.Spray.wave(1 / 60, Wave.softAt(Wave.xCurl)); } S.Spray.tick(Wave.time);
  };
  Game.idle = function () { this.state = 'result'; S.Surfer.visible = false; Cam.set('empty'); };

  Game.update = function (real, inp, aspect) {
    real = Math.min(real, .05); this.slow = damp(this.slow, this.slowT, this.slowT < this.slow ? 9 : 3, real); const dt = real * this.slow; this.t += dt; this.clock += dt; const R = this.ride, rider = S.Surfer.rider; const n = Math.max(1, Math.ceil(dt * 125)), h = dt / n;
    for (let i = 0; i < n; i++) {
      const c = this.auto ? this.pilot.think(R, h) : inp; Object.assign(this.inp, c); if (this.state !== 'result' && R.mode !== 'wipe' && R.mode !== 'done') R.step(h, this.inp); if (R.mode === 'wipe') { if (!this.tumble) { this.tumble = new Tumble(R, rider, this.bd); } this.tumble.step(h); } Wave.advance(h);
    }
    for (const e of R.events) this.handle(e); R.events.length = 0;
    S.Spray.tick(Wave.time); if (this.spitT > 0) { this.spitT -= dt; const k = smooth(0, .5, this.spitT); for (let i = Math.round(900 * k * dt); i--;) { const X = rnd(-9, -5), m = Math.random(), kind = m < .55 ? 0 : m < .9 ? 1 : 2; S.Spray.emit(X, rnd(.9, 2.9), rnd(-2.4, -.1), Wave.peel + rnd(9, 19), rnd(-.6, 1.6), -Wave.C + rnd(-1.6, 1.2), rnd(.5, 1.2), kind === 0 ? rnd(.004, .010) : kind === 1 ? rnd(.05, .14) : rnd(.3, .8), kind + .25, .5); } }
    S.Spray.wave(dt, Wave.override?.soft ?? Wave.softAt(Wave.xCurl));

    // pose
    let bd; if (this.tumble) bd = this.tumble.pose(rider); else {
      bd = boardFrame(R, dt); if (R.mode === 'paddle') { const k = smooth(0, .5, R.t), late = smooth(R.dur - .35, R.dur - .05, R.t); const q = paddlePose(bd, R.t, k, 1 - late); rider.solveFree(q.fr, q.o); popU = 0; }
      else {
        if (popU < 0) popU = 1; const L = R.lean, hi = smooth(1.6, 3.2, R.p[1]), fast = smooth(5, 11, R.U), air = R.mode === 'air', out = R.mode === 'out', tb = Math.max(R.cover, smooth(1.5, -1.5, R.X) * smooth(.6, .3, R.F.soft ?? 1) * .8) * (air ? 0 : 1), ph = Math.sin(R.pumpPh * 6.283), pu = clamp(this.inp.pump || 0) * (1 - tb) * (air ? 0 : 1); const w = {
          carveToe: air ? 0 : clamp(L) * fast, carveHeel: air ? 0 : clamp(-L) * (1 - .75 * hi) * fast, snap: air ? 0 : clamp(-L) * hi * fast, tube: tb * (1 - .5 * R.exit), stall: clamp(this.inp.stall || 0) * (air ? 0 : 1), trim: (1 - Math.abs(L)) * (1 - tb) * .8 * (air || out ? 0 : 1), pumpUp: pu * clamp(ph), pumpDn: pu * clamp(-ph) * .8, air: air ? (R.drop ? .5 : 1) : 0, stoked: out ? smooth(.2, .9, R.outT) : R.exit * .75 * (1 - tb) };
        const F = R.F, ga = V.mul(R.acc, .8), gl = V.len(ga), gm = mix(15, 9.5, hi), up = air ? V.norm(V.mix(R.n, [0, 1, 0], .4)) : V.norm(V.add(gl > gm ? V.mul(ga, gm / gl) : ga, [0, 9.81, 0])); let look = V.norm(V.add([.75, .05, 0], V.add(V.mul(R.f, .5), V.mul(F.up || [0, 0, 0], .55 * clamp(L * 1.4, -1, 1) * (air ? 0 : 1))))); if (air) look = V.norm(V.add(V.mul(R.v, .12), [.8, -.35, -.1]));
        const hit = bump.step([noise1(R.t * 7) * .05 * (1 - R.balance), -.10 * clamp((R.load - 1.2) * .5), noise1(R.t * 8 + 4) * .05 * (1 - R.balance)], dt); const st = { w, up, look, dt, lean: clamp(L * .16), press: .34 * clamp((R.load - 1) * .45, -.6, 1), bump: hit }; if (tb > .55 && R.mode === 'ride' && R.F.y > .5) { // trail a hand in the wall
          const g = step(R, V.add(V.mul(F.up, .62), V.mul(F.Px, .05)), {}); st.handR = V.mad([g.x, g.y, g.z], g.n, .02); if (V.dist(st.handR, bd.p) > 1.7) st.handR = null; }
        rider.solve(bd, st); if (popU < 1) { popU = Math.min(1, popU + dt / .62); const q = popPose(rider, bd, popU), A = blendA; A.set(rider.mats); const keep = { F: rider.F, pelvis: rider.pelvis, headP: rider.headP, a: rider.ankleB }; rider.solveFree(q.fr, q.o); const k = smooth(.72, 1, popU); if (k > 0) { Rider.blend(rider.mats.slice(), A, k, rider.mats); if (k > .5) { rider.F = keep.F; rider.pelvis = keep.pelvis; rider.headP = keep.headP; rider.ankleB = keep.a; } } }
      }
    }
    this.bd = bd; S.Surfer.boardM = M.basis(bd.x, bd.y, bd.z, bd.p); const tail = at(bd, [0, .055, -.80]); { const rel = this.tumble ? V.mul(this.tumble.b.v, .3) : V.mul(V.sub(R.F.w || [0, 0, 0], R.v), .55); S.Surfer.leash.step(rider.ankleB, tail, Math.min(dt, .02) || .001, rel); }
    if (this.state !== 'result') wake(R, bd, Math.max(dt, 1e-4)); else S.Water.updateWake(Math.max(dt, 1e-4), [Wave.xCurl, Wave.zCrest], null);
    const mid = this.tumble ? this.tumble.b.p : V.mix(bd.p, rider.headP, .5); lightT = 0; light(mid, this.tumble ? 0 : R.cover, dt);

    // after a fall: a second of chaos, a second under, then the beach report
    if (this.state === 'result') { S.Post.under = 0; S.Post.fade = damp(S.Post.fade, 0, 1.6, real); this.slowT = 1; }
    else if (R.mode === 'wipe') { this.wipeT += real; const t = this.wipeT; this.slowT = t < .9 ? .42 : 1; S.Post.under = smooth(1.35, 1.75, t); S.Post.fade = smooth(2.5, 3.1, t); if (t > 3.2 && !this.ended) this.finish(); }
    else if (R.mode === 'done') { S.Post.fade = Math.min(1, S.Post.fade + real * 1.6); if (S.Post.fade >= 1 && !this.ended) this.finish(); }
    else { S.Post.under = damp(S.Post.under, 0, 4, real); S.Post.fade = damp(S.Post.fade, 0, 2.6, real); if (this.slowT < 1 && R.mode !== 'air' && this.slowHold-- < 0) this.slowT = 1; }
    S.Post.wet = damp(S.Post.wet, R.cover > .5 && (Cam.view === 'nose' || Cam.view === 'pov' || Cam.view === 'lens') ? .24 : 0, .5, real); S.Post.speed = this.state === 'play' ? smooth(13, 19, R.speed) : 0;

    // camera
    S.Render.focus = this.state === 'result' ? [0, -60, 0] : mid; const F = rider.F; const c = { R: this.tumble ? { ...R, X: mid[0], p: mid, mode: 'wipe', speed: 10, cover: 0, f: R.f } : R, bd, body: this.tumble ? mid : V.mad(bd.p, V.norm(V.mix(bd.y, [0, 1, 0], .6)), .55), head: rider.headP, headZ: F.head ? F.head.z : [1, 0, 0], headY: F.head ? F.head.y : [0, 1, 0], soft: Wave.override?.soft ?? Wave.softAt(Wave.xCurl - 3), aspect };
    return Cam.update(c, dt, real);
  };
  Game.finish = function () { // the wave is over
    this.ended = true; const R = this.ride, res = { score: R.score, tricks: R.tricks.slice(), time: R.rideT, top: R.top * 3.6, dist: R.dist, tube: R.tubeBest, why: R.mode === 'wipe' ? R.why : 'Kicked out', clean: R.mode !== 'wipe' }; if (this.auto) { this.start(true); S.Post.fade = 1; S.Post.under = 0; return; } this.best.push(R.score); this.best.sort((a, b) => b - a); this.tumble = null; this.idle(); S.Post.under = 0; this.say({ type: 'result', ...res });
  };
  Game.handle = function (e) {
    if (e.type === 'wipeout') { splash(this.ride.p, 1, this.ride.F); Cam.bump(1); if (Cam.view === 'pov' || Cam.view === 'nose') Cam.cut('water'); }
    if (e.type === 'liphit') Cam.bump(.5 + e.hard); if (e.type === 'land') { splash(this.ride.p, clamp(e.hard / 9, .2, 1), this.ride.F); Cam.bump(clamp(e.hard / 12, .1, .8)); } if (e.type === 'spit' && e.t > 1.4) this.spitT = .9; if (e.type === 'popup') Cam.bump(.1);
    if (e.type === 'launch' && e.up > 3.4 && (this.auto || this.slowmo !== false)) { this.slowT = .55; this.slowHold = 20; } if (e.type === 'tube' && this.auto) { this.slowT = .6; this.slowHold = 150; } this.say(e);
  };
  Object.assign(S, { Game, splash });
})(window.SURF);
