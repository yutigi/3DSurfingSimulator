// gl.js - a thin WebGL2 layer: programs with typed uniform setters, textures, framebuffers, full-screen passes.
'use strict';
(function (S) {
  let gl = null;
  const GL = {
    get gl() { return gl; },
    init(canvas) {
      gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
      if (!gl) return null;
      GL.floatRT = !!gl.getExtension('EXT_color_buffer_float');
      GL.halfRT = GL.floatRT || !!gl.getExtension('EXT_color_buffer_half_float');
      GL.floatLinear = !!gl.getExtension('OES_texture_float_linear');
      GL.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
      GL.par = gl.getExtension('KHR_parallel_shader_compile');
      gl.getExtension('EXT_float_blend');
      GL.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
      GL.maxSamples = gl.getParameter(gl.MAX_SAMPLES);
      GL.vao0 = gl.createVertexArray();
      gl.disable(gl.DITHER);
      return gl;
    },
  };

  const HEAD = '#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp sampler2D;\nprecision highp sampler2DArray;\nprecision highp sampler3D;\nprecision highp sampler2DShadow;\n';
  const FS_VS = HEAD + 'out vec2 vUV; void main(){ vec2 p=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.); vUV=p*.5+.5; gl_Position=vec4(p,0.,1.); }';

  const all = [];
  class Program {
    // vs === null means a full-screen pass
    constructor(name, vs, fs) {
      this.name = name; this.full = !vs; this.vsrc = vs ? HEAD + vs : FS_VS; this.fsrc = HEAD + fs;
      const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
      this.vs = mk(gl.VERTEX_SHADER, this.vsrc); this.fs = mk(gl.FRAGMENT_SHADER, this.fsrc);
      this.id = gl.createProgram(); gl.attachShader(this.id, this.vs); gl.attachShader(this.id, this.fs); gl.linkProgram(this.id);
      this.u = null; all.push(this);
    }
    done() { return !GL.par || gl.getProgramParameter(this.id, GL.par.COMPLETION_STATUS_KHR); }
    finish() {
      if (this.u) return this;
      if (!gl.getProgramParameter(this.id, gl.LINK_STATUS)) {
        const log = (s, src) => { const l = gl.getShaderInfoLog(s) || ''; return l + '\n' + [...l.matchAll(/0:(\d+)/g)].slice(0, 6).map((m) => `${m[1]}: ${src.split('\n')[m[1] - 1]}`).join('\n'); };
        throw new Error(`Shader "${this.name}" failed:\n${log(this.vs, this.vsrc)}\n${log(this.fs, this.fsrc)}\n${gl.getProgramInfoLog(this.id)}`);
      }
      this.u = {}; let unit = 0;
      const n = gl.getProgramParameter(this.id, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) {
        const a = gl.getActiveUniform(this.id, i), nm = a.name.replace(/\[0\]$/, ''), loc = gl.getUniformLocation(this.id, a.name);
        const e = { loc, type: a.type, size: a.size };
        if (a.type === gl.SAMPLER_2D || a.type === gl.SAMPLER_3D || a.type === gl.SAMPLER_2D_ARRAY || a.type === gl.SAMPLER_2D_SHADOW || a.type === gl.SAMPLER_CUBE) e.unit = unit++;
        this.u[nm] = e;
      }
      gl.useProgram(this.id);
      for (const k in this.u) if (this.u[k].unit !== undefined) gl.uniform1i(this.u[k].loc, this.u[k].unit);
      return this;
    }
    use(vals) { this.finish(); gl.useProgram(this.id); if (vals) this.set(vals); return this; }
    set(vals) {
      for (const k in vals) {
        const e = this.u[k]; if (!e) continue; const v = vals[k];
        if (e.unit !== undefined) { gl.activeTexture(gl.TEXTURE0 + e.unit); gl.bindTexture(v.target, v.id); continue; }
        switch (e.type) {
          case gl.FLOAT: e.size > 1 ? gl.uniform1fv(e.loc, v) : gl.uniform1f(e.loc, v); break;
          case gl.FLOAT_VEC2: gl.uniform2fv(e.loc, v); break;
          case gl.FLOAT_VEC3: gl.uniform3fv(e.loc, v); break;
          case gl.FLOAT_VEC4: gl.uniform4fv(e.loc, v); break;
          case gl.FLOAT_MAT4: gl.uniformMatrix4fv(e.loc, false, v); break;
          case gl.FLOAT_MAT3: gl.uniformMatrix3fv(e.loc, false, v); break;
          case gl.INT: case gl.BOOL: gl.uniform1i(e.loc, v); break;
          case gl.INT_VEC2: gl.uniform2iv(e.loc, v); break;
          default: throw new Error('uniform type ' + e.type + ' ' + k);
        }
      }
      return this;
    }
    draw() { gl.bindVertexArray(GL.vao0); gl.drawArrays(gl.TRIANGLES, 0, 3); }
  }

  const FMT = () => ({
    rgba8: [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE], rgba16f: [gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT], rgba32f: [gl.RGBA32F, gl.RGBA, gl.FLOAT],
    rg16f: [gl.RG16F, gl.RG, gl.HALF_FLOAT], r16f: [gl.R16F, gl.RED, gl.HALF_FLOAT], r8: [gl.R8, gl.RED, gl.UNSIGNED_BYTE], rg8: [gl.RG8, gl.RG, gl.UNSIGNED_BYTE], r32f: [gl.R32F, gl.RED, gl.FLOAT],
    r11g11b10f: [gl.R11F_G11F_B10F, gl.RGB, gl.HALF_FLOAT], depth24: [gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT], depth32f: [gl.DEPTH_COMPONENT32F, gl.DEPTH_COMPONENT, gl.FLOAT],
  });

  // opts: fmt, mips, wrap ('repeat'|'clamp'|'repeatS'), filter ('linear'|'nearest'), depth (layers), kind ('2d'|'array'|'3d'), data, compare
  GL.texture = function (w, h, o = {}) {
    const f = FMT()[o.fmt || 'rgba8'], kind = o.kind || '2d';
    const target = kind === 'array' ? gl.TEXTURE_2D_ARRAY : kind === '3d' ? gl.TEXTURE_3D : gl.TEXTURE_2D;
    const id = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(target, id);
    const levels = o.mips ? Math.floor(Math.log2(Math.max(w, h, kind === '3d' ? o.depth : 1))) + 1 : 1;
    if (target === gl.TEXTURE_2D) gl.texStorage2D(target, levels, f[0], w, h); else gl.texStorage3D(target, levels, f[0], w, h, o.depth);
    const lin = o.filter !== 'nearest';
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, lin ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, o.mips ? gl.LINEAR_MIPMAP_LINEAR : lin ? gl.LINEAR : gl.NEAREST);
    const wr = o.wrap || 'clamp', R = gl.REPEAT, K = gl.CLAMP_TO_EDGE;
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, wr === 'clamp' ? K : R); gl.texParameteri(target, gl.TEXTURE_WRAP_T, wr === 'repeat' ? R : K);
    if (kind === '3d') gl.texParameteri(target, gl.TEXTURE_WRAP_R, wr === 'repeat' ? R : K);
    if (o.aniso && GL.aniso) gl.texParameterf(target, GL.aniso.TEXTURE_MAX_ANISOTROPY_EXT, o.aniso);
    if (o.compare) { gl.texParameteri(target, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); gl.texParameteri(target, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL); }
    const t = { id, target, w, h, depth: o.depth || 1, fmt: f, levels, kind };
    if (o.data) { if (target === gl.TEXTURE_2D) gl.texSubImage2D(target, 0, 0, 0, w, h, f[1], f[2], o.data); else o.data.forEach((d, i) => d && gl.texSubImage3D(target, 0, 0, 0, i, w, h, 1, f[1], f[2], d)); if (o.mips) gl.generateMipmap(target); }
    return t;
  };
  GL.mips = (t) => { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(t.target, t.id); gl.generateMipmap(t.target); };
  GL.free = (t) => { if (!t) return; if (t.rb) gl.deleteRenderbuffer(t.id); else gl.deleteTexture(t.id); };

  // colour: list of {tex, layer, level}; depth: texture or renderbuffer
  GL.fbo = function (colors, depth) {
    const id = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, id);
    colors.forEach((c, i) => {
      const t = c.tex || c, at = gl.COLOR_ATTACHMENT0 + i;
      if (t.rb) gl.framebufferRenderbuffer(gl.FRAMEBUFFER, at, gl.RENDERBUFFER, t.id);
      else if (t.target === gl.TEXTURE_2D) gl.framebufferTexture2D(gl.FRAMEBUFFER, at, gl.TEXTURE_2D, t.id, c.level || 0);
      else gl.framebufferTextureLayer(gl.FRAMEBUFFER, at, t.id, c.level || 0, c.layer || 0);
    });
    if (depth) { if (depth.rb) gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth.id); else gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth.id, 0); }
    if (colors.length) gl.drawBuffers(colors.map((_, i) => gl.COLOR_ATTACHMENT0 + i)); else { gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE); }
    const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error('framebuffer incomplete 0x' + st.toString(16));
    const c0 = colors[0] ? (colors[0].tex || colors[0]) : depth, lv = colors[0]?.level || 0;
    return { id, w: Math.max(1, c0.w >> lv), h: Math.max(1, c0.h >> lv) };
  };
  GL.renderbuffer = function (w, h, fmt, samples) {
    const id = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, id);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, FMT()[fmt][0], w, h);
    return { id, rb: true, w, h };
  };
  GL.bind = (f) => { gl.bindFramebuffer(gl.FRAMEBUFFER, f ? f.id : null); if (f) gl.viewport(0, 0, f.w, f.h); };
  GL.blit = (a, b, mask, filter) => { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, a.id); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, b.id); gl.blitFramebuffer(0, 0, a.w, a.h, 0, 0, b.w, b.h, mask, filter || gl.NEAREST); };

  // interleaved-free mesh: attrs = [{data, size, type?, norm?, int?, div?}]
  GL.mesh = function (attrs, index, mode) {
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao); const bufs = [];
    attrs.forEach((a, i) => {
      if (!a) return; const b = gl.createBuffer(); bufs[i] = b; gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, a.data, a.usage || gl.STATIC_DRAW); gl.enableVertexAttribArray(i);
      if (a.int) gl.vertexAttribIPointer(i, a.size, a.type || gl.UNSIGNED_BYTE, 0, 0); else gl.vertexAttribPointer(i, a.size, a.type || gl.FLOAT, !!a.norm, 0, 0);
      if (a.div) gl.vertexAttribDivisor(i, a.div);
    });
    let ib = null; if (index) { ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW); }
    gl.bindVertexArray(null);
    return { vao, bufs, n: index ? index.length : attrs[0].data.length / attrs[0].size, type: index ? (index instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT) : 0, mode: mode ?? gl.TRIANGLES };
  };
  GL.drawMesh = (m, inst) => {
    gl.bindVertexArray(m.vao);
    if (m.type) inst ? gl.drawElementsInstanced(m.mode, m.n, m.type, 0, inst) : gl.drawElements(m.mode, m.n, m.type, 0);
    else inst ? gl.drawArraysInstanced(m.mode, 0, m.n, inst) : gl.drawArrays(m.mode, 0, m.n);
  };
  GL.program = (name, vs, fs) => new Program(name, vs, fs);
  GL.programs = all;
  S.GL = GL;
})(window.SURF);
