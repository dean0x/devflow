/**
 * The helper scripts that /devflow:plan, /devflow:implement, /devflow:code-review and /devflow:resolve
 * run, in the order of the commands, on a real Git repository.
 *
 * A model writes these lines into the Bash tool, so each test line has the form of its prompt and runs
 * in bash. The file is a part of the Windows CI job, where git gives the root as `C:/…`. No model runs
 * here, and no line that asks GitHub: the calls that need `gh` are not covered.
 * `/devflow:research` and `/devflow:bug-analysis` use the same claim and save calls with another family.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { installedPromptText } from '../src/targets/claude-code/prompt-text.js';
import { ROOT, sandboxEnv } from './helpers.js';

const WINDOWS = process.platform === 'win32';
const TIMEOUT_MS = 120_000;
const SCRIPTS = join(ROOT, 'src', 'assets', 'scripts').replaceAll('\\', '/');
const TP = '- [ ] TP-1 (AC-1) Reject a short name — method:local';

let base = '';
let home = '';
/** The checkout root in the spelling of git, as the commands get it. */
let root = '';
let head = '';

interface Run { readonly code: number; readonly out: string; readonly err: string }

/**
 * One Bash tool call. The prompts name the installed scripts; the sources are the same files.
 * The folder of the scripts and the checkout of a `cd` go to bash as variables, not as command text.
 */
function bash(line: string, cwd = root): Run {
  const run = spawnSync('bash', ['-c', line.replaceAll('$HOME/.devflow/scripts', '$DEVFLOW_TEST_SCRIPTS')], {
    cwd, env: sandboxEnv(home, { DEVFLOW_TEST_SCRIPTS: SCRIPTS, DEVFLOW_TEST_ROOT: root }),
    encoding: 'utf-8', input: '', timeout: TIMEOUT_MS,
  });
  return { code: run.status ?? -1, out: run.stdout.replaceAll('\r\n', '\n').trimEnd(), err: run.stderr };
}

/** Run a prompt line that ends in `echo "exit=$?"`, and give its output without that last line. */
function ok(line: string): string {
  const run = bash(`${line}; echo "exit=$?"`);
  expect(run.out, `${line}\n${run.err}`).toMatch(/(^|\n)exit=0$/);
  return run.out.replace(/\n?exit=0$/, '');
}

const plan = (args: string): string => `(cd "$DEVFLOW_TEST_ROOT" && node "$HOME/.devflow/scripts/plan-files.cjs" ${args})`;
const evidence = (args: string): string => `cd "$DEVFLOW_TEST_ROOT" && node "$HOME/.devflow/scripts/verify-evidence.cjs" ${args}`;
const valueOf = (name: string, text: string): string => new RegExp(`(?:^|\\s)${name}=(.+)$`, 'm').exec(text)?.[1] ?? '';

const SETTINGS = (): string => `node "$HOME/.devflow/scripts/resolve-settings.cjs" "${root}" 2>/dev/null`;
const POLICY = `node "$HOME/.devflow/scripts/resolve-evidence-policy.cjs" 2>/dev/null`;
const rootsOf = (start: string): string => `node "$HOME/.devflow/scripts/resolve-root.cjs" "${start}"`;

beforeAll(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'devflow-command-scripts-')));
  home = join(base, 'home');
  const repo = join(base, 'repo');
  mkdirSync(home);
  mkdirSync(repo);
  const made = bash([
    'set -e', 'git init -q -b main .', 'git config user.name t', 'git config user.email t@example.invalid',
    'git config core.autocrlf false', "printf 'one\\ntwo\\nthree\\n' > a.txt", "printf '.devflow/\\n' > .gitignore",
    'git add .', 'git commit -qm first', 'git init -q --bare ../origin.git', 'git remote add origin ../origin.git',
    'git push -q origin main', 'git checkout -q -b feat/names', "printf 'four\\n' >> a.txt", 'git commit -qam second',
  ].join('\n'), repo);
  expect(made.code, made.err).toBe(0);
  root = bash('git rev-parse --show-toplevel', repo).out;
  head = bash('git rev-parse HEAD', repo).out;
  expect(root).toMatch(WINDOWS ? /^[A-Z]:\/[^\\]+\/repo$/ : /^\/.+\/repo$/);
}, TIMEOUT_MS);

