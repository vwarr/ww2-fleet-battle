// ai_carrier.js — carrier behaviour: movement (never charges: commander station behind the screen, flee known gun
// ships, zero danger via WW.threat, into the wind for flight ops via air_deck.js) and air operations (CAP queue, strike planning, launches).
// Registers WW.shipAI.roles.carrier and WW.shipAI.pickStrikeTarget (used by aircraft.js / air_strikes.js).
window.WW = window.WW || {};
(function () {
  const H = WW.shipAI.h, blend = H.blend;
  const wrecked = s => !!(WW.shipDeck && WW.shipDeck.wrecked(s));   // the flight deck out for good (ship_deck.js)

  // Movement: the carrier never charges. It keeps its commander station (behind the main body, ring of escorts
  // around it), runs from any known gun ship inside 1.5x that ship's gun reach (+ margin), turns into the wind for
  // flight ops only while no danger is near, and every heading goes through WW.threat.bestHeading with risk 0
  // (no known danger, away from map edges). It handles its own cripple withdrawal (it always withdraws).
  // Her flight deck out for good (ship_deck.js wrecked): no use to the battle, she is sent home (Shokaku after Coral
  // Sea): best speed for her home edge (still running from known gun ships first), no turns into the wind, no air ops;
  // ai.withdrawing, so endgame.js takes her off the map there. fleet_groups.js gives her an escort of her own.
  const PI = Math.PI, CV_ORBIT = 90, WIND_RUN = 220, PT_NEAR = 80, DD_FLEE = 1.2, DD_MIN = 160; // the on-station circle's radius (~3.5 carrier lengths)
  // FLEE_AGE: a contact older than this is a ghost (to GHOST_AGE): kept off the bow, not run from; the carrier ran from 90 s
  // old reports with flight ops blocked (Fable F25)
  const URGENT_D = 170, FLEE_K = 1.5, FLEE_PAD = 50, FLEE_MIN = 210, FLEE_AGE = 25, GHOST_AGE = 90, WIND_SAFE = 320, CONE_PAD = 150, CONE = 1.4, EDGE_BAND = 160; // CONE: half-angle (80 deg) kept clear around a threat's bearing // a destroyer (fast) is run from as soon as it is seen
  // Summed repulsion from every known gun ship inside its flee radius (weight (1 - d / radius)^2): the heading
  // away from all of them, or null when none is close.
  const cone = []; // bearings of known gun ships the carrier must not head toward (filled by fleeFrom)
  function fleeFrom(ship) {
    cone.length = 0;
    if (!WW.intel) return null;
    let x = 0, z = 0, n = 0;
    for (const c of WW.intel.enemyShips(ship.nation)) {
      const o = c.unit;
      if (!o || !o.alive || o.submerged || !o.stats.guns.length || o.type === 'carrier' || o.isBase || WW.time.now - c.seenAt > GHOST_AGE) continue; // an island base: its batteries are in the danger field
      if (o.type === 'pt' && WW.dist(ship.x, ship.z, c.x, c.z) > PT_NEAR) continue; // a PT boat is a torpedo threat close in (the escorts' and secondaries' business), not a gun ship to run from
      const age = Math.min(20, WW.time.now - c.seenAt), cx = c.x + Math.cos(c.heading) * c.speed * age, cz = c.z + Math.sin(c.heading) * c.speed * age; // where it may be now
      // a destroyer is run from inside DD_MIN (its guns and torpedoes): further out it is the ring's business
      // (ai_charge.js sends the escorts); the cruisers and battleships from FLEE_MIN (the carrier ran from a lone DD at 210, ring and all)
      const r = o.stats.guns[0].range, d = WW.dist(ship.x, ship.z, cx, cz), R0 = o.type === 'destroyer' ? Math.max(DD_MIN, r * DD_FLEE + FLEE_PAD) : o.type === 'pt' ? r * DD_FLEE + FLEE_PAD : Math.max(FLEE_MIN, r * FLEE_K + FLEE_PAD);
      const k = d / (R0 * (WW.nightOps ? WW.nightOps.cvFleeK() : 1)); // a wider berth in the dark
      // a ghost (contact older than FLEE_AGE): never steered toward (the cone), but no run and no hold on flight ops (Fable F25)
      if (WW.time.now - c.seenAt > FLEE_AGE) { if (d < r * FLEE_K + CONE_PAD) cone.push(Math.atan2(cz - ship.z, cx - ship.x)); continue; }
      if (d < WIND_SAFE) ship.ai.cvWary = WW.time.now;
      if (d < (ship.ai.thrD || 1e9) || ship.ai.thrT !== WW.time.now) { ship.ai.thrD = d; ship.ai.thrT = WW.time.now; ship.ai.thrB = Math.atan2(cz - ship.z, cx - ship.x); ship.ai.thrR = r; } // nearest known gun ship's bearing
      if (d < r * FLEE_K + CONE_PAD) cone.push(Math.atan2(cz - ship.z, cx - ship.x)); // never steer toward it (see carrierAI)
      if (k >= 1 || d < 1) continue;
      const w = (1 - k) * (1 - k) + 0.05;
      x += (ship.x - cx) / d * w; z += (ship.z - cz) / d * w; n++;
    }
    return n ? Math.atan2(z, x) : null;
  }
  // Near an edge, favour a course along it that keeps the threat astern.
  function escapeCourse(ship, fl) {
    const a = ship.ai, field = WW.threat;
    if (!field || a.thrT !== WW.time.now) return fl;
    const ahead = (h, margin) => field.edge(ship.x + Math.cos(h) * 60, ship.z + Math.sin(h) * 60, margin);
    if (!field.edge(ship.x, ship.z) && !(a.thrD < URGENT_D && ahead(fl, 90) > 0)) return fl;
    let want = fl, best = -Infinity;
    for (const off of [0, 0.6, -0.6, 1.2, -1.2, 1.8, -1.8]) {
      const h = fl + off, score = -Math.cos(WW.angleDiff(h, a.thrB)) - 2 * ahead(h);
      if (score > best) { best = score; want = h; }
    }
    return want;
  }
  function carrierAI(ship, dt) {
    const a = ship.ai, o = WW.fleetCmd.order(ship), B = WW.fleetCmd.side(ship.nation), wr = wrecked(ship);
    const retiring = wr || (o && o.role === 'withdraw');
    if (retiring) a.withdrawing = true;
    const fl = fleeFrom(ship);
    let want, calm = false;
    if (fl !== null) {
      want = escapeCourse(ship, fl);
      ship.throttle = 1;
    } else if (retiring && WW.endgame) {
      const hx = WW.endgame.homeX(ship.nation), tz = WW.clamp(ship.z, 150, WW.cfg.MAP_H - 150);
      want = Math.atan2((tz - ship.z) * 0.5, hx - ship.x); ship.throttle = 1;
    } else if (o) {
      // On station the carrier steams a wide, slow circle round it (CV_ORBIT): its operating area. It used to turn
      // a tight circle on the spot (heading + 0.25 rad), and its ring escorts circled with it (sanity S8c).
      const d = WW.dist(ship.x, ship.z, o.sx, o.sz);
      if (d > CV_ORBIT + 40) { want = Math.atan2(o.sz - ship.z, o.sx - ship.x) + (B.zig || 0); ship.throttle = 1; }
      else {
        const r = Math.atan2(ship.z - o.sz, ship.x - o.sx);
        want = d < CV_ORBIT * 0.5 ? (a.cvOrbH !== undefined ? a.cvOrbH : (a.cvOrbH = ship.heading)) // near the middle: hold the course out
          : r + a.orbitDir * (PI / 2 + WW.clamp((d - CV_ORBIT) / CV_ORBIT, -0.6, 0.6)); // the tangent, eased in / out to the circle
        if (d >= CV_ORBIT * 0.5) a.cvOrbH = undefined;
        ship.throttle = 0.5; calm = true;
      }
    } else if (a.cn && WW.dist(ship.x, ship.z, a.cx, a.cz) > 45) {
      want = Math.atan2(a.cz - ship.z, a.cx - ship.x); ship.throttle = 0.7;
    } else { want = ship.heading + 0.25 * a.orbitDir; ship.throttle = 0.45; calm = true; }
    ship.desiredHeading = want;
    // Hunted (a known gun ship close), the carrier makes for the nearest rain squall: cover from eyes and planes (weather.js)
    if (WW.weather && fl !== null) {
      const sh = WW.weather.shelter(ship.x, ship.z, 220, 25), bs = sh ? Math.atan2(sh.z - ship.z, sh.x - ship.x) : 0;
      let ok = !!sh && Math.abs(WW.angleDiff(fl, bs)) < 1.2;          // only a squall that lies away from the threat
      for (let i = 0; ok && i < cone.length; i++) if (Math.abs(WW.angleDiff(cone[i], bs)) < CONE) ok = false;
      if (ok && WW.dist(ship.x, ship.z, sh.x, sh.z) > 20) { ship.desiredHeading = blend(ship.desiredHeading, ship, sh.x, sh.z, 0.4); WW.weather.stats.shelter = (WW.weather.stats.shelter || 0) + dt; }
    }
    const here = WW.threat ? WW.threat.danger(ship.nation, ship.x, ship.z) : 0;
    // Into the wind while launching / recovering (air_deck.js), only with no danger near, on (or near) station and
    // clear of the map edges (a long run downwind of the station otherwise ends pinned on the edge).
    // Hysteresis: a run into the wind already under way goes on to WIND_RUN from the station before the carrier turns
    // back (a 120 limit both ways made 30 s legs out and back: circling in place, sanity S8c).
    const D = ship._deck, ops = !!(D && (D.mode !== 'idle' || D.launchers.length || D.lq.length));
    const onStation = !o || WW.dist(ship.x, ship.z, o.sx, o.sz) < (a.windOn ? WIND_RUN : 120), wary = WW.time.now - (a.cvWary || -1e9) < 10; // a gun ship known within WIND_SAFE
    a.windOn = false;
    if (WW.airDeck && !retiring && fl === null && !wary && here < 1 && onStation && !(WW.threat && WW.threat.edge(ship.x, ship.z) > 0)) { WW.airDeck.steer(ship, false); a.windOn = ops; }
    // An enemy ship closing inside ~90 units: turn away from it (allies are spaced by ships.js SPACE).
    const n = a.near;
    if (n && n.alive && n.nation !== ship.nation && WW.dist(ship.x, ship.z, n.x, n.z) < 90) {
      ship.desiredHeading = blend(ship.desiredHeading, ship, 2 * ship.x - n.x, 2 * ship.z - n.z, 0.8);
      ship.throttle = Math.max(ship.throttle, 0.8);
    }
    // Helm hysteresis: a big change of course (> 0.3 rad) is taken at most every 2 s; small ones pass (a hard
    // swing back and forth slows the ship to 60%, and a slowed carrier can be run down).
    const now = WW.time.now;
    if (fl !== null || a.cvH === undefined || now - a.cvHT >= 2) { a.cvH = ship.desiredHeading; a.cvHT = now; }
    else if (Math.abs(WW.angleDiff(a.cvH, ship.desiredHeading)) >= 0.3) ship.desiredHeading = a.cvH;
    // Then the safest heading: no known danger (risk 0), a wide edge band (room to run), and never within CONE of
    // the bearing of a known gun ship inside 1.5x its reach + CONE_PAD (into the wind and station keeping included).
    if (WW.threat) ship.desiredHeading = WW.threat.bestHeading(ship, ship.desiredHeading, B ? B.doctrine.risk.carrier : 0,
      { look: 80, k: calm ? 2 : 4, edge: retiring ? 25 : EDGE_BAND, avoid: cone, cone: CONE });   // going home: the edge is where she is bound
    ship.navAvoid = cone.slice(); ship.navAvoidT = now; // ships_nav planNav: no detour toward them either
    // Coming about while pointed at a known gun ship: back the engines (a slow carrier turning away is not charging);
    // with one already close (URGENT_D) keep way on instead: a crawling carrier hardly turns, and is run down in the dark.
    if (Math.abs(WW.angleDiff(ship.heading, ship.desiredHeading)) > 1.2)
      for (let i = 0; i < cone.length; i++) if (Math.abs(WW.angleDiff(cone[i], ship.heading)) < 1.4) { ship.throttle = a.thrT === now && a.thrD < URGENT_D && Math.abs(WW.angleDiff(cone[i], ship.heading)) > 0.9 ? Math.max(ship.throttle, 0.75) : 0.25; break; }
    // A reversal of course turns away from the nearest known gun ship: if the shortest turn would swing the bow
    // across its bearing, step the other way round (90 deg at a time) instead.
    const dd = WW.angleDiff(ship.heading, ship.desiredHeading);
    if (a.thrT === now && a.thrD < 400 && Math.abs(dd) > 2) {
      const tb = WW.angleDiff(ship.heading, a.thrB);
      if (Math.sign(tb) === Math.sign(dd) && Math.abs(tb) < Math.abs(dd)) ship.desiredHeading = ship.heading - Math.sign(dd) * 1.5;
    }
    if (!WW.air || !ship.hangar || wr) return;
    WW.airOps.plan(ship, dt);
  }

  WW.shipAI.roles.carrier = carrierAI;
  // Legacy callers use the same order and local diversion rules as the air boss.
  WW.shipAI.pickStrikeTarget = from => WW.airOps ? WW.airOps.pickTarget(from) : null;
  WW.shipAI.strikeTarget = cv => {
    const order = WW.fleetCmd.strikeOrder(cv);
    return order && !order.hold ? order.target : null;
  };
  WW.shipAI.capWanted = cv => WW.airOps.capWanted(cv);
})();
