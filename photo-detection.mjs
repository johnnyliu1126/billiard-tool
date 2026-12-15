import {
  TABLE_W,
  TABLE_H,
  BALL_R,
  POCKET_POSITIONS,
  calculateKickRoutes,
} from './mirror-method.mjs';
import { createPhotoProjector, isUsablePhotoQuad } from './photo-session.mjs';
import { rankRouteAdvice } from './route-advisor.mjs';

function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  if (h < 0) h += 360;
  return { h, s: max ? d / max : 0, v: max };
}

function hueDistance(a, b) {
  const d = Math.abs(a - b);
  return Math.min(d, 360 - d);
}

function validateImage(image) {
  if (!image || !Number.isInteger(image.width) || !Number.isInteger(image.height) ||
      image.width < 2 || image.height < 2 ||
      !image.data || image.data.length < image.width * image.height * 4) {
    throw new Error('照片数据无效');
  }
}

// A pocket is a cut-out in the cloth, not a table corner. Keep the outside
// contour (O(width + height) points) and fit the rails away from the pockets.
function outline(pixels, size, width, height) {
  const top = new Int32Array(width).fill(height), bottom = new Int32Array(width).fill(-1);
  const left = new Int32Array(height).fill(width), right = new Int32Array(height).fill(-1);
  for (let i = 0; i < size; i++) {
    const x = pixels[i] % width, y = Math.floor(pixels[i] / width);
    top[x] = Math.min(top[x], y); bottom[x] = Math.max(bottom[x], y);
    left[y] = Math.min(left[y], x); right[y] = Math.max(right[y], x);
  }
  const points = [];
  for (let x = 0; x < width; x++) if (bottom[x] >= 0) points.push({ x, y: top[x] }, { x, y: bottom[x] });
  for (let y = 0; y < height; y++) if (right[y] >= 0) points.push({ x: left[y], y }, { x: right[y], y });
  return points;
}

function railLine(points, a, b, tolerance) {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const ux = (b.x - a.x) / length, uy = (b.y - a.y) / length;
  const samples = [];
  for (const p of points) {
    const along = (p.x - a.x) * ux + (p.y - a.y) * uy;
    const normal = (p.y - a.y) * ux - (p.x - a.x) * uy;
    if (along > length * 0.1 && along < length * 0.9 && Math.abs(normal) < tolerance) {
      samples.push({ along, normal });
    }
  }
  // Start with a robust slope from the two halves. A side pocket or a ball
  // touching the rail should not tilt the fitted line toward the table center.
  const center = group => ({
    along: median(group.map(p => p.along)),
    normal: median(group.map(p => p.normal)),
  });
  const first = center(samples.filter(p => p.along < length * 0.5));
  const last = center(samples.filter(p => p.along >= length * 0.5));
  let slope = (last.normal - first.normal) / (last.along - first.along);
  if (!Number.isFinite(slope)) return null;
  let offset = first.normal - first.along * slope;
  const inliers = samples.filter(p => Math.abs(p.normal - slope * p.along - offset) <= Math.max(1.5, tolerance * 0.05));
  if (inliers.length < Math.max(6, length * 0.3)) return null;
  let t = 0, s = 0, tt = 0, ts = 0;
  for (const { along, normal } of inliers) {
    t += along; s += normal; tt += along * along; ts += along * normal;
  }
  const n = inliers.length;
  if (n * tt - t * t < 1e-6) return null;
  slope = (n * ts - t * s) / (n * tt - t * t);
  offset = (s - slope * t) / n;
  const x = -uy - slope * ux, y = ux - slope * uy;
  return { x, y, c: x * a.x + y * a.y + offset };
}

// Find an ordered support polygon, then remove short pocket bevels before
// fitting the long straight edges. Picking the longest pair of pixels alone
// can select both ends of the near rail in a strongly foreshortened photo.
function outlineQuad(points) {
  const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const hullHalf = sorted => {
    const half = [];
    for (const p of sorted) {
      while (half.length > 1 && cross(half.at(-2), half.at(-1), p) <= 0) half.pop();
      half.push(p);
    }
    half.pop();
    return half;
  };
  const sorted = points.slice().sort((p, q) => p.x - q.x || p.y - q.y);
  const hull = [...hullHalf(sorted), ...hullHalf(sorted.reverse())];
  while (hull.length > 4) {
    const n = hull.length;
    let min = Infinity, remove = 0;
    for (let i = 0; i < n; i++) {
      const loss = cross(hull[(i + n - 1) % n], hull[i], hull[(i + 1) % n]);
      if (loss < min) { min = loss; remove = i; }
    }
    hull.splice(remove, 1);
  }
  return hull;
}

