// terrain.js - the island. A ridged, fluted mountain wall behind a beach and a line of palms, generated on the
// GPU once as a strip that repeats every 8 km, then slid past as the surfer travels down the reef.
'use strict';
(function (S) {
  const GL = S.GL, { V, Wave, clamp, mix, smooth } = S;
  const LX = 8192, D0 = -60, D1 = 5400, ZS = 395;     // repeat length; inland range (metres from the mean shoreline); shoreline distance from the wave
  const W = 2048, H = 512;
  const Land = { LX, ZS, on: true, quality: 'high' };
  let gl, pH, pN, pSunV, pHor, pLand, pPalm, tH, fH, tN, fN, tV, fV, tHor, fHor, mesh, palm, nPalm = 0, sunWas = [9, 9, 9], rows = 0;

  const NOISE = /* glsl */`
  float h21(vec2 p){ p=fract(p*vec2(.1031,.1030)); p+=dot(p,p.yx+33.33); return fract((p.x+p.y)*p.y*7.13+p.x*3.7); }
  float vn(vec2 p,float per){ vec2 i=floor(p),f=fract(p); f=f*f*f*(f*(f*6.-15.)+10.); float x0=mod(i.x,per),x1=mod(i.x+1.,per); return mix(mix(h21(vec2(x0,i.y)),h21(vec2(x1,i.y)),f.x),mix(h21(vec2(x0,i.y+1.)),h21(vec2(x1,i.y+1.)),f.x),f.y); }
  float fbm(vec2 p,float per,int n){ float a=.5,s=0.; for(int i=0;i<n;i++){ s+=a*vn(p,per); p=p*2.+vec2(0.,13.7); per*=2.; a*=.5; } return s; }
  float ridge(vec2 p,float per,int n){ float a=.55,s=0.,w=1.; for(int i=0;i<n;i++){ float r=1.-abs(vn(p,per)*2.-1.); r*=r; s+=a*r*w; w=clamp(r*1.5,0.,1.); p=p*2.+vec2(0.,17.3); per*=2.; a*=.5; } return s; }
  `;
  const MAP = `const float LX=${LX}., D0=${D0}., D1=${D1}., ZS=${ZS}.; float inland(float v){ return D0+(D1-D0)*v*v; } float vOf(float d){ return sqrt(clamp((d-D0)/(D1-D0),0.,1.)); }`;

  Land.init = function (q) {
    gl = GL.gl; const fmt = GL.floatRT ? 'rgba32f' : 'rgba16f', lin = GL.floatRT && !GL.floatLinear ? 'nearest' : 'linear';
    pH = GL.program('land-height', null, NOISE + MAP + /* glsl */`in vec2 vUV; out vec4 o;
      void main(){ float x=vUV.x*LX, d=inland((vUV.y*${H}.-.5)/${H - 1}.);
        float c=130.*(fbm(vec2(x/1024.,3.1),8.,3)-.42)+34.*(vn(vec2(x/256.,9.),32.)-.5); float s=d-c;                       // distance from the real shoreline
        vec2 w=vec2(fbm(vec2(x/512.,d/620.),16.,3),fbm(vec2(x/512.,d/620.+31.),16.,3))-.45;                                 // warp
        float sand=mix(-4.,2.9,smoothstep(-55.,26.,s))+.5*smoothstep(26.,60.,s);
        float plain=8.*smoothstep(60.,420.,s)*(.5+fbm(vec2(x/256.,d/256.),32.,3));
        float mass=smoothstep(140.,2050.,s+620.*(fbm(vec2(x/1024.,d/1300.+5.),8.,2)-.4)+240.*w.x); mass=mass*mass*(1.6-.6*mass);
        float peak=mix(250.,1120.,smoothstep(.22,.72,fbm(vec2(x/1365.3333,1.7),6.,3)+.10*w.y));
        float r=ridge(vec2(x/819.2+w.x*.55,d/1500.+w.y*.5),10.,6);
        // flutes: rain-cut gullies that run straight down the steep parts
        float fl=ridge(vec2(x/170.666+w.y*1.7+w.x,d/1250.),48.,3); float steep=smoothstep(.05,.4,mass)*(1.-smoothstep(.72,1.05,mass));
        float h=mass*peak*(.30+.98*r)+steep*fl*peak*.17; h*=1.-.55*smoothstep(3600.,5400.,d);
        // canopy: everything past the beach stands a few metres above the ground
        float can=smoothstep(30.,46.,s)*(5.+9.*vn(vec2(x/21.333,d/20.),384.)+4.*vn(vec2(x/10.666,d/9.),768.)); can*=1.-smoothstep(.55,.9,mass)*.6;
        o=vec4(sand+plain+h+can,s,r,mass); }`);
    pN = GL.program('land-normal', null, NOISE + MAP + /* glsl */`in vec2 vUV; uniform sampler2D uH; out vec4 o;
      float hh(ivec2 p){ return texelFetch(uH,ivec2((p.x+${W})%${W},clamp(p.y,0,${H - 1})),0).r; }
      void main(){ ivec2 p=ivec2(gl_FragCoord.xy); float v0=float(max(p.y-1,0))/${H - 1}.,v1=float(min(p.y+1,${H - 1}))/${H - 1}.; float dx=LX/${W}.*2.,dd=max(.5,inland(v1)-inland(v0));
        vec3 n=normalize(vec3(-(hh(p+ivec2(1,0))-hh(p-ivec2(1,0)))/dx,1.,(hh(p+ivec2(0,1))-hh(p-ivec2(0,1)))/dd));     // inland is -z
        // how sunk this spot is among its neighbours: gullies are darker and wetter
        float c=hh(p),a=0.; for(int i=1;i<=4;i++){ int k=i*i+1; a+=(hh(p+ivec2(k,0))+hh(p-ivec2(k,0)))*.5-c; } float ao=clamp(1.-a*.0065,.35,1.15);
        o=vec4(n*.5+.5,ao*.8); }`);
    pSunV = GL.program('land-sun', null, MAP + /* glsl */`in vec2 vUV; uniform sampler2D uH; uniform vec3 uSun; out vec4 o;
      void main(){ float x=vUV.x*LX,d=inland(vUV.y); float h=textureLod(uH,vUV,0.).r+3.; float vis=1.; float l=length(uSun.xz)+1e-4; vec2 dir=vec2(uSun.x,-uSun.z)/l; float k=uSun.y/l, t=14.;
        for(int i=0;i<30;i++){ vec2 q=vec2(x,d)+dir*t; if(q.y<D0||q.y>D1) break; float hh=textureLod(uH,vec2(q.x/LX,vOf(q.y)),0.).r; vis=min(vis,(h+k*t-hh)/(t*.035)+.5); t*=1.19; } o=vec4(clamp(vis,0.,1.)); }`);
    pHor = GL.program('land-horizon', null, MAP + S.Sky.ENVMAP + /* glsl */`in vec2 vUV; uniform sampler2D uH,uV; uniform float uX; uniform vec3 uSunCol,uSun; out vec4 o;
      void main(){ float a=(vUV.x-.5)*6.28318; vec2 d=vec2(cos(a),-sin(a)); float best=0.,bd=6000.,bv=0.; if(d.y>.02){ float t=${ZS - 40}./d.y; for(int i=0;i<56;i++){ float inl=d.y*t-ZS; if(inl>D1||t>15000.) break; vec2 u=vec2((uX+d.x*t)/LX,vOf(inl)); float e=textureLod(uH,u,0.).r/t; if(e>best){ best=e; bd=t; bv=textureLod(uV,u,0.).r; } t*=1.065; } }
        o=vec4(best,1.-exp(-pow(bd/9500.,1.15)),bv,1.); }`);

    const LIGHT = S.Sky.ENVMAP + S.Sky.shGLSL + /* glsl */`uniform vec3 uCam,uSun,uSunCol; uniform sampler2D uEnv; uniform float uSkyK,uFogD;
      vec3 air(vec3 c,vec3 p){ vec3 v=p-uCam; float d=length(v); v/=d; vec3 hz=textureLod(uEnv,envUV(normalize(vec3(v.x,max(v.y,.012),v.z))),4.).rgb*uSkyK; float low=exp(-max(p.y,0.)/170.); float f=1.-exp(-pow(d*uFogD*(1.+1.5*low),1.15)); return mix(c,hz,f); }`;
    pLand = GL.program('land', NOISE + MAP + /* glsl */`layout(location=0) in vec2 aUV; uniform sampler2D uH; uniform mat4 uVP; uniform vec2 uOff; out vec3 vP; out vec2 vUV; out vec3 vH;
      void main(){ float d=inland(aUV.y); vec4 h=textureLod(uH,vec2(aUV.x+.5/${W}.,(aUV.y*${H - 1}.+.5)/${H}.),0.); vec3 p=vec3(aUV.x*LX+uOff.x+float(gl_InstanceID)*LX,h.r,-ZS-d); vP=p; vUV=vec2(aUV.x+.5/${W}.,(aUV.y*${H - 1}.+.5)/${H}.); vH=vec3(h.g,h.b,h.a); gl_Position=uVP*vec4(p,1.); }`,
      LIGHT + /* glsl */`in vec3 vP; in vec2 vUV; in vec3 vH; uniform sampler2D uN,uV; uniform sampler3D uNoise; uniform float uTime,uX; layout(location=0) out vec4 o;
      void main(){ vec4 nt=texture(uN,vUV); vec3 N=normalize(nt.xyz*2.-1.); float ao=nt.a*1.25; vec3 w=vec3(vP.x+uX,vP.y,vP.z); float s=vH.x, d=length(vP-uCam);
        // forest: crowns, clearings, vines on the cliffs
        vec4 c1=texture(uNoise,w*vec3(.0195,.0195,.0195)), c2=texture(uNoise,w*.0625+.3), c3=texture(uNoise,w*.0042); float crown=c1.g*.55+c2.g*.45; float cl=smoothstep(.62,.42,N.y); float forest=smoothstep(27.,32.,s+(c1.r-.5)*14.);
        vec3 leaf=mix(vec3(.007,.024,.007),vec3(.054,.094,.018),smoothstep(.30,.72,crown)); leaf=mix(leaf,vec3(.085,.105,.026),smoothstep(.45,.75,c3.b)*.6*(1.-cl)); leaf*=mix(1.,.72,smoothstep(.2,.9,vH.z)*.4);
        vec3 rock=mix(vec3(.060,.045,.034),vec3(.115,.092,.070),c1.r); vec3 alb=mix(leaf,mix(rock,leaf,.45+.3*c3.b),cl*.8);
        vec3 sand=mix(vec3(.60,.50,.35),vec3(.72,.63,.47),c2.r); sand*=mix(.42,1.,smoothstep(-2.,9.,s+c1.r*3.)); alb=mix(sand,alb,forest);
        vec3 nb=N+(vec3(c1.g,c2.r,c2.g)-.45)*vec3(1.4,.0,1.4)*forest*mix(1.,.4,smoothstep(900.,3500.,d)); N=normalize(nb); ao*=mix(1.,.30+1.0*crown,forest);
        float sun=texture(uV,vUV).r; float cloud=smoothstep(.34,.62,textureLod(uNoise,vec3(w.xz*.00031+vec2(uTime*.0009,0.),.35),0.).b); float nl=max(0.,dot(N,uSun)); vec3 E=uSunCol*nl*sun*mix(.38,1.,cloud)/3.14159+ambient(N)*ao; vec3 c=alb*E;
        c+=leaf*uSunCol*sun*cloud*.10*forest*pow(max(0.,dot(normalize(vP-uCam),uSun)),4.);  // light through leaves
        o=vec4(air(c,vP),0.); }`);
    pPalm = GL.program('palms', /* glsl */`layout(location=0) in vec4 aP; layout(location=1) in vec4 aN; layout(location=2) in vec4 iA; layout(location=3) in vec4 iB; uniform mat4 uVP; uniform vec2 uOff; uniform float uTime; out vec3 vP,vN; out vec2 vC;
      void main(){ float s=iB.x,a=iB.y,lean=iB.z,sd=iB.w; vec3 p=aP.xyz; float sway=aP.w; p.x+=lean*p.y*p.y*.55; p.xz+=vec2(sin(uTime*1.1+sd*9.),cos(uTime*.9+sd*5.))*.035*sway*sway+vec2(sin(uTime*3.7+sd*20.+p.x*3.),0.)*.02*max(0.,sway-1.); float c=cos(a),n=sin(a); mat3 R=mat3(c,0.,-n,0.,1.,0.,n,0.,c); vec3 w=R*(p*s); w+=vec3(iA.x+uOff.x,iA.y,iA.z);
        // keep each palm in the repeat closest to the camera
        w.x-=${LX}.*floor((w.x+${LX / 2}.)/${LX}.); vP=w; vN=R*aN.xyz; vC=vec2(aN.w,sd); gl_Position=uVP*vec4(w,1.); }`,
      LIGHT + /* glsl */`in vec3 vP,vN; in vec2 vC; layout(location=0) out vec4 o; void main(){ vec3 N=normalize(vN),V=normalize(uCam-vP); if(dot(N,V)<0.) N=-N; vec3 alb=vC.x<.5?vec3(.13,.10,.072):mix(vec3(.040,.085,.016),vec3(.105,.135,.030),fract(vC.y*7.)); float nl=dot(N,uSun); float tr=vC.x<.5?0.:.45*max(0.,-nl)+.25*pow(max(0.,dot(-V,uSun)),3.); vec3 c=alb*(uSunCol*(max(0.,nl)+tr)/3.14159+ambient(N)*.8); o=vec4(air(c,vP),0.); }`);

    tH = GL.texture(W, H, { fmt, wrap: 'repeatS', filter: lin }); fH = GL.fbo([tH]); tN = GL.texture(W, H, { fmt: 'rgba8', wrap: 'repeatS', mips: true, aniso: 8 }); fN = GL.fbo([tN]); tV = GL.texture(W / 2, H, { fmt: 'rgba8', wrap: 'repeatS' }); fV = GL.fbo([tV]); tHor = GL.texture(512, 1, { fmt: 'rgba16f', wrap: 'repeatS' }); fHor = GL.fbo([tHor]);
    Land.horizon = tHor; Land.build(q);
  };

  Land.build = function (q) {
    const nx = { low: 384, medium: 640, high: 1024, ultra: 1024 }[q] || 1024, ny = { low: 88, medium: 120, high: 168, ultra: 200 }[q] || 168; if (mesh) { gl.deleteVertexArray(mesh.vao); mesh.bufs.forEach((b) => gl.deleteBuffer(b)); }
    const v = new Float32Array((nx + 1) * ny * 2), id = new Uint32Array(nx * (ny - 1) * 6); let o = 0; for (let j = 0; j < ny; j++) for (let i = 0; i <= nx; i++) { v[o++] = i / nx; v[o++] = j / (ny - 1); }
    o = 0; for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1; id[o++] = a; id[o++] = b; id[o++] = c; id[o++] = b; id[o++] = d; id[o++] = c; } mesh = GL.mesh([{ data: v, size: 2 }], id);
  };

  Land.bake = function () {
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); GL.bind(fH); pH.use().draw(); GL.bind(fN); pN.use({ uH: tH }).draw(); GL.mips(tN);
    // plant the beach: read a thin slice of the heightmap back to stand the palms on the ground
    const R = 150, px = new Float32Array(W * R * 4); GL.bind(fH); gl.readPixels(0, 0, W, R, gl.RGBA, gl.FLOAT, px); if (gl.getError()) { nPalm = 0; return; }
    const rnd = S.rng(5), A = [], B = [], want = { low: 700, medium: 1100, high: 1700, ultra: 2400 }[Land.quality] || 1500;
    for (let k = 0; k < want * 9 && A.length / 4 < want; k++) { const i = Math.floor(rnd() * W), d = -30 + 190 * Math.pow(rnd(), 1.5), j = Math.round(Math.sqrt(clamp((d - D0) / (D1 - D0))) * (H - 1)); if (j >= R) continue; const e = (j * W + i) * 4, s = px[e + 1], grove = .5 + .5 * Math.sin(i * .021) * Math.sin(i * .0077 + 2); if (s < 15 || s > 58 || rnd() > .18 + grove) continue;
      const g = Math.min(px[e], 4.2), sc = 8.5 + 7.5 * rnd(); A.push(i / W * LX + rnd() * 4, g - .4, -ZS - d, 0); B.push(sc, rnd() * 6.283, .10 + .34 * rnd(), rnd()); }
    nPalm = A.length / 4;
    // one palm: curved trunk, a crown of drooping fronds. Unit height.
    const P = [], N = [], I = []; const vert = (p, w, n, m) => { P.push(p[0], p[1], p[2], w); N.push(n[0], n[1], n[2], m); return P.length / 4 - 1; };
    { const S0 = 6, K = 5; for (let j = 0; j <= S0; j++) for (let k = 0; k < K; k++) { const y = j / S0, a = k / K * 6.283, r = mix(.021, .011, y) * (1 + .5 * Math.exp(-y * 14)); vert([Math.cos(a) * r, y, Math.sin(a) * r], y, [Math.cos(a), 0, Math.sin(a)], 0); } for (let j = 0; j < S0; j++) for (let k = 0; k < K; k++) { const a = j * K + k, b = j * K + (k + 1) % K; I.push(a, a + K, b, b, a + K, b + K); } }
    const NF = 17; for (let f = 0; f < NF; f++) { const a = f / NF * 6.283 + (f % 3) * .2, el = [.95, .45, .05][f % 3] + rnd() * .15, len = .43 + .09 * rnd(), dir = [Math.cos(a), Math.sin(a)], sd = [-dir[1], dir[0]]; let x = 0, y = 1, an = el; const seg = 6, ids = []; for (let j = 0; j <= seg; j++) { const t = j / seg, wd = .043 * Math.sin(Math.PI * Math.min(1, .12 + t * .9)) + .004; const c = [dir[0] * x, y, dir[1] * x], up = [-Math.sin(an) * dir[0], Math.cos(an), -Math.sin(an) * dir[1]]; ids.push([vert([c[0] + sd[0] * wd, c[1] - wd * .55, c[2] + sd[1] * wd], 1 + t, V.norm(V.add(up, [sd[0] * .5, 0, sd[1] * .5])), 1), vert(c, 1 + t, up, 1), vert([c[0] - sd[0] * wd, c[1] - wd * .55, c[2] - sd[1] * wd], 1 + t, V.norm(V.add(up, [-sd[0] * .5, 0, -sd[1] * .5])), 1)]); x += Math.cos(an) * len / seg; y += Math.sin(an) * len / seg; an -= .34 + .10 * j; }
      for (let j = 0; j < seg; j++) for (let k = 0; k < 2; k++) { const p = ids[j][k], q = ids[j][k + 1], r = ids[j + 1][k], s = ids[j + 1][k + 1]; I.push(p, r, q, q, r, s); } }
    palm = GL.mesh([{ data: new Float32Array(P), size: 4 }, { data: new Float32Array(N), size: 4 }, { data: new Float32Array(A), size: 4, div: 1 }, { data: new Float32Array(B), size: 4, div: 1 }], new Uint16Array(I));
    sunWas = [9, 9, 9]; Land.sun(true); S.Render.solids.unshift((F) => { if (Land.on) Land.draw(F); });
  };

  // sun visibility across the land, only redone when the sun has moved; and the skyline seen from the wave
  Land.sun = function (force) {
    const s = S.Sky.sunDir; if (force || V.dist(s, sunWas) > .004) { sunWas = s.slice(); gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); GL.bind(fV); pSunV.use({ uH: tH, uSun: s }).draw(); }
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); GL.bind(fHor); pHor.use({ uH: tH, uV: tV, uX: Wave.xCurl % LX, uSun: s, uSunCol: S.Sky.sunCol }).draw();
  };

  Land.draw = function (F) {
    const x = ((Wave.xCurl % LX) + LX) % LX, off = -x - LX; gl.disable(gl.CULL_FACE);
    pLand.use({ ...F, uH: tH, uN: tN, uV: tV, uNoise: S.Tex.noise3, uOff: [off, 0], uX: Wave.xCurl % 16384 }); GL.drawMesh(mesh, 3);
    if (nPalm) { pPalm.use({ ...F, uOff: [-x, 0] }); GL.drawMesh(palm, nPalm); }
  };
  S.Land = Land;
})(window.SURF);
