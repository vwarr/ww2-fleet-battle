// Exercise the real camera with a quiet fleet and a controlled look-ahead log.
// No renderer, wall-clock waits or dependence on a particular battle outcome.
'use strict';
const assert = require('node:assert/strict');
const errors = [];
Math.random = () => 0.42;
require('./node_env').boot({ consoleError: e => errors.push(e) });
const { cam, game, camera, world } = WW;
const doc = global.document;
global.document = undefined; // no canvas for the dissolve
cam.init();
global.document = doc;
WW.seedRandom(5);
game.composition = [
  { type: 'carrier', nation: 'USN', x: 100, z: 680 },
  { type: 'destroyer', nation: 'USN', x: 160, z: 740 },
  { type: 'battleship', nation: 'IJN', x: 2300, z: 690 }
];
game.startRound({ keepMap: true });
const [cv, escort, bb] = world.ships;
const state = WW.randState();
cam.update(0);
const wide = cam._shot(), pos = camera.position.clone(), rotation = camera.quaternion.clone();
assert.equal(wide.kind, 'wide');
assert.ok(wide.anchor === cv || wide.anchor === bb);
for (let i = 0; i < 120; i++) {
  for (const ship of [cv, escort, bb]) ship.x += Math.cos(ship.heading) * 0.05;
  cam.update(1 / 30);
  assert.ok(cam._shot() === wide);
  assert.ok(pos.distanceTo(camera.position) < 1e-6);
  assert.ok(rotation.angleTo(camera.quaternion) < 1e-6);
  const { x, y, z } = new THREE.Vector3(wide.anchor.x, 2, wide.anchor.z).project(camera);
  assert.ok(Math.abs(x) < 0.85 && Math.abs(y) < 0.8 && z < 1);
}
cam.update(wide.dur);
assert.ok(cam._shot().subj === wide.anchor);
assert.equal(cam._shot().kind, 'low');
assert.equal(cam._shot().side, wide.side);

// A carrier deck explosion and a simultaneous bombardment on the far side.
// Start elsewhere so even a carrier already in the opening frame needs a cut.
WW.laLog.on = true;
WW.emit('deckHit', { ship: cv, x: cv.x + 3, z: cv.z });
const deck = WW.laLog.ev.find(e => e.k === 'deck');
assert.ok(deck);
const events = [deck, { k: 'sh', cal: 'big', hit: 's' + bb.id, x: bb.x, z: bb.z }];
let eta = 6;
Object.assign(WW.lookahead, { mode: 'lookahead', usable: () => true, future: () => eta > 0 ? events : [], dt: () => eta * WW.time.base });
cam.take({ kind: 'low', subj: escort, dur: 10 });
game.stepN++;
cam.update(0.3);
const brace = cam._shot();
assert.equal(brace.kind, 'brace');
assert.ok(brace.subj === cv);
assert.equal(brace.ev.ox, 3);
for (let i = 1; i <= 28; i++) {
  eta = 6 - i / 4;
  game.stepN++;
  cam.update(0.25);
  assert.ok(cam._shot() === brace, 'held through the blast and a beat');
}
// With no engagement ahead, the same pilot should not keep alternating
// with the home carrier for minutes. User-requested stories remain in charge.
WW.lookahead.usable = () => false;
const pilot = { alive: true, pt: {}, heading: 0, kind: 'fighter', nation: 'USN',
  x: 100, y: 20, z: 680, carrier: cv, state: 'transit' };
const story = WW.camStory;
assert.ok(story.plan({ lead: pilot, mission: 'cap' }));
assert.ok(story.pick());
assert.ok(story.pick());
assert.equal(story.pick(), null);
assert.ok(!story.active());
story.begin({ lead: pilot, mission: 'cap' });
for (let i = 0; i < 5; i++) assert.ok(story.pick());
assert.ok(story.active());
story.stop();

// Releasing a pooled bomb twice must associate each impact with its own
// bomber, including a miss. No game projectile gains camera metadata.
const bomb = { kind: 'bomb', x: 140, y: 15, z: 640, vx: 0, vz: 0 };
for (const lid of [41, 42]) {
  const plane = { ...pilot, kind: 'dive', lid };
  WW.emit('weaponDropped', { kind: 'bomb', proj: bomb, plane, target: cv });
  WW.emit('weaponImpact', { kind: 'bomb', proj: bomb, x: 140, z: 640, ship: lid === 41 ? cv : null });
}
assert.deepEqual(WW.laLog.ev.filter(e => e.k === 'imp').map(e => e.src), ['p41', 'p42']);
assert.equal(bomb.owner, undefined);
assert.equal(WW.randState(), state);
assert.deepEqual(errors, []);
process.stdout.write('PASS fleet framing, matched cut, deck forecast, impact continuity, patrol, manual follow and simulation RNG\n');
