import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

register('./sdk-loader.mjs', import.meta.url);

const sdk = await import('./sdk-mock.mjs');
const accessEndpoint = (await import('../tgcloud/endpoints/access.js')).default;
const gameEndpoint = (await import('../tgcloud/endpoints/game.js')).default;
const aiEndpoint = (await import('../tgcloud/endpoints/aiMove.js')).default;
const donateEndpoint = (await import('../tgcloud/endpoints/donate.js')).default;
const preCheckout = (await import('../tgcloud/handlers/pre_checkout_query.js')).default;
const messageHandler = (await import('../tgcloud/handlers/message.js')).default;
const { CHANNEL_CHAT_ID, CHANNEL_URL, FREE_GAMES, emptyAccess, membershipFromTelegram, parseDonationPayload, publicAccess, startAccess } = await import('../tgcloud/lib/monetization.js');
const { complaintLine, honestLine, pickLine } = await import('../tgcloud/lib/dialogue.js');
const { initialBoard } = await import('../tgcloud/lib/chess.js');
const { computeAiMove } = await import('../tgcloud/lib/cheat-ai.js');
const ctx = (id) => ({ initData: { user: { id } } });
const id = (n) => `game-test-${n}`;
const start = (userId, gameId) => accessEndpoint({ action: 'start', gameId }, ctx(userId));
const check = (userId, gameId) => accessEndpoint({ action: 'check', gameId }, ctx(userId));

function reset() { sdk.reset(); }

const boardCells = () => initialBoard().map((piece) => piece ? piece.c + piece.t : '');

test('three games are free, repeated IDs are idempotent, and a fourth start is gated', async () => {
  reset();
  assert.equal(FREE_GAMES, 3);
  assert.equal((await start(101, id(1))).gamesStarted, 1);
  assert.equal((await start(101, id(2))).gamesStarted, 2);
  const third = await start(101, id(3));
  assert.equal(third.gamesStarted, 3); assert.equal(third.allowed, true); assert.equal(third.remaining, 0);
  const retry = await start(101, id(3));
  assert.equal(retry.gamesStarted, 3); assert.equal(retry.allowed, true); assert.equal(retry.locked, true);
  const fourth = await start(101, id(4));
  assert.equal(fourth.gamesStarted, 3); assert.equal(fourth.allowed, false); assert.equal(fourth.locked, true);
  assert.equal(fourth.channelUrl, CHANNEL_URL);
  assert.deepEqual(sdk.calls.filter((call) => call.method === 'getChatMember').at(-1).params, { chat_id: CHANNEL_CHAT_ID, user_id: 101 });
});

test('membership is checked against Telegram and existing games remain playable after leaving', async () => {
  reset();
  for (let n = 1; n <= 3; n++) await start(102, id(n));
  assert.equal((await check(102, id(3))).subscribed, false);
  sdk.setMember('member');
  assert.equal((await check(102, id(3))).subscribed, true);
  const fourth = await start(102, id(4));
  assert.equal(fourth.allowed, true); assert.equal(fourth.gamesStarted, 4); assert.equal(fourth.subscribed, true);
  sdk.setMember('left');
  const existing = await start(102, id(4));
  assert.equal(existing.allowed, true); assert.equal(existing.locked, true);
  assert.equal((await start(102, id(5))).allowed, false);
});

test('Telegram failures fail closed and do not count another game', async () => {
  reset();
  for (let n = 1; n <= 3; n++) await start(103, id(n));
  sdk.setMembershipError(new Error('bot is not an administrator'));
  const denied = await start(103, id(4));
  assert.equal(denied.allowed, false); assert.equal(denied.gamesStarted, 3); assert.equal(denied.membership.status, 'error');
  assert.equal((await start(103, id(3))).allowed, true);
});

test('concurrent starts are counted once and cannot exceed the free limit', async () => {
  reset();
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => start(104, id(i + 1))));
  assert.equal(results.filter((result) => result.allowed).length, 3);
  assert.equal((await accessEndpoint({ action: 'state' }, ctx(104))).gamesStarted, 3);
});

test('access endpoint requires verified Telegram identity and validates game IDs', async () => {
  reset();
  await assert.rejects(accessEndpoint({ action: 'start', gameId: id(1) }, {}), (error) => error.parameters.code === 'TELEGRAM_REQUIRED');
  await assert.rejects(start(105, 'bad'), (error) => error.parameters.code === 'INVALID_GAME_ID');
});

