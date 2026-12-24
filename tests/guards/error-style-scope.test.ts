import { describe, expect, it } from 'vitest'
import { loadFile, seedOnce } from '../helpers.js'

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
  ['skills/boundary-validation/SKILL.md', '(for example Zod',
    "(for example Zod `UserSchema.safeParse(data)`), with bounded lengths and ranges, that yields a typed value or\nan error in the project's error style; do not scatter manual `typeof` checks. Design the schema type so it"],
] as const

const FAILED_PARSE_HEAD = '- [ ] A failed parse'
const FAILED_PARSE_LINE = "- [ ] A failed parse always stops the flow: it returns a Result type where the project uses them or is new, else it follows the project's error style"

function collectScopeDefects(text: string, head: string, expected: string): string[] {
  const lines = text.split('\n')
  const starts = lines.flatMap((line, index) => line.includes(head) ? [index] : [])
  const start = starts[0] ?? 0
  const actual = lines.slice(start, start + expected.split('\n').length).join('\n')
  return starts.length === 1 && actual === expected ? [] : [`expected one ${expected}`]
}

describe('project error style', () => {
  it.each(SCOPE_LINES)('%s scopes the rule at %s', (file, head, expected) => {
    const text = loadFile(`src/assets/${file}`)
    expect(text.includes(head), 'the rule is present').toBe(true)
    expect(collectScopeDefects(text, head, expected)).toEqual([])
  })

  it('reports a rule without the project scope', () => {
    const [file, head, expected] = SCOPE_LINES[0]
    const bad = seedOnce(loadFile(`src/assets/${file}`), ' where the project uses Result types; else follow its error style', '')
    expect(collectScopeDefects(bad, head, expected)).toEqual([`expected one ${expected}`])
  })

  it('stops the flow on a failed parse regardless of error style', () => {
    const text = loadFile('src/assets/skills/boundary-validation/SKILL.md')
    expect(text.includes('## Success Criteria\n'), 'the boundary checklist is present').toBe(true)
    expect(collectScopeDefects(text, FAILED_PARSE_HEAD, FAILED_PARSE_LINE)).toEqual([])
    const bad = text.replace('always stops the flow', 'can continue the flow')
    expect(collectScopeDefects(bad, FAILED_PARSE_HEAD, FAILED_PARSE_LINE)).toEqual([`expected one ${FAILED_PARSE_LINE}`])
  })
})
