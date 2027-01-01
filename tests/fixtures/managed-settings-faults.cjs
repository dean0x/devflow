'use strict';

// Load after the shared managed settings preload.
const { promises: fs } = require('node:fs');
const path = require('node:path');

const fault = process.env.DEVFLOW_TEST_MANAGED_FAULT;
const isManaged = target => typeof target === 'string' && path.basename(target) === 'managed-settings.json'
  && path.basename(path.dirname(target)) !== 'templates';
const denied = () => Object.assign(new Error('Read refused'), { code: 'EACCES' });
const full = () => Object.assign(new Error('No space left'), { code: 'ENOSPC' });
const { readFile, open, writeFile, rename } = fs;
const userSettings = path.join(process.env.HOME ?? '', '.claude', 'settings.json');

for (const [method, action] of [['readFile', readFile], ['open', open]]) {
  fs[method] = (target, ...args) => ((fault === 'read' && isManaged(target)) || (fault === 'read-user' && target === userSettings))
    ? Promise.reject(denied())
    : action(target, ...args);
}
fs.writeFile = async (target, contents, ...args) => {
  if ((fault === 'write' || fault === 'check') && isManaged(target)) {
    await writeFile(target, contents.slice(0, 3), ...args);
    if (fault === 'write') throw full();
    return;
  }
  return writeFile(target, contents, ...args);
};
fs.rename = (source, target) => {
  if (isManaged(target)) {
    if (fault === 'rename') return Promise.reject(full());
    if (fault === 'rename-denied') return Promise.reject(denied());
  }
  return rename(source, target);
};
