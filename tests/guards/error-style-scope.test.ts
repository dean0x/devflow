import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ROOT } from '../helpers.js'

const SCOPED_THROW_RULE = '**Never throw in business logic where the project uses Result types; else follow its error style.**'

// Rules and these skills install directly from src/assets for every build.
const SCOPE_LINES = [
  ['rules/engineering.md', '**Never throw', SCOPED_THROW_RULE],
  ['rules/engineering.md', '- Read the code next to your change.',
    '- Read the code next to your change. If it returns Result types, or the project is new, return Result types for every fallible operation'],
  ['skills/software-design/SKILL.md', '> **Never throw', `> ${SCOPED_THROW_RULE}`],
  ['skills/software-design/SKILL.md', '> Where the project',
    '> Where the project uses Result types, or is new, every operation that can fail must return a Result type. There, exceptions are allowed only at system boundaries (API handlers, database adapters), and a `throw` statement in business logic is a violation.'],
  ['skills/software-design/SKILL.md', '2. **Explicit Error Handling**',
    '2. **Explicit Error Handling** — Result types where the project uses them or is new; else its own error style'],
  ['skills/software-design/SKILL.md', '- Throwing in business logic',
    '- Throwing in business logic where the project uses Result types — use Result'],
  ['skills/software-design/references/checklist.md', 'Applies where',
    "Applies where the project uses Result types or is new; else check the project's own error style. The rule against silent error loss always applies."],
  ['skills/software-design/references/detection.md', '### Detecting Throws in Business Logic',
    '### Detecting Throws in Business Logic where the project uses Result types or is new'],
  ['skills/software-design/references/detection.md', 'echo "1. Checking for throws in business logic',
    'echo "1. Checking for throws in business logic where the project uses Result types or is new..."'],
  ['skills/software-design/references/violations.md', 'Throwing in business logic is the core violation',
    'Throwing in business logic is the core violation of Railway Oriented Programming where the project uses Result types or is new [1].'],
  ['skills/boundary-validation/SKILL.md', '(for example Zod',
    "(for example Zod `UserSchema.safeParse(data)`), with bounded lengths and ranges, that yields a typed value or\nan error in the project's error style; do not scatter manual `typeof` checks. Design the schema type so it"],
  ['skills/boundary-validation/references/detection.md', '- **devflow:software-design**:',
    "- **devflow:software-design**: Ensures validation follows the project's error style, catches fake/incomplete validation"],
  ['skills/testing/SKILL.md', '| Repetitive try/catch |',
    '| Repetitive try/catch | Same pattern >3 times | API throws, not Result | Migrate to Result types where the project uses them; else one assertion helper |'],
  ['skills/testing/references/violations.md', 'Khorikov: repetitive try/catch',
    'Khorikov: repetitive try/catch in tests signals that the API throws exceptions\ninstead of returning Results. Where the project uses Result types, the API design is wrong [8]:'],
  ['skills/testing/references/violations.md', 'error handling becomes one line [4]',
    '**Fix**: Where the project uses Result types, migrate the API to the Result pattern — error handling becomes one line [4]'],
] as const

const FAILED_PARSE_HEAD = '- [ ] A failed parse'
const FAILED_PARSE_LINE = "- [ ] A failed parse always stops the flow: it returns a Result type where the project uses them or is new, else it follows the project's error style"

function readAsset(file: string, root = ROOT): string {
  return readFileSync(join(root, 'src', 'assets', file), 'utf8')
}

function collectScopeDefects(text: string, head: string, expected: string): string[] {
  const lines = text.split('\n')
  const starts = lines.flatMap((line, index) => line.includes(head) ? [index] : [])
  const start = starts[0] ?? 0
  const actual = lines.slice(start, start + expected.split('\n').length).join('\n')
  return starts.length === 1 && actual === expected ? [] : [`expected one ${expected}`]
}

describe('project error style', () => {
  it.each(SCOPE_LINES)('%s scopes the rule at %s', (file, head, expected) => {
    const text = readAsset(file)
    expect(text.includes(head), 'the rule is present').toBe(true)
    expect(collectScopeDefects(text, head, expected)).toEqual([])
  })

  it.each(SCOPE_LINES)('%s reports an unscoped rule at %s', (_file, head, expected) => {
    expect(collectScopeDefects(`${head} Always use Result types.`, head, expected)).toEqual([`expected one ${expected}`])
  })

  it('stops the flow on a failed parse regardless of error style', () => {
    const text = readAsset('skills/boundary-validation/SKILL.md')
    expect(text.includes('## Success Criteria\n'), 'the boundary checklist is present').toBe(true)
    expect(collectScopeDefects(text, FAILED_PARSE_HEAD, FAILED_PARSE_LINE)).toEqual([])
    const bad = text.replace('always stops the flow', 'can continue the flow')
    expect(collectScopeDefects(bad, FAILED_PARSE_HEAD, FAILED_PARSE_LINE)).toEqual([`expected one ${FAILED_PARSE_LINE}`])
  })
})
