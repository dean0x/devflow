// Case D3c: the lock and file tests of the archive repository on Windows, then its own check steps.
import { run, say } from './lib.mjs';
const sh = (c, timeout = 600000) => { const r = run(c, [], { shell: true, timeout, env: process.env }); return { code: r.code, text: r.all.replace(/\x1b\[[0-9;]*m/g, '') }; };
const i = sh('npm ci'), b = sh('npm run build');
const t = sh('npx vitest run packages/archive/test/lock.test.ts packages/archive/test/fsx.test.ts');
const n = re => (t.text.match(re) ?? []).length;
say('D3c', i.code !== 0 || b.code !== 0 ? 'unclear' : t.code !== 0 ? 'true' : 'false', `npm ci ${i.code}, build ${b.code} ${b.code ? b.text.slice(-300) : ''}; tests exit ${t.code}: ${t.text.match(/^\s*(Test Files|Tests)\s.*$/gm)?.join(' ')}; IO_ERROR ${n(/IO_ERROR/g)} times, UNTRUSTED_FILE ${n(/UNTRUSTED_FILE/g)} times; first: ${/(AssertionError|Error:)[^\n]{0,160}/.exec(t.text)?.[0]}`);
const c = sh('npm run check', 900000), g = sh('npm run gen:rules:check');
say('archive-CI', g.code !== 0 ? 'true' : 'false', `npm run check exit ${c.code}: ${c.text.slice(-260)}; gen:rules:check exit ${g.code}: ${g.text.slice(-260)}`);
