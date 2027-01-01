import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRoute, locate, nextManeuver, laneAdvice } from './guidance.js';

const advise = (over) => laneAdvice({ maneuver: 'TURN_LEFT', distance: 300, laneCount: 4, currentLane: 2, ...over });

test('turns target the edge lane', () => {
  assert.deepEqual(advise().targets, [0]);
  assert.equal(advise().title, 'Move 2 lanes left');
  assert.equal(advise({ maneuver: 'turn-right' }).title, 'Move one lane right');
});

test('forks and ramps accept either lane on that half', () => {
  const a = advise({ maneuver: 'RAMP_RIGHT', currentLane: 3 });
  assert.deepEqual(a.targets, [2, 3]);
  assert.equal(a.shift, 0);
});

test('waits until close enough, and never urges a last-second swerve', () => {
  assert.equal(advise({ distance: 900 }).shift, 0);
  assert.equal(advise({ distance: 900, speed: 31 }).shift, -2);
  assert.equal(advise({ distance: 40 }).level, 'late');
});

test('tracks progress to the next maneuver', () => {
  const route = buildRoute([
    { maneuver: 'DEPART', path: [{ lat: 0, lng: 0 }, { lat: 0.01, lng: 0 }] },
    { maneuver: 'TURN_RIGHT', path: [{ lat: 0.01, lng: 0 }, { lat: 0.01, lng: 0.01 }] },
  ]);
  const here = locate(route, { lat: 0.005, lng: 0.0001 });
  assert.ok(Math.abs(here.along - 556) < 5);
  assert.ok(Math.abs(here.off - 11) < 2);
  assert.equal(nextManeuver(route, here.along).maneuver, 'TURN_RIGHT');
  assert.equal(nextManeuver(route, 1500).maneuver, 'ARRIVE');
});
