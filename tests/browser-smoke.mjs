/**
 * Optional, real-browser regression suite. No production dependency.
 *   npm install --no-save --no-package-lock playwright
 *   npx playwright install chromium
 *   node tests/browser-smoke.mjs
 * Set BILLIARD_CHROMIUM to use an existing Chromium executable.
 * The loopback server deliberately mounts the tool at its GitHub Pages subpath.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { once } from 'node:events';

const { chromium } = createRequire(import.meta.url)('playwright');
const base = new URL('../', import.meta.url);
const prefix = '/billiard-tool/';
const mime = {
  html: 'text/html; charset=utf-8', js: 'text/javascript', mjs: 'text/javascript',
  css: 'text/css', png: 'image/png', svg: 'image/svg+xml', webmanifest: 'application/manifest+json',
};

const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://127.0.0.1').pathname;
  if (!path.startsWith(prefix)) return res.writeHead(404).end();
  const file = path.slice(prefix.length) || 'index.html';
  const type = mime[file.split('.').at(-1)];
  // Never expose the checkout, dotfiles or arbitrary local paths to this server.
  if (!type || !/^(?:assets\/)?[a-z0-9][\w.-]*$/i.test(file)) return res.writeHead(404).end();
  try {
    const bytes = await readFile(new URL(file, base));
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(bytes);
  } catch {
    res.writeHead(404).end();
  }
});

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.BILLIARD_CHROMIUM || undefined,
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
const appUrl = origin + prefix + '?debug=1';

async function openPage(width, height, { storageBlocked = false } = {}) {
  const mobile = width < 1000;
  const page = await browser.newPage({
    viewport: { width, height }, hasTouch: mobile, isMobile: mobile,
    deviceScaleFactor: mobile ? 2 : 1, serviceWorkers: 'block',
  });
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on('response', response => {
    if (response.status() >= 400) errors.push(response.status() + ' ' + response.url());
  });
  page.on('pageerror', error => errors.push(error.message));
  // Only the local static app is needed, including while handling images.
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin && request.method() === 'GET') return route.continue();
    errors.push('Unexpected network request: ' + request.method() + ' ' + url.origin);
    return route.abort();
  });
  if (storageBlocked) {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', {
        get() { throw new DOMException('Storage access denied', 'SecurityError'); },
      });
    });
  }
  await page.goto(appUrl);
  assert.deepEqual(errors, [], 'app must initialize, including without persistent storage');
  await page.waitForFunction(() => !!window.__app);
  return { page, errors, mobile };
}

// Only read instrumentation; placements and edits use real pointer events.
async function tablePoint(page, x, y) {
  return page.evaluate(([x, y]) => {
    const canvas = document.querySelector('#canvas');
    const rect = canvas.getBoundingClientRect();
    const point = window.__app.toCanvas(x, y);
    return [rect.x + point.x, rect.y + point.y];
  }, [x, y]);
}

async function placeScene({ page, mobile }) {
  await page.locator('#canvas').scrollIntoViewIfNeeded();
  for (const [x, y] of [[640, 450], [1800, 640], [2540, 1270]]) {
    const [px, py] = await tablePoint(page, x, y);
    if (mobile) await page.touchscreen.tap(px, py);
    else await page.mouse.click(px, py);
  }
  assert.deepEqual(await page.evaluate(() => window.__app.balls.map(b => b.type)), ['cue', 'target']);
  assert.deepEqual(await page.evaluate(() => window.__app.pocketTarget), { x: 2540, y: 1270 });
  await page.locator('[data-n="2"]').click();
  await page.locator('#btnCalc').click();
  await page.waitForFunction(() => window.__app.calculatedRoutes.length >= 2);
  await page.locator('.route-chip').nth(1).click();
  assert.equal(await page.locator('.route-chip.selected').getAttribute('data-route'), '1');
}

async function checkLayout(page) {
  const summary = page.locator('#routeSummary');
  await summary.click();
  await page.locator('#routeAdvice').waitFor({ state: 'visible' });
  // Wait for the resize observer, not for an arbitrary device-specific delay.
  await page.waitForFunction(() => {
    const canvas = document.querySelector('#canvas');
    const rect = canvas.getBoundingClientRect();
    const wrap = canvas.parentElement.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 &&
      rect.width <= wrap.width + 2 && rect.height <= wrap.height + 2;
  });
  const metrics = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - innerWidth,
    advice: document.getElementById('routeAdvice').getBoundingClientRect().height,
  }));
  assert.ok(metrics.overflow <= 1, 'controls must fit the viewport horizontally');
  assert.ok(metrics.advice > 0, 'route advice must not collapse when space is limited');
  await summary.click();
}

async function slowDragPreservesBall(page) {
  await page.locator('[data-type="obstacle"]').click();
  await page.locator('#canvas').scrollIntoViewIfNeeded();
  const [x, y] = await tablePoint(page, 640, 450);
  await page.mouse.move(x, y);
  await page.mouse.down();
  // The old handler tested each event's movementX separately: every move was
  // under 5 CSS pixels, so it deleted the ball after the 600 ms long press.
  for (let i = 1; i <= 18; i++) {
    await page.mouse.move(x + i * 2, y);
    await page.waitForTimeout(40);
  }
  await page.mouse.up();
  const cue = await page.evaluate(() => window.__app.balls.find(b => b.type === 'cue'));
  assert.ok(cue && cue.x > 650, 'slow drag must move rather than delete the cue ball');
  assert.equal(await page.evaluate(() => window.__app.calculatedRoutes.length), 0, 'drag invalidates old routes');
  await page.locator('#btnUndo').click();
  const restored = await page.evaluate(() => window.__app.balls.find(b => b.type === 'cue'));
  assert.ok(Math.abs(restored.x - 640) < 5, 'one undo restores the complete drag');
}

async function checkEditor(page) {
  await page.locator('#btnDemo').click();
  await page.waitForFunction(() => window.__app.calculatedRoutes.length > 0);
  const original = await page.evaluate(() => window.__app.balls);
  await page.locator('#btnPrecision').click();
  await page.locator('#precisionX').fill('-50');
  await page.locator('#precisionApply').click();
  await page.locator('#precisionError').waitFor({ state: 'visible' });
  assert.deepEqual(await page.evaluate(() => window.__app.balls), original, 'invalid input must not change the table');
  await page.keyboard.press('Escape');
  await page.locator('#precisionModal').waitFor({ state: 'hidden' });
  await page.locator('#btnClear').click();
  assert.equal(await page.evaluate(() => window.__app.balls.length), 0);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await page.evaluate(() => window.__app.balls), original);
  await page.locator('#btnRedo').click();
  assert.equal(await page.evaluate(() => window.__app.balls.length), 0);
}

async function importImage(page, drawTable) {
  // Exercise browser decoding and the real file input without personal photos.
  const png = await page.evaluate(drawTable => {
    const c = document.createElement('canvas');
    c.width = 840; c.height = 440;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#121418'; ctx.fillRect(0, 0, 840, 440);
    if (!drawTable) return c.toDataURL('image/png').split(',')[1];
    ctx.fillStyle = '#147e50'; ctx.fillRect(20, 20, 800, 400);
    for (const [x, y, color] of [[220, 160, '#f7f5eb'], [580, 220, '#db2424']]) {
      ctx.beginPath(); ctx.arc(x, y, 9, 0, 2 * Math.PI); ctx.fillStyle = color; ctx.fill();
    }
    return c.toDataURL('image/png').split(',')[1];
  }, drawTable);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#btnPhoto').click()]);
  await chooser.setFiles({
    name: drawTable ? 'synthetic-table.png' : 'neutral.png',
    mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
  });
  await page.locator('#photoModal').waitFor({ state: 'visible' });
  await page.locator('#photoLoading').waitFor({ state: 'hidden' });
}

async function verifyPhoto(page) {
  await importImage(page, true);
  await page.locator('.photo-target-chip').first().waitFor({ state: 'visible' });
  assert.equal(await page.locator('#photoApply').isDisabled(), true, 'must confirm a legal target');
  await page.locator('.photo-target-chip').first().click();
  await page.locator('#photoApply').click();
  await page.locator('#photoModal').waitFor({ state: 'hidden' });
  const roles = await page.evaluate(() => window.__app.balls.map(b => b.type));
  assert.equal(roles.filter(t => t === 'cue').length, 1);
  assert.equal(roles.filter(t => t === 'target').length, 1);
}

async function precisionShot(page) {
  // A complete success through the public millimetre-entry form, not a stubbed simulation.
  await page.locator('#btnClear').click();
  for (const [role, x, y] of [['cue', 1200, 700], ['target', 1450, 300]]) {
    await page.locator('#btnPrecision').click();
    await page.locator('#precisionBall').selectOption(role);
    await page.locator('#precisionX').fill(String(x));
    await page.locator('#precisionY').fill(String(y));
    await page.locator('#precisionPocket').selectOption('5');
    await page.locator('#precisionApply').click();
    await page.locator('#precisionModal').waitFor({ state: 'hidden' });
  }
  assert.deepEqual(await page.evaluate(() => window.__app.pocketTarget), { x: 1270, y: 1270 });
  await page.locator('[data-n="1"]').click();
  await page.locator('#btnCalc').click();
  await page.waitForFunction(() => window.__app.calculatedRoutes.length > 0);
  const top = await page.evaluate(() => window.__app.calculatedRoutes.findIndex(route => route.sequence[0] === 'top'));
  assert.ok(top >= 0);
  await page.locator('.route-chip').nth(top).click();
  await page.locator('#btnSim').click();
  await page.locator('#modalStartSim').click();
  await page.waitForFunction(() => window.__app.simRunning);
  await page.waitForFunction(() => !window.__app.simRunning, null, { timeout: 20_000 });
  assert.match(await page.locator('#routeInfo').innerText(), /指定袋进球/);
  const summary = page.locator('#routeSummary');
  assert.equal(await summary.innerText(), '查看首库球速与角度');
  if (!await page.locator('#routeDetails').evaluate(node => node.open)) await summary.click();
  assert.match(await page.locator('#routeAdvice').innerText(), /母球首碰上库（模拟）：球速 [0-9.]+ → [0-9.]+ m\/s；相对库边法线 [0-9.]+° → [0-9.]+°/);

}

async function verifyManualPhoto(page, mobile) {
  // A neutral frame cannot pass cloth detection. It must remain editable,
  // with no legal targets or stale markers carried over from the last image.
  await importImage(page, false);
  await page.locator('#photoWarnings').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#photoApply').isDisabled(), true);
  assert.equal(await page.locator('.photo-target-chip').count(), 0);
  const preview = page.locator('#photoPreviewCanvas');
  const tapPreview = async x => {
    const rect = await preview.boundingBox();
    const position = { x: rect.width * x, y: rect.height * 0.5 };
    if (mobile) await preview.tap({ position });
    else await preview.click({ position });
  };
  await page.locator('#photoModeAdd').click();
  await tapPreview(0.25);
  await page.locator('#photoModeCue').click();
  await tapPreview(0.25);
  await page.locator('#photoModeAdd').click();
  await tapPreview(0.70);
  assert.equal(await page.locator('.photo-target-chip').count(), 1);
  await page.locator('#photoUndo').click();
  assert.equal(await page.locator('.photo-target-chip').count(), 0, 'undo must restore the previous photo edit');
  await page.locator('#photoModeAdd').click();
  await tapPreview(0.70);
  await page.locator('.photo-target-chip').first().click();
  await page.locator('#photoApply').click();
  await page.locator('#photoModal').waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => window.__app.balls.map(b => b.type)), ['cue', 'target']);
}

try {
  for (const [width, height] of [[390, 844], [320, 568], [667, 375], [1280, 800]]) {
    const session = await openPage(width, height);
    const { page, errors } = session;
    if (width === 1280) await checkEditor(page);
    await placeScene(session);
    await checkLayout(page);
    await page.locator('#btnSim').click();
    await page.locator('#modalStartSim').click();
    await page.waitForFunction(() => window.__app.simRunning);
    await page.locator('#btnSim').click();
    assert.equal(await page.evaluate(() => window.__app.simRunning), false);
    if (width === 1280) {
      await page.locator('#btnSim').click();
      await page.locator('#modalSpeedSlider').press('Home');
      await page.locator('#modalStartSim').click();
      await page.waitForFunction(() => window.__app.simRunning);
      await page.waitForFunction(() => !window.__app.simRunning, null, { timeout: 20_000 });
      const result = await page.locator('#routeInfo').innerText();
      assert.match(result, /未碰到目标球|未进指定袋|未碰目标|未通过/, 'a low-speed miss must not pass');
      console.log('PASS demo, invalid coordinates, keyboard undo, redo and completed low-speed shot');
    }
    if (width === 390) {
      await slowDragPreservesBall(page);
      await page.reload();
      await page.waitForFunction(() => window.__app?.balls.length === 2);
    }
    if (width === 390 || width === 1280) {
      await verifyPhoto(page);
      await verifyManualPhoto(page, session.mobile);
      console.log('PASS photo import, manual correction and undo at ' + width + 'px');
    }
    if (width === 390) await precisionShot(page);
    assert.deepEqual(errors, [], 'no uncaught errors or unexpected requests');
    console.log('PASS ' + width + '×' + height + ' placement, routes, simulation' +
      (width === 390 ? ', slow drag, undo, reload and successful precision shot' : ''));
    await page.close();
  }
  const session = await openPage(390, 844, { storageBlocked: true });
  await placeScene(session);
  assert.deepEqual(session.errors, [], 'disabled storage must not interrupt editing');
  console.log('PASS blocked storage, placement and route calculation');
} finally {
  await browser.close();
  server.close();
}
