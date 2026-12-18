// daylight.js - WW.dayNight: the round's clock, the sun and WW.daylight (1 = day, 0 = night). Sim code: the start
// time is rolled with WW.rand on roundStart and the clock is stepped from main.js step(), so it is the same in a
// rendered page and in sim-only mode. EVERY battle passes time: the round spans CFG.SPAN_H game hours over the
// expected round length (WW.cfg.ROUND_TIMEOUT), so the sun visibly moves. Kinds (CFG.MIX): dawn (pre-dawn twilight
// into morning light), day (the sun climbs or sinks through bright day), dusk (a sunset in the middle of the fight,
// at CFG.SUNSET_AT of the round: golden light, the sun on the horizon, the blue hour, night; the fight builds as the
// light goes) and night (a night action under the moon; a night with no surface action in it is rolled as a pre-dawn
// round instead: D.predawn, kind 'dawn').
// The sun: elevation elevAt(h) = NOON_ELEV x sin(pi (h - SUNRISE) / (SUNSET - SUNRISE)) (negative at night); its
// azimuth runs east (+x) at sunrise, south (+z) at noon, west (-x) at sunset. Daylight (what the AI sees by, and
// whether carriers fly) is smoothstep(DARK_E, LIGHT_E, elevation): 1 above +4 deg, 0 below -9 deg (nautical dusk).
// Flight ops: no launches below FLY_MIN (WW.air.launch returns null), airborne planes recalled below RECALL, a night
// landing is risky (air_deck.js trap reads landRisk()). Visual code reads D.sunElev / D.hour / D.morning() and
// WW.daylight (sky_time.js, water.js, post.js, night_fx.js).
window.WW = window.WW || {};
(function () {
  'use strict';
  var CFG = {
    SPAN_H: 4,                          // game hours per WW.cfg.ROUND_TIMEOUT (sim s): the clock adapts to the round length
    SUNRISE: 6, SUNSET: 18, NOON_ELEV: 70,
    LIGHT_E: 4, DARK_E: -9,             // daylight 1 above LIGHT_E deg of sun elevation, 0 below DARK_E
    MIX: { dawn: 0.13, day: 0.35, dusk: 0.45, night: 0.07 },   // shares of rounds (rolled in this order)
    DAWN_START: [5.25, 5.9],            // dawn rounds: start hour (twilight, then sunrise early in the round)
    DAY_START: [7.5, 12],               // day rounds: start hour (light all round, even a pursuit-stretched one)
    SUNSET_AT: [0.4, 0.75],             // dusk rounds: the sun sets at this fraction of ROUND_TIMEOUT
    NIGHT_START: [20, 22],              // night rounds: start hour
    PREDAWN_START: [4.5, 4.9]           // a night with no surface action in it (carriers alone): a dawn round from the morning
                                        // watch, first flying light ~175-245 s in (night_plan.js: the deck spotted before it)
  };
  var FLY_MIN = 0.5,                                 // no launches below this daylight (= RECALL: what took off is not turned back at once; the follow caption reads canFly too)
      RECALL = 0.5,                                  // airborne planes recalled below this
      LAND_RISK = 0.14;                              // a landing in full dark: chance of a crash / ditch
  var stats = { rounds: 0, kinds: { dawn: 0, day: 0, dusk: 0, night: 0 }, launchesDark: 0, blocked: 0, recalls: 0,
                nightLandings: 0, nightLandingLoss: 0, struckBelow: 0, nightExempt: 0, nightTorps: { USN: 0, IJN: 0 } };
  var D = {
    kind: 'day', predawn: false, pin: null, pinHour: null, startHour: 13, t0: 0, force: null, stats: stats, CFG: CFG, FLY_MIN: FLY_MIN,
    hour: 13, sunElev: 50, sunAz: Math.PI / 2,
    perH: function () { return WW.cfg.ROUND_TIMEOUT / CFG.SPAN_H; },          // sim s per game hour
    hourAt: function (t) { var c = WW.scn && WW.scn().clock; return c ? c.minutes(t) / 60 : D.startHour + t / D.perH(); },   // a scenario's own clock (Normandy: normandy.js clock)
    elevAt: function (h) { var x = ((h - CFG.SUNRISE) % 24 + 24) % 24; return CFG.NOON_ELEV * Math.sin(Math.PI * x / (CFG.SUNSET - CFG.SUNRISE)); },
    // azimuth angle in the x-z plane: 0 = +x (east) at sunrise, pi/2 = +z at noon, pi = -x (west) at sunset
    azAt: function (h) { return Math.PI * (h - CFG.SUNRISE) / (CFG.SUNSET - CFG.SUNRISE); },
    lightAt: function (e) { var x = (e - CFG.DARK_E) / (CFG.LIGHT_E - CFG.DARK_E); x = x < 0 ? 0 : x > 1 ? 1 : x; return x * x * (3 - 2 * x); },
    level: function (t) { return D.lightAt(D.elevAt(D.hourAt(t))); },
    morning: function () { var h = ((D.hour % 24) + 24) % 24; return h < 11 ? 1 : h < 13 ? (13 - h) / 2 : 0; }, // 1 before 11:00, 0 after 13:00
    roundT: function () { return WW.time.now - D.t0; },
    dark: function () { return 1 - WW.daylight; },
    canFly: function () { return WW.daylight >= FLY_MIN && !(WW.weather && WW.weather.noFly); },   // a gale / typhoon grounds everything (weather.js)
    // s of flying light left (until daylight falls below RECALL), Infinity when it will not fail this round (the
    // planner's sunset: air_boss.js orderStrike ETA, air_ops.js capWanted lands the CAP before dark)
    lightLeft: function () {
      if (D.pin != null || D.pinHour != null) return WW.daylight >= RECALL ? Infinity : 0;
      if (WW.daylight < RECALL) return 0;
      var t = D.roundT(), now = WW.time.now;
      if (D._ll && now - D._ll.at < 1) return Math.max(0, D._ll.v - (now - D._ll.at));
      var v = Infinity;
      for (var s = 2; s <= 900; s += 2) if (D.level(t + s) < RECALL) { v = s; break; }
      D._ll = { at: now, v: v };
      return v;
    },
    landRisk: function () { var k = (RECALL - WW.daylight) / (RECALL - 0.1); return k <= 0 ? 0 : LAND_RISK * Math.min(1, k); },
    nightAction: nightAction, update: update, roll: roll, setClock: setClock
  };
  WW.daylight = 1;
  WW.dayNight = D;
  function setClock(h) {
    D.hour = h; D.sunElev = D.elevAt(h); D.sunAz = D.azAt(h);
    WW.daylight = D.pin != null ? D.pin : D.lightAt(D.sunElev);
  }
  function span(a, j) { return a[0] + (a[1] - a[0]) * j; }
  // A night action is there to be fought: a side has a surface striking force (a battleship or cruiser, PT boats, or
  // destroyers that are not a carrier's screen) and the enemy a fleet ship for it to find (the ships spawn before
  // roundStart). Carriers with their screens alone have nothing to do at night: in 1942 they did not fly strikes in the
  // dark and their destroyers stayed with them (Spruance turned east the night of 4 June); such a round starts in the
  // middle watch instead (PREDAWN_START), so the dawn searches and strikes go a few minutes in.
  var FLEET = { carrier: 1, battleship: 1, cruiser: 1, destroyer: 1 };
  function nightAction() {
    var S = WW.world ? WW.world.ships : [], cv = {}, dd = {}, line = {}, pt = {}, fleet = {}, i, s;
    for (i = 0; i < S.length; i++) {
      s = S[i]; if (!s.alive || s.isBase) continue;
      if (s.type === 'pt') pt[s.nation] = true;
      else if (s.type === 'carrier') cv[s.nation] = (cv[s.nation] || 0) + 1;
      else if (s.type === 'destroyer') dd[s.nation] = (dd[s.nation] || 0) + 1;
      else if (s.type === 'cruiser' || s.type === 'battleship') line[s.nation] = (line[s.nation] || 0) + 1;
      if (FLEET[s.type]) fleet[s.nation] = true;
    }
    var sd = WW.sides();
    for (i = 0; i < sd.length; i++) {
      var n = sd[i], e = WW.enemyOf(n);
      // Without enough destroyers, the last cruiser or battleship stays with its deck.
      var freeLine = line[n] && line[n] + (dd[n] || 0) > (cv[n] || 0);
      if ((pt[n] || freeLine || (dd[n] && !cv[n])) && fleet[e]) return true;
    }
    return false;
  }

  // kind: 'dawn' | 'day' | 'dusk' | 'night'. Always two WW.rand calls (a forced kind replays the same random sequence).
  // force: a kind, or a number n: a dusk round whose sun sets n s in (tests).
  // The setup screen's preview (ui.js): the panel shows the time of day the battle will start at. Its two values are
  // rolled with Math.random in setup (P; setup rounds are not replayable anyway: enterSetup's map is Math.random too,
  // as admirals.js's preview) and the UI's Start uses them (startFromPreview): roll() still draws its two WW.rand
  // values, so every other draw is the same, and a seeded / auto / sim-only round, which never sets the flag, is
  // exactly as before. D.userHour (the setup slider, null = random): the round starts at that hour (the two draws are
  // still made) and its kind follows from the hour (kindOfHour); the clock then runs on as in any round.
  var P = null, usePreview = false, pkey = null;
  function forced() { return D.force != null ? D.force : WW.scn && WW.scn().daylight ? WW.scn().daylight : D.force; }   // scn.daylight: Normandy's dawn
  function scnClock() { return !!(WW.scn && (WW.scn().clock || WW.scn().daylight)); }
  // a start hour's kind: dawn from 04:00 (a carriers-only morning before DAWN_START: a pre-dawn round, it waits for its
  // dawn), day from 07:00, dusk once the sun sets inside the round span (SUNSET - SPAN_H), night from 19:30. A manual
  // evening night with no night action stays a night (endgame.js may end it as both sides retire for the night).
  function kindOfHour(h) {
    h = ((h % 24) + 24) % 24;
    var kind = h >= 19.5 || h < 4 ? 'night' : h < 7 ? 'dawn' : h < CFG.SUNSET - CFG.SPAN_H ? 'day' : 'dusk', pre = false;
    if (h < CFG.DAWN_START[0] && !nightAction()) { pre = true; kind = 'dawn'; }
    return { kind: kind, predawn: pre };
  }
  // the roll's outcome from its two values (pure: the preview and roll() share it)
  function plan(r, j) {
    var f = forced(), M = CFG.MIX, kind, o = {};
    if (f == null && D.userHour != null && !scnClock()) {
      var k = kindOfHour(D.userHour); o.kind = k.kind; o.predawn = k.predawn; o.startHour = D.userHour; return o;
    }
    if (f === 'dawn' || f === 'day' || f === 'dusk' || f === 'night') kind = f;
    else if (typeof f === 'number') kind = 'dusk';
    else kind = r < M.dawn ? 'dawn' : r < M.dawn + M.day ? 'day' : r < M.dawn + M.day + M.dusk ? 'dusk' : 'night';
    o.predawn = kind === 'night' && !nightAction(); // no night action to be fought (forced too): a pre-dawn round instead
    if (o.predawn) kind = 'dawn';
    var L = WW.cfg.ROUND_TIMEOUT, ph = D.perH();
    if (o.predawn) o.startHour = span(CFG.PREDAWN_START, j);
    else if (kind === 'dawn') o.startHour = span(CFG.DAWN_START, j);
    else if (kind === 'day') o.startHour = span(CFG.DAY_START, j);
    else if (kind === 'night') o.startHour = span(CFG.NIGHT_START, j);
    else o.startHour = CFG.SUNSET - (typeof f === 'number' ? f : span(CFG.SUNSET_AT, j) * L) / ph;
    o.kind = kind;
    return o;
  }
  function roll() {
    var r = WW.rand(), j = WW.rand();
    if (usePreview && P) { r = P.r; j = P.j; }
    usePreview = false;
    var o = plan(r, j), kind = o.kind;
    D.predawn = o.predawn; D.startHour = o.startHour;
    D.kind = kind;
    D.t0 = WW.time.now; D.recalled = false; D._fly = true; D._ll = null; D.lastLaunched = WW.stats.planesLaunched;
    setClock(D.pinHour != null ? D.pinHour : D.startHour);
    stats.rounds++; stats.kinds[kind]++;
  }
  WW.on('roundStart', roll);
  if (WW.roundRec) WW.roundRec.add('daylight', function () { return { p: P, use: usePreview, uh: D.userHour }; },
    function (d) { P = d.p || null; usePreview = !!d.use; D.userHour = d.uh == null ? null : d.uh; });   // the look-ahead copy rolls the same hour
  var SETUP_H = 15.5;   // setup without a preview (sim-only, Normandy): the golden afternoon
  var shown = null;     // the hour the setup sky shows (blends to the preview)
  function previewOn() { return !WW.simOnly && !scnClock() && D.force == null; }
  WW.on('setupStart', function () {
    D.kind = 'day'; D.predawn = false; D.startHour = SETUP_H;
    var key = (WW.terrain ? WW.terrain.seed : 0) + '|' + (WW.stats ? WW.stats.round : 0);
    if (!P || key !== pkey) reroll();   // a new map or a new round: a new roll (a ship placed or removed keeps it)
    pkey = key;
    if (!previewOn()) { shown = null; setClock(SETUP_H); return; }
    if (shown == null) { shown = D.previewHour(); setClock(shown); }   // first setup: no blend
  });
  function reroll(r, j) { P = { r: r == null ? Math.random() : r, j: j == null ? Math.random() : j }; }   // (r, j: tests)
  // in setup (main.js step): the sky eases to the preview hour along the short way round the clock, on wall time
  // (~0.6 s; setup is not sim, and previewOn() is false in sim-only pages)
  var wall = 0;
  function setupSky() {
    if (!previewOn()) return;
    var tgt = D.previewHour(), now = typeof performance !== 'undefined' ? performance.now() : 0, dt = wall ? Math.min(0.25, (now - wall) / 1000) : 0;
    wall = now;
    if (shown == null) shown = tgt;
    var d = ((tgt - shown) % 24 + 36) % 24 - 12;
    shown = Math.abs(d) < 0.02 ? tgt : shown + d * (1 - Math.exp(-6 * dt));
    setClock(((shown % 24) + 24) % 24);
  }
  // main.js startRound from setup: the clock back to plain setup's state first (the spawn and the roundStart handlers
  // before roll() see what they always saw), then roll() sets the round's hour (no frame drawn in between)
  function preRound() { D.kind = 'day'; D.predawn = false; D.startHour = SETUP_H; setClock(SETUP_H); }
  D.preRound = preRound; D.kindOfHour = kindOfHour; D.userHour = null;
  // the setup panel (ui.js): the round's start the Start button gives { hour, kind, predawn, random } (null: no preview)
  D.preview = function () {
    if (!previewOn()) return null;
    if (!P) reroll();
    var o = plan(P.r, P.j); o.random = D.userHour == null; return o;
  };
  D.previewHour = function () { var o = D.preview(); return o ? o.startHour : SETUP_H; };
  D.startFromPreview = function () { if (!P) reroll(); usePreview = true; };
  D.rerollPreview = reroll;
  D.setUserHour = function (h) { D.userHour = h == null || isNaN(+h) ? null : WW.clamp(+h, 0, 24) % 24; };

  // No launches after dusk: wrap WW.air.launch once (aircraft.js loads later). Callers already handle null.
  function wrapLaunch() {
    if (!WW.air || !WW.air.launch || WW.air.launch.night) return;
    var base = WW.air.launch;
    WW.air.launch = function () { if (!D.canFly()) { stats.blocked++; return null; } return base.apply(this, arguments); };
    WW.air.launch.night = true;
  }
  // The deck: a plane launched (queued below, taxiing, spotted) before the light failed does not take off into the dark.
  // Below FLY_MIN it is struck below again (back in the hangar) before its run; a take-off run that starts in the dark
  // is counted in launchesDark (sim_behaviour dark_launch: 0). Exempt: plane.nightOK (a captioned emergency launch).
  var DECK_GATE = true;   // ?nodeckgate (A/B): the old behaviour, the queued planes take off into the dark
  if (typeof location !== 'undefined' && /[?&]nodeckgate/.test(location.search)) DECK_GATE = false;
  function wrapDeck() {
    var A = WW.airDeck;
    if (!A || !A.takeoff || A.takeoff.night) return;
    var base = A.takeoff;
    A.takeoff = function (p, dt) {
      var before = onDeck(p);
      var r = base.apply(this, arguments);
      if (before && p.deckPh === 'run' && !D.canFly()) { if (p.nightOK) stats.nightExempt++; else stats.launchesDark++; }
      return r;
    };
    A.takeoff.night = true;
  }
  function onDeck(p) { var ph = p.deckPh; return ph === 'queued' || ph === 'rise' || ph === 'taxi' || ph === 'hold'; }
  function strikeBelow() {   // every step in the dark, before the planes move (main.js steps the clock first)
    var P = WW.world.planes;
    for (var i = 0; i < P.length; i++) {
      var p = P[i];
      if (!p.alive || p.removed || p.state !== 'takeoff' || p.nightOK || !onDeck(p) || !shipBorne(p) || !p.carrier.hangar) continue;
      p.carrier.hangar[p.kind] = (p.carrier.hangar[p.kind] || 0) + 1; p.alive = false; p.remove(); stats.struckBelow++;
    }
  }
  // carrier planes and catapult scouts (not the shore-based flying boats: air_flyingboats.js, base objects)
  function shipBorne(p) { return p.kind !== 'flyingboat' && p.carrier && p.carrier.stats && !p.carrier.base && !p.carrier.isBase; } // isBase: the island air base (island_base.js) is shore-based too
  // Recall: once below RECALL, every airborne carrier plane in transit (and fighters in a fight) turns for home;
  // bombers already in an attack finish it. Re-applied each step, so a plane that is sent out again is turned back.
  function recall() {
    var P = WW.world.planes;
    for (var i = 0; i < P.length; i++) {
      var p = P[i];
      if (!p.alive || p.removed || p.deathMode || !shipBorne(p)) continue;
      if (p.state === 'transit' || (p.state === 'attack' && p.kind === 'fighter')) {
        if (p.kind === 'scout') { if (p.state === 'transit') { p.state = 'return'; stats.recalls++; } continue; }
        p.state = 'return'; p.foe = null; p.nightRecall = true; stats.recalls++;
      }
    }
  }
  function update() {
    if (!WW.game) return;
    if (WW.game.state === 'setup') { setupSky(); return; }
    wrapLaunch(); wrapDeck();
    setClock(D.pinHour != null ? D.pinHour : D.hourAt(D.roundT()));   // pin / pinHour: test hooks (screenshots)
    if (WW.game.state !== 'battle') return;
    var wasFly = D._fly !== false; D._fly = D.canFly(); // a launch in the step before the light failed was still a daylight launch
    if (WW.stats.planesLaunched > D.lastLaunched && !D._fly && !wasFly) { // metric: ship-borne launches after dusk (carrier planes, catapult
      var L = WW.world.planes;                                     // scouts); shore-based flying boats fly at night ("Black Cats")
      for (var i = 0; i < L.length; i++) if (!L[i].nightSeen) { L[i].nightSeen = true; if (shipBorne(L[i])) stats.launchesDark++; }
    }
    if (D._fly || wasFly) for (var j = 0; j < WW.world.planes.length; j++) WW.world.planes[j].nightSeen = true;
    D.lastLaunched = WW.stats.planesLaunched;
    if (WW.daylight < RECALL || (WW.weather && WW.weather.noFly)) { if (!D.recalled) D.recalled = true; recall(); }
    if (DECK_GATE && !D._fly) strikeBelow();
  }
  // night torpedo attacks (metrics): ship-fired spreads (one per ship per 2 s) while daylight < 0.35
  var lastSpread = new Map();
  WW.on('roundStart', function () { lastSpread.clear(); });
  WW.on('weaponDropped', function (e) {
    var o = e && e.plane;
    if (!e || e.kind !== 'torpedo' || !o || !o.stats || WW.daylight >= 0.35) return;
    var t = lastSpread.get(o.id);
    if (t !== undefined && WW.time.now - t < 2) return;
    lastSpread.set(o.id, WW.time.now);
    stats.nightTorps[o.nation] = (stats.nightTorps[o.nation] || 0) + 1;
  });
})();
