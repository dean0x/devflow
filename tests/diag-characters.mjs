// Shows how Git Bash gives a path to node for each character that a Windows folder name can have.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const slashes = text => text.replaceAll('\\', '/');
const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'names-')));
const fixed = join(base, 'fixed');
mkdirSync(fixed);
writeFileSync(join(fixed, 'look.cjs'), "const fs=require('fs');const ok=p=>fs.existsSync(p||'')?'ok':'FAIL';console.log(ok(process.argv[2])+' '+ok(process.env.SHOW_PATH)+' '+ok(process.env.HOME))");
const start = join(base, 'start.sh');
writeFileSync(start, [
  'try() { local label="$1" out; shift; out=$("$@" 2>/dev/null </dev/null); [ "$out" = OK ] && printf "%s=ok " "$label" || printf "%s=FAIL " "$label"; }',
  'P="$(cd ~ && pwd)"; W="$(cd ~ && pwd -W 2>/dev/null)"; C="$(cygpath -m ~ 2>/dev/null)"',
  'try posix node "$P/show.cjs"',
  'try tilde node ~/show.cjs',
  'try home node "$HOME/show.cjs"',
  'try pwdW node "$W/show.cjs"',
  'try cygpath node "$C/show.cjs"',
  'cd ~; try relative node ./show.cjs; cd - >/dev/null',
  'out=$(node < ~/show.cjs 2>/dev/null); [ "$out" = OK ] && printf "stdin=ok " || printf "stdin=FAIL "',
  'printf "arg,env,HOME=%s " "$(SHOW_PATH="$P/show.cjs" node "$FIXED/look.cjs" "$P/show.cjs" 2>/dev/null | tr " " ,)"',
  'git hash-object "$P/show.cjs" >/dev/null 2>&1 && printf "git=ok " || printf "git=FAIL "',
  'try jq jq -r .a "$P/a.json"', '',
].join('\n'));

const singles = [];
for (let code = 32; code < 127; code += 1) {
  const char = String.fromCharCode(code);
  if (!'<>:"/\\|?*'.includes(char) && !/[A-Za-z0-9]/.test(char)) singles.push(char);
}
const names = ['plain', 'Az09', 'é', 'José', 'Дмитрий', 'First Last', 'First Last José'];
for (const char of singles) {
  names.push(`a${char}b`);
  if (char !== ' ') names.push(`${char}b`);
  if (char !== ' ' && char !== '.') names.push(`a${char}`);
}
names.push('A (B)', 'A, B & C', '%TEMP%', '$(x)', 'NAME~1', 'a=b,c', 'a@b.c', "O'Brien José", '{a}', '-a', '--a', '#1 a');

let failed = 0;
for (const [index, name] of names.entries()) {
  const dir = join(base, String(index), name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'show.cjs'), "console.log('OK')");
  writeFileSync(join(dir, 'a.json'), '{"a":"OK"}');
  const env = { ...process.env, HOME: slashes(dir), FIXED: slashes(fixed) };
  delete env.LC_ALL;
  const run = spawnSync(process.env.BASH_PATH || 'bash', [start], { cwd: base, env, encoding: 'utf8', input: '', timeout: 60_000, killSignal: 'SIGKILL' });
  if (run.status !== 0) failed += 1;
  console.log(`ROW [${name}] ${run.status} ${run.stdout.trim()} ${run.stderr.trim().slice(0, 120)}`);
}
console.log(`ROW rows=${names.length} not finished=${failed}`);
