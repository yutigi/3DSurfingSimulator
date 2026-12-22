// audio.js - the sea, synthesised. Everything is filtered noise and a few oscillators, steered by the ride:
// how close the lip is, how fast the board runs, how hard the rail bites, whether you are inside.
'use strict';
(function (S) {
  const { clamp, mix, smooth } = S;
  const A = { on: true, ctx: null, vol: .8, ready: false };
  let ctx, master, dry, verb, N = {}, noiseBuf, brownBuf, last = 0, gull = 0;

  const buffer = (sec, f) => { const n = Math.floor(ctx.sampleRate * sec), b = ctx.createBuffer(2, n, ctx.sampleRate); for (let c = 0; c < 2; c++) f(b.getChannelData(c), n, c); return b; };
  const gain = (v, to) => { const g = ctx.createGain(); g.gain.value = v; if (to) g.connect(to); return g; };
  const filt = (type, f, q, to) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; if (to) b.connect(to); return b; };
  // looping noise -> filter chain -> gain -> optional panner
  function voice(buf, chain, to, rate = 1) {
    const g = gain(0, to), fs = []; let head = g; for (let i = chain.length - 1; i >= 0; i--) { const [t, f, q] = chain[i]; const b = filt(t, f, q, head); fs.unshift(b); head = b; }
    const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.playbackRate.value = rate; s.loopStart = 0; s.connect(head); s.start(0, Math.random() * buf.duration); return { g, f: fs, s };
  }
  const to = (p, v, t = .08) => p.setTargetAtTime(v, ctx.currentTime, t);

  // must be called from a click or key press
  A.start = function () {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; } const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    try { ctx = A.ctx = new AC({ latencyHint: 'interactive' }); } catch { return; }
    const lim = ctx.createDynamicsCompressor(); lim.threshold.value = -14; lim.ratio.value = 5; lim.attack.value = .004; lim.release.value = .22; A.limiter = gain(.46, ctx.destination); lim.connect(A.limiter); master = gain(0, lim); A.master = master;
    noiseBuf = buffer(5.3, (d, n) => { let b0 = 0, b1 = 0, b2 = 0; for (let i = 0; i < n; i++) { const w = Math.random() * 2 - 1; b0 = .99765 * b0 + w * .099; b1 = .963 * b1 + w * .2965; b2 = .57 * b2 + w * 1.0527; d[i] = (b0 + b1 + b2 + w * .1848) * .16; } loopFix(d, n); });
    brownBuf = buffer(7.7, (d, n) => { let y = 0; for (let i = 0; i < n; i++) { y = (y + (Math.random() * 2 - 1) * .035) * .9985; d[i] = clamp(y * 2.4, -1, 1); } loopFix(d, n); });
    // the hollow of the tube: a short dark room built from decaying noise with a few strong early echoes
    verb = ctx.createConvolver(); verb.buffer = buffer(1.5, (d, n, c) => { for (let i = 0; i < n; i++) { const t = i / ctx.sampleRate; d[i] = (Math.random() * 2 - 1) * Math.exp(-t * 5.2) * .5; } for (const [ms, a] of [[11, .7], [19, -.55], [31, .5], [47, -.34], [68, .26]]) { const k = Math.floor((ms + c * 2.3) * ctx.sampleRate / 1000); d[k] += a; } });
    dry = gain(1, master); N.send = gain(0, verb); N.verbOut = filt('lowpass', 2100, .4, gain(1.5, master)); verb.connect(N.verbOut); dry.connect(N.send);
    N.sea = voice(brownBuf, [['highpass', 75, .7], ['lowpass', 420, .3]], dry, .8); N.roar = voice(noiseBuf, [['highpass', 120, .5], ['lowpass', 620, .5]], dry, .85); N.crash = voice(noiseBuf, [['bandpass', 1500, .45]], dry, 1); N.hiss = voice(noiseBuf, [['highpass', 3600, .3]], dry, 1.15);
    N.wind = voice(noiseBuf, [['bandpass', 430, .9]], dry, .6); N.board = voice(noiseBuf, [['bandpass', 1900, .8]], dry, 1.35); N.rail = voice(noiseBuf, [['highpass', 1100, .4], ['lowpass', 7600, .4]], dry, 1.5); N.foam = voice(noiseBuf, [['bandpass', 2600, .5]], dry, 1.9); N.under = voice(brownBuf, [['lowpass', 130, 2.2]], master, .55);
    if (ctx.createStereoPanner) { N.pan = ctx.createStereoPanner(); N.crash.g.disconnect(); N.crash.g.connect(N.pan); N.pan.connect(dry); }
    A.ready = true; to(master.gain, A.on ? A.vol : 0, .8);
  };
  function loopFix(d, n) { const k = Math.min(4096, n >> 3); for (let i = 0; i < k; i++) { const t = i / k; d[i] = d[i] * Math.sqrt(t) + d[n - k + i] * Math.sqrt(1 - t); } for (let i = 0; i < k; i++) d[n - k + i] *= 1 - i / k * .0; }
  A.mute = function (m) { A.on = !m; if (A.ready) to(master.gain, A.on ? A.vol : 0, .1); return A.on; };
  A.sleep = (s) => { if (!ctx) return; if (s) ctx.suspend(); else ctx.resume(); };

  // one-shot noise burst with a falling filter
  function burst(vol, dur, f0, f1, q = .5, type = 'bandpass', send = 1) {
    if (!A.ready) return; const t = ctx.currentTime, g = gain(0, dry), b = filt(type, f0, q, g), s = ctx.createBufferSource(); s.buffer = noiseBuf; s.playbackRate.value = .8 + Math.random() * .5; s.connect(b); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + .012); g.gain.exponentialRampToValueAtTime(.0004, t + dur); b.frequency.setValueAtTime(f0, t); b.frequency.exponentialRampToValueAtTime(f1, t + dur); s.start(t, Math.random() * 3); s.stop(t + dur + .05); s.onended = () => { g.disconnect(); };
  }
  function thump(vol, f0, dur) { if (!A.ready) return; const t = ctx.currentTime, g = gain(0, dry), o = ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f0 * .42, t + dur); o.connect(g); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0005, t + dur); o.start(t); o.stop(t + dur); o.onended = () => g.disconnect(); }
  A.splash = (k = 1) => { burst(.55 * k, 1.1, 2400, 420); burst(.35 * k, .5, 6200, 2200, .3, 'highpass'); thump(.5 * k, 92, .34); };
  A.slap = (k = 1) => { burst(.4 * k, .22, 3000, 900); thump(.42 * k, 120, .16); };
  A.whoosh = (k = 1) => { burst(.24 * k, .7, 700, 2600, .7); };
  A.spit = () => { burst(.75, 1.25, 900, 3400, .35); burst(.4, .9, 4800, 1800, .3, 'highpass'); thump(.5, 60, .7); };
  // a small major-pentatonic shimmer when the judges like something; bigger scores climb higher
  A.chime = function (v) { if (!A.ready) return; const t = ctx.currentTime, scale = [0, 2, 4, 7, 9, 12, 14, 16, 19], n = clamp(Math.round(1 + v), 1, 5); for (let i = 0; i < n; i++) { const f = 392 * Math.pow(2, scale[Math.min(scale.length - 1, i + (v > 2.4 ? 3 : 0))] / 12), g = gain(0, dry), a = t + i * .075; for (const [m, k] of [[1, .055], [2.01, .02], [3.98, .008]]) { const o = ctx.createOscillator(), h = gain(k, g); o.frequency.value = f * m; o.connect(h); o.start(a); o.stop(a + 1.3); } g.gain.setValueAtTime(0, a); g.gain.linearRampToValueAtTime(1, a + .01); g.gain.exponentialRampToValueAtTime(.001, a + 1.2); setTimeout(() => g.disconnect(), 2400 + i * 80); } };
  A.click = () => { if (!A.ready) return; burst(.10, .07, 2600, 1600, 1.4); };
  function cry() { const t = ctx.currentTime, p = ctx.createStereoPanner ? ctx.createStereoPanner() : gain(1), g = gain(.5, p); p.connect(dry); if (p.pan) p.pan.value = Math.random() * 1.6 - .8; const n = 2 + Math.floor(Math.random() * 3), base = 1150 + Math.random() * 500, lv = .010 + .014 * Math.random(); for (let i = 0; i < n; i++) { const a = t + i * (.26 + Math.random() * .08), o = ctx.createOscillator(), h = gain(0, g); o.type = 'triangle'; o.frequency.setValueAtTime(base * .82, a); o.frequency.linearRampToValueAtTime(base * 1.12, a + .06); o.frequency.exponentialRampToValueAtTime(base * .66, a + .24); h.gain.setValueAtTime(0, a); h.gain.linearRampToValueAtTime(lv, a + .04); h.gain.exponentialRampToValueAtTime(.0002, a + .27); o.connect(h); o.start(a); o.stop(a + .3); } setTimeout(() => p.disconnect(), 3000); }

  // s: {speed m/s, U, lean, slip, cover 0..1, dist to the breaking part, air, foam, under, riding, soft}
  A.update = function (s) {
    if (!A.ready || ctx.state !== 'running') return; const now = ctx.currentTime; if (now - last < .03) return; last = now;
    const near = Math.exp(-Math.abs(s.dist) / 13), c = s.cover, u = s.under, m = 1 - u, breathe = .85 + .15 * Math.sin(now * .37) * Math.sin(now * .23 + 1);
    to(N.sea.g.gain, .40 * breathe * m); to(N.roar.g.gain, (.18 + .85 * near + .35 * c) * m); to(N.roar.f[1].frequency, mix(560, 1500, near) * mix(1, .7, c)); to(N.crash.g.gain, (.22 + 1.5 * near) * mix(1, .5, c) * m); to(N.crash.f[0].frequency, mix(900, 1900, near)); to(N.hiss.g.gain, (.16 + .60 * near + .26 * c) * m);
    to(N.wind.g.gain, (.03 + .15 * smooth(8, 20, s.speed) + .10 * s.air) * m, .15); to(N.wind.f[0].frequency, 330 + 26 * s.speed, .15); const run = s.riding * (1 - s.air); to(N.board.g.gain, run * (.09 + .55 * smooth(4, 17, s.U)) * m); to(N.board.f[0].frequency, 900 + 110 * s.U); to(N.rail.g.gain, run * 1.25 * Math.pow(Math.abs(s.lean), 1.6) * smooth(5, 14, s.U) * (.7 + .6 * s.slip) * m, .05); to(N.foam.g.gain, s.riding * .75 * s.foam * m);
    to(N.send.gain, .9 * c * m, .15); to(N.under.g.gain, 1.5 * u, .1); if (N.pan) N.pan.pan.setTargetAtTime(clamp(s.pan || 0, -.8, .8), now, .2);
    if (s.day && now > gull) { gull = now + 5 + Math.random() * 14; if (u < .1 && c < .2) cry(); }
  };
  S.Audio = A;
})(window.SURF);
