// camera.js - operators, not a tripod: each view has its own lens, weight and place to stand, and all of them
// know where the water is. The director cuts between them on its own.
'use strict';
(function (S) {
  const { V, M, Wave, clamp, mix, smooth, damp, Spring, noise1, fbm1 } = S;
  const D = Math.PI / 180;

  // Keep a lens out of the water: find the closest bit of surface and back away along its normal.
  const q = {};
  function dry(p, margin) {
    for (let i = 0; i < 5; i++) {
      const pr = Wave.probe(p[0], -p[2], p[1], .02, .97, 4); const gap = pr.inside ? -pr.d : pr.d; if (gap >= margin) break;
      Wave.sample(p[0], pr.s, q); p = V.mad(p, q.n, (margin - gap) * 1.02);
    }
    // the open sea outside the baked section still has chop on it
    if (p[1] < margin * .9 && Math.abs(p[2]) > 8) p = [p[0], margin * .9, p[2]];
    return p;
  }

  // Is there water between the lens and the surfer?
  function hidden(a, b) {
    for (let j = 1; j <= 9; j++) { const p = V.mix(a, b, .05 + .8 * j / 9), pr = Wave.probe(p[0], -p[2], p[1], .02, .97, 6); if (pr.inside && pr.d > .06) return true; }
    return false;
  }

  // Views. c: {R ride, bd board frame, t, head, cover}. Each returns where the camera wants to be.
  const VIEWS = {
    chase: {
      name: 'Chase', k: 2.6, ka: 4.2, dry: .5, make(c) {
        const { R } = c, p = c.body, w = c.under, air = R.mode === 'air' ? 1 : 0, side = V.norm([R.f[0], 0, R.f[2]]);
        // Behind the surfer is the best seat until the lip comes down between the two of you. On a hollow wave the
        // operator steps in under it first, sideways and then back, and films out of the barrel. On a crumbling one
        // the operator stays ahead of the foam and swings round to the side instead.
        const back = clamp(p[0] + 1.7, .8, 5.1), wide = Math.sqrt(34.8 - back * back), in1 = smooth(0, .55, w), in2 = smooth(.35, 1, w);
        const pos = [Math.max(p[0] - mix(back - side[2] * .8, 3.7, in2), -11.8), mix(Math.max(p[1] + 1.55, 1.7) + .3 * air, 1.55, in1), mix(p[2] - wide + side[2] * .5, -1.3, in1)];
        return { pos, at: V.mix([p[0] + mix(.8, 2.4, smooth(.8, 5.1, back)), p[1] * .8 + .75, p[2] + .25], [p[0] + 1.6, p[1] * .7 + .75, p[2] - .35], w), fov: mix(58, 73, w) + 7 * smooth(12, 18, R.speed) };
      },
    },
    lens: { name: 'In the pocket', k: 2.2, ka: 5, dry: .28, make(c) { const p = c.body; const s = Math.sin(c.t * .33) * .6; return { pos: [p[0] + 5.6 + s, .95 + p[1] * .22, Math.min(p[2] - 1.9, -1.5)], at: [p[0] - .7, p[1] * .92 + .25, p[2] + .05], fov: 44 }; } },
    water: { name: 'Water level', k: 1.7, ka: 5, dry: .22, make(c) { const p = c.body; return { pos: [p[0] + 2.4 + Math.sin(c.t * .4), .55, p[2] - 4.2], at: [p[0] - .3, p[1] + .35, p[2]], fov: 62 }; } },
    channel: { name: 'Telephoto', k: .8, ka: 2.8, dry: .8, shake: .35, make(c) { const p = c.body; return { pos: [44, 3.1, -25], at: [p[0] * .85 - .4, mix(p[1], 1.9, .55), p[2]], fov: 12.5 }; } },
    drone: { name: 'Drone', k: .9, ka: 2.2, dry: 2, shake: .25, make(c) { const p = c.body, a = 4.55 + .62 * Math.sin(c.t * .085 - .55); return { pos: [p[0] * .7 + Math.cos(a) * 12.5 - 1, 8.6 + Math.sin(c.t * .13) * 1.6, p[2] * .5 + Math.sin(a) * 13 - 2], at: [p[0] * .9 + .6, 1.5, p[2] * .7 - .4], fov: 46 }; } },
    nose: { name: 'Board mount', k: 60, ka: 60, dry: .1, fixed: true, make(c) { const { bd } = c, eye = V.add(bd.p, V.add(V.mul(bd.z, 1.02), V.add(V.mul(bd.y, .44), V.mul(bd.x, -.16)))); const at = V.mix(V.add(bd.p, V.mul(bd.y, .78)), c.head, .42); return { pos: eye, at, fov: 98, up: V.norm(V.mix(bd.y, [0, 1, 0], .72)) }; } },
    pov: { name: 'Surfer\'s eyes', k: 60, ka: 60, dry: .1, fixed: true, make(c) { const f = c.headZ, eye = V.add(c.head, V.add(V.mul(f, .17), V.mul(c.headY, .10))); return { pos: eye, at: V.mad(eye, V.norm(V.add(f, [0, -.10, 0])), 6), fov: 92, up: V.norm(V.mix(c.headY, [0, 1, 0], .55)) }; } },
    back: { name: 'Over the shoulder', k: 1.6, ka: 3, dry: 1.5, shake: .3, make(c) { const p = c.body; return { pos: [p[0] + 9.5, 9.6, 10.5], at: [p[0] - 1.2, 1.6, p[2] - 1.5], fov: 46 }; } },
    empty: { name: 'Line-up', k: .6, ka: .8, dry: 1, make(c) { const a = Math.sin(c.t * .05) * .5; return { pos: [17 + a * 5, 2.6, -13.5], at: [-2.5, 2.2, 0], fov: 50 }; } },
  };
  const ORDER = ['chase', 'lens', 'water', 'channel', 'drone', 'nose', 'pov', 'auto'];

  const Cam = {
    VIEWS, ORDER, mode: 'chase', view: 'chase', pos: [0, 3, -10], at: [0, 1, 0], fov: 55, up: [0, 1, 0], shake: 0, tubeB: 0, under: 0, lost: 0, stay: 0, since: 0, next: 0, last: '', orbit: [0, 0], drag: false, out: null, zoom: 1,
    label() { return this.mode === 'auto' ? 'Cinematic' : VIEWS[this.mode].name; },
    cycle() { this.mode = ORDER[(ORDER.indexOf(this.mode) + 1) % ORDER.length]; if (this.mode !== 'auto') this.cut(this.mode); else this.next = 0; return this.label(); },
    set(m) { this.mode = m; if (m === 'auto') this.next = 0; else this.cut(m); },
    cut(v) { this.view = v; this.since = 0; this.fresh = true; },
    bump(a) { this.shake = Math.min(1.4, this.shake + a); },

    // choose the next shot from what is happening in the water
    direct(c) {
      const { R } = c, inTube = c.tubeB > .45 || R.cover > .4; if (this.since < this.next && !(inTube && !this.wasTube && this.since > 1.2) && !(R.mode === 'air' && this.view === 'nose')) { this.wasTube = inTube; return; }
      this.wasTube = inTube; const pool = R.mode === 'paddle' ? ['channel', 'drone', 'water'] : inTube ? ['lens', 'chase', 'lens', 'nose', 'pov'] : R.mode === 'air' ? ['water', 'channel'] : ['channel', 'water', 'chase', 'drone', 'lens', 'channel', 'chase', 'nose'];
      let v; for (let i = 0; i < 8; i++) { v = pool[Math.floor(Math.random() * pool.length)]; if (v !== this.last) break; } this.last = v; this.cut(v); this.next = inTube ? 3.2 + Math.random() * 1.8 : 4.2 + Math.random() * 3.2;
    },

    update(c, dt, real) {
      this.since += real; c.t = (this.t = (this.t || 0) + real); this.tubeB = damp(this.tubeB, smooth(.6, -2.4, c.R.X) * smooth(.62, .3, c.soft) * (c.R.mode === 'ride' || c.R.mode === 'air' ? 1 : 0), 2.2, dt); c.tubeB = this.tubeB;
      { // see the hollow section coming a second ahead, and stay under the lip until it is really over
        const { R } = c, on = R.mode === 'ride' || R.mode === 'air' ? 1 : 0, next = R.X + clamp(R.v?.[0] || 0, -6, 6) * .45, soft = Math.min(c.soft, Wave.override?.soft ?? Wave.softAt(Wave.xCurl - 3 + Wave.peel * 1.1));
        this.stay = Math.max(0, this.stay - real); const goal = this.stay > 0 ? this.under : on * smooth(.62, .3, soft) * smooth(5.2, 1.6, next); c.moving = Math.min(1, Math.abs(goal - this.under) * 2); c.under = this.under = damp(this.under, goal, 3, dt); }
      if (this.mode === 'auto') this.direct(c);
      const w = VIEWS[this.view]; let g = w.make(c);
      // the lip can still land in between; then do what an editor would and cut to a seat with a view, lens dripping
      if (this.view === 'chase' && c.R.X < 6 && (c.R.mode === 'ride' || c.R.mode === 'air')) {
        this.lost = this.out && !this.fresh && hidden(this.out.pos, c.body) ? this.lost + real : 0;
        if (this.lost > .1) for (const u of c.soft > .45 ? [0, 1] : [1, 0]) { const g2 = w.make({ ...c, under: u }); if (hidden(dry(g2.pos, w.dry), c.body)) continue; g = g2; c.under = this.under = u; this.fresh = true; this.lost = 0; this.stay = 1.4; S.Post.wet = Math.max(S.Post.wet, .6); break; }
      } else this.lost = 0;
      let { pos, at } = g; if (!w.fixed && this.view !== 'empty') at = V.mix(at, c.body, .85 * smooth(1.25, .6, c.aspect)); // keep the surfer centred on a tall screen
      if (!w.fixed) { // drag to look around, let go to return
        if (!this.drag) this.orbit = [damp(this.orbit[0], 0, 1.4, real), damp(this.orbit[1], 0, 1.4, real)];
        if (Math.abs(this.orbit[0]) + Math.abs(this.orbit[1]) > 1e-3) { const o = V.sub(pos, at), y = V.rot(o, [0, 1, 0], this.orbit[0]), r = V.norm(V.cross([0, 1, 0], y)); pos = V.add(at, V.rot(y, r, clamp(this.orbit[1], -.9, .9))); }
        pos = dry(pos, w.dry);
      }
      if (this.fresh) { this.pos = pos; this.at = at; this.fov = g.fov; this.up = g.up || [0, 1, 0]; this.fresh = false; }
      else { this.pos = S.dampV(this.pos, pos, w.k + (this.view === 'chase' ? 3 * c.moving : 0), dt); this.at = S.dampV(this.at, at, w.ka, dt); this.fov = damp(this.fov, g.fov, 2.5, dt); this.up = V.norm(S.dampV(this.up, g.up || [0, 1, 0], w.fixed ? 9 : 3, dt)); }
      let P = w.fixed ? this.pos : dry(this.pos, w.dry * .8), A = this.at;
      // breathing hands, plus real knocks
      this.shake = this.calm ? 0 : damp(this.shake, 0, 2.6, dt); const t = this.t, h = this.calm ? 0 : (w.shake ?? 1) * (w.fixed ? .25 : 1), // reduced motion: a steady camera
        d = V.dist(P, A), hand = .0032 * h * d, k = this.shake * .05 * Math.min(d, 6);
      A = V.add(A, [fbm1(t * .9 + 3) * hand * 4 + noise1(t * 21) * k, fbm1(t * .8 + 50) * hand * 4 + noise1(t * 24 + 9) * k, fbm1(t * .85 + 90) * hand * 4 + noise1(t * 19 + 70) * k]);
      const roll = fbm1(t * .5 + 200) * .012 * h + noise1(t * 17 + 33) * this.shake * .02; const fwd = V.norm(V.sub(A, P)), up = V.rot(this.up, fwd, roll);
      // a tall window sees less sideways, so open the lens
      const asp = c.aspect, fv = this.fov * D * this.zoom, fov = asp < 1.5 && !w.fixed ? 2 * Math.atan(Math.tan(fv / 2) * Math.min(1.75, Math.pow(1.5 / asp, .72))) : fv;
      return this.out = { pos: P, view: M.look(P, A, up), fov: Math.min(fov, 2.1), at: A };
    },
  };
  Object.assign(S, { Cam, dry });
})(window.SURF);
