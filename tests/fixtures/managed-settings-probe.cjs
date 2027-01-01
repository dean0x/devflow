'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const child = require('node:child_process');
const { join, relative } = require('node:path');
const { pathToFileURL } = require('node:url');
const { promisify } = require('node:util');

const home = fs.realpathSync(process.env.HOME);
const source = join(home, 'managed-source');
const sourceFile = join(source, 'nested', 'marker');
const scratchDir = join(home, 'nested');
const scratchFile = join(scratchDir, 'marker');
const read = fs.readFileSync;
const marker = 'scratch marker';
const calls = [];
const record = (...args) => { calls.push(args); };

function capture(method, beforeLoad) {
  const stub = function (...args) {
    if (beforeLoad?.()) return Reflect.apply(method, this, args);
    record(...args);
  };
  for (const property of ['native', promisify.custom]) {
    if (typeof method[property] === 'function') {
      Object.defineProperty(stub, property, { value: record });
    }
  }
  return stub;
}

function checkCall(call, expected, label) {
  calls.length = 0;
  call();
  assert.deepEqual(calls, [expected], label);
  return calls[0];
}

async function checkFs() {
  // These Node exports take a file descriptor, a timestamp, or constructor data.
  const notPath = /^(?:Dir|Dirent|Stats|_toUnixTimestamp|close|f(?:chown|chmod|datasync|stat|sync|truncate|utimes)|readv?|writev?)(?:Sync)?$/;
  const twoPaths = /^(?:copyFile|cp|link|rename|symlink)(?:Sync)?$/;
  let loaded = false;
  const startup = new Set(['readFileSync', 'realpathSync', 'lstatSync']);
  const groups = [fs, fs.promises].map(api => {
    const names = Object.keys(api).filter(name => typeof api[name] === 'function' && !notPath.test(name));
    for (const name of names) {
      const value = capture(api[name], () => api === fs && startup.has(name) && !loaded);
      Object.defineProperty(api, name, { value, writable: true, configurable: true });
    }
    return { api, names };
  });
  require('./managed-settings-preload.cjs');
  loaded = true;
  for (const { api, names } of groups) {
    assert.ok(names.length > 20);
    for (const name of names) {
      const method = api[name];
      const invoke = name.endsWith('Stream') && /^[A-Z]/.test(name)
        ? value => new method(value)
        : value => method(value);
      for (const encode of [value => value, Buffer.from.bind(Buffer), pathToFileURL]) {
        const from = encode(sourceFile);
        const to = encode(scratchFile);
        const [routed] = checkCall(() => invoke(from), [to], name);
        if (twoPaths.test(name)) {
          const dest = encode(join(source, 'destination'));
          checkCall(() => method(from, dest), [to, encode(join(home, 'destination'))], name);
        }
        if (method.native) checkCall(() => method.native(from), [to], `${name}.native`);
        assert.equal(read(routed, 'utf8'), marker, name);
      }
      checkCall(() => method(source), [home], name);
      checkCall(() => method(relative(process.cwd(), sourceFile)), [scratchFile], name);
    }
  }
  const esm = await import('node:fs');
  checkCall(() => esm.readFileSync(sourceFile), [scratchFile], 'node:fs ESM');
  checkCall(() => fs.writeFileSync(sourceFile, sourceFile), [scratchFile, sourceFile], 'write data');
  checkCall(() => fs.globSync([sourceFile], { cwd: source }), [[scratchFile], { cwd: home }], 'glob paths');
}

function checkChild() {
  const names = ['exec', 'execSync', 'execFile', 'execFileSync', 'spawn', 'spawnSync', 'fork'];
  for (const name of names) child[name] = capture(child[name]);
  require('./managed-settings-preload.cjs');
  for (const name of names) {
    const methods = [child[name]];
    if (child[name][promisify.custom]) methods.push(promisify(child[name]));
    for (const method of methods) {
      assert.throws(() => method('sudo'), /Init tests do not run sudo/, name);
      assert.throws(() => method('  "/usr/bin/sudo" tool'), /Init tests do not run sudo/, name);
      assert.throws(() => method('tool', [source]), /Init tests do not pass managed settings paths/, name);
      assert.throws(() => method(`tool "${sourceFile}"`), /Init tests do not pass managed settings paths/, name);
      assert.throws(() => method('tool', [], { cwd: source }), /Init tests do not pass managed settings paths/, name);
      checkCall(() => method('tool', ['ordinary']), ['tool', ['ordinary']], name);
    }
  }
}

if (process.argv[2] === 'fs') {
  fs.mkdirSync(scratchDir);
  fs.writeFileSync(scratchFile, marker);
  checkFs().catch(error => { console.error(error); process.exitCode = 1; });
} else {
  checkChild();
}
