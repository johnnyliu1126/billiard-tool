// Opt-in offline check. No images are stored in this repository or uploaded.
// Usage, expected dataset revision and limitations: docs/photo-validation.md
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { analyzeTablePhoto } from '../photo-detection.mjs';
import { createPhotoSession, photoLayoutIssue } from '../photo-session.mjs';

const dataset = process.argv[2];
if (!dataset) {
  console.log('Usage: node tests/verify-photo-data.mjs "/path/to/project files/res/Dataset"');
} else {
  const development = [], holdout = [];
  for (const [index, clips] of [4, 2, 2, 2].entries()) {
    for (let clip = 1; clip <= clips; clip++) for (const frame of ['first', 'last']) {
      const group = index < 3 && frame === 'first' ? development : holdout;
      group.push(evaluate(`game${index + 1}_clip${clip}`, frame));
    }
  }
  console.table([...development, ...holdout].map(({ error, ...result }) => result));
  for (const [split, group] of Object.entries({ development, holdout, total: [...development, ...holdout] })) {
    const sum = key => group.reduce((n, r) => n + r[key], 0);
    console.log(split, {
      frames: group.length, truth: sum('truth'), matched: sum('matched'), falseMarks: sum('falseMarks'),
      missed: sum('missed'), cue: sum('cue'), wrongCue: sum('wrongCue'), complete: sum('complete'),
      meanMatchedPixels: sum('matched') ? +(sum('error') / sum('matched')).toFixed(2) : null,
    });
  }
}

function evaluate(clip, frame) {
  const folder = join(dataset, clip);
  const path = join(folder, 'frames', `frame_${frame}.png`);
  const data = execFileSync('python3', ['-c', [
    'from PIL import Image',
    'import sys',
    'im = Image.open(sys.argv[1])',
    'assert im.size == (1024, 576)',
    'sys.stdout.buffer.write(im.convert("RGBA").tobytes())',
  ].join('\n'), path], { maxBuffer: 1024 * 576 * 4 + 1024 });
  const image = { width: 1024, height: 576, data };
  const boxes = readFileSync(join(folder, 'bounding_boxes', `frame_${frame}_bbox.txt`), 'utf8');
  const truth = boxes.trim().split(/\r?\n/).map(line => {
    const [x, y, w, h, category] = line.trim().split(/\s+/).map(Number);
    if (![x, y, w, h, category].every(Number.isFinite) || w <= 0 || h <= 0) throw new Error('Invalid label: ' + line);
    return { x: x + w / 2, y: y + h / 2, radius: (w + h) / 4, cue: category === 1 };
  });
  if (truth.filter(p => p.cue).length !== 1) throw new Error('Expected exactly one cue label in ' + path);
  let session;
  try {
    session = createPhotoSession(image, analyzeTablePhoto(image));
  } catch (error) {
    // A calibration fallback is an automatic miss, not an omitted frame.
    if (!(error instanceof Error) || !/台面|台呢|四角|照片/.test(error.message)) throw error;
  }
  const markers = session?.markers ?? [];
  const pairs = [];
  for (const marker of markers) for (const box of truth) {
    const distance = Math.hypot(marker.sourceX - box.x, marker.sourceY - box.y);
    if (distance <= box.radius) pairs.push({ marker, box, distance, normalized: distance / box.radius });
  }
  const usedMarkers = new Set(), usedBoxes = new Set();
  let error = 0, cue = 0;
  for (const pair of pairs.sort((a, b) => a.normalized - b.normalized)) {
    const { marker, box, distance } = pair;
    if (usedMarkers.has(marker) || usedBoxes.has(box)) continue;
    usedMarkers.add(marker);
    usedBoxes.add(box);
    error += distance;
    if (marker.role === 'cue' && box.cue) cue = 1;
  }
  const matched = usedBoxes.size;
  const falseMarks = markers.length - matched, missed = truth.length - matched;
  const complete = Number(!missed && !falseMarks && cue === 1 && !photoLayoutIssue(session));
  const wrongCue = Number(!cue && markers.some(m => m.role === 'cue'));
  return { frame: clip + '/' + frame, truth: truth.length, matched, falseMarks, missed, cue, wrongCue, complete, error };
}
