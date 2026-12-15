// ==================== Mirror Method — Pure Calculation Functions ====================
// Extracted from index.html for testability and modularity.
// No DOM dependencies. Units: logical mm (2540 x 1270 table).

import { PHYS_CUSHION_E_LOW } from './side-spin-physics.mjs';

// Table dimensions (shared constants)
export const TABLE_W = 2540;
export const TABLE_H = 1270;
export const BALL_R = 28.575;
export const POCKET_R = 44;
export const SIDE_POCKET_R = 40;
const GEOMETRY_EPS = 1e-7;

function isFinitePoint(pt) {
  return pt != null && Number.isFinite(pt.x) && Number.isFinite(pt.y);
}

function isPlayableBallCenter(pt) {
  return isFinitePoint(pt) &&
    pt.x >= BALL_R - GEOMETRY_EPS && pt.x <= TABLE_W - BALL_R + GEOMETRY_EPS &&
    pt.y >= BALL_R - GEOMETRY_EPS && pt.y <= TABLE_H - BALL_R + GEOMETRY_EPS;
}

// Cushion definitions (table-edge cushions)
export const CUSHIONS = [
  { name: 'top',    x1: 0, y1: 0, x2: TABLE_W, y2: 0, horiz: true },
  { name: 'bottom', x1: 0, y1: TABLE_H, x2: TABLE_W, y2: TABLE_H, horiz: true },
  { name: 'left',   x1: 0, y1: 0, x2: 0, y2: TABLE_H, horiz: false },
  { name: 'right',  x1: TABLE_W, y1: 0, x2: TABLE_W, y2: TABLE_H, horiz: false },
];

// Ball-center cushions (offset by BALL_R — where the ball center actually reflects)
export const GHOST_CUSHIONS = [
  { name: 'top',    x1: 0, y1: BALL_R, x2: TABLE_W, y2: BALL_R, horiz: true },
  { name: 'bottom', x1: 0, y1: TABLE_H - BALL_R, x2: TABLE_W, y2: TABLE_H - BALL_R, horiz: true },
  { name: 'left',   x1: BALL_R, y1: 0, x2: BALL_R, y2: TABLE_H, horiz: false },
  { name: 'right',  x1: TABLE_W - BALL_R, y1: 0, x2: TABLE_W - BALL_R, y2: TABLE_H, horiz: false },
];

// Pocket positions
export const POCKET_POSITIONS = [
  { x: 0, y: 0, r: POCKET_R },
  { x: TABLE_W, y: 0, r: POCKET_R },
  { x: TABLE_W / 2, y: 0, r: SIDE_POCKET_R },
  { x: 0, y: TABLE_H, r: POCKET_R },
  { x: TABLE_W, y: TABLE_H, r: POCKET_R },
  { x: TABLE_W / 2, y: TABLE_H, r: SIDE_POCKET_R },
];

// ==================== PURE FUNCTIONS ====================

/**
 * Reflect a point across a cushion line.
 * @param {number} px - Point x
 * @param {number} py - Point y
 * @param {{ x1: number, y1: number, horiz: boolean }} cushion
 * @returns {{ x: number, y: number }} Reflected point
 */
export function reflectPoint(px, py, cushion) {
  if (cushion.horiz) {
    return { x: px, y: 2 * cushion.y1 - py };
  } else {
    return { x: 2 * cushion.x1 - px, y: py };
  }
}

/**
 * Find the intersection of two line segments (or infinite lines).
 * Returns the intersection point and the parameter t along segment 1→2.
 * @returns {{ x: number, y: number, t: number } | null}
 */
export function lineIntersection(x1, y1, x2, y2, x3, y3, x4, y4) {
  const denom = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (Math.abs(denom) < 1e-10) return null;
  const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / denom;
  return { x: x1 + t * (x2 - x1), y: y1 + t * (y2 - y1), t };
}

/**
 * Squared distance from point (px, py) to line segment (x1,y1)→(x2,y2).
 */
export function distToSegmentSq(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return (px - x1) ** 2 + (py - y1) ** 2;
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const nearX = x1 + t * dx, nearY = y1 + t * dy;
  return (px - nearX) ** 2 + (py - nearY) ** 2;
}

/**
 * Check if a point on a cushion is within a valid segment
 * (not in a pocket gap area).
 */
