import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
register('./sdk-loader.mjs', import.meta.url);
const sdk = await import('./sdk-mock.mjs');
const { storage } = await import('../tgcloud/lib/storage.js');
const access = (await import('../tgcloud/endpoints/access.js')).default;
const rated = (await import('../tgcloud/endpoints/ratedGame.js')).default;
const ctx = id => ({ initData: { user: { id, first_name: 'Игрок' } } });
const id = 'animation-game-1';

test('rated response supplies each server-authoritative move without storing animation frames', async () => {
  sdk.reset();
  await access({ action: 'start', gameId: id }, ctx(601));
  await rated({ action: 'start', gameId: id, level: 3 }, ctx(601));
  const random = Math.random;
  let match;
  try {
    // Select the two-move cheat deterministically.
    Math.random = () => 0.55;
    match = await rated({ action: 'move', gameId: id, revision: 0, from: 52, to: 36, level: 3 }, ctx(601));
  } finally { Math.random = random; }
  assert.equal(match.bubble.cheatCode, 'double');
  assert.equal(match.animation.actions.length, 2);
  assert.equal(match.animation.player.board[36].t, 'P');
  assert.equal(match.animation.player.moves.length, 1);
  assert.equal(match.animation.actions[0].moves.length, 2);
  assert.equal(match.animation.actions[1].moves.length, 3);
  assert.notDeepEqual(match.animation.player.board, match.animation.actions[0].board);
  assert.notDeepEqual(match.animation.actions[0].board, match.animation.actions[1].board);
  assert.deepEqual(match.animation.actions[1].board, match.game.board);
  const stored = await storage.get('chess:profile:601');
  assert.equal(stored.match.animation, undefined);
  assert.deepEqual(stored.match.game, match.game);
  const resumed = await rated({ action: 'start', gameId: id, level: 3 }, ctx(601));
  assert.equal(resumed.animation, undefined);
  assert.deepEqual(resumed.game, match.game);
});

test('mate on the player move has no bot animation and remains a rated win', async () => {
  sdk.reset();
  await access({ action: 'start', gameId: id }, ctx(602));
  await rated({ action: 'start', gameId: id, level: 3 }, ctx(602));
  const profile = await storage.get('chess:profile:602');
  const board = Array(64).fill(null);
  board[0] = { c: 'b', t: 'K', id: 1 };
  board[18] = { c: 'w', t: 'K', id: 2 };
  board[10] = { c: 'w', t: 'Q', id: 3 };
  profile.match.game.board = board;
  profile.match.game.castle = { K: false, Q: false };
  await storage.set('chess:profile:602', profile);
  const result = await rated({ action: 'move', gameId: id, revision: 0, from: 10, to: 9, level: 3 }, ctx(602));
  assert.equal(result.game.status, 'won');
  assert.deepEqual(result.animation.actions, []);
  assert.equal(result.animation.player.board[9].t, 'Q');
  assert.equal((await storage.get('chess:profile:602')).won, 1);
});
