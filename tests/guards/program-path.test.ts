import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { ROOT, walkFiles } from '../helpers.js';

const SOURCE = join(ROOT, 'src');
const ENTRY = /^#![^\n]*\bnode\b|^if \(require\.main === module\) \{/m;
const START = /\b(?:exec(?:File)?(?:Sync)?|spawn(?:Sync)?|run|runCall|shellExec)\(\s*(?:\w+\s*,\s*)?['"`](?:git|gh|npm)(?:['"`]\s*(?:,|\))|\s)/;
const DEPENDENCY = /(?:\b(?:require|import)\(\s*(?:(?:path\.)?join\(__dirname,\s*)?|\b(?:import|from)\s+)['"]([^'"]+\.[cm]?js)['"]/g;
const USE_PATH = /\buseSystemProgramPath\(process\.platform, process\.env\);/g;

it('uses the system path at each entry for Git, gh or npm', () => {
  const files = new Map(walkFiles(SOURCE, file => /\.[cm]?[jt]s$/.test(file))
    .map(file => [file, readFileSync(file, 'utf8')]));
  const queueAppend = join(SOURCE, 'assets', 'scripts', 'hooks', 'queue-append');
  const inlinePrograms = [...readFileSync(queueAppend, 'utf8').matchAll(/\$\(node -e "\n([\s\S]*?)\n\s*" --/g)];
  const repoFold = inlinePrograms.find(([, text]) => text?.includes('readRepoLayers'))?.[1];
  expect(repoFold).toBeDefined();
  const parents = new Map<string, Set<string>>();
  for (const [file, text] of files) {
    for (const [, spec] of text.matchAll(DEPENDENCY)) {
      const js = resolve(dirname(file), spec);
      const source = files.has(js) ? js : js.replace(/\.js$/, '.ts');
      if (!files.has(source)) continue;
      const names = parents.get(source) ?? new Set<string>();
      names.add(file);
      parents.set(source, names);
    }
  }

  const queue = [...files].filter(([, text]) => START.test(text)).map(([file]) => file);
  const queued = new Set(queue);
  const entries = new Map<string, string>();
  for (let i = 0; i < queue.length && i < files.size; i++) {
    const file = queue[i];
    const text = files.get(file);
    if (text === undefined) continue;
    const inbound = parents.get(file);
    if (ENTRY.test(text) || !inbound?.size) entries.set(file, text);
    for (const parent of inbound ?? []) {
      if (queued.has(parent)) continue;
      queued.add(parent);
      queue.push(parent);
    }
  }

  expect(entries.size).toBeGreaterThan(0);
  if (repoFold !== undefined) entries.set(queueAppend, repoFold);
  expect([...entries].filter(([, text]) => [...text.matchAll(USE_PATH)].length !== 1)
    .map(([file]) => relative(ROOT, file)).sort()).toEqual([]);
});
