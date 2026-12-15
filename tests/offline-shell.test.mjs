import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const worker = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const scope = 'https://example.com/billiard-tool/';

function loadWorker({ keys = [], cached, installFailure } = {}) {
  const handlers = new Map();
  const calls = { cached: [], added: [], deleted: [], matched: [], fetched: [] };
  const cache = {
    async addAll(requests) {
      if (installFailure) throw installFailure;
      calls.added = [...requests].map(request => ({ url: request.url, cache: request.cache }));
    },
    async match(key) {
      calls.matched.push(key);
      return cached;
    },
  };
  runInNewContext(worker, {
    URL, Request,
    self: { registration: { scope }, addEventListener: (type, cb) => handlers.set(type, cb) },
    caches: {
      open: async name => { calls.cached.push(name); return cache; },
      keys: async () => keys,
      delete: async key => { calls.deleted.push(key); return true; },
    },
    fetch: async request => { calls.fetched.push(request.url); return 'network'; },
  });
  function dispatch(type, payload = {}) {
    let result;
    handlers.get(type)({
      ...payload,
      respondWith(promise) { result = promise; },
      waitUntil(promise) { result = promise; },
    });
    return result;
  }
  return { calls, dispatch };
}

test('offline shell precaches its release files under the GitHub Pages subdirectory', async () => {
  const { calls, dispatch } = loadWorker();
  await dispatch('install');
  assert.ok(calls.added.length >= 9);
  assert.ok(calls.added.every(request => request.url.startsWith(scope) && request.cache === 'reload'));
  for (const name of ['index.html', 'adjusted-route.mjs', 'simulation-step.mjs', 'assets/wechat-pay.png']) {
    assert.ok(calls.added.some(request => request.url === scope + name));
  }
});

test('failed installation is rejected, so an incomplete release is not activated', async () => {
  const { dispatch } = loadWorker({ installFailure: new Error('missing file') });
  await assert.rejects(dispatch('install'), /missing file/);
});

test('activation deletes only older caches for this exact site path', async () => {
  const prefix = 'billiard-tool-shell:' + scope + ':';
  const { calls, dispatch } = loadWorker({
    keys: [prefix + 'old', prefix + 'dev', 'unrelated', 'billiard-tool-shell:https://example.com/:old'],
  });
  await dispatch('activate');
  assert.deepEqual(calls.deleted, [prefix + 'old']);
});

test('navigation with query parameters uses the same shell, not a separate cached URL', async () => {
  const { calls, dispatch } = loadWorker({ cached: 'offline-page' });
  for (const path of ['?debug=1', 'index.html?demo=1']) {
    const result = await dispatch('fetch', { request: { method: 'GET', mode: 'navigate', url: scope + path } });
    assert.equal(result, 'offline-page');
  }
  assert.deepEqual(calls.matched, [scope + 'index.html', scope + 'index.html']);
  assert.deepEqual(calls.fetched, []);
});

test('the worker does not intercept external traffic, unknown routes, or user photo requests', () => {
  const { dispatch } = loadWorker();
  const requests = [
    { method: 'POST', mode: 'cors', url: scope + 'index.html' },
    { method: 'GET', mode: 'navigate', url: scope + 'anything-else' },
    { method: 'GET', mode: 'cors', url: scope + 'photo.jpg' },
    { method: 'GET', mode: 'cors', url: 'blob:https://example.com/1234' },
    { method: 'GET', mode: 'cors', url: 'https://other.example/index.html' },
  ];
  for (const request of requests) assert.equal(dispatch('fetch', { request }), undefined);
});
