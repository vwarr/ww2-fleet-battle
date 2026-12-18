// Fast, deterministic carrier command regressions. Use the real game, with
// controlled reports so a scout's random route cannot mask a command error.
const assert = require('node:assert/strict');
require('./node_env').boot({ consoleError: m => { throw Error(m); } });
const { game, world, fleetCmd: cmd, intel } = WW;
const cv = 'carrier', dd = 'destroyer', ca = 'cruiser';
const us = () => cmd.side('USN');
const order = q => cmd.order(q);
const clock = t => { WW.time.now = game.roundTime = t; };
function tick(t) { clock(t); cmd.update(cmd.TICK); }

let ships, planes;
function report(unit, type = unit.type) {
  return { unit, reportedType: type, x: unit.x, z: unit.z, heading: 0, speed: 0, seenAt: WW.time.now };
}
function reports(list, nation, opts) {
  const age = opts && opts.fresh;
  return nation !== 'USN' ? [] : list.filter(c => !age || intel.age(c) <= (age === true ? intel.T.FRESH : age));
}
intel.enemyShips = (n, opts) => reports(ships, n, opts);
intel.enemyPlanes = (n, opts) => reports(planes, n, opts || { fresh: true });
intel.known = (n, u) => n === 'USN' && ships.find(c => c.unit === u);
intel.visible = (n, u, age = intel.T.FRESH) => intel.age(intel.known(n, u)) <= age;
// Exercise the commander without a pause to replace the flagship after a loss.
WW.admirals.before = () => false;
WW.admirals.after = () => {};
function start(ours, theirs = [cv, dd], light = 'day', weather = 'clear') {
  ships = []; planes = [];
  WW.seedRandom(17);
  WW.dayNight.force = light; WW.weather.force = weather;
  game.baseChoice = 'none'; game.noRetire = false;
  game.composition = [ours, theirs].flatMap((types, side) => types.map((type, i) =>
    ({ type, nation: side ? 'IJN' : 'USN', x: side ? 2200 : 200, z: 200 + i * 110 })));
  clock(0); game.startRound(); tick(2);
  return world.ships;
}
function waveWithBomber(deck, target, kind = 'dive') {
  const w = WW.strike.newWave(deck, target, [{ kind, target }]);
  const p = { kind, alive: true, ordnance: true, pt: WW.planeType(kind, deck.nation),
    carrier: deck, target, state: 'transit', nation: deck.nation, fuel: 200, fly(x, z, y) { this.desiredY = y; } };
  assert.ok(WW.strike.committed(deck.nation, target));
  WW.strike.formation(p, 0.05);
  assert.ok(p.wave === w && WW.strike.forming(deck));
  return { w, p };
}

// A force with no battle line keeps a fixed operating area. Losing one
// escort frees its station for a replacement, even before the next search.
{
  const [a, b, c, d, ...rest] = start([cv, cv, cv, cv, dd, dd, dd, dd, dd]);
  const decks = [a, b, c, d], escorts = rest.slice(0, 5);
  const centres = decks.map(q => order(q).sz);
  assert.equal(new Set(centres).size, 4);
  for (const q of decks) q.z += 90;
  tick(4);
  assert.deepEqual(decks.map(q => order(q).sz), centres);
  const hurt = escorts.find(q => order(q).guard);
  hurt.hp = hurt.maxHp / 4;
  tick(6);
  assert.equal(order(hurt).role, 'withdraw');
  const guards = escorts.map(order).filter(o => o.guard);
  assert.equal(guards.length, 4);
  for (const q of decks) assert.ok(guards.some(o => o.ringCv === q));
  a.deckOut = { perm: true };
  hurt.alive = false;
  escorts.find(q => q !== hurt).alive = false;
  tick(8);
  assert.equal(order(a).role, 'withdraw');
  for (const q of [b, c, d]) assert.ok(escorts.some(e => order(e)?.guard && order(e).ringCv === q));
}

// Each surface force waits for its own carrier strike. A shore aircraft,
// a lone searcher and the other side's strike cannot release it.
{
  const [deck, , enemy] = start([cv, dd]);
  clock(95);
  const drop = (carrier, opp) => WW.emit('weaponDropped', { plane: { kind: 'dive', nation: carrier.nation, carrier, opp } });
  drop({ nation: 'USN', isBase: true });
  drop(deck, 'scout');
  drop(enemy);
  tick(135);
  assert.equal(us().airWar, true);
  assert.equal(cmd.side('IJN').airWar, false);
  drop(deck); tick(170);
  assert.equal(us().airWar, false);
}

