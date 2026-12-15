// Optional deterministic stress run: node tests/simulation-stress.mjs
// This checks numerical stability, NOT how often real-world shots are potted.
import assert from 'node:assert/strict';
import { stepSimulation } from '../simulation-step.mjs';
import { BALL_R as r, TABLE_W, TABLE_H } from '../mirror-method.mjs';

const seed = 33971;
let state = seed;
const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
const energy = balls => balls.reduce((sum, b) => sum + (b.pocketed ? 0 :
  (b.vx ** 2 + b.vy ** 2) / 2 + r * r * (b.wx ** 2 + b.wy ** 2 + b.sideOmega ** 2) / 5), 0);

const shots = 250;
let frames = 0;
for (let shot = 0; shot < shots; shot++) {
  const balls = [], count = 2 + Math.floor(random() * 15);
  while (balls.length < count) {
    const x = r + random() * (TABLE_W - 2 * r), y = r + random() * (TABLE_H - 2 * r);
    if (balls.every(b => Math.hypot(b.x - x, b.y - y) > 2 * r)) {
      balls.push({ x, y, r, vx: 0, vy: 0, wx: 0, wy: 0, sideOmega: 0, pocketed: false });
    }
  }
  const angle = random() * 2 * Math.PI, speed = 1000 + 9000 * random(), spin = (random() * 3 - 1.5) * speed / r;
  Object.assign(balls[0], {
    vx: speed * Math.cos(angle), vy: speed * Math.sin(angle),
    wx: -spin * Math.sin(angle), wy: spin * Math.cos(angle), sideOmega: 300 * random() - 150,
  });
  let previous = energy(balls);
  for (let frame = 0; frame < 1800; frame++) {
    frames++;
    const context = `seed ${seed}, shot ${shot}, frame ${frame}`;
    assert.ok(stepSimulation(balls, 1 / 60), 'contact solver budget: ' + context);
    const current = energy(balls);
    assert.ok(Number.isFinite(current) && current <= previous + 1e-6, 'passive energy: ' + context);
    previous = current;
    let still = true;
    for (let i = 0; i < count; i++) {
      const b = balls[i];
      if (b.pocketed) continue;
      assert.ok(b.x >= 0 && b.x <= TABLE_W && b.y >= 0 && b.y <= TABLE_H, 'escape: ' + context);
      if (Math.hypot(b.vx, b.vy) > .5 || Math.hypot(b.wx, b.wy) * r > .5) still = false;
      for (let j = i + 1; j < count; j++) {
        const a = balls[j];
        if (!a.pocketed) assert.ok(Math.hypot(b.x - a.x, b.y - a.y) >= 2 * r - .0001, 'overlap: ' + context);
      }
    }
    if (still) break;
    assert.ok(frame < 1799, 'shot did not settle: ' + context);
  }
}
console.log(`PASS: ${shots} shots, ${frames} frames, seed ${seed}; contact, energy, boundary and separation checks.`);
