// air_recovery.js — bringing the air group home (part of WW.airDeck; loads after air_deck.js): the way back, the
// divert to another friendly deck, the marshal stack, the groove, the trap and the taxi forward to the park.
// - Return: a plane flies to its marshal stack. It diverts to another friendly carrier of the side (never the island
//   base) when that deck is clearly sooner: nearer, a shorter queue, or its own carrier damaged / burning.
// - Marshal: pairs of holding patterns on either side of the wake. Each plane flies its own lane. A divert
//   keeps its place in line, with a head start for tired fighters and planes short of fuel.
// - Recovery: the deck clears one approach at a time, allowing room for the planes already descending.
//   Final: follow the runway centreline, wave off when the deck is foul or the ship swings,
//   bolter past the wires; a wave-off goes back to the head of the stack. Trap: arrestor jolt, then the deck crew
//   taxis it forward past the barrier, folds it and rearms it (cv.rearm, aircraft.js REARM).
window.WW = window.WW || {};
(function () {
  if (!WW.airDeck) return;
  const K = WW.airDeck._k, PI = Math.PI;
  const { deckOf, toLocal, lenOf, colFor, newEntry, pack, clearAft, P } = K;
  const MARSHAL_L = 4.6, LEG = 48, RT = 16, STACK0 = 15, LANES = 4, FUEL_LOW = 12;
  // Pairs of ovals, in hull lengths astern and game units across. Leave the wake free for approaches.
  const TRACKS = [[MARSHAL_L, 46], [MARSHAL_L, -46], [8.9, 46], [8.9, -46], [7.8, 128], [7.8, -128],
    [13.2, 46], [13.2, -46], [12.1, 128], [12.1, -128]];
  const DIVERT_Q = 6;           // a plane this far back in its stack may divert to a sooner deck
  const HOME_R = 110;           // distance at which a returning plane joins the stack (landing state)
  const gate = c => -(c.stats.length || 26) * 2.7;
  const SEP_S = 3.1, APP_N = 4;
  // Pattern speeds (speedcal, 2026-10-19; u/s on the ship clock, 1 u/s ~ 5.71 kn): the marshal ovals at ~110 kn, the
  // approach leg at ~100 kn, the final closing on the deck at CLOSE (u/s over the ship's way: 9 at the ramp ~ 51 kn over
  // the deck, a 1942 ~75 kn approach into ~25-30 kn of wind over the deck; the real ~6-8 is kept a little quicker so the
  // compressed deck cycle holds). They were 0.7x / 1x the plane's combat speed: a fighter in the groove at ~220 kn.
  const V_PATTERN = 19, V_APP = 17, CLOSE = [9, 14];
  const RS = { flakSteps: 0, flakDetours: 0, stackDiverts: 0, diverts: 0, waveoffs: 0, bolters: 0, marshal: 0, keptPlace: 0, steps: 0, why: {} };

  // ---------- the way home and the divert ----------
  // seconds until this deck could take the plane (lower is better): the way there, then a trap's TRAP_S for each plane
  // ahead of it (in its stack, or on the way home and nearer)
  const TRAP_S = 7;
  function deckScore(p, c) {
    const D = c._deck; if (!D) return 1e9;
    const d = WW.dist(p.x, p.z, c.x, c.z), i = D.lq.indexOf(p);
    let ahead = i >= 0 ? i : D.lq.length;
    if (i < 0) for (const q of WW.world.planes) if (q !== p && q.alive && q.carrier === c && q.state === 'return' && WW.dist2(q.x, q.z, c.x, c.z) < d * d) ahead++;
    let s = (i >= 0 ? 0 : d / p.pt.speed) + ahead * TRAP_S + (D.mode === 'launch' ? 10 : 0);
    if (c.hp < c.maxHp * 0.45) s += 60;
    if ((c.fireN || 0) >= 3) s += 45;
    return s;
  }
  function earlierDeck(p, repair = 0) {
    const own = p.carrier;
    let best = null, bs = deckScore(p, own) + repair - 12;  // leave only for a clear improvement
    for (const s of WW.world.ships) {
      if (s === own || !s.alive || s.sinking || s.isBase || s.type !== 'carrier' || !s.hangar || s.nation !== p.nation || s.deckOut) continue;
      const v = deckScore(p, s);
      if (v < bs && WW.airFlight.inReach(p, WW.dist(p.x, p.z, s.x, s.z))) { bs = v; best = s; }
    }
    return best;
  }
  function divert(p) {
    // ship_deck.js decides whether to wait for repairs or leave a closed deck.
    const own = p.carrier; if (own.isBase || !own.alive || own.deckOut) return false;
    const best = earlierDeck(p);
    if (!best) return false;
    WW.airFlight.divertTo(p, best);
    RS.diverts++;
    if (WW.airBoss) WW.airBoss.stats.diverts++;
    return true;
  }
  // The marshal stack's centre in carrier-local coordinates.
  function stackAt(c, D, k) { const T = TRACKS[k || 0]; return [-(c.stats.length || 26) * T[0], -D.s * T[1]]; }
  // A finite priority bonus means newly returning fighters cannot keep cutting in front of the same bomber.
  const priority = q => q.qKey - (q.fuel < FUEL_LOW ? 60 : q.kind === 'fighter' ? 15 : 0);
  // the ovals under a known enemy heavy ship's flak (an enemy gun line near the carrier): none of the stack there
  // while another oval is clear (sanity P9). Per deck, re-plotted every 2 s.
  function flakTracks(D) {
    const c = D.c, now = WW.time.now;
    if (D.fkT !== undefined && now < D.fkT) return D.fk;
    D.fkT = now + 2; D.fk = TRACKS.map(() => false);
    if (!WW.intel) return D.fk;
    const L = [];
    for (const ct of WW.intel.enemyShips(c.nation)) { const o = ct.unit; if (o && o.alive && !o.sinking && !o.isBase && HEAVY_AA[o.type] && o.stats.aa) L.push([ct.x, ct.z, o.stats.aa.range * FLAK_K + FLAK_PAD]); }
    if (!L.length) return D.fk;
    for (let k = 0; k < TRACKS.length; k++) { const m = stackAt(c, D, k), w = c.toWorld(m[0], m[1]); D.fk[k] = L.some(e => WW.dist(w[0], w[1], e[0], e[1]) < e[2] + RT + 22); }
    if (D.fk.every(v => v)) D.fk = TRACKS.map(() => false);   // nowhere clear: the stack as it is
    return D.fk;
  }
  function enter(p, D) {
    if (D.lq.indexOf(p) >= 0) return;
    if (p.qKey === undefined) p.qKey = WW.time.now;
    p.mTrack = undefined;
    const i0 = priority(p);
    let i = D.lq.findIndex(q => q.deckPh === 'marshal' && priority(q) > i0);
    if (i < 0) i = D.lq.length;
    D.lq.splice(i, 0, p);
    if (p.diverted && i < D.lq.length - 1) RS.keptPlace++;
  }
  // Assign lanes once per deck. Fill both sides before using the next pair of ovals. Keep a plane on
  // its track until it opens its approach, the track is unsafe or there is space to step in a full pair.
  function assignTracks(D) {
    const n = TRACKS.map(() => 0), fk = flakTracks(D);
    for (const q of D.lq) if (q.deckPh === 'marshal' && q.mTrack !== undefined) n[q.mTrack]++;
    for (const p of D.lq) {
      if (p.deckPh !== 'marshal') continue;
      const old = p.mTrack;
      if (old !== undefined) n[old]--;
      let best = -1;
      for (let i = 0; i < n.length; i += 2) {
        if (!fk[i] && (best < 0 || n[i] < n[best])) best = i;
        if (!fk[i + 1] && (best < 0 || n[i + 1] < n[best])) best = i + 1;
        if (best >= 0 && n[best] < LANES) break;
      }
      const nearer = Math.floor(best / 2) < Math.floor(old / 2) && n[best] < LANES;
      if (old === undefined || fk[old] || nearer) {
        if (old !== undefined) { if (fk[old]) RS.flakSteps++; else RS.steps++; }
        p.mTrack = best;
      }
      n[p.mTrack]++;
    }
    n.fill(0);
    for (const p of D.lq) if (p.deckPh === 'marshal') p.mLane = n[p.mTrack]++;
  }

  // Choose once for the whole queue, before any of this tick's planes move. Estimate the remaining
  // approach including the turn onto the centreline. An aircraft already going round stays out of the way.
  function sequence(D) {
    const now = WW.time.now, c = D.c;
    if (!D.lq.length || now < D.nextCheck) return;
    D.nextCheck = now + 0.2;
    assignTracks(D);
    if (D.mode !== 'recover' || D.closing || D.blk > D.cols.length * D.doc.crews || now < D.nextApproach) return;
    if (Math.abs(c.turnRate) > 0.1) return;
    const eta = (x, z) => Math.hypot(D.k.tdX - x, (z - D.run) * 1.25) / Math.max(5, V_APP - c.speed);
    const arrivals = [];
    for (const q of D.lq) {
      if (q.deckPh !== 'app' && q.deckPh !== 'final') continue;
      if (arrivals.length + 1 >= APP_N) return;
      const [x, z] = toLocal(c, q.x, q.z);
      arrivals.push(eta(x, z));
    }
    let pick, best = Infinity, checked = 0;
    for (const p of D.lq) {
      if (p.deckPh !== 'marshal') continue;
      // Limit overtaking to one pair of circuits. Otherwise distant arrivals
      // can always queue behind a long approach and lock out the inner lane.
      if (++checked > 2 * LANES) break;
      const [x, z] = toLocal(c, p.x, p.z), side = D.run - z;
      if (x > gate(c) - 8 - 0.65 * Math.abs(side)) continue;
      const turn = Math.abs(WW.angleDiff(p.heading, c.heading + Math.atan2(side, D.k.tdX - x)));
      const arrival = eta(x, z);
      if (turn > 2.5 || arrivals.some(t => Math.abs(t - arrival) < SEP_S)) continue;
      const wait = now - p.lqT;
      const score = arrival + turn * 2 + checked * 1.3 - Math.max(0, wait - 80) * 0.25;
      if (score < best) { pick = p; best = score; }
    }
    if (pick) { pick.deckPh = 'app'; pick.phT = 0; D.nextApproach = now + 1.8; }
  }
  // The way home round the heavy flak (2.2 x aa.range, combat_aa.js) of a known enemy battleship, cruiser or carrier
  // that lies across it: a point abeam of the ship, on the plane's side, just outside the flak. Re-plotted every 2 s.
  const FLAK_K = 2.2, FLAK_PAD = 25, HEAVY_AA = { battleship: 1, cruiser: 1, carrier: 1 };
  function flakAround(p, wx, wz) {
    if (!WW.intel || WW.time.now < (p.fkT || 0)) return p.fk || null;
    p.fkT = WW.time.now + 2; p.fk = null;
    const dx = wx - p.x, dz = wz - p.z, L = Math.hypot(dx, dz) || 1, ux = dx / L, uz = dz / L;
    if (p.fuel < L / p.pt.speed * 1.5 + 20 || p.ditchTo) return null;   // short of fuel: straight home
    let best = null, bt = 1e9;
    for (const ct of WW.intel.enemyShips(p.nation)) {
      const o = ct.unit; if (!o || !o.alive || o.sinking || o.isBase || !HEAVY_AA[o.type] || !o.stats.aa) continue;
      const R = o.stats.aa.range * FLAK_K + FLAK_PAD, ox = ct.x - p.x, oz = ct.z - p.z, along = ox * ux + oz * uz;
      if (along < 0 || along > L || ox * ox + oz * oz < R * R * 0.8) continue;   // behind, beyond home, or already inside (fly on out)
      const off = ox * uz - oz * ux;
      if (Math.abs(off) < R && along < bt) { bt = along; const s = off > 0 ? -1 : 1; best = [ct.x + uz * s * R * 1.15, ct.z - ux * s * R * 1.15]; }
    }
    p.fk = best; if (best) RS.flakDetours++;
    return best;
  }
  function goHome(p, dt) {
    p.foe = null;
    p.dvT = (p.dvT || 0) - dt;
    if (p.dvT <= 0) { p.dvT = 3; if (!p.diverted || p.diverted < 2) divert(p); }
    const c = p.carrier, D = deckOf(c), m = stackAt(c, D), w = c.toWorld(m[0], m[1]), d = WW.dist(p.x, p.z, w[0], w[1]);
    const a = d > HOME_R ? flakAround(p, w[0], w[1]) : null;   // round a known enemy heavy ship's flak on the way (sanity P9)
    if (a) { if (WW.airFlight) WW.airFlight.home(p, a[0], a[1], 25, dt); else p.fly(a[0], a[1], 25, dt, p.pt.speed); return; }
    if (WW.airFlight) WW.airFlight.home(p, w[0], w[1], d > 120 ? 25 : STACK0 + 4, dt);   // economic cruise, fuel-aware route (air_flight.js)
    else p.fly(w[0], w[1], d > 120 ? 25 : STACK0 + 4, dt, p.pt.speed);
    if (d < HOME_R) { p.state = 'landing'; p.deckPh = 'marshal'; p.phT = 0; enter(p, D); p.lqT = p.qKey; RS.marshal++; }
  }

  // ---------- marshal, groove, trap ----------
  // Pure pursuit on the racetrack (stack-centred local coords u along the ship, v across): the far leg heads aft
  // (-u), the near leg forward (+u), the turns at each end.
  function trackPoint(u, v, la, rt) {
    const H = LEG / 2;
    if (u > H || u < -H) { const cx = u > H ? H : -H, a = Math.atan2(v, u - cx) + la / rt; return [cx + Math.cos(a) * rt, Math.sin(a) * rt]; }
    return v >= 0 ? [u - la, rt] : [u + la, -rt];
  }
  function landing(p, dt) {
    const c = p.carrier, D = deckOf(c), ps = -D.s, L = toLocal(c, p.x, p.z), lx = L[0], lz = L[1];
    if (D.lq.indexOf(p) < 0) { enter(p, D); if (p.lqT === undefined) p.lqT = p.qKey; }
    p.phT = (p.phT || 0) + dt;
    const to = (ax, az, alt, spd, rate) => { const w = c.toWorld(ax, az); return p.fly(w[0], w[1], alt, dt, spd, rate); };
    switch (p.deckPh) {
      case 'marshal': default: {
        p.deckPh = 'marshal';
        p.dvT = (p.dvT || 0) - dt;
        if (p.dvT <= 0) {
          p.dvT = 5;
          if (D.lq.indexOf(p) >= DIVERT_Q && (p.diverted || 0) < 2 && divert(p)) {
            p.state = 'return'; p.deckPh = null; p.mTrack = undefined; RS.stackDiverts++; return;
          }
        }
        const m = stackAt(c, D, p.mTrack), sign = Math.sign(m[1]), lane = p.mLane || 0;
        // Fly forward on the inside leg on either side of the ship. Nested, staggered turns keep
        // squadron mates separated horizontally even when they join at the same point in the circuit.
        const radius = RT + (lane % LANES) * 4;
        const t = trackPoint(lx - m[0], (lz - m[1]) * sign, radius * 1.1, radius);
        to(m[0] + t[0], m[1] + t[1] * sign, STACK0 + 2 * Math.min(lane, 8), Math.min(p.pt.speed * 0.7, V_PATTERN), 1.5);
        break;
      }
      case 'app': {
        // A carrier may turn away while the plane is descending. Never force an
        // unaligned plane onto final, even if its original approach time is up.
        if (D.mode !== 'recover' || lx > D.k.tdX - 15 || p.phT > 32) {
          if (D.mode === 'recover') RS.why.overshoot = (RS.why.overshoot || 0) + 1;
          p.deckPh = 'marshal'; p.phT = 0;
          break;
        }
        const offset = Math.abs(lz - D.run);
        const aim = Math.min(lx + Math.max(30, 1.3 * offset), D.k.tdX - 12);
        to(aim, D.run, 7, Math.min(p.pt.speed, V_APP) * (lx < gate(c) - 15 ? 1 : 0.85), 1.8);
        if (lx > gate(c) && offset < 6 && Math.abs(WW.angleDiff(p.heading, c.heading)) < 0.6) {
          RS.appT = (RS.appT || 0) + p.phT; RS.appN = (RS.appN || 0) + 1;
          p.deckPh = 'final'; p.phT = 0; p._lz = undefined;
        }
        break;
      }
      case 'final': {
        const vlz = dt > 0 && p._lz !== undefined ? (lz - p._lz) / dt : 0; p._lz = lz; // fly the runway centreline (PD on the drift)
        p.turnTo(c.heading - WW.clamp((lz - D.run) * 0.15 + vlz * 0.12, -0.8, 0.8), dt, 2.2);
        const togo = D.k.tdX - lx, ty = D.dy + P().deckY + WW.clamp(togo * 0.13, 0, 8);
        const slow = togo < 30 && togo > 8 && !clearAft(D);                                     // deck still foul: ease off, the LSO waits
        p.speed += WW.clamp(c.speed + (slow ? 7 : WW.clamp(togo * 0.35, CLOSE[0], CLOSE[1])) - p.speed, -8 * dt, 8 * dt);
        p.vy = WW.clamp((ty - p.y) * 2.5 - 0.13 * (p.speed - c.speed), -6, 4);
        const tw = c.toWorld(D.k.tdX, D.run), dh = WW.dist(p.x, p.z, tw[0], tw[1]), b = Math.atan2(tw[1] - p.z, tw[0] - p.x);
        let wave = false;
        if (togo < 22 && togo > 2) {
          if (c.deckOut) wave = 'holed';                                                       // the deck is out of action (ship_deck.js)
          else if (togo < 8 && !clearAft(D)) wave = 'foul';                                          // deck still foul a second out
          else if (p.waveOffs < 3 && dh < 25 && dh > 4 && Math.abs(WW.angleDiff(c.heading, b)) > 0.5) wave = 'line'; // lined up badly
          else if (p.waveOffs < 3 && Math.abs(c.turnRate || 0) > 0.2) wave = 'swing';              // ship swinging
          else if (p.waveOffs < 3 && togo < 10 && Math.abs(lz - D.run) > 3) wave = 'off';
        }
        if (togo < -4) { wave = 'bolter'; RS.bolters++; } // bolter (final is only entered from astern of the gate)
        if (wave) { p.waveOffs++; RS.waveoffs++; RS.why[wave] = (RS.why[wave] || 0) + 1; p.deckPh = 'waveoff'; p.phT = 0; break; }
        if (togo < 1 && Math.abs(lz - D.run) < 2 && p.y - D.dy - P().deckY < 1.3) trap(p, D, lx, lz);
        return;
      }
      case 'waveoff': // go around: power on, climb out ahead to the disengaged side, then back to the head of the stack
        to(lx + 40, ps * 12, 12, Math.min(p.pt.speed, V_APP + 4), 1.2);
        if (p.phT > 3 || lx > 25) {
          p.deckPh = 'marshal'; p.phT = 0;
          const i = D.lq.indexOf(p); if (i > 0) { D.lq.splice(i, 1); D.lq.unshift(p); }
        }
        break;
    }
  }
  function trap(p, D, lx, lz) {
    const c = p.carrier;
    RS.finT = (RS.finT || 0) + p.phT; RS.finN = (RS.finN || 0) + 1;
    p.state = 'rollout'; p.deckPh = 'trap'; p.t = 0; p.lx = Math.min(lx, D.k.tdX + 1); p.lz = lz;
    p.rel = WW.clamp(p.speed - c.speed, 6, 16); p.vy = 0; p.turn = 0;
    D.lq.splice(D.lq.indexOf(p), 1); D.recN++; p.qKey = undefined;
    const w = c.toWorld(p.lx, p.lz); p.x = w[0]; p.z = w[1]; p.y = D.dy + P().deckY;
    // A bad trap (ship swinging, crippled plane, forced in after wave-offs) can go over the side (deaths agent).
    const nr = WW.dayNight ? WW.dayNight.landRisk() : 0; // a night landing (daylight.js)
    if (nr) WW.dayNight.stats.nightLandings++;
    const tr = c.turnRate || 0, bad = Math.max(p.crippled ? 0.25 : 0, Math.abs(tr) > 0.18 ? 0.35 : 0, p.waveOffs >= 3 ? 0.3 : 0, nr);
    const ad = WW.airDeaths;
    if (bad > 0 && ad && typeof ad.slideOff === 'function' && WW.rand() < bad &&
        ad.slideOff(p, tr > 0.18 ? -1 : tr < -0.18 ? 1 : undefined)) { if (nr) WW.dayNight.stats.nightLandingLoss++; return; }
    WW.stats.planesLanded++;
  }
  function rollout(p, dt) {
    const c = p.carrier, D = deckOf(c);
    p.rel = Math.max(0, p.rel - 26 * dt); p.lx += p.rel * dt;
    p.lz += WW.clamp(D.run - p.lz, -2 * dt, 2 * dt);
    const w = c.toWorld(p.lx, p.lz), k = Math.min(1, p.t / 0.7);
    p.x = w[0]; p.z = w[1]; p.y = D.dy + P().deckY + Math.sin(k * PI) * 0.12;
    p.heading = c.heading; p.speed = 0; p.vy = 0; p.turn = 0;
    p.sync(dt);
    p.group.rotation.z = -0.17 * Math.sin(k * PI); // arrestor jolt: the nose dips as the wire bites
    if (p.rel <= 0 && p.t > 0.7) receive(p, D);
  }
  function receive(p, D) { // the deck crew takes over: taxi forward past the barrier, fold, rearm
    const c = D.c, at = WW.time.now + P().rearm, m = p.model;
    (c.rearm = c.rearm || []).push({ kind: p.kind, at });
    p.removed = true; p.alive = false; // the model stays on deck (not back to the pool)
    if (m.payload) m.payload.visible = false;
    const col = colFor(D, p.kind, lenOf(p.kind));
    const e = newEntry(D, m, p.kind, p.lx, p.lz, 0, at, col ? 'in' : 'elev');
    if (col) { col.e.push(e); pack(D); } else D.loose.push(e);
  }

  WW.on('roundStart', () => { for (const k in RS) RS[k] = 0; RS.why = {}; });
  Object.assign(WW.airDeck, { goHome, earlierDeck, sequence, landing, trap, rollout, receive, recovery: RS, MARSHAL_L });
})();