// Perspective can make the short rail look longer than the long one. Compare
// the lengths of the two axes in camera space. The pinhole focal estimate
// only breaks ambiguous ties; it is not a calibration of the user's camera.
function orientQuad(quad, width, height) {
  const project = createPhotoProjector([
    { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 },
  ], quad);
  const origin = project(0, 0);
  const length = (u, v) => {
    const mid = project(u / 2, v / 2), end = project(u, v);
    const first = Math.hypot(mid.x - origin.x, mid.y - origin.y);
    const last = Math.hypot(end.x - mid.x, end.y - mid.y);
    const z = first / last;
    return { z, length: Math.hypot(z * (end.x - width / 2) - (origin.x - width / 2),
      z * (end.y - height / 2) - (origin.y - height / 2), (z - 1) * Math.max(width, height)) };
  };
  // When the camera looks down a single axis, perspective taper is more
  // informative than apparent length in the ambiguous near-square range.
  const a = length(1, 0), b = length(0, 1);
  const ratio = a.length / b.length;
  const ta = Math.abs(Math.log(a.z)), tb = Math.abs(Math.log(b.z));
  const taper = Math.max(ta, tb) > 0.2 && Math.min(ta, tb) < 0.06;
  const across = taper && ratio > 0.67 && ratio < 1.5 ? ta < tb : ratio < 1;
  if (across) quad.push(quad.shift());
  const dx = quad[1].x - quad[0].x + quad[2].x - quad[3].x;
  const dy = quad[1].y - quad[0].y + quad[2].y - quad[3].y;
  if (Math.abs(dx) >= Math.abs(dy) ? dx < 0 : dy > 0) quad.push(...quad.splice(0, 2));
  return quad;
}

const TABLE_RECT = [
  { x: 0, y: 0 }, { x: TABLE_W, y: 0 },
  { x: TABLE_W, y: TABLE_H }, { x: 0, y: TABLE_H },
];

// Cushions are often covered with exactly the same cloth as the bed. Use a
// shadow seam only where it recurs along most of a rail, excluding pockets.
// A plain uninterrupted synthetic edge needs no correction.
function innerRails(image, quad) {
  const project = createPhotoProjector(TABLE_RECT, quad);
  const inset = TABLE_RECT.map((a, i) => {
    const b = TABLE_RECT[(i + 1) % 4];
    const ux = Math.sign(b.x - a.x), uy = Math.sign(b.y - a.y);
    const profiles = [];
    for (let k = 3; k <= 29; k++) {
      if (Math.abs(16 - k) <= 2) continue;
      const x = a.x + (b.x - a.x) * k / 32, y = a.y + (b.y - a.y) * k / 32;
      const profile = [];
      for (let j = 0; j <= 36; j++) {
        const offset = j * BALL_R / 8;
        const p = project(x - uy * offset, y + ux * offset);
        profile.push(Math.max(...sampleColor(image, p.x, p.y)));
      }
      profiles.push(profile);
    }
    const v = profiles[0].map((_, j) => median(profiles.map(p => p[j])));
    const outer = Math.max(...v.slice(1, 7));
    const inner = median(v.slice(31));
    const low = Math.min(...v.slice(6, 27));
    if (Math.min(inner, outer) - low < Math.max(13, inner * 0.12)) return 0;
    const start = v.findIndex((value, j) => j >= 4 && value <= low + (outer - low) * 0.55);
    const end = v.findIndex((value, j) => j > start && value >= low + (inner - low) * 0.55);
    // The shadow extends inward on the bed. Its leading edge, not
    // its darkest/central pixel, approximates the cushion nose.
    return start >= 0 && end > start ? start * BALL_R / 8 : 0;
  });
  return TABLE_RECT.map(({ x, y }) => project(x === 0 ? inset[3] : TABLE_W - inset[1], y === 0 ? inset[0] : TABLE_H - inset[2]));
}

