#!/usr/bin/env node
/**
 * bench-hooks.ts — the time that the installed hooks add to a turn and to a session start.
 *
 * Usage: npm run build && npm run bench:hooks [-- --runs <n>]   (50 runs for each row)
 *
 * A local command: CI does not run it, and it is not a test file. Each archive state gets its
 * own scratch sandbox (scratch HOME, one fixed git repo, the built CLI) and fixed hook inputs.
 * The hooks are the ones the install wrote into the settings files, each started as
 * `sh -c <command>` with the JSON payload on stdin.
 *
 * Rows, with the archive off and on:
 *   - one full turn: every UserPromptSubmit, PreToolUse, PostToolUse and Stop hook, one after
 *     another. A state with no such hook says NO HOOK: nothing was timed.
 *   - the time the feature-knowledge rule adds to the devflow SessionStart hook: the same hook
 *     with and without `.devflow/features/index.md`, as the difference of each pair of runs.
 *
 * Each child runs in its own process group with a hard time limit, and the bench waits for the
 * whole group before the next run, so background work of one run does not slow the next one.
 * With the archive on, a fake `claude` is the only one on PATH, and a package that loads a
 * network module is not started. Exit 1 when a measured row is over its limit, or a child fails.
 */

import { spawn } from 'node:child_process'
import {
  chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import * as path from 'node:path'
import { performance } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { loadArchiveRuntime } from '../src/core/archive-bundle.js'
import { requireBuiltCli, ROOT } from '../tests/helpers.js'
import {
  createSandbox, hookPayload, installedHooks, removeSandbox, sandboxChildEnv, type InstalledHook, type Sandbox,
} from '../tests/install-snapshot-helpers.js'

const DEFAULT_RUNS = 50
const MAX_RUNS = 1_000
const TURN_LIMIT_MS = 104
const RULE_LIMIT_MS = 50

const HOOK_TIMEOUT_MS = 30_000
const CLI_TIMEOUT_MS = 120_000
/** The bound on every wait for background work: a child's process group, the archive store. */
const SETTLE_TIMEOUT_MS = 30_000
const POLL_MS = 20

const TURN_EVENTS: readonly string[] = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop']
const SESSION_ID = '00000000-0000-4000-8000-000000000001'
const RULE_OPENING = 'Feature knowledge (direct delegations only)'
const KNOWLEDGE_INDEX = '# Feature knowledge\n\n- **bench** — a fixed entry. Areas: src/\n'
const NETWORK_USE = /(?:\bfrom|\bimport\(?|\brequire\()\s*["'](?:node:)?(?:http|https|http2|net|tls|dns|dgram)(?:\/[a-z]+)?["']|(?<![\w.])fetch\(/

// ── Rows and checks (pure) ─────────────────────────────────────────────────────────────

export type Measurement =
  | { readonly kind: 'timed'; readonly hooks: number; readonly samples: readonly number[] }
  | { readonly kind: 'no-hook' }
  | { readonly kind: 'not-measured'; readonly reason: string }

export interface Row {
  readonly what: string
  readonly archive: 'on' | 'off'
  readonly limitMs: number
  readonly measurement: Measurement
  readonly notes: readonly string[]
}

export type Verdict = 'PASS' | 'FAIL' | 'NO HOOK' | 'NOT MEASURED'

export type Runs = { readonly ok: true; readonly runs: number } | { readonly ok: false; readonly error: string }

export function parseRuns(argv: readonly string[]): Runs {
  if (argv.length === 0) return { ok: true, runs: DEFAULT_RUNS }
  const [flag, value] = argv
  if (argv.length === 2 && flag === '--runs' && /^[1-9][0-9]{0,3}$/.test(value) && Number(value) <= MAX_RUNS) {
    return { ok: true, runs: Number(value) }
  }
  return { ok: false, error: `usage: npm run bench:hooks [-- --runs <1 to ${MAX_RUNS}>]` }
}

/** The nearest-rank percentile: the smallest sample that `share` percent of the samples do not exceed. */
export function percentile(samples: readonly number[], share: number): number {
  if (samples.length === 0) throw new Error('no samples: a percentile needs at least one')
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.max(1, Math.ceil((share / 100) * sorted.length)) - 1]
}

/** True when a script imports a Node network module or calls the global `fetch`. */
export function loadsNetworkModule(source: string): boolean {
  return NETWORK_USE.test(source)
}

export function judgeRow(row: Row): Verdict {
  if (row.measurement.kind === 'no-hook') return 'NO HOOK'
  if (row.measurement.kind === 'not-measured') return 'NOT MEASURED'
  return percentile(row.measurement.samples, 50) <= row.limitMs ? 'PASS' : 'FAIL'
}

export function formatRow(row: Row): string {
  const { measurement } = row
  const timed = measurement.kind === 'timed' ? measurement : undefined
  const hooks = measurement.kind === 'not-measured' ? '-' : timed?.hooks ?? 0
  const at = (share: number): string => (timed ? `${percentile(timed.samples, share).toFixed(1)} ms` : '-')
  const why = measurement.kind === 'no-hook'
    ? ' (no time measured)'
    : measurement.kind === 'not-measured' ? ` (${measurement.reason})` : ''
  return [
    `[archive ${row.archive}] ${row.what}`,
    `  hooks run: ${hooks} | p50: ${at(50)} | p95: ${at(95)} | limit: p50 <= ${row.limitMs} ms | result: ${judgeRow(row)}${why}`,
    ...row.notes.map(note => `  note: ${note}`),
  ].join('\n')
}

// ── Children ────────────────────────────────────────────────────────────────

interface ChildResult {
  readonly stdout: string
  /** From the spawn to the close of the child's output. */
  readonly ms: number
}

interface ChildOptions {
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly input?: string
  readonly timeoutMs: number
}

function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, signal)
    return true
  } catch {
    return false
  }
}

