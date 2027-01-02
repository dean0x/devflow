import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, it } from 'vitest';
import { sandboxEnv } from './helpers.js';
import { HOOK_BASH } from './shell-hooks-helpers.js';

const NAMES = ['First Last', 'José', 'First Last José', 'Дмитрий', 'Some words …', 'a]b', 'a[b', 'a;b'];
const LOCALES = [undefined, 'C', 'en_US.UTF-8', 'C.UTF-8'];
const out = join(process.cwd(), 'diag-out.txt');
const say = (text: string) => fs.appendFileSync(out, `DIAG ${new Date().toISOString().slice(14, 19)} ${text}\n`);
let base = '';
beforeEach(() => { base = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), 'devflow-diag-'))); });
afterEach(() => { fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
const slashes = (text: string) => text.replaceAll('\\', '/');

it('start forms and locales', () => {
  say(`bash ${HOOK_BASH}; HOME form and variables of the runner: LC_ALL=${process.env.LC_ALL ?? 'unset'} LANG=${process.env.LANG ?? 'unset'}`);
  for (const name of NAMES) for (const locale of LOCALES) {
    const dir = join(base, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(join(dir, 'show.cjs'), "console.log('OK')");
    const script = join(dir, 'show.sh');
    fs.writeFileSync(script, [
      '#!/bin/bash', 'D="$(cd "$(dirname "$0")" && pwd)"',
      'node "$D/show.cjs" >/dev/null 2>&1 && printf "posix=OK " || printf "posix=FAIL "',
      'node ~/show.cjs >/dev/null 2>&1 && printf "tilde=OK " || printf "tilde=FAIL "',
      'D="$(cd "$D" && pwd -W)"',
      'node "$D/show.cjs" >/dev/null 2>&1 && printf "mixed=OK " || printf "mixed=FAIL "', '',
    ].join('\n'));
    const command = `bash "${slashes(script)}"`;
    const env: NodeJS.ProcessEnv = { ...sandboxEnv(dir, locale === undefined ? {} : { LC_ALL: locale }), HOME: slashes(dir) };
    if (locale === undefined) delete env.LC_ALL;
    const start = join(base, 'start.sh');
    const forms: Record<string, [string[], string?]> = {
      argument: [[script]], slashArgument: [[slashes(script)]], file: [[start], command], commandText: [['-c', command]],
      innerLocale: [[start], `L="$LC_ALL"; unset LC_ALL; ${locale === undefined ? '' : 'LC_ALL="$L" '}${command}`],
      relative: [[start], `cd "${slashes(dir)}" && bash ./show.sh`],
    };
    for (const [form, [args, text]] of Object.entries(forms)) {
      if (text !== undefined) fs.writeFileSync(start, `${text}\n`);
      const run = spawnSync(HOOK_BASH, args, { cwd: base, env, encoding: 'utf8', input: '', timeout: 20_000, killSignal: 'SIGKILL' });
      say(`[${name}] LC_ALL=${locale ?? 'unset'} ${form}: exit=${run.status} ${run.stdout.trim()} ${run.stderr.trim().split('\n')[0].slice(-60)}`);
    }
  }
}, 600_000);