function fitTable(points, width, height) {
  const initial = outlineQuad(points);
  if (!isUsablePhotoQuad(initial)) throw new Error('无法确认台面四角，请手动校正或重新拍摄');
  const edgeLength = (p, q) => Math.hypot(q.x - p.x, q.y - p.y);
  const span = Math.min(...initial.map((p, i) => edgeLength(p, initial[(i + 1) % 4])));
  const lines = initial.map((p, i) => railLine(points, p, initial[(i + 1) % 4], Math.max(4, span * 0.13)));
  const corners = initial.map((p, i) => {
    const prev = lines[(i + 3) % 4], next = lines[i];
    if (!prev || !next) return p;
    const det = prev.x * next.y - prev.y * next.x;
    if (Math.abs(det) < 0.02) return p;
    const x = (prev.c * next.y - prev.y * next.c) / det;
    const y = (prev.x * next.c - prev.c * next.x) / det;
    if (Math.hypot(x - p.x, y - p.y) > span * 0.22) return p;
    return { x: Math.min(width - 1, Math.max(0, x)), y: Math.min(height - 1, Math.max(0, y)) };
  });
  const quad = isUsablePhotoQuad(corners) ? corners : initial;
  orientQuad(quad, width, height);
  const clipped = points.filter(p => p.x === 0 || p.x === width - 1 || p.y === 0 || p.y === height - 1).length > span * 0.12;
  return { quad, clipped, weakFit: lines.includes(null) };
}

/** Screen-clockwise felt corners; the first edge maps to table width. */
export function detectTableQuad(image) {
  validateImage(image);
  const { width, height, data } = image;
  const bins = new Float64Array(36);
  // Reject very dark, similarly colored floors without imposing a fixed exposure.
  const brightness = Array.from({ length: 36 }, () => []);
  const step = Math.max(1, Math.floor(Math.min(width, height) / 260));
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 4;
      const hsv = rgbToHsv(data[i], data[i + 1], data[i + 2]);
      if (data[i + 3] >= 128 && hsv.h >= 65 && hsv.h <= 230 && hsv.s >= 0.28 && hsv.v >= 0.16) {
        const bin = Math.floor(hsv.h / 10);
        bins[bin] += 0.35 + hsv.s;
        brightness[bin].push(hsv.v);
      }
    }
  }
  let dominantBin = -1;
  for (let i = 0; i < bins.length; i++) if (dominantBin < 0 || bins[i] > bins[dominantBin]) dominantBin = i;
  if (dominantBin < 0 || bins[dominantBin] < 20) throw new Error('未识别到台面，请让绿色或蓝色台呢完整入镜');
  const dominantHue = dominantBin * 10 + 5;
  const minBrightness = Math.max(0.12, median(brightness[dominantBin]) * 0.43);

  const mask = new Uint8Array(width * height);
  let maskCount = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const hsv = rgbToHsv(data[i], data[i + 1], data[i + 2]);
      if (data[i + 3] >= 128 && hsv.s >= 0.22 && hsv.v >= minBrightness && hueDistance(hsv.h, dominantHue) <= 24) {
        mask[y * width + x] = 1;
        maskCount++;
      }
    }
  }
  if (maskCount < width * height * 0.08) throw new Error('未识别到台面，请让绿色或蓝色台呢完整入镜');

  // Keep the largest connected felt region so clothing and nearby objects do not shift the corners.
  let bestSize = 0, boundary;
  const queue = new Int32Array(mask.length);
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start]) continue;
    let head = 0, tail = 0;
    queue[tail++] = start;
    mask[start] = 0;
    while (head < tail) {
      const p = queue[head++];
      const x = p % width, y = Math.floor(p / width);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const n = ny * width + nx;
          if (mask[n]) { mask[n] = 0; queue[tail++] = n; }
        }
      }
    }
    if (tail > bestSize && tail >= width * height * 0.07) {
      bestSize = tail;
      boundary = outline(queue, tail, width, height);
    }
  }
  if (!boundary) throw new Error('未识别到连续台面，请避开遮挡并重新拍摄');
  const { quad, clipped, weakFit } = fitTable(boundary, width, height);
  const corners = !clipped && !weakFit ? innerRails(image, quad) : quad;
  const polygonArea = Math.abs(quad.reduce((sum, p, i) => {
    const q = quad[(i + 1) % 4];
    return sum + p.x * q.y - q.x * p.y;
  }, 0)) / 2;
  if (polygonArea < width * height * 0.06) throw new Error('台面范围太小，请靠近一些并重新拍摄');
  const fillRatio = Math.min(bestSize / polygonArea, polygonArea / bestSize);
  const coverage = Math.min(1, polygonArea / (width * height * 0.36));
  return {
    quad: corners,
    dominantHue,
    clipped, weakFit,
    confidence: (fillRatio * 0.65 + coverage * 0.35) * (clipped ? 0.45 : 1) * (weakFit ? 0.7 : 1),
  };
}

