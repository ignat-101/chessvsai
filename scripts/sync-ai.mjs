import { mkdir, readFile, writeFile } from 'node:fs/promises';
import ts from 'typescript';

const target = new URL('../tgcloud/lib/', import.meta.url);
await mkdir(target, { recursive: true });

for (const name of ['chess', 'cheat-ai']) {
  const source = await readFile(new URL(`../src/lib/${name}.ts`, import.meta.url), 'utf8');
  const result = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, removeComments: false },
    reportDiagnostics: true,
  });
  if (result.diagnostics?.length) {
    throw new Error(ts.formatDiagnosticsWithColorAndContext(result.diagnostics, {
      getCanonicalFileName: (file) => file,
      getCurrentDirectory: () => process.cwd(),
      getNewLine: () => '\n',
    }));
  }
  const output = result.outputText
    .replace(/from ["']\.\/chess["']/g, 'from "./chess.js"')
    .replace(/from ["']\.\.\/\.\.\/tgcloud\/lib\/dialogue\.js["']/g, 'from "./dialogue.js"');
  await writeFile(new URL(`${name}.js`, target), output);
}
