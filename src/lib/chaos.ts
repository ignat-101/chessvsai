import { Board, Color, Piece, initialBoard, sq } from './chess';

export type ChaosCard = 'move' | 'double' | 'four' | 'skip' | 'reverse' | 'wild' | 'salvo';
export type Suit = '♠' | '♥' | '♦' | '♣';
export interface DurakCard { suit: Suit; rank: number }
export interface ChaosDuel { attacker: Color; attack: DurakCard; defense: DurakCard; defended: boolean }
export interface ChaosState {
  board: Board;
  turn: Color;
  card: ChaosCard;
  remaining: number;
  trump: Suit;
  attack: DurakCard;
  duel: ChaosDuel | null;
  salvo?: { actor: Color; at: number; hit: boolean; protectedKing: boolean } | null;
  moves: { san: string; side: Color; cheat?: string }[];
  lost: { w: Piece[]; b: Piece[] };
  last: { from: number; to: number } | null;
  status: 'playing' | 'won' | 'lost' | 'draw';
  reason: string;
}
export const CHAOS_CARDS: Record<ChaosCard, { name: string; description: string }> = {
  move: { name: 'Ход', description: 'Одно свободное перемещение' },
  double: { name: '+2', description: 'Два перемещения подряд' },
  four: { name: '+4', description: 'Четыре перемещения подряд' },
  skip: { name: 'Пропуск', description: 'Соперник пропустит ход' },
  reverse: { name: 'Переворот', description: 'Доска повернётся на 180°' },
  wild: { name: 'Дикая', description: 'Фигура превратится в ферзя' },
  salvo: { name: 'Морской залп', description: 'Выберите клетку для обстрела' },
};
const cards: ChaosCard[] = ['move', 'double', 'four', 'skip', 'reverse', 'wild', 'salvo'];
export const SUITS: Suit[] = ['♠', '♥', '♦', '♣'];
const pick = (length: number, random: () => number) => Math.min(length - 1, Math.max(0, Math.floor(random() * length)));
const movesFor = (card: ChaosCard) => card === 'double' ? 2 : card === 'four' ? 4 : 1;
export function drawChaosCard(random = Math.random): ChaosCard { return cards[pick(cards.length, random)]; }
export function drawDurakCard(random = Math.random): DurakCard { return { suit: SUITS[pick(4, random)], rank: 6 + pick(9, random) }; }
export function cardLabel(card: DurakCard): string { return `${({ 11: 'В', 12: 'Д', 13: 'К', 14: 'Т' } as Record<number, string>)[card.rank] ?? card.rank}${card.suit}`; }
// As in Durak, a higher card of the same suit or any trump against a non-trump defends.
export function beats(attack: DurakCard, defense: DurakCard, trump: Suit): boolean {
  return defense.suit === attack.suit ? defense.rank > attack.rank : defense.suit === trump && attack.suit !== trump;
}
export function newChaosGame(random = Math.random): ChaosState {
  const card = drawChaosCard(random);
  return { board: initialBoard(), turn: 'w', card, remaining: movesFor(card), trump: SUITS[pick(4, random)], attack: drawDurakCard(random), duel: null, moves: [], lost: { w: [], b: [] }, last: null, status: 'playing', reason: '' };
}
/** Existing locally saved chaos games predate Durak cards. Keep their board and turn. */
export function restoreChaosGame(game: ChaosState, random = Math.random): ChaosState {
  const validCard = (v: DurakCard | undefined) => !!v && SUITS.includes(v.suit) && Number.isInteger(v.rank) && v.rank >= 6 && v.rank <= 14;
  return { ...game, trump: SUITS.includes(game.trump) ? game.trump : SUITS[pick(4, random)], attack: validCard(game.attack) ? game.attack : drawDurakCard(random), duel: game.duel && validCard(game.duel.attack) && validCard(game.duel.defense) ? game.duel : null };
}
export function chaosTargets(board: Board, from: number): number[] {
  const p = board[from];
  if (!p) return [];
  return board.flatMap((target, i) => i !== from && (!target || (target.c !== p.c && target.t !== 'K')) ? [i] : []);
}
export function chaosMove(g: ChaosState, from: number, to: number, random = Math.random): ChaosState {
  const piece = g.board[from];
  if (g.card === 'salvo' || g.status !== 'playing' || !piece || piece.c !== g.turn || !chaosTargets(g.board, from).includes(to)) throw new Error('Недопустимый ход');
  let board = g.board.slice();
  const target = board[to];
  const defense = target ? drawDurakCard(random) : null;
  const defended = !!defense && beats(g.attack, defense, g.trump);
  const duel: ChaosDuel | null = defense ? { attacker: piece.c, attack: g.attack, defense, defended } : g.duel;
  const lost = { w: [...g.lost.w], b: [...g.lost.b] };
  if (!defended) {
    board[from] = null;
    board[to] = g.card === 'wild' && piece.t !== 'K' ? { ...piece, t: 'Q' } : piece;
    if (target) lost[target.c].push(target);
  }
  const san = `${sq(from)}${target ? (defended ? '⛨' : '×') : '→'}${sq(to)}${!defended && g.card === 'wild' && piece.t !== 'K' ? '=♕' : ''}`;
  const moves = [...g.moves, { san, side: piece.c, cheat: CHAOS_CARDS[g.card].name }];
  const opponent: Color = piece.c === 'w' ? 'b' : 'w';
  // The reverse card turns the whole board after the attempt, including a defended one.
  if (g.card === 'reverse') board = board.slice().reverse();
  let next: ChaosState = { ...g, board, lost, moves, duel, salvo: null, last: defended || g.card === 'reverse' ? null : { from, to } };
  if (!board.some(p => p?.c === opponent && p.t !== 'K')) return { ...next, status: piece.c === 'w' ? 'won' : 'lost', reason: 'Все фигуры соперника, кроме короля, взяты' };
  if (moves.length >= 200) return { ...next, status: 'draw', reason: 'Лимит 200 перемещений' };
  if (g.remaining > 1) return { ...next, remaining: g.remaining - 1 };
  const turn = g.card === 'skip' ? piece.c : opponent;
  const card = drawChaosCard(random);
  next = { ...next, turn, card, attack: drawDurakCard(random), remaining: movesFor(card) };
  return next;
}
export function chaosBotMove(g: ChaosState, random = Math.random): { from: number; to: number } {
  const candidates: { from: number; to: number; value: number }[] = [];
  const value = { P: 1, N: 3, B: 3, R: 5, Q: 9, K: 0 };
  g.board.forEach((p, from) => {
    if (p?.c !== 'b') return;
    for (const to of chaosTargets(g.board, from)) candidates.push({ from, to, value: g.board[to] ? value[g.board[to]!.t] : 0 });
  });
  const max = Math.max(...candidates.map(c => c.value));
  const best = candidates.filter(c => c.value === max);
  return best[pick(best.length, random)];
}