async function waitFor(done: () => boolean): Promise<boolean> {
  const deadline = performance.now() + SETTLE_TIMEOUT_MS
  while (!done()) {
    if (performance.now() > deadline) return false
    await sleep(POLL_MS)
  }
  return true
}

/** Run one child to a zero exit, then wait until its process group is empty. */
async function runChild(label: string, command: string, args: readonly string[], options: ChildOptions): Promise<ChildResult> {
  const started = performance.now()
  const child = spawn(command, args, { cwd: options.cwd, env: options.env, detached: true, stdio: 'pipe' })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { stdout += String(chunk) })
  child.stderr.on('data', chunk => { stderr += String(chunk) })
  // A hook that reads no stdin closes the pipe early; that is not an error of the run.
  child.stdin.on('error', () => {})
  child.stdin.end(options.input ?? '')

  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    if (child.pid !== undefined) signalGroup(child.pid, 'SIGKILL')
    child.stdout.destroy()
    child.stderr.destroy()
  }, options.timeoutMs)
  const status = await new Promise<number | null>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', resolve)
  }).finally(() => clearTimeout(timer))
  const ms = performance.now() - started

  if (timedOut) throw new Error(`${label} ran over ${options.timeoutMs} ms and was stopped`)
  if (status !== 0) throw new Error(`${label} exited ${status}:\n${stdout}${stderr}`)
  const pid = child.pid
  if (pid !== undefined && !(await waitFor(() => !signalGroup(pid, 0)))) {
    signalGroup(pid, 'SIGKILL')
    throw new Error(`${label} left a process that ran over ${SETTLE_TIMEOUT_MS} ms; it was stopped`)
  }
  return { stdout, ms }
}

// ── The sandbox of one archive state ────────────────────────────────────────

interface Bench {
  readonly sb: Sandbox
  readonly env: NodeJS.ProcessEnv
  /** The real path of the test repo, as Claude Code passes it to a hook. */
  readonly repo: string
  readonly transcript: string
}

/** A `claude` that answers what the archive setup asks and records every other call. It starts nothing. */
function writeFakeClaude(sb: Sandbox): void {
  const file = path.join(sb.bin, 'claude')
  writeFileSync(file, `#!/bin/sh
case "$*" in
  '--version') printf '%s\\n' '2.1.286 (Claude Code)' ;;
  'mcp get archive') printf '%s\\n' 'No MCP server found'; exit 1 ;;
  'mcp add --scope local archive -- '*) exit 0 ;;
  *) printf 'call\\n' >> '${path.join(sb.root, 'claude-other.calls')}'; exit 97 ;;
esac
`)
  chmodSync(file, 0o755)
}

/** Where Claude Code keeps the transcript of the bench session. */
function transcriptPath(sb: Sandbox, repo: string): string {
  return path.join(sb.home, '.claude', 'projects', repo.replace(/[^A-Za-z0-9]/g, '-'), `${SESSION_ID}.jsonl`)
}

function writeTranscript(bench: Bench): void {
  mkdirSync(path.dirname(bench.transcript), { recursive: true, mode: 0o700 })
  writeFileSync(bench.transcript, `${JSON.stringify({
    type: 'user', uuid: SESSION_ID, parentUuid: null, isSidechain: false, sessionId: SESSION_ID, cwd: bench.repo, version: '2.1.286',
    // The time of the run: the store keeps no session from before the consent.
    timestamp: new Date().toISOString(), message: { role: 'user', content: 'Fixed text of a bench session' },
  })}\n`, { mode: 0o600 })
}