// Once the surface group has gone ahead, a carrier resuming operations
// cannot drag the formation back to its departure point.
{
  const [deck] = start([cv, dd, ca]);
  assert.equal(us().airWar, true);
  const hangar = deck.hangar;
  deck.hangar = { fighter: 0, dive: 0, torpedo: 0 };
  tick(75);
  assert.equal(us().holdEnd, 75);
  deck.hangar = hangar;
  tick(83);
  assert.equal(us().airWar, false);
}

// The order, the forming strike and the deck's launch hold use one picture.
{
  const [a, b, ship, other, picket] = start([cv, cv], [ca, cv, dd]);
  b.z = a.z + 400;
  other.x = a.x + 600;
  ships = [report(other, ca), report(ship, cv)];
  const raid = { kind: 'dive', x: a.x + 70, z: a.z, alive: true, ordnance: true };
  planes = [report(raid)];
  tick(4);
  assert.ok(cmd.strikeOrder(a).target === ship);
  assert.equal(cmd.strikeOrder(a).hold, true);
  assert.equal(cmd.strikeOrder(b).hold, false);
  const wave = { carrier: a, nation: a.nation, target: other, members: [] };
  WW.airBoss.formTarget(wave);
  assert.ok(wave.target === ship);
  raid.ordnance = false;
  ships = [report(ship), report(other)];
  tick(6);
  assert.ok(!us().foeCV.has(ship.id) && us().foeSeen.has(ship.id));
  assert.ok(cmd.strikeOrder(a).target === other);
  picket.x = a.x + 100; picket.z = a.z;
  clock(14);
  ships = [report(other), report(picket)];
  planes = [report(raid)];
  tick(14);
  assert.ok(cmd.strikeOrder(a).target === picket);
  assert.equal(cmd.strikeOrder(a).hold, false);
  assert.ok(cmd.strikeOrder(b).target === other);
}

// Two equally good reports give two assignments. A stale one doesn't
// pull either a new launch or a forming group off a current report.
{
  const [a, b, x, y] = start([cv, cv], [cv, cv]);
  ships = [report(x), report(y)];
  tick(4);
  assert.ok(cmd.strikeOrder(a).target !== cmd.strikeOrder(b).target);
  const wave = { carrier: a, nation: a.nation, target: x, members: [] };
  clock(60);
  ships[1] = report(y);
  tick(60);
  WW.airBoss.formTarget(wave);
  assert.ok(wave.target === y && cmd.strikeOrder(b).target === y);

  const quiet = WW.airOps.capWanted(a);
  planes = [report({ kind: 'dive', alive: true, ordnance: false, x: a.x + 75, z: a.z })];
  clock(61);
  assert.equal(WW.airOps.capWanted(a), quiet);
  clock(62);
  planes = Array.from({ length: 20 }, () => report({ kind: 'dive', alive: true, ordnance: true, x: a.x + 75, z: a.z }));
  const shared = WW.airOps.capWanted(a);
  b.z += 500;
  assert.ok(quiet < shared && shared < WW.airOps.capWanted(a));
}

// A surviving screen saw a raid but never sighted the enemy carrier. Let
// the last counterstrike finish before withdrawing from the air battle.
{
  const [deck, , enemy] = start([cv, dd]);
  clock(100);
  planes = [report({ kind: 'dive', alive: true, ordnance: true, x: deck.x + 60, z: deck.z })];
  tick(100);
  deck.alive = false;
  const p = { alive: true, carrier: deck, kind: 'dive', ordnance: true, nation: deck.nation, state: 'transit', target: enemy };
  world.planes.push(p);
  tick(110);
  assert.equal(us().brokenAt, 0);
  p.state = 'return';
  tick(120);
  assert.equal(us().posture, 'withdraw');
  assert.equal(us().screenRetiring, true);
  world.planes.pop();
}

// Aircraft that can fly again or have already joined a strike count towards
// holding the line. A landing queue, scouts and empty bombers do not.
{
  const [deck, , target] = start([cv, dd]);
  deck.hangar.dive = 1;
  deck.hangar.torpedo = 0;
  deck.rearm = [{ kind: 'torpedo' }, { kind: 'fighter' }];
  const bomber = { alive: true, kind: 'dive', carrier: deck, target, ordnance: true, state: 'transit' };
  const group = [{}, { state: 'takeoff' }, { state: 'attack' }, { search: true },
    { ordnance: false }, { state: 'landing' }, { state: 'return' }];
  world.planes.push(...group.map(p => ({ ...bomber, ...p })));
  assert.equal(cmd.airGroup(deck), 9);
  assert.equal(cmd.airGroup(deck, true), 5);
  assert.equal(WW.fleetResolve.striking(us()), false);
  deck.hangar.torpedo = 20;
  assert.equal(WW.fleetResolve.striking(us()), true);
  deck.ai.led = { mauled: true };
  assert.equal(WW.fleetResolve.striking(us()), false);
  world.planes.splice(-group.length);
}

