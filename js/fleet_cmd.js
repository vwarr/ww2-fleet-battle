// fleet_cmd.js - WW.fleetCmd: one commander per side, ticked every TICK s of sim time (the sides staggered by
// half a tick). It reads only what its side knows (WW.intel) and writes a blackboard that ships and planes read:
// posture, doctrine, axis of advance, groups and stations (fleet_groups.js), focus targets with the expected
// incoming fire on each, strike orders per carrier, an air-raid flag and scout search sectors. Each tick also
// rebuilds the side's danger field (WW.threat.build). Never throws into the sim: the tick is wrapped.
// Blackboard fields: see docs/ARCHITECTURE.md "fleet_cmd.js".
window.WW = window.WW || {};
(function () {
  'use strict';
  var TICK = 2;
  var POWER = { carrier: 4, battleship: 5, cruiser: 2.5, destroyer: 1.2, submarine: 0.8, pt: 0.4 }; // known strength per type (x hp share)
  // A carrier whose flight deck is out for good (ship_deck.js wrecked; the enemy only as its planes saw it, knownWrecked):
  // no air cover, no air-war hold, no strike orders of her own; her strength an AA hull's (WRECK_P x POWER), and to the
  // enemy's strikes a heavy ship's worth to finish (WRECK_V), no longer the carrier that strikes back.
  var WRECK_P = 0.4, WRECK_V = 9;
  var kw = function (n, s) { return !!(WW.shipDeck && WW.shipDeck.knownWrecked(n, s)); }; // as side n knows it
  var pw = function (s, n, type) { return POWER[type || s.type] * (kw(n, s) ? WRECK_P : 1); };
  var GUNSHIP = { battleship: 1, cruiser: 1, destroyer: 1 };                                        // a fighting fleet needs one of these fit
  var BREAK = 0.15;    // broken: fit (hp >= CRIP) BB / CA / DD tonnage below this share of the side's starting BB / CA / DD tonnage
  var OUT_SHARE = 0.35, OUT_K = 0.4, BARE_K = 2; // or outfought: below OUT_SHARE of it and under OUT_K of the enemy's fit share (beaten)
  // Air cover lost (balance pass 2): a side that brought carriers and has none fit left (sunk or below CRIP), facing
  // an enemy carrier that can fly now (daylight), breaks off once the fleets have met (as the outfought rule). 1942:
  // Yamamoto turned the Main Body back at Midway rather than meet Spruance's air at dawn without cover; Kondo after
  // Ryujo (Eastern Solomons), Kinkaid after Hornet (Santa Cruz), Inoue after Shoho (Coral Sea). By night a surface force
  // without air cover still fights (Savo, the Guadalcanal night actions): the rule needs the enemy able to fly.
  // TUNE.airCover 0: off (A/B). A/B (200 mirrored rounds): USN +8.0 +- 5.5; a break at 50 / 70 / 90% of the fit gun
  // tonnage instead was +1 / +2 / +2 (the bare side's surface force was mostly intact and winning).
  var TUNE = { airCover: 1 };
  var PURSUE_AGE = 120;  // pursuit: strikes on contacts this old, anywhere on the map (PURSUE_STRIKE_R below)
  var VALUE = { carrier: 10, battleship: 9, cruiser: 5, destroyer: 2.5, submarine: 2, pt: 1 };      // what a kill is worth
  var ENGAGE_AGE = 30, POST_DWELL = 15; // engage: only on contacts this fresh; a picture posture holds this long
  var ENGAGE_D = 260;   // nearest known enemy closer than this from any own ship (not the PT pickets far out ahead): engage, else approach
  // A stronger side presses "late": PRESS_MET s after the fleets met (the gun fight has shown who is stronger), or
  // PRESS_CONTACT s after first contact, or as the light goes (the day side wants it settled before dark; night_ops
  // makes the night-fighting side readier after dark). Not the round clock: an admiral did not know when the game ends
  // (Fable F13). B.timeLeft stays for the air staff's own use.
  var PRESS_MET = 30, PRESS_CONTACT = 300, DUSK_AHEAD = 90;
  // A side that turns away on the strength picture (posture withdraw, not broken) for WD_BREAK s after the fleets met
  // breaks off for real (brokenAt: ai_endgame.js takes it home) rather than idling in a 'withdraw' caption (Fable F15).
  var WD_BREAK = 45;
  // strikes: on contacts this fresh and within STRIKE_R of the carrier (0.6 W, ~6x a big ship's visual range), else
  // anything known out to STRIKE_FAR (the whole width: the 1942 strikes flew 8-12x visual range); DIST_K: the
  // distance at which a target's score halves (it scales with the map so near and far keep the old balance)
  var W0 = WW.cfg.MAP_W, STRIKE_AGE = 45, STRIKE_R = 0.6 * W0, STRIKE_FAR = 1.05 * W0, PURSUE_STRIKE_R = 1.3 * W0, DIST_K = 400 * W0 / WW.cfg.REF_W;
  // The battle line waits for its own carrier strike to arrive. A failed search
  // or a wave lost en route must still leave time for the surface action.
  const CLOSE_AT = 0.25, CLOSE_MIN = 0.12, CLOSE_AFTER = 25;
  var TTK = 20;         // s: a target whose incoming fire kills it within TTK is saturated (no more shooters)
  var SECT_X = 6, SECT_Z = 4, LOOK_R = 110; // scout sectors; an own unit within LOOK_R of a sector centre has looked
  var HIT = 0.35;       // dps -> expected dps on a target at range
  var DEFEND_R = 280, DEFEND_HELP = 380; // an enemy gun ship this close to an own carrier is the defend target for
                                          // own gun ships within DEFEND_HELP of that carrier (mutual support)
  var sides = {}, stats = { ticks: 0, ms: 0, steps: 0 };

  function newSide(n) {
    var B = { nation: n, t: -1e9, tickT: n === WW.sides()[0] ? 0 : TICK / 2, posture: 'search', postureAt: 0, late: false, timeLeft: 0,
      strength: { own: 0, known: 0, ratio: 1 }, fit: 0, hadFit: false, brokenAt: 0, doctrine: WW.fleetGroups.rollDoctrine(n),
      startTons: -1, fitTons: 0, foeSeen: new Map(), foeLook: new Map(), foeFit: 0, foeTons: 0, pursueAt: 0, airWar: false, firstDrop: null, closeAt: 0, holdEnd: 0, foeCV: new Map(),
      axis: { x: 0, z: 0, h: WW.sideSpec(n).heading }, enemyCentre: null, searchPoint: { x: 0, z: 0 },
      groups: {}, orders: new Map(), focus: {}, incoming: new Map(), strikes: new Map(), airRaid: null, lastRaid: -Infinity, defend: [], sectors: [] };
    ['main', 'carrier', 'screen', 'flotilla', 'pt', 'sub', 'withdraw'].forEach(function (g) { B.groups[g] = { members: [], guide: { x: 0, z: 0 } }; B.focus[g] = []; });
    B.groups.carrier.decks = [];
    B.groups.carrier.active = [];
    var W = WW.cfg.MAP_W, H = WW.cfg.MAP_H;
    for (var j = 0; j < SECT_Z; j++) for (var i = 0; i < SECT_X; i++) B.sectors.push({ x: (i + 0.5) * W / SECT_X, z: (j + 0.5) * H / SECT_Z, looked: 0, stale: 0, prio: 0 });
    return B;
  }
  // Doctrine is rolled at round start with WW.rand (after the fleets spawn), so a seed replays the same round.
  function reset() { var NATIONS = WW.sides(); sides = {}; for (var i = 0; i < NATIONS.length; i++) sides[NATIONS[i]] = newSide(NATIONS[i]); }

  function gunDps(st, d) {
    var v = 0;
    for (var i = 0; i < st.guns.length; i++) { var g = st.guns[i], sh = WW.SHELL[g.cal]; if (d <= g.range) v += (sh ? sh.dmg : 10) * g.count / g.reload; }
    return v * HIT;
  }

  function tick(B) {
    var now = WW.time.now, ships = WW.world.ships, I = WW.intel, d = B.doctrine, i, s, c;
    B.t = now;
    // Night orders already account for the approach of dawn. A storm can
    // close the decks for the entire round, even in full daylight.
    B.canFlySoon = !WW.weather?.noFly && !WW.nightPlan.night();
    if (WW.threat) WW.threat.build(B.nation);
    WW.fleetGroups.assign(B, ships);
    // ---- strength and the enemy picture ----
    var own = 0, known = 0, cs = I ? I.enemyShips(B.nation) : [], ex = 0, ez = 0, ew = 0, dmin = 1e9;
    let tracked = false;
    look(B, cs, now);
    for (i = 0; i < ships.length; i++) { s = ships[i]; if (s.alive && s.nation === B.nation) own += pw(s, B.nation) * (0.3 + 0.7 * s.hp / s.maxHp); }
    for (i = 0; i < cs.length; i++) {
      c = cs[i]; var u = c.unit; if (!u || !u.alive) continue;
      var age = now - c.seenAt, w = Math.max(0.3, 1 - age / 90);
      // the enemy's island base is on the chart all round (island_base.js): no contact for the search, the centre of
      // the enemy or the strength picture (Fable F18; the base is base_ai.js's objective). Land units (Normandy) count.
      if (!u.isBase) {
        const type = I.typeOf(c);
        known += (u.isLand ? u.power * (0.3 + 0.7 * u.hp / u.maxHp) : pw(u, B.nation, type) * (0.3 + 0.7 * knownHp(B, u))) * w; // land units: power; ships: the hp as last seen (F5)
        // An old sighting still counts towards estimated strength. Once even a
        // pursuer would abandon the track it cannot steer the fleet any more.
        if (age > PURSUE_AGE) continue;
        if (!u.isLand && !u.sinking && (GUNSHIP[type] || type === 'carrier')) tracked = true;
        ex += c.x * w; ez += c.z * w; ew += w;
      }
      if (age <= ENGAGE_AGE) for (var j = 0; j < ships.length; j++) { s = ships[j]; if (s.alive && s.nation === B.nation && s.type !== 'submarine' && s.type !== 'pt') dmin = Math.min(dmin, WW.dist(s.x, s.z, c.x, c.z)); } // 'engage' on a current picture, not a stale report
    }
    B.strength.own = own; B.strength.known = known; B.strength.ratio = own / Math.max(known, 0.3 * own, 0.1);
    B.enemyCentre = ew ? { x: ex / ew, z: ez / ew } : null;
    // ---- posture ----
    var T = WW.cfg.ROUND_TIMEOUT, rt = WW.game ? WW.game.roundTime : 0, prev = B.posture;
    B.timeLeft = T - rt; B.late = lateNow(B, rt);
    // Broken: the fit battleship / cruiser / destroyer tonnage (hp >= CRIP) is below BREAK of what the side started
    // with. The side breaks off for home whatever the (fogged) strength ratio says (ai_endgame.js); main.js ends the
    // round when its ships have left the map ("retires") or are all sunk.
    var fit = 0, fitT = 0, allT = 0, heavy = false, crip = WW.fleetGroups.CRIP;
    for (i = 0; i < ships.length; i++) {
      s = ships[i]; if (!s.alive || s.sinking || s.nation !== B.nation || !GUNSHIP[s.type]) continue;
      allT += s.stats.tons; if (s.hp >= crip * s.maxHp) { fit++; fitT += s.stats.tons; if (s.type !== 'destroyer') heavy = true; }
    }
    if (B.startTons < 0) B.startTons = allT;  // first tick: the side's starting surface combatants
    B.fit = fit; B.fitTons = fitT; if (fit) B.hadFit = true;   // a side that never had gun ships (a PT / sub raid) never "breaks"
    if (B.hadCV === undefined) B.hadCV = B.groups.carrier.decks.length > 0;
    const R = WW.fleetResolve, held = B.held = !!(R && R.striking(B));
    const airUp = knownAirPower(B, now);
    const cover = fitCV(B);
    const exposed = TUNE.airCover && B.hadCV && !cover && (!WW.dayNight || WW.dayNight.canFly());
    const bare = exposed && airUp;
    const pursuit = foeBroken(B, tracked, now, airUp, cover);
    // Destroyers left without their carriers have no battle line to bring up.
    // Let the last counterstrike play out before ordering them home.
    // A raid can reveal enemy air power even if the scouts never saw its deck.
    const raided = !B.foeCV.size && now - B.lastRaid < STRIKE_AGE * 3;
    const screenOnly = exposed && !heavy && (airUp || raided) && !friendlyAirfield(B) && !WW.game.noRetire;
    if (B.hadFit && !B.brokenAt) {
      const lost = beaten(fitT, B.startTons, B.foeFit, B.foeTons, fit, bare, held);
      if ((lost || (screenOnly && rt >= 90)) && !(B.hadCV && !heavy && strikeOut(B.nation))) {
        B.brokenAt = now;
        B.screenRetiring = screenOnly;
      }
    }
    const pursue = pursuit && !B.screenRetiring && (!B.brokenAt || fitT / Math.max(1, B.startTons) > B.foeFit / Math.max(1, B.foeTons));
    if (pursue && !B.pursueAt) B.pursueAt = now;
    var low = rt > 60 && B.hadFit && B.strength.ratio < d.withdrawRatio && (!fit || !WW.game || WW.game.metT !== null);
    if (R) low = R.ratioWithdraw(B, low, now);   // hysteresis (fleet_resolve.js)
    if (rt > 60 && B.brokenAt && !pursue) B.posture = 'withdraw';
    else if (pursue) B.posture = 'pursue';
    else if (!B.enemyCentre) B.posture = 'search';
    // the strength picture alone turns a side away only once the fleets have met (main.js metT), as the outfought rule
    // (beaten) does, or when it has no fit gun ship to fight with: before that the admiral's picture of the enemy
    // surface force is a set of scout reports, and both navies' doctrine sought the decisive surface action (balance
    // pass, Oct 2026: a side that lost its carrier ran for home at once and the fleets never met)
    else if (low) B.posture = 'withdraw'; // (a raid force, PT boats or carriers alone, fights on: it never "withdraws")
    else if (B.late && B.strength.ratio >= d.pressRatio * (1.15 - 0.3 * d.aggression) * (WW.nightOps ? WW.nightOps.pressK(B) : 1)) B.posture = 'press'; // night_ops: readier after dark
    else B.posture = dmin < ENGAGE_D ? 'engage' : 'approach';
    // Dwell: a posture taken on the (fogged) strength picture holds POST_DWELL s before another such change (a contact
    // blinking out of sight flipped withdraw / approach / engage every 2 s tick, captions and all). A break and a
    // pursuit are taken at once.
    var hardP = function (p) { return p === 'pursue' || (p === 'withdraw' && B.brokenAt); };
    if (prev && B.posture !== prev && !hardP(B.posture) && !hardP(prev) && now - (B.postureAt || -1e9) < POST_DWELL) B.posture = prev;
    if (B.posture !== prev) B.postureAt = now;
    if (B.posture === 'withdraw' && !B.brokenAt && !held && WW.game && WW.game.metT !== null && now - B.postureAt >= WD_BREAK) B.brokenAt = now; // F15: a real retirement (not while its carriers strike: it opens the range)
    var aw = airWar(B, rt, airUp); if (B.airWar && !aw) B.holdEnd = rt; B.airWar = aw; // holdEnd: when the surface force was let go (tests)
    if (WW.nightPlan) WW.nightPlan.tick(B, cs, now); // night orders: B.nightMode, the carriers' night station, flares (night_plan.js)
    // ---- axis of advance: toward the enemy's last-known centre, else the search point ----
    sectors(B, now);
    // (no enemy ship known: the enemy's island when the objective is to neutralize it (base_ai.js; the Midway plan steamed
    // for the island while it searched for the carriers), else the search point)
    var ob = B.objective, tgt = B.enemyCentre || (ob && ob.kind === 'neutralize' && ob.state !== 'neutralized' ? ob : null) || B.searchPoint;
    WW.fleetGroups.stations(B, tgt);
    if (WW.fleetSearch) WW.fleetSearch.tick(B, cs, now); // long search, PT pair spots, PT deep runs (fleet_search.js)
    // ---- incoming fire, focus targets, strikes, air raid ----
    B.incoming.clear();
    for (i = 0; i < ships.length; i++) {
      s = ships[i]; var t = s.target;
      if (!s.alive || s.nation !== B.nation || !t || !t.alive) continue;
      B.incoming.set(t, (B.incoming.get(t) || 0) + gunDps(s.stats, WW.dist(s.x, s.z, t.x, t.z)));
    }
    defend(B, cs, now);
    focus(B, cs, now);
    strikes(B, cs, now);
    B.objective = WW.baseAI ? WW.baseAI.objective(B) : null; // the fight for the island (base_ai.js)
  }

  function lateNow(B, rt) {
    var G = WW.game, D = WW.dayNight;
    if (G && G.metT !== null && rt - G.metT > PRESS_MET) return true;
    if (G && G.contactT !== null && rt - G.contactT > PRESS_CONTACT) return true;
    return !!(D && D.canFly() && D.level(D.roundT() + DUSK_AHEAD) < D.FLY_MIN);
  }
  // The air-war hold (see CLOSE_AT): true while the side keeps its surface force with its carriers.
  function airWar(B, rt, airUp) {
    if (B.holdEnd || !B.canFlySoon) return false; // once released, the line stays out
    const k = 1.15 - 0.3 * B.doctrine.aggression;
    const limit = WW.cfg.ROUND_TIMEOUT * k;
    B.closeAt = B.firstDrop === null ? limit * CLOSE_AT :
      WW.clamp(B.firstDrop + CLOSE_AFTER * k, limit * CLOSE_MIN, limit * CLOSE_AT);
    if (rt >= B.closeAt || B.posture === 'pursue' || B.posture === 'withdraw' || B.posture === 'press') return false;
    if (!B.groups.carrier.active.some(q => airGroup(q) > 0)) return false;
    return !B.foeCV.size || airUp;
  }

  // Pursuit (fog of war): every enemy gun ship the side has seen this round is remembered; the enemy is judged
  // broken when the fit (hp >= CRIP) tonnage among those still afloat is below BREAK of all of them, the same
  // rule the enemy's own commander uses (on its true starting tonnage).
  // The picture (fog of war, not the true state): an enemy ship's hp as last seen, and her loss only when it was
  // seen (she was in sight within SEEN_LOSS s of going down or leaving the map); B.foeLook: id -> { hp, t }.
  var SEEN_LOSS = 30;
  function look(B, cs, now) {
    for (const c of cs) {
      const u = c.unit;
      if (!u || u.isLand || u.isBase || now - c.seenAt > WW.intel.T.FRESH) continue;
      const type = WW.intel.typeOf(c);
      B.foeLook.set(u.id, { hp: u.hp / u.maxHp, t: c.seenAt, type });
      // A corrected identification replaces the old entry on both plots.
      if (type === 'carrier') B.foeCV.set(u.id, u); else B.foeCV.delete(u.id);
      if (GUNSHIP[type]) B.foeSeen.set(u.id, u); else B.foeSeen.delete(u.id);
    }
  }
  function knownGone(B, u, now) { var k = B.foeLook.get(u.id); return (!u.alive || u.sinking || u.escaped) && !!k && (u.goneAt || now) - k.t < SEEN_LOSS; }
  function knownHp(B, u) { var k = B.foeLook.get(u.id); return k ? k.hp : 1; }
  WW.on('shipSunk', function (s) { if (s && s.goneAt === undefined) s.goneAt = WW.time.now; });
  WW.on('shipEscaped', function (s) { if (s && s.goneAt === undefined) s.goneAt = WW.time.now; });
  function knownAirPower(B, now) {
    for (const q of B.foeCV.values()) {
      if (!knownGone(B, q, now) && knownHp(B, q) >= WW.fleetGroups.CRIP && !kw(B.nation, q) &&
          !(WW.staff && WW.staff.provenBare(B.nation, q))) return true;
    }
    return false;
  }
  function foeBroken(B, tracked, now, airUp, cover) {
    var all = 0, fitT = 0, crip = WW.fleetGroups.CRIP;
    B.foeSeen.forEach(function (u) { all += u.stats.tons; if (!knownGone(B, u, now) && knownHp(B, u) >= crip) fitT += u.stats.tons; });
    B.foeTons = all; B.foeFit = fitT;
    // A plotted island or a passing PT boat cannot sustain a fleet pursuit.
    if (!tracked || !WW.game || WW.game.roundTime <= 60) return false;
    if (all === 0) return B.fit > 0 && !B.held;
    const bare = TUNE.airCover && B.foeCV.size > 0 && !airUp && cover;
    return beaten(fitT, all, B.fitTons, B.startTons, 1, bare, WW.fleetResolve?.foeStriking(B, airUp));
  }
  // Inventory includes every returning airplane. For the decision to stay
  // in combat, only count the next deck load and the strike already out.
  var COVER_N = 6;
  const bomber = p => p.kind === 'dive' || p.kind === 'torpedo';
  const committed = p => p.ordnance && !p.search && p.target &&
    (p.state === 'takeoff' || p.state === 'transit' || p.state === 'attack');
  function airGroup(q, readyOnly = false) {
    if (!q.hangar) return 0;
    let k = (q.hangar.dive || 0) + (q.hangar.torpedo || 0);
    for (const r of q.rearm || []) if (bomber(r)) k++;
    for (const p of WW.world.planes) {
      if (p.alive && p.carrier === q && bomber(p) && (!readyOnly || committed(p))) k++;
    }
    return k;
  }
  // Count only our own planes. Enemy air strength comes from the plot.
  function fitCV(B) {
    return (!WW.dayNight || WW.dayNight.canFly()) && B.groups.carrier.active.some(q => airGroup(q) >= COVER_N);
  }
  function friendlyAirfield(B) {
    const base = WW.islandBase && WW.islandBase.base;
    return base && base.nation === B.nation && !base.neutralized && WW.islandBase.runwayOpen();
  }
  function strikeOut(nation) {
    return WW.world.planes.some(p => p.nation === nation && p.alive && bomber(p) && committed(p) &&
      p.state !== 'takeoff' && p.target.alive && !p.target.sinking);
  }
  // The break rule, one for both views: the side's fit BB / CA / DD tonnage below BREAK of what it had; or, outfought,
  // below OUT_SHARE of it while its fit share is under OUT_K of the enemy's (one fit cruiser against an intact battle
  // line: Savo, Cape Esperance; a side holding on to a hopeless gun fight until the time limit was not realistic).
  // held: the side still has a carrier striking (fleet_resolve.js): the gun-ship rules do not break it
  function beaten(fitT, all, foeFit, foeAll, nfit, bare, held) {
    if (held) return false;
    if (fitT < BREAK * all) return true;
    if (!nfit || !(foeAll > 0) || !WW.game || WW.game.roundTime < 90) return false;
    // outfought: only once the fleets have met (main.js metT), not by the air war alone; except a side with no air
    // cover left that is also outgunned BARE_K to one by the gun ships it has seen (a lone destroyer left of a carrier
    // group does not stay to waltz with the enemy's screen until the fleets "meet")
    if (WW.game.metT === null) return bare && foeFit >= BARE_K * fitT;
    if (bare) return true; // air cover lost (TUNE.airCover)
    return fitT < OUT_SHARE * all && fitT / all < OUT_K * foeFit / foeAll;
  }
  // Carrier defence: each own carrier's nearest known enemy gun ship inside DEFEND_R (seen in the last 30 s).
  function defend(B, cs, now) {
    B.defend.length = 0;
    for (const cv of B.groups.carrier.decks) {
      let e = null, ed = DEFEND_R;
      for (var i = 0; i < cs.length; i++) {
        var c = cs[i], u = c.unit;
        if (!u || !u.alive || u.submerged || !GUNSHIP[WW.intel.typeOf(c)] || u.isBase || u.isLand || now - c.seenAt > 30) continue; // an island cannot close on a carrier; a PT boat is no gun ship (no deck load at it)
        var d = WW.dist(cv.x, cv.z, c.x, c.z); if (d < ed) { ed = d; e = u; }
      }
      if (e) B.defend.push({ carrier: cv, enemy: e, d: ed });
    }
  }
  // Focus: per gun group, the 1-2 best visible targets from the group's guide (value x damage x proximity).
  var GROUP_W = { main: { battleship: 1.2, cruiser: 1, carrier: 1, destroyer: 0.4 }, carrier: { destroyer: 1, pt: 1, cruiser: 0.6 },
    screen: { submarine: 2, pt: 1.4, destroyer: 1.1, cruiser: 0.4 }, flotilla: { battleship: 1, carrier: 1, cruiser: 0.8, destroyer: 0.6 } };
  function focus(B, cs, now) {
    var FRESH = WW.intel ? WW.intel.T.FRESH : 3;
    for (var g in GROUP_W) {
      var F = B.focus[g], gd = B.groups[g].guide, W = GROUP_W[g], a = null, as = 0, b = null, bs = 0;
      F.length = 0;
      if (!B.groups[g].members.length) continue;
      for (var i = 0; i < cs.length; i++) {
        var c = cs[i], u = c.unit;
        if (!u || !u.alive || now - c.seenAt > FRESH || (u.submerged && g !== 'screen')) continue;
        const type = WW.intel.typeOf(c);
        var sc = (W[type] || 0) * VALUE[type] * (1.8 - knownHp(B, u)) / (1 + WW.dist(gd.x, gd.z, c.x, c.z) / 150) * (WW.admirals ? WW.admirals.targetK(u) : 1); // the enemy flagship: a modest bump
        if (sc > as) { b = a; bs = as; a = u; as = sc; } else if (sc > bs) { b = u; bs = sc; }
      }
      if (g === 'carrier' && B.defend.length) { F.push(B.defend[0].enemy); continue; }
      if (a) F.push(a);
      if (b && bs > as * 0.6) F.push(b);
    }
  }
  const STRIKE_V = { carrier: 12, battleship: 9, cruiser: 5, destroyer: 2 };
  function bigFoe(B) {
    const now = WW.time.now;
    for (const u of B.foeCV.values()) if (!knownGone(B, u, now)) return true;
    for (const u of B.foeSeen.values()) if (B.foeLook.get(u.id).type !== 'destroyer' && !knownGone(B, u, now)) return true;
    return false;
  }
  function liveDeck(B, c) {
    return WW.intel.typeOf(c) === 'carrier' && !kw(B.nation, c.unit) &&
      knownHp(B, c.unit) >= WW.fleetGroups.CRIP && WW.intel.age(c) <= STRIKE_AGE;
  }
  // One order per deck. Protect the carrier first, then prefer an operational
  // deck on a current report. Range and the existing score decide the rest.
  function strikes(B, cs, now) {
    B.strikes.clear();
    B.airRaid = null;
    const pur = B.posture === 'pursue', ageLimit = pur ? PURSUE_AGE : STRIKE_AGE;
    const range = pur ? PURSUE_STRIKE_R : STRIKE_R * (B.doctrine.strikeRange || 1);
    const contacts = cs.filter(c => c.unit && c.unit.alive && !c.unit.sinking && !c.unit.submerged && now - c.seenAt <= ageLimit);
    const big = pur ? contacts.some(c => !c.unit.isBase && STRIKE_V[WW.intel.typeOf(c)] > STRIKE_V.destroyer) : bigFoe(B);
    const assigned = new Map();
    for (const cv of B.groups.carrier.decks) {
      const hold = !!(WW.airOps && WW.airOps.underAttack(cv));
      if (hold) {
        B.lastRaid = now;
        if (!B.airRaid) B.airRaid = { carrier: cv, n: WW.airOps.picture(cv).armed };
      }
      if (B.orders.get(cv.id).role === 'withdraw') continue;
      const defence = B.defend.find(q => q.carrier === cv);
      let best = null;
      for (const c of contacts) {
        const u = c.unit, type = WW.intel.typeOf(c), age = now - c.seenAt;
        const self = !!defence && defence.enemy === u;
        if (big && !self && type === 'destroyer') continue;
        const dd = WW.dist(cv.x, cv.z, c.x, c.z);
        if (dd > Math.max(STRIKE_FAR, range)) continue;
        let value = u.isBase && WW.baseAI ? WW.baseAI.strikeValue(B, cv) : STRIKE_V[type];
        if (!value) continue;
        const deck = liveDeck(B, c);
        if (type === 'carrier' && !deck) value = WRECK_V;
        const priority = self ? 3 : deck ? 2 : dd <= range ? 1 : 0;
        if (best && best.priority > priority) continue;
        const aa = WW.threat ? WW.threat.danger(B.nation, c.x, c.z, { air: true }) : 0;
        const hp = u.isBase ? u.hp / u.maxHp : knownHp(B, u);
        let score = value * (1.6 - 0.6 * hp) * (1 - age / (ageLimit * 1.5)) / (1 + dd / (pur ? DIST_K * 3 : DIST_K)) / (1 + aa / 40);
        // Split comparable targets between decks. Concentrate when there's
        // only one good report, or when a ship threatens the carrier itself.
        score /= 1 + (assigned.get(u) || 0);
        if (pur) score *= runaway(B, u, c);
        if (WW.admirals) score *= WW.admirals.targetK(u);
        if (!best || priority > best.priority || score > best.score) best = { target: u, contact: c, score, hold, priority, deck, self };
      }
      if (best) {
        B.strikes.set(cv.id, best);
        assigned.set(best.target, (assigned.get(best.target) || 0) + 1);
      }
    }
  }
  // Pursuit division of labour: the gun ships take what they can catch, a ship with an own fit gun ship faster than
  // it within CATCH_K x that ship's gun range of its last-known position (x0.5: left to them); the strikes go for
  // the rest, first the slowed cripples nobody is catching (Mikuma at Midway: x2.5), then a ship at speed (x2).
  var CATCH_K = 2.5;
  function runaway(B, u, c) {
    var ships = WW.world.ships, V = WW.shipSpeed, vu = V ? V.vmax(u) : u.stats.speed;
    for (var i = 0; i < ships.length; i++) {
      var s = ships[i], g = s.stats.guns[0];
      if (!s.alive || s.sinking || s.nation !== B.nation || !GUNSHIP[s.type] || !g || s.hp < WW.fleetGroups.CRIP * s.maxHp) continue;
      if ((V ? V.vmax(s) : s.stats.speed) > vu * 1.1 && WW.dist2(s.x, s.z, c.x, c.z) < Math.pow(g.range * CATCH_K, 2)) return 0.5;
    }
    return WW.endgameAI && WW.endgameAI.isCripple(u) ? 2.5 : 2;
  }
  // Scout sectors: how long since an own ship / plane looked there, plus stale contacts; the best one is the
  // search point while nothing is known.
  function sectors(B, now) {
    var S = B.sectors, ships = WW.world.ships, planes = WW.world.planes, own = [], i, k, W = WW.cfg.MAP_W;
    for (i = 0; i < ships.length; i++) if (ships[i].alive && ships[i].nation === B.nation) own.push(ships[i]);
    for (i = 0; i < planes.length; i++) if (planes[i].alive && planes[i].nation === B.nation) own.push(planes[i]);
    var cs = WW.intel ? WW.intel.enemyShips(B.nation) : [], H = WW.cfg.MAP_H;
    // the enemy's half of the map (away from the own home edge) and the band before the enemy's home edge (scenario.js)
    var oh = WW.sideSpec(B.nation).home, xh = WW.sideSpec(WW.enemyOf(B.nation)).home;
    var enemyHalf = function (q) { return oh.x ? (q.x - W / 2) * oh.x < 0 : (q.z - H / 2) * oh.z < 0; };
    var nearFoeEdge = function (q) { return xh.x ? Math.abs(q.x - (xh.x > 0 ? W : 0)) < W * 0.42 : Math.abs(q.z - (xh.z > 0 ? H : 0)) < H * 0.42; };
    var best = null;
    // the enemy's half first; after a long fruitless search (fleet_search.js searchFor) it may be anywhere, even
    // behind us (two lone searchers sweeping each other's halves pass in the night)
    var eh = 60 * WW.clamp(1 - ((B.searchFor || 0) - 60) / 60, 0, 1);
    for (k = 0; k < S.length; k++) {
      var sc = S[k];
      for (i = 0; i < own.length; i++) if (WW.dist2(own[i].x, own[i].z, sc.x, sc.z) < LOOK_R * LOOK_R) { sc.looked = now; break; }
      sc.stale = 0;
      for (i = 0; i < cs.length; i++) if (now - cs[i].seenAt > 20 && Math.abs(cs[i].x - sc.x) < W / SECT_X / 2 && Math.abs(cs[i].z - sc.z) < WW.cfg.MAP_H / SECT_Z / 2) sc.stale++;
      sc.prio = Math.min(120, now - sc.looked) + (enemyHalf(sc) ? eh : 0) + 80 * Math.min(1, sc.stale);
      // pursuit: the enemy's escape route, the band in front of its home edge
      if (B.posture === 'pursue' && nearFoeEdge(sc)) sc.prio += 70;
      if (!best || sc.prio > best.prio) best = sc;
    }
    // while searching: the nearest of the high-priority enemy-half sectors to the main body
    var g = B.axis, bp = null, bd = 1e9;
    for (k = 0; k < S.length; k++) if (S[k].prio >= best.prio - 30) { var dd = WW.dist(g.x, g.z, S[k].x, S[k].z); if (dd < bd) { bd = dd; bp = S[k]; } }
    B.searchPoint.x = bp.x; B.searchPoint.z = bp.z;
    if (B.barrier) { B.searchPoint.x = B.barrier.x; B.searchPoint.z = B.barrier.z; } // long search: barrier patrol (fleet_search.js)
  }

  function update(dt) {
    if (!WW.game || WW.game.state !== 'battle') return;
    var t0 = performance.now();
    stats.steps++;
    var NATIONS = WW.sides();
    for (var i = 0; i < NATIONS.length; i++) {
      var B = sides[NATIONS[i]];
      B.tickT -= dt;
      if (B.tickT > 0) continue;
      B.tickT += TICK; if (B.tickT <= 0) B.tickT = TICK;
      var Adm = WW.admirals;
      try { if (Adm && Adm.before(B)) continue; } catch (e) { console.error('admirals', e); } // flagship lost: confusion, no tick
      try { tick(B); stats.ticks++; } catch (e) { console.error('fleetCmd', e); }
      try { if (Adm) Adm.after(B); } catch (e) { console.error('admirals', e); }
    }
    stats.ms += performance.now() - t0;
  }

  reset();
  WW.on('weaponDropped', function (e) {
    const p = e && e.plane, B = p && sides[p.nation];
    if (B && B.firstDrop === null && p.carrier && !p.carrier.isBase && !p.alert && p.opp !== 'scout' && bomber(p)) {
      B.firstDrop = WW.game.roundTime;
    }
  });
  WW.on('roundStart', reset);
  WW.on('setupStart', reset);

  function side(n) { return sides[n] || null; }
  function order(ship) { var B = sides[ship.nation]; return (B && B.orders.get(ship.id)) || null; }
  WW.fleetCmd = {
    TICK: TICK, VALUE: VALUE, TUNE: TUNE, stats: stats, update: update, reset: reset,
    side: side, order: order, airGroup: airGroup, liveDeck: liveDeck,
    seenHp: function (n, u) { var B = sides[n]; return B && u && !u.isBase && !u.isLand ? knownHp(B, u) : u ? u.hp / u.maxHp : 1; },   // an enemy ship's hp fraction as the side last saw it (F5)
    bigFoe: function (n) { var B = sides[n]; return !!B && bigFoe(B) && B.posture !== 'pursue'; },   // the SMALL rule's test (air_ops pickTarget near)
    doctrine: function (n) { var B = sides[n]; return B ? B.doctrine : null; },
    focusFor: function (ship) { var o = order(ship), B = sides[ship.nation]; return o && B ? B.focus[o.group] || [] : []; },
    incoming: function (nation, target) { var B = sides[nation]; return (B && B.incoming.get(target)) || 0; },
    // target-score factor from the commander: an enemy gun ship near an own carrier x2.5 for ships near that
    // carrier; a focus target x1.35; a saturated one (its incoming fire kills it
    // within TTK s, not counting this shooter's own share) x0.6; else 1
    assignment: function (ship, target) {
      var B = sides[ship.nation]; if (!B) return 1;
      var bf = (WW.baseAI && WW.baseAI.assign(ship, target)) || 1; // x an enemy at the own island base (base_ai.js)
      for (var i = 0; i < B.defend.length; i++) {
        var q = B.defend[i];
        if (q.enemy === target && ship !== q.carrier && WW.dist(ship.x, ship.z, q.carrier.x, q.carrier.z) < DEFEND_HELP) return 2.5 * bf; // protect the carrier
      }
      var inc = B.incoming.get(target) || 0;
      if (ship.target === target) inc -= gunDps(ship.stats, WW.dist(ship.x, ship.z, target.x, target.z));
      if (inc * TTK > knownHp(B, target) * target.maxHp * 1.1) return 0.6 * bf;   // the hp as last seen (F5)
      var F = this.focusFor(ship);
      return (F.indexOf(target) >= 0 ? 1.35 : 1) * bf;
    },
    // the strike decision for a carrier: { target, contact, score, hold } or null (ai_carrier.js / air ops)
    airWar: function (n) { var B = sides[n]; return !!(B && B.airWar); },
    strikeOrder: function (cv) { var B = sides[cv.nation]; return (B && B.strikes.get(cv.id)) || null; },
    // best search point for a scout / searching ship near (x, z): high priority, not too far
    scoutPoint: function (nation, x, z) {
      var B = sides[nation]; if (!B) return null;
      var best = null, bs = -1e9;
      for (var k = 0; k < B.sectors.length; k++) { var s = B.sectors[k], v = s.prio - WW.dist(x, z, s.x, s.z) / 6; if (v > bs) { bs = v; best = s; } }
      return best ? { x: best.x, z: best.z } : null;
    }
  };
})();
