import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
register('./sdk-loader.mjs', import.meta.url);
const sdk = await import('./sdk-mock.mjs');
const profile = (await import('../tgcloud/endpoints/profile.js')).default;
const rated = (await import('../tgcloud/endpoints/ratedGame.js')).default;
const access = (await import('../tgcloud/endpoints/access.js')).default;
const checkout = (await import('../tgcloud/handlers/pre_checkout_query.js')).default;
const message = (await import('../tgcloud/handlers/message.js')).default;
const ctx = (id) => ({ initData: { user: { id, first_name: `Игрок ${id}` } } });
const gid = (i) => `game-profile-${i}`;
const start = async (u, i) => { await access({ action: 'start', gameId: gid(i) }, ctx(u)); return rated({ action: 'start', gameId: gid(i) }, ctx(u)); };
test('profiles require verified identity; results are derived from server moves and counted once', async () => {
 sdk.reset(); await assert.rejects(profile({}, {})); await assert.rejects(rated({ action:'start',gameId:gid(1) },ctx(1)));
 const game = await start(1, 1); assert.equal(game.game.board[52].t, 'P');
 await assert.rejects(rated({action:'move',gameId:gid(1),revision:0,from:52,to:12,level:0},ctx(1)));
 const next=await rated({action:'move',gameId:gid(1),revision:0,from:52,to:36,level:0},ctx(1));
 assert.equal(next.revision,1);assert.equal(next.game.board[36].t,'P');
 await assert.rejects(rated({action:'move',gameId:gid(1),revision:0,from:52,to:36,level:0},ctx(1)));
 await rated({action:'resign',gameId:gid(1),revision:1},ctx(1)); await rated({action:'resign',gameId:gid(1),revision:2},ctx(1));
 const state=await profile({},ctx(1));assert.equal(state.profile.lost,1);assert.equal(state.profile.rating,990);assert.equal(state.leaderboard[0].rating,990);
});
test('restarting an unfinished rated game counts a loss, and old IDs cannot be replayed', async () => {
 sdk.reset(); await start(2,1);await start(2,2); const state=await profile({},ctx(2));assert.equal(state.profile.lost,1);assert.equal(state.profile.rating,990);
 await assert.rejects(rated({action:'start',gameId:gid(1)},ctx(2)),e=>e.parameters.code==='GAME_REUSED');
});
test('friend requests require a second player to accept', async () => {
 sdk.reset();await profile({},ctx(11));await profile({},ctx(12));
 await profile({action:'friend_request',targetId:'12'},ctx(11));
 let b=await profile({},ctx(12));assert.equal(b.contacts.incoming[0].id,'11');assert.equal(b.contacts.friends.length,0);
 await assert.rejects(profile({action:'friend_accept',targetId:'12'},ctx(11)));
 await profile({action:'friend_accept',targetId:'11'},ctx(12));
 let a=await profile({},ctx(11));b=await profile({},ctx(12));assert.equal(a.contacts.friends[0].id,'12');assert.equal(b.contacts.friends[0].id,'11');
 await profile({action:'friend_remove',targetId:'12'},ctx(11));b=await profile({},ctx(12));assert.equal(b.contacts.friends.length,0);
});
test('paid skin requires valid Telegram payment; purchase is idempotent and cannot be equipped early', async () => {
 sdk.reset();await profile({},ctx(21));await assert.rejects(profile({action:'equip',skinId:'ocean'},ctx(21)));
 await profile({action:'invoice',skinId:'ocean'},ctx(21));const inv=sdk.calls.find(x=>x.method==='createInvoiceLink').params;
 assert.equal(inv.currency,'XTR');assert.equal(inv.prices[0].amount,10);
 await checkout({id:'bad',from:{id:21},invoice_payload:inv.payload,currency:'XTR',total_amount:1});assert.equal(sdk.calls.at(-1).params.ok,false);
 await checkout({id:'good',from:{id:21},invoice_payload:inv.payload,currency:'XTR',total_amount:10});assert.equal(sdk.calls.at(-1).params.ok,true);
 await checkout({id:'other',from:{id:21},invoice_payload:inv.payload,currency:'XTR',total_amount:10});assert.equal(sdk.calls.at(-1).params.ok,false);
 const payment={from:{id:21},chat:{id:21},successful_payment:{invoice_payload:inv.payload,currency:'XTR',total_amount:10,telegram_payment_charge_id:'charge21'}};
 await message(payment);await message(payment);const state=await profile({action:'equip',skinId:'ocean'},ctx(21));assert.equal(state.profile.skin,'ocean');assert.equal(state.owned.filter(x=>x==='ocean').length,1);
});
test('skin refunds revoke entitlement and duplicate payment events do not restore it', async () => {
 sdk.reset();await profile({},ctx(22));await profile({action:'invoice',skinId:'ocean'},ctx(22));
 const inv=sdk.calls.find(x=>x.method==='createInvoiceLink').params;
 const paid={from:{id:22},chat:{id:22},successful_payment:{invoice_payload:inv.payload,currency:'XTR',total_amount:10,telegram_payment_charge_id:'charge-refund'}};
 await message(paid);await profile({action:'equip',skinId:'ocean'},ctx(22));
 await message({from:{id:22},chat:{id:22},refunded_payment:paid.successful_payment});
 const state=await profile({},ctx(22));assert.equal(state.profile.skin,'classic');assert.equal(state.owned.includes('ocean'),false);
 await message(paid);assert.equal((await profile({},ctx(22))).owned.includes('ocean'),false);
});
test('simultaneous moves and forged outcomes cannot count multiple results', async () => {
 sdk.reset();await start(23,1);
 const input={action:'move',gameId:gid(1),revision:0,from:52,to:36,level:0,game:{status:'won'},rating:999999};
 const results=await Promise.allSettled(Array.from({length:5},()=>rated(input,ctx(23))));
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
 const state=await profile({},ctx(23));assert.equal(state.profile.rating,1000);assert.equal(state.profile.won,0);
});
test('cosmetics cost 10–50 Stars; old settled charges and refunds remain recognized', async () => {
 sdk.reset();const state=await profile({},ctx(31));
 assert.deepEqual(state.skins.filter(s=>s.stars>0).map(s=>s.stars),[10,25,50]);
 await profile({action:'invoice',skinId:'royal'},ctx(31));
 const invoice=sdk.calls.find(x=>x.method==='createInvoiceLink').params;
 assert.equal(invoice.prices[0].amount,25);
 await checkout({id:'stale',from:{id:31},invoice_payload:invoice.payload,currency:'XTR',total_amount:125});
 assert.equal(sdk.calls.at(-1).params.ok,false);
 const old={from:{id:31},chat:{id:31},successful_payment:{invoice_payload:invoice.payload,currency:'XTR',total_amount:125,telegram_payment_charge_id:'old-charge'}};
 await message(old);assert.ok((await profile({},ctx(31))).owned.includes('royal'));
 await message({from:{id:31},chat:{id:31},refunded_payment:old.successful_payment});
 assert.equal((await profile({},ctx(31))).owned.includes('royal'),false);
});
test('rated difficulty is chosen at game start and cannot change during moves or resume', async () => {
 sdk.reset();const gameId=gid(501);await access({action:'start',gameId},ctx(32));
 let match=await rated({action:'start',gameId,level:0},ctx(32));assert.equal(match.level,0);
 match=await rated({action:'start',gameId,level:3},ctx(32));assert.equal(match.level,0);
 match=await rated({action:'move',gameId,revision:0,from:52,to:36,level:3},ctx(32));
 assert.equal(match.level,0);assert.equal(match.bubble?.cheat,undefined);
});

test('current match recovers a stale device without starting or scoring a new game', async () => {
 sdk.reset();
 await assert.rejects(rated({action:'current'}, {}));
 assert.equal(await rated({action:'current'},ctx(81)), null);
 await start(81,81);
 const latest = await start(81,82);
 await assert.rejects(rated({action:'start',gameId:gid(81)},ctx(81)), e => e.parameters.code === 'GAME_REUSED');
 const before = await sdk.kv.get('chess:profile:81');
 const accessBefore = await sdk.kv.get('chess:access:81');
 const recovered = await rated({action:'current', gameId:gid(81)},ctx(81));
 assert.equal(recovered.gameId, latest.gameId);
 assert.equal(recovered.revision, 0);
 assert.deepEqual(await sdk.kv.get('chess:profile:81'), before);
 assert.deepEqual(await sdk.kv.get('chess:access:81'), accessBefore);
 assert.equal(await rated({action:'current'},ctx(82)), null);
 assert.equal((await profile({},ctx(81))).profile.lost, 1);
});
