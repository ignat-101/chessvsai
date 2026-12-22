import type { ChaosDuel, Suit } from './chaos';

/** Describe the last resolved capture, rather than the current player's new cards. */
export function describeChaosDuel(duel: ChaosDuel, trump: Suit): string {
  const outcome = duel.defended
    ? (duel.attacker === 'w' ? 'Бот отбился — взятия нет' : 'Вы отбились — взятия нет')
    : (duel.attacker === 'w' ? 'Вы взяли фигуру' : 'Бот взял вашу фигуру');
  const why = duel.defended
    ? (duel.attack.suit !== duel.defense.suit && duel.defense.suit === trump ? 'козырь' : 'старше той же масти')
    : ''; 
  return why ? `${outcome}: ${why}` : outcome;
}
