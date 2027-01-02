// Makes temporary files in the way that common programs do, from a process that Git Bash did not start. One line for each program.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const GIT = 'C:\\Program Files\\Git\\cmd\\git.exe';
const real = f => { try { return fs.realpathSync.native(f); } catch { return '-'; } };
const row = (program, prints, file, note = '') => `ROW | ${program} | ${prints} | ${real(file) === '-' ? 'NO' : 'yes'} | ${real(file)} | ${note.replace(/\s+/g, ' ').slice(0, 220)}`;
function own(program, folder) {
  try { const d = fs.mkdtempSync(path.join(folder, 'probe-')); const f = path.join(d, 'a.txt'); fs.writeFileSync(f, 'x'); return row(program, folder, f); } catch (e) { return row(program, folder, '', e.message); }
}
function child(program, file, args) {
  const r = spawnSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  const lines = (r.stdout ?? '').split(/\r?\n/).filter(l => l.startsWith('ROW |'));
  return lines.length ? lines.map(l => l.replace('ROW | ', `ROW | ${program}: `)) : [row(program, '(no answer)', '', `exit ${r.status} ${r.error?.message ?? ''} ${r.stderr ?? ''} ${r.stdout ?? ''}`)];
}
/** git makes a temporary file for the old text of a file when a text converter is set. */
function git() {
  const d = fs.mkdtempSync(path.join(process.env.TEMP, 'repo-'));
  const g = (...a) => spawnSync(GIT, ['-c', 'user.name=d', '-c', 'user.email=d@example.invalid', '-c', 'diff.up.textconv=cat', ...a], { cwd: d, encoding: 'utf8', windowsHide: true });
  g('init', '-q'); fs.mkdirSync(path.join(d, '.git', 'info'), { recursive: true }); fs.writeFileSync(path.join(d, '.git', 'info', 'attributes'), '*.txt diff=up\n');
  for (const n of ['one', 'two']) { fs.writeFileSync(path.join(d, 'a.txt'), `${n}\n`); g('add', '.'); g('commit', '-qm', n); }
  const r = g('diff', 'HEAD~1', 'HEAD'), plain = g('diff', '--no-textconv', 'HEAD~1', 'HEAD');
  return [`ROW | git diff, text converter set | exit ${r.status} | ${/\+two/.test(r.stdout) ? 'yes' : 'NO'} | - | ${r.stderr.trim().replace(/\s+/g, ' ').slice(0, 220)}`, `ROW | git diff, no converter | exit ${plain.status} | ${/\+two/.test(plain.stdout) ? 'yes' : 'NO'} | - | ${plain.stderr.trim()}`];
}
export function measure({ make = false } = {}) {
  const lines = [`ENV TMPDIR=[${process.env.TMPDIR ?? ''}] TEMP=[${process.env.TEMP}] MSYSTEM=[${process.env.MSYSTEM ?? ''}] cwd=[${process.cwd()}]`];
  if (make) {
    try { fs.mkdirSync(process.env.TMPDIR, { recursive: true }); lines.push(row('node, makes the folder TMPDIR', process.env.TMPDIR, process.env.TMPDIR)); } catch (e) { lines.push(row('node, makes the folder TMPDIR', process.env.TMPDIR, '', e.message)); }
    return [...lines, ...child('after that: python', 'python', [path.join(here, 'tmp.py')]), own('after that: node os.tmpdir()', os.tmpdir())].join('\n');
  }
  lines.push(own('node os.tmpdir()', os.tmpdir()), own('node, reads TMPDIR by itself', process.env.TMPDIR || os.tmpdir()));
  lines.push(...child('python', 'python', [path.join(here, 'tmp.py')]), ...child('powershell', 'powershell.exe', ['-NoProfile', '-File', path.join(here, 'tmp.ps1')]));
  lines.push(...child('ruby', 'ruby', [path.join(here, 'tmp.rb')]), ...child('perl', 'C:\\Strawberry\\perl\\bin\\perl.exe', [path.join(here, 'tmp.pl')]), ...git());
  return lines.join('\n');
}
