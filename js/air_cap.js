// air_cap.js — WW.cap: CAP doctrine for the fighter director (docs/PLANE_REVIEW.md P4). air_ops.js fighter() hands
// a CAP element leader with no foe to WW.cap.patrol(); wingmen fly their slot (air_squadrons.js follow()).
// - Threat bearing: the nearest detected raid, else the nearest known enemy carrier, else the nearest enemy contact,
//   else the enemy's side of the map; it swings slowly (no snapping).
// - USN ('picket', doctrine air.cap; CXAM radar and a fighter director): each CAP section holds a station 4-5 hull
//   lengths out on the threat bearing, in two height bands (high ~62 against dive bombers, low ~32 against torpedo
//   planes), flying a wide racetrack across the bearing (long straight legs, gentle 20-25 deg turns, a ~25 s lap).
//   A raid on radar: the pickets are vectored out to meet it on a lead course, high band over the dive bombers, low
//   band onto the torpedo planes; the inner section (the 4th station) stays back until the raid is close.
// - IJN ('overhead': lookouts, no radar): shotai patrol over the fleet in wide loops (3.5-4 hull lengths), low and
//   medium; they react only when a raid is seen and every shotai goes for it, the torpedo planes first.
// - Over the island base (base.isBase) the CAP does not stack over the field: the USN inner section keeps its station
//   BASE_IN out on the threat bearing and the pickets BASE_OUT farther out (the racetrack turns clear of the field);
//   the IJN shotai each loop a sector of their own on the threat side (BASE_SEC out, on the bearing and 50 deg either
//   side of it), all BASE_DY higher than over a fleet, with leashes BASE_LEASH longer: out where the raid comes from.
// Engagement (plane.foe) starts only at visual range (ENGAGE): the vector is flown with plane.vec, no foe.
// Sim code: WW.rand never needed (deterministic geometry). State: cv._cap (per carrier), plane.capWp / vec.
window.WW = window.WW || {};
(function () {
  const ENGAGE = 130;                    // a vectored fighter takes the raider as its foe inside this range (the tally: ~5 L)
  // Per doctrine: leash (CAP stays inside), long leash (armed raid inbound, fighters escorting it), vector range.
  const DOC = {
    // vecR: a raid this far from the carrier is vectored on. USN: the CXAM plot and a fighter director, 15-25 nm out
    // in 1942, so the meeting point is 2-3 x the drop range out and the CAP works the bombers over all the way in.
    // IJN: no radar and few fighter radios: the Zeros go for what their own loops and the lookouts see (200; 270 put
    // them onto raids reported by scouts, and moved the 100-round gate from USN 52 to 44)
    picket:   { leash: 190, leash2: 420, vecR: 420, spd: 0.85 },   // the racetrack ends reach ~185 (140 out, 90 across, the turns)
    overhead: { leash: 160, leash2: 205, vecR: 200, spd: 0.8 }   // the loops reach ~155 (115 + 12% + 25 toward the threat)
  };
  // USN stations by section index: distance out, angle off the threat bearing, altitude band, inner (kept back)
  const PICKET = [{ d: 140, a: 0, y: 62 }, { d: 115, a: 0.5, y: 32 }, { d: 135, a: -0.5, y: 64 }, { d: 60, a: 0, y: 30, inner: true }];
  const LEG = 90, TURN = 0.42;           // racetrack half-leg (u) and turn rate (rad/s)
  const RING_A = 0.35, RING_D = 15, RING_DY = 1.5;   // USN: a further round of sections, across the bearing, ~300 ft up
  // the island base: pickets BASE_OUT farther out, the inner station BASE_IN out, the IJN sector loops (centre BASE_SEC out on
  // the threat side, radius BASE_LR), all BASE_DY higher, the leashes BASE_LEASH longer: the CAP waits out on the threat
  // bearing, never over the field (the field is not a carrier: no deck to guard close in, the AA pits cover it)
  const BASE_OUT = 80, BASE_IN = 190, BASE_SEC = 210, BASE_LR = 45, BASE_DY = 10, BASE_LEASH = 90;
  // IJN loops round the fleet, low and medium (Zeros at 1,000-2,500 m: 27-38 u), shotai a few hundred feet apart in a band
  const LOOP = [{ r: 95, y: 27, dir: 1 }, { r: 115, y: 38, dir: -1 }, { r: 80, y: 29, dir: 1 }];
  const ST = { vectors: 0, contacts: 0, joins: 0 };

  const DOC_BASE = {}; for (const k in DOC) DOC_BASE[k] = Object.assign({}, DOC[k], { leash: DOC[k].leash + BASE_LEASH, leash2: DOC[k].leash2 + BASE_LEASH, vecR: DOC[k].vecR + BASE_LEASH });
  function doc(nation, base) {
    const d = WW.fleetCmd && WW.fleetCmd.doctrine ? WW.fleetCmd.doctrine(nation) : null;
    return (base ? DOC_BASE : DOC)[(d && d.air && d.air.cap) || (nation === 'IJN' ? 'overhead' : 'picket')];
  }
  function style(nation) { const d = WW.fleetCmd && WW.fleetCmd.doctrine ? WW.fleetCmd.doctrine(nation) : null; return (d && d.air && d.air.cap) || (nation === 'IJN' ? 'overhead' : 'picket'); }

  // ---------- the threat bearing (per carrier, every 1 s, swinging at most 0.25 rad/s) ----------
  function bearing(cv) {
    const C = cv._cap || (cv._cap = { t: -1, b: null });
    const now = WW.time.now;
    if (now - C.t < 1 && C.b !== null) return C.b;
    const dt = C.t < 0 ? 0 : now - C.t; C.t = now;
    let want = null;
    const A = WW.airOps && WW.airOps.picture ? WW.airOps.picture(cv) : null;
    if (A && A.near) want = Math.atan2(A.raidZ - cv.z, A.raidX - cv.x);
    if (want === null && WW.intel) {
      let bc = 1e9, bs = 1e9, cvB = null, anyB = null;
      for (const c of WW.intel.enemyShips(cv.nation, { fresh: 120 })) {
        const u = c.unit; if (!u || !u.alive) continue;
        const d = WW.dist(cv.x, cv.z, c.x, c.z), b = Math.atan2(c.z - cv.z, c.x - cv.x);
        if (u.type === 'carrier' && d < bc) { bc = d; cvB = b; }
        if (d < bs) { bs = d; anyB = b; }
      }
      want = cvB !== null ? cvB : anyB;
    }
    if (want === null) want = cv.x < WW.cfg.MAP_W / 2 ? 0 : Math.PI;   // nothing known: the enemy's side of the map
    C.b = C.b === null ? want : WW.angleDiff(0, C.b + WW.clamp(WW.angleDiff(C.b, want), -0.25 * dt, 0.25 * dt));   // kept in -pi..pi
    return C.b;
  }

  // CAP section index of this element on its carrier (stable: element ids in launch order)
  function sectionIndex(pl) {
    const el = pl.element; if (!el || !WW.squadrons) return 0;
    let n = 0;
    for (const e of WW.squadrons.elements()) if (e !== el && e.key === el.key && e.id < el.id && e.members.length && e.members[0].alive && !e.members[0].target) n++;
    return n;
  }

  // ---------- vectors: the raid contact this section should meet ----------
  // A snooper (scout floatplane, flying boat, carrier search plane) shadowing the fleet: with no raid on the plot, one
  // section goes after it out to SNOOP_R (a shadower's report brings the strike: the CAP's first job in 1942)
  const SNOOP_R = 260;
  const snooper = u => u.kind === 'scout' || u.kind === 'flyingboat' || (u.search && !u.ordnance);
  function chasing(pl, u) { for (const q of WW.world.planes) if (q !== pl && q.alive && q.nation === pl.nation && (q.vec === u || q.foe === u) && !(q.element && q.element === pl.element)) return true; return false; }
  // Sections already on each armed raider (vectored or engaged), counted once per element, per side, every 0.5 s:
  // raidFor spreads the sections over the raid instead of every section scoring the same best raider.
  const CLAIM = { USN: { t: -1, m: new Map() }, IJN: { t: -1, m: new Map() } };
  function claims(pl, u) {
    const C = CLAIM[pl.nation]; if (!C) return 0;
    if (WW.time.now - C.t >= 0.5 || C.t < 0) {
      C.t = WW.time.now; C.m = new Map();
      for (const q of WW.world.planes) {
        if (!q.alive || q.nation !== pl.nation || q.kind !== 'fighter') continue;
        const k = q.vec || q.foe; if (!k || !k.alive) continue;
        let S = C.m.get(k); if (!S) C.m.set(k, S = new Set());
        S.add(q.element || q);
      }
    }
    const S = C.m.get(u); if (!S) return 0;
    return S.size - (S.has(pl.element || pl) ? 1 : 0);   // our own section does not count against us
  }
  const INNER_R = 220;                    // the inner (kept back) section takes raiders this close to the carrier
  function raidFor(pl, band, inner, D) {
    if (!WW.intel) return null;
    const c = pl.carrier, armed = WW.airOps.armed, quiet = !WW.airOps.picture(c).armed;
    let best = null, bs = -1e9;
    for (const ct of WW.intel.enemyPlanes(pl.nation)) {
      const u = ct.unit; if (!u || !u.alive) continue;
      const dc = WW.dist(c.x, c.z, ct.x, ct.z);
      if (snooper(u)) {   // not the inner section; one section to a snooper
        if (!quiet || inner || dc > Math.min(SNOOP_R, D.vecR) || (pl.vec !== u && chasing(pl, u))) continue;
      } else if (dc > (inner ? INNER_R : D.vecR)) continue;
      const arm = armed(u);
      if (!arm && u.kind !== 'fighter' && !snooper(u)) continue;   // empty bombers going home: not worth a vector
      let s = arm ? 200 : u.kind === 'fighter' ? 60 : 90;
      if (arm && u.kind === 'torpedo') s += band === 'low' ? 80 : style(pl.nation) === 'overhead' ? 60 : -20;   // the Zeros go for the torpedo planes
      if (arm && u.kind === 'dive') s += band === 'high' ? 60 : -30;
      s -= WW.dist(pl.x, pl.z, ct.x, ct.z) * 0.5 + dc * 0.2 + (arm ? claims(pl, u) * 70 : 0);   // one section per raider first
      if (s > bs) { bs = s; best = u; }
    }
    return best;
  }
  // Lead course onto the raider: where it will be when we get there, above it (high band) or onto its height (low).
  function vector(pl, u, band, dt) {
    const d = WW.dist(pl.x, pl.z, u.x, u.z), cl = Math.max(20, pl.pt.speed + (u.speed || 20) * 0.5), tg = Math.min(6, d / cl);
    const px = u.x + Math.cos(u.heading) * (u.speed || 0) * tg, pz = u.z + Math.sin(u.heading) * (u.speed || 0) * tg;
    const alt = band === 'high' ? Math.max(u.y + 10, 40) : Math.max(u.y + 6, 16);
    pl.fly(px, pz, alt, dt, pl.pt.speed, 0.5);
  }

  // A ship of ours under air attack within the cover reach (air_cover.js), when the raid picture has nothing for this
  // section or only a raid still far out: the carrier comes first (the fighter director held the CAP over the
  // carriers while a raid closed on them), the bombers on their run at a destroyer or a cripple next.
  const COVER_R = 340;                    // a raid on the carrier inside this keeps the section on it
  function cover(pl, u, inner) {
    if (inner || !WW.airCover) return u;
    if (u && WW.dist(pl.carrier.x, pl.carrier.z, u.x, u.z) < COVER_R) return u;
    const k = WW.airCover.raidOn(pl);
    if (k && pl.vec !== k && WW.airCover.stats[pl.nation]) WW.airCover.stats[pl.nation].vectors++;
    return k || u;
  }

  // ---------- stations ----------
  function racetrack(pl, cx, cz, axis, alt, D, dt) { // two turn points across the threat bearing; teardrop turns between them
    const ux = Math.cos(axis + Math.PI / 2), uz = Math.sin(axis + Math.PI / 2);
    if (pl.capWp === undefined) pl.capWp = ((pl.x - cx) * ux + (pl.z - cz) * uz) > 0 ? -1 : 1;
    let wx = cx + ux * LEG * pl.capWp, wz = cz + uz * LEG * pl.capWp;
    const d = WW.dist(pl.x, pl.z, wx, wz), behind = Math.abs(WW.angleDiff(pl.heading, Math.atan2(wz - pl.z, wx - pl.x))) > 1.7;
    if (d < 25 || (behind && d < 60)) { pl.capWp = -pl.capWp; wx = cx + ux * LEG * pl.capWp; wz = cz + uz * LEG * pl.capWp; }
    const far = WW.dist(pl.x, pl.z, cx, cz) > LEG * 1.8;   // still on the way out to the station: straight there
    pl.fly(wx, wz, alt, dt, (pl.pt.cruise || pl.pt.speed * 0.8) * (far ? 1.1 : D.spd / 0.85), far ? 0.7 : TURN);
  }
  function inMap(x, z, m) { return [WW.clamp(x, m, WW.cfg.MAP_W - m), WW.clamp(z, m, WW.cfg.MAP_H - m)]; }

  // A CAP leader (or a lone fighter) with no foe: vector onto a raid, or fly the station. Returns true if it flew.
  function patrol(pl, dt) {
    const c = pl.carrier, D = doc(pl.nation, c.isBase), b = bearing(c), sty = style(pl.nation), i = sectionIndex(pl);
    if (sty === 'picket') {
      const S = PICKET[i % PICKET.length], band = S.y > 45 ? 'high' : 'low';
      pl.capBand = band;                  // capPick: the high band takes the dive bombers, the low band the torpedo planes
      const u = cover(pl, raidFor(pl, band, S.inner, D), S.inner);
      if (u) { if (pl.vec !== u) { pl.vec = u; ST.vectors++; } vector(pl, u, band, dt); return true; }
      pl.vec = null;
      // a further round of sections spreads out across the bearing (wider, a little farther out), not up: real
      // stations a few hundred feet apart in the band (RING_DY, the altitude rule y = 0.4 h^0.59), not a stack 8 u a step
      const ring = Math.floor(i / PICKET.length), ra = ring ? (ring % 2 ? 1 : -1) * Math.ceil(ring / 2) * RING_A : 0;
      const a = b + S.a + ra, sd = (c.isBase ? (S.inner ? BASE_IN : S.d + BASE_OUT) : S.d) + ring * RING_D, p = inMap(c.x + Math.cos(a) * sd, c.z + Math.sin(a) * sd, 60);
      racetrack(pl, p[0], p[1], a, S.y + ring * RING_DY + (c.isBase ? BASE_DY : 0), D, dt);
      return true;
    }
    // overhead: loops round the fleet, shifted a little toward the threat; all react to a seen raid
    const L0 = LOOP[i % LOOP.length], lr = Math.floor(i / LOOP.length), L = lr ? { r: L0.r + lr * 18, y: L0.y + lr * RING_DY, dir: L0.dir } : L0, u = cover(pl, raidFor(pl, L.y < 35 ? 'low' : 'high', false, D), false);
    pl.capBand = null;                    // the Zeros all go for whatever is lowest and nearest (drawn to the torpedo planes)
    if (u) { if (pl.vec !== u) { pl.vec = u; ST.vectors++; } vector(pl, u, L.y < 35 ? 'low' : 'high', dt); return true; }
    pl.vec = null;
    const sa = b + (c.isBase ? [0, 0.9, -0.9][i % 3] : (i % LOOP.length) * 2.094 + lr * 1.05), bo = c.isBase ? BASE_SEC : 25, ba = c.isBase ? sa : b;
    const cx = c.x + Math.cos(ba) * bo, cz = c.z + Math.sin(ba) * bo;
    const r = (c.isBase ? BASE_LR + lr * 10 : L.r) * (1 + 0.12 * Math.sin(WW.time.now * 0.11 + i)), a = Math.atan2(pl.z - cz, pl.x - cx) + L.dir * 0.4;
    const p = inMap(cx + Math.cos(a) * r, cz + Math.sin(a) * r, 40);
    const far = WW.dist(pl.x, pl.z, cx, cz) > r * 1.6;
    pl.fly(p[0], p[1], L.y + (c.isBase ? BASE_DY : 0), dt, (pl.pt.cruise || pl.pt.speed * 0.8) * (far ? 1.1 : 1), far ? 0.7 : 0.5);
    return true;
  }
  // The CAP's foe at visual range: the nearest raider of note within ENGAGE of this fighter (capPick scores it).
  function inReach(pl, u) { return WW.dist(pl.x, pl.z, u.x, u.z) < ENGAGE || u === pl.vec && WW.dist(pl.x, pl.z, u.x, u.z) < ENGAGE * 1.3; }

  // the height band a CAP fighter flies in (its section leader's): 'high' | 'low' | null
  function band(pl) { return pl.capBand || (pl.leader && pl.leader.capBand) || null; }

  // ---------- every fighter in reach joins in ----------
  // A raid on the plot inside JOIN_R of the carrier: its fighters coming home (on the way back within JOIN_R, or holding
  // in the marshal stack) with the fuel for a fight (JOIN_FUEL s) and not badly hit leave the stack and fight as CAP
  // until the raid is gone (Yorktown's VF-3 at Midway, Enterprise's returning VF-10 at Santa Cruz). Called every 1 s
  // by the air boss (air_boss.js capTick). air_ops.js fighter() sends a joined fighter home once no raid is near.
  const JOIN_R = 300, JOIN_FUEL = 22, JOIN_MIN = 8;   // fuel (s): to join in / a joined fighter fights down to
  function raidNear(cv, R) {
    if (!WW.intel) return false;
    for (const c of WW.intel.enemyPlanes(cv.nation)) { const u = c.unit; if (u && u.alive && WW.airOps.armed(u) && WW.dist(cv.x, cv.z, c.x, c.z) < R) return true; }
    return false;
  }
  function join(cv) {
    if (!raidNear(cv, JOIN_R) && !(WW.airCover && WW.airCover.near(cv))) return;
    cv._joinT = WW.time.now;
    const D = cv._deck;
    for (const p of WW.world.planes) {
      if (!p.alive || p.removed || p.carrier !== cv || p.kind !== 'fighter' || p.search || p.fuel < JOIN_FUEL || p.hp < p.maxHp * 0.6) continue;
      const stack = p.state === 'landing' && p.deckPh === 'marshal', home = p.state === 'return' && !p.nightRecall && WW.dist(p.x, p.z, cv.x, cv.z) < JOIN_R;
      if (!stack && !home) continue;
      if (D) { const i = D.lq.indexOf(p); if (i >= 0) D.lq.splice(i, 1); }
      p.state = 'transit'; p.deckPh = null; p.qKey = p.lqT = undefined; p.phT = 0; p.target = null; p.wave = null; p.sk = null; p.recall = false; p.foe = null; p.scanT = 0;
      p.joined = WW.time.now; ST.joins++;
      if (WW.emit) WW.emit('airOrder', { carrier: cv, order: 'join', plane: p, squadron: p.squadron || null });
    }
  }
  // a joined fighter with no foe goes back home once no raid has been near its carrier for 3 s
  function joinDone(pl) { return !!pl.joined && (pl.fuel < JOIN_MIN || !pl.foe && WW.time.now - (pl.carrier._joinT || -1e9) > 3); }

  function reset() { ST.vectors = ST.contacts = ST.joins = 0; for (const n in CLAIM) { CLAIM[n].t = -1; CLAIM[n].m = new Map(); } }
  WW.on('roundStart', reset);
  WW.cap = { patrol, bearing, band, doc, style, inReach, sectionIndex, join, joinDone, snooper, ENGAGE, DOC, SNOOP_R, stats: ST };
})();