// A distant picket gets one small flight. Recalling it frees the deck and
// the contact. An immediate threat to the carrier warrants a larger response.
{
  const [deck, picket] = start([cv], [dd]);
  ships = [report(picket)];
  tick(4);
  const load = () => WW.staff.size(deck, picket, { nd: 12, nt: 10, esc: 10 });
  const small = load();
  assert.equal(small.nd + small.nt, 6);
  assert.equal(small.esc, 2);
  const { p } = waveWithBomber(deck, picket);
  p.state = 'return';
  assert.equal(WW.strike.committed(deck.nation, picket), false);
  assert.equal(WW.strike.forming(deck), false);
  picket.x = deck.x + 110;
  ships = [report(picket)];
  tick(6);
  const urgent = load();
  assert.ok(urgent.nd + urgent.nt > 6);
}

// No daylight, no contacts. Surface patrols approach the same stretch of
// water, then sweep. A pursuit ends once its last usable plot has expired.
{
  const [, enemy] = start([ca], [cv, dd, dd], 'night');
  assert.equal(WW.dayNight.canFly(), false);
  tick(55);
  const a = us().barrier, b = cmd.side('IJN').barrier;
  assert.equal(a.z, WW.cfg.MAP_H / 2);
  assert.equal(b.z, a.z);
  assert.equal(b.x - a.x, 2 * WW.cfg.L);
  clock(100);
  ships = [report(enemy)];
  tick(100);
  assert.equal(us().posture, 'pursue');
  tick(222);
  assert.equal(us().posture, 'search');
  assert.equal(us().enemyCentre, null);
  ships = [];
  tick(240);
  assert.ok(us().barrier);
}

// The destroyer sweeping the night patrol line is its own guide. Only
// a real battle line puts the screen ahead of the formation centre.
{
  const [deck, guard, picket] = start([cv, dd, dd], ['battleship', ca, ca], 'night');
  tick(54);
  assert.ok(us().barrier);
  assert.ok(order(guard).ringCv === deck);
  assert.equal(order(picket).ff, 0);
  assert.equal(order(picket).fl, 0);
  const [, screen] = start([ca, dd], [ca]);
  assert.equal(order(screen).ff, us().doctrine.screenAhead);
}

// Once flying stops, the heavy escorts can rejoin the battle line without
// leaving a deck unguarded. The group reforms before the next flying period.
{
  const force = [cv, 'battleship', 'battleship', ca, ca, dd, dd, dd];
  const [deck] = start(force, [ca], 'night');
  const guards = () => us().groups.carrier.members.filter(q => order(q).role === 'escort');
  assert.deepEqual(guards().map(q => q.type), [dd]);
  assert.ok(order(guards()[0]).ringCv === deck);
  assert.equal(us().groups.main.members.length, 4);
  const night = WW.nightPlan.night;
  WW.nightPlan.night = () => false;
  tick(6);
  WW.nightPlan.night = night;
  assert.ok(guards().some(q => q.type === ca));
  assert.equal(guards().filter(q => order(q).guard).length, 1);
}

// Carrier guards alone wait for dawn. Once the last independent ship has
// gone, allow a dusk battle to end after the last raid and the quiet period.
{
  start([cv, ca], [cv, ca], 'night');
  assert.ok(WW.dayNight.predawn);
  WW.endgame.update(21);
  assert.ok(!WW.endgame.nightOut());
  const [deck, , line] = start([cv, dd, ca], [cv, dd], 'night');
  assert.ok(!WW.dayNight.predawn);
  WW.endgame.update(21);
  assert.ok(!WW.endgame.nightOut());
  line.alive = false;
  tick(8);
  assert.equal(us().nightMode, 'stand');
  const p = WW.air.launch(deck, 'dive');
  p.state = 'transit';
  WW.endgame.update(21);
  assert.ok(!WW.endgame.nightOut());
  p.state = 'return';
  game.lastHit = game.roundTime;
  WW.endgame.update(21);
  assert.ok(!WW.endgame.nightOut());
  tick(40);
  WW.endgame.update(21);
  assert.ok(WW.endgame.nightOut());
}