export function pointOnCushionSegment(pt, cushion) {
  if (!isFinitePoint(pt)) return false;
  if (cushion.horiz) {
    if (Math.abs(pt.y - cushion.y1) > GEOMETRY_EPS ||
        pt.x < Math.min(cushion.x1, cushion.x2) - GEOMETRY_EPS ||
        pt.x > Math.max(cushion.x1, cushion.x2) + GEOMETRY_EPS) return false;
  } else {
    if (Math.abs(pt.x - cushion.x1) > GEOMETRY_EPS ||
        pt.y < Math.min(cushion.y1, cushion.y2) - GEOMETRY_EPS ||
        pt.y > Math.max(cushion.y1, cushion.y2) + GEOMETRY_EPS) return false;
  }
  const along = cushion.horiz ? pt.x : pt.y;
  const end = cushion.horiz ? TABLE_W : TABLE_H;
  const jawMargin = POCKET_R + BALL_R - GEOMETRY_EPS;
  if (along < jawMargin || end - along < jawMargin) return false;
  return !cushion.horiz || Math.abs(along - TABLE_W / 2) >= SIDE_POCKET_R + BALL_R - GEOMETRY_EPS;
}

/**
 * Whether a ball center can pass through a pocket opening at a given cushion.
 * Only the coordinate along the cushion is examined, so the simulation can use
 * this for balls just inside or outside its boundary. This is the simplified
 * straight-mouth model: side openings have radius 40 mm, corners 44 mm.
 * Mirror rebound candidates keep the larger r + BALL_R margin above to avoid
 * recommending a bounce at a pocket jaw.
 */
export function isPointInPocketOpening(pt, cushion) {
  if (!isFinitePoint(pt)) return false;
  if (cushion.horiz) {
    return Math.abs(pt.x) < POCKET_R ||
      Math.abs(pt.x - TABLE_W) < POCKET_R ||
      Math.abs(pt.x - TABLE_W / 2) < SIDE_POCKET_R;
  }
  return Math.abs(pt.y) < POCKET_R || Math.abs(pt.y - TABLE_H) < POCKET_R;
}

/** Return the pocket whose shared straight-mouth capture circle contains a ball center. */
export function pocketAtPoint(pt) {
  if (!isFinitePoint(pt)) return null;
  return POCKET_POSITIONS.find(pocket => Math.hypot(pt.x - pocket.x, pt.y - pocket.y) < pocket.r) || null;
}

/** Check that the target reaches the selected mouth without first hitting rail. */
export function targetPathClearsCushions(targetBall, pocketTarget) {
  if (!isPlayableBallCenter(targetBall) || !isFinitePoint(pocketTarget)) return false;
  const pocket = POCKET_POSITIONS.find(p =>
    Math.abs(p.x - pocketTarget.x) < GEOMETRY_EPS &&
    Math.abs(p.y - pocketTarget.y) < GEOMETRY_EPS
  );
  if (!pocket || pocketAtPoint(targetBall)) return false;

  const dx = pocket.x - targetBall.x, dy = pocket.y - targetBall.y;
  for (const cushion of GHOST_CUSHIONS) {
    const delta = cushion.horiz ? dy : dx;
    const start = cushion.horiz ? targetBall.y : targetBall.x;
    const edge = cushion.horiz ? cushion.y1 : cushion.x1;
    // Only an outward crossing is a possible obstruction. A target already
    // touching one cushion may move away from it toward an opposite pocket.
    const inward = edge < (cushion.horiz ? TABLE_H : TABLE_W) / 2 ? 1 : -1;
    if (delta * inward >= 0) continue;
    const t = (edge - start) / delta;
    if (t < -GEOMETRY_EPS || t > 1) continue;
    const hit = { x: targetBall.x + t * dx, y: targetBall.y + t * dy };
    const pocketOnThisRail = cushion.horiz
      ? (inward > 0 ? pocket.y === 0 : pocket.y === TABLE_H)
      : (inward > 0 ? pocket.x === 0 : pocket.x === TABLE_W);
    const offset = cushion.horiz ? Math.abs(hit.x - pocket.x) : Math.abs(hit.y - pocket.y);
    // Passing through a different mouth does not make a long path outside the
    // playable rectangle a valid route to the selected pocket.
    if (!pocketOnThisRail || !isPointInPocketOpening(hit, cushion) || offset >= pocket.r) return false;
  }
  return true;
}

function validateCushionCount(n) {
  if (!Number.isInteger(n) || n < 0 || n > 5) {
    throw new RangeError('Cushion count must be an integer from 0 to 5');
  }
}

/**
 * Generate all valid cushion sequences of length n.
 * Consecutive same-cushion hits are excluded.
 * @param {number} n - Number of cushions (1-5)
 * @returns {number[][]} Array of sequences (each sequence is an array of cushion indices 0-3)
 */
