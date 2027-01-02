'use strict';

const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { TEST_INIT_LESSONS: lessons, TEST_INIT_NEW_COMMAND: newCommand, TEST_INIT_TRACE_WRITE: trace } = process.env;
const dist = path.resolve(__dirname, '../../dist');
const matches = (file, url) => url === pathToFileURL(path.join(dist, file)).href;

function replaceOne(source, before, after) {
  const text = String(source);
  if (text.split(before).length !== 2) throw new Error(`Expected one init fixture target: ${before}`);
  return text.replace(before, after);
}

if (lessons || newCommand) {
  Module.registerHooks({
    load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      if (lessons && matches('cli/commands/init-seed.js', url)) {
        const before = "export const ARCHIVE_LESSONS_VERSION = '';";
        return { ...loaded, source: replaceOne(loaded.source, before, "export const ARCHIVE_LESSONS_VERSION = '99.0.0';") };
      }
      if (newCommand && matches('core/plugins.js', url)) {
        const before = "'devflow-explore', 'devflow-research', 'devflow-release'";
        return { ...loaded, source: replaceOne(loaded.source, before, "'devflow-explore', 'devflow-release'") };
      }
      return loaded;
    },
  });
}

// The archive needs Node 22.22. The result must not depend on the Node that runs the tests.
if (lessons) {
  Object.defineProperty(process.versions, 'node', { value: lessons === 'old-node' ? '22.21.1' : '22.22.0' });
}
if (lessons) {
  const resolve = Module._resolveFilename;
  Module._resolveFilename = function (specifier, ...args) {
    if (specifier !== '@dean0x/archive/package.json') return resolve.call(this, specifier, ...args);
    if (lessons === 'missing') throw new Error('Optional archive package is absent in this test');
    return path.join(process.env.HOME, 'archive-package', 'package.json');
  };
}

const WRITES = ['appendFile', 'chmod', 'copyFile', 'cp', 'link', 'mkdir', 'mkdtemp', 'open', 'rename', 'rm', 'rmdir',
  'symlink', 'truncate', 'unlink', 'utimes', 'writeFile'];

function opensForWrite(flags) {
  if (typeof flags === 'number') return (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT)) !== 0;
  return typeof flags === 'string' && flags !== 'r' && flags !== 'rs';
}

if (trace) {
  let pending = true;
  for (const [api, methods] of [
    [fs, WRITES.flatMap(name => [name, `${name}Sync`]).concat('createWriteStream')],
    [fs.promises, WRITES],
  ]) {
    for (const key of methods) {
      const method = api[key];
      if (typeof method !== 'function') continue;
      api[key] = function (target, ...args) {
        if (pending && (!key.startsWith('open') || opensForWrite(args[0]))) {
          pending = false;
          process.stdout.write('INIT TEST FIRST WRITE\n');
        }
        return method.call(this, target, ...args);
      };
    }
  }
  Module.syncBuiltinESMExports();
}
