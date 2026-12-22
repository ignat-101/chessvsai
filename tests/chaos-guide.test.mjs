import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { readFile } from 'node:fs/promises';
const src = await readFile(new URL('../src/lib/chaos-guide.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { describeChaosDuel } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
const duel = (attacker, defended, attack, defense) => ({ attacker, defended, attack, defense });
const card = (suit, rank) => ({ suit, rank });
test('duel explanations distinguish player and bot captures, trump and higher same suit', () => {
  assert.match(describeChaosDuel(duel('w', true, card('♠', 9), card('♥', 6)), '♥'), /Бот отбился.*козырь/);
  assert.match(describeChaosDuel(duel('b', true, card('♠', 9), card('♠', 10)), '♥'), /Вы отбились.*старше той же масти/);
  assert.match(describeChaosDuel(duel('w', false, card('♠', 9), card('♣', 10)), '♥'), /Вы взяли фигуру/);
  assert.match(describeChaosDuel(duel('b', false, card('♠', 9), card('♣', 10)), '♥'), /Бот взял вашу фигуру/);
});