export function generateCushionSequences(n) {
  validateCushionCount(n);
  const indices = [0, 1, 2, 3]; // top, bottom, left, right
  const result = [];

  function recurse(seq) {
    if (seq.length === n) {
      result.push([...seq]);
      return;
    }
    for (const idx of indices) {
      if (seq.length > 0 && idx === seq[seq.length - 1]) continue;
      recurse([...seq, idx]);
    }
  }

  recurse([]);
  return result;
}

/**
 * Calculate the ghost ball position (where cue ball must arrive to pocket target).
 * Ghost ball is placed BALL_R*2 behind the target ball, away from the pocket.
 *
 * @param {{ x: number, y: number }} targetBall
 * @param {{ x: number, y: number }} pocket
 * @returns {{ x: number, y: number }}
 */
export function calcGhostBall(targetBall, pocket) {
  const dx = targetBall.x - pocket.x;
  const dy = targetBall.y - pocket.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  if (dist < 0.01) return { x: targetBall.x, y: targetBall.y };
  return {
    x: targetBall.x + (dx / dist) * BALL_R * 2,
    y: targetBall.y + (dy / dist) * BALL_R * 2,
  };
}

/**
 * Check if a polyline path hits any obstacle (within safeDist).
 * @param {{ x: number, y: number }[]} points
 * @param {{ x: number, y: number }[]} obstacles
 * @param {number} safeDist - Minimum safe distance
 * @returns {boolean}
 */
export function pathHitsObstacle(points, obstacles, safeDist) {
  for (let i = 0; i < points.length - 1; i++) {
    const p1 = points[i], p2 = points[i + 1];
    for (const obs of obstacles) {
      const d = distToSegmentSq(obs.x, obs.y, p1.x, p1.y, p2.x, p2.y);
      if (d < safeDist * safeDist) return true;
    }
  }
  return false;
}

// Unfold the *ball-center* rectangle, not the visible table. Reversing an
// odd-numbered tile makes a straight line in the tiling fold into specular
// reflections. A shot with n rebounds ends in exactly one of the 4n tiles
// with |column| + |row| = n. No need to enumerate 4 * 3^(n-1) rail strings.
const SPAN_X = TABLE_W - 2 * BALL_R;
const SPAN_Y = TABLE_H - 2 * BALL_R;

function unfoldedCoordinate(value, tile, span) {
  const local = value - BALL_R;
  return BALL_R + tile * span + (tile % 2 === 0 ? local : span - local);
}

function foldedCoordinate(value, span) {
  const phase = Math.abs((value - BALL_R) % (2 * span));
  return BALL_R + Math.min(phase, 2 * span - phase);
}

function addCrossings(crossings, tile, span, origin, delta, firstRail) {
  for (let i = 0; i < Math.abs(tile); i++) {
    const boundary = BALL_R + (tile > 0 ? i + 1 : -i) * span;
    // The two opposite rails alternate every time we cross this axis.
    crossings.push({ t: (boundary - origin) / delta, rail: firstRail ^ (i & 1) });
  }
}

function traceImage(cue, ghost, column, row) {
  const dx = unfoldedCoordinate(ghost.x, column, SPAN_X) - cue.x;
  const dy = unfoldedCoordinate(ghost.y, row, SPAN_Y) - cue.y;
  const cueDist = Math.hypot(dx, dy);
  if (cueDist <= GEOMETRY_EPS) return null;

  const crossings = [];
  addCrossings(crossings, column, SPAN_X, cue.x, dx, column > 0 ? 3 : 2);
  addCrossings(crossings, row, SPAN_Y, cue.y, dy, row > 0 ? 1 : 0);
  crossings.sort((a, b) => a.t - b.t);

  const cushionPoints = [], sequence = [];
  let previous = 0;
  for (const { t, rail } of crossings) {
    // A frozen start, simultaneous corner hit, or contact at the ghost itself
    // is not a separate rebound. Compare actual leg lengths, not a fraction
    // of the whole shot; glancing, but nonzero, approaches remain legal.
    if (!Number.isFinite(t) || (t - previous) * cueDist <= GEOMETRY_EPS ||
        (1 - t) * cueDist <= GEOMETRY_EPS) return null;
    const cushion = GHOST_CUSHIONS[rail];
    const point = cushion.horiz
      ? { x: foldedCoordinate(cue.x + dx * t, SPAN_X), y: cushion.y1 }
      : { x: cushion.x1, y: foldedCoordinate(cue.y + dy * t, SPAN_Y) };
    if (!pointOnCushionSegment(point, cushion)) return null;
    previous = t;
    cushionPoints.push(point);
    sequence.push(cushion.name);
  }
  return { cushionPoints, sequence, cueDist };
}

