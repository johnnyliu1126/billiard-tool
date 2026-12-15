import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BALL_R, TABLE_W, TABLE_H } from '../mirror-method.mjs';
import { detectTableQuad, rectifyTableImage, detectBallsOnTable, analyzeTablePhoto } from '../photo-detection.mjs';
import {
  createManualPhotoSession, movePhotoCorner, addPhotoMarker, movePhotoMarker,
  removePhotoMarker, photoLayoutIssue, tableToImagePoint, imageToTablePoint,
} from '../photo-session.mjs';

const DARK = [23, 23, 23, 255];
const FELT = [18, 126, 80, 255];
const WHITE = [240, 237, 227, 255];
const RED = [210, 40, 31, 255];

function frame(width, height, color = FELT) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set(color, i);
  return { width, height, data };
}

function disk(image, cx, cy, radius, color) {
  for (let y = Math.max(0, Math.floor(cy - radius)); y <= Math.min(image.height - 1, cy + radius); y++) {
    for (let x = Math.max(0, Math.floor(cx - radius)); x <= Math.min(image.width - 1, cx + radius); x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > radius ** 2) continue;
      image.data.set(typeof color === 'function' ? color(x, y) : color, (y * image.width + x) * 4);
    }
  }
}

function table(quad, width = 640, height = 400) {
  const image = frame(width, height, DARK);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (quad.every((a, i) => {
      const b = quad[(i + 1) % 4];
      return (b.x - a.x) * (y - a.y) >= (b.y - a.y) * (x - a.x);
    })) image.data.set([15, 123, 185, 255], (y * width + x) * 4);
  }
  return image;
}

function nearest(points, location) {
  return Math.min(...points.map(p => Math.hypot(location.x - p.x, location.y - p.y)));
}

describe('photo calibration under imperfect views', () => {
  it('fits the long rail edges rather than the cut-outs of the six pockets', () => {
    const corners = [{ x: 69, y: 51 }, { x: 555, y: 70 }, { x: 601, y: 346 }, { x: 36, y: 320 }];
    const image = table(corners);
    for (const point of corners) disk(image, point.x, point.y, 18, DARK);
    disk(image, 310, 61, 12, DARK);
    disk(image, 319, 333, 12, DARK);
    const fitted = detectTableQuad(image).quad;
    corners.forEach((corner, i) => assert.ok(nearest([fitted[i]], corner) < 2, JSON.stringify(fitted)));
    const cue = { x: 730, y: 580 };
    const pixel = tableToImagePoint(cue, corners);
    assert.ok(nearest([imageToTablePoint(pixel, fitted)], cue) < 5, 'photo mapping error must be under 5 mm on this synthetic fixture');
  });

  it('finds all four distinct corners when the long rails run at 45 degrees', () => {
    const corners = [{ x: 135, y: 27 }, { x: 355, y: 247 }, { x: 245, y: 357 }, { x: 25, y: 137 }];
    const image = table(corners, 384, 384);
    const { quad } = detectTableQuad(image);
    corners.forEach(corner => assert.ok(nearest(quad, corner) < 2));
    assert.ok(nearest([quad[1]], quad[0]) > 300, 'long rail must map to the horizontal table axis');
  });

  it('flags partial tables rather than silently treating image boundaries as calibrated rails', () => {
    const image = table([{ x: -100, y: 55 }, { x: 540, y: 60 }, { x: 590, y: 350 }, { x: -60, y: 340 }]);
    const result = analyzeTablePhoto(image);
    assert.match(result.warnings.join('；'), /完整|裁切|边缘/);
  });

  it('requires manual calibration when clipping also hides the rail directions', () => {
    const image = table([{ x: 100, y: 0 }, { x: 738, y: 70 }, { x: 490, y: 410 }, { x: -80, y: 160 }], 760, 380);
    disk(image, 290, 120, 10, WHITE);
    disk(image, 510, 250, 10, RED);
    const result = analyzeTablePhoto(image);
    assert.equal(result.requiresCalibration, true);
    assert.deepEqual(result.balls, []);
    assert.match(result.warnings.join('；'), /四角/);
  });

  it('rejects an invalid input image, crossed corners and non-finite transforms', () => {
    const image = frame(160, 80);
    const session = createManualPhotoSession(image);
    const [a, b, c, d] = session.quad;
    assert.throws(() => rectifyTableImage(image, [a, b, d, c]), /四角/);
    assert.throws(() => rectifyTableImage(image, [a, b, c, { x: NaN, y: 30 }]), /四角/);
    assert.throws(() => detectTableQuad({ width: -1, height: 3, data: [] }), /照片数据/);
  });
});

