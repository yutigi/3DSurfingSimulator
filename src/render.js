// render.js - frame graph: simulation -> shadows -> sky + solids -> water -> spray -> lens.
'use strict';
(function (S) {
  const GL = S.GL, { M, V } = S;
  const R = { scale: 1, samples: 4, w: 0, h: 0, near: .2, far: 42000, solids: [], casters: [], exposure: .34, fog: 1 / 9500, clarity: 1, glow: 0, calm: [1, 1, 1, 1], shadowRadius: 1.9, focus: [0, 0, 0] };
  let gl, pSky, T = {};

  R.init = function () {
    gl = GL.gl;
    pSky = GL.program('sky', /* glsl */`out vec2 vN; void main(){ vec2 p=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.); vN=p; gl_Position=vec4(p,1.,1.); }`, S.Sky.ENVMAP + /* glsl */`
      in vec2 vN; uniform sampler2D uEnv; uniform sampler3D uNoise; uniform mat4 uIVP; uniform vec3 uCam,uSun,uSunCol; uniform float uSkyK,uNight,uTime,uBlur; out vec4 o;
      vec3 h33(vec3 p){ p=fract(p*vec3(.1031,.1030,.0973)); p+=dot(p,p.yxz+33.33); return fract((p.xxy+p.yxx)*p.zyx); }
      void main(){ vec4 a=uIVP*vec4(vN,1.,1.); vec3 d=normalize(a.xyz/a.w-uCam); vec3 q=d; q.y=max(q.y,.0006); q=normalize(q); vec2 u=envUV(q);
        // a little domain noise keeps cloud edges crisp past the panorama's resolution
        float el=smoothstep(.03,.2,q.y); vec2 w=(vec2(textureLod(uNoise,q*9.,0.).g,textureLod(uNoise,q.zxy*9.,0.).g)-.5)*vec2(.0022,.004)*el; vec4 c=textureLod(uEnv,u+w,0.);
        if(uBlur>1e-4){ vec3 t1=normalize(cross(vec3(0.,1.,0.),q)),t2=cross(q,t1); c*=.5; float n=.5; for(int i=1;i<=22;i++){ float a=float(i)*2.39996,r=sqrt(float(i)/22.)*uBlur; vec3 e=q+t1*cos(a)*r+t2*sin(a)*r; e.y=max(e.y,.0006); c+=textureLod(uEnv,envUV(normalize(e)),1.); n+=1.; } c/=n; } // a long lens throws the clouds out of focus
        vec3 col=c.rgb*uSkyK;
        float cs=dot(d,uSun), an=acos(clamp(cs,-1.,1.)); float disc=smoothstep(.0060,.0042,an); vec3 sun=uSunCol*(disc*(uNight>.5?26.:950.)*(1.-.5*smoothstep(0.,.0048,an))+ (uNight>.5?.10:1.1)*exp(-an*90.)+.05*exp(-an*16.)); col+=sun*c.a*c.a*step(0.,d.y+.004);
        if(uNight>.01){ vec3 g=d*210., id=floor(g), r=h33(id); float st=smoothstep(.34,0.,length(fract(g)-.5-(r-.5)*.5))*step(.968,r.x)*(.35+.65*fract(r.y*17.))*(.75+.25*sin(uTime*(2.+5.*r.z)+r.y*40.)); vec3 g2=d*95.; vec3 r2=h33(floor(g2)+7.); st+=2.2*smoothstep(.2,0.,length(fract(g2)-.5-(r2-.5)*.5))*step(.988,r2.x);
          float mw=exp(-pow(dot(d,normalize(vec3(.35,.45,-.82)))*3.2,2.)); mw*=.35+1.3*textureLod(uNoise,d*1.3,0.).b*textureLod(uNoise,d*4.1,0.).b*2.; col+=uNight*(st*vec3(.8,.9,1.)*.16*(.7+.8*mw)+mw*vec3(.010,.012,.019))*c.a*smoothstep(-.02,.25,d.y); }
        o=vec4(min(col,vec3(900.)),0.); }`);
    // shadow map for the rider and board
    T.shadow = GL.texture(1024, 1024, { fmt: 'depth24', compare: true }); T.fShadow = GL.fbo([], T.shadow);
  };

  R.resize = function (cssW, cssH, dpr) {
    const cv = gl.canvas, ow = Math.max(2, Math.round(cssW * dpr)), oh = Math.max(2, Math.round(cssH * dpr));
    if (cv.width !== ow || cv.height !== oh) { cv.width = ow; cv.height = oh; }
    const w = Math.max(2, Math.round(ow * R.scale)), h = Math.max(2, Math.round(oh * R.scale));
    if (w === R.w && h === R.h && T.ms === R.samples) return; R.w = w; R.h = h;
    for (const k of ['cMS', 'zMS', 'hdr', 'scene', 'sceneZ']) if (T[k]) { T[k].rb ? gl.deleteRenderbuffer(T[k].id) : gl.deleteTexture(T[k].id); }
    for (const k of ['fMS', 'fHdr', 'fScene', 'fHdrZ', 'fSceneZ']) if (T[k]) gl.deleteFramebuffer(T[k].id);
    T.ms = R.samples; const n = Math.min(R.samples, GL.maxSamples);
    T.cMS = GL.renderbuffer(w, h, 'rgba16f', n); T.zMS = GL.renderbuffer(w, h, 'depth24', n); T.fMS = GL.fbo([T.cMS], T.zMS);
    T.hdr = GL.texture(w, h, { fmt: 'rgba16f' }); T.scene = GL.texture(w, h, { fmt: 'rgba16f' }); T.sceneZ = GL.texture(w, h, { fmt: 'depth24', filter: 'nearest' });
    T.fHdr = GL.fbo([T.hdr]); T.fScene = GL.fbo([T.scene]); T.fSceneZ = GL.fbo([T.scene], T.sceneZ);
    S.Post.resize(w, h);
  };

  // cam: {pos, view (mat4), fov (radians)}
  R.frame = function (cam, time, dt) {
    const { Sky, Water } = S; const asp = R.w / R.h;
    const P = M.persp(cam.fov, asp, R.near, R.far), VP = M.mul(P, cam.view), sun = Sky.sunDir;
    const sP = (() => { const q = [cam.pos[0] + sun[0] * 1000, cam.pos[1] + sun[1] * 1000, cam.pos[2] + sun[2] * 1000], c = [0, 1, 2, 3].map((r) => VP[r] * q[0] + VP[4 + r] * q[1] + VP[8 + r] * q[2] + VP[12 + r]); return c[3] > 0 ? [c[0] / c[3] * .5 + .5, c[1] / c[3] * .5 + .5] : null; })();
    // shadow camera hugs the rider
    const up = Math.abs(sun[1]) > .95 ? [1, 0, 0] : [0, 1, 0], sr = R.shadowRadius, LV = M.look(V.mad(R.focus, sun, 12), R.focus, up), LP = M.ortho(-sr, sr, -sr, sr, 2, 26), LVP = M.mul(LP, LV);
    const F = R.F = { uVP: VP, uView: cam.view, uCam: cam.pos, uSun: sun, uSunCol: Sky.sunCol, uTime: time, uSkyK: Sky.k ?? 1, uNight: Sky.night, uNF: [R.near, R.far], uRes: [R.w, R.h], uFogD: R.fog, uShadowM: LVP, uShadow: T.shadow, uSH: Sky.sh, uEnv: Sky.env,
      uScene: T.scene, uSceneZ: T.sceneZ, uBoard: R.focus, uCalm: R.calm, uGlow: R.glow, uClar: R.clarity, sunP: sP && sP[0] > -.4 && sP[0] < 1.4 && sP[1] > -.4 && sP[1] < 1.5 ? sP : null, sunK: 1, lumLim: R.lumLim || [.05, 4], exposure: R.exposure, P };
    // camera white balance: mostly neutralise the sun by day, keep the warmth when it is low
    { const c = Sky.sunCol, m = Math.max(c[0], c[1], c[2], 1e-4), k = (Sky.night > .5 ? .2 : .85) * S.smooth(.05, .42, sun[1]); F.wb = c.map((x) => Math.pow(Math.max(x / m, .2), -k)); const a = (F.wb[0] + F.wb[1] + F.wb[2]) / 3; F.wb = F.wb.map((x) => x / a); }

    gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.BLEND);
    GL.bind(T.fShadow); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
    if (R.casters.length) { gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 3); for (const d of R.casters) d(F, true); gl.disable(gl.POLYGON_OFFSET_FILL); }

    GL.bind(T.fMS); gl.disable(gl.DEPTH_TEST); gl.clear(gl.DEPTH_BUFFER_BIT);
    pSky.use({ ...F, uIVP: M.invert(VP), uNoise: S.Tex.noise3, uBlur: .0058 * S.smooth(.62, .22, cam.fov) }).draw();
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
    for (const d of R.solids) d(F, false);
    gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.depthMask(true);
    GL.blit(T.fMS, T.fSceneZ, gl.COLOR_BUFFER_BIT); GL.blit(T.fMS, T.fSceneZ, gl.DEPTH_BUFFER_BIT);
    GL.bind(T.fMS); if (!R.noWater) Water.draw(F);
    GL.blit(T.fMS, T.fHdr, gl.COLOR_BUFFER_BIT); GL.blit(T.fMS, T.fSceneZ, gl.DEPTH_BUFFER_BIT);
    if (S.Spray && !R.noSpray) { GL.bind(T.fHdr); gl.disable(gl.DEPTH_TEST); S.Spray.draw(F); }
    S.Post.run(T.hdr, T.sceneZ, F, gl.canvas.width, gl.canvas.height, dt);
  };
  S.Render = R;
})(window.SURF);
