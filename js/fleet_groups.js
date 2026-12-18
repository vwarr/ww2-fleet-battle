// fleet_groups.js - WW.fleetGroups: the commander's tables (fleet_cmd.js uses them). Doctrine per nation
// (rolled per round with WW.rand), group assignment (each ship gets a group and role), and formation station
// points relative to the group's guide and the side's axis of advance. Pure functions over the blackboard.
window.WW = window.WW || {};
(function () {
  'use strict';
  // Doctrine: USN carrier-centric gunnery at long range; IJN torpedo-aggressive, closes in (night-fighting style).
  //   aggression   0..1  how readily the side engages and presses (approach speed, press threshold)
  //   rangeFrac    BB/CA preferred gun range as a fraction of main battery range
  //   torpedo      0..1  torpedo emphasis: launch distance (x torpedo range) and the flotilla's size
  //   carrier      0..1  carrier emphasis: strike tempo
  //   night        0..1  night-fighting style: how much closer the side fights when it presses, and after dark
  //                       (night_ops.js: closer range, longer torpedo reach, readier to press)
  //   nightEye     0..1  visual range in full dark, x the day range (lookouts, night optics; night_ops.js visK)
  //   radar        0..1  surface search radar on BB / CA / DD (> 0.5: fitted; night_ops.js radarR)
  //   searchlight  0..1  share of the side's BB / CA / DD that use searchlights at night (night_ops.js)
  //   cvStandoff   carrier station distance behind the main body
  //   screenAhead  ASW screen distance ahead of the main body
  //   flotilla     destroyers in the torpedo flotilla (the rest screen / escort)
  //   pressRatio   known strength ratio needed to press late in the round; withdrawRatio: below it, withdraw
  //   risk         per-type risk tolerance 0..1 for WW.threat.bestHeading (carrier 0: never into danger)
  //   damageControl  divides torpedo flooding, engine-room repair time and the chance an engine-room hit is for good
  //                (ship_speed.js); puts fires out sooner, spreads them less, and above 1.15 pumps flooding out and
  //                patches minor damage (ship_fires.js); USN 1.5: its damage-control training was the better of the two
  //   avgas        chance factor that a bomb on a loaded flight deck sets off the fuel and ordnance (ship_fires.js);
  //                USN 0.8: fuel lines drained and CO2-purged under attack, ordnance struck below
  //   escortCharge how readily the carrier's destroyers charge an enemy gun ship closing on it (ai_charge.js); USN 1
  //                (Samar), IJN 0.6
  //   rescue       (flag) destroyers pick up survivors of sunk ships and ditched aircrew, escort cripples home once
  //                broken, and the fleet leaves only with its survivors aboard (endgame.js, ai_endgame.js)
  //   reportErr    air sighting reports (intel.js): position error per unit of the observer's range; misId: chance
  //                to report the wrong type (cruiser -> carrier...). IJN 0.07 / 0.12: its observers were the better
  //                trained early in the war; USN 0.09 / 0.18 (the Midway PBY and SBD reports)
  //   patrol*      long-range flying boats (air_patrol.js): standoff from the shadowed ship, time on station (s),
  //                mean s between patrols after the first, bombs carried (IJN 2: a Mavis may bomb a lone ship; it
  //                shadows closer and longer)
  //   scuttle      (flag) once broken, every ship runs home at its best speed; a slowed cripple about to be caught
  //                may be scuttled
  //   jointStrike  the first deck loads of all the side's carriers form up together into one strike (Kido Butai)
  //   followUp     later strikes: 'deckload' (each carrier's load goes once it is all up, no form-up orbit) or
  //                'squadron' (each squadron goes as soon as it is up: USN 1942, Midway-style, less coordinated)
  //   reserveFrac  share of the strike aircraft held back, armed for ships, until enemy carriers are found (Nagumo)
  //   pursuitReserve share of the bombers a carrier keeps back from its follow-up strikes once the enemy battle line
  //                has been seen, for the strike on the beaten fleet (air_ops.js; Hiryu's second strike, the 4 June
  //                afternoon strike on Hiryu, Mikuma on 6 June): released when the enemy breaks or is about to
  //   ringR        AA ring radius of each carrier's escorts, on the threat axis (fleet_formation.js); 0: the old loose
  //                ring (~80). USN 55 (~2 L): the 1942 circular screen, the AA umbrella over the carrier, far enough out that
  //                each ship has sea room to manoeuvre on its own under an air attack (was 35: the ring bunched up)
  //   cvSpread     the second (third) carrier's station across the axis from the first: USN 150 (~6 L: a task force
  //                per carrier, each with its own ring, as TF 16 / TF 17), IJN 90 (a carrier division in one box)
  //   ringDD       destroyers per carrier in its ring (at least one); ringBB (flag): a side with two or more
  //                battleships gives one to the carrier's ring (USN: North Carolina with Enterprise, Eastern Solomons)
  //   vanguard     search / approach / engage: the carriers hold this x map width behind the main body, the surface force
  //                running ahead as pickets and bait (IJN 0.33: Kido Butai's vanguard at Santa Cruz); 0: cvStandoff
  //   zigzag       zigzag plan scale under sub threat (fleet_formation.js; both navies zigzagged)
  //   subLine      (flag) submarines form a patrol line across the enemy's predicted approach (IJN; USN subs
  //                patrol the flank)
  //   subCV        sub ambush weight of a carrier contact (IJN 2.2: carriers above all); subNear: the time scale (s) of
  //                the reach discount (USN 25: the nearest worthwhile target); subShadow (flag, IJN): shadow what it
  //                cannot get ahead of; lifeguard (flag, USN): surfaced boats pick up survivors and aircrew (ai_sub_roles.js)
  //   aaAmmo       AA ammunition factor (ship_supply.js; USN 1.25: deeper ready-use allowances); ddFuel: destroyer fuel
  //                factor (USN 1.1: longer legs); torpReloads: reload sets for destroyer / cruiser tubes (IJN 1, USN 0)
  //   lookouts     the ship lookouts' skill against torpedo wakes and drops (intel.js scanTorps: x the sighting rate); not
  //                rolled. IJN 1.15: picked, drilled lookouts with big binoculars, the best in 1942 (with nightEye 0.5 at
  //                night); USN 1: radar did the search, and radar does not see a torpedo
  // Torpedo performance per nation (range, speed, dud rate, wake sighting) is a stat table: core.js WW.TORPEDO_NATION.
  //   air          air style (an object, not rolled; air_cap.js, air_attack.js): cap 'picket' (USN: radar-vectored pickets
  //                out on the threat bearing, high and low bands) | 'overhead' (IJN: Zeros over the fleet, reacting to
  //                lookouts); press0 / pressT: how hard the strike presses its attack (1 = veterans: low release, close
  //                drop), rising from press0 to 1 over pressT s and with the first strike flown; x the admiral's aggression;
  //                sweep: the second escort element flies ahead of the strike to take on the CAP
  //   (jointStrike, followUp, reserveFrac, pursuitReserve, patrolBombs, lookouts and air are not rolled: they are doctrine, not tuning)
  var BASE = {
    USN: { aggression: 0.5, rangeFrac: 0.84, torpedo: 0.35, carrier: 0.8, night: 0.2, nightEye: 0.3, radar: 1, searchlight: 0.15, cvStandoff: 230, screenAhead: 70, flotilla: 1,
      pressRatio: 1.2, withdrawRatio: 0.45, damageControl: 1.5, avgas: 0.8, escortCharge: 1, rescue: true, scuttle: false, reportErr: 0.09, misId: 0.18, lookouts: 1,
      jointStrike: false, followUp: 'squadron', reserveFrac: 0.2, pursuitReserve: 0.4,
      ringR: 55, cvSpread: 150, ringDD: 2, ringBB: true, vanguard: 0, zigzag: 1, subLine: false, subCV: 1, subNear: 25, subShadow: false, lifeguard: true,
      aaAmmo: 1.25, ddFuel: 1.1, torpReloads: 0,
      patrolStandoff: 122, patrolShadowT: 60, patrolEvery: 215, patrolBombs: 0,
      air: { cap: 'picket', press0: 0.35, pressT: 160, sweep: true },
      risk: { carrier: 0, battleship: 0.55, cruiser: 0.45, destroyer: 0.45, submarine: 0.35, pt: 0.2 } },
    IJN: { aggression: 0.65, rangeFrac: 0.78, torpedo: 0.8, carrier: 0.55, night: 0.8, nightEye: 0.5, radar: 0, searchlight: 0.8, cvStandoff: 200, screenAhead: 60, flotilla: 2,
      pressRatio: 1.1, withdrawRatio: 0.4, damageControl: 1, avgas: 1, escortCharge: 0.6, rescue: false, scuttle: true, reportErr: 0.07, misId: 0.12, lookouts: 1.15,
      jointStrike: true, followUp: 'deckload', reserveFrac: 0.4, pursuitReserve: 0.4,
      ringR: 0, cvSpread: 90, ringDD: 1, ringBB: false, vanguard: 0.33, zigzag: 1, subLine: true, subCV: 2.2, subNear: 40, subShadow: true, lifeguard: false,
      aaAmmo: 1, ddFuel: 1, torpReloads: 1,
      patrolStandoff: 104, patrolShadowT: 90, patrolEvery: 215, patrolBombs: 2,
      air: { cap: 'overhead', press0: 1, pressT: 0, sweep: true },
      risk: { carrier: 0, battleship: 0.5, cruiser: 0.55, destroyer: 0.6, submarine: 0.4, pt: 0.3 } },
    // Normandy (scenario.js): the German side. Its fleet is a few S-boats (the 5th / 9th S-boat flotillas out of
    // Cherbourg and Le Havre: hit-and-run torpedo raids at night, no radar to speak of, no carriers); the coast
    // defences are not ships (coast_defence.js) and have their own doctrine
    GER: { aggression: 0.55, rangeFrac: 0.8, torpedo: 0.85, carrier: 0, night: 0.75, nightEye: 0.4, radar: 0.2, searchlight: 0.4, cvStandoff: 200, screenAhead: 60, flotilla: 2,
      pressRatio: 1.15, withdrawRatio: 0.5, damageControl: 1.1, avgas: 1, escortCharge: 0.5, rescue: false, scuttle: true, reportErr: 0.08, misId: 0.15, lookouts: 1,
      jointStrike: false, followUp: 'squadron', reserveFrac: 0.2, pursuitReserve: 0.4,
      ringR: 0, cvSpread: 90, ringDD: 1, ringBB: false, vanguard: 0, zigzag: 1, subLine: false, subCV: 1, subNear: 25, subShadow: false, lifeguard: false,
      aaAmmo: 1, ddFuel: 1, torpReloads: 1,
      patrolStandoff: 110, patrolShadowT: 70, patrolEvery: 215, patrolBombs: 0,
      air: { cap: 'overhead', press0: 0.6, pressT: 120, sweep: false },
      risk: { carrier: 0, battleship: 0.5, cruiser: 0.5, destroyer: 0.5, submarine: 0.4, pt: 0.35 } }
  };
  var FIXED = { cvSpread: 1, jointStrike: 1, followUp: 1, reserveFrac: 1, pursuitReserve: 1, patrolBombs: 1, ringDD: 1, torpReloads: 1, air: 1, lookouts: 1 }; // doctrine fields that are not rolled
  var JITTER = 0.1; // +-10% per round on every numeric parameter (risk.carrier stays 0)
  function rollDoctrine(nation) {
    var b = BASE[nation] || BASE.USN, d = { nation: nation, risk: {} }, k, j = function () { return 1 + JITTER * (WW.rand() * 2 - 1); };
    for (k in b) if (typeof b[k] === 'number' && !FIXED[k]) d[k] = b[k] * j();
    for (k in FIXED) d[k] = b[k];
    for (k in b.risk) d.risk[k] = WW.clamp(b.risk[k] * j(), 0, 1);
    d.rangeFrac = WW.clamp(d.rangeFrac, 0.7, 0.92); d.flotilla = b.flotilla; d.risk.carrier = 0; d.rescue = !!b.rescue; d.scuttle = !!b.scuttle;
    d.ringBB = !!b.ringBB; d.subLine = !!b.subLine; d.subShadow = !!b.subShadow; d.lifeguard = !!b.lifeguard;
    d.pressRatio = Math.max(1.02, d.pressRatio); // only a stronger side presses
    d.aggression = WW.clamp(d.aggression, 0, 1); d.torpedo = WW.clamp(d.torpedo, 0, 1); d.carrier = WW.clamp(d.carrier, 0, 1); d.night = WW.clamp(d.night, 0, 1); d.searchlight = WW.clamp(d.searchlight, 0, 1); d.nightEye = WW.clamp(d.nightEye, 0.1, 1);
    for (k in DSET) if (k.split('.')[0] === nation) d[k.split('.')[1]] = DSET[k];
    return d;
  }
  // Test hook (balance A/B runs, Q=dset=USN.rangeFrac:0.9,IJN.torpReloads:0): a doctrine field set after the roll
  var DSET = {}, mq = typeof location !== 'undefined' && /[?&]dset=([^&]*)/.exec(location.search);
  if (mq) decodeURIComponent(mq[1]).split(',').forEach(function (kv) { var p = kv.split(':'); if (p.length === 2) DSET[p[0]] = +p[1]; });

  var CV_LO = 0.2, CV_HI = 0.33; // carrier station band, share of the width in from its own edge
  var CV_SAFE = 0.06;            // cvSafe slides the station home no closer than this to the own edge (was 0.06: a carrier parked
                                 // on its edge was off the map within seconds of a break, out of any pursuit's reach)
  var CRIP = 0.35; // below this hp share a ship withdraws (ships_ai.js reads WW.fleetGroups.CRIP too)
  // Groups: main (battle line), carrier (CV + escorts), screen (ASW, ahead of main), flotilla (torpedo DDs),
  // pt (ambush), sub (patrol), withdraw (surface ships that have left the line).
  function assign(B, ships) {
    const G = B.groups, byType = { carrier: [], battleship: [], cruiser: [], destroyer: [], pt: [], submarine: [] };
    for (const group of Object.values(G)) group.members.length = 0;
    function put(ship, group, role) {
      const members = G[group].members;
      const o = B.orders.get(ship.id) || { ship, sx: ship.x, sz: ship.z };
      o.group = group;
      o.role = role;
      o.slot = members.length;
      o.t = B.t;
      members.push(ship);
      B.orders.set(ship.id, o);
    }
    // A ship on its way home cannot fill a station. Count the available escorts before
    // making the split so the next fit ship takes over on this tick.
    for (const ship of ships) {
      if (!ship.alive || ship.sinking || ship.nation !== B.nation) continue;
      const type = ship.type;
      if (type !== 'submarine' && (ship.hp < CRIP * ship.maxHp || WW.supply && WW.supply.spent(ship) || wrecked(ship))) {
        put(ship, type === 'carrier' ? 'carrier' : type === 'pt' ? 'pt' : 'withdraw', 'withdraw');
      } else byType[type].push(ship);
    }
    const { carrier: cvs, battleship: bbs, cruiser: cas, destroyer: dds } = byType;
    // Keep the deck lists separate from the escorts in the same group.
    G.carrier.active = cvs;
    const decks = G.carrier.decks = cvs.concat(G.carrier.members); // working decks first, then the ones headed home
    cvs.forEach(q => put(q, 'carrier', 'carrier'));
    const rc = WW.formation.ringCounts(B, decks.length, bbs.length, cas.length, dds.length);
    function line(q, escort) { if (escort) put(q, 'carrier', 'escort'); else put(q, 'main', 'line'); }
    bbs.forEach((q, i) => line(q, i < rc.bb));
    cas.forEach((q, i) => line(q, i < rc.ca));
    dds.forEach((q, i) => {
      if (i < rc.dd) put(q, 'carrier', 'escort');
      else if (!G.screen.members.length || G.flotilla.members.length >= B.doctrine.flotilla) put(q, 'screen', 'asw');
      else put(q, 'flotilla', 'torpedo');
    });
    byType.pt.forEach(q => put(q, 'pt', 'ambush'));
    byType.submarine.forEach(q => put(q, 'sub', 'patrol'));
    B.orders.forEach((o, id) => { if (!o.ship.alive || o.ship.sinking) B.orders.delete(id); });
    WW.formation.tagRing(B);
    // Search sectors need this tick's centre before choosing a destination.
    // Advance the moving guide only after we have that destination.
    const lead = [G.main.members, G.screen.members, G.flotilla.members, cvs, G.pt.members,
      G.sub.members, decks, G.withdraw.members].find(list => list.length);
    if (!lead) return;
    const mg = centroid(lead, G.main.guide);
    B.axis.x = mg.x;
    B.axis.z = mg.z;
    for (const g of Object.values(G)) if (g !== G.main && !centroid(g.members, g.guide)) Object.assign(g.guide, mg);
  }
  function wrecked(s) { return !!(WW.shipDeck && WW.shipDeck.wrecked(s)); }

  function centroid(list, out) {
    var x = 0, z = 0, n = 0;
    for (var i = 0; i < list.length; i++) if (list[i].alive) { x += list[i].x; z += list[i].z; n++; }
    if (!n) return null;
    out.x = x / n; out.z = z / n; return out;
  }
  // Station points. Offsets are (forward f, lateral l) along the axis of advance B.axis.h from the guide.
  var LINE = [0, -45, 45, -90, 90, -135, 135];                              // screen lateral slots
  var COL_L = 3;                                                            // battle line: column interval in L (~750 m, 1942 practice 500-1000 yd)
  // Carrier station safety: no closer than 1.9 x gun range + 20 to any known enemy gun ship (contacts up to 60 s
  // old): the station slides straight away from it (then back into the band x0..x1 and 80 off the north / south
  // edges). Keeps a pressing or advancing side from leading its carrier toward the enemy's guns.
  function cvSafe(B, p, x0, x1, k) {
    if (!WW.intel) return;
    var cs = WW.intel.enemyShips(B.nation), now = WW.time.now, H = WW.cfg.MAP_H;
    for (var pass = 0; pass < 2; pass++) for (var i = 0; i < cs.length; i++) {
      var c = cs[i], u = c.unit;
      const type = WW.intel.typeOf(c);
      if (!u || !u.alive || u.submerged || type === 'carrier' || type === 'pt' || !u.stats.guns.length || now - c.seenAt > 60) continue;
      var R = u.stats.guns[0].range * (k || 1.9) + 20, d = WW.dist(p.x, p.z, c.x, c.z);
      if (d >= R || d < 1) continue;
      p.x = WW.clamp(c.x + (p.x - c.x) / d * R, x0, x1); p.z = WW.clamp(c.z + (p.z - c.z) / d * R, 80, H - 80);
    }
  }
  function stations(B, target) {
    const G = B.groups, W = WW.cfg.MAP_W, H = WW.cfg.MAP_H;
    if (!B.orders.size) return;
    const fitMain = G.main.members, mg = G.main.guide, active = G.carrier.active;
    if (target) B.axis.h = Math.atan2(target.z - mg.z, target.x - mg.x);
    const h = B.axis.h, c = Math.cos(h), s = Math.sin(h);
    var lead = { search: 45, approach: 45, engage: 30, press: 35, pursue: 60, withdraw: -45 }[B.posture] || 0; // engage: the guide keeps closing (fleet_formation.js; the ships break off near gun range)
    if (WW.formation.vanguardBack(B, 0) > 0 && B.posture !== 'engage') lead += 35;
    const cvg = G.carrier.decks[0], west = WW.sideSpec(B.nation).home.x < 0;
    // the air-war hold (fleet_cmd.js airWar): the surface force keeps station HOLD_AHEAD in front of its carriers
    // (the IJN vanguard further out) instead of advancing, and the carriers stay at the near edge of their band
    var hold = B.airWar && active.length ? holdAnchor(B, active, c, s) : null, sg = hold || mg;
    if (hold) lead = 0;
    var at = function (gx, gz, f, l) { return { x: WW.clamp(gx + c * f - s * l, 30, W - 30), z: WW.clamp(gz + s * f + c * l, 30, H - 30) }; };
    var set = function (q, p) { var o = B.orders.get(q.id); if (o) { o.sx = p.x; o.sz = p.z; } };
    // main body: a column (line ahead) on the formation guide (fleet_formation.js), COL apart, the guide steaming for the
    // posture's aim point `lead` ahead of the group (or the hold anchor); the screen ahead of the column's head and the
    // flotilla on its flanks keep station on the same guide, so the whole formation turns together
    B.orders.forEach(function (o) { o.fg = null; });
    var fgList = fitMain.length ? fitMain : G.screen.members.concat(G.flotilla.members);
    var ba = fitMain.length && !hold ? WW.formation.battleAim(B, fitMain) : (B.battle = null); // the line deploys across the enemy's bearing
    var fg = WW.formation.guide(B, 'main', fgList, ba || at(sg.x, sg.z, lead, 0));
    var COL = COL_L * (WW.cfg.L || 26), halfLine = Math.max(0, fitMain.length - 1) * COL / 2;
    var onGuide = function (q, f, l) {
      var o = B.orders.get(q.id);
      o.fg = fg; o.ff = f; o.fl = l; set(q, WW.formation.guidePoint(o));
    };
    fitMain.forEach(function (q, i) { onGuide(q, halfLine - i * COL, 0); });
    carrierStations(B, active, !hold && fitMain.length ? mg : null, set);
    WW.formation.ringStations(B, set);
    WW.formation.zigzag(B);
    // With no battle line or carrier hold, the screen itself leads the
    // patrol. Keeping it ahead of its own centre pulls it wide in turns.
    const ahead = fitMain.length || hold ? B.doctrine.screenAhead : 0;
    G.screen.members.forEach(function (q, i) { onGuide(q, halfLine + ahead, LINE[i % LINE.length] * 1.2); });
    const flank = 30 + ahead - B.doctrine.screenAhead;
    G.flotilla.members.forEach(function (q, i) { onGuide(q, flank, (i % 2 ? -1 : 1) * (110 + 25 * (i >> 1))); });
    // PT boats: own-side flanks, never past the midline; subs: out on the flank of the enemy's approach
    G.pt.members.forEach(function (q, i) {
      var p = at(mg.x, mg.z, 60, (i % 2 ? -1 : 1) * (150 + 30 * (i >> 1)));
      p.x = west ? Math.min(p.x, W / 2 - 40) : Math.max(p.x, W / 2 + 40); set(q, p);
    });
    // subs: out on the flank of the enemy's approach; doctrine subLine (IJN): a patrol line across it, 90 apart,
    // a little over half way to the enemy's known centre (220 ahead with none known)
    var nsub = G.sub.members.length, ec = B.enemyCentre;
    var sf = B.doctrine.subLine && ec ? WW.clamp(0.55 * WW.dist(mg.x, mg.z, ec.x, ec.z), 160, 320) : 220;
    G.sub.members.forEach(function (q, i) { set(q, B.doctrine.subLine ? at(mg.x, mg.z, sf, (i - (nsub - 1) / 2) * 90) : at(mg.x, mg.z, 220, (i % 2 ? -1 : 1) * 100)); });
    // withdrawing ships: behind their own carrier (or the main body)
    B.orders.forEach(function (o) {
      if (o.role !== 'withdraw') return;
      if (o.ship.type === 'carrier') { o.sx = WW.endgame.homeX(B.nation); o.sz = o.ship.z; return; }
      var g = cvg || mg, p = at(g.x, g.z, -70, 0);
      o.sx = p.x; o.sz = p.z;
    });
  }

  // A shared operating area. While the line is holding on the carriers, it cannot
  // also guide them. Keep the original latitude through wind runs and rejoin it
  // after recovering planes. Centre the whole division before clipping at an edge.
  function carrierStations(B, cvs, line, set) {
    if (!cvs.length) return;
    const W = WW.cfg.MAP_W, H = WW.cfg.MAP_H, west = WW.sideSpec(B.nation).home.x < 0;
    const night = WW.nightPlan && WW.nightPlan.cvOpen(B) ? WW.nightPlan : null;
    const [lo, hi] = night ? night.CV_BAND : [CV_LO, CV_HI];
    const back = WW.formation.vanguardBack(B, B.doctrine.cvStandoff * (B.posture === 'search' ? 0.8 : 1));
    if (B.cvZ === undefined) {
      B.cvZ = centroid(cvs, {}).z;
      cvs.slice().sort((a, b) => a.z - b.z).forEach((q, i) => { B.orders.get(q.id).cvSlot = i; });
    }
    const x = line ? line.x - Math.cos(B.axis.h) * back : west ? W * lo : W * (1 - lo);
    const z = line ? line.z - Math.sin(B.axis.h) * back : B.cvZ;
    const spread = Math.min(B.doctrine.cvSpread, (H - 300) / Math.max(1, cvs.length - 1));
    const half = spread * (cvs.length - 1) / 2;
    const centre = WW.clamp(z, 150 + half, H - 150 - half);
    cvs.slice().sort((a, b) => B.orders.get(a.id).cvSlot - B.orders.get(b.id).cvSlot).forEach((q, i) => {
      const p = { x: west ? WW.clamp(x, W * lo, W * hi) : WW.clamp(x, W * (1 - hi), W * (1 - lo)),
        z: B.posture === 'withdraw' ? WW.clamp(q.z, 100, H - 100) : centre - half + i * spread };
      cvSafe(B, p, west ? W * CV_SAFE : W * (1 - CV_HI - 0.02), west ? W * (CV_HI + 0.02) : W * (1 - CV_SAFE), night && night.CV_OPEN_K);
      set(q, p);
    });
  }
  // Hold anchor: the carriers' centroid, HOLD_AHEAD (in carrier lengths) along the axis toward the enemy; the IJN
  // vanguard (doctrine vanguard x the old map width, ~12 L) further out as pickets and bait.
  var HOLD_AHEAD = 5; // x the carrier's hull length
  function holdAnchor(B, cv, c, s) {
    var x = 0, z = 0, L = WW.cfg.L || 26; // the carrier hull length (ship_classes.js)
    for (var i = 0; i < cv.length; i++) { x += cv[i].x; z += cv[i].z; }
    var f = Math.max(HOLD_AHEAD * L, (B.doctrine.vanguard || 0) * WW.cfg.REF_W);
    return { x: x / cv.length + c * f, z: z / cv.length + s * f };
  }

  WW.fleetGroups = { BASE: BASE, CRIP: CRIP, rollDoctrine: rollDoctrine, assign: assign, stations: stations, centroid: centroid };
})();
