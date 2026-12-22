// textures.js - every texture in the game is computed here, once, at start-up.
'use strict';
(function (S) {
  const GL = S.GL;
  const T = S.Tex = {};

  // hashing + tileable gradient / cellular noise, shared by several generators
  const NOISE = /* glsl */`
  uvec3 pcg3(uvec3 v){ v=v*1664525u+1013904223u; v.x+=v.y*v.z; v.y+=v.z*v.x; v.z+=v.x*v.y; v^=v>>16u; v.x+=v.y*v.z; v.y+=v.z*v.x; v.z+=v.x*v.y; return v; }
  vec3 h3(ivec3 p){ return vec3(pcg3(uvec3(p+ivec3(4096))))*(1./4294967295.); }
  ivec3 md(ivec3 p,ivec3 m){ return ((p%m)+m)%m; }
  float perlin(vec3 p,ivec3 per){ ivec3 i=ivec3(floor(p)); vec3 f=fract(p),u=f*f*f*(f*(f*6.-15.)+10.); float r[8];
    for(int k=0;k<8;k++){ ivec3 o=ivec3(k&1,(k>>1)&1,k>>2); vec3 g=h3(md(i+o,per))*2.-1.; r[k]=dot(g,f-vec3(o)); }
    return mix(mix(mix(r[0],r[1],u.x),mix(r[2],r[3],u.x),u.y),mix(mix(r[4],r[5],u.x),mix(r[6],r[7],u.x),u.y),u.z); }
  // x: F1, y: F2
  vec2 worley(vec3 p,ivec3 per){ ivec3 i=ivec3(floor(p)); vec3 f=fract(p); vec2 d=vec2(9.);
    for(int z=-1;z<=1;z++)for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){ ivec3 o=ivec3(x,y,z); vec3 q=vec3(o)+h3(md(i+o,per))-f; float e=dot(q,q); if(e<d.x){d.y=d.x;d.x=e;}else if(e<d.y)d.y=e; }
    return sqrt(d); }
  vec2 worley2(vec2 p,int per,int seed){ ivec2 i=ivec2(floor(p)); vec2 f=fract(p); vec2 d=vec2(9.);
    for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){ ivec2 o=ivec2(x,y); vec2 q=vec2(o)+h3(md(ivec3(i+o,seed),ivec3(per,per,997))).xy-f; float e=dot(q,q); if(e<d.x){d.y=d.x;d.x=e;}else if(e<d.y)d.y=e; }
    return sqrt(d); }
  float fbm(vec3 p,ivec3 per,int oct){ float a=.5,s=0.; for(int i=0;i<oct;i++){ s+=a*perlin(p,per); p*=2.; per*=2; a*=.5; } return s; }
  `;
  T.NOISE = NOISE;

  T.create = function () {
    T.p3 = GL.program('noise3d', null, NOISE + /* glsl */`
      in vec2 vUV; uniform float uZ; out vec4 o;
      void main(){ vec3 p=vec3(vUV,uZ);
        float pe=fbm(p*4.,ivec3(4),5)*1.1+.5;
        float w1=1.-worley(p*4.,ivec3(4)).x,w2=1.-worley(p*8.,ivec3(8)).x,w3=1.-worley(p*16.,ivec3(16)).x,w4=1.-worley(p*32.,ivec3(32)).x;
        float wf=w1*.625+w2*.25+w3*.125, wd=w2*.625+w3*.25+w4*.125;
        float pw=clamp((pe-(wf-1.))/(1.-(wf-1.)),0.,1.);
        o=vec4(clamp(pw*wf*1.35-.05,0.,1.),clamp(wd,0.,1.),clamp(pe,0.,1.),clamp(fbm(p*8.+3.7,ivec3(8),4)*1.2+.5,0.,1.)); }`);
    // R: lace field (threshold it to grow holes)  G: bubbles  B: soft height  A: large patches
    T.pFoam = GL.program('foam-tex', null, NOISE + /* glsl */`
      in vec2 vUV; out vec4 o;
      void main(){ vec2 p=vUV;
        vec2 w=vec2(fbm(vec3(p*4.,.3),ivec3(4,4,7),5),fbm(vec3(p*4.,3.3),ivec3(4,4,7),5));
        vec2 w2=vec2(fbm(vec3(p*17.,1.3),ivec3(17,17,7),4),fbm(vec3(p*17.,5.3),ivec3(17,17,7),4));
        vec2 q=p+w*.11+w2*.02;
        vec2 a=worley2(q*7.,7,1), b=worley2(q*17.+w2*.5,17,2), c=worley2(q*41.+w2*.6,41,3), d=worley2(p*130.+w2*2.,130,4), e=worley2(q*83.,83,5);
        float ea=1.-smoothstep(0.,.5,a.y-a.x), eb=1.-smoothstep(0.,.5,b.y-b.x), ec=1.-smoothstep(0.,.55,c.y-c.x), ee=1.-smoothstep(0.,.6,e.y-e.x);
        float rid=1.-abs(fbm(vec3(q*6.,8.),ivec3(6,6,11),6))*3.2; float fb=fbm(vec3(p*5.+w*.6,4.),ivec3(5,5,9),7);
        float lace=ea*.25+a.x*.16+eb*.2+b.x*.08+ec*.13+ee*.07+clamp(rid,0.,1.)*.17+fb*.85;
        float bub=1.-smoothstep(.12,.6,d.x);
        float hgt=.5+.6*fbm(vec3(p*7.,2.),ivec3(7,7,5),7)+.10*(1.-e.x)+.07*(1.-c.x);
        float pat=.5+1.15*fbm(vec3(p*2.,6.),ivec3(2,2,13),6);
        o=vec4(clamp(lace*.62+.12,0.,1.),bub,clamp(hgt,0.,1.),clamp(pat,0.,1.)); }`);
    // reef seen through the water: rgb albedo, a height
    T.pReef = GL.program('reef-tex', null, NOISE + /* glsl */`
      in vec2 vUV; out vec4 o;
      void main(){ vec2 p=vUV; vec2 w=vec2(fbm(vec3(p*6.,.3),ivec3(6,6,7),5),fbm(vec3(p*6.,4.3),ivec3(6,6,7),5));
        float big=.5+1.3*fbm(vec3(p*3.+w*.3,1.),ivec3(3,3,9),5);
        vec2 c=worley2((p+w*.05)*26.,26,7), d=worley2((p+w*.03)*70.,70,8);
        float heads=(1.-smoothstep(.1,.62,c.x))*smoothstep(.38,.62,big), fine=1.-d.x;
        float rock=smoothstep(.36,.6,big+.18*(fine-.5));
        vec3 sand=vec3(.76,.70,.55)*(.86+.2*fbm(vec3(p*40.,2.),ivec3(40,40,3),3)+.1*sin((p.y*60.+w.x*9.)*6.2831853));
        vec3 coral=mix(vec3(.2,.19,.12),vec3(.38,.33,.2),fine); coral=mix(coral,vec3(.30,.22,.27),smoothstep(.55,.9,h3(ivec3(floor(p*26.),3)).x)*heads);
        o=vec4(mix(sand,coral*(.55+.7*fine),rock),rock*.5+heads*.35+fine*.15); }`);
    T.pCaustic = GL.program('caustic-tex', null, NOISE + /* glsl */`
      in vec2 vUV; out vec4 o;
      void main(){ vec2 p=vUV; vec2 w=vec2(fbm(vec3(p*4.,.7),ivec3(4,4,7),3),fbm(vec3(p*4.,2.7),ivec3(4,4,7),3));
        vec2 a=worley2(p*7.+w*1.1,7,21), b=worley2(p*13.+w*1.6,13,22);
        float e=pow(1.-smoothstep(0.,.42,a.y-a.x),2.2)+.55*pow(1.-smoothstep(0.,.4,b.y-b.x),2.);
        o=vec4(vec3(e),1.); }`);
  };

  // returns generator steps so the loader can spread them over frames
  T.steps = function () {
    const gl = GL.gl, out = [];
    const n3 = 128; T.noise3 = GL.texture(n3, n3, { fmt: 'rgba8', kind: '3d', depth: n3, wrap: 'repeat', mips: true });
    for (let z = 0; z < n3; z += 8) out.push(() => { T.p3.use(); for (let i = z; i < z + 8; i++) { const f = GL.fbo([{ tex: T.noise3, layer: i }]); GL.bind(f); T.p3.set({ uZ: (i + .5) / n3 }).draw(); gl.deleteFramebuffer(f.id); } });
    out.push(() => GL.mips(T.noise3));
    const flat = (key, prog, n, fmt = 'rgba8') => out.push(() => { T[key] = GL.texture(n, n, { fmt, wrap: 'repeat', mips: true, aniso: 8 }); const f = GL.fbo([T[key]]); GL.bind(f); prog.use().draw(); gl.deleteFramebuffer(f.id); GL.mips(T[key]); });
    flat('foam', T.pFoam, 1024);
    // equalise the lace so that thresholding at 1-c covers exactly the fraction c
    out.push(() => {
      const n = 1024, f = GL.fbo([T.foam]), px = new Uint8Array(n * n * 4); GL.bind(f); gl.readPixels(0, 0, n, n, gl.RGBA, gl.UNSIGNED_BYTE, px); gl.deleteFramebuffer(f.id);
      for (const ch of [0, 3]) { const h = new Float64Array(256); for (let i = ch; i < px.length; i += 4) h[px[i]]++; let c = 0; const m = h.map((x) => { c += x; return (c - x * .5) / (n * n) * 255; }); for (let i = ch; i < px.length; i += 4) px[i] = m[px[i]]; }
      gl.bindTexture(gl.TEXTURE_2D, T.foam.id); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, n, n, gl.RGBA, gl.UNSIGNED_BYTE, px); GL.mips(T.foam);
    });
    flat('reef', T.pReef, 1024); flat('caustic', T.pCaustic, 512);
    return out;
  };
})(window.SURF);
