import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const source = await readFile(new URL('../src/lib/viewport-layout.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
const { viewportLayout } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);

test('Telegram safe areas determine compact layout, not the full viewport height', () => {
  const base = { top: 0, bottom: 0, left: 0, right: 0 };
  assert.equal(viewportLayout(520, 360, base).ultra, false);
  assert.equal(viewportLayout(520, 360, { ...base, top: 105, bottom: 25 }).ultra, true);
  assert.equal(viewportLayout(300, 320, { ...base, top: 60, bottom: 20 }).cramped, true);
});

test('landscape adapts to the usable width and very small areas use a scrollable fallback', () => {
  assert.equal(viewportLayout(320, 568, { top: 65, bottom: 15, left: 0, right: 0 }).landscape, true);
  assert.equal(viewportLayout(300, 560, { top: 65, bottom: 15, left: 45, right: 45 }).landscape, false);
  assert.equal(viewportLayout(250, 568, { top: 30, bottom: 20, left: 0, right: 0 }).cramped, true);
});
