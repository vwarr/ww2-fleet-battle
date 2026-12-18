// air_cag.js — WW.cag: the strike leader (CAG) and the strike escort. Hooks in air_strikes.js (tick, dive, torp,
// formation) and air_ops.js (escort fighters); the anvil and dive-wheel shapes stay in air_strikes.js.
// - CAG: the senior bomber of a wave leads it (a VB leader, else a VT leader, else any armed bomber). If the CAG
//   is lost, the next senior leader takes over. En route the CAG routes the wave round the detected AA umbrella
//   (WW.threat AA channel, else known ships' aa.range). On arrival, if the target is gone or no longer visible,
//   the CAG redirects the whole strike to the best visible target near the strike point (cripples preferred).
// - Timing: dive bombers hold in the wheel until the torpedo bombers of the strike turn in (or 20 s), and torpedo
//   bombers wait for the dive bombers to reach the wheel (or 15 s), so VT and VB hit together and split the AA.
// - Escort: close cover (first fighter element) stays with the bombers and takes on fighters attacking them; top
//   cover (next element) flies higher and meets fighters approaching the strike. Any escort breaks off to save a
//   bomber with a fighter on its tail. Escorts stay over the strike and come home with the bombers.
// Events: 'airOrder' { carrier, squadron, order: 'strikeAway' | 'cag' | 'attack' | 'redirect', plane, leader, target, squadrons }.
window.WW = window.WW || {};
(function () {
  // UNSEEN_T: the target not in sight this long inside ARRIVE and the strike goes for the best ship it can see within
  // its fuel (RT_R..RT_MAX), rather than circling the plotted point to search (Midway: Hornet's strike never found
  // Kido Butai; Enterprise's turned north on the destroyer Arashi's wake)
  const ARRIVE = 140, DETOUR_FAR = 120, VB_HOLD = 20, VT_HOLD = 15, SEARCH_R = 60, UNSEEN_T = 3, SEARCH_T = 15, CV_NEAR = 250, RT_R = 120, RT_MAX = 320;
  const ST = { redirects: 0, upgrades: 0, handovers: 0, detours: 0, saves: 0, syncHolds: 0, peels: 0, oppHarried: 0, oppDamaged: 0, oppFlak: 0, oppFuel: 0, oppJettison: 0 };
  const bomber = p => p.alive && (p.kind === 'dive' || p.kind === 'torpedo');
  const emit = (o) => { if (WW.emit) WW.emit('airOrder', o); };
  const sqNames = (w) => { const s = []; for (const p of w.members) if (p.squadron && s.indexOf(p.squadron.short) < 0) s.push(p.squadron.short); return s; };

  function senior(w) {
    let best = null, bs = -1;
    for (const p of w.members) {
      if (!bomber(p) || !p.ordnance || p.opp) continue;   // (one gone for a target of opportunity has left the strike)
      const s = (p.wing === 0 ? 4 : 0) + (p.kind === 'dive' ? 2 : 1) + (p.pilot && p.squadron && p.squadron.leader === p.pilot ? 8 : 0);
      if (s > bs) { bs = s; best = p; }
    }
    return best;
  }
  // How far from where it is the strike can still go for another ship: half of what the shortest-legged armed bomber
  // has left after the way home and 25 s for the attack, RT_R..RT_MAX
  function reach(w) {
    let R = RT_MAX;
    const c = w.carrier;
    for (const p of w.members) if (bomber(p) && p.ordnance && p.state !== 'return' && !p.opp) {
      const home = c ? WW.dist(w.x, w.z, c.x, c.z) / p.pt.speed : 0;
      R = Math.min(R, (p.fuel - home - 25) * p.pt.speed * 0.5);
    }
    return WW.clamp(R, RT_R, RT_MAX);
  }
  // the bombers of a wave still armed (air_ops pickTarget opts.flight: the SMALL rule)
  function flight(w) { let k = 0; for (const p of w.members) if (p.alive && p.ordnance && p.kind !== 'fighter' && !p.opp) k++; return k; }
  // the nearest freshly seen enemy carrier within R (CV_NEAR) of a strike, or null
  function carrierNear(from, R) {
    if (!WW.intel) return null;
    let best = null, bd = Math.min(CV_NEAR, R);
    for (const c of WW.intel.enemyShips(from.nation, { fresh: WW.intel.T.FRESH + 2 })) {
      const o = c.unit; if (!o || !o.alive || o.sinking || (WW.intel.typeOf ? WW.intel.typeOf(c) : o.type) !== 'carrier') continue;   // what the side believes it is
      const d = WW.dist(from.x, from.z, c.x, c.z); if (d < bd) { bd = d; best = o; }
    }
    return best;
  }
  const SMALL = { destroyer: 1, pt: 1 };
  // the type the side believes ship u is (intel misId), else its own
  function tyOfT(n, u) { const c = WW.intel && WW.intel.known ? WW.intel.known(n, u) : null; return c && WW.intel.typeOf ? WW.intel.typeOf(c) : u.type; }
  // the wave's target is closing on one of its side's carriers (fleet_cmd defend list)
  function defending(w, t) { const B = WW.fleetCmd && WW.fleetCmd.side(w.nation); return !!(B && B.defend && B.defend.some(q => q.enemy === t)); }
  // air_strikes.js tick() once the wave has left: CAG, redirect, timing state. Returns the target (may change).
  function waveTick(w) {
    const now = WW.time.now;
    if (!w.cag || !w.cag.alive || !w.cag.ordnance || w.cag.opp) {
      const old = w.cag; w.cag = senior(w);
      if (w.cag && old) { ST.handovers++; emit({ carrier: w.carrier, squadron: w.cag.squadron, order: 'cag', plane: w.cag, leader: w.cag, target: w.target }); }
    }
    if (!w.away) { w.away = true; emit({ carrier: w.carrier, squadron: w.cag && w.cag.squadron, order: 'strikeAway', plane: w.cag, leader: w.cag, target: w.target, squadrons: sqNames(w) }); }
    if (WW.staff && WW.staff.breakOff(w, 150)) return null;     // caught by overwhelming fighters short of the target (air_staff.js)
    let t = w.target;
    const seen = t && t.alive && !t.submerged && (t.isBase || WW.intel.visible(w.nation, t, 4));
    // Redirect only once the strike has reached the plotted position and found nothing (planes see ships out to ~100,
    // so the screen comes into view before the carrier behind it), or the target stayed unseen for UNSEEN_T inside
    // ARRIVE; a fresh carrier contact within CV_NEAR is taken before anything closer.
    if (seen || w.dT >= ARRIVE) w.unseen0 = null; else if (w.unseen0 == null) w.unseen0 = now;
    if (w.dT < ARRIVE && !seen && (w.dT < SEARCH_R || now - w.unseen0 > UNSEEN_T) && now - (w.rtT || -99) > 3) {
      w.rtT = now;
      const from = { x: w.x, z: w.z, nation: w.nation }, R = reach(w);
      const n = WW.airOps ? carrierNear(from, R) || WW.airOps.pickTarget(from, { near: R, flight: flight(w), noBase: !!(w.target && !w.target.isBase), big: !!(w.carrier && w.carrier.isBase) }) : null;
      if (n && n !== t) {
        w.target = t = n; ST.redirects++;
        for (const p of w.members) if (p.alive && p.target && !p.opp) p.target = n;   // (a plane gone for a target of opportunity keeps it)
        emit({ carrier: w.carrier, squadron: w.cag && w.cag.squadron, order: 'redirect', plane: w.cag, leader: w.cag, target: n });
      }
    }
    // Bigger game in sight (Fable F4): a strike sent at a destroyer or PT boat (often the screen, the first ship the
    // scouts reported) that sights a carrier, battleship or cruiser within reach goes for that instead (Midway: the
    // strike leaders passed over the screen for the carriers); not for a ship closing on our own carrier (self-defence)
    // (the bombers already in their dive or torpedo run stay on it; the rest of the strike takes the big ship)
    else if (t && seen && SMALL[tyOfT(w.nation, t)] && now - (w.upT || -99) > 3 && !defending(w, t)) {
      w.upT = now;
      const from = { x: w.x, z: w.z, nation: w.nation }, R = reach(w);
      const n = WW.airOps ? carrierNear(from, R) || WW.airOps.pickTarget(from, { near: R, flight: flight(w), noSmall: true, noBase: true, big: !!(w.carrier && w.carrier.isBase) }) : null;
      if (n && n !== t && !SMALL[tyOfT(w.nation, n)]) {
        w.target = t = n; ST.redirects++; ST.upgrades++;
        for (const p of w.members) if (p.alive && p.target && !p.phase && !p.opp) p.target = n;
        emit({ carrier: w.carrier, squadron: w.cag && w.cag.squadron, order: 'redirect', plane: w.cag, leader: w.cag, target: n });
      }
    }
    // A redirect changes both the range and the sighting. Recheck on the next
    // tick before splitting up. Give a lost contact one short search at the fix.
    w.sighted = seen && w.track === t;
    if (seen || w.track !== t) w.searchAt = null;
    else if (w.dT < SEARCH_R && w.searchAt == null) w.searchAt = now;
    w.track = t;
    if (w.searchAt != null && now - w.searchAt >= SEARCH_T) { w.done = true; return null; }
    if (w.sighted && w.dT < ARRIVE && !w.attackSaid) { w.attackSaid = true; emit({ carrier: w.carrier, squadron: w.cag && w.cag.squadron, order: 'attack', plane: w.cag, leader: w.cag, target: t, squadrons: sqNames(w) }); }
    return t;
  }
  // Wave heading: steer round the detected AA umbrella of escorts while far from the target, and give an enemy raid in
  // sight a wide berth: where its bombers will be when we get there (RAID_LOOK s ahead, run on along their course),
  // scored like AA. Opposing strikes in 1942 passed in sight of each other and flew on (Santa Cruz).
  const RAID_LOOK = [2, 4, 6], RAID_AV = 130, RAID_W = 30;
  function raidCost(w, h, foes) {
    let c = 0;
    const v = w.v || 22;
    for (const tau of RAID_LOOK) {
      const x = w.x + Math.cos(h) * v * tau, z = w.z + Math.sin(h) * v * tau;
      let m = 0;
      for (const u of foes) { const d = WW.dist(x, z, u.x + Math.cos(u.heading) * u.speed * tau, u.z + Math.sin(u.heading) * u.speed * tau); if (d < RAID_AV) m = Math.max(m, 1 - d / RAID_AV); }
      c += m * RAID_W;
    }
    return c;
  }
  // Enemy armed bombers in transit near the wave that it knows of: the side's contacts within 350, and any enemy strike
  // formation (FORM_N or more planes) within FORM_SEEN of the guide: a whole formation is seen well beyond the
  // 100 a lone plane is (intel.js PLANE_PLANE), less in cloud or out of the sun (air_staff.js seeK).
  const FORM_N = 6, FORM_SEEN = 260;
  function raidFoes(w) {
    const L = [];
    if (!WW.intel || w.dT <= DETOUR_FAR) return L;
    const ok = u => u && u.alive && u.ordnance && (u.kind === 'dive' || u.kind === 'torpedo') && u.state === 'transit';
    for (const c of WW.intel.enemyPlanes(w.nation)) { const u = c.unit; if (ok(u) && WW.dist2(w.x, w.z, u.x, u.z) < 350 * 350) L.push(u); }
    if (WW.strike && WW.strike._waves) for (const q of WW.strike._waves()) {
      if (q.nation === w.nation || !q.go || q.done || q.members.length < FORM_N) continue;
      const R = FORM_SEEN * (WW.staff && WW.staff.seeK ? WW.staff.seeK(w, { x: q.x, y: 50, z: q.z }) : 1) * (WW.daylight === undefined || WW.daylight > 0.3 ? 1 : 0.35);   // by night: a lone plane's reach
      if (WW.dist2(w.x, w.z, q.x, q.z) > R * R) continue;
      for (const u of q.members) if (ok(u) && L.indexOf(u) < 0) L.push(u);
    }
    return L;
  }
  function detour(w, want, fix) {
    if (w.dT < DETOUR_FAR) return want;
    let best = want, bc = 1e9;
    const foes = WW.staff && WW.staff.TUNE.raid ? raidFoes(w) : [];
    for (const o of [0, -0.35, 0.35, -0.7, 0.7]) {
      const h = want + o;
      let c = foes.length ? raidCost(w, h, foes) : 0;
      for (const r of [30, 60]) {
        const x = w.x + Math.cos(h) * r, z = w.z + Math.sin(h) * r;
        if (WW.threat && WW.dist(x, z, fix.x, fix.z) >= 70) c += WW.threat.danger(w.nation, x, z, { air: true });
      }
      if (WW.weather) for (const r of [40, 80]) c += WW.weather.cover(w.x + Math.cos(h) * r, w.z + Math.sin(h) * r) * 8; // round the worst of a squall
      c += Math.abs(o) * 6;
      if (c < bc - 0.5) { bc = c; best = h; }
    }
    if (best !== want) ST.detours++;
    return best;
  }
  // Retarget for a plane (aircraft.js validTarget): its wave's target, else the best visible target nearby, else any known.
  function retarget(pl) {
    const w = pl.wave;
    if (w && w.target && w.target.alive && !w.target.submerged && (pl.kind === 'fighter' || !WW.airOps || WW.airOps.bombsFor(w.target))) return w.target;   // (a strike sent at a PT reported as something bigger: no bombs for her)
    if (!WW.airOps) return WW.shipAI ? WW.shipAI.pickStrikeTarget(pl) : null;
    const home = WW.dist(pl.x, pl.z, pl.carrier.x, pl.carrier.z) / pl.pt.speed, R = WW.clamp((pl.fuel - home - 25) * pl.pt.speed * 0.5, RT_R, RT_MAX);
    const big = !!(pl.carrier && pl.carrier.isBase && pl.kind !== 'fighter');   // land bombers: the big ships only (air_ops.js opts.big)
    return WW.airOps.pickTarget(pl, { near: pl.ordnance ? R : 170, flight: w ? flight(w) : 1, noBase: !!(w && w.target && !w.target.isBase), big }) || WW.airOps.pickTarget(pl, big ? { big, reach: R } : undefined);
  }

  // ---------- VT / VB timing ----------
  function armedOn(nation, t, kind) {
    const L = [];
    for (const p of WW.world.planes) if (p.alive && p.kind === kind && p.nation === nation && p.ordnance && p.target === t && p.state !== 'return') L.push(p);
    return L;
  }
  // dive(): may this dive bomber peel off now?
  const CLOUD_WAIT = 18;
  function diveOK(pl, t, g) {
    const now = WW.time.now;
    // Low cloud over the target (weather.js): no push-over without a clear view. Wait up to CLOUD_WAIT s for a gap,
    // then the bomber gives up and takes its bomb home.
    if (WW.weather && WW.weather.cover(t.x, t.z) > WW.weather.LOW) {
      if (!pl.cloudT) { pl.cloudT = now; WW.weather.stats.diveHolds++; }
      if (now - pl.cloudT > CLOUD_WAIT) { pl.state = 'return'; pl.target = null; WW.weather.stats.diveAborts++; }
      return false;
    }
    if (g.vb0 === undefined || now - g.vb0 > 90) { g.vb0 = now; g.held = false; }
    if (now - g.goT < 15 || now - g.vb0 > VB_HOLD) return true;
    const vt = armedOn(pl.nation, t, 'torpedo').filter(p => WW.dist(p.x, p.z, t.x, t.z) < 260);
    if (!vt.length) return true;
    if (!g.held) { g.held = true; ST.syncHolds++; }
    return false;
  }
  // torp(): hold the anvil turn-in until the dive bombers are in the wheel (they then dive with the run)
  function vtWait(pl, t, g) {
    const now = WW.time.now;
    if (g.vt0 === undefined || now - g.vt0 > 90) g.vt0 = now;
    if (now - g.vt0 > VT_HOLD) return false;
    const vb = armedOn(pl.nation, t, 'dive');
    return vb.some(p => WW.dist(p.x, p.z, t.x, t.z) > 45 && WW.dist(p.x, p.z, t.x, t.z) < 300);
  }

  // ---------- escorts ----------
  function cover(pl) {
    if (pl.cover) return pl.cover;
    const w = pl.wave; let idx = 0;
    if (w === undefined) return 'close';   // not claimed a wave slot yet: decide once it has
    if (w && pl.element) { const seen = []; for (const p of w.members) if (p.kind === 'fighter' && p.element && seen.indexOf(p.element) < 0) seen.push(p.element); idx = Math.max(0, seen.indexOf(pl.element)); }
    else idx = (pl.wing || 0) % 2;
    pl.coverN = idx >> 1;                  // the n-th element of this cover (a full air wing's strike carries several)
    return (pl.cover = idx % 2 ? 'top' : 'close');
  }
  // its own strike's bombers (another wave of the same carrier wheeling nearby is not its business)
  function strikeBombers(pl) { const L = []; for (const p of WW.world.planes) if (bomber(p) && p.carrier === pl.carrier && !(pl.wave && p.wave && p.wave !== pl.wave) && (p.state === 'transit' || p.state === 'attack' || p.state === 'return') && WW.dist(p.x, p.z, pl.x, pl.z) < 220) L.push(p); return L; }
  // air_ops fighter(): the escort's foe. Saving a bomber first, then by cover role. Top cover meets fighters coming
  // at the strike (closing on its bombers, or already on one of ours), not every fighter that passes: a passing
  // raid's escort is left alone. Doctrine air.peel (IJN): with an ample escort, ONE element of a strike in transit
  // may go for a passing enemy raid's bombers (Santa Cruz: Zuiho's Zeros jumped the Enterprise strike on the way);
  // the strike then arrives with less cover. USN escorts stay with their strike.
  const PEEL = { USN: 0, IJN: 1 }, PEEL_R = 140, PEEL_T = 25, PEEL_MIN = 4;
  const peelDoc = n => { const d = WW.fleetCmd && WW.fleetCmd.doctrine ? WW.fleetCmd.doctrine(n) : null; return d && d.air && d.air.peel !== undefined ? d.air.peel : PEEL[n] || 0; };
  function passing(pl, B) {   // the nearest armed bomber of a passing enemy strike, not attacking ours
    const w = pl.wave, now = WW.time.now;
    if (!w || !w.go || w.done || w.dT < 220 || !pl.element || !peelDoc(pl.nation)) return null;
    if (w.peel && (w.peel.el !== pl.element || now - w.peel.t > PEEL_T)) return null;   // one element, for a while
    if (!w.peel) {
      let E = 0, nb = 0; for (const p of w.members) if (p.alive && p.state !== 'return') { if (p.kind === 'fighter') E++; else if (p.ordnance) nb++; }
      if (E < PEEL_MIN || E - pl.element.members.length < Math.max(2, 0.3 * nb)) return null;   // the escort is not ample
    }
    let best = null, bd = PEEL_R;
    for (const c of WW.intel.enemyPlanes(pl.nation)) {
      const u = c.unit; if (!u || !u.alive || !u.ordnance || (u.kind !== 'dive' && u.kind !== 'torpedo') || !u.wave || !u.wave.go) continue;
      const d = WW.dist(pl.x, pl.z, u.x, u.z); if (d >= bd) continue;
      if (B.some(b => WW.dist2(b.x, b.z, u.x, u.z) < 50 * 50)) continue;   // mixed up with our bombers: the close cover's job
      bd = d; best = u;
    }
    if (best && !w.peel) { w.peel = { el: pl.element, t: now }; ST.peels++; emit({ carrier: pl.carrier, squadron: pl.squadron, order: 'peel', plane: pl, leader: pl, target: w.target }); }
    return best;
  }
  function escortPick(pl) {
    const B = strikeBombers(pl), DF = WW.dogfight;
    let best = null, bd = 1e9;
    if (DF && DF.threat) for (const b of B) { const q = DF.threat(b, 40); if (q) { const d = WW.dist(pl.x, pl.z, q.x, q.z); if (d < bd && d < 110) { bd = d; best = q; } } }
    if (best) { ST.saves++; return best; }
    if (!WW.intel) return null;
    const top = cover(pl) === 'top';
    for (const c of WW.intel.enemyPlanes(pl.nation)) {
      const u = c.unit; if (!u.alive || u.kind !== 'fighter') continue;
      let dmin = 1e9, nb = null;
      for (const b of B) { const d = WW.dist(u.x, u.z, b.x, b.z); if (d < dmin) { dmin = d; nb = b; } }
      const onUs = u.foe && u.foe.nation === pl.nation;
      // heading for our bombers; a passing raid's escort (riding with its own strike) only once it turns on ours
      const coming = onUs || (!(u.wave && u.wave.go && !u.wave.done && u.target) && nb && Math.abs(WW.angleDiff(u.heading, Math.atan2(nb.z - u.z, nb.x - u.x))) < 0.8);
      if (top ? dmin < 100 && coming : dmin < 35 && onUs) { const d = WW.dist(pl.x, pl.z, u.x, u.z) - (onUs ? 20 : 0); if (d < bd) { bd = d; best = u; } }
    }
    if (!best && top) best = passing(pl, B);
    return best;
  }
  // The escort's orbit stays out of the heavy flak of an enemy battleship / cruiser that is not the strike's target:
  // the orbit centre is pushed out to FLAK_R (+ the orbit radius) from it (the strike route avoids flak, air_staff.js)
  const FLAK_R = 110;
  function clearFlak(pl, cx, cz, t, r) {
    for (const s of WW.world.ships) {
      if (!s.alive || s.sinking || s === t || s.nation === pl.nation || (s.type !== 'battleship' && s.type !== 'cruiser')) continue;
      const d = WW.dist(cx, cz, s.x, s.z), R = FLAK_R + r;
      if (d < R) { const a = d > 1 ? Math.atan2(cz - s.z, cx - s.x) : Math.atan2(pl.z - s.z, pl.x - s.x); cx = s.x + Math.cos(a) * R; cz = s.z + Math.sin(a) * R; ST.flakClear = (ST.flakClear || 0) + 1; }
    }
    return [cx, cz];
  }
  // air_ops fighter() with a strike target and no foe: formation, then over the target, then home with the bombers.
  function escort(pl, t, dt) {
    cover(pl);
    if (WW.strike && WW.strike.escort(pl, dt)) return true;  // forming up / in transit (formation slots by cover)
    const B = strikeBombers(pl), top = pl.cover === 'top';
    const armed = B.filter(b => b.ordnance && b.state !== 'return');
    if (armed.length && t) { // over the attack: close cover low over the bombers, top cover above the target
      let lx = 0, lz = 0; for (const b of armed) { lx += b.x; lz += b.z; } lx /= armed.length; lz /= armed.length;
      let cx = top ? t.x : lx, cz = top ? t.z : lz;
      // top cover circles just outside the target's heavy flak (2.2 x aa.range, in 3D from its height), close cover with the bombers
      const TY = 56, fr = top && t.stats && t.stats.aa ? t.stats.aa.range * 2.2 + 6 : 0, r = top ? Math.max(45, Math.sqrt(Math.max(0, fr * fr - TY * TY))) : 25;
      [cx, cz] = clearFlak(pl, cx, cz, t, r);
      const a = Math.atan2(pl.z - cz, pl.x - cx) + 0.5;
      pl.fly(cx + Math.cos(a) * r, cz + Math.sin(a) * r, top ? TY : 42, dt, pl.pt.speed * 0.9);
      return true;
    }
    const home = B.filter(b => b.state === 'return' && WW.dist(b.x, b.z, pl.carrier.x, pl.carrier.z) > 130);
    if (home.length) { // ride home over the nearest returning bomber
      let n = home[0], nd = 1e9; for (const b of home) { const d = WW.dist(b.x, b.z, pl.x, pl.z); if (d < nd) { nd = d; n = b; } }
      pl.fly(n.x - Math.cos(n.heading) * 8, n.z - Math.sin(n.heading) * 8, n.y + (top ? 16 : 8), dt, nd > 20 ? pl.pt.speed : Math.max(n.speed + 3, pl.pt.speed * 0.7));
      return true;
    }
    pl.state = 'return';
    return true;
  }

  function reset() { for (const k in ST) ST[k] = 0; }
  WW.on('roundStart', reset);
  // The same for each bomber once the strike has split up for its attack (the wave's guide stops at the break-off,
  // ~90-180 from the target, and the big ship behind the screen often comes into view only then): a dive bomber in
  // the wheel or a torpedo plane setting up its anvil on a destroyer or PT boat takes a carrier, battleship or cruiser
  // in sight within UP_R instead; one already in its dive or run stays on it (Fable F4).
  const UP_R = 200;
  function upgrade(pl, t) {
    if (!t || pl.phase || pl.opp || !pl.ordnance || (pl.kind !== 'dive' && pl.kind !== 'torpedo') || t.isBase || !WW.airOps || !WW.intel) return null;   // (a target of opportunity, or one homebound: kept)
    const now = WW.time.now; if (now - (pl.upT || -99) < 2) return null;
    pl.upT = now;
    if (!SMALL[tyOfT(pl.nation, t)] || defending(pl, t)) return null;
    const n = WW.airOps.pickTarget(pl, { near: UP_R, flight: 99, noSmall: true, noBase: true, big: !!(pl.carrier && pl.carrier.isBase) });
    if (!n || n === t || SMALL[tyOfT(pl.nation, n)]) return null;
    pl.target = n; ST.upgrades++;
    const w = pl.wave; if (w && w.target === t) w.target = n;
    return n;
  }
  // ---------- targets of opportunity ----------
  // A strike bomber pressing on to a carrier, battleship or cruiser that cannot realistically get there takes the nearest
  // worthwhile ship in sight instead (a screen destroyer, or a cruiser on the way to a carrier / battleship), rather than
  // jettisoning or dying on the way (Coral Sea, Eastern Solomons, Santa Cruz: bombers blocked by the CAP or the flak, hit,
  // or short of fuel attacked the escorts nearest them). From the sim's own state, no dice:
  //  - 'harried': a fighter on it now (air_intercept.js harryK); 'damaged': its holed airframe (the same reading);
  //    'flak': the AA it is flying through (combat flakAt round the plane, OPP_FLAK_R; PR_FLAK dps is as bad as it gets).
  //    That strain x the way it still has to go past the near ship (EXP_D) must reach HOLD = HOLD0 + HOLD_P x the doctrine
  //    press (air_attack.js press: IJN veterans press through what a cautious early USN strike does not).
  //  - 'fuel': not the fuel for the big ship and the way home (+ FUEL_M s) but enough for the near ship, close to its track.
  // The big ship must be more than OPP_MIN off (inside it a bomber presses on) and the near one within OPP_R and nearer
  // than OPP_K x the big one. The wave's target is not touched: the main body goes on for the big ship.
  const OPP_R = 90, OPP_MIN = 110, OPP_K = 0.6, EXP_D = 120, HOLD0 = 0.55, HOLD_P = 0.4, OPP_FLAK_R = 50, PR_FLAK = 30, FUEL_M = 25, TRACK_W = 60;
  const BIGV = { carrier: 3, battleship: 3, cruiser: 2 };
  // the nearest worthwhile ship in sight below t's class, nearer than OPP_K x dT (dT: the way to t), or null
  function nearShip(pl, t, dT, track) {
    const n = pl.nation, bv = BIGV[tyOfT(n, t)] || 0;
    let best = null, bd = Math.min(OPP_R, dT * OPP_K);
    for (const c of WW.intel.enemyShips(n, { fresh: WW.intel.T.FRESH + 2 })) {
      const o = c.unit; if (!o || o === t || !o.alive || o.sinking || o.submerged || o.isBase) continue;
      const ty = WW.intel.typeOf ? WW.intel.typeOf(c) : o.type;
      if (ty !== 'destroyer' && !(ty === 'cruiser' && bv > 2)) continue;   // never a PT boat or a submarine (air_ops NO_BOMB)
      const d = WW.dist(pl.x, pl.z, c.x, c.z); if (d >= bd || !WW.intel.visible(n, o, 3) || !WW.airOps.bombsFor(o)) continue;   // in sight: what it is
      if (track) {   // close to the line from the plane to the big ship
        const hx = t.x - pl.x, hz = t.z - pl.z, L = Math.hypot(hx, hz) || 1, along = ((c.x - pl.x) * hx + (c.z - pl.z) * hz) / L;
        if (along < -20 || Math.abs(((c.x - pl.x) * hz - (c.z - pl.z) * hx) / L) > TRACK_W) continue;
      }
      bd = d; best = o;
    }
    return best;
  }
  function holdOf(pl) { return HOLD0 + HOLD_P * (WW.strike && WW.strike.press ? WW.strike.press(pl) : 1); }
  // the reason this bomber cannot press on to t, and the ship it takes instead: { why, n } or null. force: the
  // chased-jettison case (air_ops bomber): any near ship rather than the sea.
  function oppPick(pl, t, force) {
    const dT = WW.dist(pl.x, pl.z, t.x, t.z); if (dT <= OPP_MIN) return null;
    const c = pl.carrier, v = pl.pt.speed;
    if (c && c.alive && pl.fuel < (dT + WW.dist(t.x, t.z, c.x, c.z)) / v + FUEL_M) {
      const n = nearShip(pl, t, dT, true);
      if (n && pl.fuel >= (WW.dist(pl.x, pl.z, n.x, n.z) + WW.dist(n.x, n.z, c.x, c.z)) / v + FUEL_M) return { why: 'fuel', n };
    }
    const I = WW.intercept, hk = I && I.harryK ? I.harryK(pl) : 0, dk = Math.min(1, (1 - pl.hp / pl.maxHp) * 1.4);
    const fk = WW.combat && WW.combat.flakAt ? Math.min(1, WW.combat.flakAt(pl.nation, pl.x, pl.z, OPP_FLAK_R) / PR_FLAK) : 0;
    const strain = Math.max(hk, fk);
    if (!force && strain < holdOf(pl) * 0.75) return null;   // (cheap out: no near ship can make it enough)
    const n = nearShip(pl, t, dT, false); if (!n) return null;
    const ex = WW.clamp((dT - WW.dist(pl.x, pl.z, n.x, n.z)) / EXP_D, 0, 1.5);
    if (!force && strain * ex < holdOf(pl)) return null;
    return { why: fk > hk ? 'flak' : dk >= hk ? 'damaged' : 'harried', n };
  }
  function takeOpp(pl, o) {
    pl.opp = o.why; pl.oppDone = true; pl.target = o.n; pl.wave = null; pl.sk = null; pl.state = 'transit';
    ST[{ harried: 'oppHarried', damaged: 'oppDamaged', flak: 'oppFlak', fuel: 'oppFuel' }[o.why]]++;
    emit({ carrier: pl.carrier, squadron: pl.squadron || null, order: 'attack', plane: pl, leader: pl, target: o.n, opp: o.why });
    return o.n;
  }
  function opportunity(pl, t) {
    if (!t || pl.phase || pl.opp || pl.crippled || pl.search || pl.level || !pl.ordnance || (pl.kind !== 'dive' && pl.kind !== 'torpedo')) return null;
    if (t.isBase || pl.sk === 'anvil' || !WW.airOps || !WW.intel || SMALL[tyOfT(pl.nation, t)]) return null;
    if (pl.state !== 'transit' && pl.state !== 'attack') return null;
    const now = WW.time.now; if (now - (pl.oppT || -99) < 1) return null;
    pl.oppT = now;
    const o = oppPick(pl, t, false);
    return o ? takeOpp(pl, o) : null;
  }
  // air_ops bomber(): a chased, holed bomber about to jettison takes a near ship instead, if one is in reach
  function oppJettison(pl) {
    const t = pl.target;
    if (!t || pl.opp || pl.level || t.isBase || !WW.intel || SMALL[tyOfT(pl.nation, t)]) return false;
    const o = oppPick(pl, t, true); if (!o) return false;
    if (o.why !== 'fuel') o.why = 'harried';
    ST.oppJettison++; takeOpp(pl, o); return true;
  }
  if (WW.Plane) {
    const vt = WW.Plane.prototype.validTarget;
    WW.Plane.prototype.validTarget = function () { const t = vt.call(this); return upgrade(this, t) || opportunity(this, t) || t; };
  }
  WW.cag = { stats: ST, flight, waveTick, detour, retarget, diveOK, vtWait, escortPick, escort, cover, reach, oppJettison };
})();