test('membership statuses only accept actual members', () => {
  for (const status of ['creator', 'administrator', 'member']) assert.equal(membershipFromTelegram({ status }).status, 'subscribed');
  assert.equal(membershipFromTelegram({ status: 'restricted', is_member: true }).status, 'subscribed');
  for (const status of ['left', 'kicked']) assert.equal(membershipFromTelegram({ status }).status, 'not_subscribed');
  assert.equal(membershipFromTelegram({ status: 'restricted', is_member: false }).status, 'not_subscribed');
  assert.equal(membershipFromTelegram({ status: 'unexpected' }).status, 'unknown');
});

test('complaints are sarcastic and never mutate the board, moves, or captures', async () => {
  reset();
  await gameEndpoint({ action: 'new', gameId: id(1) }, ctx(201));
  const moved = await gameEndpoint({ action: 'move', from: { x: 4, y: 6 }, to: { x: 4, y: 4 } }, ctx(201));
  const snapshot = JSON.stringify({ board: moved.board, moves: moved.moves, captured: moved.captured });
  const first = await gameEndpoint({ action: 'complain', count: 1 }, ctx(201));
  assert.equal(first.complaint.changed, false); assert.ok(first.message.length > 10);
  assert.equal(JSON.stringify({ board: first.board, moves: first.moves, captured: first.captured }), snapshot);
  const second = await gameEndpoint({ action: 'complain', count: 2, previous: first.message }, ctx(201));
  assert.notEqual(second.message, first.message);
  assert.equal(JSON.stringify({ board: second.board, moves: second.moves, captured: second.captured }), snapshot);
  assert.equal(JSON.stringify({ board: (await sdk.kv.get('chess:game:201')).board, moves: moved.moves, captured: moved.captured }), snapshot);
});

test('legacy game endpoint also gates the fourth new game', async () => {
  reset();
  for (let n = 1; n <= 3; n++) await gameEndpoint({ action: 'new', gameId: id(n) }, ctx(202));
  await assert.rejects(gameEndpoint({ action: 'new', gameId: id(4) }, ctx(202)), (error) => error.parameters.code === 'SUBSCRIPTION_REQUIRED');
  sdk.setMember('administrator');
  const allowed = await gameEndpoint({ action: 'new', gameId: id(4) }, ctx(202));
  assert.equal(allowed.access.allowed, true); assert.equal(allowed.access.gamesStarted, 4);
});

test('dialogue has variety and avoids the previous line', () => {
  assert.equal(pickLine(['one', 'two'], 'one'), 'two');
  const lines = new Set();
  for (let i = 0; i < 25; i++) lines.add(honestLine({ to: 'e4' }));
  assert.ok(lines.size >= 4);
  const first = complaintLine({ hasMove: true, cheat: 'Телепортация', cheatCode: 'teleport', count: 1 });
  assert.notEqual(complaintLine({ hasMove: true, cheat: 'Телепортация', cheatCode: 'teleport', count: 2, previous: first }), first);
  assert.match(complaintLine({ hasMove: false }), /ещё|перв|воздух|будущ/i);
});

test('AI endpoint validates the board and supplies honest and chaotic moves', async () => {
  reset();
  await assert.rejects(aiEndpoint({ board: ['bad'] }), (error) => error.parameters.code === 'INVALID_BOARD');
  const honest = await aiEndpoint({ board: boardCells(), level: 0, moveNo: 1 });
  assert.equal(honest.cheat, null); assert.equal(honest.actions.length, 1); assert.ok(honest.message.length > 5);
  const chaotic = computeAiMove(initialBoard(), 3, 5);
  assert.ok(chaotic.actions.length >= 1); assert.ok(chaotic.message.length > 5);
});

test('AI distinguishes stalemate from mate in its ending dialogue', () => {
  const board = Array(64).fill(null);
  board[0] = { c: 'b', t: 'K', id: 1 };
  board[18] = { c: 'w', t: 'K', id: 2 };
  board[10] = { c: 'w', t: 'Q', id: 3 };
  assert.equal(computeAiMove(board, 0, 1).end, 'stalemate');
  board[10] = null; board[9] = { c: 'w', t: 'Q', id: 3 };
  assert.equal(computeAiMove(board, 0, 1).end, 'mate');
});