/** The children see the sandbox's node, `claude`, `gh` and `which` and the system tools only. */
function prepare(sb: Sandbox): Bench {
  writeFakeClaude(sb)
  symlinkSync(process.execPath, path.join(sb.bin, 'node'))
  const env = sandboxChildEnv(sb, { PATH: [sb.bin, '/usr/bin', '/bin'].join(path.delimiter), TMPDIR: sb.tmp })
  const repo = realpathSync(sb.repo)
  return { sb, env, repo, transcript: transcriptPath(sb, repo) }
}

async function devflow(bench: Bench, ...args: string[]): Promise<string> {
  const run = await runChild(`devflow ${args.join(' ')}`, process.execPath, [requireBuiltCli(), ...args], {
    cwd: bench.repo, env: bench.env, timeoutMs: CLI_TIMEOUT_MS,
  })
  return run.stdout
}

/** Every command hook of the user and project settings files. */
function allHooks(bench: Bench): InstalledHook[] {
  return [
    path.join(bench.sb.home, '.claude', 'settings.json'),
    path.join(bench.repo, '.claude', 'settings.json'),
    path.join(bench.repo, '.claude', 'settings.local.json'),
  ].filter(file => existsSync(file)).flatMap(file => installedHooks(readFileSync(file, 'utf-8')))
}

function runHook(bench: Bench, hook: InstalledHook): Promise<ChildResult> {
  const payload = hook.event === 'PreToolUse'
    ? { ...hookPayload('PostToolUse', hook.matcher, bench.repo, bench.sb), hook_event_name: 'PreToolUse' }
    : hookPayload(hook.event, hook.matcher, bench.repo, bench.sb)
  return runChild(`the ${hook.event} hook ${hook.name}`, 'sh', ['-c', hook.command], {
    cwd: bench.repo,
    env: { ...bench.env, CLAUDE_PROJECT_DIR: bench.repo },
    input: JSON.stringify({ ...payload, session_id: SESSION_ID, transcript_path: bench.transcript }),
    timeoutMs: HOOK_TIMEOUT_MS,
  })
}

// ── Measurements ────────────────────────────────────────────────────────────

interface Measured {
  readonly measurement: Measurement
  readonly notes: string[]
}

async function measureTurn(bench: Bench, runs: number): Promise<Measured> {
  const hooks = allHooks(bench).filter(hook => TURN_EVENTS.includes(hook.event))
  if (hooks.length === 0) return { measurement: { kind: 'no-hook' }, notes: ['the install writes no hook on these events'] }
  const turn = async (): Promise<number> => {
    let ms = 0
    for (const hook of hooks) ms += (await runHook(bench, hook)).ms
    return ms
  }
  await turn()
  const samples: number[] = []
  for (let i = 0; i < runs; i++) samples.push(await turn())
  return {
    measurement: { kind: 'timed', hooks: hooks.length, samples },
    notes: [`events with a hook: ${[...new Set(hooks.map(hook => hook.event))].join(', ')}`],
  }
}

async function measureRule(bench: Bench, runs: number): Promise<Measured> {
  const hook = allHooks(bench).find(h => h.event === 'SessionStart' && h.name === 'session-start-context')
  if (!hook) return { measurement: { kind: 'no-hook' }, notes: [] }
  const index = path.join(bench.repo, '.devflow', 'features', 'index.md')
  mkdirSync(path.dirname(index), { recursive: true })
  const start = async (withRule: boolean): Promise<number> => {
    if (withRule) writeFileSync(index, KNOWLEDGE_INDEX)
    else rmSync(index, { force: true })
    const run = await runHook(bench, hook)
    if (run.stdout.includes(RULE_OPENING) !== withRule) {
      throw new Error(`the SessionStart hook ${withRule ? 'did not add' : 'added'} the feature-knowledge rule`)
    }
    return run.ms
  }
  await start(true)
  await start(false)
  const withRule: number[] = []
  const without: number[] = []
  for (let i = 0; i < runs; i++) {
    // The order turns round on each pair, so a slow drift of the machine does not count for one side.
    for (const rule of i % 2 === 0 ? [true, false] : [false, true]) (rule ? withRule : without).push(await start(rule))
  }
  return {
    measurement: { kind: 'timed', hooks: 1, samples: withRule.map((ms, i) => ms - without[i]) },
    notes: [`the whole hook, p50: ${percentile(withRule, 50).toFixed(1)} ms with the rule, ${percentile(without, 50).toFixed(1)} ms without it`],
  }
}

// ── The archive ─────────────────────────────────────────────────────────────

