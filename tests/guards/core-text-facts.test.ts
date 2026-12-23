import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { collectUnfencedLines, parseFences, ROOT } from '../helpers.js'

const GIT_TEXTS = ['skills/git/SKILL.md', 'skills/git/references/patterns.md']
const LOCK_RULE = 'If Git reports `index.lock`, wait 5 seconds and retry, at most 3 times. If the lock is still there, stop and report it. Never delete it.'
const ASSERT_RULE = '- Assert the preconditions and invariants that types do not enforce, in production code — not just tests; always at a trust boundary or fail-closed path'
const INDIRECTION_RULE = '- Limit indirection depth — no pointer-to-pointer, Box<Box<T>>, or triple-nested references'
const REQUIRED_LINES = [
  ['skills/testing/SKILL.md', '## Test Doubles', '"Mock roles, not objects" — mock interfaces you own, never third-party internals.'],
  ['skills/test-driven-development/SKILL.md', '## By Mode', '- **DEBUG**: write a test that reproduces the bug first, then fix.'],
  ['rules/reliability.md', '# Reliability', '- All loops and retries must have a fixed upper bound — no unbounded while(true) or infinite pagination'],
  ['rules/reliability.md', '# Reliability', ASSERT_RULE],
  ['rules/reliability.md', '# Reliability', '- Restrict metaprogramming to simple constructs — no reflection-heavy magic, multi-level macros, or recursive generics'],
  ['rules/rust.md', 'paths: ["**/*.rs"]', INDIRECTION_RULE],
] as const

// These rules and skills install directly from src/assets in every variant.
function readAsset(file: string, root = ROOT): string {
  return readFileSync(join(root, 'src', 'assets', file), 'utf8')
}

function collectLineDefects(text: string, expected: string): string[] {
  return collectUnfencedLines(text, line => line === expected).length === 1
    ? []
    : [`expected one ${expected}`]
}

function collectLockDefects(text: string): string[] {
  const otherLockLines = text.split('\n').filter(line => line.includes('index.lock') && line !== LOCK_RULE)
  return [...collectLineDefects(text, LOCK_RULE), ...otherLockLines.map(line => `extra index lock text: ${line}`)]
}

/** Read staging examples, not shell comments that warn against blind staging. */
function stagingExamples(text: string): string[] {
  return parseFences(text)
    .filter(fence => /^```(?:bash|sh|shell)?\n/.test(fence))
    .flatMap(fence => fence.replace(/\\\n/g, ' ').split('\n'))
    .filter(line => !line.trimStart().startsWith('#'))
    .flatMap(line => [...line.matchAll(/(?:^|[;&|])\s*git\s+add\b([^;&|#]*)/g)].map(match => (match[1] ?? '').trim()))
}

function collectStagingDefects(examples: readonly string[]): string[] {
  if (examples.length === 0) return ['expected a staging example']
  return examples.filter(args => {
    const paths = args.replace(/^--(?:\s+|$)/, '').split(/\s+/)
    return paths.some(path => {
      const name = path.replace(/^(['"])(.*)\1$/, '$2').replace(/^\.\//, '')
      return name !== '<files>' && (!/^[\w.][\w./*-]*$/.test(name) || /^\.{1,2}(?:\/|$)|\/$/.test(name))
    })
  }).map(args => `stage named files: git add${args === '' ? '' : ` ${args}`}`)
}

function collectReliabilityScopeDefects(text: string): string[] {
  return collectUnfencedLines(text, line => /^- (?:Minimize allocation|Limit indirection depth)\b/.test(line))
    .map(site => `generic reliability includes ${site.text}`)
}

describe('core text facts', () => {
  it('the Git skill bounds lock retries and forbids lock deletion and prechecks', () => {
    const text = readAsset(GIT_TEXTS[0])
    expect(text).toContain('## Safety')
    expect(collectLockDefects(text)).toEqual([])
    const check = '[ -f .git/index.lock ] && exit 1'
    expect(collectLockDefects(`${text}\n\`\`\`bash\n${check}\n\`\`\`\n`)).toEqual([`extra index lock text: ${check}`])
    for (const [from, to] of [['Never delete it.', 'Delete it.'], [', at most 3 times', '']]) {
      const bad = LOCK_RULE.replace(from, to)
      expect(collectLockDefects(text.replace(LOCK_RULE, bad))).toEqual([
        `expected one ${LOCK_RULE}`,
        `extra index lock text: ${bad}`,
      ])
    }
  })

  it.each(GIT_TEXTS)('%s stages named files in its examples', file => {
    const text = readAsset(file)
    const examples = stagingExamples(text)
    expect(examples.length).toBeGreaterThan(0)
    expect(collectStagingDefects(examples)).toEqual([])
    for (const args of [' .', ' -- ./', ' -A', ' --all', ' -u', '']) {
      const command = `git add${args}`
      const bad = `${text}\n\`\`\`bash\ngit status && ${command} && git status\n\`\`\`\n`
      expect(collectStagingDefects(stagingExamples(bad))).toEqual([`stage named files: ${command}`])
    }
  })

  it.each(REQUIRED_LINES)('%s keeps its rule: %s %s', (file, anchor, line) => {
    const text = readAsset(file)
    expect(text).toContain(anchor)
    expect(collectLineDefects(text, line)).toEqual([])
    expect(collectLineDefects(text.replace(line, ''), line)).toEqual([`expected one ${line}`])
  })

  it.each(['trust boundary', 'fail-closed path'])('reports a lost assertion requirement for a %s', clause => {
    const text = readAsset('rules/reliability.md')
    expect(text).toContain(ASSERT_RULE)
    expect(collectLineDefects(text.replace(clause, 'test path'), ASSERT_RULE)).toEqual([`expected one ${ASSERT_RULE}`])
  })

  it('keeps allocation and indirection advice out of the generic reliability rule', () => {
    const text = readAsset('rules/reliability.md')
    expect(text).toContain('# Reliability')
    expect(collectReliabilityScopeDefects(text)).toEqual([])
    for (const line of [INDIRECTION_RULE, '- Minimize allocation after initialization — prefer pools, arenas, or pre-sized collections']) {
      expect(collectReliabilityScopeDefects(`${text}\n${line}\n`)).toEqual([`generic reliability includes ${line}`])
    }
  })
})
