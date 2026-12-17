import { kv, EndpointError } from 'sdk';
import { accessState, reserveGame } from '../lib/access.js';
import { cheatLine, complaintLine, greetingLine } from '../lib/dialogue.js';
import { CHANNEL_URL, createGameId, validGameId } from '../lib/monetization.js';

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

  // Хаос: любая чёрная фигура может оказаться на любой клетке, даже занятой.
  const from = black[Math.floor(Math.random() * black.length)];
  let to = { x: Math.floor(Math.random() * 8), y: Math.floor(Math.random() * 8) };
  if (to.x === from.x && to.y === from.y) to = { x: (from.x + 3) % 8, y: (from.y + 2) % 8 };
  const captured = board[to.y][to.x];
  const piece = board[from.y][from.x];
  board[to.y][to.x] = piece;
  board[from.y][from.x] = null;
  return {
    move: { from, to }, board, captured, piece, cheat: 'Телепортация', cheatCode: 'teleport',
    message: cheatLine('teleport', { from: square(from), to: square(to), piece: names[captured?.toLowerCase()] ?? 'ничего' }, previous),
  };
}

function newState(gameId) {
  return { gameId, board: initialBoard(), turn: 'white', moves: [], captured: [], message: greetingLine() };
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
    const captured = state.board[to.y][to.x];
    if (captured && captured === captured.toUpperCase()) throw new EndpointError('Клетка занята своей фигурой', { code: 'OCCUPIED' });

    state.board[to.y][to.x] = piece;
    state.board[from.y][from.x] = null;
    if (captured) state.captured.push(captured);
    state.moves.push({ from, to, side: 'white', piece });

    const ai = randomMove(state.board, state.message);
    if (ai.move) {
      if (ai.captured) state.captured.push(ai.captured);
      state.moves.push({ ...ai.move, side: 'black', piece: ai.piece, cheat: ai.cheat, cheatCode: ai.cheatCode });
    }
    state.message = ai.message;
    state.turn = 'white';
    await kv.set(key, state);
  }

  if (action === 'state') return { ...state, access: await accessState(userId, state.gameId) };
  return state;
}