/** Gap (mm) between a moving ball center and the nearest capture circle.
 * Includes the whole segment, even if both endpoints are outside the pocket. */
export function pocketClearance(points) {
  let minimum = Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    for (const pocket of POCKET_POSITIONS) {
      const d2 = distToSegmentSq(pocket.x, pocket.y, a.x, a.y, b.x, b.y);
      if (d2 < (minimum + pocket.r) ** 2) minimum = Math.sqrt(d2) - pocket.r;
    }
  }
  return minimum;
}

// Under constant rolling deceleration the work needed for a leg scales with
// its length. A no-english rebound retains e² of translational energy. Count
// losses only for distance *after* each rail; this is a ranking proxy, not a
// shot speed prediction. The advisor scores the cut angle separately.
function rollingWorkDistance(cuePath, targetDist) {
  let work = targetDist;
  for (let i = cuePath.length - 1; i > 0; i--) {
    const a = cuePath[i - 1], b = cuePath[i];
    work += Math.hypot(b.x - a.x, b.y - a.y);
    if (i > 1) work /= PHYS_CUSHION_E_LOW ** 2;
  }
  return work;
}

/**
 * Calculate specular kick routes, in order of effective rolling distance.
 * Distances are in mm, angleDiff in radians. points ends in the ghost center
 * followed by the pocket for drawing. The target actually starts at its own
 * center, so totalDist must NOT include the 57.15 mm ghost-to-target gap.
 */
export function calculateKickRoutes(cueBall, targetBall, pocketTarget, obstacles, cushionCount, options = {}) {
  if (!isPlayableBallCenter(cueBall) || !isPlayableBallCenter(targetBall) ||
      !isFinitePoint(pocketTarget) || !Array.isArray(obstacles) ||
      !obstacles.every(isPlayableBallCenter)) return [];
  if (!targetPathClearsCushions(targetBall, pocketTarget) || pocketAtPoint(cueBall)) return [];
  const ghost = calcGhostBall(targetBall, pocketTarget);
  if (!isPlayableBallCenter(ghost)) return [];
  validateCushionCount(cushionCount);

  // Hard collision constraints use the actual ball diameter. Small positive
  // clearances are difficult, not impossible; the advisor penalizes them.
  const diameter = BALL_R * 2 - GEOMETRY_EPS;
  if (Math.hypot(targetBall.x - cueBall.x, targetBall.y - cueBall.y) < diameter ||
      pathHitsObstacle([targetBall, pocketTarget], obstacles, diameter)) return [];
  const targetDist = Math.hypot(pocketTarget.x - targetBall.x, pocketTarget.y - targetBall.y);
  const pocketAngle = Math.atan2(pocketTarget.y - targetBall.y, pocketTarget.x - targetBall.x);
  const validRoutes = [];

  for (let column = -cushionCount; column <= cushionCount; column++) {
    const rows = cushionCount - Math.abs(column);
    for (const row of rows ? [-rows, rows] : [0]) {
      const trace = traceImage(cueBall, ghost, column, row);
      if (!trace) continue;
      const { cushionPoints, sequence, cueDist } = trace;
      const last = cushionPoints.at(-1) || cueBall;
      const approach = Math.atan2(ghost.y - last.y, ghost.x - last.x);
      let angleDiff = Math.abs(approach - pocketAngle);
      if (angleDiff > Math.PI) angleDiff = 2 * Math.PI - angleDiff;
      // Preserve the training tool's conservative 50.4° maximum cut.
      if (angleDiff > Math.PI * 0.28) continue;

      const points = [{ x: cueBall.x, y: cueBall.y }, ...cushionPoints];
      if (pathHitsObstacle(points, [targetBall], diameter)) continue;
      points.push({ ...ghost });
      if (pathHitsObstacle(points, obstacles, diameter)) continue;
      const pocketClearanceMm = pocketClearance(points);
      if (pocketClearanceMm < -GEOMETRY_EPS) continue;

      const effectiveDist = rollingWorkDistance(points, targetDist);
      points.push({ x: pocketTarget.x, y: pocketTarget.y });
      validRoutes.push({
        points, cushionPoints, sequence, angleDiff, cueDist, targetDist,
        totalDist: cueDist + targetDist, effectiveDist, pocketClearanceMm,
      });
    }
  }
  validRoutes.sort((a, b) => a.effectiveDist - b.effectiveDist);
  const requestedLimit = Number.isInteger(options.limit) ? options.limit : 5;
  return validRoutes.slice(0, Math.max(1, Math.min(50, requestedLimit)));
}
