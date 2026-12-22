import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
register('./sdk-loader.mjs', import.meta.url);
const sdk = await import('./sdk-mock.mjs');
const { storage } = await import('../tgcloud/lib/storage.js');

test('SQL storage starts empty and ignores legacy KV records', async () => {
  sdk.reset();
  const oldProfile = { id: '42', rating: 1234, owned: ['classic'] };
  sdk.seedLegacy('chess:profile:42', oldProfile);

  assert.equal(await storage.get('chess:profile:42', { consistent: true }), null);
  assert.equal(sdk.databaseValue('chess:profile:42'), null);

  const newProfile = { id: '42', rating: 1000, owned: ['classic'] };
  assert.deepEqual(await storage.compareAndSwap('chess:profile:42', null, newProfile), { ok: true, value: newProfile });
  assert.deepEqual(await storage.get('chess:profile:42'), newProfile);
});

test('SQL compare-and-swap allows only one writer for a missing key', async () => {
  sdk.reset();
  const results = await Promise.all([
    storage.compareAndSwap('chess:access:42', null, { gamesStarted: 1 }),
    storage.compareAndSwap('chess:access:42', null, { gamesStarted: 2 }),
  ]);
  assert.equal(results.filter((result) => result.ok).length, 1);
  assert.ok([1, 2].includes((await storage.get('chess:access:42')).gamesStarted));
});

test('SQL add is idempotent and honors validated expiry options', async () => {
  sdk.reset();
  assert.equal(await storage.add('chess:skin-checkout:42:ocean', 'query-1', { ttl: 300 }), true);
  assert.equal(await storage.add('chess:skin-checkout:42:ocean', 'query-2', { ttl: 300 }), false);
  assert.equal(await storage.get('chess:skin-checkout:42:ocean'), 'query-1');
  await assert.rejects(storage.add('chess:invalid', 'value', { ttl: 0 }), TypeError);
});

test('profile listing pages through SQL records with stable key cursors', async () => {
  sdk.reset();
  await storage.set('chess:profile:1', { id: '1', rating: 1000 });
  await storage.set('chess:profile:2', { id: '2', rating: 1100 });
  await storage.set('chess:profile:3', { id: '3', rating: 900 });

  const first = await storage.entries({ prefix: 'chess:profile:', limit: 2 });
  const second = await storage.entries({ prefix: 'chess:profile:', limit: 2, cursor: first.cursor });
  assert.deepEqual(first.entries.map(([key]) => key), ['chess:profile:1', 'chess:profile:2']);
  assert.equal(first.cursor, 'chess:profile:2');
  assert.deepEqual(second.entries.map(([key]) => key), ['chess:profile:3']);
  assert.equal(second.cursor, null);
});
