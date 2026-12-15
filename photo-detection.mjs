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

function fitTable(points, width, height) {
  // Find opposite ends of a long diagonal, then the farthest point on each
  // side. Unlike min/max of x ± y, this also works at a 45° camera rotation.
  const farthest = p => points.reduce((best, q) =>
    (q.x - p.x) ** 2 + (q.y - p.y) ** 2 > (best.x - p.x) ** 2 + (best.y - p.y) ** 2 ? q : best);
  const a = farthest(points[0]), c = farthest(a);
  const side = p => (c.x - a.x) * (p.y - a.y) - (c.y - a.y) * (p.x - a.x);
  const b = points.reduce((best, q) => side(q) < side(best) ? q : best);
  const d = points.reduce((best, q) => side(q) > side(best) ? q : best);
  const initial = [a, b, c, d];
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
  const lengths = quad.map((p, i) => edgeLength(p, quad[(i + 1) % 4]));
  if (lengths[0] + lengths[2] < lengths[1] + lengths[3]) quad.push(quad.shift());
  const dx = quad[1].x - quad[0].x + quad[2].x - quad[3].x;
  const dy = quad[1].y - quad[0].y + quad[2].y - quad[3].y;
  if (Math.abs(dx) >= Math.abs(dy) ? dx < 0 : dy > 0) quad.push(...quad.splice(0, 2));
  const clipped = points.filter(p => p.x === 0 || p.x === width - 1 || p.y === 0 || p.y === height - 1).length > span * 0.12;
  return { quad, clipped, weakFit: lines.includes(null) };
}

