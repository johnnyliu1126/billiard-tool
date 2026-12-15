// Collision snapshots are taken in callbacks, before post-impact cloth drag.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './app-harness.mjs';
import { BALL_R as R, TABLE_W, TABLE_H } from '../mirror-method.mjs';
import { calcCushionRestitution } from '../side-spin-physics.mjs';
import { stepSimulation } from '../simulation-step.mjs';

const ball = (values = {}) => ({
  x: 500, y: 600, r: R, vx: 0, vy: 0, wx: 0, wy: 0, sideOmega: 0, pocketed: false, ...values,
});
const close = (a, b, eps = 1e-8) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b} ± ${eps}`);
const degrees = angle => angle * 180 / Math.PI;

// The line of centres is +x; reverse the array to check order independence.
function hit(cue, object = {}, reverse = false) {
  const a = ball(cue), b = ball({ x: a.x + 2 * R, ...object });
  const contacts = [];
  assert.ok(stepSimulation(reverse ? [b, a] : [a, b], 1 / 60, {
    onBall() { contacts.push([{ ...a }, { ...b }]); },
  }));
  assert.equal(contacts.length, 1);
  return contacts[0];
}

test('a straight stun preserves the normal restitution; a geared cut has no throw', () => {
  for (const vy of [0, 500, -500]) {
    const [cue, target] = hit({ vx: 2000, vy, sideOmega: -vy / R });
    close(cue.vx, 50); close(target.vx, 1950);
    close(cue.vy, vy); close(target.vy, 0);
    close(cue.sideOmega, -vy / R); close(target.sideOmega, 0);
  }
});

test('small slip sticks without reversing, including spin on the second ball', () => {
  // 70 mm/s of relative surface slip needs an impulse/m of 70/7.
  const [a, b] = hit({ vx: 2000, vy: 100, sideOmega: -10 / R }, { vy: 40, sideOmega: 20 / R });
  close(a.vy, 90); close(b.vy, 50);
  close(a.vy - b.vy + R * (a.sideOmega + b.sideOmega), 0);
  close(R * a.sideOmega, -35); close(R * b.sideOmega, -5);
});

test('sidespin throws a straight object ball and transfers opposite spin, symmetrically', () => {
  for (const side of [-1, 1]) {
    const [a, b] = hit({ vx: 2000, sideOmega: 40 * side });
    assert.ok(side * b.vy > 0 && side * b.sideOmega < 0);
    close(a.sideOmega - 40 * side, b.sideOmega);
    close(a.vy, -b.vy);
  }
});

test('30° cut: faster shots and rolling shots throw less than slow stun in the contact-slip fit', () => {
  function cut(speed, roll = 0) {
    const vx = speed * Math.cos(Math.PI / 6), vy = speed / 2;
    const [, b] = hit({ vx, vy, wx: -roll * vy / R, wy: roll * vx / R });
    return { angle: degrees(Math.atan2(b.vy, b.vx)), spin: b.wy };
  }
  const stun = cut(1000), fast = cut(3000), follow = cut(1000, 1), draw = cut(1000, -1);
  // Sliding stun: tan(throw) = mu for contact slip 0.5 and 1.5 m/s.
  // Numerical references from Eq. 3.8, not measured shot angles.
  close(stun.angle, 4.15447, 1e-5);
  close(fast.angle, 1.77956, 1e-5);
  assert.ok(follow.angle > 0 && follow.angle < stun.angle);
  close(follow.angle, draw.angle);
  assert.ok(follow.spin < 0 && draw.spin > 0);
});

test('two moving balls conserve planar and axial angular momentum without gaining energy', () => {
  const energy = b => (b.vx ** 2 + b.vy ** 2) / 2 +
    R ** 2 * (b.wx ** 2 + b.wy ** 2 + b.sideOmega ** 2) / 5;
  const momentumZ = b => b.x * b.vy - b.y * b.vx + 0.4 * R ** 2 * b.sideOmega;
  for (const vx of [10, 1500, 10000]) {
    for (const spin of [-150, -0.1, 0, 0.1, 150]) {
      const a = ball({ vx, vy: -450, wx: 18, wy: 80, sideOmega: spin });
      const b = ball({ x: a.x + 2 * R, vx: -200, vy: 360, wx: -5, wy: -30, sideOmega: 35 });
      const [left, right] = hit(a, b);
      close(left.vx + right.vx, a.vx + b.vx);
      close(left.vy + right.vy, a.vy + b.vy);
      close(momentumZ(left) + momentumZ(right), momentumZ(a) + momentumZ(b), 1e-6);
      assert.ok(energy(left) + energy(right) <= energy(a) + energy(b));
      const swapped = hit(a, b, true);
      for (const key of ['vx', 'vy', 'wx', 'wy', 'sideOmega']) {
        close(swapped[0][key], left[key]);
        close(swapped[1][key], right[key]);
      }
    }
  }
});

test('all four rails use normal speed for restitution and report unsigned impact angles', () => {
  for (const [name, x, y, nx, ny] of [
    ['top', 600, R, 0, 1], ['bottom', 600, TABLE_H - R, 0, -1],
    ['left', R, 600, 1, 0], ['right', TABLE_W - R, 600, -1, 0],
  ]) {
    for (const vt of [-4000, 0, 4000]) {
      const b = ball({ x, y, vx: -1000 * nx - vt * ny, vy: -1000 * ny + vt * nx, sideOmega: -40 });
      let count = 0;
      assert.ok(stepSimulation([b], 1 / 60, {
        onCushion(a, rail, incoming, impact) {
          count++;
          assert.equal(rail, name);
          close(incoming, 1000);
          close(a.vx * nx + a.vy * ny, 948); // Not the ratio for hypot(1000, 4000).
          close(impact.speedIn, Math.hypot(1000, vt));
          close(impact.speedOut, Math.hypot(a.vx, a.vy));
          close(impact.angleIn, Math.atan2(Math.abs(vt), 1000));
          close(impact.angleOut, Math.atan2(Math.abs(a.vy * nx - a.vx * ny), 948));
        },
      }));
      assert.equal(count, 1);
    }
  }
});

test('at identical residual spin, a slower head-on hit deflects further from the normal', () => {
  function rail(speed) {
    const b = ball({ y: R, vy: -speed, sideOmega: 10 });
    let impact;
    stepSimulation([b], 1 / 60, { onCushion(_, __, ___, stats) { impact = stats; } });
    close(impact.angleIn, 0);
    return impact.angleOut;
  }
  // At 1 m/s, rim speed exceeds 20% of travel speed, so the full
  // 2/7 sticking impulse applies; at 3 m/s the same spin is in transition.
  const slow = rail(1000), fast = rail(3000);
  close(slow, Math.atan2(2 / 7 * 10 * R, 1000 * calcCushionRestitution(1000)));
  assert.ok(slow > fast && fast > 0);
});

test('live app: a square hit with compensated squirt still throws the target from sidespin', async () => {
  const offsets = [];
  for (const tip of [0.1, 0.5, 0.9]) {
    const app = await createApp();
    // Offset the aim to cancel only the launch squirt. All three cue
    // centres then travel along y=600 and hit the same point on the target.
    app.run(`balls=[{type:'cue',x:800,y:600},{type:'target',x:1000,y:600}];
      pocketTarget={x:2540,y:0}; cueFaceHitX=${tip}; cueSpeed=3;
      const offset=-calcSquirtAngle((cueFaceHitX-.5)*2, 3000);
      const aim={x:TABLE_W-BALL_R,y:600+(TABLE_W-BALL_R-800)*Math.tan(offset)};
      runSimulation({points:[{x:800,y:600}],cushionPoints:[aim],sequence:['right']});`);
    close(app.run('simPhysicsBodies[0].vy'), 0);
    app.advance(100);
    const [cue, target] = app.run('simPhysicsBodies');
    assert.ok(target.vx > 2500);
    if (tip !== 0.5) assert.ok(target.sideOmega * cue.sideOmega < 0);
    offsets.push(target.y - 600);
  }
  close(offsets[1], 0);
  close(offsets[0], -offsets[2]);
  assert.ok(offsets[0] > 0);
});
