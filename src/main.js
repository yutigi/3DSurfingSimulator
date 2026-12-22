// main.js - loading, the frame loop, input, the few words on screen, and keeping the frame rate honest.
'use strict';
(function (S) {
  const { clamp, mix, smooth, damp, Wave, Cam, Game } = S;
  const $ = (id) => document.getElementById(id), canvas = $('sea');
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches, coarse = matchMedia('(pointer: coarse)').matches;
  const opt = new URLSearchParams(location.hash.slice(1));         // #light=sunset&detail=high, handy for sharing a mood
  const store = { get(k, d) { try { return localStorage.getItem('dtl.' + k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('dtl.' + k, v); } catch { /* private mode */ } } };

  // ---- light -------------------------------------------------------------------------------------------
  // dir: +x is down the line, +z is out to sea. Low suns sit where the wave can catch them.
  const LIGHTS = {
    dawn: { name: 'Dawn', dir: [.90, .115, .30], haze: 1.5, cover: .40, cirrus: .9, seed: .62, exposure: .34, grade: { sat: 1.24, con: 1.30 }, wind: [1.0, .3, 6.5] },
    morning: { name: 'Morning', dir: [.55, .50, .66], haze: 1, cover: .42, cirrus: .5, seed: .1, exposure: .34, grade: { sat: 1.32, con: 1.34 }, wind: [1.2, .35, 7.5] },
    midday: { name: 'Midday', dir: [.28, .90, .20], haze: .8, cover: .34, cirrus: .35, seed: .35, exposure: .33, grade: { sat: 1.34, con: 1.32 }, wind: [1.5, .35, 8] },
    golden: { name: 'Golden hour', dir: [.46, .20, .84], haze: 1.6, cover: .40, cirrus: .8, seed: .82, exposure: .34, grade: { sat: 1.26, con: 1.30 }, wind: [1.2, .3, 7] },
    sunset: { name: 'Sunset', dir: [.70, .052, .70], haze: 1.9, cover: .46, cirrus: 1.1, seed: .48, exposure: .36, grade: { sat: 1.24, con: 1.28 }, wind: [.8, .3, 5.5] },
    moon: { name: 'Moonlight', dir: [.62, .42, .66], haze: .7, cover: .30, cirrus: .5, seed: .22, exposure: .34, night: 1, glow: 1, grade: { sat: 1.10, con: 1.30, gain: [.84, .97, 1.15] }, wind: [.8, .3, 5] },
  };
  const ORDER = Object.keys(LIGHTS); let light = LIGHTS[opt.get('light')] ? opt.get('light') : store.get('light', 'morning'); if (!LIGHTS[light]) light = 'morning';
  function setLight(k, first) {
    light = k; store.set('light', k); const L = LIGHTS[k]; if (S.Sky.busy()) { queued = k; return; } S.Sky.start({ dir: L.dir, haze: L.haze, cover: L.cover, cirrus: L.cirrus, seed: L.seed, night: L.night || 0 }); want = L;
    const r = document.querySelector(`#lights input[value="${k}"]`); if (r) r.checked = true; if (first) applyLight(L, 1);
  }
  let want = null, queued = null;
  function applyLight(L, t) { const R = S.Render, P = S.Post; R.exposure = mix(R.exposure, L.exposure, t); R.glow = mix(R.glow, L.glow || 0, t); if (P.grade) { P.grade.sat = mix(P.grade.sat, L.grade.sat, t); P.grade.con = mix(P.grade.con, L.grade.con, t); P.grade.gain = S.V.mix(P.grade.gain, L.grade.gain || [1, 1, 1], t); } S.Spray.wind = S.V.mix(S.Spray.wind, L.wind, t); }

  // ---- detail ------------------------------------------------------------------------------------------
  const DETAIL = { low: { mesh: 'low', land: 'low', samples: 0, scale: .62, max: .8, spray: .4, dpr: 1 }, medium: { mesh: 'medium', land: 'medium', samples: 2, scale: .82, max: 1, spray: .7, dpr: 1 }, high: { mesh: 'high', land: 'high', samples: 4, scale: 1, max: 1, spray: 1, dpr: 1.5 }, ultra: { mesh: 'ultra', land: 'ultra', samples: 4, scale: 1, max: 1, spray: 1.35, dpr: 2 } };
  let choice = opt.get('detail') || store.get('detail', 'auto'); if (choice !== 'auto' && !DETAIL[choice]) choice = 'auto'; let level = 'high', D = DETAIL.high;
  function setDetail(k, rebuild) {
    choice = k; store.set('detail', k); level = k === 'auto' ? (coarse ? 'medium' : 'high') : k; D = DETAIL[level]; S.Render.samples = D.samples; S.Render.scale = k === 'auto' ? Math.min(1, D.scale) : D.scale; S.Spray.density = D.spray; S.Land.quality = level; gov.reset(); if (rebuild) { S.Water.buildMesh(D.mesh); S.Land.build(D.land); }
  }
  // Watches how long the GPU really takes and trades resolution for smoothness. Browsers that keep GPU timings to
  // themselves are judged by frame rate instead, and left alone if fewer pixels turn out not to help.
  const gov = {
    q: [], ms: 0, n: 0, slow: 0, iv: 16.7, hold: 0, cuts: 0, first: 0, wait: 500, off: false, reset() { this.ms = 0; this.slow = 0; this.n = 0; this.hold = 40; this.cuts = 0; this.off = false; },
    begin() { const { gl, timer } = S.GL; if (!timer || this.live) return; const q = gl.createQuery(); gl.beginQuery(timer.TIME_ELAPSED_EXT, q); this.live = q; },
    end(iv) {
      const { gl, timer } = S.GL; this.iv = damp(this.iv, iv, 2, .05); if (this.live) { gl.endQuery(timer.TIME_ELAPSED_EXT); this.q.push(this.live); this.live = null; }
      while (this.q.length && gl.getQueryParameter(this.q[0], gl.QUERY_RESULT_AVAILABLE)) { const q = this.q.shift(), bad = gl.getParameter(timer.GPU_DISJOINT_EXT), v = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6; gl.deleteQuery(q); if (!bad && v > 0 && v < 400) { this.ms = this.ms ? mix(this.ms, v, .08) : v; this.n++; } }
      if (choice !== 'auto' || S.Sky.busy() || this.off || --this.hold > 0) return; const R = S.Render, timed = this.n > 20, cost = timed ? this.ms : this.iv, goal = timed ? 11.5 : 17.5;
      if (cost > goal * 1.18) { if (++this.slow > 20) {
        if (!timed) { if (!this.cuts++) { this.first = cost; this.from = R.scale; } else if (this.cuts > 4 && cost > this.first * .88) { this.off = true; R.scale = this.from; return; } this.wait = Math.min(12000, this.wait * 2); }
        const k = clamp(Math.sqrt(goal / cost), .72, .97); if (R.scale > .5) R.scale = Math.max(.5, R.scale * k); else if (R.samples > 2) R.samples = 2; else if (level === 'high') { level = 'medium'; D = DETAIL.medium; S.Water.buildMesh('medium'); S.Land.build('medium'); S.Spray.density = D.spray; } else if (R.scale > .34) R.scale *= .92; this.slow = 0; this.n = 0; this.ms = 0; this.hold = 45; } }
      else if (R.scale < D.max && cost < (timed ? goal * .62 : goal)) { if (--this.slow < (timed ? -160 : -this.wait)) { R.scale = Math.min(D.max, R.scale * 1.08); this.slow = 0; this.n = 0; this.ms = 0; this.hold = 45; } } else this.slow *= .9;
    },
  };

  // ---- input -------------------------------------------------------------------------------------------
  const keys = {}, hold = { pump: 0, stall: 0, pop: 0 }, inp = { steer: 0, pump: 0, stall: 0, pop: 0 }; let stick = null, stickV = 0, side = 1, padWas = [], mode = 'load', paused = false;
  const K = { ArrowLeft: 'l', KeyA: 'l', ArrowRight: 'r', KeyD: 'r', ArrowUp: 'u', KeyW: 'u', ArrowDown: 'd', KeyS: 'd', Space: 'j' };
  addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return; const inUI = e.target.closest?.('select'), onBtn = e.target.closest?.('button,input'); const k = K[e.code]; if (k && mode === 'play' && !paused) { keys[k] = 1; e.preventDefault(); }
    if (e.repeat || inUI) return; S.Audio.start();
    switch (e.code) {
      case 'KeyC': if (mode === 'play' || mode === 'watch') say(Cam.cycle()); break; case 'KeyT': nextLight(); break; case 'KeyM': sound(!S.Audio.on); break; case 'KeyP': case 'Escape': if (mode === 'play') pause(!paused); else if (mode === 'watch') home(); break;
      case 'KeyH': document.body.classList.toggle('bare'); $('hud').style.opacity = document.body.classList.contains('bare') ? 0 : ''; break; case 'KeyR': if (mode === 'play' || mode === 'result') play(); break;
      case 'Enter': case 'Space': if (onBtn) return; if (mode === 'menu' || mode === 'result') { play(); e.preventDefault(); } break;
    }
  });
  addEventListener('keyup', (e) => { const k = K[e.code]; if (k) keys[k] = 0; }); addEventListener('blur', () => { for (const k in keys) keys[k] = 0; for (const k in hold) hold[k] = 0; });
  document.addEventListener('visibilitychange', () => { S.Audio.sleep(document.hidden); if (document.hidden && mode === 'play') pause(true); last = 0; });
  // drag: on a touch screen it steers, with a mouse it looks around
  canvas.addEventListener('pointerdown', (e) => { S.Audio.start(); if (mode === 'watch' && !coarse && e.button === 0 && performance.now() - watchT > 600 && e.detail === 2) return; canvas.setPointerCapture(e.pointerId); if (e.pointerType === 'touch' && mode === 'play') { stick = { id: e.pointerId, x: e.clientX }; const s = $('stick'); s.style.left = e.clientX + 'px'; s.style.top = e.clientY + 'px'; s.style.setProperty('--dx', '0px'); s.classList.add('on'); } else if (mode !== 'menu') { Cam.drag = { id: e.pointerId, x: e.clientX, y: e.clientY }; } });
  canvas.addEventListener('pointermove', (e) => { if (stick && e.pointerId === stick.id) { stickV = clamp((e.clientX - stick.x) / 58, -1, 1); $('stick').style.setProperty('--dx', stickV * 42 + 'px'); } else if (Cam.drag && e.pointerId === Cam.drag.id) { Cam.orbit[0] -= (e.clientX - Cam.drag.x) * .005; Cam.orbit[1] = clamp(Cam.orbit[1] + (e.clientY - Cam.drag.y) * .004, -.35, .9); Cam.drag.x = e.clientX; Cam.drag.y = e.clientY; } });
  const up = (e) => { if (stick && e.pointerId === stick.id) { stick = null; stickV = 0; $('stick').classList.remove('on'); } if (Cam.drag && e.pointerId === Cam.drag.id) Cam.drag = false; }; canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up); canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  for (const b of document.querySelectorAll('[data-hold]')) { const k = b.dataset.hold, on = (v) => (e) => { e.preventDefault(); hold[k] = v; b.classList.toggle('on', !!v); if (v) b.setPointerCapture?.(e.pointerId); }; b.addEventListener('pointerdown', on(1)); b.addEventListener('pointerup', on(0)); b.addEventListener('pointercancel', on(0)); }

  function readInput() {
    let pads = []; try { pads = [...(navigator.getGamepads?.() || [])]; } catch { /* an embedding page may forbid gamepads */ }
    const g = pads.find((p) => p && p.connected && p.mapping === 'standard'); let gs = 0, gu = 0, gd = 0, gj = 0;
    if (g) { const ax = g.axes[0] || 0; gs = Math.abs(ax) > .14 ? (ax - Math.sign(ax) * .14) / .86 : 0; if (g.buttons[14]?.pressed) gs = -1; if (g.buttons[15]?.pressed) gs = 1; gu = Math.max(g.buttons[7]?.value || 0, g.buttons[12]?.pressed ? 1 : 0); gd = Math.max(g.buttons[6]?.value || 0, g.buttons[13]?.pressed ? 1 : 0); gj = g.buttons[0]?.pressed ? 1 : 0; const hit = (i) => g.buttons[i]?.pressed && !padWas[i]; if (hit(3) && mode === 'play') say(Cam.cycle()); if (hit(9)) { if (mode === 'play') pause(!paused); else if (mode === 'menu' || mode === 'result') play(); } if (hit(0) && (mode === 'menu' || mode === 'result')) { S.Audio.start(); play(); } if (hit(2)) nextLight(); padWas = g.buttons.map((b) => b.pressed); }
    const raw = clamp((keys.r ? 1 : 0) - (keys.l ? 1 : 0) + stickV + gs, -1, 1);
    // left and right mean what you see: work out which way is up the face in this view, but never swap mid-turn
    if (Math.abs(raw) < .05 && Cam.out) { const v = Cam.out.view, z = v[8]; if (Math.abs(z) > .22) side = Math.sign(z); }
    inp.steer = raw * side; inp.pump = Math.max(keys.u ? 1 : 0, hold.pump, gu); inp.stall = Math.max(keys.d ? 1 : 0, hold.stall, gd); inp.pop = Math.max(keys.j ? 1 : 0, hold.pop, gj);
  }

  // ---- words on screen ---------------------------------------------------------------------------------
  const show = (id, v) => { $(id).hidden = !v; }; let tipT = 0, watchT = 0; const seen = {};
  function say(name, pts) { const d = document.createElement('div'); d.className = 'call'; d.textContent = name; if (pts) { const i = document.createElement('i'); i.textContent = '+' + pts.toFixed(1); d.append(i); } const c = $('calls'); while (c.children.length > 2) c.firstChild.remove(); c.append(d); setTimeout(() => d.remove(), 1950); }
  function tip(id, text, secs = 4) { if (mode !== 'play' || (seen[id] || 0) >= 2 || tipT > 0) return; seen[id] = (seen[id] || 0) + 1; $('tip').textContent = text; $('tip').classList.add('on'); tipT = secs; }
  const key = (k, touch) => coarse ? touch : k;
  function go(m) { mode = m; show('menu', m === 'menu'); show('result', m === 'result'); show('hud', m === 'play' || m === 'watch'); show('pause', false); paused = false; for (const id of ['score', 'speed', 'pads', 'stick']) $(id).style.visibility = m === 'play' ? '' : 'hidden'; $('bMenu').textContent = m === 'watch' ? 'Menu' : 'Pause'; $('tip').classList.remove('on'); tipT = 0; $('calls').textContent = ''; }
  function play() { S.Audio.start(); S.Audio.click(); go('play'); Game.start(false); Cam.set(Cam.mode === 'auto' || Cam.mode === 'empty' ? 'chase' : Cam.mode); canvas.focus({ preventScroll: true }); tip('steer', key('← and → steer. Turn up the face, then back down before the lip.', 'Drag with your left thumb to steer up and down the face.'), 5.5); }
  function home() { go('menu'); Game.start(true); Cam.set(calm ? 'chase' : 'auto'); S.Post.fade = 1; }
  function watch() { S.Audio.start(); go('watch'); watchT = performance.now(); if (Game.state !== 'attract') Game.start(true); Cam.set(calm ? 'chase' : 'auto'); }
  function pause(v) { paused = v; show('pause', v); S.Audio.sleep(v); if (v) $('bResume').focus(); else canvas.focus({ preventScroll: true }); last = 0; }
  function sound(v) { S.Audio.start(); S.Audio.mute(!v); store.set('sound', v ? 1 : 0); $('bSound').textContent = v ? 'Sound on' : 'Sound off'; $('bSound').setAttribute('aria-pressed', v); if (mode === 'play') say(v ? 'Sound on' : 'Sound off'); }
  function nextLight() { const k = ORDER[(ORDER.indexOf(light) + 1) % ORDER.length]; setLight(k); if (mode === 'play' || mode === 'watch') say(LIGHTS[k].name); }
  Game.on((e) => {
    const A = S.Audio; if (mode === 'menu') return; const playing = mode === 'play';
    if (e.type === 'trick' && !e.quiet) { if (playing || mode === 'watch') say(e.tube ? `${e.name} ${e.tube.toFixed(1)} s` : e.name, playing ? e.val : 0); A.chime(e.val); }
    else if (e.type === 'spit') A.spit(); else if (e.type === 'launch') A.whoosh(1); else if (e.type === 'land') A.splash(clamp(e.hard / 9, .3, 1)); else if (e.type === 'liphit') A.slap(1); else if (e.type === 'wipeout') { A.splash(1.2); if (playing) say(e.reason); } else if (e.type === 'popup') { A.slap(.5); }
    else if (e.type === 'tube') tip('out', key('Hold ↑ to drive for the exit.', 'Hold Pump to drive for the exit.'), 3); else if (e.type === 'kickout' && playing) say('Kick-out'); else if (e.type === 'result') result(e);
  });
  function result(r) {
    go('result'); S.Audio.start(); const f = (x, n = 1) => x.toFixed(n); $('rWhy').textContent = r.why; $('rScore').textContent = f(r.score); const secs = Math.round(r.time); $('rLine').textContent = `${secs} ${secs === 1 ? 'second' : 'seconds'}, ${Math.round(r.dist)} metres, top speed ${Math.round(r.top)}\u00a0km/h${r.tube > .7 ? `, longest barrel ${f(r.tube)}\u00a0s` : ''}.`;
    const by = {}; for (const t of r.tricks) { const b = by[t.name] ??= { n: 0, v: 0 }; b.n++; b.v += t.val; } const list = Object.entries(by).sort((a, b) => b[1].v - a[1].v).slice(0, 5); $('rList').replaceChildren(...list.map(([n, b]) => { const li = document.createElement('li'), a = document.createElement('b'), s = document.createElement('span'); a.style.fontWeight = 600; a.textContent = b.n > 1 ? `${n} × ${b.n}` : n; s.textContent = f(b.v); li.append(a, s); return li; })); $('rList').hidden = !list.length;
    const top = Game.best.slice(0, 2), old = +store.get('best', 0); if (r.score > old) store.set('best', f(r.score, 2)); $('rBest').textContent = (top.length > 1 ? `Best two waves today: ${f(top[0] + top[1])} out of 20. ` : '') + (r.score > old && old > 0 ? 'That is a new personal best.' : old > 0 ? `Personal best: ${f(Math.max(old, r.score))}.` : list.length ? '' : 'Turn hard near the top of the wave to start scoring.'); $('bAgain').focus({ preventScroll: true });
  }
  function coach(dt) {
    if (tipT > 0) { tipT -= dt; if (tipT <= 0) $('tip').classList.remove('on'); return; } const R = Game.ride; if (mode !== 'play' || R.mode !== 'ride' || R.rideT < 6) return; const next = Wave.softAt(R.X + Wave.xCurl + 14);
    if (next < .2 && R.X > 1.5 && R.X < 14 && !R.tubeT) tip('barrel', key('Hollow section. Stay low on the face and hold ↓ until it covers you.', 'Hollow section. Stay low on the face and hold Stall until it covers you.'), 5); else if (R.rideT > 13 && next > .6 && R.F.y < 2) tip('air', key('Go up fast and press Space at the lip to jump.', 'Go up fast and press Jump at the lip.'), 4.5); else if (R.rideT > 24 && R.X > 6) tip('out2', key('To finish the wave, hold → over the top far out on the shoulder.', 'To finish the wave, steer up and over the top far out on the shoulder.'), 4.5);
  }

  $('bPlay').onclick = $('bAgain').onclick = play; $('bWatch').onclick = watch; $('bHome').onclick = $('bQuit').onclick = () => { S.Audio.sleep(false); home(); }; $('bResume').onclick = () => pause(false); $('bCam').onclick = () => say(Cam.cycle()); $('bMenu').onclick = () => mode === 'watch' ? home() : pause(true); $('bSound').onclick = () => sound(!S.Audio.on); $('quality').value = choice; $('quality').onchange = (e) => setDetail(e.target.value, true);
  $('lights').replaceChildren(...ORDER.map((k) => { const l = document.createElement('label'), i = document.createElement('input'), s = document.createElement('span'); i.type = 'radio'; i.name = 'light'; i.value = k; i.checked = k === light; i.onchange = () => setLight(k); s.textContent = LIGHTS[k].name; l.append(i, s); return l; })); if (store.get('sound', '1') === '0') { S.Audio.on = false; $('bSound').textContent = 'Sound off'; $('bSound').setAttribute('aria-pressed', false); }

  // ---- the loop ----------------------------------------------------------------------------------------
  let last = 0, hudT = 0, frames = 0, lost = false;
  function frame(now) {
    requestAnimationFrame(frame); if (lost) return; if (!last) { last = now; return; } const iv = now - last, real = Math.min(.1, iv / 1000); last = now; if (paused) return;
    readInput(); const w = canvas.clientWidth, h = canvas.clientHeight; if (!w || !h) return; S.Render.resize(w, h, Math.min(devicePixelRatio || 1, D.dpr)); const cam = Game.update(real, inp, w / h), dt = Math.min(real, .05) * Game.slow; gov.begin();
    if (want) { applyLight(want, 1 - Math.exp(-real * 2.2)); } S.Ocean.update(Wave.time); S.Water.updateLight(S.Sky.sunDir); S.Land.sun(); if (S.Sky.step(level === 'low' ? 1 : 2) && queued) { const k = queued; queued = null; setLight(k); }
    S.Render.frame(cam, Wave.time, dt); gov.end(iv); frames++;
    const R = Game.ride, F = R.F, wipe = R.mode === 'wipe', b = Game.tumble?.b; S.Audio.update({ speed: R.speed, U: R.U, lean: R.lean, slip: R.slip, cover: R.cover, dist: (Game.state === 'result' ? 9 : R.X) + 3, air: R.mode === 'air' ? 1 : 0, foam: wipe ? 1 : smooth(.3, .9, F.foam || 0), under: S.Post.under * (b ? 1 : 0), riding: R.mode === 'ride' || R.mode === 'air' ? 1 : wipe ? .4 : 0, pan: Cam.out ? clamp(Cam.out.view[0] * -.5 * Math.sign(R.X + 6), -.6, .6) : 0, day: S.Sky.night < .5 });
    coach(real); hudT += real; if (mode === 'play' && hudT > .08) { hudT = 0; $('sNum').textContent = R.score.toFixed(1); $('vNum').textContent = Math.round((wipe ? 0 : R.speed) * 3.6); const tb = R.tubeT > .4 && R.mode === 'ride'; $('tube').classList.toggle('on', tb); if (tb) $('tube').textContent = `In the barrel ${R.tubeT.toFixed(1)} s`; }
  }

  // ---- loading -----------------------------------------------------------------------------------------
  const meter = $('meter'); const progress = (p, t) => { meter.firstElementChild.style.transform = `scaleX(${p})`; meter.setAttribute('aria-valuenow', Math.round(p * 100)); if (t) $('what').textContent = t; };
  const breathe = () => new Promise((r) => { if (document.hidden) setTimeout(r, 0); else requestAnimationFrame(() => setTimeout(r, 0)); });
  async function load() {
    const fail = (t) => { $('what').textContent = t; meter.hidden = true; }; progress(.02, 'Shaping the reef'); await breathe();
    const gl = S.GL.init(canvas); if (!gl) return fail('This browser cannot open WebGL2, which the simulator needs. Try a current version of Chrome, Edge, Firefox or Safari with hardware acceleration on.'); if (!S.GL.halfRT) return fail('This graphics chip cannot draw to high-range textures, which the light simulation needs.');
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; $('load').classList.remove('gone'); show('load', true); fail('The graphics driver reset. Reload the page to paddle back out.'); });
    level = choice === 'auto' ? (coarse ? 'medium' : 'high') : choice; D = DETAIL[level]; Wave.build(); progress(.06); await breathe();
    S.Tex.create(); S.Ocean.init(); S.Sky.init(level === 'low' || coarse ? 'low' : 'high'); S.Water.init(D.mesh); progress(.1); await breathe(); S.Spray.init(level === 'low' ? 26000 : level === 'medium' ? 40000 : 60000); S.Post.init(); S.Render.init(); S.Land.quality = level; S.Land.init(D.land); progress(.14, 'Waxing the board'); await breathe();
    let i = 0; for (const _ of S.Body.build()) { progress(.14 + .30 * Math.min(1, ++i / 8)); await breathe(); } S.Board.build(); S.Surfer.init(); progress(.45, 'Mixing the water'); await breathe();
    // shaders compile on the driver's own threads; watch them land instead of blocking
    const P = S.GL.programs, par = S.GL.par; if (par) for (let t = 0; t < 2400; t++) { const n = P.filter((p) => gl.getProgramParameter(p.id, par.COMPLETION_STATUS_KHR)).length; progress(.45 + .25 * n / P.length); if (n === P.length) break; await new Promise((r) => setTimeout(r, 25)); } for (const p of P) { p.finish(); if (!par) await breathe(); }
    progress(.72, 'Growing the island'); for (const s of S.Tex.steps()) { s(); await breathe(); } S.Land.bake(); progress(.8, 'Waiting for the light'); await breathe();
    setDetail(choice, false); setLight(light, true); while (S.Sky.busy()) { S.Sky.step(6, true); progress(.8 + .19 * S.Sky.progress()); await breathe(); }
    S.Post.adaptNow = true; if (calm) { Game.slowmo = false; Cam.calm = true; } home(); progress(1, 'Here comes a set'); requestAnimationFrame(frame); await new Promise((r) => { const w = () => frames > 6 ? r() : setTimeout(w, 30); w(); }); $('load').classList.add('gone'); setTimeout(() => show('load', lost), 950); if (!coarse) $('bPlay').focus({ preventScroll: true }); S.ready = true;
  }
  S.UI = { play, home, watch, pause, setLight, setDetail, LIGHTS, gov, inp, get mode() { return mode; }, get level() { return level; }, get frames() { return frames; } };
  load().catch((e) => { console.error(e); $('what').textContent = 'Something went wrong while loading: ' + e.message; meter.hidden = true; });
})(window.SURF);