export function rectifyTableImage(image, quad, outputWidth = 760, outputHeight = Math.round(outputWidth / 2)) {
  validateImage(image);
  if (!isUsablePhotoQuad(quad)) throw new Error('台面四角数据无效');
  const width = Math.max(100, Math.round(outputWidth));
  const height = Math.max(50, Math.round(outputHeight));
  if (!Number.isFinite(width * height) || width * height > 16e6) throw new Error('透视校正尺寸无效');
  const project = createPhotoProjector([
    { x: 0, y: 0 }, { x: width - 1, y: 0 },
    { x: width - 1, y: height - 1 }, { x: 0, y: height - 1 },
  ], quad);
  const out = new Uint8ClampedArray(width * height * 4);
  const { data } = image;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = project(x, y);
      const sx = Math.max(0, Math.min(image.width - 1, p.x));
      const sy = Math.max(0, Math.min(image.height - 1, p.y));
      const x0 = Math.floor(sx), y0 = Math.floor(sy);
      const x1 = Math.min(image.width - 1, x0 + 1), y1 = Math.min(image.height - 1, y0 + 1);
      const fx = sx - x0, fy = sy - y0;
      const oi = (y * width + x) * 4;
      for (let c = 0; c < 4; c++) {
        const a = data[(y0 * image.width + x0) * 4 + c] * (1 - fx) + data[(y0 * image.width + x1) * 4 + c] * fx;
        const b = data[(y1 * image.width + x0) * 4 + c] * (1 - fx) + data[(y1 * image.width + x1) * 4 + c] * fx;
        out[oi + c] = a * (1 - fy) + b * fy;
      }
    }
  }
  return { width, height, data: out };
}

function median(values) {
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)];
}

function tableColor(image) {
  const rs = [], gs = [], bs = [];
  const marginX = Math.round(image.width * 0.04), marginY = Math.round(image.height * 0.07);
  const step = Math.max(2, Math.floor(image.width / 160));
  for (let y = marginY; y < image.height - marginY; y += step) {
    for (let x = marginX; x < image.width - marginX; x += step) {
      const i = (y * image.width + x) * 4;
      const hsv = rgbToHsv(image.data[i], image.data[i + 1], image.data[i + 2]);
      if (hsv.h >= 55 && hsv.h <= 240 && hsv.s > 0.18) {
        rs.push(image.data[i]); gs.push(image.data[i + 1]); bs.push(image.data[i + 2]);
      }
    }
  }
  if (rs.length < 20) throw new Error('透视校正后无法确认台呢颜色');
  const rgb = [median(rs), median(gs), median(bs)];
  return { rgb, hsv: rgbToHsv(...rgb) };
}

function colorDistance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / 441.7;
}

function sampleColor(image, x, y) {
  x = Math.max(0, Math.min(image.width - 1, Math.round(x)));
  y = Math.max(0, Math.min(image.height - 1, Math.round(y)));
  const i = (y * image.width + x) * 4;
  return [image.data[i], image.data[i + 1], image.data[i + 2]];
}

// Integer distance peaks can put touching centers less than one pixel too
// close. Resolve only that quantization error. Larger overlaps remain visible
// to the editor; never try to repair a badly calibrated scene by moving balls.
function resolvePixelContacts(balls, width, height) {
  const tolerance = Math.min(3.5, TABLE_W / (width - 1));
  const shift = (ball, dx, dy) => {
    ball.x = Math.max(BALL_R, Math.min(TABLE_W - BALL_R, ball.x + dx));
    ball.y = Math.max(BALL_R, Math.min(TABLE_H - BALL_R, ball.y + dy));
    ball.imageX = ball.x * (width - 1) / TABLE_W;
    ball.imageY = ball.y * (height - 1) / TABLE_H;
  };
  for (let pass = 0; pass < 24; pass++) {
    let changed = false;
    for (let i = 1; i < balls.length; i++) for (let j = 0; j < i; j++) {
      const a = balls[i], b = balls[j];
      const dx = a.x - b.x, dy = a.y - b.y;
      const distance = Math.hypot(dx, dy), overlap = 2 * BALL_R - distance;
      if (overlap <= 1e-7 || overlap > tolerance) continue;
      const f = (overlap + 1e-7) / (2 * distance);
      shift(a, dx * f, dy * f); shift(b, -dx * f, -dy * f);
      changed = true;
    }
    if (!changed) break;
  }
}

