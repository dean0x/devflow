// Case B-P4: the Windows suites of ci.yml, one install and skim on ARM.
import fs from 'node:fs';
import { devflow, gitRepo, hook, linesOf, run, say, settingsOf, userEnv } from './lib.mjs';
const env = userEnv('C:\\w3\\arm\\home'), repo = 'C:\\w3\\arm\\repo', product = process.env.W3_PRODUCT; gitRepo(repo, env);
const a = devflow(['init', '--recommended'], { cwd: repo, env });
const res = a.code === 0 ? linesOf(settingsOf('C:\\w3\\arm\\home')).map(([e, l]) => `${e}:${hook(l, e, repo, env).code}`) : [];
const u = devflow(['uninstall', '--yes'], { cwd: repo, env });
say('B-P4-install', a.code === 0 && u.code === 0 && res.every(r => r.endsWith(':0')) ? 'true' : 'false', `works on ${process.arch}: init ${a.code}, hooks ${res.join(' ')}, uninstall ${u.code} ${a.code ? a.all.slice(-300) : ''}`);
const k = run('npx', ['-y', 'rskim@3.21.0', '--version'], { cwd: repo, env, shell: true });
say('B17', k.code !== 0 && /not supported/i.test(k.all) ? 'true' : 'false', `skim: exit ${k.code} ${k.all.slice(-300)}`);
const suites = /suites="(tests\/[^"]*)"/.exec(fs.readFileSync(`${product}\\.github\\workflows\\ci.yml`, 'utf8').split('windows-install:')[1])[1].split(/\s+/).filter(Boolean);
const t = run('npx', ['vitest', 'run', '--no-file-parallelism', ...suites], { cwd: product, env: process.env, shell: true, timeout: 20 * 60000 });
const clean = t.all.replace(/\x1b\[[0-9;]*m/g, '');
say('B-P4-suites', t.code === 0 ? 'true' : 'false', `${suites.length} files: exit ${t.code} ${t.err}; ${clean.match(/^\s*(Test Files|Tests)\s.*$/gm)?.join(' ')}; failed: ${[...new Set(clean.match(/FAIL\s+\S+/g) ?? [])].slice(0, 6).join(' ')}`);
