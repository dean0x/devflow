'use strict';

// Load before any CLI module takes a reference to a filesystem method.
const fs = require('node:fs');
const child = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const { syncBuiltinESMExports } = require('node:module');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { promisify } = require('node:util');
const { resolveScratchHome } = require('./managed-settings-home.cjs');

function stop(message) {
  console.error(`Init test preload ${message}`);
  process.exit(1);
}

let scratch;
try {
  scratch = resolveScratchHome({
    home: process.env.HOME, systemHome: os.homedir(), userProfile: process.env.USERPROFILE,
    temp: os.tmpdir(), accountHome: os.userInfo().homedir, platform: process.platform,
  }, fs.realpathSync.native);
} catch {
  stop('cannot resolve the home folders');
}
if (scratch.error) stop(scratch.error);
const { home } = scratch;

const managed = {
  darwin: '/Library/Application Support/ClaudeCode/managed-settings.json',
  linux: '/etc/claude-code/managed-settings.json',
  win32: null,
}[process.platform];
if (managed === undefined) stop('cannot identify the managed settings path');

const folders = managed === null ? [] : [path.dirname(managed)];
// The probe adds an invented source. The real source stays protected.
if (process.env.DEVFLOW_TEST_MANAGED_PROBE === '1') folders.push(path.join(home, 'managed-source'));

function pathText(value) {
  if (typeof value === 'string') return value;
  if (Buffer.isBuffer(value)) return value.toString();
  if (value instanceof URL && value.protocol === 'file:') return fileURLToPath(value);
  return undefined;
}

function managedRelative(text, base) {
  const absolute = path.resolve(base ?? process.cwd(), text);
  const fold = value => process.platform === 'darwin' ? value.toLowerCase() : value;
  for (const folder of folders) {
    if (fold(absolute) === fold(folder)) return '';
    if (fold(absolute).startsWith(`${fold(folder)}${path.sep}`)) return absolute.slice(folder.length + 1);
  }
  return undefined;
}

function redirectPath(value, base) {
  const text = pathText(value);
  if (text === undefined || text === '') return value;
  const relative = managedRelative(text, base);
  if (relative === undefined) return value;
  const destination = path.join(home, relative);
  if (Buffer.isBuffer(value)) return Buffer.from(destination);
  if (value instanceof URL) return pathToFileURL(destination);
  return destination;
}

function wrap(method, prepare) {
  function invoke(...args) {
    const prepared = prepare(args);
    if (new.target) return Reflect.construct(method, prepared, new.target);
    return Reflect.apply(method, this, prepared);
  }
  const descriptors = Object.getOwnPropertyDescriptors(method);
  // These properties are separate call entry points, not just metadata.
  for (const key of ['native', promisify.custom]) {
    if (typeof descriptors[key]?.value === 'function') {
      descriptors[key].value = descriptors[key].value === method
        ? invoke
        : wrapEntry(descriptors[key].value, prepare);
    }
  }
  return Object.defineProperties(invoke, descriptors);
}

function wrapEntry(method, prepare) {
  return function (...args) { return Reflect.apply(method, this, prepare(args)); };
}

function redirectFsArgs(name, args) {
  const [first, second] = args;
  if (args.length === 0) return args;
  if (/^glob(?:Sync)?$/.test(name)) {
    const cwd = pathText(second?.cwd);
    const patterns = Array.isArray(first) ? first.map(value => redirectPath(value, cwd)) : redirectPath(first, cwd);
    if (second && typeof second === 'object' && 'cwd' in second) {
      return [patterns, { ...second, cwd: redirectPath(second.cwd) }, ...args.slice(2)];
    }
    return [patterns, ...args.slice(1)];
  }
  if (/^(?:copyFile|cp|link|rename|symlink)(?:Sync)?$/.test(name) && args.length > 1) {
    const linkPath = pathText(second);
    const base = name.startsWith('symlink') && linkPath ? path.dirname(path.resolve(linkPath)) : undefined;
    return [redirectPath(first, base), redirectPath(second), ...args.slice(2)];
  }
  return [redirectPath(first), ...args.slice(1)];
}

if (folders.length > 0) {
  const stat = fs.lstatSync(path.join(home, 'managed-settings.json'), { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) stop('requires a plain scratch managed settings file');
  // The installer and remover use these methods on the managed path.
  for (const [label, api, required] of [
    ['fs', fs, ['unlinkSync']],
    ['fs.promises', fs.promises, ['chmod', 'chown', 'lstat', 'mkdir', 'mkdtemp', 'open', 'readFile', 'rename', 'rm', 'stat', 'writeFile']],
  ]) {
    const original = new Map(required.map(name => [name, api[name]]));
    for (const name of Object.getOwnPropertyNames(api)) {
      const descriptor = Object.getOwnPropertyDescriptor(api, name);
      if (typeof descriptor.value !== 'function' || (!descriptor.configurable && !descriptor.writable)) continue;
      const value = wrap(descriptor.value, args => redirectFsArgs(name, args));
      Object.defineProperty(api, name, { ...descriptor, value });
    }
    for (const [name, method] of original) {
      if (typeof method !== 'function' || typeof api[name] !== 'function' || api[name] === method) {
        stop(`cannot replace ${label}.${name}`);
      }
    }
  }
}

function checkChildArgs([command, ...args]) {
  const options = args.find(value => value && typeof value === 'object' && !Array.isArray(value));
  const argv = args.find(Array.isArray) ?? [];
  const words = typeof command === 'string'
    ? (command.match(/(?:\\.|"[^"]*"|'[^']*'|[^\s"'\\;|&<>])+/g) ?? [])
      .map(word => word.replace(/["']/g, '').replace(/\\(?=\s)/g, ''))
    : [];
  for (const executable of [command, ...words, ...argv, options?.shell, options?.execPath]) {
    if (typeof executable === 'string' && /^sudo(?:\.exe)?$/i.test(path.win32.basename(executable))) {
      throw new Error('Init tests do not run sudo');
    }
  }
  const cwd = pathText(options?.cwd);
  for (const arg of [command, ...words, ...argv, options?.cwd, options?.shell, options?.execPath]) {
    const text = pathText(arg);
    const value = text?.match(/^[^/\\=]+=(.+)$/)?.[1] ?? text;
    if (value && managedRelative(value, arg === options?.cwd ? undefined : cwd) !== undefined) {
      throw new Error('Init tests do not pass managed settings paths');
    }
  }
  return [command, ...args];
}

for (const name of ['exec', 'execSync', 'execFile', 'execFileSync', 'spawn', 'spawnSync', 'fork']) {
  child[name] = wrap(child[name], checkChildArgs);
}
syncBuiltinESMExports();
