// physics.js - a surfboard on moving water.
//
// Everything happens in the frame that travels with the curl. In that frame the wave stands still and the water
// streams through it: along the crest at the peel speed and up the face at the speed Bernoulli gives. The board
// feels gravity along the slope, planing drag against the water, and side force from fins and rail. Trimming,
// pumping, stalling for the tube and drifting off the back of the lip all fall out of those few forces.
//
// Headings: `f` is the board's nose, `n` the water normal. Positive steer turns right, which on this right-hander
// means up the face; negative steer turns left, down toward the beach.
'use strict';
(function (S) {
  const { V, Wave, clamp, mix, smooth, damp, Spring, noise1 } = S;
  const G = 9.81, GV = [0, -G, 0], TIP = Wave.sOf(17), CREST = Wave.sOf(21);
  const EX = .08, ES = .004, LIP0 = Wave.sOf(11.2), LIP1 = Wave.sOf(13.2);

  // ---- the water surface as the board feels it -----------------------------------------------------------
  const q0 = {}, a = {}, b = {}, c = {}, d = {};
  function surface(X, s, o = {}) {
    Wave.sample(X, s, q0); Wave.sample(X, s + ES, a); Wave.sample(X, s - ES, b); Wave.sample(X + EX, s, c); Wave.sample(X - EX, s, d);
    const e = clamp(s + ES) - clamp(s - ES);
    o.p = [X, q0.y, q0.z]; o.Ps = [0, (a.y - b.y) / e, (a.z - b.z) / e]; o.Px = [1, (c.y - d.y) / (2 * EX), (c.z - d.z) / (2 * EX)];
    o.lenS = V.len(o.Ps) || 1e-6; o.up = V.mul(o.Ps, 1 / o.lenS); o.n = V.norm(V.cross(o.Ps, o.Px));
    o.foam = q0.foam; o.turb = q0.turb; o.soft = q0.soft; o.v = q0.v; o.h = q0.h; o.y = q0.y;
    o.w = V.add(V.mul(o.Px, -Wave.peel), V.mul(o.up, q0.q * q0.sign));   // water velocity
    return o;
  }

  const TUNE = {
    drag0: 1.55, drag2: .0125,            // planing drag: m/s2 and 1/m
    fins: 7.5, grip: 27,                   // side force per m/s of slip, and its ceiling (about 2.7 g)
    turn: 2.5, snap: 4.6,                  // turn rate on rail, and when the tail is released near the lip
    pump: 3.3, stall: 5.2,
  };

  class Ride {
    constructor() { this.F = {}; this.reset(); }
    reset() {
      this.mode = 'idle'; this.t = 0; this.X = 20; this.s = .1; this.p = [20, 0, 0]; this.v = [0, 0, 0]; this.f = [1, 0, 0]; this.n = [0, 1, 0]; this.acc = [0, 0, 0];
      this.lean = 0; this.roll = 0; this.steer = 0; this.press = 0; this.balance = 1; this.slip = 0; this.speed = 0; this.U = 0; this.load = 1; this.pumpPh = 0;
      this.tube = 0; this.tubeT = 0; this.tubeBest = 0; this.cover = 0; this.airT = 0; this.spin = 0; this.events = []; this.tricks = []; this.count = {}; this.score = 0; this.rideT = 0; this.dist = 0; this.top = 0;
      this.turn = null; this.noseTop = undefined; this.outT = 0; this.floatT = 0; this.whiteT = 0; this.cool = 0; this.pitch = .07; this.lastTurn = 0; this.grab = 0; this.airUp = [0, 1, 0]; this.reverse = 0; this.exit = 0;
      return this;
    }
    say(type, o = {}) { this.events.push({ type, ...o }); }

    // ---- paddling in: a scripted path that ends moving with the wave near the top of the face ------------
    paddle() {
      this.reset(); this.mode = 'paddle'; this.X0 = 24.5; this.dur = 3.1; this.path(0); return this;
    }
    path(t) {
      // Seen from the wave, a drifting surfer is carried toward it and lifted; stroking hard cancels that drift.
      const T = this.dur, u = clamp(t / T); const X = mix(this.X0, 7.6, 1 - Math.pow(1 - u, 1.9)); const s = mix(.085, .392, u * u * (1.55 - .55 * u));
      const F = surface(X, s, this.F); const pv = this.p, dt = this.dt || 1 / 120; this.p = F.p; if (t > dt) this.v = V.mul(V.sub(F.p, pv), 1 / dt); this.X = X; this.s = s; this.n = F.n;
      // the nose follows the direction of travel through the water, straight in at first, then angled along
      const rel = V.sub(this.v, F.w), want = V.norm(V.add(V.ortho(rel, F.n), V.mul(V.ortho([1, 0, 0], F.n), mix(-.1, .55, u)))); this.f = V.ortho(t > dt ? V.mix(this.f, want, 1 - Math.exp(-5 * dt)) : want, F.n); this.U = V.len(rel);
    }

    // ---- one fixed step ----------------------------------------------------------------------------------
    step(dt, inp) {
      this.t += dt; this.dt = dt; this.cool = Math.max(0, this.cool - dt);
      if (this.mode === 'paddle') { this.path(this.t); if (this.t >= this.dur) { this.mode = 'ride'; this.say('popup'); this.popT = 0; const F = this.F; this.v = V.add(V.mul(F.up, -2.6), V.mul(F.Px, 1.2)); this.f = V.ortho(V.sub(this.v, F.w), F.n); } this.finish(dt); return; }
      if (this.mode === 'ride') this.ride(dt, inp); else if (this.mode === 'air') this.air(dt, inp); else if (this.mode === 'out') this.kickout(dt);
      if (this.mode === 'ride' || this.mode === 'air') { this.rideT += dt; this.judge(dt, inp); }
      this.finish(dt);
    }

    finish(dt) {
      const vw = [this.v[0] + Wave.peel, this.v[1], this.v[2] - Wave.C]; this.vw = vw; this.speed = V.len(vw); this.top = Math.max(this.top, this.mode === 'ride' ? this.speed : 0); if (this.mode === 'ride' || this.mode === 'air') this.dist += Math.hypot(vw[0], vw[2]) * dt;
    }

    // signed angle from the nose to direction g about the normal; positive = to the right
    bearing(g) { const n = this.n, k = V.ortho(g, n), r = V.cross(this.f, n); return Math.atan2(V.dot(k, r), V.dot(k, this.f)); }

    ride(dt, inp) {
      const T = TUNE, F = this.F; let { f, v } = this; const n = F.n, soft = F.soft; this.popT = (this.popT ?? 9) + dt;
      const right = V.cross(f, n), rel = V.sub(v, F.w), U = V.len(rel), uf = V.dot(rel, f), ur = V.dot(rel, right); this.U = U;
      this.bye = this.rideT > 5 && inp.steer > .3 && (this.bye ? this.X > 5 : this.X > 10 && this.s > .36);
      this.ease = 0; const ctl = smooth(.25, 1, this.popT), high = smooth(1.7, 3.3, F.y) * smooth(-6, 1, this.X);

      const ex = V.norm(F.Px), th = Math.atan2(V.dot(f, F.up), V.dot(f, ex)); this.nose = th; this.noseTop = th > -2.6 ? Math.max(th, (this.noseTop ?? th) - dt * .4) : this.noseTop;
      // steering, plus a light hand that holds a trim line when the stick is centred
      let st = clamp(inp.steer, -1, 1); const hands = Math.abs(st) > .06;
      if (!hands) { const slope = V.dot(v, F.up), fall = clamp((1.05 - F.y) * .9, -1.6, 1.2); const want = V.add(V.mul(F.Px, clamp(v[0], -1.5, 4)), V.mul(F.up, clamp(slope * .55, -2.5, 2.5) + fall)); st = clamp(this.bearing(V.sub(want, F.w)) * 2.2, -.55, .55); }
      else { // what any surfer feels: the lip coming up, and the pocket sliding away behind
        const wu = V.dot(F.w, F.up), climb = V.dot(v, F.up), room = Math.max(0, (mix(LIP0, LIP1, smooth(-1, 6, this.X)) - this.s) * F.lenS), leave = this.leaving(inp);
        const cm = Math.sqrt(2 * 13.5 * room) + 9 * leave;
        if (!inp.pop) { st = Math.min(st, clamp((Math.asin(clamp((cm - wu) / Math.max(U, 4), -.96, .98)) - th) * 3.4, -1, 1)); this.ease = clamp((climb - cm) * 7, 0, 34); }
        if (th > -2.6) st = Math.max(st, clamp((-Math.acos(clamp((Wave.peel - clamp((this.X - 1.5) * .9, .4, 11) - 5.5 * smooth(1.9, 3.2, F.y) * smooth(-1, 4, this.X)) / Math.max(U, 4), -.8, .97)) - th) * 3.4, -1, 1));
      }
      st *= ctl; this.steer = st; this.lean += (st - this.lean) * (1 - Math.exp(-dt * (hands ? 11 : 7)));
      const down = st < 0 ? 1 : .35, rate = mix(T.turn, T.snap, high * down * Math.abs(st)) * smooth(1.5, 7, U) * (1 + .35 * (inp.stall || 0)); const om = -this.lean * rate;
      f = V.rot(f, n, om * dt);

      // forces along the surface
      const gt = V.mad(GV, n, -V.dot(GV, n)), white = smooth(.35, .9, F.foam) * smooth(.06, .3, F.turb + F.foam * .16);
      let A = gt.slice(); const dragK = 1 + .35 * Math.abs(this.lean) + 2.2 * white; A = V.mad(A, f, -Math.sign(uf) * (T.drag0 + T.drag2 * uf * uf) * dragK);
      const grip = T.grip * (1 - .55 * white) * smooth(0, 5, U), side = clamp(-ur * T.fins, -grip, grip); this.slip = damp(this.slip, clamp(Math.abs(ur) / 5), 10, dt); A = V.mad(A, right, side);
      const pump = (inp.pump || 0) * ctl, stall = (inp.stall || 0) * ctl;
      if (pump > .01) { this.pumpPh += dt * 2.1; const w = .55 + .45 * Math.sin(this.pumpPh * 6.283); A = V.mad(A, f, T.pump * pump * w * smooth(18, 10, U) * (1 - .75 * smooth(8, 17, this.X))); } else this.pumpPh = 0;
      if (stall > .01) A = V.mad(A, f, -T.stall * stall * smooth(2, 7, uf));
      // the pocket is where the energy is: a faint pull keeps an untouched board in it
      A = V.mad(A, F.Px, (clamp((2.6 - this.X) * .10, -.9, .9) - 1.6 * smooth(12, 22, this.X)) * (1 - .9 * stall) * (this.X < -1.5 ? .35 : 1)); if (this.ease) A = V.mad(A, F.up, -this.ease);
      if (this.tubeT > 5) A = V.mad(A, F.Px, -1.5 * smooth(5, 12, this.tubeT));      // the foam ball creeps up on anyone who stays too long
      // near the crest an undecided board is drawn back down the face; hold the climb far out on the shoulder to kick out
      { const over = smooth(.47, .66, this.s) * (1 - this.leaving(inp)); if (over > 0) { const climb = V.dot(v, F.up); A = V.mad(A, F.up, -over * (6 + 5 * Math.max(0, climb))); } }
      const bump = white * 5; if (bump > .02) { const t = this.t; A = V.add(A, V.add(V.mul(right, noise1(t * 7.1) * bump), V.mul(f, noise1(t * 5.3 + 9) * bump * .5))); }

      // move, then carry velocity and nose over to the new tangent plane
      const v1 = V.mad(v, A, dt), dX = v1[0], ds = V.dot(V.sub(v1, V.mul(F.Px, dX)), F.Ps) / (F.lenS * F.lenS);
      const n0 = n, X = this.X + dX * dt, s = clamp(this.s + ds * dt, .015, .985); surface(X, s, F); const n1 = F.n, sp = V.len(v1), cosn = V.dot(n0, n1);
      let v2 = V.mad(v1, n1, -V.dot(v1, n1)); const l2 = V.len(v2); if (l2 > 1e-4) v2 = V.mul(v2, mix(l2, sp, .9) / l2);
      const bend = V.dot(V.sub(v2, v1), n1) / dt, push = bend + G * n1[1];           // how hard the water has to press on the board, m/s2
      this.load = damp(this.load, clamp(push / G, -1, 4), 14, dt); this.acc = V.mix(this.acc, V.mul(V.sub(v2, v), 1 / dt), 1 - Math.exp(-dt * 12));
      this.X = X; this.s = s; this.p = F.p; this.v = v2; this.n = n1; this.f = V.ortho(f, n1);

      // ---- leaving the water: over the lip on purpose, or because the wall has gone past vertical
      const climb = V.dot(v2, F.up), lipS = smooth(4, -1, X) > .5 && soft < .5 ? Wave.sOf(11.5) : Wave.sOf(13.5);
      if ((push < -16 && F.y > 2 && climb > 5.5 && s > .40 && !this.bye) || (inp.pop && s > lipS && climb > 2.2 && F.y > 2 && n1[1] < .8 && s < TIP + .06)) { this.launch(inp); return; }
      if (n1[1] < -.18 && s < TIP + .02 && X < 4) { this.peelOff = (this.peelOff || 0) + dt; if (this.peelOff > .16 || n1[1] < -.6) { this.peelOff = 0; if (climb > 1.2 && F.y > 3.4) { this.fall('Over the falls'); return; } this.v = V.mad(this.v, n1, 1.2); this.mode = 'air'; this.airT = 0; this.drop = true; this.spin = 0; this.air0 = this.f.slice(); return; } } else this.peelOff = 0;
      // over the top: on purpose, or because a board that has stopped planing up there slides off the back
      if ((s > CREST + .015 && climb > 0) || (this.bye && s > .57) || (s > .60 && X > 3.5 && U < 5.5)) { this.bye = false; this.mode = 'out'; this.outT = 0; this.say('kickout'); this.closeTurn(); return; }

      // ---- trouble
      const head = V.add(this.p, V.mad([0, .35, 0], n1, .72)); this.under = false;
      if (X < 3 && X > -16 && soft < .75) { const pr = Wave.probe(X, -head[2], head[1], .33, .86, 5); if (pr.inside && pr.d > .12) { this.under = true; this.balance -= dt * (1.6 + pr.d * 5); if (this.cool <= 0) { this.say('liphit', { hard: pr.d }); this.cool = .5; } this.v = V.mad(this.v, F.up, -6 * dt); } }
      if (white > .3) { this.balance -= dt * (.35 + .95 * white) * (X < -9 && soft < .5 ? 1.7 : 1); this.whiteT += dt; } else this.whiteT = Math.max(0, this.whiteT - dt * 2);
      if (!this.under && white < .15) this.balance = Math.min(1, this.balance + dt * .45);
      if (X < -15.5 && soft < .6) this.balance -= dt * 2.5;
      if (this.balance <= 0) { this.fall(this.under ? 'Lip to the head' : X < -8 && soft < .5 ? 'Swallowed by the tube' : 'Caught by the whitewater'); return; }
      if (F.h > 24 || X > 85) this.fall('Lost the wave');
    }

    // holding up the face far out on the shoulder means goodbye: over the back and paddle out again
    leaving(inp) { return this.bye ? smooth(.05, .3, inp.steer) : 0; }

    launch(inp) {
      const F = this.F; this.mode = 'air'; this.airT = 0; this.drop = false; this.spin = 0; this.held = Math.abs(inp.steer) > .2 ? Math.sign(inp.steer) : 0; this.closeTurn(); this.air0 = this.f.slice(); this.peak = this.p[1]; let v = this.v.slice();
      const pop = inp.pop ? 1 : 0; v = V.mad(v, F.n, .8 + 1.0 * pop); v[1] += 1.5 * pop; v[1] = clamp(v[1], 1.2, 5.9);
      // the wave keeps coming, so a jump off the lip lands back on the face; nudge the arc to where that is true
      const X1 = clamp(this.X, 1.5, 40), land = surface(X1 + .8, .30, {}), dy = this.p[1] - land.y, T = (v[1] + Math.sqrt(Math.max(.1, v[1] * v[1] + 2 * G * dy))) / G; const vz = (land.p[2] - this.p[2]) / T, vx = (clamp(X1 + 1, 2, 30) - this.X) / T;
      v[2] = mix(v[2], vz, .85); v[0] = mix(v[0], clamp(vx, -2, 4.5), .6); this.v = v; this.airPlan = T; this.airUp = this.n.slice(); this.say('launch', { up: v[1] });
    }

    air(dt, inp) {
      this.airT += dt; this.load = damp(this.load, 0, 9, dt); if (this.held && (Math.abs(inp.steer) < .2 || Math.sign(inp.steer) !== this.held)) this.held = 0; // the turn that got you here is not a spin: let go, then steer
      const st = this.drop || this.held ? 0 : clamp(inp.steer, -1, 1); this.grab = damp(this.grab, inp.pop || inp.stall ? 1 : 0, 8, dt);
      this.v = V.mad(this.v, GV, dt); this.p = V.mad(this.p, this.v, dt); this.X = this.p[0]; this.peak = Math.max(this.peak || 0, this.p[1]); this.acc = [0, -G * .55, 0]; this.lean = damp(this.lean, st * .5, 6, dt); this.steer = st;
      const pr = Wave.probe(this.X, -this.p[2], this.p[1], .02, .97, 4); const F = surface(this.X, pr.s, this.F);
      // the board levels out for the slope it is about to meet
      const near = smooth(2.6, .4, pr.d), want = V.norm(V.mix([0, 1, -.1], F.n, .25 + .75 * near)); const up = V.norm(V.mix(this.n, want, 1 - Math.exp(-dt * mix(2.2, 9, near)))); this.f = V.ortho(this.f, up); this.n = up;
      const rate = -st * 6.4; this.spin += rate * dt; this.f = V.rot(this.f, up, rate * dt);
      const rel = V.sub(this.v, F.w); if (Math.abs(st) < .1) { const k = this.bearing(rel); const target = Math.abs(k) > 2 ? (k > 0 ? k - Math.PI : k + Math.PI) : k; this.f = V.rot(this.f, up, -target * (1 - Math.exp(-dt * 3.4))); }
      if (this.airT > .10 && (pr.inside || pr.d < .07) && V.dot(this.v, F.n) < 0) this.land(F, pr.s, rel);
      if (this.airT > 4) this.fall('Lost the wave');
    }

    land(F, s, rel) {
      const vn = -V.dot(this.v, F.n), side = this.bearing(rel), ang = Math.min(Math.abs(side), Math.PI - Math.abs(side)), back = Math.abs(side) > Math.PI / 2; this.s = s; this.mode = 'ride';
      if (s > TIP + .06 && s < CREST + .02 && this.F.y > 3 && !this.drop) this.floatT = 0.01;
      const hard = smooth(6.5, 12.5, vn), miss = smooth(.75, 1.45, ang); this.balance -= hard * .75 + miss * 1.1 + (F.foam > .7 ? .2 : 0); this.p = F.p; this.X = F.p[0];
      if (this.balance <= 0) { this.fall(miss > .5 ? 'Landed sideways' : 'Heavy landing'); return; }
      this.v = V.mad(this.v, F.n, vn); this.v = V.mul(this.v, .93); this.n = F.n; if (back) { this.f = V.mul(this.f, -1); this.reverse = 1; } this.f = V.ortho(V.mix(this.f, V.norm(V.ortho(rel, F.n)), .35), F.n); this.say('land', { hard: vn });
      if (!this.drop && this.airT > .42) { const deg = Math.abs(this.spin) * 57.3, h = (this.peak - Math.min(4.6, this.peak * .8)); const nm = deg > 610 ? 'Air 720' : deg > 470 ? 'Air 540' : deg > 270 ? 'Air 360' : deg > 130 ? 'Air reverse' : this.grab > .5 ? 'Grab air' : 'Air'; this.trick(nm, 1.0 + this.airT * 1.1 + deg / 360 * 1.5 + (this.grab > .5 && deg < 130 ? .4 : 0), { air: this.airT, h }); }
      this.airT = 0; this.turn = null; this.drop = false; this.popT = 9;
    }

    kickout(dt) { // coast over the back of the wave
      this.outT += dt; const F = this.F, w = V.add(V.mul(F.Px, -Wave.peel * .55), V.mul(F.up, 4.6 * smooth(-.4, 1.4, this.outT) + .6)); this.v = V.mix(this.v, w, 1 - Math.exp(-dt * 1.6)); const ds = V.dot(V.sub(this.v, V.mul(F.Px, this.v[0])), F.Ps) / (F.lenS * F.lenS); this.X += this.v[0] * dt; this.s = Math.min(.97, this.s + ds * dt); surface(this.X, this.s, F); this.p = F.p; this.n = F.n; this.v = V.mad(this.v, F.n, -V.dot(this.v, F.n)); this.f = V.ortho(this.f, F.n); this.lean = damp(this.lean, 0, 3, dt); this.steer = 0; this.acc = [0, 0, 0]; this.load = 1; this.U = V.len(V.sub(this.v, F.w));
      if (this.outT > 2.6) { this.mode = 'done'; this.say('done', { reason: 'Kicked out' }); }
    }

    fall(reason) { if (this.mode === 'wipe') return; this.mode = 'wipe'; this.closeTurn(true); if (this.tubeT > .5) this.endTube(false); this.say('wipeout', { reason }); this.why = reason; }

    // ---- judging -----------------------------------------------------------------------------------------
    trick(name, pts, o = {}) { const k = this.count[name] = (this.count[name] || 0) + 1; const val = pts * Math.pow(.66, k - 1); this.tricks.push({ name, val, t: this.rideT }); const sum = this.tricks.reduce((q, x) => q + x.val, 0); this.score = 10 * (1 - Math.exp(-sum / 11)); this.say('trick', { name, val, repeat: k, ...o }); }
    endTube(ok) { const T = this.tubeT; this.tubeT = 0; if (T < .7) return; this.tubeBest = Math.max(this.tubeBest, T); if (ok) { this.trick(T > 4.5 ? 'Deep barrel' : T > 1.8 ? 'Barrel' : 'Cover-up', .8 + 9 * (1 - Math.exp(-T / 5.2)), { tube: T }); this.exit = 1; this.say('spit', { t: T }); } }
    closeTurn(cancel) {
      const u = this.turn; this.turn = null; if (!u || cancel || this.cool > .35) return; if (u.y > 2.2 && u.deg > 16) u.deg += u.lead; if (u.deg < (u.y > 2.3 && u.dir < 0 ? 55 : 62)) return; const deg = u.deg, pow = clamp(u.g / 20) * clamp(u.U / 12, .5, 1.3), quick = clamp((deg - u.lead * .6) / 57.3 / Math.max(.15, u.t) / 3.6, .4, 1.5);
      if (u.dir < 0) { if (u.y > 2.3) this.trick(u.X < 3.6 && u.y > 3.1 ? (quick > 1.02 ? 'Off the lip' : 'Re-entry') : quick > .95 ? 'Snap' : u.X > 9 ? 'Cutback' : 'Top turn', (.7 + deg / 115) * (.55 + .6 * pow) * (.75 + .35 * quick), { deg }); else if (deg > 85) this.trick(u.X > 8 ? 'Cutback' : 'Carve', (.35 + deg / 190) * (.5 + .6 * pow), { deg }); }
      else if (deg > 78 && u.U > 9) this.trick('Bottom turn', .22 + .45 * pow, { deg, quiet: true });
    }
    judge(dt, inp) {
      // tube: is the lip in front of and above the surfer?
      const X = this.X, p = this.p, t = Wave.sample(X, TIP, c), h = -p[2]; const deep = t.soft < .62 && X < 1.5 && X > -17 ? smooth(.25, 1.3, t.h - h) * smooth(3.4, 2.2, t.y) : 0; this.cover = damp(this.cover, deep, 6, dt);
      if (this.mode === 'ride') { if (this.cover > .5) { if (!this.tubeT) this.say('tube'); this.tubeT += dt; } else if (this.tubeT && this.cover < .3) this.endTube(true); }
      this.exit = Math.max(0, this.exit - dt / 1.6);
      // turns: integrate heading change while the rail stays engaged one way
      if (this.mode !== 'ride') return; const w = -this.lean * TUNE.turn, dir = this.lean > .3 && inp.steer > .1 ? 1 : this.lean < -.3 && inp.steer < -.1 ? -1 : 0; const u = this.turn;
      if (!u || u.dir !== dir) { this.closeTurn(); if (dir) this.turn = { dir, deg: 0, t: 0, g: 0, U: 0, y: 0, X: X, lead: dir < 0 ? clamp(((this.noseTop ?? 0) - (this.nose ?? 0)) * 57.3, 0, 75) : 0 }; }
      else { const F = this.F, high = smooth(1.7, 3.3, F.y) * smooth(-6, 1, X), rate = mix(TUNE.turn, TUNE.snap, high * (dir < 0 ? 1 : .35) * Math.abs(this.lean)) * smooth(1.5, 7, this.U) * Math.abs(this.lean); u.deg += rate * dt * 57.3; u.t += dt; u.g = Math.max(u.g, rate * this.U); u.U = Math.max(u.U, this.U); u.y = Math.max(u.y, F.y); u.X = mix(u.X, X, .05); if (u.t > 1.7) { this.closeTurn(); } }
      if (this.F.foam > .75 && this.s > TIP - .1 && this.s < CREST && this.F.y > 2.4) this.floatT += dt; else { if (this.floatT > .55) this.trick('Floater', .8 + this.floatT, {}); this.floatT = 0; }
    }
  }

  // ---- a surfer who knows what to do ---------------------------------------------------------------------
  // Picks a line from what the wave is offering a second or two ahead, then steers for it with the same controls
  // the player has.
  class Pilot {
    constructor(seed = 1) { this.r = S.rng(seed); this.plan = 'drop'; this.t = 0; this.inp = { steer: 0, pump: 0, stall: 0, pop: 0 }; this.skill = 1; this.turns = 0; }
    reset() { this.plan = 'drop'; this.t = 0; this.turns = 0; this.tubeWant = 2.5 + this.r() * 3; }
    go(p) { this.plan = p; this.t = 0; }
    // aim for a velocity (along the crest, up the face) in the wave frame
    aim(R, vx, vu, gain = 2.6) { const F = R.F, want = V.add(V.mul(F.Px, vx), V.mul(F.up, vu)); const dir = V.sub(want, F.w), k = R.bearing(dir); const along = V.dot(V.sub(want, R.v), R.f); this.along = along; return clamp(k * gain, -1, 1); }
    line(R, X, s, kx = .9, ku = 1.9) { const F = R.F, dx = X - R.X, du = (s - R.s) * F.lenS; const st = this.aim(R, clamp(dx * kx, -4, 4.5), clamp(du * ku, -7, 6)); return st; }
    think(R, dt) {
      const i = this.inp; this.t += dt; i.pump = i.stall = i.pop = 0; if (R.mode === 'air') { i.steer = this.spinDir && R.airT > .02 ? (Math.abs(R.spin) < this.spinTo ? this.spinDir : 0) : 0; i.pop = R.drop ? 0 : 1; return i; } if (R.mode !== 'ride') { i.steer = 0; return i; }
      const X = R.X, s = R.s, F = R.F, now = Wave.softAt(X + Wave.xCurl), ahead = Wave.override ? F.soft : Wave.softAt(X + Wave.xCurl + Wave.peel * 1.6 + 6), hollow = Math.max(now, ahead) < .3, t = this.t;
      let st = 0; const climb = V.dot(R.v, F.up);
      if (R.tubeT > 0 && this.plan !== 'tube' && this.plan !== 'exit') this.go('tube');
      const toX = (Xt, k = .7, lo = -3.5, hi = 3.6) => clamp((Xt - X) * k, lo, hi);
      switch (this.plan) {
        case 'drop': st = this.aim(R, toX(5.5, .5, -2.4, 2.6), -7); if (s < .262 || t > 1.5) this.go('bottom'); break;
        case 'bottom': st = this.aim(R, toX(5, .6, -2, 3), 7, 3.6); i.pump = s > .25 ? .6 : 0; if (s > .31 && climb > 2) { if (hollow && X < 9 && this.turns > 0) { this.turns = 0; this.go('setup'); } else { this.jump = this.r() < (X > 1 && X < 9 ? .24 : 0); this.go('top'); } } else if (t > 1.7) this.go('setup'); break;
        case 'top': st = this.aim(R, toX(this.jump ? 4 : 3.4, .6, -2.2, 1.6), 7, 3); i.pump = .7;
          if (this.jump) { if (F.y > 2.4 && climb > 2) { i.pop = 1; const k = this.k ??= this.r(); this.spinDir = k < .5 ? -1 : k < .62 ? 1 : 0; this.spinTo = k < .34 ? 5.7 : 2.8; } if (t > 1.5) { this.k = undefined; this.go('snap'); } }
          else if (F.y > (X < 2 ? 2.7 : 3.05) || (climb < .7 && t > .35)) this.go('snap'); break;
        case 'snap': st = -1; if (R.bearing(V.sub(V.add(V.mul(F.Px, toX(4.5, .5, -4, 1)), V.mul(F.up, -7)), F.w)) > -.25 || t > 1.2) { this.turns++; this.go('drop'); } break;
        case 'setup': { const Xt = hollow ? 1.2 : 4.5; st = this.line(R, Xt, .285); i.pump = X < Xt - 1.5 ? 1 : 0; i.stall = hollow && X > Xt + 1.5 ? .9 : 0; if (hollow && X < 2.6 && Math.abs(climb) < 2) this.go('tube'); if (t > (hollow ? 7 : 1.1)) this.go(hollow ? 'tube' : 'bottom'); if (!hollow && X < 6 && t > .4) this.go('bottom'); break; }
        case 'tube': { const want = this.tubeWant, out = R.tubeT > want || ahead > .22 || F.foam > .3; const Xt = out ? 7 : -4.2 - 1.2 * Math.sin(this.t * 1.1); st = this.line(R, Xt, out ? .295 : .272, out ? 1.2 : .8, 2.4); i.stall = !out && X > Xt + .9 ? clamp((X - Xt) * .35) : 0; i.pump = X < Xt - .4 ? clamp((Xt - X) * .5) : 0; if (out && R.tubeT === 0 && X > 1) { this.tubeWant = 2.5 + this.r() * 3.5; this.go('exit'); } if (!hollow && R.tubeT === 0) this.go('exit'); if (t > 12) this.go('exit'); break; }
        case 'exit': st = this.line(R, 6.5, .27, 1, 2); i.pump = 1; if (X > 3.5 || t > 2) this.go('bottom'); break;
      }
      if (R.airT === 0 && !this.jump) this.k = undefined;
      if (X > 12 && this.plan !== 'snap') i.stall = Math.max(i.stall, clamp((X - 12) * .2));
      i.steer = damp(i.steer, st, 14, dt); return i;
    }
  }

  Object.assign(S, { Ride, Pilot, surface, TUNE });
})(window.SURF);
