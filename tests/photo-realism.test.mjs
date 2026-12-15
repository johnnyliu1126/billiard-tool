import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeTablePhoto, detectTableQuad } from '../photo-detection.mjs';
import { createPhotoSession, photoLayoutIssue } from '../photo-session.mjs';

const background = [30, 29, 28, 255];
const blue = [47, 156, 211, 255];
const green = [24, 169, 101, 255];
const ivory = [238, 228, 161, 255];
const red = [198, 28, 36, 255];

function frame(width, height, pixel) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    data.set(pixel(x, y), 4 * (y * width + x));
  }
  return { width, height, data };
}

function disk(image, cx, cy, r, color) {
  for (let y = Math.ceil(cy - r); y <= cy + r; y++) for (let x = Math.ceil(cx - r); x <= cx + r; x++) {
    if ((x - cx) ** 2 + (y - cy) ** 2 > r ** 2) continue;
    const rgb = typeof color === 'function' ? color(x, y) : color;
    image.data.set(rgb, 4 * (y * image.width + x));
  }
}

// The near, short rail spans more pixels than either long rail. Draw spheres
// in source pixels, NOT circles on the bed warped by the detector's own math.
function obliqueView() {
  const halfWidth = y => 178 + 227 * (y - 66) / 420;
  const photo = frame(940, 550, (x, y) => {
    if (y < 66 || y > 486 || Math.abs(x - 470) > halfWidth(y)) return background;
    if (Math.abs(x - 470) < 2 && y < 105) return ivory; // thin cue entering from the top
    return green;
  });
  const markers = [[543, 128, ivory], [420, 230, red], [300, 411, [55, 46, 145, 255]]];
  for (const [x, y, color] of markers) disk(photo, x, y, halfWidth(y) * 0.045, color);
  disk(photo, 442, 335, 4, background); // printed foot spot
  return { photo, markers };
}

describe('source-space photo fitting', () => {
  it('recovers the long axis in an end-on photo even when the near rail spans the widest pair of points', () => {
    const { photo } = obliqueView();
    const { quad } = detectTableQuad(photo);
    const expected = [[65, 486], [292, 66], [648, 66], [875, 486]];
    expected.forEach(([x, y], i) => assert.ok(Math.hypot(x - quad[i].x, y - quad[i].y) < 3));
  });

  it('finds near and far spheres at different scales without turning a foot spot into a ball', () => {
    const { photo, markers } = obliqueView();
    const result = analyzeTablePhoto(photo);
    const session = createPhotoSession(photo, result);
    assert.match(result.warnings.join('；'), /贴库|偏斜/);
    assert.equal(photoLayoutIssue(session), '');
    assert.equal(session.markers.length, markers.length);
    for (const [x, y, color] of markers) assert.ok(session.markers.some(m =>
      m.role === (color === ivory ? 'cue' : 'object') && Math.hypot(m.sourceX - x, m.sourceY - y) < 3));
  });

  it('uses the original source and the supplied manual corners on re-detection', () => {
    const { photo } = obliqueView();
    const quad = [{ x: 65, y: 486 }, { x: 292, y: 66 }, { x: 648, y: 66 }, { x: 875, y: 486 }];
    const corrected = analyzeTablePhoto(photo, { quad, outputWidth: 380 });
    assert.deepEqual(corrected.quad, quad);
    assert.equal(corrected.balls.length, 3);
    assert.equal(corrected.balls[0].kind, 'cue');
    assert.equal(corrected.requiresCalibration, false);
    assert.throws(() => analyzeTablePhoto(photo, { quad: [quad[0], quad[2], quad[1], quad[3]] }), /四角/);
  });

  it('uses a repeated inner seam instead of the identically colored outer cushion or dark blue floor', () => {
    const photo = frame(860, 490, (x, y) => {
      const inset = Math.min(x - 60, 800 - x, y - 50, 440 - y);
      if (inset < 0) return [15, 39, 64, 255];
      if (inset >= 15 && inset <= 18) return [22, 99, 128, 255];
      return blue;
    });
    disk(photo, 419, 61, 16, background);
    disk(photo, 190, 320, 8, ivory);
    disk(photo, 570, 207, 8, (_x, y) => Math.abs(y - 207) < 2 ? red : [248, 243, 238, 255]);
    const result = analyzeTablePhoto(photo);
    assert.equal(result.clipped, false);
    assert.equal(result.balls.length, 2);
    assert.ok(Math.abs(result.quad[0].x - 75) < 3);
    assert.ok(Math.abs(result.quad[0].y - 65) < 3);
    const cue = createPhotoSession(photo, result).markers.find(m => m.role === 'cue');
    assert.ok(cue && Math.hypot(cue.sourceX - 190, cue.sourceY - 320) < 2);
  });
});
