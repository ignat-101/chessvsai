import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

register('./sdk-loader.mjs', import.meta.url);

const sdk = await import('./sdk-mock.mjs');
const accessEndpoint = (await import('../tgcloud/endpoints/access.js')).default;
const ratedEndpoint = (await import('../tgcloud/endpoints/ratedGame.js')).default;
const gameEndpoint = (await import('../tgcloud/endpoints/game.js')).default;
const aiEndpoint = (await import('../tgcloud/endpoints/aiMove.js')).default;
const donateEndpoint = (await import('../tgcloud/endpoints/donate.js')).default;
const preCheckout = (await import('../tgcloud/handlers/pre_checkout_query.js')).default;
const messageHandler = (await import('../tgcloud/handlers/message.js')).default;
const { emptyAccess, parseDonationPayload, publicAccess, startAccess } = await import('../tgcloud/lib/monetization.js');
const { complaintLine, honestLine, pickLine } = await import('../tgcloud/lib/dialogue.js');
const { initialBoard } = await import('../tgcloud/lib/chess.js');
const { computeAiMove } = await import('../tgcloud/lib/cheat-ai.js');
const { storage } = await import('../tgcloud/lib/storage.js');
const ctx = (id) => ({ initData: { user: { id } } });
const id = (n) => `game-test-${n}`;
const start = (userId, gameId) => accessEndpoint({ action: 'start', gameId }, ctx(userId));

function reset() { sdk.reset(); }

const boardCells = () => initialBoard().map((piece) => piece ? piece.c + piece.t : '');

test('access endpoint requires verified Telegram identity and validates game IDs', async () => {
  reset();
  await assert.rejects(accessEndpoint({ action: 'start', gameId: id(1) }, {}), (error) => error.parameters.code === 'TELEGRAM_REQUIRED');
  await assert.rejects(start(105, 'bad'), (error) => error.parameters.code === 'INVALID_GAME_ID');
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
  assert.equal(JSON.stringify({ board: sdk.databaseValue('chess:game:201').board, moves: moved.moves, captured: moved.captured }), snapshot);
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

test('successful Stars payments are recorded once', async () => {
  reset();
  await donateEndpoint({ optionId: 'snack' }, ctx(302));
  const payload = sdk.calls.find((call) => call.method === 'createInvoiceLink').params.payload;
  const message = { chat: { id: 302 }, from: { id: 302 }, date: 123, successful_payment: { currency: 'XTR', total_amount: 100, invoice_payload: payload, telegram_payment_charge_id: 'charge-123' } };
  await messageHandler(message); await messageHandler(message);
  assert.equal(sdk.calls.filter((call) => call.method === 'sendMessage').length, 1);
  assert.equal(sdk.databaseValue('chess:donation:charge-123').stars, 100);
});


test('three games are free; confirmation is a persistent stub and existing games remain available', async () => {
  reset(); sdk.setMembershipError(new Error('must not be called'));
  for (let n = 1; n <= 3; n++) assert.equal((await start(101, id(n))).allowed, true);
  assert.equal((await start(101, id(4))).allowed, false);
  assert.equal((await start(101, id(3))).allowed, true);
  const confirmed = await accessEndpoint({ action:'checkAndStart', gameId:id(4) }, ctx(101));
  assert.equal(confirmed.allowed, true); assert.equal(confirmed.subscribed, true); assert.equal(confirmed.gamesStarted, 4);
  assert.equal((await start(101, id(4))).gamesStarted, 4);
  assert.equal((await start(101, id(5))).allowed, true);
  assert.equal((await accessEndpoint({ action:'state' }, ctx(101))).subscribed, true);
  assert.equal(sdk.calls.filter(c => c.method === 'getChatMember').length, 0);
});

test('concurrent free starts never exceed limit, duplicate confirmation counts once', async () => {
  reset();
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => start(104, id(i + 1))));
  assert.equal(results.filter(r => r.allowed).length, 3);
  const confirmed = await Promise.all(Array.from({ length: 5 }, () => accessEndpoint({ action:'checkAndStart', gameId:id(9) }, ctx(104))));
  assert.ok(confirmed.every(r => r.allowed));
  assert.equal((await accessEndpoint({ action:'state' }, ctx(104))).gamesStarted, 4);
});

test('existing SQL accounts with over three games need confirmation; legacy endpoint cannot bypass', async () => {
  reset(); await storage.set('chess:access:102', { gamesStarted: 8, gameId:id(8), startedIds:[id(8)] });
  assert.equal((await start(102,id(8))).allowed,true);
  assert.equal((await start(102,id(9))).allowed,false);
  await assert.rejects(gameEndpoint({action:'new',gameId:id(9)},ctx(102)), e=>e.parameters.code==='SUBSCRIPTION_REQUIRED');
  assert.equal((await gameEndpoint({action:'checkSubscription'},ctx(102))).subscribed,true);
  assert.equal((await gameEndpoint({action:'new',gameId:id(9)},ctx(102))).access.allowed,true);
});

test('confirmation opens rated games after three starts and no Telegram membership call is made', async () => {
  reset();
  for (let n=1;n<=3;n++) await start(120,id(n));
  await assert.rejects(ratedEndpoint({action:'start',gameId:id(4)},ctx(120)), e=>e.parameters.code==='GAME_NOT_RESERVED');
  await accessEndpoint({action:'checkAndStart',gameId:id(4)},ctx(120));
  const match=await ratedEndpoint({action:'start',gameId:id(4)},ctx(120));
  const moved=await ratedEndpoint({action:'move',gameId:id(4),revision:match.revision,from:52,to:36,level:0},ctx(120));
  assert.equal(moved.revision,match.revision+1);
  assert.equal(sdk.calls.filter(c=>c.method==='getChatMember').length,0);
});

test('local access model gates fourth game until confirmed', () => {
  let record=emptyAccess();
  for (let n=1;n<=3;n++) record=startAccess(record,id(n)).access;
  assert.equal(publicAccess(record).locked,true);
  assert.equal(startAccess(record,id(4)).allowed,false);
  assert.equal(startAccess({...record,confirmed:true},id(4)).allowed,true);
});