// Daylight alone cannot launch an air group in a typhoon.
{
  start([cv, dd, ca, ca], [cv, dd], 'day', 'typhoon');
  assert.equal(WW.weather.noFly, true);
  assert.equal(us().held, false);
  assert.equal(us().airWar, false);
  assert.equal(us().groups.main.members.length, 2);
}

// The initial search favors the enemy half. Once that preference fades,
// the scout can check a nearby sector. An active claim still takes priority.
{
  const [deck] = start([cv, dd]);
  const W = WW.cfg.MAP_W, z = deck.z;
  const scout = { alive: true, kind: 'dive', nation: deck.nation, state: 'transit' };
  const pick = p => WW.search.claim(deck.nation, p, deck.x, z).k;
  us().sectors = [{ x: W * 0.25, z, prio: 0 }, { x: W * 0.75, z, prio: 60 }];
  assert.equal(pick(scout), 1);
  WW.search.release(scout);
  us().sectors[1].prio = 0;
  assert.equal(pick(scout), 0);
  assert.equal(pick({ ...scout }), 1);
}

// After prolonged loss of contact one flight checks farther out. The next
// one can check nearby even with another distant sector still available.
{
  const [deck] = start([cv, dd]);
  tick(110);
  assert.ok(us().sweep);
  const W = WW.cfg.MAP_W;
  const scout = { alive: true, kind: 'dive', search: true, nation: deck.nation, state: 'transit' };
  us().sectors = [[0.1, 500], [0.65, 0], [0.65, 500]].map(([d, dz]) =>
    ({ x: deck.x + d * W, z: deck.z + dz, prio: 100 }));
  const pick = q => WW.search.claim(deck.nation, q, deck.x, deck.z).k;
  assert.equal(pick(scout), 1);
  const second = { ...scout };
  assert.equal(pick(second), 0);
  // A new report can still outweigh range.
  WW.search.release(scout);
  WW.search.release(second);
  us().sectors[0].prio += 80;
  assert.equal(pick(scout), 0);
}

// A scout flying along either chart edge can still sweep across open water.
{
  const [deck] = start([cv, dd]);
  tick(110);
  for (const [z, id, sign] of [[25, 2, 1], [WW.cfg.MAP_H - 25, 1, -1]]) {
    const scout = { alive: true, id, kind: 'dive', search: true, nation: deck.nation,
      carrier: deck, x: deck.x, z, state: 'transit' };
    us().sectors = [{ x: deck.x + 400, z, prio: 0 }];
    const [, end, leg] = WW.search.legs(scout);
    assert.ok((leg.z - end.z) * sign > 100);
    WW.search.release(scout);
  }
}

// Search aircraft in the landing pattern no longer occupy a search slot.
{
  const [deck] = start([cv, dd]);
  world.planes.push({ alive: true, kind: 'dive', nation: deck.nation, carrier: deck, search: true, state: 'landing' });
  clock(50);
  WW.search.plan(deck, 1);
  assert.ok(deck.ai.queue.some(q => q.search));
  world.planes.pop();
  deck.hp = deck.maxHp / 4;
  deck.ai.queue.length = 0;
  tick(60);
  WW.search.plan(deck, 10);
  assert.ok(!deck.ai.queue.some(q => q.search));
}

// Queued flights on other decks also occupy a place in the search fan.
{
  const decks = start([cv, cv, cv, cv]).slice(0, 4);
  clock(50);
  for (const q of decks) WW.search.plan(q, 1);
  assert.equal(decks.flatMap(q => q.ai.queue).filter(q => q.search).length, 3);
}

// A departing wave still flies after losing its carrier. A stale plot alone
// cannot put it into attack mode, even after the report leaves the table.
{
  const [deck, , target] = start([cv, dd]);
  ships = [report(target)];
  const { w, p } = waveWithBomber(deck, target);
  w.go = true; w.x = target.x - 30; w.z = target.z; w.dT = 30;
  deck.alive = false;
  assert.equal(WW.airFlight.orphan(p), true);
  assert.equal(p.state, 'transit');
  target.z += 400;
  ships = [];
  clock(200);
  assert.equal(WW.strike.formation(p, 0.05), true);
  assert.ok(w.dT < 40);
  clock(201); WW.strike.formation(p, 0.05);
  assert.equal(p.sk, 'form');
  clock(220); WW.strike.formation(p, 0.05);
  assert.equal(p.state, 'return');
}

