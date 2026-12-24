// camera_narrative.js (camera): WW.camNarrative, the 4-act narrative pacing brain, dynamic lens FOV,
// acoustic-delayed shockwave camera shake, and guaranteed 2-shot victory epilogue for the Pacific director.
// Visual only: reads the sim, never writes it; Math.random / wall clock only, never WW.rand.
window.WW = window.WW || {};
(function (WW) {
  'use strict';
  const wall = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000;
  const isND = () => !!(WW.camNormandy && WW.camNormandy.on());
  const qv = k => { try { if (typeof location === 'undefined') return false; const p = new URLSearchParams(location.search); return p.has(k) && p.get(k) !== '0' && p.get(k) !== 'false'; } catch (e) { return false; } };
  const opts = { pacing: !qv('nopacing'), fov: !qv('nofov'), shake: !qv('noshake'), tierSlow: !qv('notierslow'), epilogue: !qv('noepilogue'), diveSlow: !!qv('diveslow') };

  // ---------- per-round narrative milestones & combat heat ----------
  let firstContact = null, metAt = 0, peakHeat = 0, curHeat = 0, heatAt = 0, capitalSunk = 0, epilogueStep = 0, renderedFov = 38;
  const launches = new Map(), shakes = [], wreckPts = new WeakMap(), adjusted = new WeakSet();

  function reset() {
    firstContact = null; metAt = 0; peakHeat = 0; curHeat = 0; heatAt = wall();
    capitalSunk = 0; epilogueStep = 0; launches.clear(); shakes.length = 0;
  }
  function heatNow() {
    const now = wall(), dt = Math.max(0, now - heatAt);
    heatAt = now;
    if (dt > 0) curHeat *= Math.exp(-dt / 20);
    if (WW.game && WW.game.state === 'battle' && !metAt && WW.game.metT != null) metAt = now;
    return curHeat;
  }
  function bumpHeat(v) {
    if (isND() || !(WW.game && WW.game.state === 'battle')) return;
    curHeat = heatNow() + v;
    if (curHeat > peakHeat) peakHeat = curHeat;
  }
  function shakeOk() {
    const st = WW.game && WW.game.state;
    return !!(opts.shake && !isND() && WW.camera && WW.cam && WW.cam.mode === 'director' &&
      !WW.cam.isOverview() && !(WW.freecam && WW.freecam.active()) && (st === 'battle' || st === 'victory'));
  }
  function camDist(x, z) {
    const p = WW.camera && WW.camera.position;
    return p && x !== undefined && z !== undefined ? Math.hypot(p.x - x, p.z - z) : 1e9;
  }
  function addShake(delay, amp, dur) { if (shakes.length > 24) shakes.shift(); shakes.push({ at: wall() + delay, amp, dur }); }

  WW.on('roundStart', reset);
  WW.on('setupStart', reset);
  WW.on('waveGo', e => {
    if (isND() || !(WW.game && WW.game.state === 'battle')) return;
    const cv = (e && e.carrier) || (e && e.wave && e.wave.carrier) || (e && e.stats && e.type === 'carrier' ? e : null) ||
      (e && Array.isArray(e.members) && e.members[0] && e.members[0].carrier);
    if (cv) launches.set(cv, wall());
  });
  WW.on('contact', (a, b) => {
    if (isND() || firstContact || !(WW.game && WW.game.state === 'battle')) return;
    const ship = (a && a.stats) ? a : (a && (a.ship || a.target || a.contact)) || null;
    const plane = (b && b.pt) ? b : (a && (a.by || a.plane || a.spotter)) || null;
    firstContact = { at: wall(), plane: plane && plane.pt ? plane : null, ship };
  });
  WW.on('shipSunk', e => {
    const s = (e && e.stats) ? e : (e && e.ship);
    if (!s || isND()) return;
    const cap = s.type === 'carrier' || s.type === 'battleship';
    if (cap) capitalSunk++;
    bumpHeat(cap ? 3.5 : 1.6);
  });
  WW.on('shellLanded', e => { if (e && (e.ship || e.hit === true)) bumpHeat(e.cal === 'big' ? 0.55 : 0.25); });
  WW.on('weaponImpact', e => {
    if (!e || !e.ship) return;
    bumpHeat((e.ship.type === 'carrier' || e.ship.type === 'battleship') ? 2.2 : 1.1);
    if (!shakeOk()) return;
    const d = camDist(e.x !== undefined ? e.x : e.ship.x, e.z !== undefined ? e.z : e.ship.z);
    if (d < 110) addShake(d > 35 ? d / 40 : 0, (e.kind === 'torpedo' ? 0.009 : 0.007) * WW.clamp(1.1 - d / 110, 0.2, 1), 0.75);
  });
  WW.on('deckHit', e => {
    bumpHeat(3.0);
    if (!shakeOk()) return;
    const s = e && (e.ship || (e.stats ? e : null)), d = camDist(s ? s.x : e && e.x, s ? s.z : e && e.z);
    if (d < 200) addShake(d > 45 ? d / 36 : 0, 0.010 * WW.clamp(1.2 - d / 190, 0.2, 1), 1.0);
  });
  WW.on('magazine', e => {
    bumpHeat(3.8);
    if (!shakeOk()) return;
    const s = e && (e.ship || (e.stats ? e : null)), d = camDist(s ? s.x : e && e.x, s ? s.z : e && e.z);
    if (d < 260) addShake(d > 45 ? d / 36 : 0, 0.014 * WW.clamp(1.3 - d / 240, 0.25, 1), 1.25);
  });
  WW.on('shellFired', e => {
    if (WW.game && WW.game.state === 'battle' && !metAt && WW.game.metT != null) metAt = wall();
    if (!e || e.cal !== 'big' || !shakeOk()) return;
    const s = e.ship || e.owner, d = camDist(e.x !== undefined ? e.x : s && s.x, e.z !== undefined ? e.z : s && s.z);
    if (d < 55) addShake(0, 0.0045 * WW.clamp(1 - d / 55, 0.2, 1), 0.45);
  });

  // ---------- 4-act state machine & editing grammar ----------
  function act() {
    const st = WW.game && WW.game.state;
    if (isND() || (st !== 'battle' && st !== 'victory')) return 'idle';
    if (st === 'victory') return 'epilogue';
    const h = heatNow(), now = wall(), rt = WW.game.roundTime || 0;
    const ships = (WW.world && WW.world.ships) || [], evs = (WW.camDirector && WW.camDirector.events) ? WW.camDirector.events() : [];
    if ((WW.camScenes && WW.camScenes.isCataclysm && ships.some(s => !s.removed && WW.camScenes.isCataclysm(s))) ||
        evs.some(v => (v.target && (v.target.type === 'carrier' || v.target.type === 'battleship') && v.t <= 24) || v.kill) ||
        evs.filter(v => v.t <= 14).length >= 2 || (metAt > 0 && now - metAt < 25)) return 'climax';
    const broken = !!(WW.fleetCmd && WW.fleetCmd.side && WW.sides && WW.sides().some(n => { const B = WW.fleetCmd.side(n); return B && B.brokenAt > 0; }));
    if ((broken || (capitalSunk > 0 && rt > 260 && h < Math.max(1.5, peakHeat * 0.28))) && !evs.some(v => v.t < 20 && v.weight >= 8.5)) return 'falling';
    if (rt < 95 && WW.game.metT == null && h < 1.5 && !evs.some(v => v.t < 22)) return 'opening';
    return 'rising';
  }
  function durScale(shot) {
    if (!opts.pacing || isND() || !shot || shot.nd || shot.stage || shot.finale || shot.pr >= 99 ||
        shot.kind === 'brace' || shot.kind === 'cataclysm' || shot.kind === 'profile') return 1;
    const a = act();
    return a === 'opening' ? 1.18 : a === 'climax' ? 0.88 : a === 'falling' ? 1.38 : 1;
  }
  function fadeSec(shot) {
    if (!opts.pacing || isND() || (shot && shot.nd)) return 0.5;
    const a = act();
    return a === 'opening' ? 0.8 : a === 'climax' ? 0.32 : a === 'falling' ? 1.0 : a === 'epilogue' ? 1.1 : 0.5;
  }
  function minCutT() {
    if (!opts.pacing || isND()) return 4.0;
    const a = act();
    return a === 'falling' ? 6.5 : a === 'opening' ? 5.2 : a === 'climax' ? 3.5 : 4.0;
  }
  function suppressWide() { return !!(opts.pacing && !isND() && act() === 'climax'); }

  // ---------- narrative beats & falling-action candidates ----------
  const wRank = w => { const t = (w && (w.type || (w.ship && w.ship.type))) || ''; return t === 'carrier' ? 4 : t === 'battleship' ? 3 : t === 'cruiser' ? 2 : 1; };
  function wreckPt(w) {
    let p = wreckPts.get(w);
    if (!p) wreckPts.set(w, p = { x: w.x, z: w.z, y: 0, diorama: true });
    p.x = w.x; p.z = w.z; return p;
  }
  function adjustCandidates(list) {
    if (!opts.pacing || isND() || !list || adjusted.has(list) || act() !== 'falling') return;
    adjusted.add(list);
    for (const c of list) {
      const s = c && c.subj;
      if (!s || !s.pt) continue;
      if (s.mission === 'rescue' && (s.state === 'alight' || s.state === 'afloat' || s.state === 'liftoff')) c.pr = Math.max(c.pr, 8.9);
      else if (!s.ordnance && s.mission !== 'rescue') c.pr -= 2.6;
    }
  }

  (WW.camHooks = WW.camHooks || []).push((add, dur) => {
    if (!opts.pacing || isND() || !(WW.game && WW.game.state === 'battle')) return;
    const A = act(), now = wall(), ships = WW.world.ships || [], planes = WW.world.planes || [];
    const big = WW.camScenes && WW.camScenes.bigNow ? WW.camScenes.bigNow() : 0;
    for (const [cv, at] of launches) {
      if (now - at > 20) { launches.delete(cv); continue; }
      if (!cv || !cv.alive || cv.removed || cv.submerged) continue;
      if (planes.some(p => p.alive && !p.removed && p.carrier === cv && (p.state === 'takeoff' || (p.y > 0.5 && p.y < 30 && WW.dist(p.x, p.z, cv.x, cv.z) < 60))))
        add(A === 'opening' ? 8.1 : 7.3, 'low', cv, { dur: dur(11, 14), label: 'Strike launching from ' + (cv.name || 'the carrier') });
    }
    if (firstContact && now - firstContact.at <= 12 && big < 7.5) {
      let sp = null, foe = null, bd = 280;
      for (const p of planes) if (p.alive && !p.removed && (p.kind === 'scout' || p.kind === 'flyingboat'))
        for (const s of ships) if (s.alive && !s.removed && !s.submerged && s.nation && s.nation !== p.nation) {
          const d = WW.dist(p.x, p.z, s.x, s.z); if (d <= bd) { bd = d; sp = p; foe = s; }
        }
      if (sp && foe) add(7.9, 'chase', sp, { target: foe, dur: dur(9, 12), label: 'Enemy fleet sighted' });
    }
    if ((A === 'opening' || A === 'falling') && big < 7.5) {
      for (const cv of ships) {
        if (!cv.alive || cv.removed || cv.type !== 'carrier') continue;
        const h = cv.heading || 0, L = (cv.stats && cv.stats.length) || 20, sx = cv.x - Math.cos(h) * L * 0.5, sz = cv.z - Math.sin(h) * L * 0.5;
        let n = 0;
        for (const p of planes) if (p.alive && !p.removed && p.state === 'landing' && WW.dist(p.x, p.z, sx, sz) <= 90 && ++n >= 2) break;
        if (n >= 2) add(6.4, 'low', cv, { dur: dur(12, 15) });
      }
    }
    if (metAt > 0 && now - metAt <= 18) {
      let best = null, bt = null, bsc = -1;
      for (const s of ships) {
        if (!s.alive || s.removed || (s.type !== 'battleship' && s.type !== 'cruiser')) continue;
        const fr = WW.camScenes && WW.camScenes.firedBy ? WW.camScenes.firedBy(s) : null;
        const hot = fr && now - fr.at < 8 && fr.target && fr.target.stats && !fr.target.isLand && !fr.target.isBase && fr.target.alive;
        const t = hot ? fr.target : (s.target && s.target.stats && !s.target.isLand && !s.target.isBase && s.target.alive &&
          WW.dist(s.x, s.z, s.target.x, s.target.z) < ((s.stats && s.stats.range) || 200) ? s.target : null);
        const sc = t ? (s.type === 'battleship' ? 2 : 1) + (hot ? 2 : 0) : -1;
        if (sc > bsc) { bsc = sc; best = s; bt = t; }
      }
      if (best) add(8.8, 'duel', best, { target: bt, dur: dur(12, 15), label: 'The battle lines open fire' });
    }
    const tasks = WW.endgame && WW.endgame.tasks ? WW.endgame.tasks() : null;
    if (tasks) {
      const seen = new Set();
      for (const t of tasks) {
        const b = t && !t.done && t.by;
        if (!b || !b.alive || b.removed || seen.has(b) || WW.dist(b.x, b.z, t.x, t.z) >= 55) continue;
        seen.add(b);
        add(A === 'falling' ? 8.8 : 7.5, 'orbit', b, {
          r: Math.max(26, ((b.stats && b.stats.length) || 12) * 1.6 + 10), hgt: 0.12, w: 0.03, dur: dur(13, 17),
          label: (b.name || 'Destroyer') + ' picking up survivors'
        });
      }
    }
    if (A === 'falling') {
      for (const p of planes) if (p.alive && !p.removed && p.mission === 'rescue' && (p.state === 'alight' || p.state === 'afloat' || p.state === 'liftoff'))
        add(8.9, 'orbit', p, { r: 28, hgt: 0.12, w: 0.03, dur: dur(12, 16), label: 'Catalina picking up survivors' });
    }
    for (const s of ships) if (s.alive && !s.removed && s.type === 'destroyer' && s.scuttle && s.scuttle.alive && !s.scuttle.removed && WW.dist(s.x, s.z, s.scuttle.x, s.scuttle.z) < 95)
      add(9.2, 'duel', s, { target: s.scuttle, dur: dur(12, 16), label: (s.name || 'Destroyer') + ' scuttling ' + (s.scuttle.name || 'the hulk') });
    if (A === 'falling') {
      let bw = null, bwr = -1;
      for (const w of (WW.world && WW.world.wrecks) || []) {
        if (!w || !((w.top > 0.4) || (w.born !== undefined && WW.time && WW.time.now - w.born < 75))) continue;
        const rk = wRank(w) * 10 + (w.top || 0); if (rk > bwr) { bwr = rk; bw = w; }
      }
      if (bw) add(7.5, 'orbit', wreckPt(bw), { r: 42, hgt: 0.12, w: 0.025, dur: dur(14, 18) });
      for (const s of ships) if (s.alive && !s.removed && !s.submerged && !s.sinking && s.hp < 0.55 * s.maxHp && (s.fireN > 0 || (s.ai && s.ai.withdrawing)))
        add(7.6, 'low', s, { dur: dur(14, 18) });
    }
  });

  // ---------- dynamic lens FOV ----------
  function fovFor(shot) {
    if (!opts.fov || isND() || (shot && shot.nd) || (WW.cam && WW.cam.isOverview && WW.cam.isOverview()) || (WW.freecam && WW.freecam.active()) || !shot) return 38;
    const k = shot.kind, f = k === 'duel' ? 30 : (k === 'profile' || k === 'wide') ? 32 : k === 'aa' ? 43 : k === 'cataclysm' ? 42 : (shot.story && shot.sk === 'water') ? 42 : 38;
    return WW.clamp(f, 30, 43);
  }
  function setCamFov(c, f) { if (c && Math.abs(c.fov - f) >= 1e-3) { c.fov = f; if (c.updateProjectionMatrix) c.updateProjectionMatrix(); } }
  function primeFov(camera, shot) { setCamFov(camera, fovFor(shot)); }
  function holdFadeFov(camera) { setCamFov(camera, renderedFov); }
  function stepFov(camera, shot, rdt) {
    if (!camera) return;
    const tgt = fovFor(shot);
    setCamFov(camera, rdt > 0 ? camera.fov + (tgt - camera.fov) * (1 - Math.exp(-rdt * 2.4)) : tgt);
  }
  function updateFov(camera, shot, snap, rdt) { if (snap) primeFov(camera, shot); else stepFov(camera, shot, rdt); }

  // ---------- acoustic-delayed shockwave & gunfire shake ----------
  function applyShake(camera) {
    if (camera) renderedFov = camera.fov || 38;
    if (!camera || !shakes.length) return;
    if (!shakeOk()) { if (isND() || !opts.shake) shakes.length = 0; return; }
    if (!camera.rotateX) return;
    const now = wall();
    let pitch = 0, yaw = 0, roll = 0;
    for (let i = shakes.length - 1; i >= 0; i--) {
      const imp = shakes[i], t = now - imp.at;
      if (t >= imp.dur) { shakes.splice(i, 1); continue; }
      if (t < 0) continue;
      const env = imp.amp * Math.exp(-t * 3.8);
      pitch += env * Math.sin(t * 29); yaw += env * Math.cos(t * 43) * 0.55; roll += env * Math.sin(t * 37 + 1.1) * 0.45;
    }
    if (!pitch && !yaw && !roll) return;
    camera.rotateX(WW.clamp(pitch, -0.024, 0.024)); camera.rotateY(WW.clamp(yaw, -0.02, 0.02)); camera.rotateZ(WW.clamp(roll, -0.02, 0.02));
    if (camera.updateMatrixWorld) camera.updateMatrixWorld();
  }

  // ---------- guaranteed 2-shot victory epilogue ----------
  function victoryShot(ls) {
    if (!opts.epilogue || isND()) return null;
    epilogueStep = 1;
    if (ls && ls.s && !ls.s.removed && wall() - ls.at <= 28) {
      const len = (ls.s.stats && ls.s.stats.length) || 20;
      return { shot: { kind: WW.camScenes ? 'profile' : 'orbit', subj: ls.s, r: Math.max(30, len * 1.5 + 10), w: 0.05, hgt: 0.16, dur: 8.5, pr: 99,
        finale: { epilogue: 1, case1: true, s: ls.s, x: ls.x, z: ls.z } }, slow: 3.5 };
    }
    const fin = { epilogue: 2, winner: WW.game && WW.game.winner };
    const ships = (WW.world && WW.world.ships) || [], planes = (WW.world && WW.world.planes) || [];
    for (const t of (WW.endgame && WW.endgame.tasks ? WW.endgame.tasks() : [])) {
      const b = t && !t.done && t.by;
      if (b && b.alive && !b.removed && WW.dist(b.x, b.z, t.x, t.z) < 80)
        return { shot: { kind: 'orbit', subj: b, r: Math.max(26, ((b.stats && b.stats.length) || 12) * 1.6 + 10), hgt: 0.12, w: 0.03, dur: 8.5, pr: 99, finale: fin }, slow: 0 };
    }
    const cat = planes.find(p => p.alive && !p.removed && p.mission === 'rescue' && (p.state === 'alight' || p.state === 'afloat' || p.state === 'liftoff'));
    if (cat) return { shot: { kind: 'orbit', subj: cat, r: 28, hgt: 0.12, w: 0.03, dur: 8.5, pr: 99, finale: fin }, slow: 0 };
    let bw = null, bwr = -1;
    for (const w of (WW.world && WW.world.wrecks) || []) if (w && wRank(w) > bwr) { bwr = wRank(w); bw = w; }
    if (bw || ls) return { shot: { kind: 'orbit', subj: { x: bw ? bw.x : ls.x, z: bw ? bw.z : ls.z, y: 0, diorama: true }, r: 44, hgt: 0.12, w: 0.025, dur: 8.5, pr: 99, finale: fin }, slow: 0 };
    const crip = ships.find(s => s.alive && !s.removed && !s.submerged && (s.fireN > 0 || (s.ai && s.ai.withdrawing) || s.hp < s.maxHp * 0.85)) ||
      ships.find(s => s.alive && !s.removed && !s.submerged && (!fin.winner || s.nation !== fin.winner)) || ships.find(s => s.alive && !s.removed && !s.submerged);
    return { shot: crip ? { kind: 'low', subj: crip, dur: 8.5, pr: 99, finale: fin } : { kind: 'wide', dur: 8.5, pr: 99, finale: fin }, slow: 0 };
  }
  function codaShot(f) {
    epilogueStep = 2;
    if (f && f.case1 && f.s) {
      const r = WW.endgame && WW.endgame.rescuerNear ? WW.endgame.rescuerNear(f.s.nation, f.x, f.z, 400) : null;
      if (r && !r.removed) return { kind: 'orbit', subj: r, r: Math.max(26, ((r.stats && r.stats.length) || 12) * 1.6 + 10), dur: 10, w: 0.04, hgt: 0.14, pr: 99, finale: { coda: true } };
      return { kind: 'orbit', subj: { x: f.x, z: f.z, y: 0, diorama: true }, r: 34 + ((f.s.stats && f.s.stats.length) || 20) * 0.6, dur: 10, w: 0.035, hgt: 0.12, pr: 99, finale: { coda: true } };
    }
    const live = ((WW.world && WW.world.ships) || []).filter(o => o.alive && !o.removed && !o.submerged);
    const win = (f && f.winner) || (WW.game && WW.game.winner), grp = win ? live.filter(o => o.nation === win) : live;
    const score = o => (o.flagship || o.isFlagship ? 1000 : 0) + (o.type === 'carrier' || o.type === 'battleship' ? 300 : 0) + ((o.stats && o.stats.length) || 0);
    const pool = (grp.length ? grp : live).slice().sort((a, b) => score(b) - score(a));
    return { kind: 'wide', anchor: pool[0] || null, dur: 10, pr: 99, finale: { coda: true } };
  }

  WW.camNarrative = {
    opts, act, durScale, fadeSec, minCutT, suppressWide, adjustCandidates,
    fovFor, primeFov, holdFadeFov, stepFov, updateFov, applyShake, victoryShot, codaShot,
    _dbg: () => ({ act: act(), curHeat, peakHeat, capitalSunk, metAt, firstContact, launches: launches.size, shakes: shakes.length, epilogueStep, opts })
  };
})(window.WW);