afterAll(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

describe('the helper scripts in the order of the commands', () => {
  let design = '';

  it('/devflow:plan claims its folders, checks each file and reads the saved plan', () => {
    expect(ok(SETTINGS())).toMatch(/^TRACKER=github .*GATE_LEVEL=standard$/);
    const runDir = valueOf('RUN_DIR', ok(plan('claim')));
    expect(runDir.startsWith(`${root}/.devflow/docs/plan/`)).toBe(true);
    expect(existsSync(runDir)).toBe(true);
    expect(ok(plan(`check '${runDir}/explore-1.md'`))).toBe(`OK=${runDir}/explore-1.md`);
    for (const start of [root, runDir]) expect(ok(rootsOf(start))).toBe(`WORKTREE=${root}\nLEDGER=${root}`);

    design = `${root}/.devflow/docs/design/names.2027-01-01_0900.md`;
    const claimed = ok(`(cd "$DEVFLOW_TEST_ROOT" && node "$HOME/.devflow/scripts/plan-files.cjs" claim design && node "$HOME/.devflow/scripts/plan-files.cjs" check '${design}')`);
    expect(claimed).toBe(`DIR=${root}/.devflow/docs/design\nOK=${design}`);
    writeFileSync(design, `# Names\n\n## Overview\n\nx\n\n## Implementation Plan\n\n1. x\n\nSize forecast: files 1-2, added 10-20, removed 0-5, commits 1-2\n\n## Test Plan\n\n${TP}\n`);
    ok(evidence(`check tp '${design}' --section`));
    expect(ok(plan(`forecast '${design}'`))).toBe(`OK=${design}`);
    expect(ok(POLICY)).toMatch(/\S/);
  }, TIMEOUT_MS);

  it('/devflow:implement reads the plan, seeds the evidence and finds its base', () => {
    expect(ok(plan(`hash '${design}'`))).toMatch(/^SHA256=[0-9a-f]{64}$/);
    const file = `${root}/.devflow/docs/evidence-feat-names.md`;
    const seeded = ok(evidence(`seed --evidence '${file}' --plan '${design}'`));
    expect(seeded).toMatch(/^SEEDED tp:1 sha256:[0-9a-f]{64}$/);
    expect(ok(`node "$HOME/.devflow/scripts/verify-evidence.cjs" render --plan "${file}"`)).toContain('TP-1');
    const main = ok('git rev-parse main');
    expect(ok(`F="$(mktemp -d)/name" && printf 'main\\n' > "$F" && cd "$DEVFLOW_TEST_ROOT" && node "$HOME/.devflow/scripts/resolve-base.cjs" local --name-stdin < "$F"`))
      .toBe(`BASE_REF=${main} TIP=origin FETCH=ok REASON=fresh NOTE=none`);
    const digest = seeded.split('sha256:')[1];
    ok(evidence(`claim --evidence '${file}' --head ${head} --tp-sha256 ${digest} TP-1=PASS:0`));
    for (const claim of ['gate', 'TP-1=PASS:0']) {
      ok(evidence(`claim --evidence ".devflow/docs/evidence-feat-names.md" --head ${head} ${claim}`));
    }
    expect(readFileSync(file, 'utf-8')).toContain(`TP-1 PASS sha:${head}`);
    ok(evidence(`check tp '${file}' --sha256 '${digest}'`));
  }, TIMEOUT_MS);

  it('/devflow:code-review claims a review and saves a report, and /devflow:resolve finds it', () => {
    expect(ok(plan('list reviews open'))).toBe('COUNT=0 STAMPS=0 DIR=none');
    const review = valueOf('RUN_DIR', ok(plan("claim reviews 'feat-names'")));
    expect(review.startsWith(`${root}/.devflow/docs/reviews/feat-names/`)).toBe(true);
    expect(ok(plan(`locate ${head} 'a.txt:4' 'a.txt:9'`))).toMatch(/^a\.txt:4: ok\na\.txt:9: needs a check /);
    writeFileSync(`${review}/security.md.part`, '# Security Review Report\n\nNo finding.\n\n<!-- end of review report -->\n');
    expect(ok(plan(`collect '${review}' --head ${head} security=@written testing=no-such-copy`)))
      .toBe('security: saved\ntesting: no copy');
    expect(readFileSync(`${review}/security.md`, 'utf-8')).toContain('No finding.');

    writeFileSync(`${review}/review-summary.md`, '# Code Review Summary\n');
    const stamp = review.slice(review.lastIndexOf('/') + 1);
    const found = `COUNT=1 STAMPS=1 DIR=${review}`;
    expect(ok(plan('list reviews open'))).toBe(found);
    expect(ok(plan(`list reviews open --stamp '${stamp}'`))).toBe(found);
    writeFileSync(`${review}/resolution-summary.md`, '# Resolution\n');
    expect(ok(plan('list reviews resolved'))).toBe(found);
  }, TIMEOUT_MS);

  it.each([
    ['bug-analysis', 'feat-names', 'functional', '# Functional Bug Analysis', '<!-- end of bug analysis report -->'],
    ['research', 'names', 'research-summary', '# Research Summary', '<!-- end of research summary -->'],
  ])('/devflow:%s claims its folder and saves a report', (family, slug, name, start, end) => {
    const dir = valueOf('RUN_DIR', ok(plan(`claim ${family} '${slug}'`)));
    expect(dir.startsWith(`${root}/.devflow/docs/${family}/${slug}/`)).toBe(true);
    writeFileSync(`${dir}/${name}.md.part`, `${start}\n\nNo finding.\n\n${end}\n`);
    expect(ok(plan(`collect '${dir}' ${name}=@written`))).toBe(`${name}: saved`);
  }, TIMEOUT_MS);

  it('a command reads the knowledge base that the team commits', () => {
    const features = `${root}/.devflow/features`;
    mkdirSync(`${features}/names`, { recursive: true });
    writeFileSync(`${features}/index.md`, '- **names** — x\n');
    writeFileSync(`${features}/names/KNOWLEDGE.md`, '# Names\n\n## Rules\n\n- x\n');
    const installed = (file: string): string => installedPromptText(file, readFileSync(join(ROOT, file), 'utf-8'));
    const gates = [...installed('dist/commands/code-review.md').matchAll(/`(r='\{worktree\}';[^`]+&&)`/g)];
    expect(gates).toHaveLength(1);
    expect(bash(`${gates[0][1].replace('{worktree}', root)} echo READ`)).toMatchObject({ code: 0, out: 'READ' });
    const one = /`(r='\{worktree\}';[^`]+&&echo OK)`/.exec(installed('src/assets/skills/apply-feature-knowledge/SKILL.md'))?.[1] ?? '';
    expect(bash(one.replace('{worktree}', root).replaceAll('{slug}', 'names')).out).toBe('OK');
  }, TIMEOUT_MS);

  it('the hooks and the commands find one ledger from a linked worktree', () => {
    const tree = `${root.slice(0, root.lastIndexOf('/'))}/tree`;
    expect(bash(`git worktree add -q '${tree}' -b feat/tree`).code).toBe(0);
    expect(ok(rootsOf(tree))).toBe(`WORKTREE=${tree}\nLEDGER=${root}`);
    const hooks = 'H="$HOME/.devflow/scripts/hooks"; source "$H/resolve-project-root"';
    expect(bash(`${hooks}; df_resolve_roots '${tree}'; printf '%s %s' "$DF_ROOT" "$DF_LEDGER_ROOT"`).out).toBe(`${tree} ${root}`);
  }, TIMEOUT_MS);

  it.each(['true', 'false'])('the hooks read the switches of the machine and the repository (jq: %s)', jq => {
    const manifest = `${root}/manifest.json`;
    const memory = !WINDOWS;
    const read = (): string => bash([
      'H="$HOME/.devflow/scripts/hooks"; source "$H/json-parse"; [ "$_HAS_JQ" = true ] || exit 9', `_HAS_JQ=${jq}`,
      'log() { :; }; dbg() { :; }; source "$H/queue-append"', `queue_read_gates '${manifest}' '${root}'`, 'printf "%s %s" "$_QG_MEMORY" "$_QG_CURATION"',
    ].join('\n')).out;
    writeFileSync(manifest, '{"features":{"memory":true,"curation":false}}');
    expect(read()).toBe(`${memory} false`);
    writeFileSync(manifest, '{"features":{"memory":true,"curation":true}}');
    expect(read()).toBe(`${memory} true`);
    writeFileSync(`${root}/.devflow/config.json`, '{"features":{"curation":false}}');
    expect(read()).toBe(`${memory} false`);
    rmSync(`${root}/.devflow/config.json`);
  }, TIMEOUT_MS);

  it('a post goes through the scrubber with files from mktemp', () => {
    const line = 'RAW="$(mktemp)"; OUT="$(mktemp)"; printf "plain text\\n" > "$RAW"; node "$HOME/.devflow/scripts/redact-secrets.cjs" "$RAW" "$OUT" >/dev/null && cat "$OUT"; rm -- "$RAW" "$OUT"';
    expect(bash(line).out).toContain('plain text');
  }, TIMEOUT_MS);
});

describe('a path must stay in the checkout', () => {
  /** One folder for both tests: two claims in one second have no free name. */
  let runDir = '';
  beforeAll(() => { runDir = valueOf('RUN_DIR', ok(plan('claim'))); }, TIMEOUT_MS);

  const check = (target: string): Run => bash(plan(`check '${target}'`));

  it('refuses a path that leaves the folder, a wrong root and a name that is not plain', () => {
    const below = runDir.slice(root.length);
    for (const target of [
      `${root}/.devflow/../.devflow/docs/plan/${runDir.slice(-17)}/a-1.md`,
      `${runDir}/../a-1.md`, `${base.replaceAll('\\', '/')}${below}/a-1.md`, `${root}/sub${below}/a-1.md`,
      `.${below}/a-1.md`, `${runDir}/a-1.md/..`, `${runDir}//a-1.md`,
    ]) expect(check(target).code, target).toBe(2);
    expect(check(`${runDir}/a-1.md`).code).toBe(0);
  }, TIMEOUT_MS);

  it.runIf(WINDOWS)('gives one answer for each spelling on Windows, and none for another drive or a stream', () => {
    const good = `${runDir}/a-1.md`;
    expect(check(good.replaceAll('/', '\\')).out).toBe(`OK=${good}`);
    expect(check(good[0].toLowerCase() + good.slice(1)).out).toBe(`OK=${good}`);
    const share = `//localhost/${root.replace(':', '$')}/.devflow/docs/evidence-x.md`;
    expect(bash(evidence(`seed --evidence '${share}' --no-plan`)).out).toBe('');
    for (const target of [
      `${root[0] === 'C' ? 'D' : 'C'}${good.slice(1)}`, `${good.slice(0, 2)}${good.slice(3)}`, good.replace('/repo/', '/repo./'),
      good.replace('/repo/', '/repo /'), `${good}:x`, good.replace('/repo/', '/repo:x/'), good.replace('/repo/', '/repo/../repo/'),
      good.replaceAll('/', '\\').replace('\\repo\\', '\\repo\\..\\repo\\'),
    ]) expect(check(target).code, target).toBe(2);
    const network = `//localhost/${good.replace(':', '$')}`;
    // Bash makes the `\\` spelling itself: the start of bash from Node joins two backslashes in the command text.
    for (const target of [`'${network}'`, `"$(printf %s '${network}' | tr / '\\134')"`]) {
      expect(bash(plan(`check ${target}`)), target).toMatchObject({ code: 1, out: '', err: expect.stringMatching(/^plan-files: usage: node plan-files\.cjs/) });
    }
    // Another letter case names the same folder there. It is refused, because git prints the real one.
    expect(check(good.replace('/repo/', '/REPO/')).code).toBe(2);
  }, TIMEOUT_MS);

  it('refuses Windows network paths before it opens them', () => {
    const preload = join(base, 'no-network-path.cjs');
    writeFileSync(preload, String.raw`
Object.defineProperty(process, 'platform', { value: 'win32' });
const fs = require('node:fs');
for (const name of ['accessSync', 'existsSync', 'lstatSync', 'statSync', 'openSync', 'realpathSync', 'readdirSync', 'readFileSync', 'writeFileSync', 'mkdirSync']) {
  const guard = read => (file, ...args) => {
    if (typeof file === 'string' && /^[\\/]{2}/.test(file)) process.exit(42);
    return read(file, ...args);
  };
  const original = fs[name];
  fs[name] = guard(original);
  if (original.native) fs[name].native = guard(original.native);
}`);
    for (const [script, args, usage] of [
      ['plan-files', ['check'], 'usage: node plan-files.cjs'],
      ['verify-evidence', ['seed', '--no-plan', '--evidence'], 'Usage: node verify-evidence.cjs'],
      ['resolve-root', [], 'Usage: node resolve-root.cjs'],
      ['resolve-settings', [], 'Usage: node resolve-settings.cjs'],
    ] as const) {
      for (const prefix of ['//', '\\\\', '/\\', '\\/']) {
        const path = `${prefix}localhost/share/example.md`;
        const run = spawnSync(process.execPath, ['--require', preload, join(SCRIPTS, `${script}.cjs`), ...args, path], {
          cwd: root, env: sandboxEnv(home), encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL',
        });
        expect(run.status, `${script} ${path}: ${run.stderr}`).toBe(1);
        if (script === 'resolve-settings') expect(run.stdout).toContain('MEMORY=off CURATION=off KNOWLEDGE=off');
        else expect(run.stdout).toBe('');
        expect(run.stderr).toContain(usage);
      }
    }
  }, TIMEOUT_MS);
});