// Perspective correction applies to the plane, not to a sphere. A ball's
// outline in the photograph is nearly circular even when a circle printed on
// the cloth is a thin ellipse. The largest singular value of the local
// homography derivative gives its apparent radius at each depth.
function imageRadius(project, x, y, center) {
  const a = project(x + BALL_R, y), b = project(x, y + BALL_R);
  const ax = a.x - center.x, ay = a.y - center.y;
  const bx = b.x - center.x, by = b.y - center.y;
  const aa = ax * ax + ay * ay, bb = bx * bx + by * by;
  return Math.sqrt((aa + bb + Math.hypot(aa - bb, 2 * (ax * bx + ay * by))) * 0.5);
}

const rays = Array.from({ length: 20 }, (_, i) => ({
  x: Math.cos(i * Math.PI / 10), y: Math.sin(i * Math.PI / 10),
}));

// Score angular coverage and cloth around each candidate. The second
// pass also checks for a sharp transition at the fitted circumference.
function measureCircle(image, felt, cx, cy, r, detail = false) {
  let support = 0, cloth = 0, fill = 0, contrast = 0, edge = 0, subtle = 0, shadow = 0;
  const n = rays.length;
  for (const { x, y } of rays) {
    const inside = sampleColor(image, cx + x * r * 0.65, cy + y * r * 0.65);
    const outside = sampleColor(image, cx + x * r * 1.38, cy + y * r * 1.38);
    const d = colorDistance(inside, outside);
    const i = rgbToHsv(...inside), o = rgbToHsv(...outside);
    const onFelt = hueDistance(o.h, felt.hsv.h) < 18 && Math.abs(o.s - felt.hsv.s) < 0.25 && o.v > felt.hsv.v * 0.32;
    if (onFelt) cloth++;
    if (onFelt && hueDistance(i.h, o.h) < 15 && Math.abs(i.s - o.s) < 0.15) {
      if (i.v < o.v * 0.75) shadow++;
      if (i.v > o.v * 1.05 && d > 0.042) subtle++;
    }
    if (hueDistance(i.h, felt.hsv.h) > 14 || Math.abs(i.s - felt.hsv.s) > 0.16 || i.v < felt.hsv.v * 0.58) fill++;
    if (d > 0.078) support++;
    contrast += Math.min(d / 0.22, 1);
    if (detail) {
      const inner = sampleColor(image, cx + x * r * 0.86, cy + y * r * 0.86);
      const outer = sampleColor(image, cx + x * r * 1.15, cy + y * r * 1.15);
      const a = sampleColor(image, cx + x * r * 0.93, cy + y * r * 0.93);
      const b = sampleColor(image, cx + x * r * 1.07, cy + y * r * 1.07);
      edge += Math.min(colorDistance(inner, outer) / 0.18, 1) * 0.88 + Math.min(colorDistance(a, b) / 0.12, 1) * 0.12;
    }
  }
  if (shadow > n * 0.75) return 0;
  if (subtle >= n * 0.85) return 0.46 + 0.42 * subtle / n + edge / n * 0.12;
  if (support < n * 0.6 || cloth < n * 0.4 || fill < n * 0.45) return 0;
  const score = (contrast * 0.35 + support * 0.2 + cloth * 0.2 + fill * 0.25) / n;
  return detail ? score * 0.6 + edge / n * 0.4 : score;
}