// A plotted position is enough to descend in formation. Only a sighting
// permits a break into the attack. Level bombers stay at cruise altitude.
{
  const [deck, target] = start([cv]);
  ships = [report(target)];
  const { w, p } = waveWithBomber(deck, target, 'torpedo');
  Object.assign(w, { go: true, x: target.x - 130, z: target.z, dT: 130 });
  clock(60);
  assert.equal(WW.strike.formation(p, 0.05), true);
  assert.ok(p.desiredY >= 6 && p.desiredY < 12 && p.sk === 'form');
  p.level = true;
  clock(60.05);
  assert.equal(WW.strike.formation(p, 0.05), true);
  assert.equal(p.desiredY, p.pt.alt);
  p.level = false;
  ships = [report(target)];
  clock(60.1);
  assert.equal(WW.strike.formation(p, 0.05), false);
  assert.equal(p.sk, 'atk');
}

// The second load can lose its leader and still pick up a fresh report.
// Recompute range before any plane breaks away from the new formation.
{
  const [deck, target, replacement] = start([cv], [ca, cv]);
  ships = [report(target)];
  const { w, p } = waveWithBomber(deck, target);
  w.go = true; w.x = target.x - 30; w.z = target.z; w.dT = 30;
  w.lead = { target, dT: 600, members: [{ alive: false }] };
  replacement.x = w.x + 45; replacement.z = w.z;
  clock(90);
  ships = [report(replacement)];
  assert.equal(WW.strike.formation(p, 0.05), true);
  assert.equal(w.lead, null);
  assert.ok(w.target === replacement && p.target === replacement);
  assert.equal(p.sk, 'form');
  clock(90.05);
  assert.equal(WW.strike.formation(p, 0.05), false);
  assert.equal(p.sk, 'atk');
}
// A delayed deck opening is not time spent forming up. The first aircraft
// to clear the deck must still wait for the rest of its flight.
{
  const [deck, target] = start([cv], [cv]);
  const w = WW.strike.newWave(deck, target, [{ kind: 'dive', target }, { kind: 'dive', target }]);
  clock(105);
  ships = [report(target)];
  const p = WW.air.launch(deck, 'dive', target);
  p.state = 'transit'; p.deckPh = null;
  WW.strike.formation(p, 0.05);
  assert.equal(w.pendN, 1);
  assert.equal(w.t1, 105);
  assert.equal(w.go, false);
}

// Two decks seeing the same destroyer share one alert. While the deck is
// busy the report expires. Only a plane still below goes back into stock.
{
  const [deck, sister, escort, threat] = start([cv, cv, dd], [dd]);
  threat.x = escort.x - 80; threat.z = escort.z;
  ships = [report(threat)];
  for (const c of [deck, sister]) {
    Object.assign(c.ai, { strikeT: 200, capT: 200, launchT: 200 });
    WW.airOps.plan(c, 1);
  }
  const queue = deck.ai.queue;
  assert.equal(queue.filter(q => q.alert).length, 4);
  assert.ok(!sister.ai.queue.some(q => q.alert));
  const stock = deck.hangar.dive;
  function draw() {
    const q = queue.shift();
    const p = WW.air.launch(deck, q.kind, q.target);
    WW.airAlert.launched(p, q);
    return p;
  }
  const taxi = draw(), below = draw();
  taxi.deckPh = 'taxi';
  assert.ok(WW.airBoss.strikeBusy(deck));
  assert.equal(deck.hangar.dive, stock - 2);
  clock(11);
  WW.airOps.plan(deck, 1);
  assert.ok(!queue.some(q => q.alert));
  assert.ok(below.removed && !deck._deck.launchers.includes(below));
  assert.ok(taxi.alive && WW.airBoss.strikeBusy(deck));
  taxi.state = 'transit'; taxi.deckPh = null;
  WW.airOps.plan(deck, 1);
  assert.equal(deck.hangar.dive, stock - 1);
  assert.ok(taxi.alive && !WW.airBoss.strikeBusy(deck));
  // A fresh report out of reach also cancels an alert, even during cooldown.
  const strike = { kind: 'dive', target: threat };
  queue.push(strike, { ...strike, alert: true });
  ships = [{ ...report(threat), x: deck.x + 700 }];
  WW.airOps.plan(deck, 1);
  assert.ok(queue.includes(strike) && !queue.some(q => q.alert));
}

