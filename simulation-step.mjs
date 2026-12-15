// Simulation time in seconds; lengths in mm; spin in rad/s. No DOM or audio.
// The planner and the simulation share the same straight-mouth table model.
import {
  BALL_R, TABLE_H, TABLE_W, GHOST_CUSHIONS, POCKET_POSITIONS, isPointInPocketOpening,
} from './mirror-method.mjs';
import { advanceClothMotion } from './cloth-physics.mjs';
import {
  calcCushionRestitution, decaySideOmega, reflectVelocityWithSideSpin,
} from './side-spin-physics.mjs';

const RAILS = GHOST_CUSHIONS.map(rail => ({
  ...rail,
  nx: rail.horiz ? 0 : rail.x1 < TABLE_W / 2 ? 1 : -1,
  ny: rail.horiz ? rail.y1 < TABLE_H / 2 ? 1 : -1 : 0,
}));
const BALL_RESTITUTION = 0.95;
const SPEED_EPS = 1e-8; // mm/s: no new impulse for separating/resting contacts.
const TIME_EPS = 1e-12;

// First fraction t where |p - t*d| = radius, for a closing sweep. Using
// c/(b + sqrt(discriminant)) avoids cancellation near a touching start.
// A strict tangent is neither a ball strike nor entry into a capture circle.
function circleEntry(px, py, dx, dy, radius) {
  const b = px * dx + py * dy;
  if (b <= 0) return Infinity;
  const c = px * px + py * py - radius * radius;
  if (c <= 0) return 0;
  if (c > 2 * b) return Infinity;
  const disc = b * b - (dx * dx + dy * dy) * c;
  return disc > 0 ? c / (b + Math.sqrt(disc)) : Infinity;
}

function predict(ball, dt, end) {
  end.x = ball.x; end.y = ball.y; end.r = ball.r;
  end.vx = ball.vx; end.vy = ball.vy;
  end.wx = ball.wx; end.wy = ball.wy;
  advanceClothMotion(end, dt);
  end.dx = end.x - ball.x;
  end.dy = end.y - ball.y;
}

// Sweep short chords of the exact free-flight trajectories. At 240 Hz even
// maximum sliding acceleration bends a chord by at most a*dt²/8 < 0.005 mm.
// Recompute every pending trajectory after each impact; never combine a
// pre-rail position with a post-rail velocity in a second collision test.
function firstImpact(balls, ends) {
  let first = null;
  let best = Infinity;
  for (let i = 0; i < balls.length; i++) {
    const a = balls[i];
    if (a.pocketed) continue;
    const { dx, dy } = ends[i];
    for (const pocket of POCKET_POSITIONS) {
      const px = pocket.x - a.x, py = pocket.y - a.y;
      if (Math.abs(px) > pocket.r + Math.abs(dx) || Math.abs(py) > pocket.r + Math.abs(dy)) continue;
      const t = px * px + py * py < pocket.r * pocket.r ? 0 : circleEntry(px, py, dx, dy, pocket.r);
      if (t <= 1 && t < best) { best = t; first = { a, pocket, t }; }
    }
    for (const rail of RAILS) {
      const normalTravel = dx * rail.nx + dy * rail.ny;
      if (normalTravel >= 0) continue;
      const gap = (a.x - rail.x1) * rail.nx + (a.y - rail.y1) * rail.ny;
      const t = Math.max(0, -gap / normalTravel);
      if (t > 1 || t >= best) continue;
      if (t === 0 && a.vx * rail.nx + a.vy * rail.ny >= -SPEED_EPS) continue;
      const hit = { x: a.x + t * dx, y: a.y + t * dy };
      if (isPointInPocketOpening(hit, rail)) continue;
      best = t;
      first = { a, rail, t };
    }
    for (let j = i + 1; j < balls.length; j++) {
      const b = balls[j];
      if (b.pocketed) continue;
      const radius = a.r + b.r;
      const px = b.x - a.x, py = b.y - a.y;
      const sx = dx - ends[j].dx, sy = dy - ends[j].dy;
      if (Math.abs(px) > radius + Math.abs(sx) || Math.abs(py) > radius + Math.abs(sy)) continue;
      const t = circleEntry(px, py, sx, sy, radius);
      if (t > 1 || t >= best) continue;
      if (t === 0 && px * (a.vx - b.vx) + py * (a.vy - b.vy) <= SPEED_EPS * radius) continue;
      best = t;
      first = { a, b, t };
    }
  }
  return first;
}

function rebound(a, rail, hooks) {
  const { nx, ny } = rail;
  if (rail.horiz) a.y = rail.y1;
  else a.x = rail.x1;
  const incoming = -(a.vx * nx + a.vy * ny);
  if (incoming <= SPEED_EPS) return;
  const tangentIn = a.vy * nx - a.vx * ny;
  const e = calcCushionRestitution(incoming);
  const reflected = reflectVelocityWithSideSpin(a.vx, a.vy, a.sideOmega, nx, ny, a.r, e);
  a.vx = reflected.vx; a.vy = reflected.vy;
  a.sideOmega = reflected.sideOmega;
  a.wx *= 0.55; a.wy *= 0.55; // existing horizontal-spin retention approximation
  // Angles from the rail normal in radians, unsigned, just before/after
  // contact. Neither launch speed nor post-impact cloth drag enters here.
  hooks.onCushion?.(a, rail.name, incoming, {
    speedIn: Math.hypot(incoming, tangentIn),
    speedOut: Math.hypot(a.vx, a.vy),
    angleIn: Math.atan2(Math.abs(tangentIn), incoming),
    angleOut: Math.atan2(Math.abs(a.vy * nx - a.vx * ny), a.vx * nx + a.vy * ny),
  });
}

