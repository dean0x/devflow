import { afterEach, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { realGit, scopedEnv, type ExecFn } from '../evidence-policy/scripted-shim.js'
import { VERIFY_EVIDENCE_SCRIPT } from './seam.js'

type Outcome = { code: number; stdout: string }
const VE = createRequire(import.meta.url)(VERIFY_EVIDENCE_SCRIPT) as {
  main(argv: readonly string[], deps: { cwd: string; exec: ExecFn; stderr: () => void }): Outcome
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
  const exec: ExecFn = (file, args, opts) => args.includes('ls-files') && args.at(-1) === basename(f.plan)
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
