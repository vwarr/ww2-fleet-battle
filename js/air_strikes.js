// air_strikes.js — WW.strike: coordinated carrier strikes. Waves form up over the carrier and fly out in
// vics (escorts weaving above), dive bombers echelon, circle and peel off one by one into a steep dive with
// a hard pull-out, torpedo bombers split for an anvil attack at wave height. Loads after aircraft.js.
// Hooks: aircraft.js diveBomber/torpBomber -> dive/torp, fighter() escort -> escort, ships_ai carrierAI -> newWave.
window.WW = window.WW || {};
(function () {
  const S = (WW.strike = WW.strike || {});
  const PI = Math.PI;
  // Tallest point of each ship type above the water (measured model bounds), for pull-out / pop-up clearance (air_attack.js).
  const TOP = { carrier: 6.4, battleship: 7.2, cruiser: 5.2, destroyer: 3.7, submarine: 0.7, pt: 2.0 };
  const FORM_R = 40, FORM_UP = 35, GUIDE_V = 20;   // rendezvous circle radius (+0.3 u a plane, to 50), its centre upwind of the carrier
  const BASE_RDV = 170;   // the island base: the rendezvous point out on the departure track (VMSB-241 met 20 nm east of Midway)
  let waves = [];
  const gv = w => w.v || (w.nation === 'IJN' ? 25 : 22);   // the guide's speed in transit (doctrine: USN 22, IJN 25 u/s)

  // ---------- waves ----------
  // Form-up by doctrine (WW.fleetCmd doctrine: jointStrike, followUp). A strike is one deck load (air_boss.js sizes it
  // to the deck spot). A carrier's first strike forms up over the carrier: 'group' (USN, by air group) or 'joint'
  // (IJN: the first loads of all the side's carriers form up together and fly as one strike behind the lead carrier's
  // wave). Later strikes: 'deckload' (IJN: the load goes as one formation) or 'squadron' (USN launch-and-go: each
  // bomber squadron is its own wave and leaves as soon as it is formed; the escorts ride with the torpedo squadron).
  // Every wave leaves FORMED (all its planes up, >= FORMED_K of them on their slots) or, failing that, on a timeout
  // scaled to the load (the deck launches about one plane per LAUNCH_DT s). A live wave is never deleted: a new strike
  // waits until the last one has left (air_boss.js), so no plane is orphaned. Form-up time comes out of the fuel.
  const JOINT_WAIT = 20, SQ_KINDS = ['torpedo', 'dive'], FORMED_K = 0.8, SLOT_TOL = 14, LAUNCH_DT = 2.0, STALE = 60, SQ_MIN = 3, FORM_TOL = 1.5, RDV_V = 0.75, RDV_N = 12;
  const ST = { forms: [] }; // { nation, first, mode, formT, formed, n } per wave at departure
  function load(carrier, target, mode, first, queue, reserve) {
    const pend = { fighter: 0, dive: 0, torpedo: 0 };
    for (const q of queue) pend[q.kind]++;
    const w = { carrier, target, nation: carrier.nation, pend, pendN: queue.length, n0: queue.length, mode, first, reserve: !!reserve,
      report: WW.intel.known(carrier.nation, target),
      members: [], t0: WW.time.now, t1: -1, lt: WW.time.now, go: false, done: false, frac: 0, why: null,
      v: carrier.nation === 'IJN' ? 25 : 22,   // guide speed (PLANE_REVIEW 3.3: the strike clock ~1.15x the ship clock)
      ang: WW.rand() * PI * 2, dir: WW.rand() < 0.5 ? -1 : 1, x: carrier.x, z: carrier.z, h: 0, dT: 1e9 };
    waves.push(w);
    return w;
  }
  // carrierAI hook: a strike was queued; count its planes so the wave(s) know who to wait for.
  function newWave(carrier, target, queue, opts) {
    const mine = queue.filter(q => q.target === target && !q.wave && !q.alert);
    if (!mine.length) return null;
    const d = WW.fleetCmd && WW.fleetCmd.doctrine ? WW.fleetCmd.doctrine(carrier.nation) : null, a = carrier.ai || {};
    const first = !a.struck, mode = !d ? 'group' : first ? (d.jointStrike && !carrier.isBase ? 'joint' : 'group') : d.followUp || 'group'; // the island base is not part of the carrier force's joint strike
    a.struck = true;
    for (let i = waves.length - 1; i >= 0; i--) if (waves[i].done) waves.splice(i, 1); // finished waves only: a live one keeps its planes
    for (const q of mine) q.wave = true;
    // Small squadrons fly together. If they split, the escorts ride with the torpedo squadron.
    const split = mode === 'squadron' && SQ_KINDS.every(k => mine.filter(q => q.kind === k).length >= SQ_MIN);
    const lead = load(carrier, target, mode, first, split ? mine.filter(q => q.kind !== 'dive') : mine, opts?.reserve);
    if (split) load(carrier, target, mode, first, mine.filter(q => q.kind === 'dive'), opts?.reserve);
    if (mode === 'joint') for (const s of WW.world.ships) // Kido Butai: the other carriers spot their first deck loads now
      if (s !== carrier && s.alive && s.hangar && !s.isBase && s.nation === carrier.nation && s.ai && !s.ai.struck && s.ai.strikeT > 2) s.ai.strikeT = 2;
    return lead;
  }
  // Include a load still on deck. Two carriers may read the same sighting
  // and both make their launch decision in a single simulation step.
  function pending(w) {
    return !w.go && !w.done && w.carrier.alive &&
      ((w.pendN > 0 && WW.time.now - w.t0 <= STALE) || w.members.some(inForm));
  }
  function committed(nation, target) {
    return waves.some(w => w.nation === nation && w.target === target && !w.done &&
      (pending(w) || w.members.some(p => p.alive && p.ordnance && p.target === target &&
        (p.state === 'transit' || p.state === 'attack'))));
  }
  // A wave of this carrier still on deck or forming over it (air_boss.js: no new strike until it has gone).
  // A wave that never got a plane up in STALE s (deck fire, the queue lost, no target) is dropped.
  function forming(carrier) {
    let f = false;
    for (const w of waves) {
      if (w.carrier !== carrier || w.go || w.done) continue;
      if (pending(w)) f = true;
      else w.done = true; // a lost or recalled first flight cannot release the deck itself
    }
    return f;
  }
  function depart(w, now) {
    // A recovery or a deck closure may have split the group. Only count
    // actual aircraft still waiting, never cancelled orders or losses.
    const c = w.carrier;
    if (!c.isBase && c.alive && c._deck && w.pend.dive + w.pend.torpedo >= 2) {
      const rest = c.ai.queue.filter(q => q.wave && w.pend[q.kind]);
      for (const p of c._deck.launchers) if (p.alive && p.state === 'takeoff' && p.target && !p.alert && w.pend[p.kind]) rest.push(p);
      if (rest.filter(q => q.kind !== 'fighter').length >= 2) load(c, w.target, 'deckload', false, rest, w.reserve);
    }
    if (!w.members.some(p => p.kind !== 'fighter' && p.ordnance && inForm(p))) { w.done = true; return; }
    w.go = true; w.goT = now;
    const formT = w.t1 >= 0 ? now - w.t1 : 0, formed = w.why === 'formed';
    let n = 0; for (const p of w.members) if (p.alive) n++;
    ST.forms.push({ nation: w.nation, first: w.first, mode: w.mode, formT: +formT.toFixed(1), formed, n });
    if (WW.airBoss && !w.carrier.isBase) WW.airBoss.departed(w);   // the next strike's clock starts now
    if (WW.emit) WW.emit('waveGo', { carrier: w.carrier, nation: w.nation, first: w.first, mode: w.mode, formT, formed, reserve: !!w.reserve, target: w.target });
  }
  // Ready to leave the carrier: formed, split by a recovery, or out of time.
  function ready(w, now, split) {
    // Waiting for the deck to change over cannot use up time in the air.
    if (w.t1 < 0) return false;
    if ((w.pendN <= 0 || split) && w.fracF >= FORMED_K) { w.why = split ? 'window' : 'formed'; return true; }
    if (now - w.t1 > LAUNCH_DT * Math.max(4, w.n0) + 22) { w.why = 'timer'; return true; }
    return false;
  }
  // First call from a launched plane once airborne: join this carrier's forming wave if a slot is pending.
  function claim(pl) {
    pl.wave = null;
    if (!pl.target) return null;
    for (const w of waves) {
      if (w.done || w.go || w.carrier !== pl.carrier || !(w.pend[pl.kind] > 0)) continue;
      w.pend[pl.kind]--; w.pendN--; w.members.push(pl); pl.wave = w; pl.sk = 'form';
      if (w.t1 < 0) w.t1 = WW.time.now;
      if (w.target && w.target.alive && !w.target.submerged) pl.target = w.target;
      return w;
    }
    return null;
  }
  function inForm(p) { return p.alive && p.sk === 'form' && (p.state === 'transit' || p.state === 'attack') && !p.phase; }
  // Advance the wave's virtual guide (lazily, once per sim step) and re-index the formation slots.
  function tick(w) {
    const now = WW.time.now, dt = Math.min(0.1, now - w.lt);
    if (dt <= 0) return;
    w.lt = now;
    const c = w.carrier, n = { fighter: 0, dive: 0, torpedo: 0 };
    let inS = 0, tot = 0, inF = 0;
    for (const p of w.members) {
      if (!inForm(p)) continue;
      p.fi = n[p.kind]++; tot++;
      if (p.slotD !== undefined && p.slotD <= SLOT_TOL) inS++;
      if (p.slotD !== undefined && p.slotD <= SLOT_TOL * FORM_TOL) inF++;
    }
    w.frac = tot ? inS / tot : 0;
    w.fracF = tot ? inF / tot : 0;   // in the form-up turn the outer and trailing slots swing wide: a looser test
    w.nDive = n.dive;
    if (!tot && w.t1 >= 0) { w.done = true; return; }
    if (!w.go) { // orbit over the carrier while the deck launches the rest of the load (wider for a bigger load)
      if (WW.airBoss) WW.airBoss.formTarget(w);                // a carrier sighted while forming: the strike goes for it
      const R = FORM_R + Math.min(10, w.n0 * 0.3), v = w.v || GUIDE_V, t = w.target;
      // When the deck switches to landings, let the last plane off the bow
      // join before counting. A formed group can leave a pair or more for
      // the next launch window. Recalled escorts don't delay the bombers.
      const waiting = w.pend.dive + w.pend.torpedo, up = n.dive + n.torpedo;
      const split = waiting >= 2 && up >= FORMED_K * (up + waiting) &&
        c._deck?.mode === 'recover' && now > c._deck.modeT;
      if ((w.n0 >= RDV_N || c.isBase) && w.t1 >= 0 && (w.pendN <= 0 || split) && t && t.alive) { // running rendezvous on the outbound course
        const k = aimAt(w, t), want = Math.atan2(k.z - w.z, k.x - w.x);
        w.h += WW.clamp(WW.angleDiff(w.h, want), -0.3 * dt, 0.3 * dt);
        w.x += Math.cos(w.h) * v * RDV_V * dt; w.z += Math.sin(w.h) * v * RDV_V * dt;
        w.dT = WW.dist(w.x, w.z, k.x, k.z);
      } else { // the rendezvous circle, upwind of the carrier where the planes come off the bow (the island base: out on the
        // course to the target, so the planes join on the way out, not in a column over the field)
        let up = WW.wind ? WW.wind.a + PI : c.heading, ru = FORM_UP;
        if (c.isBase && t && t.alive) { const k = aimAt(w, t); up = Math.atan2(k.z - c.z, k.x - c.x); ru = Math.min(BASE_RDV, WW.dist(c.x, c.z, k.x, k.z) * 0.5); }   // (a ship close off the island: half-way)
        const ox = c.x + Math.cos(up) * ru, oz = c.z + Math.sin(up) * ru;
        w.ang += (v * 0.85 / R) * dt * w.dir;
        w.x = ox + Math.cos(w.ang) * R; w.z = oz + Math.sin(w.ang) * R; w.h = w.ang + w.dir * PI / 2;
      }
      if (!w.readyAt && ready(w, now, split)) w.readyAt = now;
      if (!w.readyAt) return;
      if (w.mode !== 'joint') return depart(w, now);
      // The first group ready waits briefly for the others. Late decks can
      // still send their own flights. Never dispatch an empty formation.
      const joint = waves.filter(q => q.mode === 'joint' && q.nation === w.nation && !q.go && !q.done);
      if (now - w.readyAt < JOINT_WAIT && joint.some(q => !q.readyAt)) return;
      const flying = joint.filter(q => q.readyAt && q.members.some(inForm)).sort((a, b) => a.carrier.id - b.carrier.id);
      flying.forEach((q, i) => { q.lead = i ? flying[0] : null; q.slot = i; depart(q, now); });
      return;
    }
    // Joint loads cruise abreast on a common leg. Keep the guide's speed
    // bounded even diagonally. Each load makes its own final approach.
    if (w.lead && !w.lead.done && w.lead.target === w.target && w.lead.dT > TIGHT_D &&
        w.target.alive && w.lead.members.some(inForm)) {
      const L = w.lead, c2 = Math.cos(L.h), s2 = Math.sin(L.h);
      const sd = (w.slot & 1 ? 1 : -1) * 70 * Math.ceil(w.slot / 2);
      const dx = L.x - c2 * 20 - s2 * sd - w.x, dz = L.z - s2 * 20 + c2 * sd - w.z;
      const step = Math.min(1, gv(w) * 1.3 * dt / Math.max(1, Math.hypot(dx, dz)));
      w.x += dx * step; w.z += dz * step; w.h = L.h;
      const k = aimAt(w, w.target);
      w.dT = WW.dist(w.x, w.z, k.x, k.z);
      if (WW.cag) WW.cag.waveTick(w);
      return;
    }
    w.lead = null;
    let t = w.target;
    if (WW.cag) t = WW.cag.waveTick(w);                        // strike leader: redirect, handover (air_cag.js)
    if (w.done) return;                                        // broke off (air_staff.js)
    if (!t || !t.alive || t.submerged) t = w.target = WW.airOps ? WW.airOps.pickTarget({ x: w.x, z: w.z, nation: w.nation }, { near: WW.cag && WW.cag.reach ? Math.max(200, WW.cag.reach(w)) : 200, flight: WW.cag && WW.cag.flight ? WW.cag.flight(w) : 0, noBase: !!(t && !t.isBase), big: !!(w.carrier && w.carrier.isBase) }) : WW.shipAI ? WW.shipAI.pickStrikeTarget({ x: w.x, z: w.z, nation: w.nation }) : null;
    if (!t) { w.done = true; return; }
    const k = aimAt(w, t);                                     // where the side reckons it is now (intel.js)
    let want = Math.atan2(k.z - w.z, k.x - w.x);
    const g = WW.staff ? WW.staff.steer(w, k, t) : null;       // the plotted route: dogleg, initial point (air_staff.js)
    if (g) want = Math.atan2(g.z - w.z, g.x - w.x);
    if (WW.cag) want = WW.cag.detour(w, want, k);
    w.h += WW.clamp(WW.angleDiff(w.h, want), -0.3 * dt, 0.3 * dt);
    w.x += Math.cos(w.h) * gv(w) * dt; w.z += Math.sin(w.h) * gv(w) * dt;
    w.dT = WW.dist(w.x, w.z, k.x, k.z);
  }
  // Remember the last report even after it expires from the fleet plot.
  // Only a charted island has a fixed, known position.
  const DR_MAX = 45, AIM = { x: 0, z: 0 };
  function aimAt(w, t) {
    if (t.isBase) return t;
    const c = WW.intel.known(w.nation, t) || w.report;
    if (!c || c.unit !== t) return w;
    w.report = c;
    // Search back along the track if the ship isn't at the projected fix.
    const age = w.searchAt == null ? Math.min(DR_MAX, Math.max(0, WW.time.now - c.seenAt)) : 0;
    AIM.x = c.x + Math.cos(c.heading || 0) * (c.speed || 0) * age; AIM.z = c.z + Math.sin(c.heading || 0) * (c.speed || 0) * age;
    return AIM;
  }
  // Fly to slot (a = ahead, s = right of the guide, alt): aim a little ahead of the slot, speed by along-track error.
  // Far off the slot (a straggler, a late launch), it cuts across at up to 1.3x the guide's speed until it is in.
  function keep(pl, w, a, s, alt, dt) {
    const c = Math.cos(w.h), sn = Math.sin(w.h), V = gv(w), vmax = Math.max(pl.pt.speed * 1.2, V * 1.3);
    const sx = w.x + c * a - sn * s, sz = w.z + sn * a + c * s;
    const ex = sx - pl.x, ez = sz - pl.z, d = Math.hypot(ex, ez), ea = ex * c + ez * sn;
    // ahead of the slot: throttle back rather than turn round; far off: intercept where the slot will be (cuts the circle)
    const la = d > 30 ? Math.min(60, d * V / vmax) : 10 + Math.max(0, -ea);
    pl.slotD = d;
    const v = d > 30 && ea > 0 ? vmax : WW.clamp(V + ea * 0.7, V * 0.75, vmax);
    pl.fly(sx + c * la, sz + sn * la, alt, dt, v, d > 30 ? 1.4 : 0.9);
  }
  // Slot of the i-th bomber of a kind (docs/PLANE_REVIEW.md P3): 3-plane vics (wingmen 10 abeam, 6 back, stepped up),
  // two vics to a division (the second echeloned right, 16 back, stepped down), divisions 34 apart in trail, stepped
  // down. Returns [ahead, right, up] off the kind's group lead. Written at the 1.7 plane scale: the wingmen's slots
  // follow the plane size (x PLANE_K, about a span of wingtip gap), the vic and division spacing about half as much
  // (x sqrt(PLANE_K)), so a deck load still reads as one strike, not a cloud.
  const SL = [0, 0, 0], PKW = WW.cfg.PLANE_K || 1, PKV = Math.sqrt(PKW);
  function bomberSlot(i) {
    const k = Math.floor(i / 3), j = i % 3, d = Math.floor(k / 2), s2 = k % 2, wing = j === 1 ? -1 : j === 2 ? 1 : 0;
    SL[0] = (-d * 34 - s2 * 16) * PKV - Math.abs(wing) * 6 * PKW; SL[1] = s2 * 22 * PKV + wing * 10 * PKW; SL[2] = -d * 2.5 - s2 * 2 + Math.abs(wing) * (j === 2 ? 1.5 : 1) * PKW;
    return SL;
  }
  const LOOSE = 1.6, LOOSE_D = 520, TIGHT_D = 320;   // cruise formation spacing x LOOSE beyond LOOSE_D from the target, parade inside TIGHT_D
  const SWEEP_D = 280;         // the sweep (top cover with doctrine air.sweep) runs ahead from this far out
  function sweeping(pl, w) {
    if (pl.cover !== 'top' || !w.go || w.dT > SWEEP_D) return false;
    const d = WW.fleetCmd && WW.fleetCmd.doctrine ? WW.fleetCmd.doctrine(pl.nation) : null;
    return !!(d && d.air && d.air.sweep);
  }
  // Formation flight for a wave member. Returns true while the plane is still in formation.
  // The stack (altitude rule y = 0.4 h^0.59): torpedo bombers ~30 (1,500 m), dive bombers 50-56 (3,000-4,000 m), close
  // escort just above the dive bombers, top cover ~70 (6,000 m), all on one guide: one strike, not a stream.
  function formation(pl, dt) {
    if (pl.wave === undefined) claim(pl);
    const w = pl.wave;
    if (!w || pl.sk !== 'form') return false;
    tick(w);
    if (w.done) {
      pl.sk = null; pl.target = null; pl.state = 'return';
      return true;
    }
    if (w.go && w.sighted) {
      const brk = pl.kind === 'dive' ? S.wheelR(pl.pt) + 60 :
        pl.kind === 'torpedo' ? S.SET_R + S.vtBreak(pl, w) : 60;
      if (w.dT < brk) { pl.sk = 'atk'; return false; }
    }
    // an escort whose strike has no bombers left (shot down, or gone home) has nothing to escort: it leaves the formation
    if (pl.kind === 'fighter' && w.go && !w.members.some(b => b.alive && b.kind !== 'fighter' && b.ordnance)) { pl.sk = 'atk'; return false; }
    pl.state = 'transit';
    const i = pl.fi || 0, nb = Math.max(w.nDive || 0, 1);
    // cruise formation: open (LOOSE x the parade spacing) on the long leg out, closed up from LOOSE_D to TIGHT_D before
    // the target (mutual defence and one drop), as 1942 strikes flew: a loose cruise, a tight run in
    const lk = w.go ? 1 + (LOOSE - 1) * WW.clamp((w.dT - TIGHT_D) / (LOOSE_D - TIGHT_D), 0, 1) : 1;
    pl.slotK = lk;
    if (pl.kind === 'fighter') { // escorts weave (S-turns): close cover just above the bombers, top cover higher and ahead
      const ph = WW.time.now * 0.8 + (pl.element ? pl.element.id : i) * 1.9, top = pl.cover === 'top', wg = pl.wing || 0;
      const side = top ? 1 : -1, ws = (wg === 2 ? -10 : wg ? 10 : 0) * PKW, vb = WW.planeType ? WW.planeType('dive', pl.nation).alt : 54;
      if (sweeping(pl, w)) { // the sweep: well ahead of the strike, high, to clear the CAP before the bombers arrive
        const cn = pl.coverN || 0;
        keep(pl, w, 95 - (wg ? 8 : 0) - (cn >> 1) * 14, ws * 1.4 + (cn % 2 ? -1 : 1) * (cn ? 18 + (cn >> 1) * 18 : 0), (pl.pt.alt || 66) + 4 + wg, dt);
        return true;
      }
      // a further element of the same cover takes the mirror slot on the other side, then the next pair steps out and back
      const cn = pl.coverN || 0, sd = side * (cn % 2 ? -1 : 1), out = (cn >> 1) * 24;
      keep(pl, w, ((top ? 14 : -12) - (wg ? 6 : 0) - (cn >> 1) * 12) * lk + Math.cos(ph) * 3, (sd * ((top ? 26 : 18) + out) + ws * (cn % 2 ? -1 : 1)) * lk + Math.sin(ph) * 7,
        (top ? (pl.pt.alt || 68) + 3 : Math.max(vb + 9, (pl.pt.alt || 68) - 1)) + wg, dt);   // close cover ~67, top cover ~71
    } else {
      const sl = bomberSlot(i), alt = pl.pt.alt || (pl.kind === 'dive' ? 54 : 30);
      if (pl.kind === 'dive') keep(pl, w, sl[0] * lk, sl[1] * lk, alt + sl[2], dt);
      else {
        // Descend together near the reported position. Stay with the guide
        // until a fresh sighting. Level bombers keep their cruise height.
        const low = w.go && !pl.level && w.dT < TIGHT_D;
        const y = low ? Math.max(6, 8 + sl[2]) : alt + sl[2];
        const trail = (6 + Math.min(2, Math.ceil(nb / 3) - 1) * 8) * PKV;
        keep(pl, w, (sl[0] - trail) * lk, (sl[1] - 6 * PKV) * lk, y, dt);
      }
    }
    return true;
  }

  // ---------- the attack: dive bombers and torpedo bombers live in air_attack.js (WW.strike.dive / torp) ----------

  // ---------- escorts ----------
  // fighter() hook (has a strike target, no foe): weave over the forming / transiting wave.
  function escort(pl, dt) { return formation(pl, dt); }

  function reset() { waves = []; ST.forms = []; }
  WW.on('roundStart', reset);
  WW.on('setupStart', reset);
  Object.assign(S, { newWave, forming, committed, escort, formation, reset, TOP, stats: ST, _waves: () => waves });   // dive / torp: air_attack.js
})();