/** Screen-clockwise felt corners; the first edge maps to table width. */
export function detectTableQuad(image) {
  validateImage(image);
  const { width, height, data } = image;
  const bins = new Float64Array(36);
  const step = Math.max(1, Math.floor(Math.min(width, height) / 260));
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 4;
      const hsv = rgbToHsv(data[i], data[i + 1], data[i + 2]);
      if (data[i + 3] >= 128 && hsv.h >= 65 && hsv.h <= 230 && hsv.s >= 0.28 && hsv.v >= 0.16) {
        bins[Math.min(35, Math.floor(hsv.h / 10))] += 0.35 + hsv.s;
      }
    }
  }
  let dominantBin = -1;
  for (let i = 0; i < bins.length; i++) if (dominantBin < 0 || bins[i] > bins[dominantBin]) dominantBin = i;
  if (dominantBin < 0 || bins[dominantBin] < 20) throw new Error('未识别到台面，请让绿色或蓝色台呢完整入镜');
  const dominantHue = dominantBin * 10 + 5;

  const mask = new Uint8Array(width * height);
  let maskCount = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const hsv = rgbToHsv(data[i], data[i + 1], data[i + 2]);
      if (data[i + 3] >= 128 && hsv.s >= 0.22 && hsv.v >= 0.12 && hueDistance(hsv.h, dominantHue) <= 32) {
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
  const { quad: corners, clipped, weakFit } = fitTable(boundary, width, height);
  const polygonArea = Math.abs(corners.reduce((sum, p, i) => {
    const q = corners[(i + 1) % 4];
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

function meanDiskColor(image, cx, cy, radius) {
  let r = 0, g = 0, b = 0, count = 0;
  const radiusSq = radius * radius;
  for (let y = Math.max(0, Math.floor(cy - radius)); y <= Math.min(image.height - 1, Math.ceil(cy + radius)); y++) {
    for (let x = Math.max(0, Math.floor(cx - radius)); x <= Math.min(image.width - 1, Math.ceil(cx + radius)); x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > radiusSq) continue;
      const i = (y * image.width + x) * 4;
      r += image.data[i]; g += image.data[i + 1]; b += image.data[i + 2]; count++;
    }
  }
  return count ? [r / count, g / count, b / count] : [0, 0, 0];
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

function refineCandidateCenter(image, cx, cy, radius, feltRgb) {
  let weightedX = 0, weightedY = 0, total = 0;
  const reach = radius * 1.25;
  for (let y = Math.max(0, Math.floor(cy - reach)); y <= Math.min(image.height - 1, Math.ceil(cy + reach)); y++) {
    for (let x = Math.max(0, Math.floor(cx - reach)); x <= Math.min(image.width - 1, Math.ceil(cx + reach)); x++) {
      if (Math.hypot(x - cx, y - cy) > reach) continue;
      const difference = colorDistance(sampleColor(image, x, y), feltRgb);
      const weight = Math.max(0, difference - 0.055) ** 2;
      weightedX += x * weight; weightedY += y * weight; total += weight;
    }
  }
  return total > 0.01 ? { x: weightedX / total, y: weightedY / total } : { x: cx, y: cy };
}

/**
 * Find ball-sized circular boundaries independently from the color mask. This
 * recovers green balls and separates touching balls. A radial-support check
 * rejects one-sided shadows and long lighting edges.
 */
function circularCandidates(image, felt, radius, merged) {
  const candidates = [];
  const stride = Math.max(1, Math.floor(radius / 2.5));
  const edge = Math.max(1, Math.floor(radius * 0.9));
  const directions = 16;
  const offsets = Array.from({ length: directions }, (_, d) => {
    const angle = d / directions * Math.PI * 2;
    return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
  });
  for (let cy = edge; cy < image.height - edge; cy += stride) {
    for (let cx = edge; cx < image.width - edge; cx += stride) {
      if (merged[cy * image.width + cx]) continue;
      // Flat cloth is by far the most common patch. Avoid sampling two full
      // rings there, while preserving subtle green-on-green balls.
      const center = sampleColor(image, cx, cy);
      if (colorDistance(center, felt.rgb) < 0.02) continue;
      const inner = meanDiskColor(image, cx, cy, radius * 0.58);
      const innerHsv = rgbToHsv(...inner);
      let outerR = 0, outerG = 0, outerB = 0, support = 0;
      const radialContrasts = [];
      for (const { x, y } of offsets) {
        const ix = cx + x * 0.68, iy = cy + y * 0.68;
        const ox = cx + x * 1.42, oy = cy + y * 1.42;
        const inside = sampleColor(image, ix, iy);
        const outside = sampleColor(image, ox, oy);
        outerR += outside[0]; outerG += outside[1]; outerB += outside[2];
        const radialContrast = colorDistance(inside, outside);
        radialContrasts.push(radialContrast);
        if (radialContrast > 0.025) support++;
      }
      const outer = [outerR / directions, outerG / directions, outerB / directions];
      const outerHsv = rgbToHsv(...outer);
      const contrast = colorDistance(inner, outer);
      const supportRatio = support / directions;
      const contrastMean = radialContrasts.reduce((sum, value) => sum + value, 0) / directions;
      const contrastStd = Math.sqrt(radialContrasts.reduce((sum, value) => sum + (value - contrastMean) ** 2, 0) / directions);
      const sameFeltHue = hueDistance(innerHsv.h, felt.hsv.h) < 11 && Math.abs(innerHsv.s - felt.hsv.s) < 0.16;
      const shadowLike = sameFeltHue && innerHsv.v < outerHsv.v * 0.72;
      const score = contrast * 0.65 + supportRatio * 0.35;
      const subtleGreenBall = hueDistance(innerHsv.h, felt.hsv.h) < 15 &&
        Math.abs(innerHsv.s - felt.hsv.s) < 0.16 && innerHsv.v > felt.hsv.v * 1.05 &&
        supportRatio >= 0.94 && contrastStd < 0.04 && contrast >= 0.045;
      if (shadowLike || contrast < 0.032 || supportRatio < 0.56 || (score < 0.43 && !subtleGreenBall)) continue;
      const refined = refineCandidateCenter(image, cx, cy, radius, felt.rgb);
      if (merged[Math.round(refined.y) * image.width + Math.round(refined.x)]) continue;
      candidates.push({
        imageX: refined.x,
        imageY: refined.y,
        score,
        rgb: inner,
        hsv: innerHsv,
        metrics: { contrast, supportRatio, contrastStd, outerFeltDistance: colorDistance(outer, felt.rgb) },
      });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const selected = [];
  for (const candidate of candidates) {
    if (selected.some(other => Math.hypot(candidate.imageX - other.imageX, candidate.imageY - other.imageY) < radius * 1.55)) continue;
    selected.push(candidate);
    if (selected.length >= 24) break;
  }
  return selected;
}

// Distance to the nearest background pixel, in pixels. On a touching pair
// there are two isolated peaks one radius high; a cue stick has a long ridge.
// The two raster passes are linear in the area of the rectified image.
function mergedCenters(raw, merged, width, radius) {
  const d = new Float32Array(raw.length);
  const end = d.length - width - 1;
  for (let p = width + 1; p < end; p++) if (raw[p]) {
    d[p] = Math.min(1 + Math.min(d[p - 1], d[p - width]),
      Math.SQRT2 + Math.min(d[p - width - 1], d[p - width + 1]));
  }
  for (let p = end - 1; p > width; p--) if (raw[p]) {
    d[p] = Math.min(d[p], 1 + Math.min(d[p + 1], d[p + width]),
      Math.SQRT2 + Math.min(d[p + width - 1], d[p + width + 1]));
  }
  const ring = Array.from({ length: 24 }, (_, i) => {
    const a = i * Math.PI / 12;
    const dx = Math.round(radius * Math.cos(a));
    return { dx, offset: Math.round(radius * Math.sin(a)) * width + dx };
  });
  const centers = [];
  for (let p = width + 1; p < end; p++) {
    if (!merged[p] || d[p] < radius * 0.72 || d[p] > radius * 1.45) continue;
    if (d[p] < Math.max(d[p - 1], d[p + 1], d[p - width], d[p + width])) continue;
    // Require a valley on ALL sides. Suppressing only by center distance
    // turns a long, bright cue into a row of overlapping false white balls.
    const cx = p % width, cy = Math.floor(p / width);
    if (ring.some(({ dx, offset }) => cx + dx >= 0 && cx + dx < width && d[p + offset] > d[p] * 0.73)) continue;
    centers.push({ cx, cy, depth: d[p] });
  }
  return centers;
}

// Looking only at the mean color promotes a mostly white striped ball or a
// bright specular highlight to cue ball. Count physically distinct pixels over
// the disk, and use the same decision for component and radial candidates.
function inspectDisk(image, raw, felt, cx, cy, radius) {
  const { width, height, data } = image;
  let n = 0, white = 0, colored = 0, dark = 0, foreground = 0, rr = 0, gg = 0, bb = 0;
  const sampleR = radius * 0.9;
  for (let y = Math.max(0, Math.ceil(cy - sampleR)); y <= Math.min(height - 1, cy + sampleR); y++) {
    for (let x = Math.max(0, Math.ceil(cx - sampleR)); x <= Math.min(width - 1, cx + sampleR); x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > sampleR ** 2) continue;
      const p = y * width + x, i = p * 4;
      const { v, s } = rgbToHsv(data[i], data[i + 1], data[i + 2]);
      if (s < 0.25 && v > 0.62) white++;
      if (s > 0.38 && v > 0.28) colored++;
      if (v < 0.30) dark++;
      foreground += raw[p];
      rr += data[i]; gg += data[i + 1]; bb += data[i + 2]; n++;
    }
  }
  if (!n || (white > n * 0.3 && foreground < n * 0.78)) return null;
  const rgb = [rr / n, gg / n, bb / n];
  const avg = rgbToHsv(...rgb);
  const shadow = hueDistance(avg.h, felt.hsv.h) < 11 &&
    Math.abs(avg.s - felt.hsv.s) < 0.16 && avg.v < felt.hsv.v * 0.72;
  if (shadow) return null;
  const cueScore = white / n >= 0.65 && colored / n < 0.12 && dark / n < 0.15
    ? white / n - avg.s * 0.2 : 0;
  const x = Math.max(BALL_R, Math.min(TABLE_W - BALL_R, cx / (width - 1) * TABLE_W));
  const y = Math.max(BALL_R, Math.min(TABLE_H - BALL_R, cy / (height - 1) * TABLE_H));
  // A partial dark pocket can have almost exactly the area of a ball.
  // Reject dark patches continuous with a mouth, not a black 8 elsewhere.
  for (const pocket of POCKET_POSITIONS) {
    const distance = Math.hypot(pocket.x - x, pocket.y - y);
    if (distance < pocket.r) return null;
    if (distance < pocket.r + BALL_R && avg.v < 0.30) {
      const px = pocket.x * (width - 1) / TABLE_W, py = pocket.y * (height - 1) / TABLE_H;
      if ([0.25, 0.5, 0.75].every(t => colorDistance(rgb, sampleColor(image, cx + (px - cx) * t, cy + (py - cy) * t)) < 0.10)) return null;
    }
  }
  return {
    x, y, imageX: x / TABLE_W * (width - 1), imageY: y / TABLE_H * (height - 1),
    cueScore, color: 'rgb(' + rgb.map(Math.round).join(', ') + ')',
  };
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

function detectBallCandidates(image) {
  validateImage(image);
  const { width, height, data } = image;
  const felt = tableColor(image);
  const raw = new Uint8Array(width * height);
  const radius = width * BALL_R / TABLE_W;
  // Mask only the very outer pixels. Excluding most of a radius biased the
  // centers of rail-frozen balls several millimetres toward the middle.
  const edge = 1;
  for (let y = edge; y < height - edge; y++) {
    for (let x = edge; x < width - edge; x++) {
      const i = (y * width + x) * 4;
      const hsv = rgbToHsv(data[i], data[i + 1], data[i + 2]);
      const dr = data[i] - felt.rgb[0], dg = data[i + 1] - felt.rgb[1], db = data[i + 2] - felt.rgb[2];
      const distanceSq = dr * dr + dg * dg + db * db;
      const white = hsv.v > 0.68 && hsv.s < 0.34;
      // Multiplying the cloth RGB by a lighting gradient changes its value
      // but not its hue or saturation. Do not merge whole lit/shaded zones
      // into balls; the independent radial pass handles green-on-green edges.
      const hueGap = hueDistance(hsv.h, felt.hsv.h);
      const clothTone = hueGap < 15 && Math.abs(hsv.s - felt.hsv.s) < 0.18;
      const nonFelt = hueGap > 19 || hsv.v < 0.10 ||
        (!clothTone && (Math.abs(hsv.v - felt.hsv.v) > 0.21 || distanceSq > (441.7 * 0.24) ** 2));
      if (data[i + 3] >= 128 && (white || nonFelt)) raw[y * width + x] = 1;
    }
  }
  // One-pixel dilation reconnects the white half and colored half of striped balls.
  const mask = raw.slice();
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const p = y * width + x;
    if (!raw[p]) continue;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) mask[(y + dy) * width + x + dx] = 1;
  }

  const visited = new Uint8Array(mask.length);
  const queue = new Int32Array(mask.length);
  const merged = new Uint8Array(mask.length);
  let hasMerged = false;
  const expectedArea = Math.PI * radius * radius;
  const balls = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || visited[start]) continue;
    let head = 0, tail = 0, minX = width, maxX = 0, minY = height, maxY = 0;
    let sx = 0, sy = 0;
    queue[tail++] = start; visited[start] = 1;
    while (head < tail) {
      const p = queue[head++], x = p % width, y = Math.floor(p / width);
      sx += x; sy += y; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const n = ny * width + nx;
        if (mask[n] && !visited[n]) { visited[n] = 1; queue[tail++] = n; }
      }
    }
    const area = tail, bw = maxX - minX + 1, bh = maxY - minY + 1;
    if (area < expectedArea * 0.35) continue;
    if (area > expectedArea * 4.2 || bw > radius * 3.4 || bh > radius * 3.4) {
      for (let i = 0; i < tail; i++) merged[queue[i]] = 1;
      hasMerged = true;
      continue;
    }
    if (bw < radius * 1.05 || bh < radius * 1.05 || Math.min(bw, bh) / Math.max(bw, bh) < 0.53) continue;
    const cx = sx / area, cy = sy / area;
    const disk = inspectDisk(image, raw, felt, cx, cy, radius);
    if (!disk) continue;
    balls.push({
      ...disk,
      confidence: Math.max(0, Math.min(1, 1 - Math.abs(area - expectedArea * 1.35) / (expectedArea * 2.8))),
      origin: 'component',
    });
  }

  if (hasMerged) for (const { cx, cy, depth } of mergedCenters(raw, merged, width, radius)) {
    const disk = inspectDisk(image, raw, felt, cx, cy, radius);
    if (!disk) continue;
    balls.push({ ...disk, confidence: 1 - Math.abs(depth / radius - 1), origin: 'cluster' });
  }
  for (const candidate of circularCandidates(image, felt, radius, merged)) {
    if (balls.some(ball => Math.hypot(ball.imageX - candidate.imageX, ball.imageY - candidate.imageY) < radius * 0.9)) continue;
    const disk = inspectDisk(image, raw, felt, candidate.imageX, candidate.imageY, radius);
    if (!disk) continue;
    balls.push({
      ...disk,
      confidence: Math.max(0, Math.min(1, candidate.score * 1.8)),
      origin: 'circle',
      circleMetrics: candidate.metrics,
    });
  }

  balls.sort((a, b) => b.confidence - a.confidence);
  const separated = [];
  for (const ball of balls) {
    // A ball-sized highlight often creates two strong radial peaks on the same
    // sphere. Keep one center per diameter while preserving truly touching
    // balls, whose centers remain about 2 radii apart.
    if (separated.some(other => Math.hypot(ball.imageX - other.imageX, ball.imageY - other.imageY) < radius * 1.78)) continue;
    separated.push(ball);
  }
  const cue = separated.filter(b => b.cueScore > 0)
    .sort((a, b) => b.cueScore + 0.2 * b.confidence - a.cueScore - 0.2 * a.confidence)[0];
  if (cue) separated.unshift(...separated.splice(separated.indexOf(cue), 1));
  resolvePixelContacts(separated.slice(0, 16), width, height);
  return separated.map(ball => ({ ...ball, kind: ball === cue ? 'cue' : 'object' }));
}

/** Return at most a legal rack while keeping the raw count available to analysis. */
export function detectBallsOnTable(image) {
  return detectBallCandidates(image).slice(0, 16);
}

export function analyzeTablePhoto(image, options = {}) {
  const table = detectTableQuad(image);
  const outputWidth = options.outputWidth || 760;
  const rectified = rectifyTableImage(image, table.quad, outputWidth, Math.round(outputWidth / 2));
  // A clipped photo with a missing rail cannot establish table scale. Keep
  // the editable outline, but don't invent a rack from the wall or a cue.
  const requiresCalibration = table.clipped && table.weakFit;
  const candidates = requiresCalibration ? [] : detectBallCandidates(rectified);
  const balls = candidates.slice(0, 16);
  const cue = balls.find(ball => ball.kind === 'cue');
  const objectCount = balls.filter(ball => ball.kind === 'object').length;
  const ballConfidence = cue && objectCount ? balls.reduce((s, b) => s + b.confidence, 0) / balls.length : 0;
  const warnings = [];
  if (requiresCalibration) warnings.push('台面边缘被裁切，无法可靠定位。请让四角完整入镜，或调整四角后重新识别');
  else if (table.clipped) warnings.push('台面可能被画面边缘裁切，请让四角完整入镜或手动校正');
  else if (table.weakFit) warnings.push('部分库边不清晰，请检查四角');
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
