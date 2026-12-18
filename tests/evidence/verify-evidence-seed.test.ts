import { afterEach, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { realGit, scopedEnv, type ExecFn } from '../evidence-policy/scripted-shim.js'
import { VERIFY_EVIDENCE_SCRIPT } from './seam.js'

type Outcome = { code: number; stdout: string }
const VE = createRequire(import.meta.url)(VERIFY_EVIDENCE_SCRIPT) as {
  main(argv: readonly string[], deps: { cwd: string; exec: ExecFn; stderr: () => void; now?: () => number }): Outcome
  settleOutcome(outcome: Outcome): Outcome
}
const HEAD = 'a'.repeat(40)
const TP = '- [ ] TP-1 (AC-1) Reject a short name — method:local'
const SECOND = '- [ ] TP-2 (AC-2) Accept a plain name — method:manual'
const CLAIMS = `## Claims\r\n- TP-1 PASS sha:${HEAD} by:test exit:0\r\n\r\n`
const EXCEPTIONS = '## Evidence Exceptions\r\n- `ticket-link` self-attested by @octocat at 2026-09-25T10:00:00Z: no issue for this change\r\n'
const docs = '.devflow/docs'
const dirs: string[] = []
const digest = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

function fixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'verify-seed-')))
  dirs.push(base)
  const home = join(base, 'home')
  const root = join(base, 'repo')
  const dir = join(root, docs)
  mkdirSync(home)
  mkdirSync(dir, { recursive: true })
  realGit(root, home, ['init', '-q'])
  return { home, root, dir, evidence: join(dir, 'evidence-feat.md'), plan: join(root, 'plan.md') }
}

afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true })
})

