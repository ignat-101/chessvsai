import { kv, EndpointError } from 'sdk';

const PIECES = ['r','n','b','q','k','p','R','N','B','Q','K','P'];

function initialBoard() {
  return [
    ['r','n','b','q','k','b','n','r'],
    ['p','p','p','p','p','p','p','p'],
    ...Array.from({ length: 4 }, () => Array(8).fill(null)),
    ['P','P','P','P','P','P','P','P'],
    ['R','N','B','Q','K','B','N','R'],
  ];
}

function randomMove(board) {
  const black = [];
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      if (board[y][x] && board[y][x] === board[y][x].toLowerCase()) black.push({ x, y });
    }
  }

  // Chaos mode: the AI may choose any black piece and move it to any square,
  // including occupied squares, which lets pieces behave outside chess rules.
  if (!black.length) {
    return { move: null, board, captured: null, message: 'Black has no pieces' };
  }

  const from = black[Math.floor(Math.random() * black.length)];
  let to = { x: Math.floor(Math.random() * 8), y: Math.floor(Math.random() * 8) };
  if (to.x === from.x && to.y === from.y) to = { x: (from.x + 3) % 8, y: (from.y + 2) % 8 };

  const captured = board[to.y][to.x];
  board[to.y][to.x] = board[from.y][from.x];
  board[from.y][from.x] = null;
  return { move: { from, to }, board, captured };
}

export default async function (input, ctx) {
  const userId = ctx.initData?.user?.id ?? 'demo';
  const key = `chess:game:${userId}`;
  const action = input?.action ?? 'state';

  if (action === 'new') {
    const state = { board: initialBoard(), turn: 'white', moves: [], captured: [] };
    await kv.set(key, state);
    return state;
  }

  let state = await kv.get(key);
  if (!state) {
    state = { board: initialBoard(), turn: 'white', moves: [], captured: [] };
    await kv.set(key, state);
  }

  if (action === 'move') {
    const { from, to } = input;
    if (!from || !to || from.x == null || from.y == null || to.x == null || to.y == null) {
      throw new EndpointError('Некорректный ход', { code: 'INVALID_MOVE' });
    }

    const piece = state.board[from.y]?.[from.x];
    if (!piece || piece !== piece.toUpperCase()) {
      throw new EndpointError('Ходит только белая фигура', { code: 'NOT_YOUR_PIECE' });
    }

    const captured = state.board[to.y][to.x];
    if (captured && captured === captured.toUpperCase()) {
      throw new EndpointError('Клетка занята своей фигурой', { code: 'OCCUPIED' });
    }

    state.board[to.y][to.x] = piece;
    state.board[from.y][from.x] = null;
    if (captured) state.captured.push(captured);
    state.moves.push({ from, to, side: 'white', piece });

    const ai = randomMove(state.board);
    if (ai.move) {
      if (ai.captured) state.captured.push(ai.captured);
      state.moves.push({ ...ai.move, side: 'black', piece: ai.board[ai.move.to.y][ai.move.to.x] });
    }
    state.turn = 'white';
    await kv.set(key, state);
  }

  return state;
}
