import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp, SETUP_SHOT } from './app-harness.mjs';
import { BALL_R as R, TABLE_H, TABLE_W, calculateKickRoutes } from '../mirror-method.mjs';
import { advanceClothMotion } from '../cloth-physics.mjs';
import { decaySideOmega } from '../side-spin-physics.mjs';
import { stepSimulation } from '../simulation-step.mjs';

const ball = (props = {}) => ({
  x: 500, y: 600, r: R, vx: 0, vy: 0, wx: 0, wy: 0,
  sideOmega: 0, pocketed: false, ...props,
});
const close = (actual, expected, eps = 1e-8) =>
  assert.ok(Math.abs(actual - expected) <= eps, `${actual} != ${expected} ± ${eps}`);

test('the live app integrates centre-ball displacement through the sliding/rolling transition', async () => {
  const app = await createApp();
  app.run(SETUP_SHOT);
  app.advance(300);
  const slideTime = (2 / 7) * 1000 / 1962;
  const rollTime = .3 - slideTime;
  const expected = 800 + 1000 * slideTime - 1962 * slideTime ** 2 / 2 +
    1000 * (5 / 7) * rollTime - 98.1 * rollTime ** 2 / 2;
  close(app.run('simPhysicsBodies[0].x'), expected);
});

test('free flight stops at the analytic position and is independent of partitioning', () => {
  const b = ball({ vx: 98.1, wy: 98.1 / R });
  advanceClothMotion(b, 5);
  close(b.x, 500 + 49.05);
  close(b.vx, 0);
  const single = ball({ vx: 500, vy: -700, wx: 80, wy: -40 });
  const partitioned = { ...single };
  advanceClothMotion(single, 12);
  for (let i = 0; i < 1200; i++) advanceClothMotion(partitioned, .01);
  for (const key of ['x', 'y', 'vx', 'vy', 'wx', 'wy']) close(single[key], partitioned[key]);
  const free = ball({ vx: 100, vy: -200 });
  advanceClothMotion(free, .5, { slideFriction: 0 });
  close(free.x, 550); close(free.y, 500);
});

test('a 10 m/s cut resolves the exact contact vertex before applying throw, even on a graze', async () => {
  for (const [dx, dy] of [[52, R], [2.78, 57.13], [2.78, -57.13]]) {
    const app = await createApp();
    const setup = [ball({ type: 'cue' }), ball({ type: 'target', x: 500 + dx, y: 600 + dy })];
    app.run(`balls=${JSON.stringify(setup)}; pocketTarget={x:2540,y:0}; cueSpeed=10;
      runSimulation({points:[{x:500,y:600}],cushionPoints:[{x:2400,y:600}],sequence:["right"]});`);
    app.advance(1000 / 60);
    const target = app.run('simPhysicsBodies[1]');
    assert.ok(target.vx > 0, 'the substep endpoints can both miss the very thin graze');
    const vertex = app.run('physicsTrails[0].points[1]');
    close(vertex.x, 500 + dx - Math.sqrt((2 * R) ** 2 - dy ** 2));
    const normal = Math.atan2(600 + dy - vertex.y, 500 + dx - vertex.x);
    close(normal, Math.asin(dy / (2 * R)));
    const throwAngle = (normal - Math.atan2(target.vy, target.vx)) * Math.sign(dy);
    assert.ok(throwAngle > 0 && throwAngle < 0.02, 'fast cut throws slightly towards the cue path');
  }
});

test('two approaching balls use relative motion; a just-missing pass transfers no momentum', () => {
  for (const dy of [57.13, 57.16]) {
    const left = ball({ vx: 10000 });
    const right = ball({ x: 505.56, y: 600 + dy, vx: -10000 });
    let count = 0;
    stepSimulation([left, right], 1 / 60, { onBall() { count++; } });
    assert.equal(count, dy < 2 * R ? 1 : 0);
    close(left.vx + right.vx, 0);
    close(left.vy + right.vy, 0);
    assert.equal(right.vy > 0, dy < 2 * R);
  }
});

test('a rail-start shot couples side spin and records one impact, not a safety-clamp bounce', () => {
  const b = ball({ y: R, vy: -3000, sideOmega: 60 });
  const hits = [];
  stepSimulation([b], 1 / 60, { onCushion(a, side) { hits.push(side); close(a.y, R); } });
  assert.deepEqual(hits, ['top']);
  assert.ok(b.vy > 0 && b.vx < -450);
  const away = ball({ y: R, vy: 3000, sideOmega: 60 });
  stepSimulation([away], 1 / 60, { onCushion() { assert.fail('no rebound leaving rail'); } });
  close(away.vx, 0);
});

test('a high-speed pocket graze that enters and exits inside a substep is captured', () => {
  const cue = ball({ x: TABLE_W / 2 + 39.99, y: 30.555, vy: -10000 });
  const events = [];
  stepSimulation([cue], 1 / 60, { onPocket(_, pocket) { events.push(pocket); } });
  assert.equal(cue.pocketed, true);
  assert.equal(events.length, 1);
  close(Math.hypot(cue.x - TABLE_W / 2, cue.y), 40);
  assert.ok(cue.y > 0);
});

