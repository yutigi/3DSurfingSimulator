// ocean.js - real-time open-water simulation: four spectral cascades, inverse FFT on the GPU every frame.
// Produces displacement (choppy) + slopes with mip chains; slope variance is kept for distant glitter.
'use strict';
(function (S) {
  const GL = S.GL, N = 256, CAS = 4;
  const L = [263, 61, 14.3, 3.37];                       // patch sizes in metres, deliberately unrelated
  const Ocean = { N, CAS, L, chop: 1.0, wind: 1.0 };
  let gl, pEvolve, pFFT, pOut, h0, ping, pong, outF = [];

  // Directional spectrum per cascade: target RMS height, bearing (0 = toward shore -Z), spread, band limits
  const DEF = [
    { rms: .15, dir: 0.18, spread: 5, k0: 0, peak: .16 },        // leftover swell and lumps
    { rms: .046, dir: 2.72, spread: 1.4, k0: 2 * Math.PI / 61 * 5, peak: .8 },
    { rms: .0125, dir: 2.95, spread: .9, k0: 2 * Math.PI / 14.3 * 5, peak: 3.2 },   // offshore wind ripples
    { rms: .0021, dir: 3.05, spread: .7, k0: 2 * Math.PI / 3.37 * 5, peak: 13 },
  ];

  Ocean.init = function () {
    gl = GL.gl;
    pEvolve = GL.program('fft-evolve', null, /* glsl */`
      uniform sampler2D uH0; uniform float uTime; uniform vec4 uL;
      layout(location=0) out vec4 a; layout(location=1) out vec4 b;
      void main(){
        ivec2 q=ivec2(gl_FragCoord.xy); int c=q.x/${N}; ivec2 n=ivec2(q.x%${N},q.y);
        vec2 k=vec2(n.x<${N / 2}?n.x:n.x-${N},n.y<${N / 2}?n.y:n.y-${N})*6.28318530718/uL[c];
        float kl=length(k); vec4 h=texelFetch(uH0,q,0);
        if(kl<1e-6){ a=b=vec4(0.); return; }
        float w=sqrt(9.81*kl*(1.+kl*kl/136900.)), s=sin(w*uTime), co=cos(w*uTime);
        vec2 H=vec2(h.x*co-h.y*s,h.x*s+h.y*co)+vec2(h.z*co+h.w*s,h.w*co-h.z*s);
        vec2 iH=vec2(-H.y,H.x), kn=k/kl;
        // two real fields per complex transform: A + iB
        vec2 Dx=iH*kn.x, Dz=iH*kn.y, Dy=H, Dxz=-H*k.x*kn.y, Sx=iH*k.x, Sz=iH*k.y, Dxx=-H*k.x*kn.x, Dzz=-H*k.y*kn.y;
        #define PACK(p,q) vec2(p.x-q.y,p.y+q.x)
        a=vec4(PACK(Dx,Dz),PACK(Dy,Dxz)); b=vec4(PACK(Sx,Sz),PACK(Dxx,Dzz));
      }`);
    // Stockham radix-2: no bit reversal, no butterfly texture
    pFFT = GL.program('fft-pass', null, /* glsl */`
      uniform sampler2D uA,uB; uniform int uSub; uniform bool uVert;
      layout(location=0) out vec4 a; layout(location=1) out vec4 b;
      void main(){
        ivec2 q=ivec2(gl_FragCoord.xy); int base=(q.x/${N})*${N}, i=uVert?q.y:q.x-base;
        int e=(i/uSub)*(uSub/2)+(i%(uSub/2)), o=e+${N / 2};
        ivec2 pe=uVert?ivec2(q.x,e):ivec2(base+e,q.y), po=uVert?ivec2(q.x,o):ivec2(base+o,q.y);
        float t=6.28318530718*float(i)/float(uSub); vec2 w=vec2(cos(t),sin(t));
        vec4 ae=texelFetch(uA,pe,0), ao=texelFetch(uA,po,0), be=texelFetch(uB,pe,0), bo=texelFetch(uB,po,0);
        #define CM(v) vec4(w.x*v.x-w.y*v.y,w.x*v.y+w.y*v.x,w.x*v.z-w.y*v.w,w.x*v.w+w.y*v.z)
        a=ae+CM(ao); b=be+CM(bo);
      }`);
    pOut = GL.program('fft-out', null, /* glsl */`
      uniform sampler2D uA,uB; uniform int uC; uniform float uChop;
      layout(location=0) out vec4 a; layout(location=1) out vec4 b;
      void main(){
        ivec2 q=ivec2(gl_FragCoord.xy)+ivec2(uC*${N},0); vec4 A=texelFetch(uA,q,0),B=texelFetch(uB,q,0);
        float J=(1.+uChop*B.z)*(1.+uChop*B.w)-uChop*uChop*A.w*A.w;
        a=vec4(uChop*A.x,A.z,uChop*A.y,J); b=vec4(B.xy,B.xy*B.xy);
      }`);

    const rand = S.rng(20240607), data = new Float32Array(N * CAS * N * 4);
    const amp = (c, kx, kz) => {
      const d = DEF[c], k = Math.hypot(kx, kz), k1 = c < CAS - 1 ? DEF[c + 1].k0 : 1e9;
      if (k < 1e-6 || k < d.k0 || k >= k1) return 0;
      const cs = -(kx * Math.sin(d.dir) - kz * Math.cos(d.dir)) / k;     // e^{i(kx+wt)} travels along -k
      const dirn = Math.pow(Math.max(0, .5 + .5 * cs), d.spread * 2) + .02;
      const x = d.peak / k;
      return Math.sqrt(Math.exp(-1.25 * x * x) * Math.pow(k, -4) * dirn) * Math.exp(-k * k * 4e-5);
    };
    Ocean.slopeVar = [];
    for (let c = 0; c < CAS; c++) {
      const re = new Float64Array(N * N), im = new Float64Array(N * N); let e = 0, sv = 0;
      const kOf = (i) => (i < N / 2 ? i : i - N) * 2 * Math.PI / L[c];
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const kx = kOf(x), kz = kOf(y), a = amp(c, kx, kz) * Math.SQRT1_2, i = y * N + x;
        re[i] = a * S.gauss(rand); im[i] = a * S.gauss(rand); const p = 2 * (re[i] ** 2 + im[i] ** 2); e += p; sv += p * (kx * kx + kz * kz);
      }
      const s = DEF[c].rms / Math.sqrt(e); Ocean.slopeVar.push(sv * s * s);
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const i = y * N + x, j = ((N - y) % N) * N + (N - x) % N, o = (y * N * CAS + c * N + x) * 4;
        data[o] = re[i] * s; data[o + 1] = im[i] * s; data[o + 2] = re[j] * s; data[o + 3] = -im[j] * s;
      }
    }
    h0 = GL.texture(N * CAS, N, { fmt: 'rgba32f', filter: 'nearest', data });
    const pair = () => { const t = [0, 1].map(() => GL.texture(N * CAS, N, { fmt: 'rgba32f', filter: 'nearest' })); return { t, f: GL.fbo(t) }; };
    ping = pair(); pong = pair();
    Ocean.disp = GL.texture(N, N, { fmt: 'rgba16f', kind: 'array', depth: CAS, mips: true, wrap: 'repeat', aniso: 4 });
    Ocean.slope = GL.texture(N, N, { fmt: 'rgba16f', kind: 'array', depth: CAS, mips: true, wrap: 'repeat', aniso: 8 });
    for (let c = 0; c < CAS; c++) outF.push(GL.fbo([{ tex: Ocean.disp, layer: c }, { tex: Ocean.slope, layer: c }]));
  };

  Ocean.update = function (time) {
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    GL.bind(ping.f); pEvolve.use({ uH0: h0, uTime: time, uL: L }).draw();
    let a = ping, b = pong; pFFT.use();
    for (let v = 0; v < 2; v++) for (let m = 2; m <= N; m <<= 1) {
      GL.bind(b.f); pFFT.set({ uA: a.t[0], uB: a.t[1], uSub: m, uVert: v }); pFFT.draw(); [a, b] = [b, a];
    }
    pOut.use({ uA: a.t[0], uB: a.t[1], uChop: Ocean.chop });
    for (let c = 0; c < CAS; c++) { GL.bind(outF[c]); pOut.set({ uC: c }); pOut.draw(); }
    GL.mips(Ocean.disp); GL.mips(Ocean.slope);
  };
  S.Ocean = Ocean;
})(window.SURF);