/** A naval shot replaces the move. Only opposing non-kings are hit; no Durak defense is drawn. */
export function chaosSalvo(g: ChaosState, at: number, random = Math.random): ChaosState {
  if (g.status !== 'playing' || g.card !== 'salvo' || !Number.isInteger(at) || at < 0 || at >= 64) throw new Error('Недопустимый залп');
  const board = g.board.slice();
  const target = board[at];
  const hit = !!target && target.c !== g.turn && target.t !== 'K';
  const lost = { w: [...g.lost.w], b: [...g.lost.b] };
  if (hit && target) { lost[target.c].push(target); board[at] = null; }
  const salvo = { actor: g.turn, at, hit, protectedKing: !!target && target.t === 'K' };
  const moves = [...g.moves, { san: `⚓${sq(at)}${hit ? '✕' : '○'}`, side: g.turn, cheat: CHAOS_CARDS.salvo.name }];
  const opponent: Color = g.turn === 'w' ? 'b' : 'w';
  const next: ChaosState = { ...g, board, lost, moves, salvo, duel: null, last: { from: at, to: at } };
  if (!board.some(p => p?.c === opponent && p.t !== 'K')) return { ...next, status: g.turn === 'w' ? 'won' : 'lost', reason: 'Все фигуры соперника, кроме короля, взяты' };
  if (moves.length >= 200) return { ...next, status: 'draw', reason: 'Лимит 200 перемещений' };
  const card = drawChaosCard(random);
  return { ...next, turn: opponent, card, attack: drawDurakCard(random), remaining: movesFor(card) };
}

export function chaosBotSalvo(g: ChaosState, random = Math.random): number {
  const targets = g.board.flatMap((p, at) => p?.c === 'w' && p.t !== 'K' ? [at] : []);
  return targets.length ? targets[pick(targets.length, random)] : pick(64, random);
}