test('a rail then ball contact in one tick is processed chronologically without rewinding', () => {
  const cue = ball({ y: R + 4, vy: -10000 });
  const target = ball({ y: R + 65 });
  const events = [];
  stepSimulation([cue, target], 1 / 60, {
    onCushion(_, side) { events.push(side); },
    onBall(a, b) { events.push('ball'); close(b.y - a.y, 2 * R); },
  });
  assert.deepEqual(events, ['top', 'ball']);
  assert.ok(target.vy > 7000);
  assert.ok(cue.y >= R && target.y > R + 65);
});

test('an indirect pot or first hitting an obstacle does not validate a chosen route', async () => {
  const app = await createApp();
  app.run(`balls=[{type:'cue',x:600,y:600},{type:'obstacle',x:660,y:600},{type:'target',x:2540,y:0}];
    pocketTarget={x:2540,y:0}; cueSpeed=1;
    runSimulation({points:[{x:600,y:600}],cushionPoints:[{x:2540,y:600}],sequence:['right']});`);
  app.advance(100);
  app.run('for (const b of simPhysicsBodies) { b.vx=b.vy=b.wx=b.wy=0; }');
  app.advance(100);
  assert.equal(app.run('simResult.targetPocketed'), true);
  assert.equal(app.run('simResult.wrongFirstContact'), true);
  assert.equal(app.run('simResult.success'), false);
  assert.match(app.run('simulationResultLabel(simResult)'), /障碍/);
});

test('actual cushion sequence must agree with the selected route, including manual aim changes', async () => {
  const cue = { type:'cue', x:1200, y:700 };
  const target = { type:'target', x:1450, y:300 };
  const pocket = { x:1270, y:TABLE_H };
  const route = calculateKickRoutes(cue, target, pocket, [], 1).find(r => r.sequence[0] === 'top');
  assert.ok(route);
  for (const expected of ['top', 'left']) {
    const app = await createApp();
    app.run(`balls=${JSON.stringify([cue,target])}; pocketTarget=${JSON.stringify(pocket)}; cueSpeed=3;
      const sample=${JSON.stringify(route)};
      calculatedRoutes=[{...sample, sequence:["${expected}"]}]; runSimulation(sample);`);
    // Step the real animation clock without re-rendering 60 times a second.
    for (let i = 1; i <= 300 && app.run('simRunning'); i++) app.tick(i * 100);
    const result = app.run('simResult');
    assert.equal(result.targetPocketed, true);
    assert.equal(result.cueContactedTarget, true);
    assert.deepEqual(Array.from(result.cueRails), ['top']);
    assert.equal(result.wrongCushionSequence, expected !== 'top');
    assert.equal(result.success, expected === 'top');
  }
});

test('side-spin extinction is independent of splitting time at a different ball’s impact', () => {
  assert.equal(decaySideOmega(.005, 0), .005);
  assert.equal(decaySideOmega(.011, .1), 0);
  assert.equal(decaySideOmega(decaySideOmega(.011, .05), .05), 0);
});

test('stationary and pocketed balls do not accumulate zero-length trail segments', async () => {
  const app = await createApp();
  app.run(SETUP_SHOT);
  app.advance(250);
  assert.equal(app.run('physicsTrails[1].points.length'), 1);
  assert.ok(app.run('physicsTrails[0].points.length') > 1);
  app.run('simPhysicsBodies[1].x=2540;simPhysicsBodies[1].y=0;');
  app.advance(250);
  assert.equal(app.run('physicsTrails[1].points.length'), 2);
  assert.equal(app.run('physicsTrails[1].points[1].x'), 2540);
});

test('high-speed rebounds remain continuous across the near-zero side-spin transition on all four rails', () => {
  const rails = [
    ['top', 650, R + 3, 0, 1],
    ['bottom', 650, TABLE_H - R - 3, 0, -1],
    ['left', R + 3, 430, 1, 0],
    ['right', TABLE_W - R - 3, 430, -1, 0],
  ];
  const spins = [-0.03, -0.015, -0.005, 0, 0.005, 0.015, 0.03];
  const energy = (vx, vy, w) => (vx * vx + vy * vy) / 2 + (R * w) ** 2 / 5;
  for (const [rail, x, y, nx, ny] of rails) {
    for (const speed of [7000, 8000, 10000]) {
      for (const angle of [15, 30, 45, 60, 75]) {
        for (const sign of [-1, 1]) {
          const vn = -speed * Math.cos(angle * Math.PI / 180);
          const vt = sign * speed * Math.sin(angle * Math.PI / 180);
          const vx = vn * nx - vt * ny;
          const vy = vn * ny + vt * nx;
          const rebounds = spins.map(sideOmega => {
            const moving = ball({ x, y, vx, vy, sideOmega });
            const hits = [];
            assert.equal(stepSimulation([moving], 1 / 60, {
              onCushion(b, name) {
                hits.push(name);
                assert.ok(energy(b.vx, b.vy, b.sideOmega) <= energy(vx, vy, sideOmega) + 1e-6);
              },
            }), true);
            assert.deepEqual(hits, [rail]);
            assert.equal(moving.pocketed, false);
            return Math.atan2(-moving.vx * ny + moving.vy * nx, moving.vx * nx + moving.vy * ny) * 180 / Math.PI;
          });
          const spread = Math.max(...rebounds) - Math.min(...rebounds);
          assert.ok(spread < 0.01, `${rail}, ${speed} mm/s, ${sign * angle}°: rebound spread ${spread}°`);
        }
      }
    }
  }
});