// When a recovery splits a launch, delayed planes reassemble. A cancelled
// order and a separate alert must not create phantom assembly slots.
{
  const [deck, target] = start([cv], [cv]);
  const queue = deck.ai.queue;
  for (let i = 0; i < 5; i++) queue.push({ kind: 'dive', target });
  const first = WW.strike.newWave(deck, target, queue);
  function launch() {
    const q = queue.shift();
    return WW.air.launch(deck, q.kind, q.target);
  }
  const lead = launch();
  lead.state = 'transit'; lead.deckPh = null;
  clock(3);
  WW.strike.formation(lead, 0.05);
  const delayed = launch();
  queue.pop();
  queue.push({ kind: 'dive', target, alert: true });
  clock(42);
  WW.strike.formation(lead, 0.05);
  assert.ok(first.go);
  const rest = WW.strike._waves().find(w => !w.go);
  assert.ok(rest && rest.n0 === 3);
  assert.equal(rest.first, false);
  delayed.state = 'transit'; delayed.deckPh = null;
  clock(50);
  WW.strike.formation(delayed, 0.05);
  assert.ok(delayed.wave === rest && rest.pendN === 2);
}

// A formed load can leave a pair for the next launch window. Missing
// escorts don't prevent it, but the last plane off the bow gets to join.
{
  const [deck, target] = start([cv], [cv]);
  ships = [report(target)];
  const D = WW.airDeck.deck(deck), queue = deck.ai.queue;
  for (let i = 0; i < 10; i++) queue.push({ kind: 'dive', target });
  for (let i = 0; i < 4; i++) queue.push({ kind: 'fighter', target });
  const w = WW.strike.newWave(deck, target, queue);
  queue.splice(10); // fighters recalled to the carrier
  const launch = () => {
    const p = WW.air.launch(deck, queue.shift().kind, target);
    p.state = 'transit'; p.deckPh = null;
    WW.strike.formation(p, 0.05);
    return p;
  };
  clock(3);
  const group = Array.from({ length: 7 }, launch);
  const assemble = t => {
    clock(t);
    for (const p of group) p.slotD = 0;
    WW.strike.formation(group[0], 0.05);
  };
  D.mode = 'recover'; D.modeT = 3;
  assemble(4);
  assert.equal(w.go, false);
  D.mode = 'launch';
  group.push(launch());
  assemble(5);
  assert.equal(w.go, false);
  D.mode = 'recover'; D.modeT = 6;
  assemble(6);
  assert.equal(w.go, false);
  assemble(6.05);
  assert.ok(w.go && w.why === 'window');
  assert.equal(w.members.length, 8);
  const rest = WW.strike._waves().find(q => !q.go);
  assert.ok(rest && rest.pendN === 2 && rest.n0 === 2);
  assert.ok(launch().wave === rest && launch().wave === rest);
}

// Aircraft pulling out or waiting in a busy landing pattern need space
// before the staff can prepare the next deck load.
{
  const [deck, target] = start([cv], [cv]);
  ships = [report(target)];
  const D = WW.airDeck.deck(deck);
  const next = () => WW.staff.size(deck, target, { nd: 8, nt: 8, esc: 4 });
  const flight = Array.from({ length: 12 }, () => ({ kind: 'dive', carrier: deck, alive: true,
    state: 'attack', target, ordnance: false }));
  world.planes.push(...flight);
  assert.equal(next(), null);
  flight.slice(3).forEach(p => { p.alive = false; });
  for (const p of flight.slice(0, 3)) { p.state = 'landing'; D.lq.push(p); }
  D.mode = 'recover';
  assert.equal(next(), null);
  D.lq.shift().alive = false;
  assert.ok(next());
  world.planes.splice(-flight.length);
}

// A deck under repair with room to hold can take a plane earlier than
// a crowded alternate. Once space opens, the plane keeps its arrival time.
{
  const [own, alt] = start([cv, cv]);
  const a = WW.airDeck.deck(own), b = WW.airDeck.deck(alt);
  const p = WW.air.launch(own, 'fighter');
  Object.assign(p, { state: 'landing', deckPh: 'marshal', mTrack: 2, qKey: 1, lqT: 1, fuel: 200 });
  a.lq.push(p);
  own.deckOut = { until: WW.time.now + 60, t0: WW.time.now, perm: false };
  b.lq.push(...Array.from({ length: 12 }, () => ({ deckPh: 'marshal' })));
  WW.shipDeck.update(1);
  assert.ok(p.carrier === own && a.lq.includes(p));
  b.lq.length = 0;
  WW.shipDeck.update(1);
  assert.ok(p.carrier === alt && !a.lq.includes(p));
  assert.equal(p.mTrack, undefined);
  assert.equal(p.state, 'return');
  assert.equal(p.qKey, 1);
}

