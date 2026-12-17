import { EndpointError } from 'sdk';
import { computeAiMove } from '../lib/cheat-ai.js';

const CELL = /^([wb])([KQRBNP])$/;

export default async function (input = {}) {
  if (!Array.isArray(input?.board) || input.board.length !== 64) {
    throw new EndpointError('Некорректная доска.', { code: 'INVALID_BOARD' });
  }
  const board = [];
  for (const cell of input.board) {
    if (cell === '' || cell === null) { board.push(null); continue; }
    const match = typeof cell === 'string' ? CELL.exec(cell) : null;
    if (!match) throw new EndpointError('Некорректная фигура.', { code: 'INVALID_BOARD' });
    board.push({ c: match[1], t: match[2], id: board.length + 1 });
  }
  const level = Number(input.level ?? 2);
  const moveNo = Number(input.moveNo ?? 0);
  const previous = typeof input.previous === 'string' ? input.previous : '';
  return computeAiMove(board, Number.isFinite(level) ? level : 2, Number.isFinite(moveNo) ? moveNo : 0, previous);
}
