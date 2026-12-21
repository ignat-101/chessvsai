import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../src/lib/chaos.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
  .replace("'./chess'", JSON.stringify(new URL('../tgcloud/lib/chess.js', import.meta.url).href));
const { newChaosGame, chaosMove, chaosTargets, chaosBotMove, chaosSalvo, chaosBotSalvo, drawChaosCard, drawDurakCard, beats, restoreChaosGame } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
const random = n => () => n;
const cardGame = card => ({ ...newChaosGame(random(0)), card, remaining: card === 'double' ? 2 : card === 'four' ? 4 : 1, trump: '♣', attack: { suit: '♠', rank: 14 } });

test('UNO action cards and Durak cards draw across the complete ranges', () => {
  assert.deepEqual([0, 1/7, 2/7, 3/7, 4/7, 5/7, 6/7].map(n => drawChaosCard(random(n))), ['move', 'double', 'four', 'skip', 'reverse', 'wild', 'salvo']);
  assert.deepEqual(drawDurakCard(random(0)), { suit: '♠', rank: 6 });
  assert.deepEqual(drawDurakCard(random(.999)), { suit: '♣', rank: 14 });
});

test('Durak defense beats only with higher same suit or a trump against non-trump', () => {
  const c = (suit, rank) => ({ suit, rank });
  assert(beats(c('♠', 9), c('♠', 10), '♥'));
  assert(!beats(c('♠', 9), c('♠', 9), '♥'));
  assert(!beats(c('♠', 10), c('♠', 9), '♥'));
  assert(beats(c('♠', 14), c('♥', 6), '♥'));
  assert(!beats(c('♥', 6), c('♠', 14), '♥'));
  assert(!beats(c('♠', 6), c('♦', 14), '♥'));
  assert(beats(c('♥', 6), c('♥', 7), '♥'));
});

test('free moves cross the board but never take a king or ally', () => {
  const g = cardGame('move');
  assert(chaosTargets(g.board, 48).includes(9));
  assert(!chaosTargets(g.board, 48).includes(4));
  assert(!chaosTargets(g.board, 48).includes(49));
  assert.throws(() => chaosMove(g, 48, 4));
  assert.throws(() => chaosMove(g, 8, 40));
});

test('successful and defended captures have correct board, history, and identical turn costs for either color', () => {
  let g = cardGame('move');
  let hit = chaosMove(g, 48, 9, random(0));
  assert.equal(hit.board[9].c, 'w'); assert.equal(hit.lost.b.length, 1);
  assert.equal(hit.duel.defended, false); assert.equal(hit.turn, 'b');
  g = { ...g, attack: { suit: '♠', rank: 6 } };
  // Defense ♣Т trumps ♠6.
  let blocked = chaosMove(g, 48, 9, random(.999));
  assert.deepEqual(blocked.board, g.board); assert.equal(blocked.lost.b.length, 0);
  assert.equal(blocked.duel.defended, true); assert.match(blocked.moves[0].san, /⛨/); assert.equal(blocked.turn, 'b');
  g = { ...g, turn: 'b' };
  blocked = chaosMove(g, 8, 49, random(.999));
  assert.deepEqual(blocked.board, g.board); assert.equal(blocked.turn, 'w'); assert.equal(blocked.duel.attacker, 'b');
});

test('+2 and +4 count blocked attempts, skip repeats, wild promotes, reverse rotates the board', () => {
  let g = { ...cardGame('double'), attack: { suit: '♠', rank: 6 } };
  g = chaosMove(g, 48, 9, random(.999));
  assert.equal(g.turn, 'w'); assert.equal(g.remaining, 1); assert.equal(g.duel.defended, true);
  g = chaosMove(g, 48, 32, random(0)); assert.equal(g.turn, 'b');
  g = cardGame('four');
  for (let i = 0; i < 4; i++) { g = chaosMove(g, i % 2 ? 32 : 48, i % 2 ? 48 : 32, random(0)); if (i < 3) assert.equal(g.turn, 'w'); }
  assert.equal(g.turn, 'b');
  g = chaosMove(cardGame('skip'), 48, 32, random(0)); assert.equal(g.turn, 'w');
  g = chaosMove(cardGame('wild'), 48, 9, random(0)); assert.equal(g.board[9].t, 'Q');
  g = chaosMove(cardGame('wild'), 60, 9, random(0)); assert.equal(g.board[9].t, 'K');
  g = chaosMove(cardGame('reverse'), 48, 32, random(0)); assert.equal(g.board[31].c, 'w'); assert.equal(g.board[3].t, 'K'); assert.equal(g.board[59].t, 'K');
});