// Alciatore/Marlow speed-dependent ball friction, as parameterized in
// https://link.springer.com/article/10.1007/s11071-021-07117-4 Eq. (3.8).
// Argument is the relative speed of the two contact patches, NOT shot speed.
function ballFriction(slipSpeed) {
  return 0.009951 + 0.108 * Math.exp(-1.088 * slipSpeed / 1000);
}

function collide(a, b, hooks) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const dist = Math.hypot(dx, dy);
  if (dist === 0) return;
  const nx = dx / dist, ny = dy / dist;
  const correction = Math.max(0, (a.r + b.r - dist) / 2);
  a.x -= nx * correction; a.y -= ny * correction;
  b.x += nx * correction; b.y += ny * correction;
  const speed = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
  if (speed <= SPEED_EPS) return;
  // Equal masses. With t = (-ny, nx), opposing contact radii mean both
  // surface rotations ADD to the relative slip, including follow/draw.
  const tx = -ny, ty = nx;
  const slipT = (a.vx - b.vx) * tx + (a.vy - b.vy) * ty +
    a.r * a.sideOmega + b.r * b.sideOmega;
  const slipZ = a.r * (a.wx * ny - a.wy * nx) + b.r * (b.wx * ny - b.wy * nx);
  const slip = Math.hypot(slipT, slipZ);
  const normal = speed * (1 + BALL_RESTITUTION) / 2;

  // Coulomb impulse per unit mass, capped at sticking: two translations
  // plus two sphere rotations (I = 2mr²/5) give 2 + 2*(5/2) = 7.
  // See https://drdavepoolinfo.com/technical_proofs/new/TP_A-14.pdf
  const scale = slip > 0 ? Math.min(1 / 7, ballFriction(slip) * normal / slip) : 0;
  const tangent = slipT * scale, vertical = slipZ * scale;
  const jx = normal * nx + tangent * tx, jy = normal * ny + tangent * ty;
  a.vx -= jx; a.vy -= jy;
  b.vx += jx; b.vy += jy;

  // Opposite impulses at opposing radii give both balls the same torque.
  // Apply the spin change from the vertical impulse but project translation
  // onto the table: this planar model cannot simulate lift or a jump.
  for (const ball of [a, b]) {
    const k = 2.5 / ball.r;
    ball.sideOmega -= k * tangent;
    ball.wx += k * vertical * tx;
    ball.wy += k * vertical * ty;
  }
  hooks.onBall?.(a, b, speed);
}

function moveToImpact(balls, ends, remaining, hit, hooks) {
  const fraction = hit?.t ?? 1;
  const elapsed = remaining * fraction;
  for (let i = 0; i < balls.length; i++) {
    const a = balls[i];
    if (a.pocketed) continue;
    const end = ends[i];
    if (fraction === 1) {
      a.x = end.x; a.y = end.y;
      a.vx = end.vx; a.vy = end.vy; a.wx = end.wx; a.wy = end.wy;
    } else if (fraction > 0) {
      const x = a.x + end.dx * fraction, y = a.y + end.dy * fraction;
      advanceClothMotion(a, elapsed);
      // Snap only event participants to the swept contact, not bystanders.
      if (a === hit.a || a === hit.b) { a.x = x; a.y = y; }
    }
    a.sideOmega = decaySideOmega(a.sideOmega, elapsed);
  }
  if (hit?.pocket) {
    hit.a.pocketed = true;
    hooks.onPocket?.(hit.a, hit.pocket);
  } else if (hit?.rail) rebound(hit.a, hit.rail, hooks);
  else if (hit?.b) collide(hit.a, hit.b, hooks);
  return remaining - elapsed;
}

/**
 * Advance a fixed animation tick in place. Event callbacks occur in time order.
 * Returns false rather than locking up or reporting success on an unresolved
 * cluster of simultaneous contacts. The normal application tick is 1/60 s.
 */
export function stepSimulation(balls, dt, hooks = {}) {
  if (!Number.isFinite(dt) || dt < 0) throw new RangeError('Invalid simulation duration');
  if (dt === 0) return true;
  let fastest = 0;
  for (const a of balls) {
    if (!a.pocketed) fastest = Math.max(fastest, Math.hypot(a.vx, a.vy));
  }
  const count = Math.max(1, Math.ceil(dt * 240), Math.ceil(fastest * dt / (BALL_R * 0.2)));
  const ends = balls.map(() => ({}));
  for (let step = 0; step < count; step++) {
    let remaining = dt / count;
    let budget = Math.max(24, balls.length * 4);
    while (remaining > TIME_EPS) {
      if (--budget < 0) return false;
      for (let i = 0; i < balls.length; i++) {
        if (!balls[i].pocketed) predict(balls[i], remaining, ends[i]);
      }
      const event = firstImpact(balls, ends);
      remaining = moveToImpact(balls, ends, remaining, event, hooks);
    }
    // Oblique motion can enter a mouth and leave it sideways before reaching
    // the capture circle. The same spin-aware rail response applies there.
    for (const a of balls) {
      if (a.pocketed) continue;
      for (const rail of RAILS) {
        const gap = (a.x - rail.x1) * rail.nx + (a.y - rail.y1) * rail.ny;
        if (gap < 0 && !isPointInPocketOpening(a, rail)) rebound(a, rail, hooks);
      }
    }
  }
  for (const a of balls) {
    const speed = Math.hypot(a.vx, a.vy);
    a.omega = speed > 0.01 ? (a.vx * a.wy - a.vy * a.wx) / speed : 0;
  }
  return true;
}
