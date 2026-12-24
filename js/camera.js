// camera.js (integrator): a "director" camera. In battle it picks an interesting subject (a ship
// sinking, a torpedo run, a dive-bomb attack, a carrier launch, a dogfight, a battleship firing) and
// films it with a slow, eased orbit / chase / fly-by / wide shot of 6-12 s, then cuts to the next one.
// One drama scale ranks every candidate (planes here and in the hooks, ships and the base in camera_scenes.js,
// imminent attacks in camera_follow.js; the ladder in camera_score.js, which also re-evaluates the running shot once a
// second and takes the camera to a bigger action elsewhere); a shot committed to an attack is LOCKED (camera_lock.js) until its result,
// and a sinking or a magazine explosion cuts in through interrupt(). Setup mode (and 'map' mode, key C) uses a
// high overview of the whole map.
// Normandy (camera_normandy.js, WW.camNormandy): its land-battle shots carry shot.nd; they get their own goal (before
// the hand-offs and scenes), their own ground-level sanity (keepSane's floors are for ships: 11 u over a beach), their
// own lock (camera_lock.js) and a beach establishing shot instead of the fleet 'wide'. Every hook is gated on shot.nd
// or WW.camNormandy.on(), so the Pacific director is unchanged.
window.WW = window.WW || {};
(function (WW) {
  const W = WW.cfg.MAP_W, H = WW.cfg.MAP_H;
  const OV_PITCH = 52 * Math.PI / 180;
  let camera = null, mapDist = 500, mapTz = H / 2;
  const P = new THREE.Vector3(), L = new THREE.Vector3();        // current camera position / look point
  const gP = new THREE.Vector3(), gL = new THREE.Vector3();      // goals for this frame
  const gP0 = new THREE.Vector3(), gL0 = new THREE.Vector3();    // last frame's goals (easeTo(): the goal's motion over the frame)
  let g0ok = false;
  // easeTo(V, g0, g1, k, dt): V eased toward a MOVING goal at rate k over a frame of dt s in which the goal went from g0 to
  // g1: the exact step of dV/dt = k (g - V) with g moving linearly over the frame. The plain V.lerp(g1, 1 - exp(-k dt))
  // treats the goal's move as a jump at the frame's start, so the camera's lag behind a moving subject depends on the
  // frame's length (about v dt / 2 more): an uneven frame clock (a 120 Hz display that overruns a vsync now and then,
  // a 144 Hz one under the 60 fps cap) made a steady chase shake by that difference. This one is the same at any frame
  // rate (a still goal: the same as the lerp). Shared with freecam.js (WW.cam.easeTo).
  function easeTo(V, g0, g1, k, dt) {
    if (!(dt > 0)) return V;
    const e = Math.exp(-k * dt), r = k * dt > 1e-6 ? (1 - e) / (k * dt) : 1;
    V.x = g1.x + (V.x - g0.x) * e - (g1.x - g0.x) * r;
    V.y = g1.y + (V.y - g0.y) * e - (g1.y - g0.y) * r;
    V.z = g1.z + (V.z - g0.z) * e - (g1.z - g0.z) * r;
    return V;
  }
  const _c = new THREE.Vector3(), _f = new THREE.Vector3();
  let manual = false, shot = null, lastKind = '', lastSubj = null, recent = [], recentCls = [], shotCount = 0, snapNext = true, forced = null, lastWide = -9, lastSunk = null;

  // ---------- overview fit (setup / map mode) ----------
  function placeOverview(d, tz) {
    camera.position.set(W / 2, d * Math.sin(OV_PITCH), tz + d * Math.cos(OV_PITCH));
    camera.lookAt(W / 2, 0, tz); camera.updateMatrixWorld();
  }
  const CORNERS = [[-4, -4], [W + 4, -4], [-4, H + 4], [W + 4, H + 4]];
  function ndc(d, tz) {
    placeOverview(d, tz);
    let mx = 0, y0 = 9, y1 = -9;
    for (const [x, z] of CORNERS) { _c.set(x, 0, z).project(camera); mx = Math.max(mx, Math.abs(_c.x)); y0 = Math.min(y0, _c.y); y1 = Math.max(y1, _c.y); }
    return { mx, y0, y1 };
  }
  function centreTz(d) {
    let lo = 0, hi = H;
    for (let i = 0; i < 20; i++) { const m = (lo + hi) / 2, r = ndc(d, m); if (r.y0 + r.y1 > 0) hi = m; else lo = m; }
    return (lo + hi) / 2;
  }
  function fitMap() {
    let lo = 100, hi = 3000;
    for (let it = 0; it < 22; it++) { const d = (lo + hi) / 2, r = ndc(d, centreTz(d)); if (r.mx <= 0.94 && r.y1 <= 0.9 && r.y0 >= -0.94) hi = d; else lo = d; }
    mapDist = hi; mapTz = centreTz(hi);
  }

  // ---------- subjects ----------
  const ease = x => x * x * (3 - 2 * x);
  function pos(o, out) { return out.set(o.x, o.y !== undefined ? o.y : 0, o.z); }
  function gone(o) { return !o || o.removed; }
  function fleetCentre(nation) {
    let x = 0, z = 0, n = 0;
    for (const s of WW.world.ships) if (s.alive && (!nation || s.nation === nation)) { x += s.x; z += s.z; n++; }
    return n ? { x: x / n, z: z / n } : { x: W / 2, z: H / 2 };
  }
  // where the two fleets are closest (the front line)
  function frontCentre() {
    let best = null, bd = 1e12;
    const us = WW.world.ships.filter(s => s.alive && s.nation === 'USN'), js = WW.world.ships.filter(s => s.alive && s.nation === 'IJN');
    for (const a of us) for (const b of js) { const d = WW.dist2(a.x, a.z, b.x, b.z); if (d < bd) { bd = d; best = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, d: Math.sqrt(d) }; } }
    return best || Object.assign(fleetCentre(), { d: 200 });
  }
  const PFK = WW.cfg.PLANE_FRAME || 1;   // plane framing distances close in with the plane size (camera_story_shots FK)
  // the default follow rate on a plane: the eased camera trails a moving subject by speed / rate, so a smaller plane
  // needs a crisper follow to fill the frame as at the 0.82 scale (0.9 there; 1.8 at true size)
  const PLANE_KP = 0.9 * Math.max(1, Math.pow(0.82 / 1.7, 0.6) / PFK);
  // Quiet stretches alternate long waterline shots with occasional fixed fleet views.
  const dur = (a, b) => a + (b - a) * Math.random(); // camera: Math.random, never WW.rand (seeded rounds)
  // the distance at which a hull `len` long, seen broadside, fills `f` of the frame width
  function fillR(len, f) { return len / (f * 2 * Math.tan(camera.fov * Math.PI / 360) * camera.aspect); }
  const shipR = (s, f, extra) => Math.max(fillR(s.stats.length, f), s.stats.length * 0.5 + 9) + (extra || 0);
  const SHIP_V = { carrier: 2.2, battleship: 2.2, cruiser: 1.7, destroyer: 1.2, submarine: 0.6, pt: 0.7 };
  // quiet-moment ship shots: the best few ships (big, fighting, near the enemy, carrying planes), each as a low
  // waterline pass, a low orbit or a fly-by along the beam
  function shipShots(add) {
    const f = frontCentre(), list = [];
    for (const s of WW.world.ships) {
      if (!s.alive || s.removed || s.submerged) continue;
      let sc = SHIP_V[s.type] || 1;
      if (s.target && WW.dist(s.x, s.z, s.target.x, s.target.z) < 200) sc += 1.2;            // in a gunfight
      sc += 1 - WW.clamp(WW.dist(s.x, s.z, f.x, f.z) / 400, 0, 1);                            // near the front line
      if (s.type === 'carrier' && WW.world.planes.some(p => p.carrier === s && p.alive && p.y < 25)) sc += 0.8; // planes over the deck
      list.push({ s, sc });
    }
    list.sort((a, b) => b.sc - a.sc);
    for (const { s, sc } of list.slice(0, 3)) {
      const r = Math.random(), pr = 2.6 + sc * 0.6;
      if (r < 0.5) add(pr, 'low', s, { dur: dur(11, 15) });
      else if (r < 0.8) add(pr, 'orbit', s, { r: shipR(s, 0.36), dur: dur(12, 16), w: 0.035, hgt: 0.14 });
      else add(pr, 'flyby', s, { dur: dur(12, 16) });
    }
  }
  function candidates() {
    const out = [], add = (pr, kind, subj, extra) => out.push(Object.assign({ pr, jit: Math.random() * 2, kind, subj }, extra || {})); // pr: the drama (camera_score.js ladder); jit: the pick's dice
    shipShots(add);
    const scenes = !!WW.camScenes; // the sinking, the gun duel, the straddle, the base: camera_scenes.js (the hooks)
    for (const s of WW.world.ships) {
      if (s.removed) continue;
      if (!scenes && s.sinking && s.sinkT < 4) add(10, 'orbit', s, { r: shipR(s, 0.36, 4), dur: dur(14, 18), w: 0.05 });
      if (!s.alive) continue;
      if (s.hp < s.maxHp * 0.5 && s.type !== 'pt') add(5, 'orbit', s, { r: shipR(s, 0.38), dur: dur(13, 18), w: 0.045, hgt: 0.2, loa: s.target }); // burning
      const t = s.target, d = t ? WW.dist(s.x, s.z, t.x, t.z) : 1e9;
      // a ship closing on its target: over its turrets toward the target (camera_scenes.js duel; the scenes add the firing duel itself)
      if (s.type === 'battleship' && t && d < 170) add(scenes ? 4.5 : 6, scenes ? 'duel' : 'flyby', s, { dur: dur(15, 20), target: t });
      else if (s.type === 'cruiser' && t && d < 120) add(scenes ? 3.5 : 4.5, scenes ? 'duel' : 'chase', s, { dur: dur(13, 17), target: t });
      else if ((s.type === 'destroyer' || s.type === 'pt') && t && d < 90) add(scenes ? 3 : 4, scenes ? 'duel' : 'chase', s, { dur: dur(12, 15), target: t });
      if (s.type === 'carrier' && WW.world.planes.some(p => p.carrier === s && p.state === 'takeoff')) add(5.5, 'flyby', s, { dur: dur(15, 20) }); // a launch: a fine quiet-moment pick, not worth a cut
      if (s.type === 'submarine' && s.ai && s.ai.evadeT > 7) add(5, 'chase', s, { dur: dur(12, 15) });
    }
    for (const p of WW.world.planes) {
      if (!p.alive) continue;
      const ace = (p.ace ? 1 : 0) + Math.min(0.5, (+p.kills || 0) * 0.25); // aces (if the game tracks them) draw the eye a little (never over a ship being hit)
      // an attack UNDER WAY: the run low beside the plane with the ship ahead (the story chase framing), the dive from above and
      // behind the diver looking down at the deck, or from the deck looking up through the flak (camera_scenes.js aa)
      if (p.kind === 'torpedo' && p.phase === 'run' && p.target) add(8.5 + ace, 'chase', p, { dur: dur(12, 14), target: p.target });
      else if (p.kind === 'dive' && p.state === 'attack' && p.target && p.target.alive && (p.phase === 'roll' || p.phase === 'dive')) add(8.2 + ace, 'chase', p, { dur: dur(10, 13), target: p.target, back: 18 });
      else if (p.kind === 'dive' && p.state === 'attack' && p.target && p.target.alive) add((scenes ? 6.5 : 7.5) + ace, 'orbit', p.target, { r: shipR(p.target, 0.34, 6), dur: dur(13, 16), w: 0.05, hgt: 0.34, plane: p });
      else if (p.kind === 'fighter' && p.state === 'attack' && p.foe) add(6.5 + ace, 'ots', p, { dur: dur(10, 13) }); // over the shoulder (camera_action.js)
      else if (p.state === 'transit' && p.ordnance) add(3 + ace, 'chase', p, { dur: dur(12, 15) });
    }
    (WW.camHooks || []).forEach(f => { try { f(add, dur); } catch (e) { /* never break the director */ } }); // air_aces.js, air_scouts.js
    if (WW.camNormandy && WW.camNormandy.on()) WW.camNormandy.damp(out); // Normandy: the ship-scale shots are quiet-moment picks; the land battle leads
    return out;
  }
  function pickShot() {
    const sc = WW.camStory && WW.camStory.pick(); // story mode (camera_story.js) owns the cuts while it runs
    if (sc) return startShot(sc);
    if (shot && shot.finale && !shot.finale.coda) return coda(shot.finale);
    const ac = WW.camDirector && !(WW.camNormandy && WW.camNormandy.on()) && WW.camDirector.arcPick(); // a ship arc's next shot, or the establishing shot after an arc (camera_director.js)
    if (ac) { if (ac.kind === 'wide') lastWide = shotCount; return startShot(ac); }
    shotCount++;
    let best = null;
    const opening = shotCount === 1 && WW.game && WW.game.state === 'battle';
    const planes = recentCls.length >= 3 && recentCls.every(k => k === 'plane'), ships = recentCls.length >= 3 && recentCls.every(k => k !== 'plane');
    if (!opening) for (const c of candidates()) {
      let s = c.pr + c.jit;
      if (c.kind === lastKind) s -= 2.5;
      if (c.subj && (c.pr < 7 || c.subj.state === 'depart') && recent.includes(c.subj)) s -= 5; // no repeats back-to-back (an action is allowed back)
      const cls = clsOf(c);
      if (planes && cls !== 'plane') s += 1.5; else if (ships && cls === 'plane') s += 1; // variety: three of a kind in a row tips the next pick
      if (!best || s > best.score) { best = c; best.score = s; }
    }
    if (shot && shot.kind === 'wide' && shot.anchor && shot.anchor.alive && !shot.anchor.submerged &&
        best && best.pr < 7.5 && !opening && !shot.nd) {
      // Cut closer on the same ship, keeping her bow pointed the same way.
      best = { kind: 'low', subj: shot.anchor, matchSide: shot.side, hard: true, dur: dur(11, 15), pr: 5 };
    }
    if (opening || (shotCount - lastWide >= 5 && (!best || best.score < 6) && Math.random() < 0.35) || !best) {
      const nw = WW.camNormandy && WW.camNormandy.on() ? WW.camNormandy.wide(opening) : null; // Normandy: the beach, not the fleet
      best = nw || { kind: 'wide', dur: opening ? dur(16, 20) : dur(12, 16) }; lastWide = shotCount;
    }
    startShot(best);
  }
  // the class of a candidate's subject (variety): 'plane', 'base', 'ship' (or 'wide')
  function clsOf(c) {
    const s = c.plane || c.subj;
    if (c.kind === 'wide') return 'wide';
    if (!s || s.isBase || s.diorama) return 'base';
    return s.stats ? 'ship' : 'plane';
  }
  // after the finale: the rescuer at the wreck, else a low orbit over the boats where she went down
  function coda(f) {
    if (f.epilogue && WW.camNarrative) return startShot(WW.camNarrative.codaShot(f));
    const r = WW.endgame && WW.endgame.rescuerNear ? WW.endgame.rescuerNear(f.s.nation, f.x, f.z, 400) : null;
    if (r && !gone(r)) return startShot({ kind: 'orbit', subj: r, r: shipR(r, 0.3, 6), dur: 10, w: 0.04, hgt: 0.14, pr: 99, finale: { coda: true } });
    startShot({ kind: 'orbit', subj: { x: f.x, z: f.z, y: 0, diorama: true }, r: 34 + f.s.stats.length * 0.6, dur: 10, w: 0.035, hgt: 0.12, pr: 99, finale: { coda: true } });
  }
  // A locked-off fleet view. Aim ahead of one large hull and try both
  // quarters. Fit its whole passage, then prefer layers of escorts beyond it.
  // Only sampled at the cut. The ships supply all the motion in this shot.
  function fleetView(sh) {
    const live = WW.world.ships.filter(o => o.alive && !o.removed && !o.submerged);
    const win = WW.game.state === 'victory' && WW.game.winner;
    const anchor = live.includes(sh.anchor) ? sh.anchor : null;
    const near = anchor || (live.includes(lastSubj) ? lastSubj : null);
    const nation = win || (near && near.nation) || (Math.random() < 0.5 ? 'USN' : 'IJN');
    const group = live.filter(o => o.nation === nation);
    const lead = anchor || (group.length ? group : live).sort((a, b) => b.stats.length - a.stats.length)[0];
    if (!lead) {
      const f = frontCentre();
      Object.assign(sh, { cx: f.x, cz: f.z, r: 110, a0: 1, w: 0, centred: true });
      return;
    }
    const len = lead.stats.length, h = lead.heading, fx = Math.cos(h), fz = Math.sin(h);
    const speed = Math.max(lead.speed, lead.stats.speed * 0.55) * WW.time.base * WW.time.scale;
    const travel = Math.min(65, speed * sh.dur);
    if (speed > 0) sh.dur = Math.min(sh.dur, travel / speed);
    const x = lead.x + fx * travel * 0.5, z = lead.z + fz * travel * 0.5;
    const span = (travel + len) * 0.5;
    const pts = [-span, 0, span].map(t => ({ x: x + fx * t, y: 2, z: z + fz * t, obj: lead, w: 4, need: true }));
    for (const o of live) if (o !== lead && WW.dist(x, z, o.x, o.z) < 200)
      pts.push({ x: o.x, y: 2, z: o.z, obj: o, w: 0.65 });
    const minR = Math.max(65, fillR(span * 2, 0.72), fillR(len, 0.28));
    let best = -Infinity;
    for (const side of [-1, 1]) for (const angle of [1.15, 1.65, 2.12]) for (const scale of [1, 1.4]) {
      const a = h + side * angle, r = minR * scale;
      _c.set(x + Math.cos(a) * r, Math.max(15, r * 0.18), z + Math.sin(a) * r);
      _f.set(x, 0, z);
      // On very narrow screens every candidate can sit outside the map.
      const outside = _c.x < -120 || _c.x > W + 120 || _c.z < -120 || _c.z > H + 120;
      const score = (WW.camDirector ? WW.camDirector.frameCheck(_c, _f, pts, lead) : 0) - 3 * (scale - 1) - (outside ? 1000 : 0);
      if (score > best) {
        best = score;
        Object.assign(sh, { anchor: lead, cx: x, cz: z, r, a0: a, w: 0, centred: true, height: _c.y, side });
      }
    }
  }

  function startShot(c) {
    const previous = shot;
    shot = Object.assign({ t: 0, dur: 8 }, c);
    if (WW.camNarrative) { shot.dur *= WW.camNarrative.durScale(shot); WW.camNarrative.primeFov(camera, shot); }
    shot.side = Math.random() < 0.5 ? -1 : 1;
    const s = c.subj;
    // Profile a flying boat as it lifts off the lagoon. A tail chase at
    // water level looks down over the wing and hides the moment of lift.
    if (c.kind === 'chase' && s && s.kind === 'flyingboat' && s.state === 'depart' && !forced) {
      shot.launchPass = true;
      shot.kP = shot.kL = 4;
    }
    if (previous && previous.story && c.story && previous.subj === s) shot.side = previous.wSide || previous.side;
    if (previous && !c.nd && (c.kind === 'brace' || (c.arc && c.arc === previous.arc))) shot.hard = true;
    if (c.kind === 'orbit') {
      shot.w = (c.w || 0.1) * shot.side; shot.hgt = c.hgt || 0.28; // low: the horizon stays in frame
      // a line of action (the subject's target or attacker: c.loa / c.plane): the arc stays on one side of it
      const loa = c.loa && !c.loa.removed ? c.loa : (c.plane && c.plane.alive ? c.plane : null);
      if (loa && WW.camScenes) shot.a0 = WW.camScenes.orbitArc(s, loa, shot.w, shot.dur || 8, openness, c.r);
      else { // start where the foreground (between subject and camera) is open water, not shoals
        let best = -1e9, off = Math.random() * Math.PI * 2;
        for (let i = 0; i < 10; i++) {
          const a = off + i * Math.PI / 5, mid = a + shot.w * (shot.dur || 8) * 0.5;
          const o = openness(s.x, s.z, a, c.r) + openness(s.x, s.z, mid, c.r);
          if (o > best) { best = o; shot.a0 = a; }
        }
      }
    } else if (c.kind === 'brace' && WW.camDirector) { // a ship about to be hit: the pose search (camera_director.js)
      WW.camDirector.start(shot);
    } else if (WW.camScenes && (c.kind === 'duel' || c.kind === 'profile' || c.kind === 'cataclysm' || c.kind === 'aa' || c.kind === 'base')) {
      WW.camScenes.start(shot);
    } else if (c.kind === 'flyby') { // camera slides along the ship's beam, low over the water
      const h = s.heading, fx = Math.cos(h), fz = Math.sin(h), len = s.stats ? s.stats.length : 10;
      const off = len * 1.3 + 14;
      const sideA = h + Math.PI / 2; // pick the beam with more open water
      shot.side = openness(s.x, s.z, sideA, off) >= openness(s.x, s.z, sideA + Math.PI, off) ? 1 : -1;
      shot.from = { x: -fx * len * 2.2 - fz * off * shot.side, z: -fz * len * 2.2 + fx * off * shot.side };
      shot.to = { x: fx * len * 2.2 - fz * off * shot.side, z: fz * len * 2.2 + fx * off * shot.side };
      shot.y = Math.max(5, len * 0.45);
    } else if (c.kind === 'low') { // toy's-eye level: low over the water off the bow quarter, the ship steaming past
      const fc = fleetCentre(s.nation), h = s.heading, rx = -Math.sin(h), rz = Math.cos(h);
      shot.r = shipR(s, 0.42); shot.y = 2.2 + s.stats.length * 0.04;
      shot.aFrom = 0.6 + Math.random() * 0.3; shot.aTo = shot.aFrom + 0.45 + Math.random() * 0.35; // radians off the bow
      // the outer side of the group (its other ships behind the subject), unless that side is shoal or blocked
      shot.side = c.matchSide || ((s.x - fc.x) * rx + (s.z - fc.z) * rz >= 0 ? 1 : -1);
      const mid = sd => h + sd * (shot.aFrom + shot.aTo) / 2;
      const score = sd => openness(s.x, s.z, mid(sd), shot.r) - (blocked(s, mid(sd), shot.r) ? 25 : 0);
      if (score(-shot.side) > score(shot.side) + 6) shot.side = -shot.side;
    } else if (c.kind === 'wide' && !c.nd) fleetView(shot);
    lastKind = c.kind; lastSubj = s || null;
    if (s) { recent.push(s); if (recent.length > 3) recent.shift(); }
    recentCls.push(clsOf(c)); if (recentCls.length > 3) recentCls.shift();
    if (shot.hard) fadeReady = true; // a hard cut (story mode): no cross-fade
    snapNext = true; // cut (softened by a cross-fade, see afterRender)
  }

  function shotGoal(rdt) {
    const s = shot.subj, k = Math.min(1, shot.t / shot.dur);
    if (s && !gone(s)) pos(s, shot.last || (shot.last = new THREE.Vector3()));
    if (shot.nd && WW.camNormandy && WW.camNormandy.goal(shot, gP, gL, rdt)) return; // Normandy's ground-level shots
    if (WW.camAction && WW.camAction.goal(shot, gP, gL, rdt)) return; // bomb / torpedo hand-offs, over-the-shoulder
    if (WW.storyShots && WW.storyShots.goal(shot, gP, gL, rdt)) return; // story mode shots (camera_story_shots.js)
    if (WW.camDirector && WW.camDirector.goal(shot, gP, gL, rdt)) return; // a ship braced for an impact (camera_director.js)
    if (WW.camScenes && WW.camScenes.goal(shot, gP, gL, rdt)) return;   // the gun duel, a sinking, the deck under attack, the base
    const sp = shot.last;
    switch (sp ? shot.kind : 'wide') {
      case 'orbit': {
        const a = shot.a0 + shot.w * shot.t, r = shot.r * (1.08 - 0.12 * ease(k));
        gL.set(sp.x, Math.max(1.5, sp.y * 0.5 + 1.5), sp.z);
        gP.set(sp.x + Math.cos(a) * r, r * shot.hgt, sp.z + Math.sin(a) * r);
        break;
      }
      case 'chase': {
        const h = s.heading !== undefined ? s.heading : 0, isPlane = sp.y > 0.5;
        if (shot.launchPass) {
          const u = shot.hS = shot.hS === undefined ? h : shot.hS + WW.angleDiff(shot.hS, h) * (1 - Math.exp(-rdt * 1.8));
          const along = WW.lerp(8, -9, ease(k)), off = shot.side * Math.max(15, fillR(3.2, 0.24));
          const dx = Math.cos(u), dz = Math.sin(u);
          gP.set(sp.x + dx * along - dz * off, Math.max(5, sp.y + 2.5), sp.z + dz * along + dx * off);
          gL.set(sp.x + dx * 2, sp.y, sp.z + dz * 2);
          break;
        }
        if (isPlane && s.pt && WW.storyShots && WW.storyShots.chase) { WW.storyShots.chase(shot, gP, gL, rdt); break; } // the run / dive framing (plane AND target in frame)
        const back = isPlane ? 20 * PFK : (s.stats ? s.stats.length : 10) * 1.2 + 10;
        if (shot.t === 0 || shot.sideT === undefined) { // choose the quarter with open water once
          shot.sideT = 1;
          const hb = h + Math.PI;
          shot.side = openness(sp.x, sp.z, hb - 0.5, back * 1.1) >= openness(sp.x, sp.z, hb + 0.5, back * 1.1) ? 1 : -1;
        }
        const lat = shot.side * back * 0.55;
        _f.set(Math.cos(h), 0, Math.sin(h));
        gP.set(sp.x - _f.x * back - _f.z * lat, (isPlane ? sp.y : 0) + back * 0.27, sp.z - _f.z * back + _f.x * lat);
        gL.set(sp.x + _f.x * back * 0.5, isPlane ? sp.y * 0.7 : 1.5, sp.z + _f.z * back * 0.5);
        break;
      }
      case 'low': { // eased heading, so a ship's turn swings the camera round slowly
        const h = shot.hS = shot.hS === undefined ? s.heading : shot.hS + WW.angleDiff(shot.hS, s.heading) * (1 - Math.exp(-rdt * 0.8));
        const a = h + shot.side * WW.lerp(shot.aFrom, shot.aTo, ease(k));
        gP.set(sp.x + Math.cos(a) * shot.r, shot.y, sp.z + Math.sin(a) * shot.r);
        gL.set(sp.x, 1.6, sp.z);
        shot.aim = shot.aim || new THREE.Vector3(); shot.aim.set(sp.x, 1 + s.stats.length * 0.05, sp.z);
        break;
      }
      case 'flyby': {
        const e = ease(k);
        gP.set(sp.x + WW.lerp(shot.from.x, shot.to.x, e), shot.y, sp.z + WW.lerp(shot.from.z, shot.to.z, e));
        gL.set(sp.x, 2.5, sp.z);
        break;
      }
      default: { // wide establishing shot: slow arc around the front line
        if (shot.cx === undefined) { const f = frontCentre(); shot.cx = f.x; shot.cz = f.z; shot.r = 150; shot.a0 = 1; shot.w = 0.025; }
        // low and wide, looking a little past the action so the hazy horizon shows at the top
        const a = shot.a0 + shot.w * shot.t;
        const past = shot.centred ? 0 : 0.15;   // a little past the action: the fleets in the middle distance, not on the horizon
        gL.set(shot.cx - Math.cos(a) * shot.r * past, 0, shot.cz - Math.sin(a) * shot.r * past);
        gP.set(shot.cx + Math.cos(a) * shot.r, shot.height || shot.r * (shot.centred ? 0.13 : 0.24), shot.cz + Math.sin(a) * shot.r);
      }
    }
  }
  // how open (deep) the water is between (x, z) and the point r away at angle a: 0 (land) .. 10 (deep)
  function openness(x, z, a, r) {
    let o = 0;
    for (const f of [0.35, 0.6, 0.85, 1.1]) o += WW.clamp(depth(x + Math.cos(a) * r * f, z + Math.sin(a) * r * f), -2, 10);
    return o;
  }
  function depth(x, z) { return (x < 0 || x > W || z < 0 || z > H) ? 15 : WW.terrain.depthAt(x, z); }
  // another ship (or land) between a camera at angle a, r from ship s, and s: a low shot would look at its side
  function blocked(s, a, r) {
    const cx = s.x + Math.cos(a) * r, cz = s.z + Math.sin(a) * r;
    for (const o of WW.world.ships) {
      if (o === s || o.removed || o.submerged) continue;
      const t = WW.clamp(((o.x - cx) * (s.x - cx) + (o.z - cz) * (s.z - cz)) / (r * r), 0, 1);
      if (WW.dist(o.x, o.z, cx + (s.x - cx) * t, cz + (s.z - cz) * t) < o.stats.length * 0.5 + 3) return true;
    }
    for (const f of [0.3, 0.6, 0.9]) if (depth(s.x + Math.cos(a) * r * f, s.z + Math.sin(a) * r * f) < 1) return true;
    return false;
  }
  function keepSane(v, look, low, deck, field) { // stay over the world, above land, and keep the view line clear of terrain; deck: the ship the camera stands on; field: down on the airfield (camera_base.js)
    v.x = WW.clamp(v.x, -120, W + 120); v.z = WW.clamp(v.z, -120, H + 120);
    const d0 = depth(v.x, v.z);
    v.y = field ? Math.max(v.y, 2, -d0 + 1.6) : Math.max(v.y, low && d0 >= 4 ? 2 : 5, -d0 + 6, d0 < 3 ? 11 : 0); // over shoals sit higher, so they do not fill the frame; a low shot skims deep water
    let need = v.y;
    for (const f of [0.15, 0.3, 0.45, 0.6, 0.75]) {
      const x = WW.lerp(v.x, look.x, f), z = WW.lerp(v.z, look.z, f), y = WW.lerp(v.y, look.y, f);
      const ground = Math.max(0, -depth(x, z)) + (field ? 0.7 : depth(x, z) < 2 ? 3 : 1.5);
      if (y < ground) need = Math.max(need, v.y + (ground - y) / (1 - f));
    }
    v.y = need;
    // never sit inside or right next to a ship or plane (a mast filling the frame)
    clearHulls(v, 0, deck);
    for (const p of WW.world.planes) {
      if (p.removed) continue;
      const dx = v.x - p.x, dy = v.y - p.y, dz = v.z - p.z, d = Math.hypot(dx, dy, dz);
      const cl = 9 * PFK;   // 9 at the 1.7 plane scale
      if (d < cl && d > 0.01) { const k = cl / d; v.x = p.x + dx * k; v.y = p.y + dy * k; v.z = p.z + dz * k; }
    }
    v.y = Math.max(v.y, field ? Math.max(2, -d0 + 1.6) : low && d0 >= 4 ? 2 : 4);
  }

  function clearHulls(v, top, except) {
    for (const s of WW.world.ships) {
      if (s.removed || s === except) continue;
      const R = s.stats.length * 0.5 + 7, dx = v.x - s.x, dz = v.z - s.z, d = Math.hypot(dx, dz);
      if (d < R && v.y < (top || 14)) { const k = (d > 0.01 ? R / d : 1); v.x = s.x + (d > 0.01 ? dx : 1) * k; v.z = s.z + (d > 0.01 ? dz : 0) * k; }
    }
  }

  // the director's view never turns faster than TURN_MAX (rad/s): a plane passing close or a hand-off turning onto
  // the wake pans the camera, it does not snap it (the subject may leave the frame for a moment)
  const TURN_MAX = 1.0, _d0 = new THREE.Vector3(), _d1 = new THREE.Vector3(), _qq = new THREE.Quaternion(), _qI = new THREE.Quaternion();
  function capTurn(rdt) {
    _d1.copy(L).sub(P);
    const len = _d1.length(), l0 = _d0.length();
    if (len < 1e-3 || l0 < 1e-3) return;
    _d1.multiplyScalar(1 / len); _d0.multiplyScalar(1 / l0);
    const ang = _d0.angleTo(_d1), max = TURN_MAX * rdt;
    if (ang <= max) return;
    _qq.setFromUnitVectors(_d0, _d1); _qI.identity(); _qI.slerp(_qq, max / ang);
    _d0.applyQuaternion(_qI).normalize();
    L.copy(P).addScaledVector(_d0, len);
  }
  // Composition: aim so the subject sits in the middle band (slightly below centre, rule of thirds),
  // which also lifts the view enough for the horizon to show in most shots.
  const probe = new THREE.PerspectiveCamera(), _s = new THREE.Vector3(), _up = new THREE.Vector3(), _rt = new THREE.Vector3();
  function compose(subj) {
    probe.fov = camera.fov; probe.aspect = camera.aspect; probe.near = 1; probe.far = 4000; probe.updateProjectionMatrix();
    const th = Math.tan(camera.fov * Math.PI / 360);
    for (let i = 0; i < 3; i++) {
      probe.position.copy(gP); probe.lookAt(gL); probe.updateMatrixWorld();
      _s.copy(subj).project(probe);
      const dist = probe.position.distanceTo(gL);
      _up.set(0, 1, 0).applyQuaternion(probe.quaternion); _rt.set(1, 0, 0).applyQuaternion(probe.quaternion);
      const dy = _s.y - (-0.12), dx = Math.abs(_s.x) > 0.3 ? _s.x - Math.sign(_s.x) * 0.3 : 0;
      if (Math.abs(dy) < 0.04 && !dx) break;
      gL.addScaledVector(_up, dy * dist * th).addScaledVector(_rt, dx * dist * th * camera.aspect);
    }
  }
  // the attack lock (camera_lock.js): a shot committed to an attack is not ended by its duration or its subject's state
  const locked = () => !!(shot && WW.camLock && WW.camLock.locked(shot));
  // a subject stops being worth filming once it is gone or dead (a sinking ship stays interesting)
  function dull(o) {
    if (!o || o.diorama || (!o.stats && !o.pt && o.alive === undefined)) return false;
    if (gone(o)) return true;
    if (o.stats) return !o.alive && !o.sinking;
    return !o.alive;
  }
  // soft cross-fade: right after a render, copy the old frame to an overlay canvas and fade it out
  let fade = null, fctx = null, fadeWant = false, fadeReady = false, first = true;
  function makeFade() {
    fade = document.createElement('canvas'); fade.id = 'fade';
    fade.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;opacity:0;';
    const g = document.getElementById('game');
    g.parentNode.insertBefore(fade, g.nextSibling);
    fctx = fade.getContext('2d');
  }

  const cam = {
    mode: 'director',
    init() {
      camera = WW.camera; cam.resize();
      if (typeof document !== 'undefined') makeFade();
      WW.on('roundStart', () => { shot = null; forced = null; shotCount = 0; lastSubj = null; lastKind = ''; lastWide = -9; recent = []; recentCls = []; lastSunk = null; });
      // The finale: a round that ends with a sinking cuts to the ship going down (an orbit, 0.5x for a beat), then a
      // coda on the survivors: the destroyer picking them up (endgame.js) or the boats round the wreck (lifeboats.js).
      WW.on('shipSunk', s => { if (s && WW.game && WW.game.state === 'battle') lastSunk = { s, x: s.x, z: s.z, at: performance.now() / 1000 }; });
      WW.on('victory', () => {
        const ls = lastSunk; lastSunk = null;
        if (!camera || cam.mode !== 'director' || (WW.freecam && WW.freecam.active()) || forced) return;
        if (WW.camNarrative && WW.camNarrative.opts.epilogue && !(WW.camNormandy && WW.camNormandy.on())) {
          const r = WW.camNarrative.victoryShot(ls);
          if (r && r.shot) { startShot(r.shot); if (r.slow && WW.camAction && WW.camAction.finale) WW.camAction.finale(r.slow); }
          return;
        }
        if (!ls || gone(ls.s) || performance.now() / 1000 - ls.at > 15) return;
        startShot({ kind: 'orbit', subj: ls.s, r: shipR(ls.s, 0.34, 4), dur: 7, w: 0.05, hgt: 0.16, pr: 99, finale: ls });
        if (WW.camAction && WW.camAction.finale) WW.camAction.finale(3.5);
      });
      WW.on('setupStart', () => { shot = null; forced = null; snapNext = true; });
      // the island base's alarm: camera_base.js (the sequence: the camp, the flight line, the scramble, the strike)
      if (WW.camAction) WW.camAction.init();
      if (WW.camStory) WW.camStory.init();
    },
    resize() { if (camera) fitMap(); },
    afterRender() {
      if (!fadeWant || !fade) return;
      fadeWant = false; fadeReady = true;
      const src = WW.renderer.domElement;
      fade.width = src.width; fade.height = src.height;
      fctx.drawImage(src, 0, 0);
      if (WW.camNarrative) WW.camNarrative.primeFov(camera, shot);
      fade.style.transition = 'none'; fade.style.opacity = '1';
      void fade.offsetWidth; // restart the transition
      fade.style.transition = 'opacity ' + (WW.camNarrative ? WW.camNarrative.fadeSec(shot) : 0.5) + 's ease-out'; fade.style.opacity = '0'; // ease-out: the old frame dissolves at once (1.4 s ease-in-out held a still frame at every cut: read as a freeze)
    },
    target() { return L; },
    current() { return { P, L }; },
    isOverview() { const st = WW.game && WW.game.state; return st === 'setup' || !st || cam.mode === 'map'; },
    toggle() { if (WW.game && WW.game.infinite) return 'cinematic'; cam.mode = cam.mode === 'director' ? 'map' : 'director'; snapNext = true; shot = null; return cam.mode === 'map' ? 'map' : 'cinematic'; },
    // test hook: film (x, z) with a slow orbit about `width` units across, for `hold` seconds
    focus(x, z, width, hold) {
      forced = true;
      startShot({ kind: 'orbit', subj: { x, z, y: 0 }, r: (width || 100) * 0.55, dur: hold || 8, w: 0.06, pr: 99 });
      cam.update(0);
    },
    // test hook: film a given candidate now, e.g. film({ kind: 'chase', subj: plane, dur: 14 })
    film(c) { forced = true; startShot(Object.assign({ pr: 99, dur: 12 }, c)); },
    _shot() { return shot; },
    _candidates: candidates,
    forced() { return !!forced; },
    locked,
    // camera_score.js: a bigger action elsewhere takes the camera now (a soft cut); an automatic story ends for it
    recut(c) {
      if (!camera || cam.mode !== 'director' || forced || !(WW.game && WW.game.state === 'battle') || (WW.freecam && WW.freecam.active())) return false;
      if (shot && (shot.user || shot.pr >= 99 || shot.stage || locked())) return false;
      if (WW.camDirector && !(WW.camNormandy && WW.camNormandy.on()) && WW.camDirector.arcBusy()) return false; // an arc in progress: committed (camera_director.js)
      if (WW.camStory && WW.camStory.active() && !WW.camStory.yieldTo(c)) return false;
      c.recut = true; startShot(c);
      return true;
    },
    // camera_director.js: the arbiter's cut (it has checked the lock, the hysteresis and the minimum shot length); opts.user:
    // the F key's pick, held as the user's shot (the attack lock still holds it to the result: shot.fkey)
    take(c, opts) {
      if (!camera || cam.mode !== 'director' || forced || !(WW.game && WW.game.state === 'battle') || (WW.freecam && WW.freecam.active())) return false;
      const u = !!(opts && opts.user);
      if (!u && shot && ((shot.user && !shot.fkey) || shot.pr >= 99 || (shot.stage && !(opts && opts.steal)))) return false; // steal: the arbiter leaves a long torpedo run
      const keepUser = !!(opts && opts.keepUser);
      if (WW.camStory && WW.camStory.active() && !u && !WW.camStory.yieldTo(c)) return false;
      const sh = Object.assign({}, c, { recut: true, story: false, user: u || keepUser, fkey: u || keepUser, hard: false });
      delete sh.score; startShot(sh);
      return true;
    },
    // a big event cuts in now (camera_scenes.js: a sinking, a magazine), unless the running shot is locked against it
    interrupt(c) {
      if (!camera || cam.mode !== 'director' || forced || !(WW.game && WW.game.state === 'battle') || (WW.freecam && WW.freecam.active())) return false;
      const sameCat = !!(c.cataclysm && shot && shot.subj === c.subj && shot.kind !== c.kind && !(shot.kind === 'cataclysm' && shot.why === 'mag'));
      if (shot && ((shot.user && !shot.fkey) || shot.pr >= 99 || (shot.subj === c.subj && !sameCat))) return false;
      if (shot && shot.t < 5 && c.pr < 11 && !c.cataclysm) return false;     // a cut into a fresh shot: only for the biggest kind
      if (shot && !sameCat && WW.camLock && !WW.camLock.allows(shot, c.pr)) return false;
      if (!c.nd && !sameCat && WW.camDirector && !WW.camDirector.arcAllows(c)) return false; // an arc in progress: only a carrier struck, a CV / BB blowing up or going down
      if (WW.camStory && WW.camStory.active() && WW.camStory.interrupted) WW.camStory.interrupted(c);
      startShot(c);
      return true;
    },
    cut() { if (WW.game && WW.game.state === 'victory' && shot && shot.finale) return; forced = null; shot = null; }, // the next update picks a new shot (story mode start / end)
    snap() { forced = null; shot = null; snapNext = true; fadeReady = true; cam.update(0); },
    update(rdt) {
      if (!camera) return;
      const st = WW.game && WW.game.state;
      if (WW.game && WW.game.infinite) cam.mode = 'director'; // infinite: the director films it all
      const fc = WW.freecam && WW.freecam.active();
      if (WW.camAction) WW.camAction.tick(rdt, (st === 'battle' || (st === 'victory' && shot && shot.finale && shot.finale.s)) && cam.mode === 'director' && !fc); // slow motion only on director shots (and the finale)
      if (st === 'setup' || !st || cam.mode === 'map') {
        if (WW.camNarrative) WW.camNarrative.primeFov(camera, null);
        gP.set(W / 2, mapDist * Math.sin(OV_PITCH), mapTz + mapDist * Math.cos(OV_PITCH)); gL.set(W / 2, 0, mapTz);
      } else if (fc) {
        // the user has the camera: no cut, just ease from wherever we are; the director resumes later
        WW.freecam.goal(gP, gL, rdt);
        if (WW.camNormandy && WW.camNormandy.on()) WW.camNormandy.sane(gP, gL, null); else keepSane(gP, gL);
        manual = true; shot = null; snapNext = false;
      } else {
        manual = false;
        if (shot) shot.t += rdt;
        if (shot && !forced && shot.t >= shot.dur && locked()) shot.dur = shot.t + 0.5; // the attack lock: hold to the result
        if (!shot || shot.t >= shot.dur || (!forced && shot.t > 3 && !shot.stage && !shot.story && !locked() && dull(shot.subj))) { forced = null; pickShot(); }
        shotGoal(rdt);
        if (shot.nd && WW.camNormandy) WW.camNormandy.sane(gP, gL, shot);
        else {
          keepSane(gP, gL, shot.kind === 'low' || shot.kind === 'profile' || shot.kind === 'brace', shot.deck ? shot.subj : null, !!shot.field);
          if (WW.camDirector) WW.camDirector.clearSight(gP, shot, rdt); // a hull or the island between the camera and the subject: rise until it clears
        }
        if (shot.kind !== 'wide' && !shot.noCompose && (shot.aim || shot.last)) compose(shot.aim || shot.last);
      }
      if (snapNext && fade && !fadeReady && rdt > 0 && !first) { fadeWant = true; if (WW.camNarrative) WW.camNarrative.holdFadeFov(camera); } // grab the old frame first (afterRender)
      else if (snapNext) { if (WW.camNarrative) WW.camNarrative.primeFov(camera, shot); P.copy(gP); L.copy(gL); snapNext = false; fadeReady = false; first = false; g0ok = false; }
      else {
        if (WW.camNarrative) WW.camNarrative.stepFov(camera, shot, rdt);
        // heavy easing for the director, crisp for the user; action shots set their own (crisper) rates
        const soft = manual && WW.freecam.soft ? WW.freecam.soft() : 1; // eased right after the user takes over
        if (!manual) _d0.copy(L).sub(P);
        if (!g0ok) { gP0.copy(gP); gL0.copy(gL); g0ok = true; }   // (after a snap: the goal's motion counts from here)
        easeTo(P, gP0, gP, manual ? 7 * soft : (shot && shot.kP) || (shot && shot.subj && shot.subj.pt ? PLANE_KP : 0.9), rdt);
        easeTo(L, gL0, gL, manual ? 9 * soft : (shot && shot.kL) || 1.3, rdt);
        if (!manual && rdt > 0) capTurn(rdt); // smooth moves, never snaps: the view turns at most TURN_MAX rad/s
        // the eased camera lags its goal: ease it out of a hull's no-go circle too (a soft pull, no jolt)
        if (!manual && !cam.isOverview() && P.y < 14) { _c.copy(P); clearHulls(_c, 14, shot && shot.deck ? shot.subj : null); P.lerp(_c, (1 - Math.exp(-rdt * 6)) * Math.min(1, (14 - P.y) / 4)); }
        if (!cam.isOverview() && ((shot && shot.nd) || (manual && WW.camNormandy && WW.camNormandy.on()))) WW.camNormandy.floor(P); // the eased camera never dips under the sand or the sea
      }
      if (rdt > 0) { gP0.copy(gP); gL0.copy(gL); }
      camera.position.copy(P);
      camera.lookAt(L);
      camera.updateMatrixWorld();
      if (WW.camNarrative) WW.camNarrative.applyShake(camera, rdt);
    },
    easeTo
  };
  WW.cam = cam;
})(window.WW);
