// Optional local spot benchmark; not a mobile benchmark or a CI threshold.
// Usage: node tests/benchmark-routes.mjs [/path/to/baseline/mirror-method.mjs]
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import * as current from '../mirror-method.mjs';

const scenes = [
  [380, 280, 1490, 710, 0], [680, 280, 1750, 240, 2],
  [1170, 900, 420, 540, 5], [1600, 630, 2100, 320, 1], [620, 970, 2130, 750, 4],
];
const obstacles = [{ x: 1100, y: 540 }, { x: 2000, y: 965 }, { x: 970, y: 230 }];

function batch(api) {
  let count = 0;
  for (const [cx, cy, tx, ty, pocket] of scenes) {
    count += api.calculateKickRoutes(
      { x: cx, y: cy }, { x: tx, y: ty }, api.POCKET_POSITIONS[pocket], obstacles, 5,
    ).length;
  }
  return count;
}

function benchmark(label, api) {
  for (let i = 0; i < 40; i++) batch(api);
  const times = [];
  let retained = 0;
  for (let run = 0; run < 5; run++) {
    const t = performance.now();
    retained = 0;
    for (let i = 0; i < 400; i++) retained += batch(api);
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  return { version: label, fiveRailQueries: 2000, medianMs: +times[2].toFixed(2), candidatesPerFiveScenes: retained / 400 };
}

const results = [];
if (process.argv[2]) {
  const baseline = await import(pathToFileURL(resolve(process.argv[2])));
  results.push(benchmark('baseline', baseline));
}
results.push(benchmark('current', current));
console.table(results);