/** Why the hooks of the archive package can not be run here, or undefined. */
function archiveUnavailable(): string | undefined {
  const dist = path.join(ROOT, 'node_modules', '@dean0x', 'archive', 'dist')
  if (!existsSync(path.join(dist, 'bin.js'))) return 'the archive package is not installed'
  const runtime = loadArchiveRuntime()
  if (!runtime.ok || !runtime.value.checkArchivePlatform().ok) return 'the archive does not run on this platform'
  const network = readdirSync(dist).find(file => file.endsWith('.js') && loadsNetworkModule(readFileSync(path.join(dist, file), 'utf-8')))
  return network === undefined ? undefined : `the archive package loads a network module in ${network}`
}

function filesUnder(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: 'utf-8' }) : []
}

/** The store of the test repo, inside its git folder. */
const storeOf = (bench: Bench): string => path.join(bench.repo, '.git', 'archive-store')

/** Turn the archive on for the test repo and open the bench session, as Claude Code does at a start. */
async function enableArchive(bench: Bench): Promise<void> {
  const answer = await devflow(bench, 'archive', '--enable', '--project')
  if (!answer.split('\n').some(line => line === 'initialized' || line === 'already initialized')) {
    throw new Error(`devflow archive --enable --project did not set up the project:\n${answer}`)
  }
  writeTranscript(bench)
  // The package stores a session only when it saw the start of that session.
  for (const hook of allHooks(bench).filter(h => h.event === 'SessionStart')) await runHook(bench, hook)
}

/** The capture worker of the package leaves its process group, so the store itself shows its work. */
const sessionStored = (bench: Bench): Promise<boolean> =>
  waitFor(() => filesUnder(storeOf(bench)).some(file => file.endsWith(`${SESSION_ID}.jsonl`)))

/** Wait for the workers of the package to end, so that the sandbox can be removed. */
const workersEnded = (bench: Bench): Promise<boolean> =>
  waitFor(() => !filesUnder(storeOf(bench)).some(file => file.endsWith('.pid')))

// ── The run ─────────────────────────────────────────────────────────────────

async function benchState(archive: 'on' | 'off', runs: number): Promise<Row[]> {
  const turn = { what: `one full turn: the ${TURN_EVENTS.join(', ')} hooks, one after another`, archive, limitMs: TURN_LIMIT_MS }
  const rule = { what: 'session start: the time the feature-knowledge rule adds to the devflow SessionStart hook', archive, limitMs: RULE_LIMIT_MS }
  const reason = archive === 'on' ? archiveUnavailable() : undefined
  if (reason !== undefined) {
    return [turn, rule].map(row => ({ ...row, measurement: { kind: 'not-measured', reason }, notes: [] }))
  }

  const sb = createSandbox()
  let bench: Bench | undefined
  try {
    bench = prepare(sb)
    await devflow(bench, 'init', '--recommended', '--no-archive', '--security', 'user')
    if (archive === 'on') await enableArchive(bench)

    let turned = await measureTurn(bench, runs)
    const session = await measureRule(bench, runs)
    if (archive === 'on') {
      if (turned.measurement.kind === 'timed' && !(await sessionStored(bench))) {
        const reason = 'the bench session never reached the store, so the hooks did no archive work'
        turned = { ...turned, measurement: { kind: 'not-measured', reason } }
      }
      const calls = path.join(sb.root, 'claude-other.calls')
      const refused = existsSync(calls) ? readFileSync(calls, 'utf-8').split('\n').filter(Boolean).length : 0
      turned.notes.push(`the real hooks of the archive package ran; the fake claude refused ${refused} other call(s), and no real claude is on PATH`)
      session.notes.push('the SessionStart hook of the archive package is not part of this row')
    }
    return [{ ...turn, ...turned }, { ...rule, ...session }]
  } finally {
    if (archive === 'on' && bench !== undefined) await workersEnded(bench)
    removeSandbox(sb)
  }
}

async function main(argv: readonly string[]): Promise<number> {
  const parsed = parseRuns(argv)
  if (!parsed.ok) {
    console.error(parsed.error)
    return 1
  }
  console.log(`devflow hook bench: ${parsed.runs} run(s) for each row, node ${process.version}, ${process.platform} ${process.arch}`)
  const rows: Row[] = []
  for (const archive of ['off', 'on'] as const) {
    for (const row of await benchState(archive, parsed.runs)) {
      console.log(`\n${formatRow(row)}`)
      rows.push(row)
    }
  }
  const count = (verdict: Verdict): number => rows.filter(row => judgeRow(row) === verdict).length
  console.log(`\nrows: ${count('PASS')} passed, ${count('FAIL')} failed, ${count('NO HOOK')} with no hook, ${count('NOT MEASURED')} not measured`)
  return count('FAIL') === 0 ? 0 : 1
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    code => { process.exitCode = code },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    },
  )
}
