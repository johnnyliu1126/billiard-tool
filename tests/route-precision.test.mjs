import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BALL_R as R, TABLE_W as W, TABLE_H as H, POCKET_POSITIONS as pockets,
  GHOST_CUSHIONS as rails, generateCushionSequences, calcGhostBall, reflectPoint,
  lineIntersection, pointOnCushionSegment, pathHitsObstacle, pocketClearance,
  calculateKickRoutes as solve,
} from '../mirror-method.mjs';
import { PHYS_CUSHION_E_LOW } from '../side-spin-physics.mjs';
import { rankRouteAdvice, assessRouteQuality, evaluateGeometryTolerance } from '../route-advisor.mjs';
import { findBestPhotoRoute } from '../photo-detection.mjs';

const key = r => r.sequence.join(',');
const length = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, `${a} ≠ ${b}`);
const all = { limit: 50 };
const cue = { x: 800, y: 600 }, target = { x: 1800, y: 600 };
const scene = { cue, target, pocket: pockets[1], obstacles: [], cushionCount: 5 };

// Independent, intentionally slow oracle. Walk *every* named rail sequence,
// reflecting the destination backwards, as opposed to indexing image tiles.
// The fixtures below use legal exits and playable ghost positions.
function exhaustive(start, object, pocket, count) {
  const ghost = calcGhostBall(object, pocket);
  const result = new Map();
  next: for (const sequence of generateCushionSequences(count)) {
    const images = [ghost];
    for (const id of [...sequence].reverse()) {
      images.unshift(reflectPoint(images[0].x, images[0].y, rails[id]));
    }
    const path = [start];
    for (const [i, id] of sequence.entries()) {
      const a = path.at(-1), b = images[i], rail = rails[id];
      const hit = lineIntersection(a.x, a.y, b.x, b.y, rail.x1, rail.y1, rail.x2, rail.y2);
      if (!hit || hit.t <= 1e-10 || hit.t >= 1 - 1e-10 || !pointOnCushionSegment(hit, rail)) continue next;
      path.push(hit);
    }
    if (pathHitsObstacle(path, [object], 2 * R)) continue;
    const last = path.at(-1);
    const dot = (ghost.x - last.x) * (pocket.x - object.x) + (ghost.y - last.y) * (pocket.y - object.y);
    if (dot < length(last, ghost) * length(object, pocket) * Math.cos(Math.PI * 0.28)) continue;
    if (pocketClearance([...path, ghost]) < 0) continue;
    result.set(sequence.map(id => rails[id].name).join(','), path.slice(1));
  }
  return result;
}

test('tile search matches exhaustive rail strings for every count and all six pockets', () => {
  const cases = [
    [cue, target, 1], [{ x: R, y: 600 }, target, 4],
    [{ x: 500, y: R }, { x: 1900, y: 600 }, 4],
    [{ x: 1650, y: 900 }, { x: 700, y: 650 }, 0],
    [{ x: 1900, y: 340 }, { x: 600, y: 720 }, 3],
    [{ x: 1100, y: 900 }, { x: 1400, y: 350 }, 2],
    [{ x: 1000, y: 110 }, { x: 1180, y: 920 }, 5],
  ];
  let checked = 0;
  for (const [start, object, id] of cases) {
    for (let count = 0; count <= 5; count++) {
      const expected = exhaustive(start, object, pockets[id], count);
      const actual = solve(start, object, pockets[id], [], count, all);
      assert.deepEqual(actual.map(key).sort(), [...expected.keys()].sort(), `pocket ${id}, n=${count}`);
      for (const route of actual) {
        const hits = expected.get(key(route));
        assert.equal(route.cushionPoints.length, count);
        hits.forEach((point, i) => close(length(point, route.cushionPoints[i]), 0));
        checked++;
      }
    }
  }
  assert.ok(checked > 40, 'the oracle must exercise nonempty routes');
});

test('mirroring the scene preserves every five-rail path and its score inputs', () => {
  const original = solve(cue, target, pockets[1], [], 5, all);
  assert.ok(original.length >= 3);
  for (const [flip, names] of [
    [p => ({ x: W - p.x, y: p.y }), { left: 'right', right: 'left' }],
    [p => ({ x: p.x, y: H - p.y }), { top: 'bottom', bottom: 'top' }],
  ]) {
    const mirrored = solve(flip(cue), flip(target), flip(pockets[1]), [], 5, all);
    assert.equal(mirrored.length, original.length);
    for (const r of original) {
      const match = mirrored.find(m => key(m) === r.sequence.map(name => names[name] || name).join(','));
      assert.ok(match);
      r.points.forEach((point, i) => close(length(flip(point), match.points[i]), 0));
      close(r.totalDist, match.totalDist);
      close(r.effectiveDist, match.effectiveDist);
      close(r.angleDiff, match.angleDiff);
      close(r.pocketClearanceMm, match.pocketClearanceMm);
    }
  }
});