// A deck with a constant stream of departures must stop admitting new taxis
// and give a waiting flight a turn. The last plane already taxiing goes first.
{
  const [deck] = start([cv]);
  const inbound = WW.air.launch(deck, 'dive');
  const active = WW.air.launch(deck, 'fighter');
  const next = WW.air.launch(deck, 'fighter');
  const D = deck._deck;
  Object.assign(inbound, { state: 'landing', deckPh: 'marshal', qKey: 2, lqT: 2 });
  D.lq.push(inbound);
  active.deckPh = 'taxi';
  D.mode = 'launch'; D.winT = 25;
  clock(60);
  WW.airDeck.update(0.05);
  assert.equal(D.mode, 'launch');
  assert.equal(D.closing, true);
  active.state = 'transit'; active.deckPh = null;
  WW.airDeck.takeoff(next, 0.05);
  assert.equal(next.deckPh, 'queued');
  WW.airDeck.update(0.05);
  assert.equal(D.mode, 'recover');
  assert.equal(D.closing, false);
}

// The near aircraft fits between the deck and a long approach. Keep the
// next arrival out until the slot opens, even after the call interval.
{
  const [deck] = start([cv]);
  Object.assign(deck, { heading: 0, speed: 4, turnRate: 0 });
  const D = WW.airDeck.deck(deck);
  D.mode = 'recover';
  const arrival = (x, z, phase) => ({ carrier: deck, kind: 'dive', state: 'landing', alive: true, deckPh: phase,
    x: deck.x + x, z: deck.z + z, heading: 0, lqT: 1, qKey: 1, fuel: 90 });
  const first = arrival(-120, 28, 'marshal'), next = arrival(-121, 28, 'marshal');
  D.lq.push(arrival(-244, 7, 'app'), first, next);
  WW.airDeck.sequence(D);
  assert.equal(first.deckPh, 'app');
  clock(5);
  WW.airDeck.sequence(D);
  assert.equal(next.deckPh, 'marshal');
}

// Fly a whole returning group onto a moving deck. Count planes sharing the
// same patch of sky regardless of height, including those changing tracks.
{
  const [deck, target] = start([cv], [cv]);
  Object.assign(deck, { x: 700, z: 650, speed: 4.5, heading: 0, turnRate: 0 });
  const flight = Array.from({ length: 24 }, (_, i) => {
    const p = WW.air.launch(deck, ['fighter', 'dive', 'torpedo'][i % 3]);
    p.dropped(); p.fold = 0; WW.airDeck.unfold(p.model);
    Object.assign(p, { state: 'return', deckPh: null, heading: Math.PI, speed: 23,
      x: deck.x + 76 - i % 6 * 5, z: deck.z + Math.floor(i / 6) * 9 + i % 6 * 3, y: 24 });
    return p;
  });
  const D = deck._deck;
  let samples = 0, stacked = 0;
  for (let i = 1; i <= 4000 && flight.some(p => !p.removed); i++) {
    clock(2 + i * 0.05);
    deck.x += deck.speed * 0.05;
    WW.air.update(0.05);
    if (i === 400) {
      ships = [report(target)];
      assert.ok(D.lq.length >= 20);
      assert.equal(WW.staff.size(deck, target, { nd: 8, nt: 8, esc: 4 }), null);
    }
    if (i % 4) continue;
    const holding = D.lq.filter(q => q.deckPh === 'marshal');
    for (const p of holding) {
      const near = holding.filter(q => q !== p && WW.dist2(q.x, q.z, p.x, p.z) < 25);
      samples++;
      if (near.length >= 2) stacked++;
    }
  }
  assert.ok(samples > 1000 && stacked / samples < 0.05);
  assert.equal(WW.stats.planesLanded, flight.length);
  assert.ok(flight.every(p => p.removed));
}

