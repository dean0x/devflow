// Stands in for `gh`. Logs the arguments, the files that they name and stdin; answers from a table. No network.
import fs from 'node:fs';
const [table, log, ...argv] = process.argv.slice(2);
const files = {};
argv.forEach((a, i) => {
  const at = /^(?:[\w[\]]+=)?@(.+)$/.exec(a)?.[1];
  const named = ['--body-file', '--input', '-F', '--notes-file', '--template'].includes(argv[i - 1]) && !a.includes('=') ? a : /^--(?:body-file|notes-file|input)=(.+)$/.exec(a)?.[1];
  for (const f of [at, named]) if (f && f !== '-') { try { files[f] = fs.readFileSync(f, 'utf8'); } catch (e) { files[f] = `UNREADABLE ${e.code}`; } }
});
let stdin = '';
if (argv.includes('-') || argv.some(a => a.endsWith('=@-'))) stdin = fs.readFileSync(0, 'utf8');
const line = argv.join(' ');
const hit = JSON.parse(fs.readFileSync(table, 'utf8')).find(r => new RegExp(r.match, 's').test(line));
fs.appendFileSync(log, `${JSON.stringify({ argv, files, stdin, answered: hit?.match ?? null })}\n`);
if (Object.values(files).some(t => t.startsWith('UNREADABLE'))) { console.error(`open: no such file ${JSON.stringify(files)}`); process.exit(1); }
if (!hit) { console.error(`fake gh: no answer for: ${line}`); process.exit(1); }
process.stdout.write(hit.out ?? '');
if (hit.err) process.stderr.write(hit.err);
process.exit(hit.exit ?? 0);
