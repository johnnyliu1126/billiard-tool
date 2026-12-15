// A manual aim is a preview, not a promise that the original route still works.
// Distances here are in mm, the direction is a unit vector, and cushion points
// are the centres of the cue ball at impact, just as in mirror-method.mjs.
import { BALL_R, GHOST_CUSHIONS, TABLE_H, TABLE_W, isPointInPocketOpening } from './mirror-method.mjs';

const EPS = 1e-7;
const advance = (p, d, t) => ({ x: p.x + d.x * t, y: p.y + d.y * t });

function nearestRail(p, d) {
  const tx = Math.abs(d.x) < EPS ? Infinity : ((d.x < 0 ? BALL_R : TABLE_W - BALL_R) - p.x) / d.x;
  const ty = Math.abs(d.y) < EPS ? Infinity : ((d.y < 0 ? BALL_R : TABLE_H - BALL_R) - p.y) / d.y;
  const t = Math.max(0, Math.min(tx, ty));
  const name = tx < ty ? (d.x < 0 ? 'left' : 'right') : (d.y < 0 ? 'top' : 'bottom');
  const point = advance(p, d, t);
  const rail = GHOST_CUSHIONS.find(item => item.name === name);
  return { t, point, rail, opening: isPointInPocketOpening(point, rail) };
}

// Earliest forward contact within this finite segment. In particular, do not
// "see" a ball beyond a rail or pass through another ball to reach the target.
function firstContact(p, d, balls, end) {
  let result = null;
  for (const ball of balls) {
    const dx = ball.x - p.x, dy = ball.y - p.y;
    const along = dx * d.x + dy * d.y;
    const across = dx * d.y - dy * d.x;
    const discriminant = (2 * BALL_R) ** 2 - across * across;
    if (along <= EPS || discriminant < 0) continue;
    const t = Math.max(0, along - Math.sqrt(discriminant));
    if (t <= end + EPS && (!result || t < result.t)) result = { ball, t, point: advance(p, d, t) };
  }
  return result;
}

export function traceAdjustedRoute(cue, target, obstacles, firstRailName, firstPoint, requestedCount) {
  const firstRail = GHOST_CUSHIONS.find(rail => rail.name === firstRailName);
  if (!firstRail || !cue || !target || !firstPoint) return null;
  const aimPoint = firstRail.horiz ? { x: firstPoint.x, y: firstRail.y1 } : { x: firstRail.x1, y: firstPoint.y };
  const length = Math.hypot(aimPoint.x - cue.x, aimPoint.y - cue.y);
  if (!Number.isFinite(length) || length < EPS) return null;
  const d = { x: (aimPoint.x - cue.x) / length, y: (aimPoint.y - cue.y) / length };
  let origin = { x: cue.x, y: cue.y };
  const points = [origin], sequence = [], cushionPoints = [];
  const cueContacts = [...obstacles, target];
  let totalDist = 0, hitTarget = false, stoppedBy = 'limit';
  const segment = point => {
    totalDist += Math.hypot(point.x - origin.x, point.y - origin.y);
    points.push(point);
    origin = point;
  };
  for (let bounce = 0; bounce <= Math.min(7, requestedCount + 2); bounce++) {
    const rail = nearestRail(origin, d);
    const contact = firstContact(origin, d, cueContacts, rail.t);
    if (contact) {
      segment(contact.point);
      if (contact.ball !== target) { stoppedBy = 'obstacle'; break; }
      hitTarget = true;
      const dx = target.x - origin.x, dy = target.y - origin.y;
      const span = Math.hypot(dx, dy);
      if (span < EPS) { stoppedBy = 'target'; break; }
      const out = { x: dx / span, y: dy / span };
      const exit = nearestRail(target, out);
      const block = firstContact(target, out, obstacles, exit.t);
      origin = target; // The centres are a diameter apart at impact; this is not travel.
      segment(block ? block.point : exit.point);
      stoppedBy = block ? 'target-blocked' : exit.opening ? 'mouth' : 'rail';
      break;
    }
    if (rail.t <= EPS) { stoppedBy = 'rail'; break; }
    segment(rail.point);
    if (rail.opening) { stoppedBy = 'opening'; break; }
    sequence.push(rail.rail.name);
    cushionPoints.push(rail.point);
    if (rail.rail.horiz) d.y = -d.y;
    else d.x = -d.x;
  }
  return { points, aimPoint, sequence, cushionPoints, totalDist, hitTarget, stoppedBy };
}
