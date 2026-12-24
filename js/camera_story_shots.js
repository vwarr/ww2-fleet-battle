// camera_story_shots.js (camera): the shot goals of story mode (camera_story.js). Each story shot is a
// director shot of kind 'story' with a sub-kind `sk`; camera.js calls goal() for it each frame (after
// camera_action.js, so a bomb / torpedo hand-off still takes over a story shot). Every goal is built from
// smoothed inputs (heading, formation centre), and sets shot.aim for camera.js compose(). Shot kinds:
//   chase  behind and above the leader;           wing   beside a wingman, looking across at the leader;
//   ots    over the shoulder toward the target;   side   side-on tracking shot of the formation;
//   water  low over the sea as torpedo bombers pass;  high  high wide shot of the strike and the enemy;
//   deck   the carrier deck at launch;             fall   holds still and watches the leader go down.
// Visual only: Math.random, never WW.rand; reads the sim, never writes it.
window.WW = window.WW || {};
(function (WW) {
  const V = () => new THREE.Vector3();
  const _f = V(), _r = V(), _c = V(), _t = V(), _v = V();
  const ok = p => p && !p.removed && p.alive;
  const FK = WW.cfg.PLANE_FRAME || 1;   // single-plane framing distances (written at the 1.7 plane scale) close in with the plane size (ship_classes.js)
  const airborne = p => ok(p) && p.state !== 'takeoff' && p.state !== 'rollout' && p.state !== 'landing';

  // eased heading: hard turns swing the camera round slowly
  function smoothH(shot, h, rdt, rate) {
    if (shot.hS === undefined) shot.hS = h;
    shot.hS += WW.angleDiff(shot.hS, h) * (1 - Math.exp(-rdt * (rate || 1.2)));
    return shot.hS;
  }
  // eased formation centre of the story's group (falls back to the leader)
  function centre(shot, rdt) {
    const L = shot.subj, M = (shot.group || []).filter(m => airborne(m) && Math.hypot(m.x - L.x, m.y - L.y, m.z - L.z) < 60); // stragglers stay out
    _c.set(0, 0, 0);
    if (M.length) { for (const m of M) _c.x += m.x, _c.y += m.y, _c.z += m.z; _c.multiplyScalar(1 / M.length); }
    else _c.set(L.x, L.y || 0, L.z);
    if (!shot.cS) shot.cS = _c.clone();
    else shot.cS.lerp(_c, 1 - Math.exp(-rdt * 2.5));
    return shot.cS;
  }
  function tgtOf(p) {
    const t = p.diveTgt || p.outTgt || p.target || (p.wave && p.wave.target);
    return t && !t.removed && t.stats ? t : null;
  }
  function enemyCentre(nation) {
    let x = 0, z = 0, n = 0;
    for (const s of WW.world.ships) if (s.alive && s.nation !== nation) { x += s.x; z += s.z; n++; }
    return n ? { x: x / n, z: z / n } : null;
  }
  // the wingman to ride beside: the nearest other member of the leader's group
  function wingOf(shot) {
    const L = shot.subj; let best = null, bd = 1e9;
    for (const m of shot.group || []) {
      if (m === L || !airborne(m)) continue;
      const d = Math.hypot(m.x - L.x, m.y - L.y, m.z - L.z);
      if (d < bd && d < 45) { bd = d; best = m; }
    }
    return best;
  }

  const S = {
    // can sub-kind sk be filmed on leader L right now?
    valid(sk, L, group) {
      if (!ok(L)) return sk === 'fall' || sk === 'high';
      const air = airborne(L);
      if (sk === 'deck') return L.state === 'takeoff' && L.carrier && L.carrier.alive;
      if (sk === 'wing') return air && !!wingOf({ subj: L, group });
      if (sk === 'ots') return air && !!tgtOf(L) && L.ordnance;
      if (sk === 'water') return air && L.kind === 'torpedo' && L.y < 14 && (L.phase === 'run' || L.sk === 'anvil'); // at wave height only
      if (sk === 'side' || sk === 'chase') return air || L.state === 'landing';
      return true;
    },
    goal(shot, gP, gL, rdt) {
      if (!shot || shot.kind !== 'story') return false;
      const L = shot.subj;
      if (!L || L.removed) { const c = WW.cam.current(); gP.copy(c.P); gL.copy(c.L); if (!(shot.sk === 'fall' && WW.camDirector)) shot.t = shot.dur; return true; }   // (the fall: a beat on the splash, camera_story.js ends it)
      const ly = L.y || 0;
      shot.aim = shot.aim || V();
      switch (shot.sk) {
        case 'wing': {
          const w = (shot.wingP && airborne(shot.wingP)) ? shot.wingP : (shot.wingP = wingOf(shot));
          if (!w) { shot.sk = 'chase'; return S.goal(shot, gP, gL, rdt); }
          const h = smoothH(shot, L.heading, rdt, 1.4);
          _f.set(Math.cos(h), 0, Math.sin(h)); _r.set(-_f.z, 0, _f.x);
          // the wingman's side of the leader: the camera sits outboard of it, a little behind and above
          if (shot.wSide === undefined) shot.wSide = ((w.x - L.x) * _r.x + (w.z - L.z) * _r.z) >= 0 ? 1 : -1;
          gP.set(w.x - _f.x * 9 * FK + _r.x * shot.wSide * 7 * FK, w.y + 3.2 * FK, w.z - _f.z * 9 * FK + _r.z * shot.wSide * 7 * FK);
          gL.set(L.x + _f.x * 6, ly, L.z + _f.z * 6);
          shot.aim.set((L.x + w.x) / 2, (ly + w.y) / 2, (L.z + w.z) / 2);
          break;
        }
        case 'ots': {
          const T = tgtOf(L);
          if (T) shot.tP = (shot.tP || V()).set(T.x, 2, T.z);
          const tp = shot.tP || _v.set(L.x + Math.cos(L.heading) * 100, 0, L.z + Math.sin(L.heading) * 100);
          _t.set(tp.x - L.x, 0, tp.z - L.z);
          const hd = _t.length(), steep = Math.atan2(Math.max(0, ly - 2), Math.max(12, hd));
          const tw = Math.atan2(_t.z, _t.x), off = WW.clamp(WW.angleDiff(L.heading, tw), -0.6, 0.6); // over the shoulder: never far off the plane's own heading (anvil turns)
          const h = smoothH(shot, L.heading + off, rdt, 1.4);
          _f.set(Math.cos(h), 0, Math.sin(h)); _r.set(-_f.z, 0, _f.x);
          const back = 18 * FK;
          gP.set(L.x - _f.x * back + _r.x * shot.side * 4 * FK, ly + (4.8 + 4.5 * Math.sin(steep)) * FK, L.z - _f.z * back + _r.z * shot.side * 4 * FK);
          const d = Math.min(hd, 160);
          gL.set(L.x + _f.x * d, Math.max(1.5, ly * (1 - d / 160)), L.z + _f.z * d);
          // (camera5: the target nearer than ~170 u: the composed point moves toward it, scaled down when high and steep so
          // compose() looks over the bomber's shoulder down at the ship with both plane and target inside the frame)
          const wT = T ? WW.clamp(1.15 - hd / 150, 0, 0.32) * WW.clamp(1 - steep / 0.75, 0.12, 1) : 0;
          shot.aim.set(L.x + (tp.x - L.x) * wT, ly + (2 - ly) * wT, L.z + (tp.z - L.z) * wT);
          break;
        }
        case 'side': {
          const C = centre(shot, rdt), h = smoothH(shot, L.heading, rdt, 0.6);
          _f.set(Math.cos(h), 0, Math.sin(h)); _r.set(-_f.z, 0, _f.x);
          // A single plane reads much closer than a whole formation. Move
          // from the front quarter to abeam, leaving room in front of the nose.
          if (!shot.R) {
            let spread = 0;
            for (const m of shot.group || []) if (airborne(m)) {
              const d = Math.hypot(m.x - C.x, m.y - C.y, m.z - C.z);
              if (d < 60) spread = Math.max(spread, Math.min(20, d + 2));
            }
            shot.R = Math.max(24 * FK, spread / Math.min(0.45, WW.camera.aspect * 0.25));
          }
          const t = WW.clamp(shot.t / shot.dur, 0, 1);
          const R = shot.R, along = R * (0.48 - 0.62 * t * t * (3 - 2 * t));
          gP.set(C.x + _r.x * shot.side * R + _f.x * along, C.y + R * 0.09, C.z + _r.z * shot.side * R + _f.z * along);
          gL.copy(C).addScaledVector(_f, R * 0.11);
          shot.aim.copy(C);
          break;
        }
        case 'water': { // a fixed spot low over the sea ahead of the run; the bombers pass across the frame, the target beyond
          const T = tgtOf(L);
          if (!shot.A) {
            const h = L.heading; _f.set(Math.cos(h), 0, Math.sin(h)); _r.set(-_f.z, 0, _f.x);
            const dd = (x, z) => (x < 0 || z < 0 || x > WW.cfg.MAP_W || z > WW.cfg.MAP_H) ? 15 : WW.terrain.depthAt(x, z);
            let s = shot.side; const ax = s2 => L.x + _f.x * 70 + _r.x * s2 * 18, az = s2 => L.z + _f.z * 70 + _r.z * s2 * 18;
            if (dd(ax(s), az(s)) < 3) s = -s;
            shot.A = V().set(ax(s), 5, az(s));
          }
          gP.copy(shot.A);
          if (T) gL.set(WW.lerp(L.x, T.x, 0.3), ly * 0.7, WW.lerp(L.z, T.z, 0.3)); else gL.set(L.x, ly, L.z);
          shot.aim.set(L.x, ly, L.z);
          // once the bombers are well past, the shot is over
          const past = (L.x - shot.A.x) * Math.cos(L.heading) + (L.z - shot.A.z) * Math.sin(L.heading);
          if (past > 35) shot.dur = Math.min(shot.dur, shot.t + 0.5);
          break;
        }
        case 'high': {
          const C = centre(shot, rdt);
          if (!shot.T) { // the enemy fleet (or the target), fixed for the shot
            const T = ok(L) && tgtOf(L), e = T || enemyCentre(shot.nation || L.nation) || { x: C.x + 100, z: C.z };
            shot.T = V().set(e.x, 0, e.z);
          }
          _t.set(shot.T.x - C.x, 0, shot.T.z - C.z);
          const dist = Math.max(1, _t.length()); _t.multiplyScalar(1 / dist);
          if (shot.u === undefined) shot.u = _t.clone(); else shot.u.lerp(_t, 1 - Math.exp(-rdt * 0.5)).normalize();
          const u = shot.u, far = Math.min(dist, 260);
          // behind and above the strike, looking down the line of its run: strike in front, the enemy beyond, horizon in the upper third
          gP.set(C.x - u.x * 76 - u.z * shot.side * 30, Math.min(36, Math.max(C.y + 10, 18)), C.z - u.z * 76 + u.x * shot.side * 30);
          gL.set(C.x + u.x * far * 0.6, Math.min(8, C.y * 0.25), C.z + u.z * far * 0.6);
          shot.aim.set(C.x + u.x * far * 0.35, C.y * 0.5, C.z + u.z * far * 0.35);
          break;
        }
        case 'deck': {
          const cv = L.carrier && !L.carrier.removed ? L.carrier : null;
          if (!cv) { shot.sk = 'side'; return S.goal(shot, gP, gL, rdt); }
          const h = cv.heading; _f.set(Math.cos(h), 0, Math.sin(h)); _r.set(-_f.z, 0, _f.x);
          gP.set(cv.x + _f.x * 4 + _r.x * shot.side * 42, 12, cv.z + _f.z * 4 + _r.z * shot.side * 42);
          gL.set(L.x, ly, L.z);
          shot.aim.set(L.x, ly, L.z);
          if (L.state !== 'takeoff' && ly > 25) shot.dur = Math.min(shot.dur, shot.t + 1.5);
          break;
        }
        case 'fall': { // hold the camera still and watch the plane go down
          if (!shot.fP) shot.fP = WW.cam.current().P.clone();
          if (WW.camDirector) { // camera4: a fall that starts far off, or drifts away, is followed down (the camera keeps ~45 u off, over the water)
            // (camera5: over the island the camera closes in and stays above the ground, aiming a little above the plane:
            // the wreck fills the frame, not the beach)
            const land = Math.max(0, -WW.terrain.depthAt(L.x, L.z)), keep = land > 0.5 ? 28 : 45, d = shot.fP.distanceTo(_t.set(L.x, ly, L.z));
            if (d > keep + 15) shot.fP.lerp(_t, (1 - keep / d) * (1 - Math.exp(-rdt * 1.5)));
            shot.fP.y = Math.max(shot.fP.y, 4, Math.max(0, -WW.terrain.depthAt(shot.fP.x, shot.fP.z)) + 6, land + 6);
            shot.overLand = land > 0.5;
          }
          gP.copy(shot.fP);
          gL.set(L.x, Math.max(0.5, ly) + (shot.overLand ? 1.5 : 0), L.z);
          shot.aim.copy(gL);
          shot.kP = 1.5; shot.kL = 4;
          break;
        }
        default: chase(shot, gP, gL, rdt);
      }
      return true;
    }
  };
  // the chase (also the director's plane chase, camera.js): behind, above and a little to the side of the plane; on a
  // torpedo run the ship ahead stays in frame; a dive is framed from above and behind the diver looking down at the deck
  function chase(shot, gP, gL, rdt) {
    const L = shot.subj, ly = L.y || 0;
    shot.aim = shot.aim || V();
    const T = tgtOf(L), diving = L.kind === 'dive' && (L.phase === 'roll' || L.phase === 'dive') && T;
    if (diving) { // the dive: above and behind the bomber, the ship below beyond it (plane and ship in frame)
      // (camera6: on the line from the ship up through the bomber, a little past it and to the side: the ship below at the
      // composition point, the bomber big above it with its brakes out, through the push-over and the dive alike. The
      // survey: from 16 u back along the flight path (level in the push-over) and composed on the plane, the ship fell
      // out of the 38 deg frame (in frame 41-53% of a dive's frames) or the camera looked straight down and lost the
      // bomber (in frame 42%). Eased: the line turns as the bomber pushes over)
      _f.set(L.x - T.x, ly - 1, L.z - T.z).normalize();   // ship -> bomber
      if (!shot.dS) shot.dS = _f.clone(); else shot.dS.lerp(_f, 1 - Math.exp(-rdt * 3)).normalize();
      const u = shot.dS, back = 11 * FK;
      _r.set(-u.z, 0, u.x);   // (the side: held once the line is near vertical over the ship, so it cannot spin round)
      if (_r.lengthSq() > 0.04 || !shot.dR) (shot.dR = shot.dR || V()).copy(_r.lengthSq() > 1e-6 ? _r.normalize() : _r.set(1, 0, 0));
      _r.copy(shot.dR);
      gP.set(L.x + u.x * back + _r.x * shot.side * 4 * FK, Math.max(ly + u.y * back + 1.5 * FK, 6), L.z + u.z * back + _r.z * shot.side * 4 * FK);
      gL.set(WW.lerp(L.x, T.x, 0.6), WW.lerp(ly, 1, 0.6), WW.lerp(L.z, T.z, 0.6));
      shot.aim.set(WW.lerp(L.x, T.x, 0.75), WW.lerp(ly, 1, 0.75), WW.lerp(L.z, T.z, 0.75));
      return;
    }
    const h = smoothH(shot, L.heading, rdt, 1.3);
    _f.set(Math.cos(h), 0, Math.sin(h)); _r.set(-_f.z, 0, _f.x);
    const run = L.kind === 'torpedo' && L.phase === 'run' && T, back = (shot.back || 22) * FK;
    gP.set(L.x - _f.x * back + _r.x * shot.side * (run ? 8 : 6) * FK, ly + (run ? 4.5 : 6.5) * FK, L.z - _f.z * back + _r.z * shot.side * (run ? 8 : 6) * FK);
    if (run) gL.set(WW.lerp(L.x, T.x, 0.35), 1, WW.lerp(L.z, T.z, 0.35)); // the run: the ship ahead in frame
    else gL.set(L.x + _f.x * 18, Math.max(1, ly - 2), L.z + _f.z * 18);
    shot.aim.set(L.x, ly, L.z);
  }
  S.chase = chase;
  WW.storyShots = S;
})(window.WW);