function readBall(image, cx, cy, radius) {
  let n = 0, white = 0, color = 0, dark = 0, r = 0, g = 0, b = 0;
  // Warm lighting often turns the white ball ivory. Test the disk, not
  // just its highlight or mean: a colored stripe disqualifies the ball.
  const sampleR = radius * 0.78;
  for (let y = Math.ceil(cy - sampleR); y <= cy + sampleR; y++) for (let x = Math.ceil(cx - sampleR); x <= cx + sampleR; x++) {
    if ((x - cx) ** 2 + (y - cy) ** 2 > sampleR ** 2) continue;
    const p = sampleColor(image, x, y);
    const { s, v } = rgbToHsv(...p);
    if (s < 0.42 && v > 0.5) white++;
    if (s > 0.5 && v > 0.28) color++;
    if (v < 0.3) dark++;
    r += p[0]; g += p[1]; b += p[2]; n++;
  }
  const rgb = [r / n, g / n, b / n];
  const cueScore = white > n * 0.58 && color < n * 0.12 && dark < n * 0.15
    ? white / n - rgbToHsv(...rgb).s * 0.2 : 0;
  return { cueScore, color: 'rgb(' + rgb.map(Math.round).join(', ') + ')' };
}

function detectProjectedBalls(image, quad, rectified) {
  const project = createPhotoProjector(TABLE_RECT, quad);
  const map = createPhotoProjector(quad, TABLE_RECT);
  const { width, height } = rectified;
  const felt = tableColor(rectified);
  const seeds = [];
  // Sampling on a regular table grid automatically spends more samples
  // per image pixel at the far end. Only promising seeds get a full fit.
  const stride = BALL_R * 0.4;
  for (let y = BALL_R * 0.6; y < TABLE_H; y += stride) for (let x = BALL_R * 0.6; x < TABLE_W; x += stride) {
    const center = project(x, y);
    const color = sampleColor(image, center.x, center.y);
    if (colorDistance(color, felt.rgb) < 0.04) continue;
    const radius = imageRadius(project, x, y, center);
    if (radius < 2.5 || radius > Math.min(image.width, image.height) / 8) continue;
    const score = measureCircle(image, felt, center.x, center.y, radius);
    if (score > 0.63) seeds.push({ ...center, radius, score });
  }
  seeds.sort((a, b) => b.score - a.score);
  const centers = [];
  // Bound the work even on patterned cloth or a badly framed photograph.
  let attempts = 0;
  for (const seed of seeds) {
    if (centers.some(c => Math.hypot(seed.x - c.x, seed.y - c.y) < seed.radius * 1.5)) continue;
    if (++attempts > 72) break;
    let best = { ...seed, score: 0 };
    for (const step of [0.18, 0.07]) {
      const { x, y, radius } = best;
      for (const dx of [-step, 0, step]) for (const dy of [-step, 0, step]) for (const dr of [-step, 0, step]) {
        const sx = x + dx * radius, sy = y + dy * radius, r = radius * (1 + dr);
        const score = measureCircle(image, felt, sx, sy, r, true) - Math.abs(r / seed.radius - 1) * 0.15;
        if (score > best.score) best = { x: sx, y: sy, score, radius: r };
      }
    }
    if (best.radius >= seed.radius * 0.8) centers.push(best);
    if (centers.length === 40) break;
  }
  const balls = [];
  for (const c of centers.sort((a, b) => b.score - a.score)) {
    const p = map(c.x, c.y);
    // Pocket mouths and cushion shadows generate many partial circles.
    // Require stronger evidence there. In a touching group, neighbors can
    // legitimately hide opposite arcs of the central ball.
    const nearRail = Math.min(p.x, p.y, TABLE_W - p.x, TABLE_H - p.y) < 6 * BALL_R;
    const peers = centers.filter(other => other !== c && other.score >= 0.85 &&
      Math.hypot(other.x - c.x, other.y - c.y) < c.radius * 2.4);
    if (c.score < (nearRail ? 0.85 : 0.82) && !(peers.length >= 2 && c.score > 0.75)) continue;
    if (p.x < 0 || p.x > TABLE_W || p.y < 0 || p.y > TABLE_H) continue;
    const x = Math.max(BALL_R, Math.min(TABLE_W - BALL_R, p.x));
    const y = Math.max(BALL_R, Math.min(TABLE_H - BALL_R, p.y));
    if (POCKET_POSITIONS.some(pocket => Math.hypot(pocket.x - x, pocket.y - y) < pocket.r)) continue;
    if (balls.some(ball => Math.hypot(ball.x - x, ball.y - y) < BALL_R * 1.78)) continue;
    const disk = readBall(image, c.x, c.y, c.radius);
    balls.push({ ...disk, x, y, imageX: x / TABLE_W * (width - 1), imageY: y / TABLE_H * (height - 1),
      confidence: c.score, origin: 'photo' });
  }
  const cue = balls.filter(b => b.cueScore > 0)
    .sort((a, b) => b.cueScore + 0.2 * b.confidence - a.cueScore - 0.2 * a.confidence)[0];
  if (cue) balls.unshift(...balls.splice(balls.indexOf(cue), 1));
  resolvePixelContacts(balls.slice(0, 16), width, height);
  return balls.map(ball => ({ ...ball, kind: ball === cue ? 'cue' : 'object' }));
}

