import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
register('./sdk-loader.mjs', import.meta.url);
const sdk = await import('./sdk-mock.mjs');
const access = (await import('../tgcloud/endpoints/access.js')).default;
const rated = (await import('../tgcloud/endpoints/ratedGame.js')).default;
const profile = (await import('../tgcloud/endpoints/profile.js')).default;
const ctx = id => ({ initData: { user: { id, first_name: `Игрок ${id}` } } });

test('a normal Telegram start and moves require no strong reads', async () => {
  sdk.reset(); sdk.setConsistentReadLimit(0);
  const id = 'limited-game-1001';
  await access({ action: 'start', gameId: id }, ctx(1001));
  await profile({ action: 'appearance' }, ctx(1001));
  await rated({ action: 'start', gameId: id, level: 0 }, ctx(1001));
  assert.equal(sdk.consistentReads(), 0);
  sdk.setConsistentReadLimit(0);
  const m = await rated({ action: 'move', gameId: id, revision: 0, from: 52, to: 36, level: 0 }, ctx(1001));
  assert.equal(m.revision, 1);
  assert.equal(sdk.consistentReads(), 0);
});

test('stale access reads cannot grant a fourth game or deny a confirmed player', async () => {
  sdk.reset(); const user = 1002; const key = `chess:access:${user}`;
  const old = { gamesStarted: 0, gameId: null, startedIds: [], confirmed: false };
  await sdk.kv.set(key, { gamesStarted: 3, gameId: 'game-1002-3', startedIds: ['game-1002-1','game-1002-2','game-1002-3'], confirmed: false });
  sdk.staleReadOnce(key, old);
  assert.equal((await access({ action: 'start', gameId: 'game-1002-4' }, ctx(user))).allowed, false);
  assert.equal((await sdk.kv.get(key)).gamesStarted, 3);
  const denied = await sdk.kv.get(key);
  await access({ action: 'check' }, ctx(user));
  sdk.staleReadOnce(key, denied);
  const result = await access({ action: 'start', gameId: 'game-1002-4' }, ctx(user));
  assert.equal(result.allowed, true); assert.equal(result.gamesStarted, 4);
});

test('stale no-op profile reads return the latest match instead of a replaced game', async () => {
  sdk.reset(); const user = 1003; const key = `chess:profile:${user}`;
  const start = async id => { await access({ action: 'start', gameId: id }, ctx(user)); return rated({ action: 'start', gameId: id, level: 0 }, ctx(user)); };
  await start('stale-game-one'); const stale = await sdk.kv.get(key);
  await start('stale-game-two'); sdk.staleReadOnce(key, stale);
  const current = await rated({ action: 'current' }, ctx(user));
  assert.equal(current.gameId, 'stale-game-two');
  assert.equal((await sdk.kv.get(key)).lost, 1);
});

test('valid moves are retried after stale validation errors, but invalid moves remain rejected', async () => {
  sdk.reset(); const user = 1004; const id = 'stale-valid-move'; const key = `chess:profile:${user}`;
  await access({ action: 'start', gameId: id }, ctx(user)); await rated({ action: 'start', gameId: id, level: 0 }, ctx(user));
  const stale = await sdk.kv.get(key);
  await rated({ action: 'move', gameId: id, revision: 0, from: 52, to: 36, level: 0 }, ctx(user));
  sdk.staleReadOnce(key, stale); sdk.setConsistentReadLimit(0);
  const next = await rated({ action: 'move', gameId: id, revision: 1, from: 51, to: 35, level: 0 }, ctx(user));
  assert.equal(next.revision, 2);
  await assert.rejects(rated({ action: 'move', gameId: id, revision: 1, from: 50, to: 34, level: 0 }, ctx(user)), e => e.parameters.code === 'STALE_GAME');
});

