import { test } from 'node:test';
import assert from 'node:assert/strict';
import { traceAdjustedRoute } from '../adjusted-route.mjs';
import { BALL_R, calculateKickRoutes } from '../mirror-method.mjs';

const cue = { x: 510, y: 380 };
const target = { x: 1750, y: 510 };
const pocket = { x: 2540, y: 1270 };
const planned = calculateKickRoutes(cue, target, pocket, [], 2).find(route => route.sequence.join() === 'left,top');

test('manual preview at a planned contact preserves every cushion including the first', () => {
  const r = traceAdjustedRoute(cue, target, [], 'left', planned.cushionPoints[0], 2);
  assert.deepEqual(r.sequence, planned.sequence);
  assert.equal(r.hitTarget, true);
  assert.equal(r.stoppedBy, 'mouth');
  assert.ok(Math.abs(r.cushionPoints[0].x - BALL_R) < 1e-7);
});

test('manual preview cannot go through an obstacle before the first cushion', () => {
  const r = traceAdjustedRoute(cue, target, [{ x: 300, y: cue.y }], 'left', { x: 0, y: cue.y }, 1);
  assert.equal(r.hitTarget, false);
  assert.equal(r.stoppedBy, 'obstacle');
  assert.equal(r.cushionPoints.length, 0);
  assert.ok(Math.abs(r.points.at(-1).x - (300 + 2 * BALL_R)) < 1e-6);
  assert.equal(r.aimPoint.x, BALL_R);
});

test('manual preview stops at a second obstruction on the target path', () => {
  const ob = { x: target.x + (pocket.x - target.x) / 2, y: target.y + (pocket.y - target.y) / 2 };
  const r = traceAdjustedRoute(cue, target, [ob], 'left', planned.cushionPoints[0], 2);
  assert.equal(r.hitTarget, true);
  assert.equal(r.stoppedBy, 'target-blocked');
  assert.ok(Math.abs(Math.hypot(r.points.at(-1).x - ob.x, r.points.at(-1).y - ob.y) - 2 * BALL_R) < 1e-6);
});

test('preview stops at an open side pocket instead of reflecting through it', () => {
  const r = traceAdjustedRoute({ x: 1270, y: 500 }, target, [], 'top', { x: 1270, y: 0 }, 1);
  assert.equal(r.stoppedBy, 'opening');
  assert.deepEqual(r.sequence, []);
});
