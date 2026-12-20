import { kv, EndpointError } from 'sdk';
import { accessState, reserveGame } from '../lib/access.js';
import { cheatLine, complaintLine, greetingLine } from '../lib/dialogue.js';
import { CHANNEL_URL, createGameId, validGameId } from '../lib/monetization.js';
import { applyMove, hasLegalMove, inCheck, legalTargets } from '../lib/chess.js';

function initialBoard() {
  return [
    ['r','n','b','q','k','b','n','r'],
    ['p','p','p','p','p','p','p','p'],
    ...Array.from({ length: 4 }, () => Array(8).fill(null)),
    ['P','P','P','P','P','P','P','P'],
    ['R','N','B','Q','K','B','N','R'],
  ];
}

const names = { r: 'ладья', n: 'конь', b: 'слон', q: 'ферзь', k: 'король', p: 'пешка' };
const square = ({ x, y }) => `${'abcdefgh'[x]}${8 - y}`;

function randomMove(board, previous = '') {
  const black = [];
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      if (board[y][x] && board[y][x] === board[y][x].toLowerCase()) black.push({ x, y });
    }
  }
  if (!black.length) return { move: null, board, captured: null, message: 'У меня больше нет фигур. Даже я не могу ходить воздухом.' };

  // Bot can teleport, but neither king may be captured.
  const from = black[Math.floor(Math.random() * black.length)];
  const targets = [];
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    if ((x !== from.x || y !== from.y) && board[y][x]?.toLowerCase() !== 'k') targets.push({ x, y });
  }
  if (!targets.length) return { move: null, board, captured: null, message: 'Ходов больше нет.' };
  const to = targets[Math.floor(Math.random() * targets.length)];
  const captured = board[to.y][to.x];
  const piece = board[from.y][from.x];
  board[to.y][to.x] = piece;
  board[from.y][from.x] = null;
  return {
    move: { from, to }, board, captured, piece, cheat: 'Телепортация', cheatCode: 'teleport',
    message: cheatLine('teleport', { from: square(from), to: square(to), piece: names[captured?.toLowerCase()] ?? 'ничего' }, previous),
  };
}

function toEngine(board) {
  return board.flat().map((piece, id) => piece ? { c: piece === piece.toUpperCase() ? 'w' : 'b', t: piece.toUpperCase(), id: id + 1 } : null);
}
function fromEngine(board) {
  return Array.from({ length: 8 }, (_, y) => board.slice(y * 8, y * 8 + 8).map((piece) => piece ? (piece.c === 'w' ? piece.t : piece.t.toLowerCase()) : null));
}
function ending(board, color, castle) {
  const engine = toEngine(board);
  if (hasLegalMove(engine, color, castle)) return null;
  return inCheck(engine, color) ? (color === 'b' ? 'won' : 'lost') : 'draw';
}

function newState(gameId) {
  return { gameId, board: initialBoard(), castle: { K: true, Q: true }, status: 'playing', turn: 'white', moves: [], captured: [], message: greetingLine() };
}

function gate(access) {
  if (!access.allowed) throw new EndpointError('Первые 3 партии закончились. Подпишитесь на канал, чтобы продолжить.', {
    code: 'SUBSCRIPTION_REQUIRED', channelUrl: CHANNEL_URL,
  });
}

function coordinates(value) {
  return value && Number.isInteger(value.x) && Number.isInteger(value.y) && value.x >= 0 && value.x < 8 && value.y >= 0 && value.y < 8;
}

export default async function (input = {}, ctx = {}) {
  const userId = ctx.initData?.user?.id ?? 'demo';
  const key = `chess:game:${userId}`;
  const action = input?.action ?? 'state';

  if (action === 'access' || action === 'checkSubscription') return accessState(userId, input?.gameId, action === 'checkSubscription');

  if (action === 'new') {
    const gameId = input?.gameId ?? createGameId();
    if (!validGameId(gameId)) throw new EndpointError('Некорректный идентификатор партии.', { code: 'INVALID_GAME_ID' });
    const access = await reserveGame(userId, gameId);
    gate(access);
    const existing = await kv.get(key);
    if (existing?.gameId === gameId) return { ...existing, access };
    const state = newState(gameId);
    await kv.set(key, state);
    return { ...state, access };
  }

  let state = await kv.get(key);
  if (!state) {
    const gameId = validGameId(input?.gameId) ? input.gameId : createGameId();
    if (action === 'complain') return { ...newState(gameId), message: complaintLine({ hasMove: false }) };
    const access = await reserveGame(userId, gameId);
    if (!access.allowed) return { ...newState(gameId), access, locked: true };
    state = newState(gameId);
    await kv.set(key, state);
  }

  if (action === 'complain') {
    const last = [...state.moves].reverse().find((move) => move.side === 'black');
    const count = Number.isInteger(input?.count) && input.count > 0 ? Math.min(input.count, 999) : 1;
    const previous = typeof input?.previous === 'string' ? input.previous : '';
    const message = complaintLine({ hasMove: !!last, cheat: last?.cheat, cheatCode: last?.cheatCode, count, previous });
    return { ...state, message, complaint: { text: message, changed: false } };
  }

  if (action === 'move') {
    const { from, to } = input;
    if (!coordinates(from) || !coordinates(to) || (from.x === to.x && from.y === to.y)) {
      throw new EndpointError('Некорректный ход', { code: 'INVALID_MOVE' });
    }
    const piece = state.board[from.y]?.[from.x];
    if (!piece || piece !== piece.toUpperCase()) throw new EndpointError('Ходит только белая фигура', { code: 'NOT_YOUR_PIECE' });
    if (state.status && state.status !== 'playing') throw new EndpointError('Партия завершена.', { code: 'GAME_FINISHED' });
    const engine = toEngine(state.board);
    const castle = state.castle ?? { K: false, Q: false };
    const fromIndex = from.y * 8 + from.x, toIndex = to.y * 8 + to.x;
    if (!legalTargets(engine, fromIndex, castle).includes(toIndex)) throw new EndpointError('Недопустимый ход.', { code: 'INVALID_MOVE' });
    const applied = applyMove(engine, fromIndex, toIndex, castle);
    state.board = fromEngine(applied.board); state.castle = applied.castle;
    if (applied.captured) state.captured.push(applied.captured.c === 'w' ? applied.captured.t : applied.captured.t.toLowerCase());
    state.moves.push({ from, to, side: 'white', piece });
    const afterWhite = ending(state.board, 'b', state.castle);
    if (afterWhite) {
      state.status = afterWhite; state.message = afterWhite === 'won' ? 'Мат боту!' : 'Пат. Ничья.';
    } else {
      const ai = randomMove(state.board, state.message);
      if (ai.move) {
        if (ai.captured) state.captured.push(ai.captured);
        state.moves.push({ ...ai.move, side: 'black', piece: ai.piece, cheat: ai.cheat, cheatCode: ai.cheatCode });
      }
      state.status = ending(state.board, 'w', state.castle) ?? 'playing';
      state.message = state.status === 'lost' ? 'Мат!' : state.status === 'draw' ? 'Пат. Ничья.' : ai.message;
    }
    state.turn = 'white';
    await kv.set(key, state);
  }

  if (action === 'state') return { ...state, access: await accessState(userId, state.gameId) };
  return state;
}
