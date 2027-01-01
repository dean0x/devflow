'use strict';

// Load before any CLI module takes a reference to a filesystem method.
const fs = require('node:fs');
const child = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const { syncBuiltinESMExports } = require('node:module');

function stop(message) {
  console.error(`Init test preload ${message}`);
  process.exit(1);
}

const { HOME, USERPROFILE } = process.env;
if (!HOME || !path.isAbsolute(HOME) || HOME !== os.homedir() || (process.platform === 'win32' && HOME !== USERPROFILE)) {
  stop('requires a scratch HOME');
}
const home = fs.realpathSync(HOME);
const relative = path.relative(fs.realpathSync(os.tmpdir()), home);
if (!relative || path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') {
  stop('requires a scratch HOME');
}

const managed = {
  darwin: '/Library/Application Support/ClaudeCode/managed-settings.json',
  linux: '/etc/claude-code/managed-settings.json',
  win32: null,
}[process.platform];
if (managed === undefined) stop('cannot identify the managed settings path');

if (managed !== null) {
  const scratch = path.join(home, 'managed-settings.json');
  const stat = fs.lstatSync(scratch, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) stop('requires a plain scratch managed settings file');

  function redirect(method, from = managed, to = scratch) {
    return (file, ...args) => method(file === from ? to : file, ...args);
  }

  fs.promises.readFile = redirect(fs.promises.readFile);
  fs.promises.writeFile = redirect(fs.promises.writeFile);
  fs.promises.mkdir = redirect(fs.promises.mkdir, path.dirname(managed), home);
  fs.writeFileSync = redirect(fs.writeFileSync);
  fs.unlinkSync = redirect(fs.unlinkSync);
}

const execFileSync = child.execFileSync;
child.execFileSync = (file, ...args) => {
  if (path.basename(file) === 'sudo') throw new Error('Init tests do not run sudo');
  return execFileSync(file, ...args);
};
syncBuiltinESMExports();
