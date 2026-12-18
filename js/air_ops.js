// air_ops.js — WW.airOps: the fighter director and the air side's decisions. The air boss (plan: CAP, strikes,
// launches, reserves, recalls) lives in air_boss.js and is attached here as WW.airOps.plan. Strike targets
// (pickTarget) are only detected / last-known ones (WW.fleetCmd.strikeOrder, else intel).
// Fighter director (fighter, from aircraft.js Plane.fighter): CAP orbits over its carrier, shifted toward the raid
// bearing (USN radar sees raids at 250, IJN lookouts ~170: intel.js SEE_PLANE_NATION); it engages torpedo bombers on
// a run > dive bombers in the wheel > other armed bombers > fighters, only within LEASH of the carrier (2x for an
// armed bomber closing on the fleet). Escorts recall when their carrier is under air attack. Bombers jettison and
// go home when badly hurt, or when a fighter is on them and no escort is near (bomber). Search flights and scouts: air_search.js.
// Load after air_strikes.js. Sim code: WW.rand only.
window.WW = window.WW || {};
(function () {
  const CAP_R = 35, LEASH = CAP_R * 1.5, LEASH2 = CAP_R * 4.5; // CAP orbit radius, chase leash (sim_behaviour LEASH_K), armed raid closing
  const RAID_R = 120;          // armed enemy bomber this close to the carrier: under air attack
  const WARN_R = 350;          // raid picture radius for the fighter director (radar / lookouts decide what is in it; USN radar 400)
  const RELIEF = 45;           // launch a relief when an on-station CAP fighter has less fuel than this (s)
  const VALUE = { carrier: 250, battleship: 180, cruiser: 80, destroyer: 20, submarine: 0, pt: -20 };
  const ST = { raids: 0, scrambles: 0, reliefs: 0, holds: 0, recalls: 0, jettisons: 0, leashDrops: 0, homeAttacks: 0 };

  const armed = u => u && (u.kind === 'dive' || u.kind === 'torpedo') && u.ordnance && u.alive;
  const closing = (u, x, z, k) => Math.abs(WW.angleDiff(u.heading, Math.atan2(z - u.z, x - u.x))) < (k || 0.7);
  // an armed bomber heading at the fleet: closing on the carrier, or attacking (wheel, anvil, run) one of our ships
  const inbound = (u, c) => closing(u, c.x, c.z, 1.2) || (u.target && u.target.nation === c.nation && u.target.alive && WW.dist(u.x, u.z, u.target.x, u.target.z) < 130);
  const up = p => p.alive && (p.state === 'transit' || p.state === 'attack') && !p.deckPh;

  // ---------- the raid picture around a carrier (what its side has detected) ----------
  function picture(cv) {
    const A = cv._air || (cv._air = { t: -1, near: 0, armed: 0, raidX: 0, raidZ: 0, raidD: 1e9, attackT: -1e9, holdT: 0 });
    const now = WW.time.now;
    if (A.t === now) return A;
    A.t = now; A.near = 0; A.armed = 0; A.raidD = 1e9;
    if (!WW.intel) return A;
    for (const c of WW.intel.enemyPlanes(cv.nation)) {
      const u = c.unit; if (!u || !u.alive || u.kind === 'scout' || u.kind === 'flyingboat') continue;   // snoopers: CAP hunts them (capPick), no scramble
      const d = WW.dist(cv.x, cv.z, c.x, c.z); if (d > WARN_R) continue;
      A.near++;
      if (armed(u)) { A.armed++; if (d < RAID_R) A.attackT = now; }
      if (d < A.raidD) { A.raidD = d; A.raidX = c.x; A.raidZ = c.z; }
    }
    return A;
  }
  function underAttack(cv) { return WW.time.now - picture(cv).attackT < 6; }

  // ---------- strike targets ----------
  // A known target for a strike from `from` (carrier, plane or wave guide): the commander's order if any, else the
  // best intel contact by value, damage, freshness, distance and the AA around it. opts.near: only within that radius.
  // opts.flight: the bombers that would go; more than SMALL_FLIGHT never go for a destroyer or PT boat while the
  // commander knows a carrier, battleship or cruiser afloat (fleet_cmd.js SMALL rule; Fable audit F4): a deck load that
  // loses its target looks for a worthwhile ship, else flies home with its bombs. Any smaller flight (opts.near) passes
  // over the screen while a big ship is in sight within reach; opts.noSmall: never a destroyer / PT boat (air_cag upgrade).
  const SMALL = { destroyer: 1, pt: 1 }, SMALL_FLIGHT = 6, TRACK_W = 50, TRACK_V = 0.3;   // opts.track (homeward): the corridor, the value weight
  // opts.noBase: a strike sent at ships does not settle for the island base when it loses them (a pursuit's bombs on
  // the airfield while the enemy's ships get away); a submarine is never a target for more than a division
  function aaAround(nation, x, z, skip) {
    if (WW.threat && WW.threat.danger) return WW.threat.danger(nation, x, z, { air: true });
    let s = 0;
    for (const c of WW.intel.enemyShips(nation)) { const o = c.unit; if (o !== skip && o.stats.aa && WW.dist(c.x, c.z, x, z) < o.stats.aa.range * 1.5) s += o.stats.aa.dps; }
    return s;
  }
  // opts.big: land-based bombers (B-26, B-17, Betty: land_air.js) go for the big ships, carrier > battleship > cruiser
  // (at Midway they went for the carriers); a destroyer only when no bigger ship is known within reach (opts.reach,
  // else opts.near), never a PT boat or a submarine: nothing worth it, no target (they hold, or fly home)
  const LOW = { pt: 1, submarine: 1 }, BIG = { carrier: 1, battleship: 1, cruiser: 1 };
  const tyOf = c => (WW.intel.typeOf ? WW.intel.typeOf(c) : c.unit.type);
  function bigIn(L, from, lim) {
    for (const c of L) { const o = c.unit; if (o && o.alive && !o.submerged && !o.sinking && !o.isBase && BIG[tyOf(c)] && !(lim && WW.dist(from.x, from.z, c.x, c.z) > lim)) return true; }
    return false;
  }
  // a big enemy ship on side from.nation's plot (any contact up to the plot's TTL) within lim of from
  function bigKnownIn(from, lim) {
    for (const c of WW.intel.enemyShips(from.nation, { fresh: WW.intel.T.SHIP_TTL })) { const o = c.unit; if (o && o.alive && !o.submerged && !o.sinking && !o.isBase && BIG[tyOf(c)] && WW.dist(from.x, from.z, c.x, c.z) <= lim) return true; }
    return false;
  }
  // No bomber is ever sent at a PT boat (as the side believes the contact's type; the pilot who finds a PT there instead
  // looks again, aircraft.js validTarget): her ~1 m draught let an aerial torpedo run under, level bombers never went
  // for one and dive-bombing a 40 kn boat that turns inside her length was rare and wasteful. Only fighters (and a dive
  // bomber's strafing pass after its dive) went for the boats, with their guns (air_strafe.js, air_gunners.js).
  const NO_BOMB = { pt: 1 };
  const bombsFor = u => !!u && !NO_BOMB[u.type];   // may a bomber attack ship u (as seen)
  function pickTarget(from, opts) {
    if (!WW.intel) return null;
    const nation = from.nation, now = WW.time.now, near = opts && opts.near, gun = from.kind === 'fighter';
    // a deck load passes over the screen only while the big ship the commander believes afloat is known within its reach
    // (any contact, not only one in sight): one out of reach leaves the screen and the cruisers in reach as the secondary
    // target (1942 doctrine), not a flight home with the bombs
    let noSmall = near && (opts.noSmall || (opts.flight > SMALL_FLIGHT && WW.fleetCmd && WW.fleetCmd.bigFoe && WW.fleetCmd.bigFoe(nation) && bigKnownIn(from, near)));
    if (!near && from.stats && WW.fleetCmd && WW.fleetCmd.strikeOrder) {
      const o = WW.fleetCmd.strikeOrder(from);
      if (o && o.target && o.target.alive && !o.target.submerged) return o.target;
      if (WW.fleetCmd.side && WW.fleetCmd.side(nation)) return null;   // the commander has spoken: no order, no strike
    }
    const cs = WW.intel.enemyShips(nation, { fresh: near ? WW.intel.T.FRESH + 2 : 45 }), L = [];
    for (const c of cs) L.push(c);   // shared scratch array: copy before aaAround asks intel again
    const lim = near || (opts && opts.reach), big = opts && opts.big && bigIn(L, from, lim);
    // any flight, a division or a lone bomber on its way home too: a destroyer or PT boat only when no carrier,
    // battleship or cruiser is in sight within reach (the big ship behind the screen is the target)
    if (near && !noSmall && !gun && !(opts && opts.track) && bigIn(L, from, lim)) noSmall = true;   // (opts.track: homebound, air_ops homeward)
    const tr = opts && opts.track, hx = tr ? tr.x - from.x : 0, hz = tr ? tr.z - from.z : 0, hL = Math.hypot(hx, hz) || 1;
    let best = null, bs = -1e9;
    for (const c of L) {
      const o = c.unit;
      if (!o || !o.alive || o.submerged || o.sinking) continue;
      const d = WW.dist(from.x, from.z, c.x, c.z);
      if (lim && d > lim) continue;
      if (opts && opts.big && (LOW[tyOf(c)] || (big && tyOf(c) === 'destroyer'))) continue;
      if (!gun && (NO_BOMB[tyOf(c)] || (from.kind && NO_BOMB[o.type] && WW.intel.visible(nation, o, 3)))) continue;   // a plane on the scene: what it sees
      if (noSmall && SMALL[WW.intel.typeOf ? WW.intel.typeOf(c) : o.type]) continue;
      if (near && opts.flight > SMALL_FLIGHT && o.type === 'submarine') continue;
      if (near && opts.noBase && o.isBase) continue;
      let off = 0;
      if (tr) {   // homebound: off its track to the carrier (behind it: the way back to it)
        const al = ((c.x - from.x) * hx + (c.z - from.z) * hz) / hL;
        off = al < 0 ? d : Math.abs(((c.x - from.x) * hz - (c.z - from.z) * hx) / hL);
        if (off > TRACK_W) continue;
      }
      const crip = 1 - (WW.fleetCmd && WW.fleetCmd.seenHp ? WW.fleetCmd.seenHp(nation, o) : o.hp / o.maxHp);   // as last seen (F5)
      const s = (VALUE[WW.intel.typeOf ? WW.intel.typeOf(c) : o.type] || 0) * (tr ? TRACK_V : 1) + crip * (near ? 260 : 120) - (now - c.seenAt) * 2 - (tr ? off * 3 + d * 0.5 : d * (near ? 1.5 : 1)) - aaAround(nation, c.x, c.z, o) * 3;
      if (s > bs) { bs = s; best = o; }
    }
    return best;
  }

  // ---------- air boss ----------
  function cvKnown(nation, age = 90) {
    return WW.intel.enemyShips(nation, { fresh: age }).some(c =>
      c.unit.alive && !c.unit.sinking && !c.unit.isBase && WW.intel.typeOf(c) === 'carrier');
  }
  // Nearby decks share the response to a raid. Count their standing patrols
  // before calling up extra elements, keeping some fighters for the strike.
  const CAP_DUSK = 120, CAP_DARK = 45, SUPPORT_R = 240;
  function capWanted(cv) {
    const elem = cv.nation === 'IJN' ? 3 : 2, fighters = cv.wingF || cv.hangar?.fighter || 0;
    const base = elem * Math.max(1, Math.round(fighters / 9));
    const raid = picture(cv).armed;
    const nearby = cv.isBase ? [] : WW.fleetCmd.side(cv.nation).groups.carrier.active;
    let decks = 1;
    for (const q of nearby) if (q !== cv && q.alive && !q.deckOut &&
        WW.dist2(q.x, q.z, cv.x, cv.z) < SUPPORT_R * SUPPORT_R) decks++;
    if (raid) {
      const need = elem * Math.ceil(raid / (elem * decks));
      return fighters < 14 ? 4 : WW.clamp(need, base + elem, base * 3);
    }
    const light = WW.dayNight.lightLeft();
    if (light < CAP_DARK) return 0;
    if (light < CAP_DUSK || (!cv.isBase && WW.staff.airSpent(cv.nation))) return elem;
    return decks === 1 && fighters >= 14 && cvKnown(cv.nation) ? base + elem : base;
  }
  function capState(cv) {
    let on = 0, low = 0, coming = 0;
    for (const p of WW.world.planes) {
      if (!p.alive || p.carrier !== cv || p.kind !== 'fighter' || p.target || p.search) continue;
      if (p.state === 'takeoff') coming++;
      else if (up(p)) { if (p.fuel > RELIEF) on++; else low++; }
    }
    return { on, low, coming };
  }
  // ---------- fighter director: CAP pick, leash, stations (air_cap.js) ----------
  // CAP priority: a torpedo bomber on its run (or heading at a ship of ours) > a dive bomber in the wheel / dive >
  // other armed bombers > fighters > the rest; nearer is better. Only targets inside the leash of the carrier, and
  // (with air_cap.js) only at visual range of this fighter: the vector out to a raid is flown without a foe.
  const leashOf = pl => (WW.cap ? WW.cap.doc(pl.nation, pl.carrier && pl.carrier.isBase) : { leash: LEASH, leash2: LEASH2 });   // (the island base: longer, air_cap.js)
  // an enemy fighter riding with an armed raid (escort or sweep), or already on one of ours
  function escorting(u, nation) {
    if (u.kind !== 'fighter') return false;
    if (u.foe && u.foe.nation === nation) return true;
    for (const q of WW.world.planes) if (q.alive && q.nation === u.nation && armed(q) && WW.dist2(q.x, q.z, u.x, u.z) < 8100) return true;
    return false;
  }
  // how many other fighters of ours are already on u (the director spreads the CAP over the raid)
  function claimed(u, pl) { let n = 0; for (const q of WW.world.planes) if (q !== pl && q.foe === u && q.alive && q.nation === pl.nation && q !== pl.leader && q.leader !== pl) n++; return n; }
  function capPick(pl) {
    const c = pl.carrier, Lh = leashOf(pl), bd = WW.cap ? WW.cap.band(pl) : null;
    if (!WW.intel) return null;
    let best = null, bs = -1e9;
    for (const ct of WW.intel.enemyPlanes(pl.nation)) {
      const u = ct.unit;
      if (!u || !u.alive) continue;
      if (WW.cap && !WW.cap.inReach(pl, u)) continue;
      const dc = WW.dist(c.x, c.z, u.x, u.z), arm = armed(u);
      const snoop = WW.cap ? WW.cap.snooper(u) : u.kind === 'flyingboat', cov = WW.airCover ? WW.airCover.onShip(pl, u) : null;   // on one of our ships (air_cover.js)
      // a bomber climbing out of its field / off its deck (air_flight.js), when no raid is on the carrier's picture
      const clb = WW.airFlight && WW.airFlight.climbing(u) && !picture(c).armed;
      if (!cov && !(clb && dc <= Lh.leash2) && dc > (arm && inbound(u, c) || snoop || escorting(u, pl.nation) ? Lh.leash2 : Lh.leash) || !leashed(pl, u)) continue;
      if (snoop && picture(c).armed) continue;   // bombers first: the snooper waits
      let pr;
      if (arm && u.kind === 'torpedo' && (u.phase === 'run' || u.sk === 'anvil' || (u.target && u.target.nation === pl.nation && u.state === 'attack'))) pr = 400;
      else if (arm && u.kind === 'dive' && (u.phase || u.state === 'attack')) pr = 320;
      else if (arm) pr = 220;
      else if (snoop) pr = 200;   // a snooper shadowing the fleet (flying boat, scout, search plane): shoot it down before it reports
      else if (u.kind === 'fighter') pr = u.foe && u.foe.nation === pl.nation ? 140 : 100;
      else pr = u.hp < u.maxHp * 0.5 ? 160 : 40;   // a damaged bomber going home: finish it
      if (cov) pr = Math.max(pr, arm ? 300 : 240);   // on its run at one of our ships (a fighter strafing a PT): now, after a dive on the carrier
      if (arm && bd) pr += u.kind === (bd === 'high' ? 'dive' : 'torpedo') ? 140 : -150;   // USN height bands: each band its own raiders
      if (clb) pr = Math.max(pr, 230);   // slow, low and still forming up (after a run on the fleet, before the fighters)
      const s = pr - WW.dist(pl.x, pl.z, u.x, u.z) * 0.8 - dc * 0.4 - claimed(u, pl) * 70;   // spread out: one section per raider
      if (s > bs) { bs = s; best = u; }
    }
    return best;
  }
  // Keep the foe? A CAP fighter beyond its doctrine leash lets go, unless the foe is an armed bomber still closing on
  // the fleet, a fighter riding with the raid, an enemy fighter on its own tail (air_dogfight's defence), a snooper,
  // or a damaged bomber to finish.
  function leashed(pl, f) {
    const c = pl.carrier, d = WW.dist(pl.x, pl.z, c.x, c.z), Lh = leashOf(pl);
    if (d <= Lh.leash) return true;
    if (f.kind === 'fighter' && f.foe === pl) return true;
    if (WW.cap ? WW.cap.snooper(f) : f.kind === 'flyingboat') return d <= Lh.leash2;   // a shadower: the long leash, as for an inbound raid
    if (f.kind !== 'fighter' && f.hp < f.maxHp * 0.5 && d <= Lh.leash2 * 0.75) return true;   // finish a damaged bomber turning for home
    if (WW.airCover && WW.airCover.onShip(pl, f)) return d <= WW.airCover.reach(pl) + 60;   // covering a ship of ours under attack
    if (d > Lh.leash2) return false;
    if (pl.df && pl.df.foe === f && pl.df.lock > 0) return true;   // a committed attack runs its passes (a raider that jettisoned is still shot at)
    return armed(f) || escorting(f, pl.nation);   // an armed bomber will attack something of ours: chase it to the long leash
  }
  function fighter(pl, dt) {
    const c = pl.carrier;
    pl.scanT -= dt; pl.burstT -= dt;
    if (pl.foe && !pl.foe.alive) pl.foe = null;
    if (pl.recall && pl.target && WW.dist(pl.x, pl.z, c.x, c.z) < LEASH) { pl.target = null; pl.wave = null; pl.sk = null; pl.recall = false; }
    const esc = !!pl.target;
    if (pl.scanT <= 0) {
      pl.scanT = 0.4;
      let best = esc ? (WW.cag ? WW.cag.escortPick(pl) : near(pl, 90)) : capPick(pl);
      // nothing better: a bomber climbing out in reach (air_flight.js), for the CAP inside its long leash, for an escort
      // not on its way to the target (its own bombers' threats come first, above)
      if (!best && WW.airFlight && WW.airFlight.opp) {
        const w = pl.wave, onWay = esc && w && w.go && !w.done && w.dT > 220, u = onWay ? null : WW.airFlight.opp(pl);
        if (u && (esc || (WW.dist(u.x, u.z, c.x, c.z) <= leashOf(pl).leash2 && !picture(c).armed))) best = u;
      }
      const f0 = pl.foe;
      pl.foe = WW.dogfight ? WW.dogfight.pick(pl, best) : best;
      if (pl.foe && pl.foe !== f0 && WW.airFlight && WW.airFlight.climbing(pl.foe) && WW.emit) WW.emit('airOrder', { carrier: c, order: 'jumpClimb', plane: pl, target: pl.foe });
    }
    if (pl.foe && !esc && !leashed(pl, pl.foe)) { pl.foe = null; ST.leashDrops++; }
    if (pl.foe && esc && pl.recall) pl.foe = pl.foe.foe === pl ? pl.foe : null;   // recalled: only self-defence on the way
    if (WW.cap && WW.cap.joinDone(pl)) { pl.joined = null; pl.foe = null; pl.state = 'return'; return; }   // joined in from the stack: the raid is gone (or the tanks are dry), back to the stack
    const f = pl.foe;
    if (f) { pl.state = 'attack'; pl.vec = null; WW.dogfight.fight(pl, f, dt); return; }
    pl.state = 'transit';
    if (pl.recall) { pl.fly(c.x, c.z, 34, dt, pl.pt.speed * 1.05); return; }
    if (esc) {
      const t = pl.validTarget();
      if (WW.cag && WW.cag.escort(pl, t, dt)) return;
      if (WW.strike && t && WW.strike.escort(pl, dt)) return;
      if (pl.t > 1) { pl.state = 'return'; return; }
    }
    // relieved: low on fuel and a fresh fighter is on station
    if (!pl.joined && (pl.fuel < 20 || (pl.fuel < RELIEF * 0.6 && capState(c).on >= 2))) { pl.state = 'return'; return; }
    if (WW.squadrons && WW.squadrons.follow(pl, dt)) return;      // wingman: hold the slot on the section leader
    if (WW.cap && WW.cap.patrol(pl, dt)) return;                 // doctrine CAP: stations, vectors (air_cap.js)
    const A = picture(c);
    let cx = c.x, cz = c.z;
    if (A.near) { const b = Math.atan2(A.raidZ - c.z, A.raidX - c.x); cx += Math.cos(b) * 15; cz += Math.sin(b) * 15; } // vectored toward the raid
    const a = Math.atan2(pl.z - cz, pl.x - cx) + 0.5;
    pl.fly(cx + Math.cos(a) * CAP_R, cz + Math.sin(a) * CAP_R, A.near ? 38 : 28, dt, pl.pt.speed * (A.near ? 1 : 0.85));
  }
  function near(pl, R) {
    let best = null, bd = R;
    if (!WW.intel) return null;
    for (const c of WW.intel.enemyPlanes(pl.nation)) { const u = c.unit; if (!u.alive) continue; const d = WW.dist(pl.x, pl.z, u.x, u.z); if (d < bd) { bd = d; best = u; } }
    return best;
  }

  // ---------- bombers: jettison and go home ----------
  // Every step for an armed dive / torpedo bomber in transit or attack (aircraft.js update). Deterministic: < 35% hp,
  // or a fighter on its tail for 3 s while below 55% hp with no friendly fighter within 45 (a torpedo plane in its anvil
  // set-up, committed: < 20%, or chased below 35%).
  function bomber(pl, dt) {
    if (!pl.ordnance || pl.phase || (pl.state !== 'transit' && pl.state !== 'attack')) return;
    const s = pl.df, hpf = pl.hp / pl.maxHp, set = pl.kind === 'torpedo' && pl.sk === 'anvil';
    pl.chasedT = s && s.from && s.from.alive ? (pl.chasedT || 0) + dt : 0;
    let go = hpf < (set ? 0.2 : 0.35);
    if (!go && pl.chasedT > 3 && hpf < (set ? 0.35 : 0.55) && !(pl.opp && pl.opp !== 'home')) {   // (one gone for a target of opportunity has committed to it)
      go = true;
      for (const q of WW.world.planes) if (q.alive && q.kind === 'fighter' && q.nation === pl.nation && WW.dist(q.x, q.z, pl.x, pl.z) < 45) { go = false; break; }
      if (go && WW.cag && WW.cag.oppJettison && WW.cag.oppJettison(pl)) return;   // a near ship in sight rather than the sea (air_cag.js)
    }
    if (!go) return;
    pl.dropped(); if (WW.fx) WW.fx.splash(pl.x, pl.z, 0.8);
    pl.state = 'return'; pl.foe = null; pl.sk = null; ST.jettisons++;
    if (WW.emit) WW.emit('airOrder', { carrier: pl.carrier, order: 'jettison', plane: pl, squadron: pl.squadron || null });
  }

  // ---------- targets of opportunity on the way home ----------
  // A bomber flying home with its bomb or torpedo still aboard (its strike found nothing, a cloud or a wave-off) attacks
  // an enemy ship it passes, once a sortie: one in sight within OPP_R, with the fuel for the attack and the way home.
  // It takes a ship close to its track home (opts.track: within TRACK_W of the line to the carrier, scored by how far
  // off it lies), not a big ship further off: a destroyer on the way beats a carrier off to the side.
  const OPP_R = 100, OPP_FUEL = 30;
  function homeward(pl) {
    if (!pl.ordnance || pl.oppDone || pl.search || pl.crippled || pl.phase || pl.hp < pl.maxHp * 0.5 || (pl.kind !== 'dive' && pl.kind !== 'torpedo')) return false;
    const c = pl.carrier; if (!c || c.isBase || !WW.intel) return false;
    const t = pickTarget(pl, { near: OPP_R, flight: 1, track: c }); if (!t || !WW.intel.visible(pl.nation, t, 3)) return false;
    if (SMALL[t.type] && WW.fleetCmd && WW.fleetCmd.bigFoe && WW.fleetCmd.bigFoe(pl.nation)) {   // a small flight at most on a destroyer (F4)
      let k = 0; for (const q of WW.world.planes) if (q.alive && q.nation === pl.nation && q.target === t && q.ordnance && q.kind !== 'fighter') k++;
      if (k >= 3) return false;
    }
    if (pl.fuel < WW.dist(pl.x, pl.z, t.x, t.z) / pl.pt.speed + WW.dist(t.x, t.z, c.x, c.z) / pl.pt.speed + OPP_FUEL) return false;
    pl.oppDone = true; pl.opp = 'home'; pl.target = t; pl.wave = null; pl.sk = null; pl.state = 'transit'; ST.homeAttacks++;
    if (WW.emit) WW.emit('airOrder', { carrier: c, order: 'attack', plane: pl, leader: pl, squadron: pl.squadron || null, target: t });
    return true;
  }
  if (WW.Plane) {
    const gh = WW.Plane.prototype.goHome;
    WW.Plane.prototype.goHome = function (dt) {
      if (this.ordnance && this.kind !== 'fighter' && !this.oppDone && dt > 0 && (this.oppChk = (this.oppChk || 0) - dt) <= 0) { this.oppChk = 1; if (homeward(this)) return; }
      return gh.apply(this, arguments);
    };
  }

  // scouts: search sectors, shadowing and the way home live in air_search.js (WW.search)

  function reset() { for (const k in ST) ST[k] = 0; }
  WW.on('roundStart', reset);
  WW.airOps = { CAP_R, LEASH, LEASH2, RAID_R, RELIEF, stats: ST, fighter, bomber, pickTarget, bombsFor, cvKnown, capWanted, capState, picture, underAttack, armed }; // + plan, reserve, pursuit, beaten (air_boss.js)
})();
