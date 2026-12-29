/**
 * The green readiness scenario both merge-readiness suites start from: every read
 * passes, so each test spoils exactly one thing.
 */

import { createRequire } from 'module'

import { SHIM_HEAD, type ShimScenario } from './pr-shim.js'
import { PR_EVIDENCE_SCRIPT } from './seam.js'

interface RecordApi {
  exception(line: string): { ok: boolean; value?: unknown }
  render(plan: { tps: readonly unknown[] }, ev: object, mode: string): { ok: boolean; value: { text: string } }
}

const PE = createRequire(import.meta.url)(PR_EVIDENCE_SCRIPT) as RecordApi

/** An evidence comment by the viewer carrying a `test-plan` exception: it makes the plan's absence deliberate. */
function exceptionRecord(): string {
  const exc = PE.exception('- `test-plan` self-attested by @octocat at 2026-09-25T10:00:00Z: no plan for a docs-only change')
  if (!exc.ok) throw new Error('the exception fixture no longer parses')
  const rendered = PE.render({ tps: [] }, { head: SHIM_HEAD, key: '0123456789ab', htmlUrl: '', records: [], exceptions: [exc.value] }, 'full')
  if (!rendered.ok) throw new Error('the record fixture no longer renders')
  return rendered.value.text
}

const RECORD_COMMENT = { author: { login: 'devflow-bot' }, authorAssociation: 'OWNER', body: exceptionRecord(), viewerDidAuthor: true }
export const PASSING = [{ name: 'unit', state: 'SUCCESS', bucket: 'pass', workflow: 'CI' }, { name: 'lint', state: 'SUCCESS', bucket: 'pass', workflow: 'CI' }]
export const RESOLVED = { totalCount: 2, nodes: [{ isResolved: true }, { isResolved: true }] }

/** Everything green, so each scenario spoils exactly one thing. */
export function green(over: ShimScenario = {}): ShimScenario {
  return { reviewDecision: 'APPROVED', checks: PASSING, threads: RESOLVED, comments: [RECORD_COMMENT], ...over }
}