// A calm pilot keeps the payload through the descent, a momentary level-off
// and the projected splash point reaching the cue early.
{
  const [deck, ship] = start([cv], [cv]);
  ship.heading = Math.PI / 2; ship.speed = 0;
  ships = [report(ship)];
  const p = WW.air.launch(deck, 'torpedo', ship);
  Object.assign(p, { wave: null, state: 'attack', deckPh: null, phase: 'run', hasty: 0,
    skimT: 0, dropR: 90, x: ship.x - 86, z: ship.z, y: 4, vy: -7, heading: 0, speed: 20 });
  const releases = [];
  WW.on('weaponDropped', e => { if (e.plane === p) releases.push(e.proj); });
  const step = () => WW.strike.torp(p, 0.05);
  step();
  assert.ok(p.ordnance);
  p.y = 1.8; p.vy = 0;
  for (let i = 0; i < 8; i++) step();
  assert.ok(p.ordnance);
  p.x = ship.x - 95;
  for (let i = 0; i < 12; i++) step();
  assert.ok(p.ordnance);
  p.x = ship.x - 89;
  step();
  assert.equal(releases.length, 1);
  assert.ok(releases[0].fall && releases[0].y > 0);
  assert.ok(!p.ordnance && !p.payload?.visible);
  assert.equal(p.phase, 'out');
  const late = WW.air.launch(deck, 'torpedo', ship);
  Object.assign(late, { wave: null, state: 'attack', deckPh: null, phase: 'run', hasty: 0,
    skimT: 1, dropR: 90, x: ship.x - 59, z: ship.z, y: 1.8, vy: 0, heading: 0, speed: 20 });
  WW.strike.torp(late, 0.05);
  assert.ok(late.phase === 'out' && late.ordnance);
}

// A pilot who sights the ship inside the early cue can still descend and
// release. High, outbound and point-blank arrivals need another approach.
{
  const [deck, ship] = start([cv], [cv]);
  ship.heading = Math.PI / 2; ship.speed = 0;
  ships = [report(ship)];
  const pressure = WW.intercept.pressure;
  WW.intercept.pressure = () => 1;
  try {
    for (const [range, y, heading, go] of [[140, 8, 0, true], [105, 8, 0, true],
      [55, 2, 0, false], [140, 30, 0, false], [140, 8, Math.PI, false]]) {
      const p = WW.air.launch(deck, 'torpedo', ship);
      Object.assign(p, { wave: null, state: 'transit', deckPh: null, phase: null,
        x: ship.x - range, z: ship.z, y, vy: 0, heading, speed: 20 });
      WW.strike.torp(p, 0.05);
      assert.equal(p.phase === 'run', go);
      assert.equal(p.ext, !go);
      assert.ok(p.ordnance);
      if (range === 105) {
        assert.ok(p.rushed && p.hd(ship) < p.dropR);
        p.runE = 0;
        for (let i = 0; i < 40 && p.phase === 'run'; i++) {
          p.integrate(0.05);
          WW.strike.torp(p, 0.05);
        }
        assert.ok(!p.ordnance && p.phase === 'out' && p.hd(ship) >= p.dropR - 45);
      }
    }
  } finally { WW.intercept.pressure = pressure; }
}

// A rattled leader and a calm wingman turn in together. Only the first
// should rush the release. A third pilot gets one last chance on being lost.
{
  const [deck, ship] = start([cv], [cv]);
  ship.heading = Math.PI / 2; ship.speed = 0;
  ships = [report(ship)];
  const flight = Array.from({ length: 3 }, () => {
    const p = WW.air.launch(deck, 'torpedo', ship);
    return Object.assign(p, { wave: null, state: 'transit', deckPh: null, phase: null,
      x: ship.x - 215, z: ship.z, y: 6, vy: 0, heading: 0, speed: 20 });
  });
  const [lead, wing, lost] = flight, pressure = WW.intercept.pressure;
  const step = p => WW.strike.torp(p, 0.05);
  WW.intercept.pressure = p => p === lead ? 1 : 0;
  try { flight.forEach(step); } finally { WW.intercept.pressure = pressure; }
  assert.ok(flight.every(p => p.phase === 'run'));
  assert.ok(lead.rushed && !wing.rushed && !lost.rushed);
  assert.ok(lead.dropR > wing.dropR);
  const drops = [];
  WW.on('weaponDropped', e => { if (flight.includes(e.plane)) drops.push(e); });
  for (const p of flight) {
    Object.assign(p, { x: ship.x - lead.dropR + 1, y: 4, vy: -7, runE: 0 });
    step(p);
    assert.ok(p.ordnance);
    p.y = 2.4; p.vy = -1;
  }
  step(lead);
  assert.ok(!lead.ordnance && lead.skimT < 0.5);
  wing.x = ship.x - wing.dropR + 1;
  step(wing);
  assert.ok(wing.ordnance);
  assert.ok(lost.hd(ship) > lost.dropR);
  lost.shotDown();
  assert.equal(drops.length, 2);
  assert.ok(drops[0].plane === lead && drops[1].plane === lost && drops[1].proj.stricken);
  assert.ok(drops.every(e => e.proj.fall && e.proj.y > 0 && !e.plane.ordnance));
}
process.stdout.write('Carrier group checks passed.\n');
