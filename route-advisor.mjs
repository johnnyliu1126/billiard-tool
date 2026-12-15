import { BALL_R, calculateKickRoutes, distToSegmentSq, pocketClearance } from './mirror-method.mjs';

function ballClearance(points, obstacles) {
  let minimumSq = Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    for (const obstacle of obstacles) {
      minimumSq = Math.min(minimumSq,
        distToSegmentSq(obstacle.x, obstacle.y, a.x, a.y, b.x, b.y));
    }
  }
  return Math.sqrt(minimumSq) - BALL_R * 2;
}

// Move one ball at a time. The center + eight offsets for each ball test
// independent measurement errors, not the probability of making the shot.
// Callers passing [dx, dy] pairs retain the original cue-only convention.
const OFFSETS = [
  [-12, 0], [12, 0], [0, -12], [0, 12],
  [-8, -8], [8, -8], [-8, 8], [8, 8],
];
const DEFAULT_JITTERS = [[0, 0], ...OFFSETS, ...OFFSETS.map(([x, y]) => [0, 0, x, y])];
const sequenceKey = route => route.sequence.join(',');

// One solve gives every candidate sequence in a perturbed scene. Reuse the
// results for all routes, not once per route; no cache survives a layout edit.
function buildToleranceEvaluator(scene, options) {
  const solver = options.solver || calculateKickRoutes;
  const jitters = options.jitters || DEFAULT_JITTERS;
  const counts = new Map();
  for (const [dx, dy, tx = 0, ty = 0] of jitters) {
    const cue = { x: scene.cue.x + dx, y: scene.cue.y + dy };
    const target = { x: scene.target.x + tx, y: scene.target.y + ty };
    const candidates = solver(cue, target, scene.pocket, scene.obstacles || [], scene.cushionCount, { limit: 20 });
    for (const key of new Set(candidates.map(sequenceKey))) {
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  return route => ({ kept: counts.get(sequenceKey(route)) || 0, total: jitters.length });
}

export function evaluateGeometryTolerance(route, scene, options = {}) {
  return buildToleranceEvaluator(scene, options)(route);
}

export function assessRouteQuality(route, scene, options = {}) {
  const cuePath = route.points.slice(0, -1);
  const obstacles = scene.obstacles || [];
  const cueClearanceMm = ballClearance(cuePath, obstacles);
  const targetClearanceMm = ballClearance([scene.target, scene.pocket], obstacles);
  const clearanceMm = Math.min(cueClearanceMm, targetClearanceMm);
  const cutAngleDeg = Math.abs(route.angleDiff || 0) * 180 / Math.PI;

  // Before contact every pocket, including the selected pocket, can capture
  // the cue. Do not imply a prediction of its post-impact follow/draw path.
  const pocketClearanceMm = route.pocketClearanceMm ?? pocketClearance(cuePath);
  const scratch = Math.min(1, Math.max(0, 1 - pocketClearanceMm / (2 * BALL_R)));
  const tolerance = (options.toleranceEvaluator || evaluateGeometryTolerance)(route, scene, options);
  const toleranceRatio = tolerance.total ? tolerance.kept / tolerance.total : 0;
  const distancePenalty = (route.effectiveDist || route.totalDist) / 100;
  const cutPenalty = cutAngleDeg * 1.1;
  const clearancePenalty = Number.isFinite(clearanceMm) ? Math.max(0, 180 - clearanceMm) * 0.42 : 0;
  const scratchPenalty = scratch * 60;
  const tolerancePenalty = (1 - toleranceRatio) * 95;
  const score = distancePenalty + cutPenalty + clearancePenalty + scratchPenalty + tolerancePenalty;

  const closest = cueClearanceMm <= targetClearanceMm ? '母球' : '目标球';
  const clearanceText = Number.isFinite(clearanceMm)
    ? `${closest}过障碍余量${clearanceMm < 6 ? '仅' : '约'} ${Math.max(0, Math.round(clearanceMm))} mm`
    : '路径上无障碍球';
  const scratchText = scratch > 0
    ? `碰球前距落袋边界约 ${Math.max(0, Math.round(pocketClearanceMm))} mm`
    : '碰球前远离袋口';
  return {
    ...route,
    score,
    qualityScore: score,
    metrics: {
      cutAngleDeg, clearanceMm, cueClearanceMm, targetClearanceMm,
      pocketClearanceMm, scratchRisk: scratch, tolerance,
    },
    explanation: `容错：球位扰动样本 ${tolerance.kept}/${tolerance.total} 保留同一库序；${clearanceText}；切球角 ${cutAngleDeg.toFixed(1)}°；${scratchText}；行程约 ${(route.totalDist / 1000).toFixed(2)} m`,
  };
}

export function rankRouteAdvice(routes, scene, options = {}) {
  if (!routes.length) return [];
  const toleranceEvaluator = options.toleranceEvaluator || buildToleranceEvaluator(scene, options);
  return routes
    .map(route => assessRouteQuality(route, scene, { ...options, toleranceEvaluator }))
    .sort((a, b) => a.qualityScore - b.qualityScore);
}