test('Stars invoices use fixed options and pre-checkout validates user, currency and amount', async () => {
  reset();
  const invoice = await donateEndpoint({ optionId: 'coffee' }, ctx(301));
  assert.equal(invoice.stars, 50); assert.equal(invoice.invoiceUrl, 'https://t.me/invoice/mock');
  const invoiceCall = sdk.calls.find((call) => call.method === 'createInvoiceLink');
  assert.equal(invoiceCall.params.currency, 'XTR'); assert.equal(invoiceCall.params.prices[0].amount, 50);
  assert.equal(parseDonationPayload(invoiceCall.params.payload, 301).optionId, 'coffee');
  assert.equal(parseDonationPayload(invoiceCall.params.payload, 302), null);
  await preCheckout({ id: 'checkout-1', from: { id: 301 }, currency: 'XTR', total_amount: 50, invoice_payload: invoiceCall.params.payload });
  assert.equal(sdk.calls.at(-1).params.ok, true);
  await preCheckout({ id: 'checkout-2', from: { id: 301 }, currency: 'XTR', total_amount: 1, invoice_payload: invoiceCall.params.payload });
  assert.equal(sdk.calls.at(-1).params.ok, false);
  await assert.rejects(donateEndpoint({ optionId: 'anything', amount: 1 }, ctx(301)), (error) => error.parameters.code === 'INVALID_OPTION');
  await assert.rejects(donateEndpoint({ optionId: 'coffee' }, {}), (error) => error.parameters.code === 'TELEGRAM_REQUIRED');
});

test('successful Stars payments are recorded once and do not grant subscription', async () => {
  reset();
  await donateEndpoint({ optionId: 'snack' }, ctx(302));
  const payload = sdk.calls.find((call) => call.method === 'createInvoiceLink').params.payload;
  const message = { chat: { id: 302 }, from: { id: 302 }, date: 123, successful_payment: { currency: 'XTR', total_amount: 100, invoice_payload: payload, telegram_payment_charge_id: 'charge-123' } };
  await messageHandler(message); await messageHandler(message);
  assert.equal(sdk.calls.filter((call) => call.method === 'sendMessage').length, 1);
  assert.equal((await sdk.kv.get('chess:donation:charge-123')).stars, 100);
  assert.equal((await accessEndpoint({ action: 'state' }, ctx(302))).subscribed, false);
});

test('pure access model keeps free starts and public flags consistent', () => {
  let record = emptyAccess();
  for (let n = 1; n <= 3; n++) record = startAccess(record, id(n)).access;
  assert.equal(publicAccess(record, { status: 'unknown' }).locked, true);
  assert.equal(startAccess(record, id(4)).allowed, false);
  assert.equal(startAccess(record, id(4), true).access.gamesStarted, 4);
});

test('checking membership and starting a blocked game uses one verification and is idempotent', async () => {
  reset();
  for (let n = 1; n <= 3; n++) await start(110, id(n));
  const attempt = () => accessEndpoint({ action: 'checkAndStart', gameId: id(4) }, ctx(110));
  assert.equal((await attempt()).allowed, false);
  assert.equal((await accessEndpoint({ action: 'state' }, ctx(110))).gamesStarted, 3);
  sdk.setMember('member'); sdk.calls.length = 0;
  const started = await attempt();
  assert.equal(started.subscribed, true); assert.equal(started.allowed, true); assert.equal(started.gamesStarted, 4);
  assert.equal(sdk.calls.filter((call) => call.method === 'getChatMember').length, 1);
  assert.equal((await attempt()).gamesStarted, 4);
});

test('verification failures are distinct from non-membership and never unlock a new game', async () => {
  reset();
  for (let n = 1; n <= 3; n++) await start(111, id(n));
  for (const code of [400, 403, 429]) {
    sdk.setMembershipError(Object.assign(new Error('private details'), { code }));
    const result = await accessEndpoint({ action: 'checkAndStart', gameId: id(4) }, ctx(111));
    assert.equal(result.allowed, false); assert.equal(result.membership.status, 'error');
    assert.ok(result.membership.message); assert.doesNotMatch(result.membership.message, /private details/);
  }
  assert.equal(membershipFromTelegram({ status: 'restricted' }).status, 'unknown');
  sdk.setMembershipError(null);
  assert.equal((await accessEndpoint({ action: 'checkAndStart', gameId: id(4) }, ctx(111))).membership.status, 'not_subscribed');
});

test('simultaneous starts for a subscriber recheck membership after the free limit', async () => {
  reset(); sdk.setMember('member');
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => start(112, id(i + 1))));
  assert.equal(results.filter((result) => result.allowed).length, 8);
  assert.equal((await accessEndpoint({ action: 'state' }, ctx(112))).gamesStarted, 8);
});

test('an explicit check-and-start does not spend a free game without confirmed membership', async () => {
  reset();
  const result = await accessEndpoint({ action: 'checkAndStart', gameId: id(1) }, ctx(113));
  assert.equal(result.allowed, false); assert.equal(result.membership.status, 'not_subscribed');
  assert.equal((await accessEndpoint({ action: 'state' }, ctx(113))).gamesStarted, 0);
});
