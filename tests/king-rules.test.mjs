import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
register('./sdk-loader.mjs', import.meta.url);
const sdk = await import('./sdk-mock.mjs');
const { storage } = await import('../tgcloud/lib/storage.js');
const { initialBoard, legalTargets, isAttacked, applyMove } = await import('../tgcloud/lib/chess.js');
const { computeAiMove } = await import('../tgcloud/lib/cheat-ai.js');
const access = (await import('../tgcloud/endpoints/access.js')).default;
const rated = (await import('../tgcloud/endpoints/ratedGame.js')).default;
const legacy = (await import('../tgcloud/endpoints/game.js')).default;
const ctx = (id) => ({ initData: { user: { id, first_name: 'Игрок' } } });
const setup = (queenIndex) => { const b = Array(64).fill(null); b[0] = { c:'b',t:'K',id:1 }; b[18] = { c:'w',t:'K',id:2 }; b[queenIndex] = { c:'w',t:'Q',id:3 }; return b; };

test('both sides may attack but never capture a king, including direct engine calls', () => {
 const b=setup(8);assert.equal(isAttacked(b,0,'w'),true);assert.equal(legalTargets(b,8).includes(0),false);
 const result=applyMove(b,8,0);assert.deepEqual(result.board,b);assert.equal(result.captured,null);
 const c=Array(64).fill(null);c[0]={c:'b',t:'K',id:1};c[60]={c:'w',t:'K',id:2};c[4]={c:'b',t:'R',id:3};
 assert.equal(isAttacked(c,60,'b'),true);assert.equal(legalTargets(c,4).includes(60),false);assert.deepEqual(applyMove(c,4,60).board,c);
});

test('mate and stalemate end the bot turn on every difficulty', () => {
 for(let level=0;level<4;level++){
  assert.equal(computeAiMove(setup(9),level,5).end,'mate');
  assert.equal(computeAiMove(setup(10),level,5).end,'stalemate');
 }
});

test('bot cheats never target either king, including multi-move cheats', () => {
 for (let i=0;i<1200;i++) {
  let b=initialBoard();const result=computeAiMove(b,3,12);
  for (const action of result.actions) {
   const target=action.kind==='move'?action.to:action.at;
   assert.notEqual(b[target]?.t,'K');
   if(action.kind==='move') b=applyMove(b,action.from,action.to).board;
   else if(action.kind==='remove') b[target]=null;
   else b[target]={c:'b',t:action.piece,id:999};
  }
  assert.ok(b.some(p=>p?.c==='w'&&p.t==='K'));assert.ok(b.some(p=>p?.c==='b'&&p.t==='K'));
 }
});

async function setRatedBoard(user,id,board){
 const gameId=`game-king-${id}`;await access({action:'start',gameId},ctx(user));await rated({action:'start',gameId},ctx(user));
 const p=await storage.get(`chess:profile:${user}`);p.match.game.board=board;p.match.game.castle={K:false,Q:false};await storage.set(`chess:profile:${user}`,p);return gameId;
}

test('rated server rejects capture of king and awards mate exactly once', async () => {
 sdk.reset();const gameId=await setRatedBoard(900,1,setup(8));
 await assert.rejects(rated({action:'move',gameId,revision:0,from:8,to:0,level:3},ctx(900)),e=>e.parameters.code==='INVALID_MOVE');
 const profile=await storage.get('chess:profile:900');profile.match.game.board=setup(10);await storage.set('chess:profile:900',profile);
 const match=await rated({action:'move',gameId,revision:0,from:10,to:9,level:3},ctx(900));
 assert.equal(match.game.status,'won');assert.equal(match.game.reason,'Мат боту');assert.equal(match.game.board[0].t,'K');
 const after=await storage.get('chess:profile:900');assert.equal(after.won,1);assert.equal(after.rating,1025);
 await assert.rejects(rated({action:'move',gameId,revision:0,from:10,to:9,level:3},ctx(900)));assert.equal((await storage.get('chess:profile:900')).won,1);
});

test('rated server declares stalemate instead of letting the bot cheat out of it', async () => {
 sdk.reset();const gameId=await setRatedBoard(901,2,setup(17));
 const match=await rated({action:'move',gameId,revision:0,from:17,to:10,level:3},ctx(901));
 assert.equal(match.game.status,'draw');assert.equal(match.game.reason,'Пат');assert.equal(match.game.board[0].t,'K');
 const p=await storage.get('chess:profile:901');assert.equal(p.draw,1);assert.equal(p.rating,1000);
});

test('legacy endpoint also rejects king capture and ends on mate', async () => {
 sdk.reset();const c=ctx(902),gameId='game-legacy-king';await legacy({action:'new',gameId},c);
 const state=await storage.get('chess:game:902');const chars=(board)=>Array.from({length:8},(_,y)=>board.slice(y*8,y*8+8).map(p=>p?(p.c==='w'?p.t:p.t.toLowerCase()):null));
 state.board=chars(setup(8));state.castle={K:false,Q:false};await storage.set('chess:game:902',state);
 await assert.rejects(legacy({action:'move',from:{x:0,y:1},to:{x:0,y:0}},c),e=>e.parameters.code==='INVALID_MOVE');
 state.board=chars(setup(10));await storage.set('chess:game:902',state);
 const result=await legacy({action:'move',from:{x:2,y:1},to:{x:1,y:1}},c);assert.equal(result.status,'won');assert.equal(result.board[0][0],'k');
});
