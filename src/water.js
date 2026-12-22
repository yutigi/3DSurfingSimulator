// water.js - one continuous mesh from the horizon, through the tube, to the horizon.
// Shading: Fresnel reflection of the baked sky, light transmitted and scattered through the real thickness of
// the wave, a visible reef, foam that is carried by the flow, and a buffer the board draws its wake into.
'use strict';
(function (S) {
  const GL = S.GL, { Wave } = S;
  const PER = 1024;                                // world offsets wrap here, so every tiling below divides it
  const DYN = 768, DYN_M = PER / 25;               // wake buffer: 768 px over 40.96 m of moving water
  const Water = { DYN_M };
  let gl, pLight, pDyn, pWater, mesh, fLight, dyn, dynI = 0, prevC = null;

  const COMMON = /* glsl */`
  uniform sampler2DArray uWave; uniform float uXCurl,uSoft; 
  ${Wave.glsl}
  `;

  // ---- light transport through the wave, per (s, X) ------------------------------------------------------
  // For every surface point, walk the cross-section once and find: metres of water toward the sun starting just
  // inside and just outside the surface, thickness along the normal, and the open range of sky angles.
  const LIGHT_FS = COMMON + /* glsl */`
  uniform vec3 uSun; uniform vec2 uRes; layout(location=0) out vec4 a; layout(location=1) out vec4 b;
  const int N=132; const float S0=.05,S1=.965;
  float cr(vec2 a,vec2 b){ return a.x*b.y-a.y*b.x; }
  void main(){
    vec2 uv=(gl_FragCoord.xy-.5)/(uRes-1.); float s=uv.x, X=X_MID+X_K*sinh(XA0+(XA1-XA0)*uv.y);
    vec4 P4=wavePos(X,s); vec3 n3=waveNrm(X,s).xyz; vec2 P=vec2(-P4.x,P4.y), n=normalize(n3.zy), T=vec2(n.y,-n.x);
    float l2=max(.34,length(uSun.zy)); vec2 L=normalize(uSun.zy+vec2(0.,1e-4));
    // the ray drifts along the crest as it crosses the wave; follow it half way
    float Xr=X+clamp(uSun.x/l2,-1.5,1.5)*1.6;
    vec2 Pi=P-n*.03, Po=P+n*.05; float inL=0.,outL=0.,hits=0.,th=30.,fmin=0.,fmax=3.14159;
    vec2 A=vec2(0.); vec4 q0=wavePos(Xr,S0); A=vec2(-q0.x,q0.y);
    vec2 shift=P-vec2(-wavePos(Xr,s).x,wavePos(Xr,s).y); A+=shift;
    for(int i=1;i<=N;i++){
      float sj=S0+(S1-S0)*float(i)/float(N); vec4 q=wavePos(Xr,sj); vec2 B=vec2(-q.x,q.y)+shift, e=B-A; float sg=sign(cr(e,L));   // >0: leaving the water
      float d=cr(L,e); if(abs(d)>1e-6){
        vec2 w=A-Pi; float t=cr(w,e)/d,u=cr(w,L)/d; if(u>=0.&&u<1.&&t>1e-3) inL+=sg*t;
        w=A-Po; t=cr(w,e)/d; u=cr(w,L)/d; if(u>=0.&&u<1.&&t>1e-3){ outL+=sg*t; hits+=1.; } }
      d=cr(-n,e); if(abs(d)>1e-6){ vec2 w=A-Pi; float t=cr(w,e)/d,u=cr(w,-n)/d; if(u>=0.&&u<1.&&t>.02) th=min(th,t); }
      vec2 r=B-P; float rl=length(r); if(rl>.12){ float an=atan(dot(r,n),-dot(r,T)); if(abs(sj-s)>.012&&an>0.){ if(sj<s) fmin=max(fmin,an); else fmax=min(fmax,an); } }
      A=B; }
    a=vec4(clamp(inL/l2,0.,30.),clamp(outL/l2,0.,30.),hits>0.?0.:1.,min(th,20.));
    // openness toward the mouth of the tube lets extra light in
    float ao=clamp((cos(fmin)-cos(max(fmin,fmax)))*.5,0.,1.);
    b=vec4(fmin,max(fmin,fmax),ao,0.); }`;

  // ---- wake buffer: foam + surface dent in water-following coordinates ----------------------------------
  const DYN_FS = /* glsl */`
  in vec2 vUV; uniform sampler2D uPrev; uniform vec2 uC,uCp,uA,uB; uniform float uDt,uFoamAmt,uDent,uW,uSide,uT; out vec4 o;
  const float R=${DYN_M.toFixed(4)};
  void main(){
    vec2 m=vUV*R, d=m-uC; d-=R*round(d/R); vec2 M=uC+d; vec2 dp=M-uCp; 
    vec4 v=texture(uPrev,vUV); vec2 px=vec2(1./${DYN}.); vec4 av=(texture(uPrev,vUV+vec2(px.x,0.))+texture(uPrev,vUV-vec2(px.x,0.))+texture(uPrev,vUV+vec2(0.,px.y))+texture(uPrev,vUV-vec2(0.,px.y)))*.25;
    v=mix(v,av,vec4(.10,.22,.3,.1));
    if(max(abs(dp.x),abs(dp.y))>R*.5-.1) v=vec4(0.);
    v.r*=exp(-uDt*.42); v.r=max(0.,v.r-uDt*.02); v.g*=exp(-uDt*1.15); v.b*=exp(-uDt*2.4);
    vec2 ab=uB-uA, pa=M-uA; float L=length(ab);
    if(L>1e-4&&L<4.){ float t=clamp(dot(pa,ab)/(L*L),0.,1.); vec2 c=pa-ab*t; float r=length(c), sd=(ab.x*pa.y-ab.y*pa.x)/L;
      float core=exp(-r*r/(uW*uW)); float rim=exp(-pow((r-uW*1.55)/(uW*.55),2.)); float heavy=.5+.5*clamp(sd*uSide/uW,-1.,1.);
      v.r=max(v.r,uFoamAmt*(core*.75+rim*(.45+.75*heavy))); v.g=mix(v.g,-uDent,core*.8); v.g+=uDent*.42*rim*(.4+heavy)*(1.-core)*min(1.,uDt*30.); v.b=max(v.b,core); }
    o=v; }`;

  // ---- surface -------------------------------------------------------------------------------------------
  // far swell lines, steady in the travelling frame: next waves of the set behind, broken lines in front
  const SWELL_GLSL = /* glsl */`
  float hump(float d,float w){ float c=cosh(clamp(d/w,-9.,9.)); return 1./(c*c); }
  float swell(float X,float z,float xw,out float dz){ // height, slope along z
    float y=0.; dz=0.; if(z>26.||z<-60.){ for(int i=1;i<=7;i++){ float fi=float(i), c=fi*92.+9.*sin(fi*2.4)+10.*sin(xw*.006+fi*1.7), w=13.+fi*1.2, a=(2.05+.5*sin(fi*1.9+1.))*exp(-fi*.09)*(.72+.38*sin(xw*.0085+fi*2.6));
        float u=z-c,h=hump(u,w)*a; y+=h; dz+=-2.*h*tanh(clamp(u/w,-9.,9.))/w; }
      for(int i=1;i<=3;i++){ float fi=float(i), c=-(fi*88.+14.+8.*sin(xw*.011+fi)), w=7.+fi, a=.85*exp(-fi*.3); float u=z-c,h=hump(u,w)*a; y+=h; dz+=-2.*h*tanh(clamp(u/w,-9.,9.))/w; } }
    float f=smoothstep(26.,60.,z)+smoothstep(-60.,-90.,z); dz*=f; return y*f; }
  `;

  const VS = COMMON + SWELL_GLSL + /* glsl */`
  layout(location=0) in vec4 aG;           // X, s, extra distance beyond the baked section, grid spacing
  uniform mat4 uVP; uniform vec2 uMat,uOff[4]; uniform vec4 uL; uniform float uTime; uniform vec3 uBoard; uniform vec4 uCalm; uniform vec2 uDynC;
  uniform sampler2DArray uDisp; uniform sampler3D uNoise; uniform sampler2D uDyn;
  out vec3 vP; out vec3 vN; out vec4 vM; out vec4 vA; out vec2 vR;
  void main(){
    float X=aG.x,s=clamp(aG.y,0.,1.),ext=aG.z,sp=aG.w; vec4 p=wavePos(X,s), nf=waveNrm(X,s), ax=waveAux(X,s); vec3 n=nf.xyz;
    vec3 P=vec3(X,p.y,-p.x+ext); float v=p.z+ext, arc=ax.z+abs(ext); vec2 M=vec2(X,v);
    float dz,sw=swell(X,P.z,X+uXCurl,dz); P.y+=sw; if(abs(ext)>0.) n=normalize(vec3(0.,1.,0.)); n=normalize(n-vec3(0.,0.,dz)*n.y);
    vec3 eT=cross(vec3(1.,0.,0.),n)*p.w;
    // groomed face: long lumps are damped on the wave, ripples stay
    float near=1.-smoothstep(10.,30.,abs(P.z)), wall=1.-smoothstep(.45,.95,n.y); float bd=smoothstep(.8,3.2,length(P-uBoard));
    float w0=mix(1.,.3,near)*(1.-.8*wall)*uCalm.x, w1=mix(1.,.55,near)*(1.-.6*wall)*uCalm.y*mix(.25,1.,bd), w2=(1.-.35*wall)*uCalm.z*mix(.15,1.,bd);
    vec3 D=vec3(0.); vec4 lod=max(vec4(0.),log2(sp*256./uL)); 
    if(lod.x<7.) D+=w0*textureLod(uDisp,vec3(M/uL.x+uOff[0],0.),lod.x).xyz;
    if(lod.y<7.) D+=w1*textureLod(uDisp,vec3(M/uL.y+uOff[1],1.),lod.y).xyz;
    if(lod.z<6.) D+=w2*textureLod(uDisp,vec3(M/uL.z+uOff[2],2.),lod.z).xyz;
    float fold=ext==0.?smoothstep(.0,.07,abs(s-.5926))*smoothstep(0.,.05,abs(s-.7407)):1.; P+=vec3(1.,0.,0.)*D.x*mix(.4,1.,fold)+n*D.y*mix(.5,1.,fold)+eT*D.z*fold;
    // churning whitewater: rolls with the wave, not with the flow through it
    float tb=ax.x*smoothstep(0.,.12,nf.w); vec2 R=vec2(X+uMat.x,arc+uTime*2.1);
    if(tb>.01){ vec3 q=vec3(R*vec2(1.,.8),uTime*.9); float t0=textureLod(uNoise,q*.03125+.15,0.).b,t1=textureLod(uNoise,q*.125,0.).r,t2=textureLod(uNoise,q*.34375+.4,0.).r; float h=t1*1.25+t2*.6-.62+(t0-.5)*2.6; P+=n*tb*h*(1.15+1.5*t0); }
    vec2 dm=M+uMat-uDynC; dm-=1024.*round(dm/1024.); if(max(abs(dm.x),abs(dm.y))<${(DYN_M / 2 - .4).toFixed(3)}){ P+=n*textureLod(uDyn,(M+uMat)/${DYN_M.toFixed(4)},0.).g; }
    vP=P; vN=n; vM=vec4(M,p.w,s); vA=vec4(nf.w,ax.x,sw,ext); vR=R; gl_Position=uVP*vec4(P,1.); }`;

  const FS = () => S.Sky.ENVMAP + S.Sky.shGLSL + /* glsl */`
  in vec3 vP; in vec3 vN; in vec4 vM; in vec4 vA; in vec2 vR; layout(location=0) out vec4 oC;
  uniform vec3 uCam,uSun,uSunCol,uBoard; uniform vec2 uMat,uOff[4],uRes,uDynC,uNF; uniform vec4 uL,uCalm; uniform mat4 uVP,uShadowM; uniform float uTime,uXCurl,uSoft,uSkyK,uNight,uFogD,uGlow,uClar,uZW;
  uniform sampler2DArray uSlope,uLight; uniform sampler2D uEnv,uFoam,uReef,uCaustic,uDyn,uScene,uSceneZ,uHor; uniform float uLand; uniform sampler3D uNoise; uniform sampler2DShadow uShadow;
  const float XA0=${Wave.A0.toFixed(6)},XA1=${Wave.A1.toFixed(6)};
  vec3 envL(vec3 d,float l){ return textureLod(uEnv,envUV(d),l).rgb*uSkyK; }
  float lin(float d){ return 2.*uNF.y*uNF.x/((uNF.y+uNF.x)-(d*2.-1.)*(uNF.y-uNF.x)); }
  float hg(float c,float g){ return (1.-g*g)/(12.566*pow(max(1e-3,1.+g*g-2.*g*c),1.5)); }
  // white water sits in blue-green light from all around, not just under the sky
  vec3 foamSky(vec3 a){ return mix(vec3(dot(a,vec3(.25,.55,.20))),a,.55)*vec3(.88,1.05,1.03); }
  float turb(vec3 q){ return textureLod(uNoise,q*.125,0.).r*1.25+textureLod(uNoise,q*.34375+.4,0.).r*.5+textureLod(uNoise,q*1.03125+.7,0.).r*.13; }
  float shadow(vec3 p){ vec4 q=uShadowM*vec4(p,1.); q.xyz=q.xyz*.5+.5; if(any(lessThan(q.xyz,vec3(.01)))||any(greaterThan(q.xyz,vec3(.99)))) return 1.; float s=0.; vec2 px=vec2(1.4/1024.);
    for(int i=0;i<5;i++){ vec2 o=i==0?vec2(0.):vec2(i<3?-1.:1.,(i&1)==0?-1.:1.); s+=texture(uShadow,vec3(q.xy+o*px,q.z-.002)); } return s*.2; }
  void main(){
    vec3 toC=uCam-vP; float dist=length(toC); vec3 V=toC/dist, N0=normalize(vN); vec2 M=vM.xy; float X=vP.x, s=vM.w, sgn=vM.z;
    vec3 T0=normalize(cross(vec3(1.,0.,0.),N0)), B0=cross(N0,T0);           // B0 ~ +X, T0 = up the face
    float wall=1.-smoothstep(.35,.95,N0.y), nearW=1.-smoothstep(10.,30.,abs(vP.z));
    vec2 Mw=M+uMat;
    // ---- light through the wave
    vec2 lu=vec2(s,(asinh((clamp(X,-90.,140.)+5.)/7.)-XA0)/(XA1-XA0)); vec4 la=textureLod(uLight,vec3(lu,0.),0.), lb=textureLod(uLight,vec3(lu,1.),0.);
    float ex=smoothstep(0.,6.,abs(vA.w)); la=mix(la,vec4(0.,0.,1.,30.),ex); lb=mix(lb,vec4(0.,3.1416,1.,0.),ex);
    // once the tube has collapsed there is no hollow left, only white water lit from every side
    float brk=smoothstep(.17,.36,vA.y); la=mix(la,vec4(0.,0.,1.,30.),brk*.8); lb.z=mix(lb.z,.85,brk); lb.xy=mix(lb.xy,vec2(0.,3.1416),brk);
    // ---- normals from the simulation
    vec4 cw=vec4(mix(1.,.3,nearW)*(1.-.8*wall),mix(1.,.62,nearW)*(1.-.45*wall),1.-.25*wall,1.)*uCalm; vec2 sl=vec2(0.); float var=0.;
    vec2 gx=dFdx(M),gy=dFdy(M);
    for(int c=0;c<4;c++){ vec4 d=textureGrad(uSlope,vec3(M/uL[c]+uOff[c],float(c)),gx/uL[c],gy/uL[c]); sl+=cw[c]*d.xy; var+=cw[c]*cw[c]*max(0.,d.z+d.w-dot(d.xy,d.xy)); }
    // striations where the water is stretched up the wall and over the lip
    float str=wall*smoothstep(26.,6.,abs(X+2.))*smoothstep(90.,15.,dist); if(str>.01){ vec3 q=vec3(Mw.x*.40625,Mw.y*.03125,.2); float e=.06; float n0=textureLod(uNoise,q,0.).b+.45*textureLod(uNoise,q*vec3(3.,2.,1.)+.3,0.).b, n1=textureLod(uNoise,q+vec3(e*.40625,0.,0.),0.).b+.45*textureLod(uNoise,q*vec3(3.,2.,1.)+.3+vec3(e*1.21875,0.,0.),0.).b; sl.x+=(n1-n0)/e*.17*str; }
    sl.y*=sgn;
    // wake dent from the board
    vec4 dy=vec4(0.); vec2 dm=Mw-uDynC; dm-=1024.*round(dm/1024.); float din=1.-smoothstep(${(DYN_M / 2 - 3).toFixed(2)},${(DYN_M / 2 - .5).toFixed(2)},max(abs(dm.x),abs(dm.y)));
    if(din>0.){ vec2 u=Mw/${DYN_M.toFixed(4)}; float e=1.5/${DYN}.; dy=texture(uDyn,u)*din; float k=${(DYN / (DYN_M * 3)).toFixed(4)}; vec2 g=vec2(texture(uDyn,u+vec2(e,0.)).g-texture(uDyn,u-vec2(e,0.)).g,texture(uDyn,u+vec2(0.,e)).g-texture(uDyn,u-vec2(0.,e)).g)*k*din; sl+=g*vec2(1.,sgn)*1.1; }
    vec3 N=normalize(N0-B0*sl.x-T0*sl.y); bool under=!gl_FrontFacing&&dot(N0,V)<-.12&&brk<.5; if(under){ N=-N; N0=-N0; } else if(dot(N0,V)<.0){ N0=normalize(N0-V*dot(N0,V)*1.02); }
    if(dot(N,V)<.02) N=normalize(N+V*(.02-dot(N,V)));

    // ---- foam coverage
    float F=vA.x*exp(-abs(vA.w)*.05); vec4 pat=texture(uFoam,Mw/36.5714), pat2=texture(uFoam,Mw.yx/93.0909+.37);
    float front=smoothstep(4.,-3.,vP.z), behind=smoothstep(-2.,10.,vP.z);
    float calmF=smoothstep(.56,.95,pat.a*.55+pat2.a*.45)*mix(.12,.34,front)*smoothstep(400.,60.,abs(vP.z)); // leftovers of the last wave
    float trail=behind*smoothstep(-9.,-30.,X-vP.z*.35)*exp(-max(0.,vP.z-6.)/60.)*(.14+.56*pat.a*(.4+.6*pat2.a));
    float lines=0.; { float z=vP.z; for(int i=1;i<=3;i++){ float fi=float(i),c=-(fi*88.+14.+8.*sin((X+uXCurl)*.011+fi)); lines=max(lines,smoothstep(-9.,-2.,z-c)*(1.-smoothstep(0.,34.,z-c))*(1.05-.12*fi)); } lines*=(.15+.75*smoothstep(.35,.9,pat2.a*.7+pat.a*.4)); }
    float cov=max(max(F,trail),max(calmF,lines)); cov=max(cov,clamp(dy.r,0.,1.));
    float roll=max(smoothstep(.28,.20,s)*smoothstep(.01,.09,F),smoothstep(.55,.9,F)*(1.-smoothstep(1.,4.,vP.z)));
    vec2 Fm=mix(Mw,vR,step(.5,roll)); 
    vec4 f1=mix(texture(uFoam,Mw/3.7786),texture(uFoam,vR/3.7786),roll), f2=mix(texture(uFoam,Mw.yx/10.5567+.21),texture(uFoam,vR.yx/10.5567+.21),roll); float nk=1./sqrt(roll*roll+(1.-roll)*(1.-roll)); // cross-fade without losing contrast
    float strk=wall*(1.-roll)*smoothstep(.0,.045,abs(s-.5926)); vec2 Sm=Mw*vec2(1.,.1875); vec4 f3=textureGrad(uFoam,Sm/2.8764,gx*vec2(1.,.1875)/2.8764,gy*vec2(1.,.1875)/2.8764);
    float lace=mix(f1.r*.6+f2.r*.4,f3.r*.7+f2.r*.3,strk); lace=clamp((lace-.5)*1.3*nk+.5,0.,1.); lace+=(f1.g-.4)*.035*smoothstep(14.,3.,dist);
    float cc=clamp(cov,0.,1.), th=1.-cc; float w=mix(.05,.22,smoothstep(15.,160.,dist))+.10*cc; float fa=smoothstep(th-w,th+w,lace)*smoothstep(.0,.10,cc);
    fa*=mix(.62,1.,smoothstep(th,th+.45,lace)+cc*.6); fa=clamp(fa+.24*cc*smoothstep(th-.45,th,lace),0.,1.); fa=mix(fa,1.,max(smoothstep(.78,.98,cc),brk*.9));
    float aer=smoothstep(.12,1.,max(F,max(trail,dy.r*.85))); // bubbles under the surface

    // ---- view + sun geometry
    float NV=clamp(dot(N,V),0.,1.); float a2=2.*(var+2.2e-4); float sig=sqrt(var);
    float Fr=.02+.98*pow(1.-NV,5.*exp(-2.69*sig))/(1.+22.7*pow(sig,1.5));
    vec3 R=reflect(-V,N); float shd=shadow(vP+N0*.03); 
    float zone=smoothstep(110.,12.,abs(vP.z-4.)); vec3 K=mix(vec3(.36,.082,.040),vec3(.43,.104,.066),zone)*uClar, Ks=mix(vec3(.004,.013,.021),vec3(.030,.082,.088),zone)*uClar; Ks+=aer*vec3(.26,.31,.31);
    vec3 thrU=exp(-(K+.05)*la.y*.9); vec3 sunAt=uSunCol*mix(thrU*step(.001,la.y)*.8,vec3(1.),la.z)*shd; // direct sun reaching the outside of this point
    // ---- reflection: sky where the cross-section leaves it open, the wave itself elsewhere
    float ph=atan(dot(R,N0),-dot(R,T0)*(under?-1.:1.)); float lo=lb.x-.26*(1.-smoothstep(0.,.3,lb.x)), hi=lb.y+.26*smoothstep(2.84,3.14,lb.y), open=smoothstep(lo-.12,lo+.12,ph)*(1.-smoothstep(hi-.12,hi+.12,ph)); open=mix(open,1.,ex);
    float r2=length(R.yz)+1e-3; float esc=step(0.,R.x)*smoothstep(-1.6,1.6,X+R.x/r2*2.6)*(1.-smoothstep(0.,.4,R.z)*(1.-smoothstep(.3,.7,R.y))); open=max(open,esc);
    vec3 Rs=R; float below=smoothstep(.02,-.32,R.y); Rs.y=max(Rs.y,.004); Rs=normalize(Rs); float rl=clamp(log2(max(1.,sqrt(a2)*${(4096 / 6.283 * 1.6).toFixed(0)}.))-.5,0.,9.);
    vec3 sky=envL(Rs,rl);
    if(uLand>0.&&R.z<.1){ vec4 hz=textureLod(uHor,vec2(atan(Rs.z,Rs.x)*.15915494+.5,.5),0.); float el=Rs.y/max(.05,length(Rs.xz)), bl=.012+sig*.9; float k=smoothstep(hz.r+bl,hz.r-bl*.6,el)*step(.001,hz.r)*uLand; vec3 land=(ambient(vec3(0.,.8,.6))+uSunCol*max(.12,uSun.z*.8+uSun.y*.4)*hz.b/3.14159)*vec3(.030,.058,.018); land=mix(land,envL(normalize(vec3(Rs.x,.012,Rs.z)),4.),hz.g); sky=mix(sky,land,k); }

    // ---- body colour: scatter + transmission along the refracted ray
    vec3 Nr=normalize(mix(N0,N,.42)); vec3 Rf=refract(-V,Nr,.75), Sr=normalize(vec3(uSun.x,uSun.y+.55,uSun.z)); 
    float depth=mix(3.3,26.,smoothstep(-3.,34.,vP.z))+mix(0.,2.4,smoothstep(-20.,-90.,vP.z)); float Lb=max(.05,vP.y+depth)/max(.07,-Rf.y); if(Rf.y>-.02) Lb=40.;
    float Lw=la.w/max(.3,dot(-N0,Rf)); float D=min(Lb,Lw); vec3 Tv=exp(-(K+Ks*.25)*D);
    float g=clamp(-Rf.y/Sr.y,-.35,3.); vec3 Kt=(K+Ks*.25)*(1.+g);
    float cs=dot(Sr,Rf); float phase=mix(hg(cs,.72),.0796,.45);
    // sunlight focused by the surface it entered through
    vec4 cz=textureGrad(uCaustic,Mw*vec2(.5,.09375)+vec2(0.,uTime*.02),gx*vec2(.5,.09375)*2.,gy*vec2(.5,.09375)*2.); float foc=mix(1.,.93+.27*cz.r,wall*smoothstep(38.,8.,dist));
    vec3 sunIn=uSunCol*exp(-(K+Ks*.12)*la.x)*foc*mix(1.,shd,.75); 
    vec3 LsS=Ks*phase*sunIn*(1.-exp(-Kt*D))/Kt;
    float ao=max(lb.z,.10+.5*smoothstep(-13.,0.,X)*wall); vec3 amb=ambient(vec3(0.,1.,0.)); vec3 Ka=(K+Ks*.25)*2.1; 
    vec3 LsA=Ks*amb*(1.-exp(-Ka*D))/Ka*mix(ao,1.,.22)*.72*(.35+.65*exp(-K*min(la.w,6.)*.6));
    vec3 body=LsS+LsA;
    vec2 suv=gl_FragCoord.xy/uRes; float inner=step(s,.592);
    float thin=smoothstep(13.,6.,la.w)*smoothstep(0.,1.2,Lb-Lw); vec3 solid=body;
    if(thin>0.){ // the ray comes out on the far side: what is behind the wave, bent, blurred and tinted by the water in between
      vec2 o=vec2(dot(N-N0,normalize(cross(vec3(0.,1.,0.),V))),N.y-N0.y)*.10/(1.+dist*.1); vec3 bg=textureLod(uScene,clamp(suv+o,.001,.999),0.).rgb; vec3 dif=envL(normalize(vec3(-V.x,max(.12,-V.y),-V.z)),7.5); bg=mix(bg,dif,smoothstep(.12,.7,Lw)); vec3 fake=(amb*.62+uSunCol*max(uSun.y,0.)*.085)*vec3(.16,.92,1.); vec3 Tm=Tv*exp(-min(Lw,2.)*vec3(.40,.24,.24)-max(0.,Lw-2.)*vec3(.12,.075,.085)); body+=mix(fake,bg,inner*(under?0.:1.))*Tm; }
    body=mix(solid,body,thin);
    if(Lb<38.&&thin<1.){ vec3 H=vP+Rf*Lb; vec2 rw=vec2(H.x+uMat.x,H.z+uZW); float lodR=log2(1.+dist*.02+Lb*.25); vec4 re=textureLod(uReef,rw/56.8889,lodR); vec4 rb=textureLod(uReef,rw.yx/204.8+.3,lodR); re.rgb=mix(re.rgb,rb.rgb,.45); re.rgb=mix(vec3(dot(re.rgb,vec3(.33))),re.rgb,.75);
      vec2 cu=(H.xz+vec2(uMat.x,uZW)); float ca=min(textureLod(uCaustic,cu*.140625+vec2(uTime*.031,uTime*.017),lodR+.5).r,textureLod(uCaustic,cu.yx*.12109375+vec2(-uTime*.027,uTime*.021)+.4,lodR+.5).r); ca=.86+1.15*ca;
      float hb=max(.3,depth+vP.y*.5); vec3 E=uSunCol*Sr.y*exp(-K*hb/Sr.y)*ca*mix(1.,.45,wall)*mix(1.,shd,.4)*exp(-(K)*la.x*.3)+amb*3.14*exp(-K*hb*1.15)*ao; body+=re.rgb/3.14159*E*exp(-(K+Ks*.25)*Lb)*.9*(1.-thin); }

    { float fr=smoothstep(.25,.8,F); body=mix(body,vec3(dot(body,vec3(.25,.55,.20)))*vec3(.88,1.04,1.01),.6*fr); } // froth scatters away the water's own colour

    // ---- things just under the surface (board, feet)
    vec4 sc=textureLod(uScene,suv,0.); if(sc.a>.3){ float zs=lin(textureLod(uSceneZ,suv,0.).r), zw=lin(gl_FragCoord.z); float d=zs-zw; if(d>0.&&d<3.) body=mix(body,sc.rgb*exp(-K*d*2.2),sc.a*exp(-d*2.2)); }

    // ---- reflections, with the surfer found by a short screen-space march
    vec3 refl=mix(body*.95+LsA*.4,mix(sky,sky*vec3(.10,.20,.22)+body*.5,below),open);
    vec3 dB=vP-uBoard; if(dot(dB,dB)<30.&&!under){ vec3 q=vP+N*.03; float st=.09; for(int i=0;i<16;i++){ q+=R*st; st*=1.17; vec4 c=uVP*vec4(q,1.); vec2 u=c.xy/c.w*.5+.5; if(any(lessThan(u,vec2(0.)))||any(greaterThan(u,vec2(1.)))) break; vec4 h=textureLod(uScene,u,0.); if(h.a>.4){ float z=lin(textureLod(uSceneZ,u,0.).r); if(c.w>z&&c.w<z+.55){ refl=mix(refl,h.rgb,h.a*.92); break; } } } }

    // ---- sun glitter
    vec3 Hh=normalize(V+uSun); float NH=max(0.,dot(N,Hh)), NL=max(0.,dot(N,uSun)), VH=max(0.,dot(V,Hh)); float t2=NH*NH*(a2-1.)+1.; float Dg=a2/(3.14159*t2*t2); float Fs=.02+.98*pow(1.-VH,5.); float Gv=.25/max(.02,mix(NL*NV,1.,.08));
    vec3 spec=sunAt*min(Dg*Gv*Fs*NL,260.)*(1.-fa*.85);

    vec3 col=mix(body,refl,Fr*(1.-fa*.8))+spec;
    if(under){ float c2=1.-(1.-NV*NV)*1.777; vec3 tr=c2>0.?envL(normalize(vec3(-V.x,max(.05,-V.y),-V.z)),1.5)*(1.-pow(1.-sqrt(max(c2,0.)),5.)):vec3(0.); col=mix(body*1.4,tr,c2>0.?.85:0.)+LsA; }

    // ---- foam shading
    if(fa>.003){
      float e=.045; vec3 q=vec3(vR*vec2(1.,.8),uTime*.9); vec2 fg; float hgt; float big=smoothstep(.02,.16,vA.y)*roll;
      float f0=texture(uFoam,Fm/3.7786).b; vec2 tg=vec2(texture(uFoam,(Fm+vec2(e,0.))/3.7786).b-f0,texture(uFoam,(Fm+vec2(0.,e))/3.7786).b-f0)/e; fg=tg*.055*(1.+big);
      hgt=f1.b; if(big>.01){ float ee=.13; float t0=turb(q),tx=turb(q+vec3(ee,0.,0.)),ty=turb(q+vec3(0.,ee,0.)); fg+=vec2(tx-t0,ty-t0)/ee*big*(.16+vA.y*.62); hgt=mix(hgt,clamp(t0*.60,0.,1.),big); }
      vec3 Nf=normalize(N0-B0*(fg.x+sl.x*.5)-T0*(fg.y+sl.y*.5)); float aoF=mix(1.,smoothstep(.05,.72,hgt),.3+.32*big)*mix(ao,1.,.35);
      float nl=dot(Nf,uSun), wr=max(0.,(nl+.28)/1.28); vec3 alb=vec3(.90,.93,.94);
      vec3 E=sunAt*(wr*wr*.7+wr*.3)*mix(.6,1.,aoF)+foamSky(ambient(Nf))*3.14159*aoF*1.15+uSunCol*la.z*.10*aoF; 
      float fwd=pow(max(0.,dot(-V,uSun)),3.); E+=uSunCol*exp(-la.x*1.3)*(.10+.5*fwd)*(1.-la.z*.6)*mix(1.,shd,.5); // light bleeding through froth
      vec3 fc=alb/3.14159*E; fc+=body*.25*(1.-smoothstep(.4,1.,cov)); col=mix(col,fc,fa); }
    // bioluminescence at night, brightest where the water is being torn
    if(uGlow>0.){ float ag=clamp(F*1.15+dy.r*1.4+dy.b*.8+aer*.25,0.,1.6); float sp=pow(f1.g*f2.r,2.)*2.; float cl=smoothstep(.15,.95,f1.b*.55+pat.a*.45); col+=uGlow*vec3(.012,.30,1.)*(fa*ag*ag*(.10+.62*cl*cl)+aer*aer*.10+sp*ag*.55); }

    // ---- air between us and it
    vec3 vd=-V; vec3 hz=envL(normalize(vec3(vd.x,max(vd.y,.012),vd.z)),4.); float fog=1.-exp(-pow(dist*uFogD,1.15)); col=mix(col,hz,fog);
    oC=vec4(min(col,vec3(400.)),1.); }`;

  Water.PER = PER;
  Water.init = function (q) {
    gl = GL.gl;
    const conv = (a) => a;
    const fmt = GL.floatLinear ? 'rgba32f' : 'rgba16f';
    const { A, B, NS, NP } = Wave;
    const half = fmt === 'rgba16f' ? (f) => { const o = new Uint16Array(f.length); const b = new Float32Array(1), u = new Uint32Array(b.buffer); for (let i = 0; i < f.length; i++) { b[0] = f[i]; const x = u[0], s = (x >>> 16) & 0x8000, e = ((x >>> 23) & 255) - 112, m = x & 0x7fffff; o[i] = e <= 0 ? s : e >= 31 ? s | 0x7bff : s | (e << 10) | (m >>> 13); } return o; } : conv;
    Water.wave = GL.texture(NS, NP, { fmt, kind: 'array', depth: 6, data: [A.pos, A.nrm, A.aux, B.pos, B.nrm, B.aux].map(half) });
    pLight = GL.program('wave-light', null, LIGHT_FS); pDyn = GL.program('wake', null, DYN_FS); pWater = GL.program('water', VS, FS());
    Water.light = GL.texture(256, 192, { fmt: 'rgba16f', kind: 'array', depth: 2 }); fLight = GL.fbo([{ tex: Water.light, layer: 0 }, { tex: Water.light, layer: 1 }]);
    dyn = [0, 1].map(() => { const t = GL.texture(DYN, DYN, { fmt: 'rgba16f', wrap: 'repeat' }); const f = GL.fbo([t]); GL.bind(f); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); return { t, f }; });
    Water.buildMesh(q);
  };

  Water.buildMesh = function (q) {
    if (mesh) { gl.deleteVertexArray(mesh.vao); mesh.bufs.forEach((b) => gl.deleteBuffer(b)); }
    const dens = { low: .5, medium: .72, high: 1, ultra: 1.25 }[q] || 1;
    // rows across the wave: [s, ext, spacing]
    const seg = [22, 18, 15, 12, 10, 9, 9, 12, 15, 17, 18, 18, 18, 17, 17, 17, 17, 17, 16, 15, 14, 13, 13, 13, 13, 14, 16], rows = [];
    const nE = Math.round(112 * Math.sqrt(dens)), gr = Math.exp(Math.log(26000 * .065 / 1 + 1) / nE);
    const ext = []; { let d = 0, st = 1 / Math.sqrt(dens); for (let i = 0; i < nE; i++) { d += st; ext.push([d, st]); st *= Math.pow(gr, 1.03); } }
    for (let i = nE - 1; i >= 0; i--) rows.push([0, -ext[i][0], ext[i][1]]);
    const nSeg = seg.length; for (let i = 0; i < nSeg; i++) { const n = Math.max(3, Math.round(seg[i] * dens)); for (let k = 0; k < n; k++) rows.push([(i + k / n) / nSeg, 0, .22]); }
    rows.push([1, 0, .5]); for (let i = 0; i < nE; i++) rows.push([1, ext[i][0], ext[i][1]]);
    // columns along the crest
    const nx = Math.round(720 * dens), Bk = 8.6, Ak = .115 / dens * (nx / 2) / Bk, cols = [];
    for (let i = 0; i < nx; i++) { const u = i / (nx - 1) * 2 - 1; cols.push([-2 + Ak * Math.sinh(Bk * u), Ak * Bk * Math.cosh(Bk * u) * 2 / (nx - 1)]); }
    const nr = rows.length, v = new Float32Array(nx * nr * 4), id = new Uint32Array((nx - 1) * (nr - 1) * 6); let o = 0;
    for (const r of rows) for (const c of cols) { v[o++] = c[0]; v[o++] = r[0]; v[o++] = r[1]; v[o++] = Math.max(c[1], r[2] * .8); }
    o = 0; for (let j = 0; j < nr - 1; j++) for (let i = 0; i < nx - 1; i++) { const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1; id[o++] = a; id[o++] = c; id[o++] = b; id[o++] = b; id[o++] = c; id[o++] = d; }
    mesh = GL.mesh([{ data: v, size: 4 }], id); Water.tris = id.length / 3;
  };

  const wrap = (x) => { x %= PER; return x < 0 ? x + PER : x; };
  Water.mat = () => [wrap(Wave.xCurl), wrap(Wave.zCrest)];
  const softU = () => Wave.override?.soft ?? -1;

  Water.updateLight = function (sun) {
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); GL.bind(fLight);
    pLight.use({ uWave: Water.wave, uXCurl: Wave.xCurl, uSoft: softU(), uSun: sun, uRes: [256, 192] }).draw();
  };

  // stamp: {a:[x,v], b:[x,v]} tail track in material coordinates, foam, dent, width, side
  let lastC = [0, 0];
  Water.updateWake = function (dt, centre, st) {
    const c = [wrap(centre[0]), wrap(centre[1])], p = prevC || c; const src = dyn[dynI], dst = dyn[1 - dynI];
    // unwrap so previous and current centres stay on the same branch
    const near = (a, b) => a - PER * Math.round((a - b) / PER);
    const cp = [near(p[0], c[0]), near(p[1], c[1])], A = st ? [near(wrap(st.a[0]), c[0]), near(wrap(st.a[1]), c[1])] : [0, 0], B = st ? [near(wrap(st.b[0]), c[0]), near(wrap(st.b[1]), c[1])] : [0, 0];
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); GL.bind(dst.f);
    pDyn.use({ uPrev: src.t, uC: c, uCp: prevC ? cp : [c[0] + 500, c[1]], uA: A, uB: B, uDt: dt, uFoamAmt: st ? st.foam : 0, uDent: st ? st.dent : 0, uW: st ? st.w : .2, uSide: st ? st.side : 0 }).draw();
    prevC = c; lastC = c; dynI = 1 - dynI;
  };
  Water.resetWake = () => { prevC = null; };

  Water.draw = function (F) {
    const O = S.Ocean, off = new Float32Array(8), fr = (x) => x - Math.floor(x);
    for (let c = 0; c < 4; c++) { off[c * 2] = fr(Wave.xCurl / O.L[c]); off[c * 2 + 1] = fr(Wave.zCrest / O.L[c]); }
    pWater.use({ ...F, uWave: Water.wave, uXCurl: Wave.xCurl, uSoft: softU(), uMat: Water.mat(), uOff: off, uL: O.L, uDisp: O.disp, uSlope: O.slope, uLight: Water.light, uNoise: S.Tex.noise3,
      uFoam: S.Tex.foam, uReef: S.Tex.reef, uCaustic: S.Tex.caustic, uDyn: dyn[dynI].t, uDynC: lastC, uZW: wrap(Wave.zCrest), uEnv: S.Sky.env, uSH: S.Sky.sh, uHor: S.Land?.horizon || S.Tex.foam, uLand: S.Land?.horizon && S.Land.on ? 1 : 0 });
    GL.drawMesh(mesh);
  };
  S.Water = Water;
})(window.SURF);
