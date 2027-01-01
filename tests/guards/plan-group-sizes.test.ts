/**
 * Size ceilings of the Plan path group (#714): the Design and Architect agent bodies (#733) in
 * both curation builds, the mode skill that each preloads, and the Explore and Plan agent bodies. A spawn reads
 * these bytes again in every turn, so each ceiling holds the size that the lean cut reached. The /plan
 * command builds keep their ceilings in command-size.test.ts. Each row is registered in
 * `tests/fixtures/numeric-floors.json`; lowered, never raised. The exceptions are #752, which restored
 * the Architect plan-writing section and the design-review Suggest lines after wording cuts in the same
 * files, #764, which raised the Plan agent ceiling for parity with the built-in Plan agent, by
 * maintainer decision, and #774, which raised the Design ceilings for the report-path check and write
 * text after cuts in the same files, and #922, which explains how to report open questions.
 * #1002 raises the Plan ceiling from 3,924 to 5,256 bytes to name places for new files and keep checks over new folders.
 * Each raise states its bytes in its row.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import * as path from 'path'
import { ROOT, resolveAgentSource, resolveCurationOffSource } from '../helpers.js'

/** The Design agent body of the curation-on build, dist/agents/design.md, in bytes. */
const DESIGN_BODY_MAX_BYTES = 3_618
/** The Design agent body of the curation-off build, dist/curation-off/agents/design.md, in bytes. */
const DESIGN_BODY_CURATION_OFF_MAX_BYTES = 3_052
/** The Architect agent body of the curation-on build, dist/agents/architect.md, in bytes. */
const ARCHITECT_BODY_MAX_BYTES = 3_847
/** The Architect agent body of the curation-off build, dist/curation-off/agents/architect.md, in bytes. */
const ARCHITECT_BODY_CURATION_OFF_MAX_BYTES = 3_281
/** The Explore agent body (hand-authored, one build), in bytes. */
const EXPLORE_BODY_MAX_BYTES = 2_768
/** The Plan agent body (hand-authored, one build), in bytes. */
const PLAN_BODY_MAX_BYTES = 5_256

/** [skill, ceiling of its SKILL.md in bytes]. Each row's text is the pattern its numeric-floors.json entry pins. */
const SKILL_MAX_BYTES: ReadonlyArray<readonly [string, number]> = [
  ['gap-analysis', 5_545],
  ['design-review', 5_193],
]

/** Named collector: the file is over its ceiling. */
function collectSizeDefects(label: string, text: string, ceiling: number): string[] {
  const bytes = Buffer.byteLength(text)
  return bytes > ceiling ? [`${label} is ${bytes} bytes, ceiling ${ceiling}`] : []
}

function curationOffBody(name: string): string {
  const off = resolveCurationOffSource('agents', name)
  if (off === null) throw new Error(`dist/curation-off/agents/${name}.md is absent: run \`npm run build:mds\``)
  return off
}

function agentBuilds(): ReadonlyArray<readonly [string, string, number]> {
  return [
    ['design.md (curation on)', resolveAgentSource('design').content, DESIGN_BODY_MAX_BYTES],
    ['design.md (curation off)', curationOffBody('design'), DESIGN_BODY_CURATION_OFF_MAX_BYTES],
    ['architect.md (curation on)', resolveAgentSource('architect').content, ARCHITECT_BODY_MAX_BYTES],
    ['architect.md (curation off)', curationOffBody('architect'), ARCHITECT_BODY_CURATION_OFF_MAX_BYTES],
    ['explore.md', resolveAgentSource('explore').content, EXPLORE_BODY_MAX_BYTES],
    ['plan.md', resolveAgentSource('plan').content, PLAN_BODY_MAX_BYTES],
  ]
}

const skillText = (name: string): string => readFileSync(path.join(ROOT, 'src', 'assets', 'skills', name, 'SKILL.md'), 'utf-8')

describe('the Plan path group sits under its ceilings (#714)', () => {
  const agents = agentBuilds()
  const skills = SKILL_MAX_BYTES.map(([name, ceiling]) => [`${name} SKILL.md`, skillText(name), ceiling] as const)

  it.each(agents)('%s fits its ceiling', (label, text, ceiling) => {
    expect(Buffer.byteLength(text), 'the body is read: the guard would pass vacuously on an empty one').toBeGreaterThan(2_000)
    expect(collectSizeDefects(label, text, ceiling)).toEqual([])
  })

  it.each(skills)('%s fits its ceiling', (label, text, ceiling) => {
    expect(Buffer.byteLength(text), 'the skill is read: the guard would pass vacuously on an empty one').toBeGreaterThan(1_000)
    expect(collectSizeDefects(label, text, ceiling)).toEqual([])
  })

  it.each([...agents, ...skills])('probes: %s reports one byte over its ceiling', (label, _text, ceiling) => {
    const exact = `é${'x'.repeat(ceiling - Buffer.byteLength('é'))}`
    const over = `${exact}x`
    expect(Buffer.byteLength(over)).toBe(ceiling + 1)
    expect(collectSizeDefects(label, over, ceiling)).toEqual([`${label} is ${ceiling + 1} bytes, ceiling ${ceiling}`])
    expect(collectSizeDefects(label, exact, ceiling)).toEqual([])
  })
})
