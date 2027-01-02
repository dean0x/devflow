import { describe, expect, it } from 'vitest'
import { collectUnfencedLines, compiledBuilds, loadFile, parseFences, seedOnce, unfencedSection } from '../helpers.js'

const GIT_TEXTS = ['src/assets/skills/git/SKILL.md', 'src/assets/skills/git/references/patterns.md']
const LOCK_RULE = 'If Git reports `index.lock`, wait 5 seconds and retry, at most 3 times. If the lock is still there, stop and report it. Never delete it.'
const ASSERT_RULE = '- Assert the preconditions and invariants that types do not enforce, in production code — not just tests; always at a trust boundary or fail-closed path'
const INDIRECTION_RULE = '- Limit indirection depth — no pointer-to-pointer, Box<Box<T>>, or triple-nested references'
const DOCUMENT_END = '# End of document'
const REQUIRED_LINES = [
  ['src/assets/skills/testing/SKILL.md', '## Test Doubles', '"Mock roles, not objects" — mock interfaces you own, never third-party internals.'],
  ['src/assets/skills/testing/SKILL.md', '## Iron Law', '> A test should fail when behavior breaks, not when implementation or folder layout changes, unless it guards the layout. Mock at'],
  ['code', '## Responsibilities', '2. **Implement the plan**: Match existing patterns. If the plan names no path for a new file, follow the layout the project chose (docs, layout check, language, framework, repeated folders or file names). If none, do not put a second feature among the files of the first: give it its own folder. When you add a folder, with or without a chosen layout, make each check that guards the existing code beside it cover the new folder, unless the check is only for another kind of code. Before you create a project file or folder at a path you chose, run `pwd -P` in its nearest existing parent folder. If the result is not inside the worktree you work in (without Git: the project root), or the path itself is a link, create nothing there and report a blocker. Do not move existing files unless asked. Type everything. Use Result types where used.'],
  ['src/assets/skills/test-driven-development/SKILL.md', '## By Mode', '- **DEBUG**: write a test that reproduces the bug first, then fix.'],
  ['src/assets/rules/reliability.md', '# Reliability', ASSERT_RULE],
  ['src/assets/rules/rust.md', 'paths: ["**/*.rs"]', INDIRECTION_RULE, '# Rust'],
  ['src/assets/skills/gap-analysis/SKILL.md', '### 2. Architecture', '- Implied patterns violating existing conventions — new module structure that contradicts a layout the project chose (docs, layout check, language, framework, repeated folders or file names), not one that only a test or script happens to hold in place'],
  ['architect', '## Responsibilities', '5. **Minimum lens** — Flag a step above the lowest rung that meets the acceptance criteria, and name that rung (not needed, reuse, standard library, installed dependency, one-line change, new code). Flag an option, layer or config key with no ask and no concrete case. A new folder is not above the rung when its `Place:` note names a project rule or a separate feature. Never flag a trust-boundary, security, data-loss or fail-closed guard, or its test.'],
] as const

function collectLineDefects(text: string, expected: string): string[] {
  return collectUnfencedLines(text, line => line === expected).length === 1
    ? []
    : [`expected one ${expected}`]
}

function nextSectionHeading(text: string, anchor: string): string | undefined {
  const level = anchor.indexOf(' ')
  const headings = collectUnfencedLines(text, line => /^#{1,6} /.test(line))
  const start = headings.findIndex(heading => heading.text === anchor)
  if (start === -1) return undefined
  return headings.slice(start + 1).find(heading => heading.text.indexOf(' ') <= level)?.text
}

function collectRuleDefects(text: string, anchor: string, expected: string): string[] {
  const defects = collectLineDefects(text, expected)
  if (defects.length > 0) return defects

  const end = nextSectionHeading(text, anchor)
  const section = end === undefined
    ? unfencedSection(`${text}\n${DOCUMENT_END}\n`, anchor, DOCUMENT_END)
    : unfencedSection(text, anchor, end)
  return collectLineDefects(section, expected).length === 0 ? [] : [`expected ${expected} in ${anchor}`]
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

describe('core text facts', () => {
  it('the Git skill bounds lock retries and forbids lock deletion and prechecks', () => {
    const text = loadFile(GIT_TEXTS[0])
    expect(text).toContain('## Safety')
    expect(collectLockDefects(text)).toEqual([])
    expect(loadFile(GIT_TEXTS[1]), 'the patterns reference gives no second lock order').not.toContain('index.lock')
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
    const text = loadFile(file)
    const examples = stagingExamples(text)
    expect(examples.length).toBeGreaterThan(0)
    expect(collectStagingDefects(examples)).toEqual([])
    for (const args of [' .', ' -- ./', ' -A', ' --all', ' -u', '']) {
      const command = `git add${args}`
      const bad = `${text}\n\`\`\`bash\ngit status && ${command} && git status\n\`\`\`\n`
      expect(collectStagingDefects(stagingExamples(bad))).toEqual([`stage named files: ${command}`])
    }
  })

  it.each(REQUIRED_LINES)('%s keeps its rule: %s %s', (file, anchor, line, heading?: string) => {
    const section = heading ?? anchor
    const builds = file === 'code' || file === 'architect'
      ? compiledBuilds('agents', file)
      : [{ label: file, text: loadFile(file) }]
    expect(builds.length).toBeGreaterThan(0)
    for (const { label, text } of builds) {
      expect(text, label).toContain(anchor)
      expect(collectRuleDefects(text, section, line), label).toEqual([])
      const without = seedOnce(text, `\n${line}\n`, '\n')
      expect(collectRuleDefects(without, section, line), label).toEqual([`expected one ${line}`])
      const end = nextSectionHeading(text, section)
      const misplaced = end === undefined
        ? `${without.trimEnd()}\n\n# Other section\n\n${line}\n`
        : seedOnce(without, `\n${end}\n`, `\n${end}\n\n${line}\n`)
      expect(collectRuleDefects(misplaced, section, line), label).toEqual([`expected ${line} in ${section}`])
    }
  })
})
