import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { ROOT, sandboxEnv, walkFiles } from '../helpers.js';

const SOURCE = join(ROOT, 'src');
const ENTRY = /^#![^\n]*\bnode\b|^if \(require\.main === module\) \{/m;
const START = /\b(?:exec(?:File)?(?:Sync)?|spawn(?:Sync)?|run|runCall|shellExec)\(\s*(?:\w+\s*,\s*)?['"`](?:git|gh|npm)(?:['"`]\s*(?:,|\))|\s)/;
const DEPENDENCY = /(?:\b(?:require|import)\(\s*(?:(?:path\.)?join\(__dirname,\s*)?|\b(?:import|from)\s+)['"]([^'"]+\.[cm]?js)['"]/g;
const USE_PATH = /\buseSystemProgramPath\(process\.platform, process\.env\);/g;
const SCRIPTS = join(SOURCE, 'assets', 'scripts');
const QUEUE_APPEND = join(SCRIPTS, 'hooks', 'queue-append');
const REPO_FOLD = [...readFileSync(QUEUE_APPEND, 'utf8').matchAll(/\$\(node -e "\n([\s\S]*?)\n\s*" --/g)]
  .find(([, text]) => text?.includes('readRepoLayers'))?.[1];

it.each(['entry program', 'queue hook'])('uses the system path in the %s without the helper', entry => {
  const home = mkdtempSync(join(tmpdir(), 'devflow-program-path-'));
  try {
    const marker = join(home, 'answer.txt');
    const preload = join(home, 'old-install.cjs');
    writeFileSync(preload, `Object.defineProperty(process, 'platform', { value: 'win32' });
const name = 'NoDefaultCurrentDirectoryInExePath';
for (const key of Object.keys(process.env)) if (key.toLowerCase() === name.toLowerCase()) delete process.env[key];
const Module = require('node:module');
const load = Module._load;
Module._load = function (file, ...args) {
  if (file.endsWith('program-path.cjs')) throw Object.assign(new Error('Missing file'), { code: 'MODULE_NOT_FOUND' });
  return load.call(this, file, ...args);
};
process.once('exit', () => require('node:fs').writeFileSync(${JSON.stringify(marker)}, process.env[name] ?? 'absent'));
`);
    let args = [join(SCRIPTS, 'resolve-settings.cjs'), home];
    if (entry === 'queue hook') {
      if (REPO_FOLD === undefined) throw new Error('Missing repository fold');
      const runner = join(home, 'queue-fold.cjs');
      writeFileSync(runner, `process.argv.splice(1, 1);\n${REPO_FOLD}`);
      args = [runner, SCRIPTS, '', home, ''];
    }
    const done = spawnSync(process.execPath, ['--require', preload, ...args], {
      cwd: home, env: sandboxEnv(home), encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL',
    });
    expect(done.status, done.stderr).toBe(0);
    expect(readFileSync(marker, 'utf8')).toBe('1');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it('uses the system path at each entry for Git, gh or npm', () => {
  const files = new Map(walkFiles(SOURCE, file => /\.[cm]?[jt]s$/.test(file))
    .map(file => [file, readFileSync(file, 'utf8')]));
  expect(REPO_FOLD).toBeDefined();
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
  if (REPO_FOLD !== undefined) entries.set(QUEUE_APPEND, REPO_FOLD);
  expect([...entries].filter(([, text]) => [...text.matchAll(USE_PATH)].length !== 1)
    .map(([file]) => relative(ROOT, file)).sort()).toEqual([]);
});
