import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const source = await readFile(new URL('../src/lib/telegram.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
const { cloudAvailable, telegramContext, waitForTelegramBridge, callEndpoint } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
const browser = (app = {}) => ({ location: { search: '', hash: '' }, Telegram: { WebApp: app } });

test('ordinary browser remains demo, but Telegram with no bridge is not mistaken for demo', async () => {
  globalThis.window = browser({ initData: '', initDataUnsafe: {} });
  assert.equal(telegramContext(), false);
  await waitForTelegramBridge();
  globalThis.window = browser({ initData: 'signed', initDataUnsafe: { user: { id: 123 } } });
  assert.equal(telegramContext(), true); assert.equal(cloudAvailable(), false);
  await assert.rejects(callEndpoint('access', {}), /подключиться к Telegram/);
  globalThis.window = { location: { search: '', hash: '#tgWebAppData=abc' } };
  assert.equal(telegramContext(), true);
  delete globalThis.window;
});

test('a delayed Telegram serverless bridge is awaited before requests', async () => {
  const app = { initData: 'signed', initDataUnsafe: { user: { id: 123 } } };
  globalThis.window = browser(app);
  setTimeout(() => { app.Serverless = { call: (name, input, cb) => cb(null, { name, input }) }; }, 150);
  await waitForTelegramBridge();
  assert.equal(cloudAvailable(), true);
  assert.deepEqual(await callEndpoint('access', { action: 'check' }), { name: 'access', input: { action: 'check' } });
  delete globalThis.window;
});
