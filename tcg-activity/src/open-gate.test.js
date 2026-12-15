// The one-open-at-a-time gate of openPacks (main.js). node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeOpenGate } from './open-gate.js';

test('a 2nd open while the 1st request runs is refused', () => {
  const g = makeOpenGate(() => false);
  assert.equal(g.tryStart(), true);
  assert.equal(g.tryStart(), false, 'the double tap');
});
test('an open while a reveal shows is refused, after the reveal closes it is allowed', () => {
  let showing = false;
  const g = makeOpenGate(() => showing);
  assert.equal(g.tryStart(), true);
  showing = true; g.done();          // the request ended and the reveal is on the screen
  assert.equal(g.tryStart(), false, 'a tap during the reveal');
  showing = false;                   // the member closed the reveal
  assert.equal(g.tryStart(), true);
});
test('a failed open (no reveal) frees the gate', () => {
  const g = makeOpenGate(() => false);
  g.tryStart(); g.done();
  assert.equal(g.tryStart(), true);
});