test('a winning capture ends the game; bot uses the same rules; 200 attempts draw', () => {
  const board = Array(64).fill(null);
  board[60] = { c: 'w', t: 'K', id: 1 }; board[4] = { c: 'b', t: 'K', id: 2 };
  board[48] = { c: 'w', t: 'P', id: 3 }; board[8] = { c: 'b', t: 'P', id: 4 };
  let g = { ...cardGame('move'), board };
  assert.equal(chaosMove(g, 48, 8, random(0)).status, 'won');
  g = { ...g, turn: 'b' };
  const bot = chaosBotMove(g, random(0)); assert.equal(bot.to, 48);
  assert.equal(chaosMove(g, bot.from, bot.to, random(0)).status, 'lost');
  g = { ...cardGame('move'), moves: Array.from({ length: 199 }, () => ({ san: 'x', side: 'w' })) };
  g = chaosMove(g, 48, 32); assert.equal(g.status, 'draw'); assert.throws(() => chaosMove(g, 8, 40));
});

test('old locally saved chaos games gain cards without losing position or turn', () => {
  const old = cardGame('double'); delete old.trump; delete old.attack; delete old.duel;
  const restored = restoreChaosGame(old, random(0));
  assert.deepEqual(restored.board, old.board); assert.equal(restored.remaining, 2);
  assert.equal(restored.trump, '♠'); assert.deepEqual(restored.attack, { suit: '♠', rank: 6 });
  assert.equal(restored.duel, null);
});

test('naval salvo hits enemies directly but cannot hurt either king or allies', () => {
  const g = cardGame('salvo');
  const hit = chaosSalvo(g, 8, random(0));
  assert.equal(hit.board[8], null); assert.equal(hit.lost.b.length, 1); assert.equal(hit.turn, 'b');
  assert.equal(hit.salvo.hit, true); assert.match(hit.moves[0].san, /⚓/);
  for (const at of [4, 60, 48, 32]) {
    const miss = chaosSalvo(g, at, random(0));
    assert.deepEqual(miss.board, g.board); assert.equal(miss.salvo.hit, false); assert.equal(miss.turn, 'b');
  }
  assert.equal(chaosSalvo(g, 4, random(0)).salvo.protectedKing, true);
  assert.throws(() => chaosSalvo(g, -1)); assert.throws(() => chaosMove(g, 48, 32));
  assert.throws(() => chaosSalvo(cardGame('move'), 8));
  const bot = { ...g, turn: 'b' }; const at = chaosBotSalvo(bot, random(0));
  assert.equal(bot.board[at].c, 'w'); assert.notEqual(bot.board[at].t, 'K');
  assert.equal(chaosSalvo(bot, at, random(0)).lost.w.length, 1);
});

test('naval salvo awards victory only on last enemy non-king and survives save/restore', () => {
  const board = Array(64).fill(null);
  board[60] = { c: 'w', t: 'K', id: 1 }; board[4] = { c: 'b', t: 'K', id: 2 };
  board[48] = { c: 'w', t: 'P', id: 3 }; board[8] = { c: 'b', t: 'P', id: 4 };
  const g = { ...cardGame('salvo'), board };
  const result = chaosSalvo(g, 8, random(0));
  assert.equal(result.status, 'won');
  assert.deepEqual(restoreChaosGame(JSON.parse(JSON.stringify(result)), random(0)).salvo, result.salvo);
});