test('transient storage failures have actionable endpoint errors instead of generic 500s', async () => {
  sdk.reset(); const id = 'limited-game-1005'; const user = 1005;
  await access({ action: 'start', gameId: id }, ctx(user));
  const old = sdk.kv.compareAndSwap;
  try {
    sdk.kv.compareAndSwap = async () => { throw Object.assign(new Error('rate limited'), { type: 'RATE_LIMITED' }); };
    await assert.rejects(rated({ action: 'start', gameId: id, level: 0 }, ctx(user)), e => e.parameters.code === 'STORAGE_RATE_LIMITED' && /Подождите/.test(e.message));
  } finally { sdk.kv.compareAndSwap = old; }
  assert.equal((await sdk.kv.get(`chess:profile:${user}`)), null);
});


test('payment ownership checks retain strongly consistent reads', async () => {
  sdk.reset(); const user = 1006; const key = `chess:profile:${user}`;
  await profile({ action: 'invoice', skinId: 'ocean' }, ctx(user));
  const invoice = sdk.calls.find(call => call.method === 'createInvoiceLink').params;
  const beforePurchase = await sdk.kv.get(key);
  const bought = { ...beforePurchase, owned: ['classic', 'ocean'] };
  await sdk.kv.set(key, bought);
  sdk.staleReadOnce(key, beforePurchase);
  const checkout = (await import('../tgcloud/handlers/pre_checkout_query.js')).default;
  await checkout({ id: 'checkout-purchased', from: { id: user }, invoice_payload: invoice.payload, currency: 'XTR', total_amount: 10 });
  assert.equal(sdk.calls.find(call => call.method === 'answerPreCheckoutQuery').params.ok, false);
});

test('storage unavailable is reported clearly while unexpected errors are not hidden', async () => {
  sdk.reset(); const old = sdk.kv.get;
  try {
    sdk.kv.get = async () => { throw Object.assign(new Error('offline'), { type: 'UNAVAILABLE' }); };
    await assert.rejects(access({ action: 'start', gameId: 'offline-game-1007' }, ctx(1007)), e => e.parameters.code === 'STORAGE_UNAVAILABLE' && /недоступен/.test(e.message));
    sdk.kv.get = async () => { throw new Error('unexpected bug'); };
    await assert.rejects(access({ action: 'start', gameId: 'offline-game-1007' }, ctx(1007)), /unexpected bug/);
  } finally { sdk.kv.get = old; }
});


test('reservation verification handles stale reads without false denial or granting an unreserved game', async () => {
  sdk.reset(); const user = 1008; const key = `chess:access:${user}`; const id = 'reserved-game-1008';
  await access({ action: 'start', gameId: id }, ctx(user));
  sdk.staleReadOnce(key, null); sdk.setConsistentReadLimit(0);
  const started = await rated({ action: 'start', gameId: id, level: 0 }, ctx(user));
  assert.equal(started.gameId, id); assert.equal(sdk.consistentReads(), 0);
  const stale = await sdk.kv.get(key);
  await sdk.kv.set(key, { gamesStarted: 3, gameId: 'different-game-1008', startedIds: ['different-game-1008'], confirmed: false });
  sdk.staleReadOnce(key, stale);
  await assert.rejects(rated({ action: 'start', gameId: id, level: 0 }, ctx(user)), e => e.parameters.code === 'GAME_NOT_RESERVED');
  assert.equal((await sdk.kv.get(`chess:profile:${user}`)).match.gameId, id);
});

test('retries after lost start responses do not consume another game or count another loss', async () => {
  sdk.reset(); const user = 1009; const id1 = 'idempotent-game-one'; const id2 = 'idempotent-game-two';
  const start = async id => { await access({ action: 'start', gameId: id }, ctx(user)); return rated({ action: 'start', gameId: id, level: 0 }, ctx(user)); };
  await start(id1); await start(id2); await start(id2); await start(id2);
  const accessRecord = await sdk.kv.get(`chess:access:${user}`); const p = await sdk.kv.get(`chess:profile:${user}`);
  assert.equal(accessRecord.gamesStarted, 2); assert.equal(p.lost, 1); assert.equal(p.rating, 990);
  assert.equal(p.match.gameId, id2); assert.equal(p.match.revision, 0);
});