test('a frozen cue cannot count its starting rail, nor can a ghost count an instant rebound', () => {
  const frozen = solve({ x: 500, y: R }, { x: 1900, y: 600 }, pockets[4], [], 1);
  assert.ok(!frozen.some(r => key(r) === 'top'));
  const ghost = { x: 100, y: R }, p = pockets[5];
  const object = {
    x: ghost.x + 2 * R * (p.x - ghost.x) / length(p, ghost),
    y: ghost.y + 2 * R * (p.y - ghost.y) / length(p, ghost),
  };
  close(length(calcGhostBall(object, p), ghost), 0);
  const routes = solve({ x: 600, y: 600 }, object, p, [], 2, all);
  assert.ok(!routes.some(r => key(r) === 'left,top'));
});

test('a cue crossing a side-pocket capture circle is rejected even with a legal bounce', () => {
  const start = { x: 800, y: 70 }, object = { x: 1500, y: 100 };
  const ghost = calcGhostBall(object, pockets[4]);
  const hit = { x: 1191.0236163503841, y: R };
  assert.equal(pointOnCushionSegment(hit, rails[0]), true);
  assert.ok(pocketClearance([hit, ghost]) < 0);
  assert.ok(!solve(start, object, pockets[4], [], 1).some(r => key(r) === 'top'));
});

test('invalid starting positions, already captured balls and non-finite obstacles produce no routes', () => {
  assert.deepEqual(solve(cue, cue, pockets[2], [], 2), []);
  assert.deepEqual(solve({ x: W / 2, y: R }, target, pockets[1], [], 2), []);
  assert.deepEqual(solve(cue, { x: W / 2, y: R }, pockets[2], [], 2), []);
  assert.deepEqual(solve(cue, target, pockets[1], [{ x: NaN, y: 0 }], 5), []);
});

test('physical travel excludes one ball diameter and only post-rail work is discounted', () => {
  const start = { x: 600, y: 600 }, object = { x: 1900, y: 600 }, p = pockets[4];
  const route = solve(start, object, p, [], 1)[0];
  const [a, hit, ghost] = route.points;
  close(route.cueDist, length(a, hit) + length(hit, ghost));
  close(route.targetDist, length(object, p));
  close(route.totalDist, length(a, hit) + length(hit, ghost) + length(ghost, p) - 2 * R);
  close(route.effectiveDist, length(a, hit) + (length(hit, ghost) + length(object, p)) / PHYS_CUSHION_E_LOW ** 2);
});

test('target-leg 1 mm clearance is allowed and flagged; actual interference rejects the route', () => {
  const start = { x: 600, y: 600 }, object = { x: 1900, y: 600 }, p = pockets[4];
  const obstacle = gap => ({
    x: (p.x + object.x) / 2 - (p.y - object.y) * (2 * R + gap) / length(object, p),
    y: (p.y + object.y) / 2 + (p.x - object.x) * (2 * R + gap) / length(object, p),
  });
  const obstacles = [obstacle(1)];
  const routes = solve(start, object, p, obstacles, 1);
  assert.ok(routes.length);
  const advice = assessRouteQuality(routes[0], { cue: start, target: object, pocket: p, obstacles, cushionCount: 1 });
  close(advice.metrics.clearanceMm, 1);
  close(advice.metrics.targetClearanceMm, 1);
  assert.ok(advice.metrics.cueClearanceMm > 100);
  assert.match(advice.explanation, /目标球.*仅 1 mm/);
  assert.deepEqual(solve(start, object, p, [obstacle(-0.1)], 1), []);
});

test('jitter solves are shared once per layout, deduplicated and cover target as well as cue', () => {
  const routes = solve(cue, target, pockets[1], [], 5, all);
  let calls = 0;
  const solver = (c, t) => {
    calls++;
    return t.x > target.x ? [] : [...routes, routes[0]];
  };
  const ranked = rankRouteAdvice(routes, scene, { solver });
  assert.equal(calls, 17);
  for (const route of ranked) assert.deepEqual(route.metrics.tolerance, { kept: 14, total: 17 });
  assert.deepEqual(evaluateGeometryTolerance(routes[0], scene, { solver, jitters: [[0, 0], [12, 0]] }),
    { kept: 2, total: 2 });
  assert.equal(calls, 19);
});

test('photo recommendations select the best manual score over all legal balls and pockets', () => {
  const start = { x: 1200, y: 900 };
  const objects = [{ x: 1100, y: 500 }, { x: 1700, y: 1000 }, { x: 1000, y: 200 }];
  const choices = [];
  for (const object of objects) {
    const obstacles = objects.filter(b => b !== object);
    for (const pocket of pockets) {
      const routes = rankRouteAdvice(solve(start, object, pocket, obstacles, 1, all),
        { cue: start, target: object, pocket, obstacles, cushionCount: 1 });
      if (routes.length) choices.push({ object, pocket, best: routes[0] });
    }
  }
  choices.sort((a, b) => a.best.qualityScore - b.best.qualityScore);
  assert.ok(choices.length > 1);
  const photo = findBestPhotoRoute(start, objects, 1);
  assert.equal(photo.target, choices[0].object);
  assert.equal(photo.pocket, choices[0].pocket);
  assert.deepEqual(photo.routes[0], choices[0].best);
});
