// Makes temporary files in the way that common programs do, from a process that Git Bash did not start. One line for each program.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const GIT = 'C:\\Program Files\\Git\\cmd\\git.exe';
// The test machine sets PSModulePath for a newer PowerShell. A user does not have that.
const plainEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PSMODULEPATH'));
const real = f => { try { return fs.realpathSync.native(f); } catch { return '-'; } };
const row = (program, prints, file, note = '') => `ROW | ${program} | ${prints} | ${real(file) === '-' ? 'NO' : 'yes'} | ${real(file)} | ${note.replace(/\s+/g, ' ').slice(0, 220)}`;
function own(program, folder) {
  try { const d = fs.mkdtempSync(path.join(folder, 'probe-')); const f = path.join(d, 'a.txt'); fs.writeFileSync(f, 'x'); return row(program, folder, f); } catch (e) { return row(program, folder, '', e.message); }
}
function child(program, file, args) {
  const r = spawnSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 60000, env: plainEnv });
  const lines = (r.stdout ?? '').split(/\r?\n/).filter(l => l.startsWith('ROW |'));
  return lines.length ? lines.map(l => l.replace('ROW | ', `ROW | ${program}: `)) : [row(program, '(no answer)', '', `exit ${r.status} ${r.error?.message ?? ''} ${r.stderr ?? ''} ${r.stdout ?? ''}`)];
}
/** git makes a temporary file for the old text of a file with a text converter, and for the text of a commit that it signs. No key: a made-up signing program. */
export function git() {
  const d = fs.mkdtempSync(path.join(process.env.TEMP, 'repo-'));
  const g = (...a) => spawnSync(GIT, ['-c', 'user.name=d', '-c', 'user.email=d@example.invalid', ...a], { cwd: d, encoding: 'utf8', windowsHide: true });
  g('init', '-q');
  fs.writeFileSync(path.join(d, '.git', 'info', 'attributes'), '*.txt diff=up\n');
  for (const n of ['one', 'two']) { fs.writeFileSync(path.join(d, 'a.txt'), `${n}\n`); fs.writeFileSync(path.join(d, 'a.rtf'), `{\\rtf1 ${n}}\n`); fs.writeFileSync(path.join(d, 'plain.md'), `${n}\n`); g('add', '.'); g('commit', '-qm', n); }
  const signer = path.join(d, '.git', 'signer.sh').replaceAll('\\', '/'), key = path.join(d, '.git', 'key.txt').replaceAll('\\', '/');
  fs.writeFileSync(signer, '#!/bin/sh\nfor last; do :; done\nprintf -- "-----BEGIN SSH SIGNATURE-----\\nmade-up\\n-----END SSH SIGNATURE-----\\n" > "$last.sig"\n'); fs.writeFileSync(key, 'made-up\n');
  const show = (name, r, want) => `ROW | ${name} | exit ${r.status} | ${want(r) ? 'yes' : 'NO'} | - | ${r.stderr.trim().replace(/\s+/g, ' ').slice(0, 260)}`;
  const two = r => r.status === 0 && /\+.*two/.test(r.stdout);
  return [`NOTE ${g('check-attr', 'diff', 'a.rtf').stdout.trim()}; ${g('config', '--system', 'diff.astextplain.textconv').stdout.trim()}; ${g('--version').stdout.trim()}`,
    show('git diff of a .md file', g('diff', 'HEAD~1', 'HEAD', '--', 'plain.md'), two),
    show('git diff of a .rtf file, settings of Git for Windows', g('diff', 'HEAD~1', 'HEAD', '--', 'a.rtf'), two),
    show('git diff, own text converter', g('-c', 'diff.up.textconv=cat', 'diff', 'HEAD~1', 'HEAD', '--', 'a.txt'), two),
    show('git commit', g('commit', '-q', '--allow-empty', '-m', 'three'), r => r.status === 0),
    show('git commit that is signed', g('-c', 'gpg.format=ssh', '-c', `user.signingkey=${key}`, '-c', `gpg.ssh.program=${signer}`, 'commit', '-q', '--allow-empty', '-S', '-m', 'four'), r => r.status === 0 && g('cat-file', 'commit', 'HEAD').stdout.includes('\ngpgsig '))];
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

if (process.argv[2] === 'git') console.log(git().join('\n'));
