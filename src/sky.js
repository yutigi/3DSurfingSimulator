// sky.js - physically based atmosphere (Rayleigh + Mie + ozone with multiple scattering) and
// ray-marched cumulus, baked progressively into a panorama that also lights and reflects in the water.
'use strict';
(function (S) {
  const GL = S.GL, { V, clamp, mix } = S;
  const E0 = 11;                                   // solar irradiance at the top of the atmosphere, scene units

  const ATMO = /* glsl */`
  const float RG=6360., RT=6460., PI=3.14159265359;
  uniform float uHaze;
  void medium(float h,out vec3 sR,out float sM,out vec3 ex){ float dr=exp(-h/8.),dm=exp(-h/1.2)*uHaze,oz=max(0.,1.-abs(h-25.)/15.);
    sR=vec3(5.802,13.558,33.1)*1e-3*dr; sM=3.996e-3*dm; ex=sR+8.396e-3*dm+vec3(.65,1.881,.085)*1e-3*oz; }
  float toTop(float r,float mu){ return max(0.,-r*mu+sqrt(max(0.,r*r*(mu*mu-1.)+RT*RT))); }
  float toGround(float r,float mu){ float d=r*r*(mu*mu-1.)+RG*RG; return (mu<0.&&d>=0.)?max(0.,-r*mu-sqrt(d)):-1.; }
  vec2 trUV(float r,float mu){ float H=sqrt(RT*RT-RG*RG),rho=sqrt(max(0.,r*r-RG*RG)),d=toTop(r,mu),a=RT-r,b=rho+H; return vec2((d-a)/(b-a),rho/H); }
  float phR(float c){ return 3./(16.*PI)*(1.+c*c); }
  float phM(float c,float g){ float k=3./(8.*PI)*(1.-g*g)/(2.+g*g); return k*(1.+c*c)/pow(max(1e-4,1.+g*g-2.*g*c),1.5); }
  `;
  const TRANS = /* glsl */`uniform sampler2D uTrans; vec3 trans(float r,float mu){ if(toGround(r,mu)>=0.) return vec3(0.); vec2 u=trUV(r,mu); return textureLod(uTrans,u*vec2(255./256.,63./64.)+vec2(.5/256.,.5/64.),0.).rgb; }
  uniform sampler2D uMS; vec3 multi(float r,float mus){ return textureLod(uMS,(vec2(mus*.5+.5,clamp((r-RG)/(RT-RG),0.,1.))*31.+.5)/32.,0.).rgb; }`;

  // panorama mapping: u = azimuth, v = sqrt(elevation) so the horizon gets most of the texels
  const ENVMAP = /* glsl */`
  vec2 envUV(vec3 d){ return vec2(atan(d.z,d.x)*.15915494309+.5,sqrt(asin(clamp(d.y,0.,1.))*.63661977236)); }
  vec3 envDir(vec2 u){ float e=u.y*u.y*1.57079632679,a=(u.x-.5)*6.28318530718; return vec3(cos(a)*cos(e),sin(e),sin(a)*cos(e)); }
  `;

  const Sky = {
    E0, ENVMAP, sunDir: [0, 1, 0], sunCol: [1, 1, 1], sh: new Float32Array(27), night: 0,
    cover: .5, haze: 1, W: 4096, H: 1024,
  };
  let gl, pTrans, pMS, pView, pBake, pBlend, pSH, fTrans, fMS, fView, back, fBack, fEnv, fSH, job = null;

  // transmittance to the sun from sea level, evaluated on the CPU for the direct light colour
  function sunTrans(sinE, haze) {
    const RG = 6360, RT = 6460, r0 = RG + .003, mu = Math.max(sinE, -.02), L = -r0 * mu + Math.sqrt(r0 * r0 * (mu * mu - 1) + RT * RT), n = 200, od = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const a = (i / n) ** 2 * L, b = ((i + 1) / n) ** 2 * L, t = (a + b) / 2, h = Math.max(0, Math.sqrt(r0 * r0 + t * t + 2 * r0 * mu * t) - RG);
      const dr = Math.exp(-h / 8), dm = Math.exp(-h / 1.2) * haze, oz = Math.max(0, 1 - Math.abs(h - 25) / 15), d = b - a;
      od[0] += (5.802e-3 * dr + 8.396e-3 * dm + .65e-3 * oz) * d; od[1] += (13.558e-3 * dr + 8.396e-3 * dm + 1.881e-3 * oz) * d; od[2] += (33.1e-3 * dr + 8.396e-3 * dm + .085e-3 * oz) * d;
    }
    return od.map((x) => Math.exp(-x));
  }
  Sky.sunTrans = sunTrans;

  Sky.init = function (quality) {
    gl = GL.gl; if (quality === 'low') { Sky.W = 2048; Sky.H = 512; }
    pTrans = GL.program('atmo-trans', null, ATMO + /* glsl */`in vec2 vUV; out vec4 o;
      void main(){ vec2 u=(vUV*vec2(256.,64.)-.5)/vec2(255.,63.); float H=sqrt(RT*RT-RG*RG),rho=u.y*H,r=sqrt(rho*rho+RG*RG),a=RT-r,b=rho+H,d=a+u.x*(b-a),mu=d<1e-4?1.:clamp((H*H-rho*rho-d*d)/(2.*r*d),-1.,1.);
        float L=toTop(r,mu); vec3 od=vec3(0.),sR,ex; float sM; for(int i=0;i<48;i++){ float t=(float(i)+.5)/48.*L; medium(sqrt(r*r+t*t+2.*r*mu*t)-RG,sR,sM,ex); od+=ex*L/48.; } o=vec4(exp(-od),1.); }`);
    pMS = GL.program('atmo-multi', null, ATMO + TRANS.split('uniform sampler2D uMS')[0] + /* glsl */`in vec2 vUV; out vec4 o;
      void main(){ vec2 u=clamp((vUV*32.-.5)/31.,0.,1.); float mus=u.x*2.-1.,r=RG+.01+u.y*(RT-RG-.02); vec3 sun=vec3(0.,mus,sqrt(max(0.,1.-mus*mus))),L2=vec3(0.),F=vec3(0.);
        for(int k=0;k<64;k++){ float z=1.-2.*(float(k)+.5)/64.,ph=float(k)*2.399963,s=sqrt(1.-z*z); vec3 d=vec3(s*cos(ph),z,s*sin(ph)); float g=toGround(r,d.y),L=g>=0.?g:toTop(r,d.y); vec3 T=vec3(1.),sR,ex; float sM; vec3 P0=vec3(0.,r,0.);
          for(int i=0;i<20;i++){ float t=(float(i)+.3)/20.*L,dt=L/20.; vec3 P=P0+d*t; float q=length(P); medium(q-RG,sR,sM,ex); vec3 st=exp(-ex*dt),sc=sR+sM,S1=sc*trans(q,dot(P,sun)/q)/(4.*PI); L2+=T*(S1-S1*st)/ex; F+=T*(sc-sc*st)/ex; T*=st; }
          if(g>=0.){ vec3 P=normalize(P0+d*L); L2+=T*trans(RG+.001,dot(P,sun))*max(0.,dot(P,sun))*.12/PI; } }
        L2/=64.; F/=64.; o=vec4(L2/(1.-F),1.); }`);
    pView = GL.program('atmo-view', null, ATMO + TRANS + ENVMAP + /* glsl */`in vec2 vUV; uniform vec3 uSun; out vec4 o;
      void main(){ vec3 d=envDir(vUV); d.y=max(d.y,.0008); float r=RG+.02,L=toTop(r,d.y),c=dot(d,uSun); vec3 T=vec3(1.),C=vec3(0.),sR,ex,P0=vec3(0.,r,0.); float sM,t0=0.;
        for(int i=0;i<56;i++){ float t1=pow((float(i)+1.)/56.,2.)*L,t=mix(t0,t1,.4),dt=t1-t0; t0=t1; vec3 P=P0+d*t; float q=length(P),ms=dot(P,uSun)/q; medium(q-RG,sR,sM,ex);
          vec3 st=exp(-ex*dt),S1=(sR*phR(c)+sM*phM(c,.78))*trans(q,ms)+(sR+sM)*multi(q,ms); C+=T*(S1-S1*st)/ex; T*=st; }
        o=vec4(C*${E0.toFixed(1)},1.); }`);
    pBake = GL.program('sky-bake', null, ENVMAP + /* glsl */`
      uniform sampler2D uView; uniform sampler3D uNoise; uniform vec3 uSun,uSunCol; uniform float uCover,uSeed,uCirrus; uniform vec2 uRes; out vec4 o;
      float hg(float c,float g){ return (1.-g*g)/(12.566*pow(1.+g*g-2.*g*c,1.5)); }
      float dens(vec3 p,float h,bool fine){
        vec2 w=p.xz; float big=textureLod(uNoise,vec3(w*.021,uSeed),0.).b, mid=textureLod(uNoise,vec3(w*.071+.3,uSeed+.37),0.).b;
        float cov=smoothstep(.62-uCover*.42,.86-uCover*.3,big*.62+mid*.46);
        // keep the sun itself mostly clear
        vec3 dir=normalize(p); float clr=smoothstep(.965,.995,dot(dir,uSun)); cov*=1.-.85*clr; if(cov<.01) return 0.;
        float hp=smoothstep(0.,.07,h)*(1.-smoothstep(.25+.55*cov,.45+.6*cov,h));
        float b=textureLod(uNoise,vec3(p.x,p.y*1.15,p.z)*.19+uSeed,0.).r, d=clamp((b-(1.-cov*hp))/max(.001,cov*hp),0.,1.)*cov;
        if(fine&&d>0.){ vec3 q=p*.83+vec3(0.,uSeed,0.); float e=textureLod(uNoise,q,0.).g*.65+textureLod(uNoise,q*2.7,0.).g*.35; e=mix(1.-e,e,clamp(h*3.,0.,1.)); d=clamp((d-e*.36)/(1.-e*.36),0.,1.); }
        return d*mix(.55,1.35,h); }
      void main(){ vec2 uv=gl_FragCoord.xy/uRes; vec3 d=envDir(uv); vec3 sky=texture(uView,uv).rgb; d.y=max(d.y,.002);
        float c=dot(d,uSun); vec3 C=vec3(0.); float T=1.;
        const float R=6360.,B0=.85,B1=2.5; float a=R*d.y, t0=-a+sqrt(a*a+2.*R*B0+B0*B0), t1=-a+sqrt(a*a+2.*R*B1+B1*B1); t1=min(t1,t0+26.);
        vec3 amb=textureLod(uView,vec2(uv.x,.9),0.).rgb*2.2+textureLod(uView,vec2(uv.x,.35),0.).rgb*.7;
        float ph=mix(hg(c,.72),hg(c,-.18),.45), ph2=mix(hg(c,.4),hg(c,-.1),.5);
        if(t0<75.){ float n=72., dt=(t1-t0)/n; vec3 jh=fract(sin(vec3(dot(gl_FragCoord.xy,vec2(12.9898,78.233))))*43758.5453); float t=t0+dt*jh.x, wt=0., tm=0.;
          for(int i=0;i<72;i++){ if(T<.012) break; vec3 p=d*t; float alt=length(p+vec3(0.,R,0.))-R, h=clamp((alt-B0)/(B1-B0),0.,1.); vec3 q=vec3(p.x,alt,p.z); float s=dens(q,h,true);
            if(s>.002){ float od=0.,ls=.055; vec3 lp=q; for(int j=0;j<6;j++){ lp+=uSun*ls; float lh=(lp.y-B0)/(B1-B0); if(lh>1.) break; od+=dens(lp,clamp(lh,0.,1.),j<2)*ls; ls*=1.75; }
              float sg=26., e=s*sg*dt, tr=exp(-e), tau=od*sg;
              float lit=exp(-tau)*ph+.42*exp(-tau*.32)*ph2+.16*exp(-tau*.09)*.0796*2.; float pow_=1.-.55*exp(-s*9.);
              vec3 S1=uSunCol*lit*pow_*3.1+amb*(.16+.28*h)*.5; C+=T*(1.-tr)*S1; wt+=T*(1.-tr); tm+=T*(1.-tr)*t; T*=tr; }
            t+=dt; }
          if(wt>.001){ tm/=wt; float f=exp(-pow(tm/30.,1.25)); C=mix(sky*(1.-T),C,f); } }
        // cirrus veil
        float tc=(-a+sqrt(a*a+2.*R*9.+81.)); vec2 cp=d.xz*tc*.0085; vec2 wv=vec2(textureLod(uNoise,vec3(cp*.6,.2),0.).b,textureLod(uNoise,vec3(cp*.6,.6),0.).b)-.5;
        float ci=textureLod(uNoise,vec3((cp+wv*.4)*vec2(.5,2.6),.1+uSeed),0.).b*.6+textureLod(uNoise,vec3((cp+wv*.7)*vec2(1.6,8.),.7),0.).b*.4; ci=smoothstep(.5,.85,ci+.25*(wv.x))*uCirrus*smoothstep(.02,.2,d.y);
        vec3 cc=uSunCol*(hg(c,.65)*1.5+.05)+amb*.2; vec3 bg=mix(sky,cc,ci*.55); float Tc=1.-ci*.35;
        o=vec4(bg*T+C,T*Tc); }`);
    pBlend = GL.program('sky-blend', null, /* glsl */`in vec2 vUV; uniform sampler2D uA; uniform float uK; out vec4 o; void main(){ vec4 c=textureLod(uA,vUV,0.); o=vec4(c.rgb,1.); o=c; }`);
    pSH = GL.program('sky-sh', null, /* glsl */`in vec2 vUV; uniform sampler2D uA; uniform float uLod; out vec4 o; void main(){ o=textureLod(uA,vUV,uLod); }`);

    Sky.trans = GL.texture(256, 64, { fmt: 'rgba16f' }); fTrans = GL.fbo([Sky.trans]);
    Sky.ms = GL.texture(32, 32, { fmt: 'rgba16f' }); fMS = GL.fbo([Sky.ms]);
    Sky.view = GL.texture(384, 192, { fmt: 'rgba16f', wrap: 'repeatS' }); fView = GL.fbo([Sky.view]);
    Sky.env = GL.texture(Sky.W, Sky.H, { fmt: 'rgba16f', wrap: 'repeatS', mips: true }); fEnv = GL.fbo([Sky.env]);
    back = GL.texture(Sky.W, Sky.H, { fmt: 'rgba16f', wrap: 'repeatS', mips: true }); fBack = GL.fbo([back]);
    fSH = GL.fbo([GL.texture(64, 32, { fmt: 'rgba32f', filter: 'nearest' })]);
  };

  // start baking a new sky; cfg = {dir, haze, cover, cirrus, seed, night}
  Sky.start = function (cfg) {
    const s = V.norm(cfg.dir), T = sunTrans(s[1], cfg.haze);
    const moon = cfg.night || 0, k = moon ? .02 : 1;
    job = { cfg, dir: s, col: T.map((x) => x * E0 * k), tile: 0, stage: 0, blend: 0, k };
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    GL.bind(fTrans); pTrans.use({ uHaze: cfg.haze }).draw();
    GL.bind(fMS); pMS.use({ uHaze: cfg.haze, uTrans: Sky.trans }).draw();
    GL.bind(fView); pView.use({ uHaze: cfg.haze, uTrans: Sky.trans, uMS: Sky.ms, uSun: s }).draw();
  };
  Sky.busy = () => !!job;
  Sky.progress = () => job ? (job.stage === 0 ? job.tile / 64 : 1) : 1;

  function readSH() {
    GL.bind(fSH); pSH.use({ uA: back, uLod: Math.log2(Sky.W / 64) }).draw();
    const px = new Float32Array(64 * 32 * 4); gl.readPixels(0, 0, 64, 32, gl.RGBA, gl.FLOAT, px);
    const sh = new Float64Array(27), acc = (d, c, w) => {
      const [x, y, z] = d, b = [.282095, .488603 * y, .488603 * z, .488603 * x, 1.092548 * x * y, 1.092548 * y * z, .315392 * (3 * z * z - 1), 1.092548 * x * z, .546274 * (x * x - y * y)];
      for (let i = 0; i < 9; i++) for (let k = 0; k < 3; k++) sh[i * 3 + k] += b[i] * c[k] * w;
    };
    let avg = [0, 0, 0], wa = 0;
    for (let j = 0; j < 32; j++) {
      const v = (j + .5) / 32, e = v * v * Math.PI / 2, de = 2 * v / 32 * Math.PI / 2, w = Math.cos(e) * de * 2 * Math.PI / 64;
      for (let i = 0; i < 64; i++) {
        const a = ((i + .5) / 64 - .5) * 2 * Math.PI, o = (j * 64 + i) * 4, c = [px[o], px[o + 1], px[o + 2]].map((q) => Math.min(q, 40));
        acc([Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e)], c, w); for (let k = 0; k < 3; k++) avg[k] += c[k] * w * Math.sin(e); wa += w * Math.sin(e);
      }
    }
    // light bounced up from the sea fills the lower hemisphere with teal
    const s = job.dir[1], up = avg.map((x, k) => (x / wa * .55 + job.col[k] * Math.max(0, s) * .1) * [.09, .2, .23][k]);
    for (let j = 0; j < 16; j++) for (let i = 0; i < 32; i++) { const y = -(j + .5) / 16, r = Math.sqrt(1 - y * y), a = i / 32 * 2 * Math.PI; acc([r * Math.cos(a), y, r * Math.sin(a)], up, 2 * Math.PI / 512); }
    // cosine convolution, stored so irradiance/pi is a plain dot product
    const A = [1, 2 / 3, 2 / 3, 2 / 3, .25, .25, .25, .25, .25]; for (let i = 0; i < 9; i++) for (let k = 0; k < 3; k++) sh[i * 3 + k] *= A[i];
    return { sh: Float32Array.from(sh), zen: avg.map((x) => x / wa) };
  }

  // run a few tiles of the bake; returns true when a new sky has fully landed
  Sky.step = function (tiles, instant) {
    if (!job) return false;
    const { cfg } = job; gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    if (job.stage === 0) {
      GL.bind(fBack); pBake.use({ uView: Sky.view, uNoise: S.Tex.noise3, uSun: job.dir, uSunCol: job.col.map((x) => x / job.k), uCover: cfg.cover, uSeed: cfg.seed || 0, uCirrus: cfg.cirrus ?? .5, uRes: [Sky.W, Sky.H] });
      const tw = Sky.W / 16, th = Sky.H / 4; gl.enable(gl.SCISSOR_TEST);
      for (let i = 0; i < tiles && job.tile < 64; i++, job.tile++) { gl.scissor((job.tile % 16) * tw, Math.floor(job.tile / 16) * th, tw, th); pBake.draw(); }
      gl.disable(gl.SCISSOR_TEST);
      if (job.tile < 64) return false;
      GL.mips(back); const r = readSH(); job.sh = r.sh; job.zen = r.zen; job.stage = 1; job.from = { dir: Sky.sunDir, col: Sky.sunCol, sh: Sky.sh.slice(), night: Sky.night, k: Sky.k ?? 1 };
      if (!instant) return false;
    }
    // cross-fade into the live panorama
    const n = instant ? 1 : 45; job.blend++;
    const a = 1 / (n - job.blend + 1), t = S.smooth(0, 1, job.blend / n);
    GL.bind(fEnv); if (a < 1) { gl.enable(gl.BLEND); gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA); gl.blendColor(0, 0, 0, a); }
    pBlend.use({ uA: back, uK: 1 }).draw(); gl.disable(gl.BLEND); GL.mips(Sky.env);
    Sky.sunDir = V.norm(V.mix(job.from.dir, job.dir, t)); Sky.sunCol = V.mix(job.from.col, job.col, t); Sky.k = mix(job.from.k, job.k, t);
    Sky.night = mix(job.from.night, cfg.night || 0, t); Sky.sh = job.sh.map((x, i) => mix(job.from.sh[i], x * job.k, t)); Sky.zen = job.zen.map((x) => x * job.k);
    Sky.cfg = cfg;
    if (job.blend >= n) { job = null; return true; }
    return false;
  };

  // irradiance / pi from the SH coefficients
  Sky.shGLSL = /* glsl */`uniform vec3 uSH[9]; vec3 ambient(vec3 n){ return max(vec3(0.),uSH[0]*.282095+.488603*(uSH[1]*n.y+uSH[2]*n.z+uSH[3]*n.x)+1.092548*(uSH[4]*n.x*n.y+uSH[5]*n.y*n.z+uSH[7]*n.x*n.z)+uSH[6]*.315392*(3.*n.z*n.z-1.)+uSH[8]*.546274*(n.x*n.x-n.y*n.y)); }`;
  S.Sky = Sky;
})(window.SURF);
