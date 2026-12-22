// post.js - lens and film: bloom, sun shafts, eye adaptation, water on the lens, tone mapping, grain, FXAA.
'use strict';
(function (S) {
  const GL = S.GL;
  const Post = { wet: 0, wetTime: 0, under: 0, fade: 0, grade: { sat: 1.32, con: 1.34, gain: [1, 1, 1] }, bloom: .045, shafts: 1, speed: 0 };
  let gl, pDown, pUp, pShaft, pLum, pFinal, pFXAA, mips = [], shaft, lum, lumI = 0, ldr, W = 0, H = 0;

  Post.init = function () {
    gl = GL.gl;
    pDown = GL.program('bloom-down', null, /* glsl */`in vec2 vUV; uniform sampler2D uA; uniform vec2 uPx; uniform float uFirst; out vec4 o;
      vec3 s(float x,float y){ return min(textureLod(uA,vUV+vec2(x,y)*uPx,0.).rgb,vec3(120.)); } float k(vec3 c){ return 1./(1.+max(c.r,max(c.g,c.b))*uFirst); }
      void main(){ vec3 a=s(-2.,2.),b=s(0.,2.),c=s(2.,2.),d=s(-2.,0.),e=s(0.,0.),f=s(2.,0.),g=s(-2.,-2.),h=s(0.,-2.),i=s(2.,-2.),j=s(-1.,1.),l=s(1.,1.),m=s(-1.,-1.),n=s(1.,-1.);
        vec3 q0=(j+l+m+n)*.25,q1=(a+b+d+e)*.25,q2=(b+c+e+f)*.25,q3=(d+e+g+h)*.25,q4=(e+f+h+i)*.25; float w0=.5*k(q0),w1=.125*k(q1),w2=.125*k(q2),w3=.125*k(q3),w4=.125*k(q4);
        o=vec4((q0*w0+q1*w1+q2*w2+q3*w3+q4*w4)/(w0+w1+w2+w3+w4),1.); }`);
    pUp = GL.program('bloom-up', null, /* glsl */`in vec2 vUV; uniform sampler2D uA; uniform vec2 uPx; uniform float uK; out vec4 o;
      vec3 s(float x,float y){ return textureLod(uA,vUV+vec2(x,y)*uPx,0.).rgb; }
      void main(){ o=vec4((s(-1.,1.)+s(1.,1.)+s(-1.,-1.)+s(1.,-1.)+2.*(s(0.,1.)+s(0.,-1.)+s(1.,0.)+s(-1.,0.))+4.*s(0.,0.))/16.,uK); }`);
    pShaft = GL.program('shafts', null, /* glsl */`in vec2 vUV; uniform sampler2D uA,uZ; uniform vec2 uSunP; uniform float uAsp; out vec4 o;
      void main(){ vec2 d=uSunP-vUV; float j=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715)))); vec3 c=vec3(0.); float w=1.,ws=0.;
        for(int i=0;i<28;i++){ vec2 u=vUV+d*(float(i)+j)/28.*.92; vec3 q=textureLod(uA,u,0.).rgb; float z=textureLod(uZ,u,0.).r; vec2 r=(u-uSunP)*vec2(uAsp,1.); float near=exp(-dot(r,r)*7.); q=max(vec3(0.),q-1.2)*near*smoothstep(.9995,.99995,z); c+=min(q,vec3(14.))*w; ws+=w; w*=.965; } o=vec4(c/ws,1.); }`);
    pLum = GL.program('exposure', null, /* glsl */`uniform sampler2D uA,uPrev; uniform float uK,uLod; uniform vec2 uLim; out vec4 o;
      void main(){ float s=0.,w=0.; for(int y=0;y<8;y++)for(int x=0;x<12;x++){ vec2 u=(vec2(x,y)+.5)/vec2(12.,8.); vec3 c=textureLod(uA,u,0.).rgb; float l=log(max(1e-4,dot(c,vec3(.2126,.7152,.0722)))); vec2 q=u-vec2(.5,.45); float g=exp(-dot(q,q)*3.); s+=l*g; w+=g; }
        float t=clamp(exp(s/w),uLim.x,uLim.y), p=texelFetch(uPrev,ivec2(0),0).r; o=vec4(p<=0.?t:mix(p,t,uK)); }`);
    pFinal = GL.program('final', null, S.Tex.NOISE.split('vec2 worley(')[0] + /* glsl */`in vec2 vUV; uniform sampler2D uA,uB,uS,uL; uniform vec2 uRes; uniform float uTime,uWet,uBloom,uShaft,uExp,uFade,uUnder,uSpeed,uSat,uCon; uniform vec3 uLift,uGain,uWB; out vec4 o;
      // rain on glass: static beads plus drops that run and leave a trail
      vec3 n13(float p){ vec3 q=fract(vec3(p)*vec3(.1031,.11369,.13787)); q+=dot(q,q.yzx+19.19); return fract(vec3((q.x+q.y)*q.z,(q.x+q.z)*q.y,(q.y+q.z)*q.x)); }
      float saw(float b,float t){ return smoothstep(0.,b,t)*smoothstep(1.,b,t); }
      vec2 run(vec2 uv,float t){ vec2 U=uv; uv.y+=t*.6; vec2 a=vec2(5.,1.),g=a*2.; vec2 id=floor(uv*g); float cs=n13(id.x*17.1).x; uv.y+=cs; id=floor(uv*g); vec3 n=n13(id.x*35.2+id.y*2376.1); vec2 st=fract(uv*g)-vec2(.5,0.); float x=n.x-.5; float y=U.y*20.; float wig=sin(y+sin(y)); x+=wig*(.5-abs(x))*(n.z-.5); x*=.7; float ti=fract(t*.8+n.z); y=(saw(.85,ti)-.5)*.9+.5; vec2 p=vec2(x,y); float d=length((st-p)*a.yx); float m=smoothstep(.36,0.,d); float r=sqrt(smoothstep(1.,y,st.y)); float cd=abs(st.x-x); float tr=smoothstep(.21*r,.12*r*r,cd); float tf=smoothstep(-.02,.02,st.y-y); tr*=tf*r*r; y=fract(U.y*10.)+(st.y-.5); float dd=length(st-vec2(x,y)); float dr=smoothstep(.3,0.,dd); return vec2(m+dr*r*tf,tr); }
      float beads(vec2 uv,float t){ uv*=26.; vec2 id=floor(uv); uv=fract(uv)-.5; vec3 n=n13(id.x*107.45+id.y*3543.654); vec2 p=(n.xy-.5)*.7; float d=length(uv-p); return smoothstep(.32,0.,d)*fract(n.z*10.)*saw(.025,fract(t*.35+n.z)); }
      float drops(vec2 uv,float t,float a){ return smoothstep(.3,1.,beads(uv,t)*smoothstep(-.4,1.,a)+run(uv,t).x*smoothstep(.2,.7,a)+run(uv*1.65,t).x*smoothstep(0.,.5,a)); }
      vec3 agx(vec3 c){ // AgX display transform (minimal fit)
        c=mat3(.842479062253094,.0423282422610123,.0423756549057051,.0784335999999992,.878468636469772,.0784336,.0792237451477643,.0791661274605434,.879142973793104)*c; c=clamp((log2(max(c,1e-10))+12.47393)/16.5,0.,1.); vec3 x2=c*c,x4=x2*x2; c=15.5*x4*x2-40.14*x4*c+31.96*x4-6.868*x2*c+.4298*x2+.1191*c-.00232;
        float l=dot(c,vec3(.2126,.7152,.0722)); c=pow(max(c*uGain+uLift*(1.-c),0.),vec3(uCon)); c=l+uSat*(c-l);
        return mat3(1.19687900512017,-.0528968517574562,-.0529716355144438,-.0980208811401368,1.15190312990417,-.0980434501171241,-.0990297440797205,-.0989611768448433,1.15107367264116)*c; }
      void main(){ vec2 uv=vUV, c=uv-.5; float asp=uRes.x/uRes.y; vec2 off=vec2(0.);
        if(uWet>.002){ vec2 q=c*vec2(asp,1.)*.72; float t=uTime*.32, d=drops(q,t,uWet); vec2 e=vec2(.0018,0.); off=vec2(drops(q+e,t,uWet)-d,drops(q+e.yx,t,uWet)-d)*.55; }
        if(uUnder>0.) off+=uUnder*.006*vec2(sin(uv.y*21.+uTime*2.6),cos(uv.x*17.+uTime*2.1));
        uv+=off; float r2=dot(c,c); vec2 ca=c*r2*(.0045+.012*uSpeed);
        vec3 h=vec3(textureLod(uA,uv-ca,0.).r,textureLod(uA,uv,0.).g,textureLod(uA,uv+ca,0.).b);
        if(uSpeed>.01){ vec3 a=h; float w=1.; for(int i=1;i<7;i++){ vec2 u=uv-c*r2*float(i)*.012*uSpeed; a+=textureLod(uA,u,0.).rgb; w+=1.; } h=mix(h,a/w,smoothstep(.05,.45,r2)); }
        vec3 b=textureLod(uB,uv,0.).rgb; h=mix(h,b,uBloom+.25*smoothstep(0.,.02,length(off))*uWet); h+=textureLod(uS,uv,0.).rgb*uShaft;
        h*=uExp/max(1e-4,texelFetch(uL,ivec2(0),0).r); h*=mix(1.,smoothstep(1.05,.18,r2*1.55),.55);
        vec3 col=agx(h*uWB); col=clamp(col,0.,1.); col=pow(col,vec3(1.));
        float g=fract(52.9829189*fract(dot(gl_FragCoord.xy+fract(uTime*7.31)*vec2(97.,61.),vec2(.06711056,.00583715)))); float g2=fract(sin(dot(gl_FragCoord.xy+fract(uTime)*311.,vec2(12.9898,78.233)))*43758.5453); col+=(g+g2-1.)*.016*(1.-.6*col.g);
        o=vec4(mix(col,vec3(.008,.03,.04),uFade),dot(col,vec3(.299,.587,.114))); }`);
    pFXAA = GL.program('fxaa', null, /* glsl */`in vec2 vUV; uniform sampler2D uA; uniform vec2 uPx; uniform float uSharp; out vec4 o;
      vec4 T(vec2 u){ return textureLod(uA,u,0.); }
      void main(){ vec4 m=T(vUV); float M=m.a,n=T(vUV+vec2(0.,uPx.y)).a,s=T(vUV-vec2(0.,uPx.y)).a,e=T(vUV+vec2(uPx.x,0.)).a,w=T(vUV-vec2(uPx.x,0.)).a; float hi=max(M,max(max(n,s),max(e,w))),lo=min(M,min(min(n,s),min(e,w))),r=hi-lo;
        vec3 sh=m.rgb*(1.+4.*uSharp)-uSharp*(T(vUV+vec2(0.,uPx.y)).rgb+T(vUV-vec2(0.,uPx.y)).rgb+T(vUV+vec2(uPx.x,0.)).rgb+T(vUV-vec2(uPx.x,0.)).rgb);
        if(r<max(.04,hi*.13)){ o=vec4(sh,1.); return; }
        float ne=T(vUV+uPx).a,sw=T(vUV-uPx).a,nw=T(vUV+vec2(-uPx.x,uPx.y)).a,se=T(vUV+vec2(uPx.x,-uPx.y)).a; float sub=clamp(abs((2.*(n+s+e+w)+ne+nw+se+sw)/12.-M)/r,0.,1.); sub=smoothstep(0.,1.,sub); sub=sub*sub*.7;
        float eh=abs(n+s-2.*M)*2.+abs(ne+se-2.*e)+abs(nw+sw-2.*w), ev=abs(e+w-2.*M)*2.+abs(ne+nw-2.*n)+abs(se+sw-2.*s); bool H=eh>=ev; float a=H?n:e,b=H?s:w; float ga=abs(a-M),gb=abs(b-M); float st=H?uPx.y:uPx.x; if(ga<gb) st=-st; float la=.5*(M+(ga<gb?b:a)); float gr=max(ga,gb)*.25;
        vec2 u=vUV+(H?vec2(0.,st*.5):vec2(st*.5,0.)),d=H?vec2(uPx.x,0.):vec2(0.,uPx.y),u1=u-d,u2=u+d; float l1=T(u1).a-la,l2=T(u2).a-la; bool d1=abs(l1)>=gr,d2=abs(l2)>=gr; for(int i=0;i<9;i++){ float k=i<3?1.:i<6?2.:4.; if(!d1){ u1-=d*k; l1=T(u1).a-la; d1=abs(l1)>=gr; } if(!d2){ u2+=d*k; l2=T(u2).a-la; d2=abs(l2)>=gr; } if(d1&&d2) break; }
        float x1=H?vUV.x-u1.x:vUV.y-u1.y,x2=H?u2.x-vUV.x:u2.y-vUV.y; float mn=min(x1,x2),po=.5-mn/(x1+x2); bool ok=((M-la)<0.)!=((x1<x2?l1:l2)<0.); float f=max(ok?po:0.,sub); vec2 q=vUV+(H?vec2(0.,f*st):vec2(f*st,0.)); o=vec4(T(q).rgb,1.); }`);
    lum = [0, 1].map(() => { const t = GL.texture(1, 1, { fmt: 'rgba16f', filter: 'nearest' }); const f = GL.fbo([t]); GL.bind(f); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); return { t, f }; });
  };

  Post.resize = function (w, h) {
    if (w === W && h === H) return; W = w; H = h;
    mips.forEach((m) => { GL.free(m.t); gl.deleteFramebuffer(m.f.id); }); mips = []; let mw = w, mh = h;
    for (let i = 0; i < 7; i++) { mw = Math.max(2, mw >> 1); mh = Math.max(2, mh >> 1); const t = GL.texture(mw, mh, { fmt: 'rgba16f' }); mips.push({ t, f: GL.fbo([t]) }); if (mh <= 8) break; }
    for (const x of [shaft, ldr]) if (x) { GL.free(x.t); gl.deleteFramebuffer(x.f.id); }
    shaft = (() => { const t = GL.texture(Math.max(2, w >> 2), Math.max(2, h >> 2), { fmt: 'rgba16f' }); return { t, f: GL.fbo([t]) }; })();
    ldr = (() => { const t = GL.texture(w, h, { fmt: 'rgba8' }); return { t, f: GL.fbo([t]) }; })();
  };
  Post.adaptNow = false;

  // hdr: scene colour, z: scene depth, sunP: sun in uv (or null), out size in px
  Post.run = function (hdr, z, F, outW, outH, dt) {
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
    let src = hdr; pDown.use();
    mips.forEach((m, i) => { GL.bind(m.f); pDown.set({ uA: src, uPx: [1 / src.w, 1 / src.h], uFirst: i === 0 ? 1 : 0 }); pDown.draw(); src = m.t; });
    // exposure looks at the scene before the bloom chain is recombined
    const lm = mips[Math.min(mips.length - 1, 4)].t, a = lum[lumI], b = lum[1 - lumI]; GL.bind(b.f);
    pLum.use({ uA: lm, uPrev: a.t, uK: Post.adaptNow ? 1 : 1 - Math.exp(-dt * 1.6), uLim: F.lumLim }).draw(); lumI = 1 - lumI; Post.adaptNow = false;
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); pUp.use();
    for (let i = mips.length - 2; i >= 0; i--) { GL.bind(mips[i].f); pUp.set({ uA: mips[i + 1].t, uPx: [1 / mips[i + 1].t.w, 1 / mips[i + 1].t.h], uK: .62 }); pUp.draw(); }
    gl.disable(gl.BLEND);
    GL.bind(shaft.f); if (F.sunP) pShaft.use({ uA: mips[0].t, uZ: z, uSunP: F.sunP, uAsp: outW / outH }).draw(); else { gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); }
    const g = Post.grade || {}; const fx = Post.fxaa !== false;
    if (fx) GL.bind(ldr.f); else { GL.bind(null); gl.viewport(0, 0, outW, outH); }
    pFinal.use({ uA: hdr, uB: mips[0].t, uS: shaft.t, uL: lum[lumI].t, uRes: [outW, outH], uTime: F.uTime % 997, uWet: Post.wet, uBloom: Post.bloom, uShaft: .22 * Post.shafts * (F.sunK ?? 1), uExp: F.exposure, uFade: Post.fade, uUnder: Post.under, uSpeed: Post.speed,
      uSat: g.sat ?? 1.32, uCon: g.con ?? 1.34, uLift: g.lift || [0, 0, 0], uGain: g.gain || [1, 1, 1], uWB: F.wb || [1, 1, 1] }).draw();
    if (fx) { GL.bind(null); gl.viewport(0, 0, outW, outH); pFXAA.use({ uA: ldr.t, uPx: [1 / ldr.t.w, 1 / ldr.t.h], uSharp: .1 }).draw(); }
  };
  S.Post = Post;
})(window.SURF);
