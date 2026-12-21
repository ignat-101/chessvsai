import { kv, EndpointError } from 'sdk';
import { initialBoard, applyMove, legalTargets, hasLegalMove, inCheck, kingIndex, sq } from './chess.js';
import { computeAiMove } from './cheat-ai.js';
import { validGameId, normalizeAccess } from './monetization.js';
import { updateProfile } from './profiles.js';
const FIG = { K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '' };
export function newRatedGame() { return { board: initialBoard(), castle: { K: true, Q: true }, moves: [], lost: { w: [], b: [] }, last: null, lastCheat: false, status: 'playing', reason: '', lastAi: null, complaints: 0 }; }
function doMove(g, from, to, cheat) {
  const p = g.board[from]; if (!p || g.board[to]?.t === 'K') throw new EndpointError('Короля брать нельзя.', { code: 'INVALID_MOVE' });
  const res = applyMove(g.board, from, to, g.castle);
  const san = res.castled ? (to === 62 ? 'O-O' : 'O-O-O') : `${p.t === 'P' ? (res.captured ? 'abcdefgh'[from % 8] : '') : FIG[p.t]}${res.captured ? 'x' : ''}${sq(to)}${res.promoted ? '=♕' : ''}`;
  const lost = { ...g.lost }; if (res.captured) lost[res.captured.c] = [...lost[res.captured.c], res.captured];
  return { ...g, board: res.board, castle: res.castle, moves: [...g.moves, { san, side: p.c, ...(cheat ? { cheat } : {}) }], lost, last: { from, to }, lastCheat: !!cheat };
}
function doAction(g, action, cheat) {
  if (action.kind === 'move') return doMove(g, action.from, action.to, cheat);
  const board = g.board.slice(), old = board[action.at], lost = { ...g.lost };
  if (old?.t === 'K') throw new EndpointError('Короля брать нельзя.', { code: 'INVALID_MOVE' });
  if (old) lost[old.c] = [...lost[old.c], old];
  if (action.kind === 'spawn') {
    board[action.at] = { c: 'b', t: action.piece, id: Math.max(1000, ...board.filter(Boolean).map((p) => p.id)) + 1 };
    return { ...g, board, lost, last: { from: action.at, to: action.at }, lastCheat: true, moves: [...g.moves, { san: `${FIG[action.piece]}@${sq(action.at)}`, side: 'b', cheat }] };
  }
  board[action.at] = null;
  return { ...g, board, lost, last: { from: action.at, to: action.at }, lastCheat: true, moves: [...g.moves, { san: `${old ? FIG[old.t] : ''}${sq(action.at)}✕`, side: 'b', cheat }] };
}
function judge(g) {
  if (kingIndex(g.board, 'w') < 0 || kingIndex(g.board, 'b') < 0) throw new EndpointError('Некорректная позиция. Начните новую партию.', { code: 'INVALID_BOARD' });
  if (!hasLegalMove(g.board, 'w', g.castle)) return inCheck(g.board, 'w') ? { ...g, status: 'lost', reason: 'Мат' } : { ...g, status: 'draw', reason: 'Пат' };
  if (g.moves.length >= 200) return { ...g, status: 'draw', reason: 'Лимит ходов' };
  return g;
}
function score(profile, game) {
  if (game.status === 'playing') return;
  if (game.status === 'won') { profile.won++; profile.rating += 25; }
  if (game.status === 'lost') { profile.lost++; profile.rating = Math.max(0, profile.rating - 10); }
  if (game.status === 'draw') profile.draw++;
}
export async function startRated(userId, gameId, level = 2) {
  if (!Number.isInteger(level) || level < 0 || level > 3) throw new EndpointError('Некорректный уровень.', { code: 'INVALID_LEVEL' });
  if (!validGameId(gameId)) throw new EndpointError('Некорректный ID партии.', { code: 'INVALID_GAME_ID' });
  const access = normalizeAccess(await kv.get(`chess:access:${userId}`, { consistent: true }));
  if (!access.startedIds.includes(gameId)) throw new EndpointError('Сначала начните разрешённую партию.', { code: 'GAME_NOT_RESERVED' });
  const profile = await updateProfile(userId, (p) => {
    if (p.match?.gameId === gameId) return null;
    p.usedGames ??= [];
    if (p.usedGames.includes(gameId)) throw new EndpointError('Эта партия уже закончилась.', { code: 'GAME_REUSED' });
    p.usedGames = [...p.usedGames, gameId].slice(-50);
    if (p.match?.game.status === 'playing') score(p, { status: 'lost' });
    p.match = { gameId, game: newRatedGame(), revision: 0, bubble: null, level };
    return p;
  });
  return profile.match;
}
export async function moveRated(userId, gameId, revision, from, to, level, previous) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from > 63 || to < 0 || to > 63 || !Number.isInteger(revision) || !Number.isInteger(level) || level < 0 || level > 3) throw new EndpointError('Некорректный ход.', { code: 'INVALID_MOVE' });
  // These snapshots describe only this response; authoritative state is committed atomically.
  let animation = null;
  const profile = await updateProfile(userId, (p) => {
    const match = p.match;
    if (!match || match.gameId !== gameId) throw new EndpointError('Партия не найдена.', { code: 'GAME_NOT_FOUND' });
    if (match.revision !== revision) throw new EndpointError('Позиция изменилась. Обновите партию.', { code: 'STALE_GAME' });
    const game = match.game;
    if (kingIndex(game.board, 'w') < 0 || kingIndex(game.board, 'b') < 0) throw new EndpointError('Некорректная позиция. Начните новую партию.', { code: 'INVALID_BOARD' });
    if (game.status !== 'playing' || game.board[from]?.c !== 'w' || !legalTargets(game.board, from, game.castle).includes(to)) throw new EndpointError('Недопустимый ход.', { code: 'INVALID_MOVE' });
    let next = doMove(game, from, to); let bubble = null;
    animation = { player: next, actions: [] };
    if (!hasLegalMove(next.board, 'b')) next = inCheck(next.board, 'b') ? { ...next, status: 'won', reason: 'Мат боту' } : { ...next, status: 'draw', reason: 'Пат' };
    else {
      const ai = computeAiMove(next.board, match.level ?? level, next.moves.length, typeof previous === 'string' ? previous.slice(0, 300) : '');
      bubble = { text: ai.message, ...(ai.cheat ? { cheat: ai.cheat } : {}), ...(ai.cheatCode ? { cheatCode: ai.cheatCode } : {}) };
      if (ai.end) next = { ...next, status: ai.end === 'mate' ? 'won' : 'draw', reason: ai.end === 'mate' ? 'Мат боту' : 'Пат' };
      else {
        next.lastAi = ai.actions.length ? { cheat: ai.cheat, ...(ai.cheatCode ? { cheatCode: ai.cheatCode } : {}), move: next.moves.length + 1 } : next.lastAi;
        for (const action of ai.actions) {
          next = doAction(next, action, ai.cheat ?? undefined);
          animation.actions.push(next);
        }
        next = judge(next);
      }
    }
    score(p, next); p.match = { ...match, game: next, revision: revision + 1, bubble, level: match.level ?? level }; return p;
  });
  return { ...profile.match, animation };
}
export async function resignRated(userId, gameId, revision) {
  const profile = await updateProfile(userId, (p) => {
    const m = p.match;
    if (!m || m.gameId !== gameId) throw new EndpointError('Партия не найдена.', { code: 'GAME_NOT_FOUND' });
    if (m.game.status !== 'playing') return null;
    if (m.revision !== revision) throw new EndpointError('Позиция изменилась. Обновите партию.', { code: 'STALE_GAME' });
    const game = { ...m.game, status: 'lost', reason: 'Вы сдались' };
    score(p, game); p.match = { ...m, revision: m.revision + 1, game }; return p;
  });
  return profile.match;
}