/** For callers that already have a top-down image with a known table crop. */
export function detectBallsOnTable(image) {
  validateImage(image);
  const w = image.width - 1, h = image.height - 1;
  const quad = [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
  return detectProjectedBalls(image, quad, image).slice(0, 16);
}

/** Reuse the same source-space detector after users adjust the corners. */
export function analyzeTablePhoto(image, options = {}) {
  const table = options.quad
    ? { quad: options.quad, confidence: 1, clipped: false, weakFit: false }
    : detectTableQuad(image);
  const outputWidth = options.outputWidth || 760;
  const rectified = rectifyTableImage(image, table.quad, outputWidth, Math.round(outputWidth / 2));
  // A clipped photo with a missing rail cannot establish table scale. Keep
  // the editable outline, but don't invent a rack from the wall or a cue.
  const requiresCalibration = table.clipped && table.weakFit;
  const candidates = requiresCalibration ? [] : detectProjectedBalls(image, table.quad, rectified);
  const balls = candidates.slice(0, 16);
  const cue = balls.find(ball => ball.kind === 'cue');
  const objectCount = balls.filter(ball => ball.kind === 'object').length;
  const ballConfidence = cue && objectCount ? balls.reduce((s, b) => s + b.confidence, 0) / balls.length : 0;
  const warnings = [];
  if (requiresCalibration) warnings.push('台面边缘被裁切，无法可靠定位。请让四角完整入镜，或调整四角后重新识别');
  else if (table.clipped) warnings.push('台面可能被画面边缘裁切，请让四角完整入镜或手动校正');
  else if (table.weakFit) warnings.push('部分库边不清晰，请检查四角');
  const lengths = table.quad.map((a, i) => {
    const b = table.quad[(i + 1) % 4];
    return Math.hypot(a.x - b.x, a.y - b.y);
  });
  if (!requiresCalibration && Math.max(...lengths.map((d, i) => d / lengths[(i + 2) % 4])) > 1.4) {
    warnings.push('拍摄角度偏斜，请核对内库边、贴库球与被遮挡的球心');
  }
  if (candidates.filter(b => b.cueScore > 0).length > 1) warnings.push('有多个白色候选，请确认母球');
  if (!requiresCalibration && !cue) warnings.push('没有可靠识别到白色母球');
  if (!requiresCalibration && !objectCount) warnings.push('没有识别到目标球');
  if (candidates.length > 16) warnings.push('识别出的球过多，仅保留 16 颗，请检查反光和重复标记');
  return {
    ...table,
    requiresCalibration,
    rectified,
    balls,
    confidence: table.confidence * 0.55 + ballConfidence * 0.45,
    warnings,
  };
}

/** Apply the same safety ranking and candidate pool as manual entry. */
export function findBestPhotoRoute(cue, objects, cushionCount, options = {}) {
  if (!cue || !Array.isArray(objects) || !objects.length) return null;
  const indexes = Array.isArray(options.targetIndexes)
    ? [...new Set(options.targetIndexes.filter(index => Number.isInteger(index) && index >= 0 && index < objects.length))]
    : Number.isInteger(options.targetIndex) ? [options.targetIndex] : objects.map((_, i) => i);
  if (!indexes.length) return null;
  let best = null;
  for (const index of indexes) {
    const target = objects[index];
    if (!target) continue;
    const obstacles = objects.filter((_, i) => i !== index);
    for (let pocketIndex = 0; pocketIndex < POCKET_POSITIONS.length; pocketIndex++) {
      const pocket = POCKET_POSITIONS[pocketIndex];
      const candidates = calculateKickRoutes(cue, target, pocket, obstacles, cushionCount, { limit: 20 });
      if (!candidates.length) continue;
      const routes = rankRouteAdvice(candidates, { cue, target, pocket, obstacles, cushionCount }).slice(0, 5);
      const score = routes[0].qualityScore;
      if (!best || score < best.score) best = { target, targetIndex: index, pocket, pocketIndex, routes, score };
    }
  }
  return best;
}
