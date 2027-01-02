import Module, { registerHooks } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

if (process.env.TEST_ARCHIVE_SELECT_ID) {
  const write = process.stdout.write;
  process.stdout.write = function (chunk, ...args) {
    if (String(chunk).startsWith('To delete the archive store, type yes:')) {
      writeFileSync(join(process.cwd(), '.git', 'archive-anchor'), process.env.TEST_ARCHIVE_SELECT_ID);
    }
    return write.call(this, chunk, ...args);
  };
}

// Resolve the test package even when the real optional package is installed.
const { TEST_ARCHIVE_MANIFEST, TEST_ARCHIVE_RUNTIME, TEST_ARCHIVE_SETUP_MODE } = process.env;
if (TEST_ARCHIVE_RUNTIME === 'windows') Object.defineProperty(process, 'platform', { value: 'win32' });
if (TEST_ARCHIVE_RUNTIME === 'old-node') Object.defineProperty(process.versions, 'node', { value: '22.21.1' });
const wizard = new URL('./archive-wizard.mjs', import.meta.url).href;
if (TEST_ARCHIVE_SETUP_MODE || process.env.TEST_ARCHIVE_PURGE) Object.defineProperty(process.stdin, 'isTTY', { value: true });
if (process.env.TEST_ARCHIVE_PURGE) Object.defineProperty(process.stdout, 'isTTY', { value: true });

const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (specifier, ...args) {
  if (specifier !== '@dean0x/archive/package.json') return resolveFilename.call(this, specifier, ...args);
  if (!TEST_ARCHIVE_MANIFEST) throw new Error('Optional package is absent in this test.');
  return TEST_ARCHIVE_MANIFEST;
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (TEST_ARCHIVE_SETUP_MODE && specifier === '@clack/prompts' && context.parentURL !== wizard) {
      return nextResolve(wizard, context);
    }
    return nextResolve(specifier, context);
  },
});
