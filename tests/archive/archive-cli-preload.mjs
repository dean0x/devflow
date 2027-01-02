import fs, { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import Module, { registerHooks, syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { Interface } from 'node:readline/promises';

// Resolve the test package even when the real optional package is installed.
const { TEST_ARCHIVE_MANIFEST, TEST_ARCHIVE_RUNTIME, TEST_ARCHIVE_SETUP_MODE, TEST_ARCHIVE_RECORD } = process.env;
if (TEST_ARCHIVE_RUNTIME === 'windows') Object.defineProperty(process, 'platform', { value: 'win32' });
if (TEST_ARCHIVE_RUNTIME === 'old-node') Object.defineProperty(process.versions, 'node', { value: '22.21.1' });
const wizard = new URL('./archive-wizard.mjs', import.meta.url).href;
if (TEST_ARCHIVE_SETUP_MODE) Object.defineProperty(process.stdin, 'isTTY', { value: true });

const cleanupLog = join(process.env.HOME, 'cleanup-order');
if (existsSync(cleanupLog)) {
  const write = process.stdout.write;
  process.stdout.write = function (chunk, ...args) {
    if (String(chunk).includes('format 1 to format 2')) appendFileSync(cleanupLog, 'format notice\n');
    return write.call(this, chunk, ...args);
  };
}

const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (specifier, ...args) {
  if (specifier !== '@dean0x/archive/package.json') return resolveFilename.call(this, specifier, ...args);
  if (!TEST_ARCHIVE_MANIFEST) {
    const log = process.env.TEST_ARCHIVE_RESOLUTION_LOG;
    if (log) {
      const consent = JSON.parse(readFileSync(join(process.env.HOME, '.devflow', 'archive', 'consent.json'), 'utf8'));
      appendFileSync(log, `${consent.projects[join(process.cwd(), '.git')]?.state}\n`);
    }
    throw new Error('Optional package is absent in this test.');
  }
  if (TEST_ARCHIVE_RECORD) {
    mkdirSync(dirname(TEST_ARCHIVE_RECORD), { recursive: true });
    writeFileSync(TEST_ARCHIVE_RECORD, '{"schema":1,"project_id":"stand-alone"}\n');
  }
  return TEST_ARCHIVE_MANIFEST;
};

if (process.env.TEST_ARCHIVE_REPLACE_STORE) {
  const key = join(process.cwd(), '.git');
  const store = join(key, 'archive-store');
  const replace = () => {
    renameSync(store, join(key, 'first-store'));
    renameSync(join(key, 'next-store'), store);
  };
  if (process.env.TEST_ARCHIVE_REPLACE_STORE === 'prompt') {
    Interface.prototype.question = async () => { replace(); return 'yes'; };
  } else {
    const copy = fs.copyFileSync;
    fs.copyFileSync = (from, to, ...args) => {
      copy(from, to, ...args);
      if (String(to).includes('/archive/.stage-') && String(to).endsWith('/bin.js')) replace();
    };
    syncBuiltinESMExports();
  }
}

if (process.env.TEST_ARCHIVE_LATE_SESSION) {
  const write = fs.writeFileSync;
  fs.writeFileSync = (file, ...args) => {
    write(file, ...args);
    if (typeof file !== 'string' || !file.startsWith(`${process.env.HOME}/.devflow/archive/setup.`)) return;
    const stem = process.env.TEST_ARCHIVE_LATE_SESSION;
    mkdirSync(dirname(stem), { recursive: true });
    write(`${stem}.jsonl`, 'Other session');
    write(`${stem}.agent.json`, '{}');
  };
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (TEST_ARCHIVE_SETUP_MODE && specifier === '@clack/prompts' && context.parentURL !== wizard) {
      return nextResolve(wizard, context);
    }
    return nextResolve(specifier, context);
  },
});