function cli({ root, home }: ReturnType<typeof fixture>, ...args: string[]) {
  const r = spawnSync(process.execPath, [VERIFY_EVIDENCE_SCRIPT, ...args], {
    cwd: root, env: scopedEnv(home), encoding: 'utf8', timeout: 20_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  expect(r.error).toBeUndefined()
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}

const seeded = (count: number, hash: string) => ({ code: 0, stdout: `SEEDED tp:${count} sha256:${hash}\n`, stderr: '' })

it('copies a numbered final section after a fenced decoy and publishes a private new file', () => {
  const f = fixture()
  const section = `## Test Plan\r\n${TP}\r\n${SECOND}\r\n`
  writeFileSync(f.plan, `# Plan\n   ~~~\n## Test Plan\nNot a plan\n   ~~~\n## 2. Test Plan\r\n${TP}\r\n${SECOND}`)
  expect(cli(f, 'seed', '--evidence', f.evidence, '--plan', f.plan)).toEqual(seeded(2, digest(section)))
  expect(readFileSync(f.evidence, 'utf8')).toBe(section + '## Claims\n')
  expect(statSync(f.evidence).mode & 0o777).toBe(0o600)
  expect(readdirSync(f.dir)).toEqual([basename(f.evidence)])
})

it('replaces the plan and exceptions but keeps the claims and existing mode exact', () => {
  const f = fixture()
  const exceptions = join(f.root, 'exceptions.md')
  writeFileSync(exceptions, EXCEPTIONS)
  writeFileSync(f.evidence, `## Test Plan\n${TP}\n${CLAIMS}`, { mode: 0o640 })
  writeFileSync(f.plan, `${SECOND}\n\n`)
  const section = `## Test Plan\n${SECOND}\n\n`
  expect(cli(f, 'seed', '--tp-file', f.plan, '--exceptions', exceptions, '--evidence', f.evidence)).toEqual(seeded(1, digest(section)))
  expect(readFileSync(f.evidence, 'utf8')).toBe(section + EXCEPTIONS + CLAIMS)
  expect(statSync(f.evidence).mode & 0o777).toBe(0o640)
  expect(cli(f, 'seed', '--no-plan', '--evidence', f.evidence)).toEqual(seeded(0, 'none'))
  expect(readFileSync(f.evidence, 'utf8')).toBe(CLAIMS)
})

it.each(['plan', 'tp-file'])('keeps claimed expected exits and hashes the stored bytes on a repeated --%s', kind => {
  const f = fixture()
  const old = `${TP} [expect-exit: 3]`
  const next = TP.replace('short', 'blank')
  const second = SECOND.replace('manual', 'local')
  const claims = CLAIMS.replace(' PASS', ' expect-exit:3 FAIL') + `- TP-2 PASS sha:${HEAD} by:test exit:0\n`
  writeFileSync(f.evidence, `## Test Plan\n${old}\n${second}\n${claims}`)
  writeFileSync(f.plan, `## Test Plan\r\n${next}\r\n${second} [expect-exit: 1]\r\n`)
  const expected = `## Test Plan\r\n${next} [expect-exit: 3]\r\n${second}\r\n`
  expect(cli(f, 'seed', '--evidence', f.evidence, `--${kind}`, f.plan)).toEqual(seeded(2, digest(expected)))
  expect(readFileSync(f.evidence, 'utf8')).toBe(expected + claims)
})

it('leaves the evidence intact when a new method cannot keep a claimed expected exit', () => {
  const f = fixture()
  const old = `## Test Plan\n${TP} [expect-exit: 3]\n${CLAIMS.replace(' PASS', ' expect-exit:3 FAIL')}`
  writeFileSync(f.evidence, old)
  writeFileSync(f.plan, `## Test Plan\n${TP.replace('local', 'manual')}\n`)
  expect(cli(f, 'seed', '--evidence', f.evidence, '--plan', f.plan)).toMatchObject({ code: 2, stdout: '' })
  expect(readFileSync(f.evidence, 'utf8')).toBe(old)
})

it.each([
  ['an unknown heading', Buffer.from(`## Notes\nKeep this note\n${CLAIMS}`)],
  ['a repeated heading', Buffer.from(CLAIMS + CLAIMS)],
  ['invalid UTF-8', Buffer.concat([Buffer.from(CLAIMS), Buffer.from([0xff])])],
  ['a malformed non-empty Test Plan with a claim', Buffer.from(`## Test Plan\nNot a TP line\n${CLAIMS}`)],
])('refuses existing evidence with %s and leaves every byte intact', (_label, old) => {
  const f = fixture()
  writeFileSync(f.evidence, old)
  writeFileSync(f.plan, `## Test Plan\n${TP}\n`)
  expect(cli(f, 'seed', '--evidence', f.evidence, '--plan', f.plan)).toMatchObject({ code: 2, stdout: '' })
  expect(readFileSync(f.evidence)).toEqual(old)
  expect(readdirSync(f.dir)).toEqual([basename(f.evidence)])
})

it.each([
  ['missing', `## Overview\n${TP}\n`],
  ['twice', `## Test Plan\n${TP}\n## 2. Test Plan\n${SECOND}\n`],
  ['only fenced', `  \`\`\`md\n## Test Plan\n${TP}\n  \`\`\`\n`],
  ['bad grammar', `## Test Plan\nNo TP line\n`],
  ['empty', '## Test Plan\n\n## Next\n'],
  ['unbalanced', `## Test Plan\n${TP}\n## Next\n~~~\n`],
])('refuses a %s section with exit 5 and preserves the file', (_label, text) => {
  const f = fixture()
  writeFileSync(f.plan, text)
  writeFileSync(f.evidence, CLAIMS)
  expect(cli(f, 'seed', '--evidence', f.evidence, '--plan', f.plan)).toMatchObject({ code: 5, stdout: '' })
  expect(readFileSync(f.evidence, 'utf8')).toBe(CLAIMS)
})

it('refuses a tracked destination even when the plan cannot parse', () => {
  const f = fixture()
  writeFileSync(f.evidence, CLAIMS)
  realGit(f.root, f.home, ['add', '-f', f.evidence])
  writeFileSync(f.plan, 'Not a plan\n')
  expect(cli(f, 'seed', '--evidence', f.evidence, '--plan', f.plan)).toMatchObject({ code: 2, stdout: '' })
  expect(readFileSync(f.evidence, 'utf8')).toBe(CLAIMS)
})

it('refuses evidence tracked at the worktree root even if docs is a separate repository', () => {
  const f = fixture()
  writeFileSync(f.evidence, `## Test Plan\n${TP}\n${CLAIMS}`)
  realGit(f.root, f.home, ['add', '-f', f.evidence])
  realGit(f.dir, f.home, ['init', '-q'])
  expect(cli(f, 'seed', '--evidence', f.evidence, '--no-plan')).toMatchObject({ code: 2, stdout: '' })
  expect(readFileSync(f.evidence, 'utf8')).toBe(`## Test Plan\n${TP}\n${CLAIMS}`)
})

function stageCaseVariant(f: ReturnType<typeof fixture>, text: string, skip: (note: string) => void) {
  const indexed = join(f.dir, 'EVIDENCE-feat.md')
  writeFileSync(indexed, text)
  if (!existsSync(f.evidence)) skip('the file system is case-sensitive')
  realGit(f.root, f.home, ['add', '-f', indexed])
  // Keep the index spelling distinct from both the supplied name and realpath.
  renameSync(indexed, join(f.dir, 'rename.md'))
  renameSync(join(f.dir, 'rename.md'), f.evidence)
}

it('refuses a case variant tracked at the root even when docs is a separate repository', ({ skip }) => {
  const f = fixture()
  stageCaseVariant(f, CLAIMS, skip)
  realGit(f.dir, f.home, ['init', '-q'])
  expect(cli(f, 'seed', '--evidence', f.evidence, '--no-plan')).toMatchObject({ code: 2, stdout: '' })
  expect(readFileSync(f.evidence, 'utf8')).toBe(CLAIMS)
  expect(readdirSync(f.dir).sort()).toEqual(['.git', basename(f.evidence)])
})

it.for(['section check', 'digest check', 'digest claim'] as const)('refuses a tracked case variant in a %s', (op, { skip }) => {
  const f = fixture()
  const section = `## Test Plan\n${TP}\n`
  stageCaseVariant(f, section, skip)
  const hash = digest(section)
  const args = {
    'section check': ['check', 'tp', f.evidence, '--section'],
    'digest check': ['check', 'tp', f.evidence, '--sha256', hash],
    'digest claim': ['claim', '--evidence', f.evidence, '--head', HEAD, '--tp-sha256', hash, 'TP-1=PASS:0'],
  }
  expect(cli(f, ...args[op]).code).toBe(2)
  expect(readFileSync(f.evidence, 'utf8')).toBe(section)
})

it('bounds the Git toplevel call by the remaining seed time', () => {
  const f = fixture()
  vi.stubEnv('GIT_DIR', join(f.root, 'elsewhere'))
  vi.stubEnv('GIT_INDEX_FILE', join(f.root, 'other-index'))
  vi.stubEnv('GIT_TERMINAL_PROMPT', '1')
  const exec = vi.fn<ExecFn>((_file, args) => ({ status: 0, stdout: args.includes('--show-toplevel') ? f.root + '\n' : '' }))
  const now = vi.fn(() => 89_000).mockReturnValueOnce(0)
  expect(VE.main(['node', 'verify', 'seed', '--evidence', f.evidence, '--no-plan'], {
    cwd: f.home, exec, now, stderr: () => {},
  })).toEqual({ code: 0, stdout: 'SEEDED tp:0 sha256:none\n' })
  const [file, args, opts] = exec.mock.calls[0] ?? []
  expect(file).toBe('git')
  expect(args).toEqual(['-c', 'core.fsmonitor=false', 'rev-parse', '--show-toplevel'])
  expect(opts?.cwd).toBe(f.root)
  expect(opts?.timeout).toBe(1_000)
  expect(opts?.maxBuffer).toBe(4_096)
  expect(opts?.stdio).toEqual(['ignore', 'pipe', 'pipe'])
  expect(opts?.shell).toBe(false)
  const env = opts?.env
  if (typeof env !== 'object' || env === null) throw new Error('Missing Git environment')
  expect('GIT_TERMINAL_PROMPT' in env && env.GIT_TERMINAL_PROMPT === '0').toBe(true)
  expect('GIT_DIR' in env).toBe(false)
  expect('GIT_INDEX_FILE' in env).toBe(false)
})

it('refuses seed without an exec when the deadline has passed', () => {
  const f = fixture()
  const exec = vi.fn<ExecFn>(() => ({ status: 0, stdout: f.root + '\n' }))
  const now = vi.fn(() => 90_001).mockReturnValueOnce(0)
  expect(VE.main(['node', 'verify', 'seed', '--evidence', f.evidence, '--no-plan'], {
    cwd: f.root, exec, now, stderr: () => {},
  })).toEqual({ code: 2, stdout: '' })
  expect(exec.mock.calls.length).toBe(0)
  expect(readdirSync(f.dir)).toEqual([])
})

it('permits fallback for a tracked plan or a link to it, not for a tracked TP file', () => {
  const f = fixture()
  const linked = join(f.root, 'linked.md')
  writeFileSync(f.plan, `## Test Plan\n${TP}\n`)
  realGit(f.root, f.home, ['add', f.plan])
  symlinkSync(f.plan, linked)
  for (const plan of [f.plan, linked]) {
    expect(cli(f, 'seed', '--evidence', f.evidence, '--plan', plan)).toMatchObject({ code: 5, stdout: '' })
  }
  expect(cli(f, 'seed', '--evidence', f.evidence, '--tp-file', f.plan)).toMatchObject({ code: 2, stdout: '' })
  expect(readdirSync(f.dir)).toEqual([])
})

it('permits fallback when git cannot resolve the plan tracking state', () => {
  const f = fixture()
  writeFileSync(f.plan, `## Test Plan\n${TP}\n`)
  const exec: ExecFn = (file, args, opts) => args.includes('ls-files') && args.at(-1) === `:(icase,literal)${f.plan}`
    ? { status: 128, stdout: '', stderr: 'git query failed' }
    : spawnSync(file, args, { cwd: f.root, ...opts, env: scopedEnv(f.home) })
  expect(VE.main(['node', 'verify', 'seed', '--evidence', f.evidence, '--plan', f.plan], {
    cwd: f.root, exec, stderr: () => {},
  })).toEqual({ code: 5, stdout: '' })
  expect(readdirSync(f.dir)).toEqual([])
})

it('refuses a linked folder, a nested non-root, a bad name and a linked target', () => {
  const f = fixture()
  const nested = join(f.root, 'nested')
  mkdirSync(join(nested, docs), { recursive: true })
  const linkTarget = join(f.dir, 'evidence-link.md')
  symlinkSync(f.plan, linkTarget)
  for (const file of [linkTarget, join(nested, docs, 'evidence-nested.md'), join(f.dir, 'other.md')]) {
    expect(cli(f, 'seed', '--evidence', file, '--no-plan'), file).toMatchObject({ code: 2, stdout: '' })
  }
  expect(readdirSync(f.dir)).toEqual(['evidence-link.md'])
  expect(readdirSync(join(nested, docs))).toEqual([])
  rmSync(f.dir, { recursive: true })
  symlinkSync(join(nested, docs), f.dir)
  expect(cli(f, 'seed', '--evidence', f.evidence, '--no-plan')).toMatchObject({ code: 2, stdout: '' })
  expect(readdirSync(join(nested, docs))).toEqual([])
})

it.each([false, true])('leaves a pre-existing sibling intact (destination exists: %s)', existing => {
  const f = fixture()
  const sibling = join(f.dir, `.${basename(f.evidence)}.claim-${process.pid}`)
  writeFileSync(sibling, 'Keep this file')
  if (existing) writeFileSync(f.evidence, CLAIMS)
  const exec: ExecFn = (file, args, opts) => spawnSync(file, args, { cwd: f.root, ...opts, env: scopedEnv(f.home) })
  expect(VE.main(['node', 'verify', 'seed', '--evidence', f.evidence, '--no-plan'], {
    cwd: f.root, exec, stderr: () => {},
  })).toEqual({ code: 3, stdout: '' })
  expect(readFileSync(sibling, 'utf8')).toBe('Keep this file')
  expect(readdirSync(f.dir).sort()).toEqual(existing ? [basename(sibling), basename(f.evidence)] : [basename(sibling)])
  expect(existing ? readFileSync(f.evidence, 'utf8') : null).toBe(existing ? CLAIMS : null)
})

it.each(['SEEDED tp:0 sha256:none\n', `SEEDED tp:200 sha256:${'a'.repeat(64)}\n`])('admits a valid seed line only on success', stdout => {
  expect(VE.settleOutcome({ code: 0, stdout })).toEqual({ code: 0, stdout })
})

it.each([
  [1, 'SEEDED tp:0 sha256:none\n'],
  [2, 'SEEDED tp:0 sha256:none\n'],
  [5, `SEEDED tp:1 sha256:${HEAD.padEnd(64, '0')}\n`],
  [0, 'SEEDED tp:1 sha256:none\n'],
  [0, 'SEEDED tp:201 sha256:none\n'],
  [0, 'SEEDED tp:0 sha256:none\nextra\n'],
])('rejects a seed line outside the output contract at exit %s', (code, stdout) => {
  expect(VE.settleOutcome({ code, stdout })).toEqual({ code: 4, stdout: '' })
})

it('checks the digest at an untracked file directly but refuses a link to it', () => {
  const f = fixture()
  const section = `## Test Plan\n${TP}\n`
  const link = join(f.dir, 'evidence-link.md')
  writeFileSync(f.evidence, section)
  symlinkSync(f.evidence, link)
  const flags = ['--sha256', digest(section)]
  expect(cli(f, 'check', 'tp', f.evidence, ...flags)).toEqual({ code: 0, stdout: '', stderr: '' })
  expect(cli(f, 'check', 'tp', link, ...flags)).toEqual({ code: 2, stdout: '', stderr: 'verify-evidence: file unusable\n' })
})

it('binds checks and claims to the exact stored plan bytes and listed TP ids', () => {
  const f = fixture()
  const section = `## Test Plan\n${TP}\n${SECOND}\n`
  const hash = digest(section)
  writeFileSync(f.plan, section + '## Next\nNot a TP line\n')
  expect(cli(f, 'seed', '--evidence', f.evidence, '--plan', f.plan)).toEqual(seeded(2, hash))
  const check = ['check', 'tp', f.evidence, '--sha256', hash]
  const claim = ['claim', '--evidence', f.evidence, '--head', HEAD, '--tp-sha256', hash]
  expect(cli(f, ...check, '--ids', 'TP-1,TP-2')).toEqual({ code: 0, stdout: '', stderr: '' })
  expect(cli(f, ...check, '--ids', 'TP-3')).toMatchObject({ code: 5, stdout: '' })
  expect(cli(f, ...check, '--ids', 'TP-1,TP-1')).toMatchObject({ code: 1, stdout: '' })
  expect(cli(f, ...claim, 'TP-3=PASS:0')).toMatchObject({ code: 2 })
  expect(readFileSync(f.evidence, 'utf8')).toBe(section + '## Claims\n')
  expect(cli(f, ...claim, 'TP-1=PASS:0')).toMatchObject({ code: 0, stdout: 'CLAIM appended:1 PASS:1 FAIL:0 SKIP:0 skipped:0\n' })
  expect(cli(f, ...check)).toEqual({ code: 0, stdout: '', stderr: '' })
  const changed = readFileSync(f.evidence, 'utf8').replace(`${SECOND}\n`, `${SECOND}\n\n`)
  writeFileSync(f.evidence, changed)
  expect(cli(f, ...check)).toMatchObject({ code: 5, stdout: '' })
  expect(cli(f, ...claim, 'TP-2=PASS')).toMatchObject({ code: 2 })
  expect(readFileSync(f.evidence, 'utf8')).toBe(changed)
})