describe('cue and object discrimination', () => {
  it('splits three touching objects of the same color, without splitting an angled cue into balls', () => {
    const image = frame(760, 380);
    disk(image, 110, 210, 8.54, WHITE);
    for (const x of [320, 337.1, 354.2]) disk(image, x, 170, 8.54, RED);
    const cos = Math.cos(0.3), sin = Math.sin(0.3);
    for (let y = 60; y < 162; y++) for (let x = 205; x < 460; x++) {
      const along = (x - 210) * cos + (y - 80) * sin;
      const normal = (y - 80) * cos - (x - 210) * sin;
      if (along >= 0 && along < 245 && Math.abs(normal) < 7.5) image.data.set(WHITE, (y * image.width + x) * 4);
    }
    const balls = detectBallsOnTable(image);
    assert.equal(balls.length, 4);
    assert.equal(balls[0].kind, 'cue');
    assert.ok(Math.abs(balls[0].imageX - 110) < 1);
    for (const x of [320, 337.1, 354.2]) {
      assert.ok(balls.some(b => b.kind === 'object' && Math.hypot(b.imageX - x, b.imageY - 170) < 1));
    }
  });

  it('keeps the cue and object distinguishable across a strong lighting gradient', () => {
    const image = frame(760, 380);
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
      const k = 0.42 + x / image.width * 1.35;
      image.data.set([18 * k, 126 * k, 80 * k, 255], (y * image.width + x) * 4);
    }
    disk(image, 55, 200, 8.6, WHITE);
    disk(image, 708, 180, 8.6, RED);
    const balls = detectBallsOnTable(image);
    assert.equal(balls.length, 2);
    assert.ok(Math.abs(balls.find(b => b.kind === 'cue')?.imageX - 55) < 1);
    assert.ok(Math.abs(balls.find(b => b.kind === 'object')?.imageX - 708) < 1);
  });

  it('does not promote a predominantly white striped object to cue, even without the true cue', () => {
    const image = frame(760, 380);
    disk(image, 160, 80, 8.5, (_x, y) => Math.abs(y - 80) <= 1 ? RED : WHITE);
    disk(image, 390, 120, 8.5, RED);
    const noCue = detectBallsOnTable(image);
    assert.equal(noCue.length, 2);
    assert.equal(noCue.some(b => b.kind === 'cue'), false);
    disk(image, 600, 280, 8.2, [219, 210, 203, 255]);
    const withCue = detectBallsOnTable(image);
    assert.equal(withCue.length, 3);
    assert.ok(Math.abs(withCue.find(b => b.kind === 'cue')?.imageX - 600) < 1);
  });

  it('rejects a small reflection rather than relabelling it as an obstacle', () => {
    const image = frame(508, 254);
    disk(image, 102, 70, 6, WHITE);
    disk(image, 250, 110, 4, [255, 255, 255, 255]);
    disk(image, 340, 150, 6, RED);
    const balls = detectBallsOnTable(image);
    assert.equal(balls.length, 2);
    assert.ok(Math.abs(balls.find(b => b.kind === 'cue')?.imageX - 102) < 1);
  });

  it('keeps rail-side centers accurate and within the playable ball-center rectangle', () => {
    const image = frame(760, 380);
    disk(image, 156, 8.6, 8.6, WHITE);
    disk(image, 750.4, 170, 8.6, RED);
    const balls = detectBallsOnTable(image);
    assert.equal(balls.length, 2);
    assert.ok(Math.abs(balls[0].y - BALL_R) < 2);
    assert.ok(Math.abs(balls[1].x - (TABLE_W - BALL_R)) < 2);
    for (const ball of balls) {
      assert.ok(ball.x >= BALL_R && ball.x <= TABLE_W - BALL_R);
      assert.ok(ball.y >= BALL_R && ball.y <= TABLE_H - BALL_R);
    }
  });

  it('warns before truncating excess ball candidates to a legal 16-ball scene', () => {
    const image = table([{x: 40, y: 60}, {x: 599, y: 60}, {x: 599, y: 339}, {x: 40, y: 339}]);
    for (let i = 0; i < 17; i++) disk(image, 100 + (i % 6) * 80, 120 + Math.floor(i / 6) * 75, 6.3, i ? RED : WHITE);
    const { balls, warnings } = analyzeTablePhoto(image);
    assert.equal(balls.length, 16);
    assert.match(warnings.join('；'), /过多|16/);
  });
});

describe('recoverable manual correction', () => {
  it('starts with an empty portrait photo; keeps its long axis and ignores invalid corner edits', () => {
    const session = createManualPhotoSession({ width: 360, height: 720 });
    assert.equal(session.markers.length, 0);
    assert.equal(photoLayoutIssue(session), '');
    assert.ok(session.quad[0].y > session.quad[1].y);
    assert.strictEqual(movePhotoCorner(session, 0, session.quad[2]), session);
    assert.strictEqual(movePhotoCorner(session, 1, { x: NaN, y: 70 }), session);
    assert.strictEqual(movePhotoCorner(session, 1, { x: 330, y: 650 }), session);
    assert.strictEqual(addPhotoMarker(session, { x: 0, y: 0 }), session);
  });

  it('flags overlaps and markers excluded by a corner edit, and lets users recover the same marker', () => {
    let session = createManualPhotoSession({ width: 800, height: 500 });
    session = addPhotoMarker(session, { x: 130, y: 100 }, 'cue');
    session = addPhotoMarker(session, { x: 140, y: 100 });
    assert.match(photoLayoutIssue(session), /重叠/);
    session = movePhotoMarker(session, 'ball-2', { x: 500, y: 300 });
    assert.equal(photoLayoutIssue(session), '');
    session = movePhotoCorner(session, 0, { x: 260, y: 130 });
    assert.match(photoLayoutIssue(session), /台面外/);
    assert.equal(session.markers[0].sourceX, 130);
    session = movePhotoMarker(session, 'ball-1', { x: 360, y: 240 });
    assert.equal(photoLayoutIssue(session), '');
    assert.strictEqual(movePhotoMarker(session, 'ball-1', { x: 0, y: 22 }), session);
  });

  it('does not silently create a seventeenth marker', () => {
    let session = createManualPhotoSession({ width: 800, height: 500 });
    for (let i = 0; i < 16; i++) session = addPhotoMarker(session, { x: 100 + i * 40, y: 100 });
    assert.equal(session.markers.length, 16);
    assert.strictEqual(addPhotoMarker(session, { x: 125, y: 300 }), session);
    session = removePhotoMarker(session, 'ball-5');
    session = addPhotoMarker(session, { x: 125, y: 300 });
    assert.equal(session.markers.at(-1).id, 'ball-17');
    assert.equal(photoLayoutIssue(session), '');
  });
});
