// surfer.js - poses the skeleton with inverse kinematics on top of the board, then draws rider, board and leash.
'use strict';
(function (S) {
  const GL = S.GL, { V, M, clamp, mix, smooth, damp, Spring, Body, Board, noise1 } = S;
  const { J, B, BI } = Body;
  const D = Math.PI / 180;

  // frame with Y opposite to the limb direction and Z toward `fwd`
  const frame = (p, d, fwd) => { const y = V.mul(V.norm(d), -1), z = V.ortho(fwd, y), x = V.cross(y, z); return M.basis(x, y, z, p); };
  const L = (a, b) => V.dist(J[a], J[b]);
  const LEN = { thigh: L('hipL', 'kneeL'), shin: L('kneeL', 'ankleL'), uarm: L('shoulderL', 'elbowL'), farm: L('elbowL', 'wristL') };
  const FWD = [0, 0, 1], up3 = [0, 1, 0];
  const bindOf = {};
  { const t = (n, m) => { bindOf[n] = M.invRigid(m); }, id = (p) => M.basis([1, 0, 0], [0, 1, 0], [0, 0, 1], p);
    for (const n of ['pelvis', 'spine', 'chest', 'neck', 'head']) t(n, id(J[n]));
    for (const s of ['L', 'R']) {
      t('thigh' + s, frame(J['hip' + s], V.sub(J['knee' + s], J['hip' + s]), FWD)); t('shin' + s, frame(J['knee' + s], V.sub(J['ankle' + s], J['knee' + s]), FWD)); t('foot' + s, id(J['ankle' + s]));
      t('uarm' + s, frame(J['shoulder' + s], V.sub(J['elbow' + s], J['shoulder' + s]), FWD)); t('farm' + s, frame(J['elbow' + s], V.sub(J['wrist' + s], J['elbow' + s]), FWD)); t('hand' + s, frame(J['wrist' + s], V.sub(J['finger' + s], J['wrist' + s]), FWD));
      const half = (a, b, c) => frame(J[b], V.add(V.norm(V.sub(J[b], J[a])), V.norm(V.sub(J[c], J[b]))), FWD);
      t('knee' + s, half('hip' + s, 'knee' + s, 'ankle' + s)); t('elbow' + s, half('shoulder' + s, 'elbow' + s, 'wrist' + s)); t('shld' + s, id(J['shoulder' + s])); t('hip' + s, id(J['hip' + s]));
    } }

  // rotation part of the inverse bind, to compare a limb's motion with its parent's
  const RB = {}; for (const n in bindOf) { RB[n] = bindOf[n].slice(); RB[n][12] = RB[n][13] = RB[n][14] = 0; }

  // two-bone IK: returns the middle joint and the reached end
  function ik(a, t, l1, l2, pole) {
    let d = V.sub(t, a), l = V.len(d); const mx = (l1 + l2) * .9985, mn = Math.abs(l1 - l2) * 1.05 + .02; const e = l > mx ? V.mad(a, d, mx / l) : l < mn ? V.mad(a, l < 1e-5 ? [0, -1, 0] : d, mn / (l || 1)) : t; d = V.sub(e, a); l = V.len(d); d = V.mul(d, 1 / l);
    const c = clamp((l1 * l1 + l * l - l2 * l2) / (2 * l1 * l), -1, 1), s = Math.sqrt(1 - c * c), p = V.ortho(pole, d); return { m: V.add(V.mad(a, d, l1 * c), V.mul(p, l1 * s)), e, p };
  }

  // orientation half way between two frames, pivoting at p
  const half2 = (a, b, p) => { const c = (i) => [a[i] + b[i], a[i + 1] + b[i + 1], a[i + 2] + b[i + 2]], y = V.norm(c(4)), z = V.ortho(c(8), y); return M.basis(V.cross(y, z), y, z, p); };
  const REST = {
    crouch: .60, lean: 0, fwd: .02, openP: 34, openC: 30, bend: 33, side: 0, head: [0, 0, 1], sway: 1,
    hf: [.15, -.17, .40], hb: [.10, -.08, -.42],      // hands relative to each shoulder: [toe side, up, toward nose]
    hipX: .02, stance: 1, knee: .5,
  };
  // named poses are deltas from REST, blended by weight
  const POSE = {
    pumpUp: { crouch: -.22, bend: -8, hf: [.05, .16, .02], hb: [.02, .16, .02] },
    pumpDn: { crouch: .24, bend: 8, hf: [.02, -.10, -.03], hb: [.05, -.08, .0] },
    carveToe: { crouch: .26, bend: 13, openC: 14, hf: [.10, -.16, -.02], hb: [.10, .10, -.04], openP: 6 },            // bottom turn into the wall (frontside)
    carveHeel: { crouch: .20, bend: 4, openC: -34, openP: -14, hf: [-.24, .12, -.10], hb: [.02, .02, .14] },           // cutback, chest swings back
    snap: { crouch: .10, bend: 14, openC: 26, openP: 16, hf: [.02, -.22, .02], hb: [-.10, .30, .16] },
    tube: { crouch: .46, bend: 24, openC: 16, openP: 14, hf: [-.02, -.14, .10], hb: [.22, .06, -.02], hipX: .05 },
    stall: { crouch: .10, bend: -4, fwd: -.10, hf: [.02, .10, -.08], hb: [.34, -.18, -.06] },
    air: { crouch: .44, bend: 26, openC: -4, hf: [.02, .26, -.04], hb: [.12, -.40, .22] },
    trim: { crouch: -.16, fwd: .05, bend: 2, hf: [-.02, .02, .02], hb: [-.04, -.06, .02] },
    stoked: { crouch: -.36, bend: -22, openC: 10, hf: [-.06, .54, -.18], hb: [.02, .50, .30] },
  };

  class Rider {
    constructor() {
      this.k = {}; for (const n in POSE) this.k[n] = new Spring(0, 1.5, .85);
      this.s = { crouch: new Spring(REST.crouch, 2.3, .72), lean: new Spring(0, 2.2, .8), hf: new Spring(REST.hf, 1.7, .55), hb: new Spring(REST.hb, 1.5, .5), openC: new Spring(REST.openC, 1.8, .7), openP: new Spring(REST.openP, 1.6, .8), bend: new Spring(REST.bend, 1.8, .75), up: new Spring([0, 1, 0], 2.4, .8), look: new Spring([1, 0, 0], 2.2, .9), hip: new Spring([0, 0, 0], 2.6, .6) };
      this.w = {}; this.mats = new Float32Array(B.length * 16); this.t = 0; this.prone = 0; this.bones = {};
    }
    // bd: {p,x,y,z} board frame (x left, y deck, z nose); st: {w:{pose:weight}, up: apparent up, look: dir, dt, bump}
    solve(bd, st) {
      const dt = Math.min(st.dt, .05); this.t += dt; const t = this.t, tw = {}; let q = JSON.parse(JSON.stringify(REST));
      for (const n in POSE) { const w = this.k[n].step(st.w[n] || 0, dt); if (Math.abs(w) < .001) continue; const d = POSE[n]; for (const k in d) if (Array.isArray(d[k])) q[k] = q[k].map((v, i) => v + d[k][i] * w); else q[k] += d[k] * w; }
      const s = this.s, n1 = (f, o) => noise1(t * f + o) * q.sway;
      const crouch = clamp(s.crouch.step(clamp(q.crouch + (st.press || 0), 0, 1), dt) + n1(.9, 3) * .025, -.05, 1.05), lean = s.lean.step(clamp(q.lean + (st.lean || 0), -.7, .7), dt), openC = s.openC.step(q.openC, dt) + n1(.6, 9) * 3, openP = s.openP.step(q.openP, dt), bend = s.bend.step(q.bend, dt) + n1(.7, 21) * 2;
      const hf = s.hf.step(q.hf, dt).map((v, i) => v + n1(1.1 + i * .2, 40 + i * 7) * .035), hb = s.hb.step(q.hb, dt).map((v, i) => v + n1(1.0 + i * .23, 70 + i * 7) * .045);
      const { x: X, y: Y, z: Z } = bd, W = (l) => V.add(bd.p, V.add(V.add(V.mul(X, l[0]), V.mul(Y, l[1])), V.mul(Z, l[2])));
      const deck = (z) => { const u = (z - Board.tail) / Board.L; return Board.rocker(u) + Board.thick(u); };
      const toe = V.mul(X, -1);                                     // regular stance: chest toward the right rail
      const zf = .235, zb = -.485, aF = W([.062, deck(zf) + .084, zf]), aB = W([.058, deck(zb) + .084, zb]);
      const upT = s.up.step(V.norm(st.up || Y), dt), U0 = V.norm(V.mix(Y, V.norm(upT), .72)), U = V.norm(V.add(U0, V.mul(toe, Math.sin(lean) * .8)));
      const nose = V.ortho(Z, U), side = V.ortho(toe, U);
      const hipH = mix(.835, .435, crouch), mid = V.mix(aB, aF, .43 + q.fwd), bump = s.hip.step(st.bump || [0, 0, 0], dt);
      let pel = V.add(V.add(V.mad(mid, U, hipH), V.mul(side, -q.hipX - .10 * crouch)), bump);
      const rotY = (deg) => { const a = deg * D; return V.norm(V.add(V.mul(side, Math.cos(a)), V.mul(nose, Math.sin(a)))); };
      // pelvis, spine and chest each take part of the twist and the bend
      const mk = (p, yaw, b) => { const f0 = rotY(yaw), l = V.cross(U, f0), a = b * D, up = V.norm(V.add(V.mul(U, Math.cos(a)), V.mul(V.norm(V.add(V.mul(f0, .85), V.mul(nose, .35))), Math.sin(a)))); const f = V.ortho(f0, up); return { x: V.cross(up, f), y: up, z: f, p }; };
      const F = {}, mat = {}; F.pelvis = mk(pel, openP, bend * .30 + 6); const ptAt = (fr, j, jp) => { const d = V.sub(J[j], J[jp]); return V.add(fr.p, V.add(V.add(V.mul(fr.x, d[0]), V.mul(fr.y, d[1])), V.mul(fr.z, d[2]))); };
      F.spine = mk(ptAt(F.pelvis, 'spine', 'pelvis'), openP + openC * .45, bend * .85 + 8); F.chest = mk(ptAt(F.spine, 'chest', 'spine'), openP + openC, bend * 1.25 + 8);
      const look = V.norm(s.look.step(V.norm(st.look || Z), dt)); const neckP = ptAt(F.chest, 'neck', 'chest');
      { // head turns toward where the rider is going, within reason
        const c = F.chest; let f = V.norm(V.mix(look, c.z, .18)); const up = V.norm(V.mix(V.mix(c.y, U, .5), up3, .45)); const lx = clamp(V.dot(f, c.x), -.94, .94), ly = clamp(V.dot(f, c.y), -.45, .75), lz = Math.max(V.dot(f, c.z), .12); f = V.norm(V.add(V.add(V.mul(c.x, lx), V.mul(c.y, ly)), V.mul(c.z, lz)));
        const fr = (p, f2, u2) => { const z = V.norm(f2), x = V.norm(V.cross(u2, z)); return { x, y: V.cross(z, x), z, p }; };
        F.neck = fr(neckP, V.mix(c.z, f, .5), V.mix(c.y, up, .6)); F.head = fr(ptAt(F.neck, 'head', 'neck'), f, up); }
      for (const n of ['pelvis', 'spine', 'chest', 'neck', 'head']) mat[n] = M.basis(F[n].x, F[n].y, F[n].z, F[n].p);
      const leg = (sd, ank, toeDir, pole) => {
        const h = ptAt(F.pelvis, 'hip' + sd, 'pelvis'), r = ik(h, ank, LEN.thigh, LEN.shin, pole), k = r.m, kf = r.p; mat['thigh' + sd] = frame(h, V.sub(k, h), kf); mat['shin' + sd] = frame(k, V.sub(r.e, k), kf); mat['knee' + sd] = frame(k, V.add(V.norm(V.sub(k, h)), V.norm(V.sub(r.e, k))), kf);
        const td = V.ortho(toeDir, Y); mat['foot' + sd] = M.basis(V.cross(Y, td), Y, td, r.e); mat['hip' + sd] = half2(mat.pelvis, M.mul(mat['thigh' + sd], RB['thigh' + sd]), h); return k; };
      const td = (deg) => V.add(V.mul(toe, Math.cos(deg * D)), V.mul(Z, Math.sin(deg * D)));
      this.kneeL = leg('L', aF, td(34), V.add(V.add(V.mul(toe, .85), V.mul(Z, .55)), V.mul(Y, .15))); this.kneeR = leg('R', aB, td(4), V.add(V.add(V.mul(toe, .8), V.mul(Z, .62 * q.knee * 2)), V.mul(Y, .1)));
      const arm = (sd, off, target, pole, back) => {
        const sh0 = ptAt(F.chest, 'shoulder' + sd, 'chest'), g = target || V.add(V.add(V.mad(sh0, side, off[0]), V.mul(V.mix(U, up3, .4), off[1])), V.mul(nose, off[2])), sh = V.mad(sh0, V.norm(V.sub(g, sh0)), .018), r = ik(sh, g, LEN.uarm, LEN.farm, pole), e = r.m, fx = V.mul(r.p, -1), d1 = V.sub(e, sh), d2 = V.sub(r.e, e);
        mat['uarm' + sd] = frame(sh, d1, fx); mat['elbow' + sd] = frame(e, V.add(V.norm(d1), V.norm(d2)), fx);
        const dh = V.norm(V.add(V.norm(d2), V.mul(back, .16))), yH = V.mul(dh, -1), xH = V.ortho(back, dh), zH = V.cross(xH, yH), sg = sd === 'L' ? 1 : -1; const zt = V.mul(zH, sg);
        mat['farm' + sd] = frame(e, d2, V.add(fx, V.mul(zt, .9))); mat['hand' + sd] = frame(r.e, dh, zt); mat['shld' + sd] = half2(mat.chest, M.mul(mat['uarm' + sd], RB['uarm' + sd]), sh); this['hand' + sd] = r.e; };
      const dn = V.mul(U, -1);
      arm('L', hf, st.handL, V.add(V.add(V.mul(dn, .9), V.mul(side, .35)), V.mul(nose, -.35)), V.norm(V.add(U, V.mul(side, -.25)))); arm('R', hb, st.handR, V.add(V.add(V.mul(dn, .75), V.mul(side, -.45)), V.mul(nose, -.45)), V.norm(V.add(U, V.mul(nose, -.2))));
      this.finish(mat); this.F = F; this.pelvis = pel; this.headP = F.head.p; this.ankleB = aB; return this.mats;
    }
    // paddling / pop-up / wipe-out share this lower level: given joint targets in world space
    solveFree(fr, o) {
      const F = {}, mat = {}; const { p, x, y, z } = fr; const tw = o.twist || 0, ben = o.bend || 0;
      const rx = (f, a) => { const c = Math.cos(a), s = Math.sin(a); return { x: f.x, y: V.add(V.mul(f.y, c), V.mul(f.z, s)), z: V.sub(V.mul(f.z, c), V.mul(f.y, s)), p: f.p }; }, ry = (f, a) => { const c = Math.cos(a), s = Math.sin(a); return { x: V.sub(V.mul(f.x, c), V.mul(f.z, s)), y: f.y, z: V.add(V.mul(f.z, c), V.mul(f.x, s)), p: f.p }; };
      const ptAt = (f, j, jp) => { const d = V.sub(J[j], J[jp]); return V.add(f.p, V.add(V.add(V.mul(f.x, d[0]), V.mul(f.y, d[1])), V.mul(f.z, d[2]))); };
      F.pelvis = { x, y, z, p }; F.spine = ry(rx({ ...F.pelvis, p: ptAt(F.pelvis, 'spine', 'pelvis') }, ben * .5), tw * .5); F.chest = ry(rx({ ...F.spine, p: ptAt(F.spine, 'chest', 'spine') }, ben * .5), tw * .5); F.neck = rx({ ...F.chest, p: ptAt(F.chest, 'neck', 'chest') }, (o.head || 0) * .5); F.head = ry(rx({ ...F.neck, p: ptAt(F.neck, 'head', 'neck') }, (o.head || 0) * .5), o.headY || 0);
      for (const n of ['pelvis', 'spine', 'chest', 'neck', 'head']) mat[n] = M.basis(F[n].x, F[n].y, F[n].z, F[n].p);
      for (const sd of ['L', 'R']) {
        const h = ptAt(F.pelvis, 'hip' + sd, 'pelvis'), r = ik(h, o['foot' + sd], LEN.thigh, LEN.shin, o['kneeP' + sd] || F.pelvis.z), k = r.m, kf = r.p; mat['thigh' + sd] = frame(h, V.sub(k, h), kf); mat['shin' + sd] = frame(k, V.sub(r.e, k), kf); mat['knee' + sd] = frame(k, V.add(V.norm(V.sub(k, h)), V.norm(V.sub(r.e, k))), kf); mat['hip' + sd] = half2(mat.pelvis, M.mul(mat['thigh' + sd], RB['thigh' + sd]), h);
        const sy = V.norm(V.sub(k, r.e)), ft = o['toe' + sd] || V.norm(V.add(V.mul(kf, .5), V.mul(sy, -.9))), tz = V.norm(ft), uy = V.ortho(V.add(sy, V.mul(kf, .6)), tz); mat['foot' + sd] = M.basis(V.cross(uy, tz), uy, tz, r.e);
        const sh = ptAt(F.chest, 'shoulder' + sd, 'chest'), a = ik(sh, o['hand' + sd], LEN.uarm, LEN.farm, o['elbowP' + sd] || V.mul(F.chest.z, -1)), e = a.m, fx = V.mul(a.p, -1), d1 = V.sub(e, sh), d2 = V.sub(a.e, e); mat['uarm' + sd] = frame(sh, d1, fx); mat['elbow' + sd] = frame(e, V.add(V.norm(d1), V.norm(d2)), fx);
        const back = o['palm' + sd] || F.chest.z, dh = V.norm(V.add(V.norm(d2), V.mul(back, .1))), zt = V.mul(V.cross(V.ortho(back, dh), V.mul(dh, -1)), sd === 'L' ? 1 : -1); mat['farm' + sd] = frame(e, d2, V.add(fx, V.mul(zt, .9))); mat['hand' + sd] = frame(a.e, dh, zt); mat['shld' + sd] = half2(mat.chest, M.mul(mat['uarm' + sd], RB['uarm' + sd]), sh); this['hand' + sd] = a.e;
      }
      this.finish(mat); this.F = F; this.pelvis = p; this.headP = F.head.p; this.ankleB = o.footR; return this.mats;
    }
    finish(mat) { for (const n of B) this.mats.set(M.mul(mat[n], bindOf[n]), BI[n] * 16); this.bones = mat; }
    // blend current matrices toward another set (used for the pop-up and for falling off)
    static blend(a, b, t, out) { for (let i = 0; i < a.length; i++) out[i] = a[i] + (b[i] - a[i]) * t; return out; }
  }

  // ---- leash: verlet rope from the back ankle to the tail ------------------------------------------------
  class Leash {
    constructor(n = 14, len = 1.75) { this.n = n; this.seg = len / (n - 1); this.p = Array.from({ length: n }, () => [0, 0, 0]); this.q = this.p.map((v) => v.slice()); this.fresh = true; }
    step(a, b, dt, drag) {
      const { n, p, q, seg } = this; if (this.fresh) { for (let i = 0; i < n; i++) { p[i] = V.mix(a, b, i / (n - 1)); q[i] = p[i].slice(); } this.fresh = false; }
      const k = Math.pow(.02, dt); for (let i = 1; i < n - 1; i++) for (let c = 0; c < 3; c++) { const v = (p[i][c] - q[i][c]) * k; q[i][c] = p[i][c]; p[i][c] += v + (c === 1 ? -6 : 0) * dt * dt + drag[c] * dt * dt; }
      for (let it = 0; it < 10; it++) { p[0] = a.slice(); p[n - 1] = b.slice(); for (let i = 0; i < n - 1; i++) { const d = V.sub(p[i + 1], p[i]), l = V.len(d) || 1e-6; if (l < seg) continue; const f = (l - seg) / l * .5; for (let c = 0; c < 3; c++) { p[i][c] += d[c] * f; p[i + 1][c] -= d[c] * f; } } } p[0] = a.slice(); p[n - 1] = b.slice();
    }
  }

  // ---- drawing -------------------------------------------------------------------------------------------
  const LIT = () => S.Sky.ENVMAP + S.Sky.shGLSL + /* glsl */`
    uniform vec3 uCam,uSun,uSunCol,uSunK,uTeal; uniform sampler2D uEnv; uniform sampler2DShadow uShadow; uniform mat4 uShadowM; uniform float uSkyK,uOpen,uGlow,uNight; layout(location=0) out vec4 oC;
    float shadowAt(vec3 p,vec3 n){ vec4 q=uShadowM*vec4(p+n*.012,1.); q.xyz=q.xyz*.5+.5; if(any(lessThan(q.xyz,vec3(.0)))||any(greaterThan(q.xyz,vec3(1.)))) return 1.; float s=0.; for(int i=0;i<9;i++){ vec2 o=vec2(float(i%3)-1.,float(i/3)-1.)*1.3/1024.; s+=texture(uShadow,vec3(q.xy+o,q.z-.0012)); } return s/9.; }
    // rough dielectric with sky reflection; sss warms the terminator for skin
    vec3 lit(vec3 P,vec3 N,vec3 alb,float ro,float f0,vec3 sss,float ao,float coat){
      vec3 V=normalize(uCam-P); if(dot(N,V)<0.) N=normalize(N-V*dot(N,V)*1.02); float sh=shadowAt(P,N), nl=dot(N,uSun), NV=max(dot(N,V),.02); vec3 sun=uSunCol*uSunK;
      vec3 wrap=clamp((vec3(nl)+sss)/(1.+sss),0.,1.); vec3 E=sun*wrap*mix(sh,1.,.12*sss.r)/3.14159; vec3 amb=ambient(N)*mix(.35,1.,uOpen)*ao; amb+=uTeal*(.55+.45*clamp(-N.y*.6+N.z*.7,-1.,1.))*ao; vec3 c=alb*(E+amb)*(1.+1.2*uNight);
      vec3 H=normalize(V+uSun); float NH=max(dot(N,H),0.), a=ro*ro, a2=a*a, d=NH*NH*(a2-1.)+1., D=a2/(3.14159*d*d), F=f0+(1.-f0)*pow(1.-max(dot(V,H),0.),5.), G=.25/max(mix(max(nl,0.)*NV,1.,a*.5),.03); c+=sun*sh*min(D*F*G,30.)*max(nl,0.);
      vec3 R=reflect(-V,N); float lod=clamp(ro*9.5,0.,9.), Fe=f0+(max(1.-ro,f0)-f0)*pow(1.-NV,5.); vec3 sky=textureLod(uEnv,envUV(normalize(vec3(R.x,max(R.y,.01),R.z))),lod).rgb*uSkyK; sky=mix(sky,uTeal*2.2+sky*.08,smoothstep(.05,-.25,R.y)); c+=sky*Fe*mix(.3,1.,uOpen)*ao;
      if(coat>0.){ float Fc=.04+.96*pow(1.-NV,5.); vec3 s2=textureLod(uEnv,envUV(normalize(vec3(R.x,max(R.y,.01),R.z))),1.5).rgb*uSkyK; s2=mix(s2,uTeal*2.2,smoothstep(.05,-.25,R.y)); c=mix(c,s2*mix(.3,1.,uOpen),Fc*coat); float d2=NH*NH*(.0004-1.)+1.; c+=sun*sh*coat*min(.0004/(3.14159*d2*d2)*Fc*.25/max(.05,NV),120.)*step(0.,nl); }
      return c; }
    float n2(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); vec4 h=fract(sin(vec4(dot(i,vec2(127.1,311.7)),dot(i+vec2(1.,0.),vec2(127.1,311.7)),dot(i+vec2(0.,1.),vec2(127.1,311.7)),dot(i+1.,vec2(127.1,311.7))))*43758.5453); return mix(mix(h.x,h.y,f.x),mix(h.z,h.w,f.x),f.y); }
    float fb(vec2 p){ return n2(p)*.5+n2(p*2.1+3.)*.3+n2(p*4.3+7.)*.2; }
  `;
  const Surfer = { rider: new Rider(), leash: new Leash(), visible: true, boardM: M.ident(), sunK: [1, 1, 1], teal: [.02, .06, .07], open: 1, colors: {} };
  let gl, pBody, pBoard, pLeash, mBody, mBoard, mLeash, leashBuf, pDepthB, pDepthR;
  Surfer.LIT = LIT;

  Surfer.init = function () {
    gl = GL.gl; const NB = B.length;
    const SK = /* glsl */`layout(location=0) in vec3 aP; layout(location=1) in vec3 aN; layout(location=2) in float aM; layout(location=3) in uvec4 aI; layout(location=4) in vec4 aW; uniform mat4 uB[${NB}]; uniform mat4 uVP;`;
    pBody = GL.program('rider', SK + /* glsl */`out vec3 vP,vN,vB; flat out float vM; void main(){ mat4 m=uB[aI.x]*aW.x+uB[aI.y]*aW.y+uB[aI.z]*aW.z+uB[aI.w]*aW.w; vec4 p=m*vec4(aP,1.); vP=p.xyz/p.w; vN=mat3(m)*aN; vB=aP; vM=aM; gl_Position=uVP*vec4(vP,1.); }`,
      LIT() + /* glsl */`in vec3 vP,vN,vB; flat in float vM;
      vec3 bump(vec3 N,float h,float k){ vec3 dx=dFdx(vP),dy=dFdy(vP); float hx=dFdx(h),hy=dFdy(h); vec3 r1=cross(dy,N),r2=cross(N,dx); float det=dot(dx,r1); vec3 g=(r1*hx+r2*hy)*sign(det); return normalize(abs(det)*N-g*k); }
      void main(){ vec3 N=normalize(vN),q=vB; vec3 alb; float ro=.42,f0=.035,ao=1.,coat=0.; vec3 sss=vec3(0.); int m=int(vM+.5); float ax=abs(q.x);
        if(m==0){ // skin: tanned, wet, a little uneven
          float t=fb(q.xy*vec2(26.,30.)+q.z*20.); alb=mix(vec3(.47,.235,.135),vec3(.56,.30,.185),t); float hd=step(1.5,q.y);
          float lip=hd*smoothstep(.0145,.008,length((q-vec3(0.,1.6035,.092))*vec3(.42,1.15,.3))); alb=mix(alb,vec3(.46,.15,.12),lip*.75); float br=hd*smoothstep(.0075,.0035,abs(q.y-1.6925+ax*ax*4.2-ax*.10))*smoothstep(.052,.044,ax)*smoothstep(.010,.016,ax)*step(.06,q.z); alb=mix(alb,vec3(.10,.06,.035),br*.85);
          float stub=hd*smoothstep(1.632,1.605,q.y)*smoothstep(-.01,.04,q.z); alb*=1.-.22*stub; float cheek=hd*smoothstep(.04,.0,length(vec2(ax-.04,q.y-1.645)))*step(.03,q.z); alb+=vec3(.05,-.005,-.005)*cheek; float ez=hd*smoothstep(.020,.010,length(vec2((ax-.031)*.9,(q.y-1.667)*1.4)))*step(.06,q.z); alb*=1.-.35*ez;
          ro=.40; sss=vec3(.26,.10,.05); f0=.032; N=bump(N,t,.0007); }
        else if(m==1){ // rash guard
          float body=step(ax,.185); vec3 red=vec3(.86,.105,.040),cream=vec3(.84,.78,.66),navy=vec3(.012,.022,.050); alb=red;
          float al=(ax-.178)*.7071+(1.428-q.y)*.7071; float sl=smoothstep(.0,.004,al-.075)*step(.16,ax); float band=sl*(step(abs(al-.115),.016)+step(abs(al-.155),.008)); float side=smoothstep(.0,.003,ax-.104-.016*sin((q.y-1.)*9.))*(1.-smoothstep(1.272,1.275,q.y+.25*(ax-.1)))*step(ax,.19);
          alb=mix(alb,cream,clamp(band,0.,1.)); alb=mix(alb,navy,side); float yoke=smoothstep(.0,.0025,q.y-1.402-.05*abs(q.x)*2.)*step(q.y,1.418-.0+.05*abs(q.x)*2.)*step(ax,.21); alb=mix(alb,cream,yoke);
          // small wave crest on the chest and a big one on the back
          vec2 lg=q.z>0.?(q.xy-vec2(.062,1.345))/.026:(q.xy-vec2(0.,1.285))/.088; float rr=length(lg); float ring=step(rr,1.)*step(.86,rr); float wv=step(rr,.86)*step(lg.y,.26*sin(lg.x*3.6*sign(q.z)+.6)-.02); float wv2=step(rr,.86)*step(abs(lg.y-.34-.2*sin(lg.x*3.6*sign(q.z)+.6)),.07); float logo=clamp(ring+wv+wv2,0.,1.)*step(ax,.17); alb=mix(alb,cream,logo);
          float wr=fb(vec2(q.x*16.+q.y*22.,q.y*26.-q.x*9.)+q.z*9.); float wv3=fb(vec2(q.y*46.,q.x*20.+q.z*30.)); N=bump(N,wr*.8+wv3*.35,.0052); ro=.46; f0=.03; ao=.92+.08*wr; sss=vec3(.05,.01,.0); }
        else if(m==2){ // boardshorts
          vec3 navy=vec3(.010,.020,.046),cream=vec3(.82,.76,.64),red=vec3(.80,.10,.04),teal=vec3(.02,.24,.26); alb=navy; float d=q.y-.60-q.z*.10+.22*(ax-.10); float s1=step(abs(d-.050),.014),s2=step(abs(d-.022),.007),s3=step(abs(d-.080),.007); alb=mix(alb,cream,s1); alb=mix(alb,red,s2); alb=mix(alb,teal,s3); float wb=step(.990,q.y); alb=mix(alb,cream*.9,wb); alb=mix(alb,red,wb*step(ax,.011)*step(0.,q.z));
          float wr=fb(vec2(q.x*20.+q.z*13.,q.y*13.+q.x*8.)); N=bump(N,wr+.4*fb(q.xy*60.),.0085); ro=.5; f0=.03; ao=.86+.14*wr; }
        else if(m==3){ float st=fb(vec2(atan(q.x,q.y-1.69)*26.,q.z*16.)); alb=mix(vec3(.050,.028,.014),vec3(.24,.135,.060),smoothstep(.35,.85,st)*smoothstep(1.62,1.80,q.y+(.03-q.z)*.12)); N=bump(N,st*smoothstep(6.,2.,length(uCam-vP)),.0018); ro=.42; f0=.045; ao=.65+.35*st; }
        else { float r=length(vec2(ax-.0305-.0008,q.y-1.6655)); alb=mix(vec3(.72,.70,.68),vec3(.06,.10,.10),smoothstep(.0058,.0050,r)); alb=mix(alb,vec3(.004),smoothstep(.0027,.0021,r)); alb*=.8; ro=.12; coat=.7; }
        vec3 c=lit(vP,N,alb,ro,f0,sss,ao,coat); oC=vec4(c,1.); }`);
    pDepthB = GL.program('rider-depth', SK + 'void main(){ mat4 m=uB[aI.x]*aW.x+uB[aI.y]*aW.y+uB[aI.z]*aW.z+uB[aI.w]*aW.w; gl_Position=uVP*(m*vec4(aP,1.)); }', 'out vec4 o; void main(){ o=vec4(1.); }');
    pDepthR = GL.program('rigid-depth', 'layout(location=0) in vec3 aP; uniform mat4 uVP,uM; void main(){ gl_Position=uVP*uM*vec4(aP,1.); }', 'out vec4 o; void main(){ o=vec4(1.); }');
    pBoard = GL.program('board', /* glsl */`layout(location=0) in vec3 aP; layout(location=1) in vec3 aN; layout(location=2) in vec3 aT; uniform mat4 uVP,uM; out vec3 vP,vN,vL,vT; void main(){ vec4 p=uM*vec4(aP,1.); vP=p.xyz; vN=mat3(uM)*aN; vL=aP; vT=aT; gl_Position=uVP*p; }`,
      LIT() + /* glsl */`in vec3 vP,vN,vL,vT; uniform float uWetB;
      void main(){ vec3 N=normalize(vN); vec3 white=vec3(.86,.85,.82),red=vec3(.84,.10,.035),teal=vec3(.015,.26,.28),navy=vec3(.012,.025,.055),sand=vec3(.86,.62,.30); vec3 alb=white; float ro=.22,coat=.85; float aa=fwidth(vL.z)+1e-4; vec2 p=vL.xz;
        #define S(e,x) smoothstep(e-aa,e+aa,x)
        if(vT.z<.5){ // deck
          float d=p.y+abs(p.x)*1.25; float n1=S(.86,d); alb=mix(alb,red,n1); alb=mix(alb,sand,S(.79,d)-S(.835,d)); alb=mix(alb,teal,S(.725,d)-S(.765,d));
          float str=1.-smoothstep(.0018,.0030,abs(p.x)); alb=mix(alb,vec3(.30,.17,.08),str*.9*(1.-n1)); // stringer
          float wax=smoothstep(.45,.75,n2(vL.xz*90.))*S(-.45,p.y)*(1.-S(.55,p.y))*smoothstep(.23,.17,abs(p.x)); alb=mix(alb,vec3(.78,.77,.73),wax*.5); ro=mix(ro,.6,wax*.7); coat*=1.-.75*wax;
          float pad=S(-.80,p.y)*(1.-S(-.46-abs(p.x)*.12,p.y))*step(abs(p.x),.145-(-.46-p.y)*.02)*(1.-.0*step(abs(abs(p.x)-.052),.004)); if(pad>.01){ float gr=.5+.5*sin(p.x*520.)*sin(p.y*520.); float ln=step(abs(abs(p.x)-.050),.0025); alb=mix(alb,vec3(.045,.048,.055)*(.6+.8*gr)*(1.-.8*ln),pad); ro=mix(ro,.75,pad); coat*=1.-pad; N=normalize(N+pad*.12*vec3(sin(p.x*520.),0.,sin(p.y*520.))); } }
        else if(vT.z<1.5){ // bottom: sun over swell
          float d=p.y-abs(p.x)*.0; vec2 c=vec2(p.x,p.y-.28); float r=length(c); alb=white; float sun=1.-S(.150,r); float w0=p.y+.035*sin(p.x*21.+.4); alb=mix(alb,sand,(1.-S(.60,w0))); alb=mix(alb,red,sun); alb=mix(alb,red*.95+sand*.1,(S(.17,r)-S(.185,r))); 
          alb=mix(alb,teal,1.-S(.20,w0)); alb=mix(alb,white,(1.-S(.205,w0))*S(.185,w0)); alb=mix(alb,mix(teal,navy,.55),1.-S(.02,p.y+.035*sin(p.x*21.+2.2))); alb=mix(alb,navy,1.-S(-.20,p.y+.035*sin(p.x*21.+4.))); ro=.16; }
        else { alb=mix(red,navy,vT.x*.6); ro=.2; }
        vec3 c=lit(vP,N,alb,ro,.04,vec3(.02),1.,coat); oC=vec4(c,1.); }`);
    pLeash = GL.program('leash', /* glsl */`layout(location=0) in vec3 aP; layout(location=1) in vec3 aN; uniform mat4 uVP; out vec3 vP,vN; void main(){ vP=aP; vN=aN; gl_Position=uVP*vec4(aP,1.); }`, LIT() + 'in vec3 vP,vN; void main(){ oC=vec4(lit(vP,normalize(vN),vec3(.02,.022,.026),.35,.04,vec3(0.),1.,.3),1.); }');
    const b = Body.mesh; mBody = GL.mesh([{ data: b.pos, size: 3 }, { data: b.nrm, size: 3 }, { data: b.mat, size: 1 }, { data: b.wi, size: 4, int: true }, { data: b.ww, size: 4, type: gl.UNSIGNED_BYTE, norm: true }], b.idx);
    const d = Board.mesh; mBoard = GL.mesh([{ data: d.pos, size: 3 }, { data: d.nrm, size: 3 }, { data: d.uv, size: 3 }], d.idx);
    const n = Surfer.leash.n * 3 - 2, R = 6; leashBuf = new Float32Array(n * R * 6); const id = []; for (let i = 0; i < n - 1; i++) for (let k = 0; k < R; k++) { const a = i * R + k, c = i * R + (k + 1) % R; id.push(a, c, a + R, c, c + R, a + R); }
    mLeash = GL.mesh([{ data: new Float32Array(n * R * 3), size: 3, usage: gl.DYNAMIC_DRAW }, { data: new Float32Array(n * R * 3), size: 3, usage: gl.DYNAMIC_DRAW }], new Uint16Array(id)); mLeash.rings = n; mLeash.R = R;
    S.Render.casters.push((F) => { if (Surfer.visible) Surfer.depth(F.uShadowM); }); S.Render.solids.push((F) => { if (Surfer.visible) Surfer.draw(F); });
  };
  Surfer.depth = function (vp) { gl.disable(gl.CULL_FACE); pDepthB.use({ uVP: vp, uB: Surfer.rider.mats }); GL.drawMesh(mBody); pDepthR.use({ uVP: vp, uM: Surfer.boardM }); GL.drawMesh(mBoard); };
  Surfer.draw = function (F) {
    const U = { ...F, uSunK: Surfer.sunK, uTeal: Surfer.teal, uOpen: Surfer.open }; gl.disable(gl.CULL_FACE);
    pBody.use({ ...U, uB: Surfer.rider.mats }); GL.drawMesh(mBody); pBoard.use({ ...U, uM: Surfer.boardM }); GL.drawMesh(mBoard);
    if (!Surfer.noLeash) { // rebuild the leash tube through a Catmull-Rom of the rope nodes
      const P = Surfer.leash.p, n = mLeash.rings, R = mLeash.R, a = new Float32Array(n * R * 3), nn = new Float32Array(n * R * 3); let pv = [0, 1, 0];
      const cr = (i, t) => { const g = (k) => P[clamp(k, 0, P.length - 1)], [p0, p1, p2, p3] = [g(i - 1), g(i), g(i + 1), g(i + 2)]; return [0, 1, 2].map((c) => .5 * (2 * p1[c] + (p2[c] - p0[c]) * t + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * t * t + (3 * p1[c] - p0[c] - 3 * p2[c] + p3[c]) * t * t * t)); };
      for (let i = 0; i < n; i++) { const c = cr(Math.floor(i / 3), (i % 3) / 3), e = cr(Math.floor((i + 1) / 3), ((i + 1) % 3) / 3), d = V.norm(V.add(V.sub(e, c), [0, 1e-5, 0])), u = V.ortho(pv, d), w = V.cross(d, u); pv = u; for (let k = 0; k < R; k++) { const q = k / R * 6.2832, v = V.add(V.mul(u, Math.cos(q)), V.mul(w, Math.sin(q))), o = (i * R + k) * 3; for (let j = 0; j < 3; j++) { a[o + j] = c[j] + v[j] * .0038; nn[o + j] = v[j]; } } }
      gl.bindBuffer(gl.ARRAY_BUFFER, mLeash.bufs[0]); gl.bufferSubData(gl.ARRAY_BUFFER, 0, a); gl.bindBuffer(gl.ARRAY_BUFFER, mLeash.bufs[1]); gl.bufferSubData(gl.ARRAY_BUFFER, 0, nn); pLeash.use(U); GL.drawMesh(mLeash);
    }
  };
  S.Rider = Rider; S.Surfer = Surfer; S.POSE = POSE;
})(window.SURF);
