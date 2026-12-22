// spray.js - every drop is launched by the CPU with a position, velocity, birth time and size; the GPU then
// integrates gravity, drag and offshore wind in closed form, so tens of thousands of particles cost one draw.
'use strict';
(function (S) {
  const GL = S.GL, { V, Wave, clamp } = S;
  const Spray = { MAX: 60000, alive: 0, wind: [1.2, .35, 7.5], density: 1 };
  let gl, prog, vao, buf, data, head = 0, dirtyLo = 1e9, dirtyHi = -1, wrapped = false, now = 0;
  const STRIDE = 12;   // px py pz birth | vx vy vz life | size kind seed glow
  const KIND = { DROP: 0, PUFF: 1, MIST: 2 };
  Spray.KIND = KIND;

  Spray.init = function (max) {
    gl = GL.gl; if (max) Spray.MAX = max;
    // kind packs softness: 0 = bead, 1 = torn sheet/puff, 2 = mist
    prog = GL.program('spray', /* glsl */`
      layout(location=0) in vec4 a; layout(location=1) in vec4 b; layout(location=2) in vec4 c;
      uniform mat4 uVP,uView; uniform vec3 uCam,uFrame,uWind; uniform float uNow; uniform vec2 uRes; out vec2 vQ; out vec4 vC; out vec3 vW; out float vZ; flat out vec2 vK;
      void main(){ float age=uNow-a.w, L=b.w; vec2 q=vec2(gl_VertexID==1||gl_VertexID==2||gl_VertexID==4?1.:-1.,gl_VertexID>=2&&gl_VertexID!=3?1.:-1.);
        if(age<0.||age>L){ gl_Position=vec4(2.,2.,2.,1.); return; }
        float k=c.y<.5?mix(.9,.35,smoothstep(.006,.03,c.x)):c.y<1.5?1.9:2.6, g=c.y<.5?9.81:c.y<1.5?6.2:.9;
        // velocities are world-space; the frame itself moves with the curl
        vec3 wd=fract(c.y)>.1?vec3(uFrame.x*.15,0.,uFrame.z*1.04):uWind; // sheltered air inside the tube travels with the wave
        vec3 G=vec3(0.,-g,0.), T=wd+G/k, e=vec3((1.-exp(-k*age))/k); vec3 p=a.xyz+T*age+(b.xyz-T)*e-uFrame*age; vec3 v=T+(b.xyz-T)*exp(-k*age)-uFrame;
        if(p.y<-.35){ gl_Position=vec4(2.,2.,2.,1.); return; }
        float t=age/L, grow=c.y<.5?1.:c.y<1.5?1.+2.4*sqrt(t)+1.2*t:1.+3.*t; float s=c.x*grow; float d=length(uCam-p);
        s=max(s,d*.00055); vec3 toC=normalize(uCam-p), R=vec3(uView[0][0],uView[1][0],uView[2][0]), U=vec3(uView[0][1],uView[1][1],uView[2][1]);
        vec3 ax=R*q.x*s+U*q.y*s; if(c.y<1.5){ vec3 vs=v-toC*dot(v,toC); float sp=length(vs); float st=min(sp*(c.y<.5?.0068:.02),c.y<.5?.13:s*1.4); if(sp>.2){ vec3 y=vs/sp, x=normalize(cross(toC,y)); ax=x*q.x*s+y*q.y*(s+st); } }
        else { float an=c.z*6.28+age*(c.z-.5)*.5; vec2 r=vec2(cos(an)*q.x-sin(an)*q.y,sin(an)*q.x+cos(an)*q.y); ax=(R*r.x+U*r.y)*s; }
        vec3 w=p+ax; gl_Position=uVP*vec4(w,1.); vQ=q; vW=w; vZ=gl_Position.w; vK=vec2(c.y,c.z);
        float fade=smoothstep(0.,c.y<.5?.01:.06,t)*(1.-smoothstep(c.y<.5?.7:.25,1.,t)); float cov=min(1.,c.x*grow/(d*.00055)); fade*=c.y<.5?cov:1.; fade*=smoothstep(c.y<.5?.05:.25,c.y<.5?.25:1.6,d); vC=vec4(fade,c.w,s,t); }`,
      S.Sky.ENVMAP + S.Sky.shGLSL + /* glsl */`
      in vec2 vQ; in vec4 vC; in vec3 vW; in float vZ; flat in vec2 vK; uniform sampler2D uSceneZ,uFoam,uEnv; uniform vec3 uCam,uSun,uSunCol; uniform vec2 uRes,uNF; uniform float uGlow,uFogD,uSkyK; layout(location=0) out vec4 o;
      float lin(float d){ return 2.*uNF.x*uNF.y/((uNF.y+uNF.x)-(d*2.-1.)*(uNF.y-uNF.x)); }
      void main(){ float r=dot(vQ,vQ); if(r>1.) discard; float z=lin(texelFetch(uSceneZ,ivec2(gl_FragCoord.xy),0).r); float soft=vK.x<.5?.06:vC.z*.9; float df=clamp((z-vZ)/soft,0.,1.); if(df<=0.) discard;
        vec3 V=normalize(uCam-vW); float al,fw=pow(max(0.,dot(-V,uSun)),vK.x<.5?10.:5.); vec3 amb=ambient(vec3(0.,1.,0.)), c; amb=mix(vec3(dot(amb,vec3(.25,.55,.20))),amb,.55)*vec3(1.69,1.99,1.94); float sv=1.; if(uSun.y<.5) sv=smoothstep(-.2,2.5,vW.y+uSun.y*2.+(uSun.z<0.?2.:0.));
        if(vK.x<.5){ al=smoothstep(1.,.0,r)*.85; c=amb*.55+uSunCol*sv*(.10+1.1*fw)+uSunCol*sv*.35*smoothstep(.25,0.,length(vQ-vec2(-.25,.35))); }
        else { vec2 u=vQ*(vK.x<1.5?.105:.09)+vec2(vK.y*7.31,vK.y*3.17)+vC.w*.03; vec4 f=textureLod(uFoam,u,vK.x<1.5?0.:2.), f2=textureLod(uFoam,u*3.7+.3,1.); float body=1.-r; float n=vK.x<1.5?smoothstep(1.-body*.95,1.5-body*.8,f.r*.62+f2.r*.3+f2.g*.22):smoothstep(.0,1.,f.a*.8+.35)*.8; al=n*body*(vK.x<1.5?.5:.12)*min(1.,body*1.8);
          vec3 N=normalize(vec3(vQ,sqrt(max(0.,1.-r)))*vec3(1.)); float lit=.5+.5*(vQ.y*uSun.y+vQ.x*.15); c=amb*(.55+.3*lit)+uSunCol*sv*(.13*lit+.07+.55*fw)*(1.-.25*f.b); }
        al*=vC.x*df; float fog=1.-exp(-pow(length(uCam-vW)*uFogD,1.15)); c=mix(c,textureLod(uEnv,envUV(normalize(vec3(-V.x,max(-V.y,.012),-V.z))),4.).rgb*uSkyK,fog); c+=uGlow*vec3(.02,.36,1.)*vC.y*(vK.x<.5?.6:vK.x<1.5?.16:.06);
        o=vec4(min(c,vec3(60.))*al,al); }`);
    data = new Float32Array(Spray.MAX * STRIDE); for (let i = 0; i < Spray.MAX; i++) data[i * STRIDE + 3] = -1e6;
    vao = gl.createVertexArray(); gl.bindVertexArray(vao); buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    for (let i = 0; i < 3; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, STRIDE * 4, i * 16); gl.vertexAttribDivisor(i, 1); }
    gl.bindVertexArray(null);
  };

  // p: curl-frame position, v: WORLD velocity (still water = 0)
  Spray.emit = function (px, py, pz, vx, vy, vz, life, size, kind, glow = 0) {
    const o = head * STRIDE; data[o] = px; data[o + 1] = py; data[o + 2] = pz; data[o + 3] = now; data[o + 4] = vx; data[o + 5] = vy; data[o + 6] = vz; data[o + 7] = life; data[o + 8] = size; data[o + 9] = kind; data[o + 10] = Math.random(); data[o + 11] = glow;
    if (head < dirtyLo) dirtyLo = head; if (head > dirtyHi) dirtyHi = head;
    if (++head >= Spray.MAX) { head = 0; flush(); }
  };
  function flush() { if (dirtyHi < dirtyLo) return; gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferSubData(gl.ARRAY_BUFFER, dirtyLo * STRIDE * 4, data, dirtyLo * STRIDE, (dirtyHi - dirtyLo + 1) * STRIDE); dirtyLo = 1e9; dirtyHi = -1; }
  // particles live in curl-frame coordinates that were current at birth; frame motion is subtracted in the shader,
  // so a change of peel speed must be folded into existing particles' reference. Peel changes slowly, so we accept it.
  Spray.tick = (t) => { now = t; };
  Spray.clear = () => { for (let i = 0; i < Spray.MAX; i++) data[i * STRIDE + 3] = -1e6; gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, data); dirtyLo = 1e9; dirtyHi = -1; };

  // spray made by the wave itself
  let acc = 0; const q = {}, q2 = {}, R = Math.random;
  const rnd = (a, b) => a + (b - a) * R();
  Spray.wave = function (dt, soft) {
    const k = Spray.density, C = Wave.C, n = (rate) => { const x = rate * dt * k; return Math.floor(x) + (R() < x % 1 ? 1 : 0); };
    const tip = Wave.sOf(17), crest = Wave.sOf(21), hollow = 1 - soft;
    // feathering: offshore wind tears the crest and lofts it back over the wave
    for (let i = n(2600); i--;) {
      const X = R() < .6 ? rnd(-9, 2.5) : rnd(-16, 9), a = smoothFeather(X); if (R() > a) continue;
      const s = rnd(S.mix(tip, Wave.sOf(20.2), S.smooth(1.5, -2, X)), crest); Wave.sample(X, s, q);   // only the crest is in the wind
      const gust = .55 + .45 * Math.sin(now * 1.7 + (X + Wave.xCurl) * .35), up = rnd(.6, 3.4) * a * gust, m = R(), kind = m < .72 ? 0 : m < .985 ? 1 : 2;
      Spray.emit(X, q.y + .05, q.z, rnd(-1, 1.2), up + 1.1, -C * rnd(.6, .98), kind === 0 ? rnd(.5, 1.6) : rnd(.5, 1.2), kind === 0 ? rnd(.002, .0062) : kind === 1 ? rnd(.03, .11) : rnd(.3, .7), kind, .4);
    }
    // the leading edge of the lip sheds strings of drops as it falls (air under the lip is sheltered)
    for (let i = n(2600 * hollow); i--;) {
      const X = rnd(-7, 1), tau = clamp((1.2 - X) / Wave.peel, 0, 1); Wave.sample(X, tip + rnd(-.004, .022), q);
      const kind = R() < .88 ? 0 : 1; Spray.emit(X + rnd(-.08, .08), q.y + rnd(-.06, .06), q.z - rnd(0, .12), rnd(-.6, .6), -9.8 * tau * rnd(.75, 1) + rnd(-.3, 1.2), -C - rnd(3.4, 5.2), rnd(.25, .6), kind ? rnd(.03, .085) : rnd(.003, .010), kind + .25, .7);
    }
    // detonation where the lip lands, then boiling whitewater behind it
    for (let i = n(5200 * hollow + 900 * soft); i--;) {
      const X = -6.4 - Math.pow(R(), 1.6) * 11, e = Math.exp((X + 6) / 7); Wave.sample(X, Wave.sOf(rnd(4.0, 6.2)), q);
      const m = R(), kind = m < .6 ? 0 : m < .985 ? 1 : 2, up = rnd(.8, 6.4) * (.3 + .75 * e) * (kind === 2 ? .5 : 1);
      Spray.emit(X, Math.max(q.y, 0) + rnd(-.1, .3), q.z + rnd(-.7, .4), rnd(-1.6, 1.8), up, -C - rnd(.2, 4.8) * (.4 + e), kind === 0 ? rnd(.6, 1.5) : kind === 1 ? rnd(.4, 1.1) : rnd(1, 2.2), kind === 0 ? rnd(.004, .013) : kind === 1 ? rnd(.06, .24) : rnd(.6, 1.4), kind + .25, .8);
    }
    for (let i = n(3800); i--;) {
      const X = soft > R() ? -rnd(1, 30) : -rnd(13, 46), s = Wave.sOf(rnd(3.5, 21)); Wave.sample(X, s, q); if (q.foam < .7) continue;
      const m = R(), kind = m < .6 ? 0 : m < .985 ? 1 : 2; Spray.emit(X, q.y + .05, q.z, rnd(-1.4, 1.4), rnd(.4, 3.4), -C + rnd(-2, 3), rnd(.4, 1.0), kind === 0 ? rnd(.004, .012) : kind === 1 ? rnd(.05, .2) : rnd(.5, 1.2), kind, .6);
    }
    // breath of the tube: fine mist driven out of the mouth
    for (let i = n(40 * hollow); i--;) { const X = rnd(-13, -10); Spray.emit(X, rnd(.8, 2.4), rnd(-1.8, .2), Wave.peel + rnd(3, 8), rnd(-.2, .6), -C + rnd(-.6, .6), rnd(.7, 1.3), rnd(.25, .6), 2.25, .3); }
  };
  const smoothFeather = (X) => S.smooth(9, 0, X) * (1 - .55 * S.smooth(-8, -18, X));

  Spray.draw = function (F) {
    flush(); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
    prog.use({ ...F, uNow: now, uFrame: [Wave.peel, 0, -Wave.C], uWind: Spray.wind, uFoam: S.Tex.foam });
    gl.bindVertexArray(vao); gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, Spray.MAX);
    gl.disable(gl.BLEND); gl.depthMask(true);
  };
  S.Spray = Spray;
})(window.SURF);
