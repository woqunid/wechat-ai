import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TTLCache } from '../server/cache.js';
import { rateLimit } from '../server/http.js';

test('缓存按有效期和容量淘汰，更新同一键不会误删其他记录', () => {
  let now = 0;
  const cache = new TTLCache({ ttlMs: 100, maxEntries: 2, now: () => now });
  cache.set('a', 1); cache.set('b', 2);
  cache.set('b', 3);
  assert.equal(cache.get('a'), 1);
  cache.set('c', 4);
  assert.equal(cache.get('a'), undefined);
  assert.equal(cache.get('b'), 3);
  now = 100;
  assert.equal(cache.get('b'), undefined);
  cache.prune();
  assert.equal(cache.get('c'), undefined);
  cache.set('d', 5, 10);
  now = 110;
  assert.equal(cache.get('d'), undefined);
});

test('限流缓存保留同一路径的计数，不影响其他来源', () => {
  const limit = rateLimit(2, 'TEST_RATE_LIMIT_UNUSED');
  let accepted = 0;
  const responses = [];
  const res = { setHeader() {}, status(value) { responses.push(value); return this; }, json() {} };
  const request = ip => limit({ ip, path: '/cache-test' }, res, () => accepted++);
  request('one'); request('one'); request('one'); request('two');
  assert.equal(accepted, 3);
  assert.deepEqual(responses, [429]);
});
