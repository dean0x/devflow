import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compiledBuilds, loadFile, ROOT } from '../helpers.js'

// These extensions are not ripgrep type names.
const INVALID_RG_TYPES = new Set(['tsx', 'jsx', 'scss'])

function detectionFiles(): string[] {
  const dir = join(ROOT, 'src', 'assets', 'skills')
  return readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => `${entry.name}/references/detection.md`)
    .filter(relative => existsSync(join(dir, relative)))
}

/** Check type filters in rg commands, not in quoted search patterns or in other commands. */
function collectTypeDefects(label: string, text: string): { types: string[]; defects: string[] } {
  const types: string[] = []
  for (const line of text.split('\n')) {
    const tokens = line.match(/"(?:\\.|[^"\\])*"|'[^']*'|[^\s|]+|\|/g) ?? []
    let inRg = false
    for (const [index, token] of tokens.entries()) {
      if (token.startsWith('#')) break
      if (index === 0 || tokens[index - 1] === '|') inRg = token === 'rg'
      if (token === '|') inRg = false
      if (!inRg) continue
      const type = /^--type(?:-not)?=(.+)$|^-[tT](.+)$/.exec(token)
      const name = type?.[1] ?? type?.[2] ?? (/^(?:--type(?:-not)?|-[tT])$/.test(token) ? tokens[index + 1] : undefined)
      if (name !== undefined) types.push(name.replace(/^(['"])(.*)\1$/, '$2'))
    }
  }
  return { types, defects: types.filter(type => INVALID_RG_TYPES.has(type)).map(type => `${label}: unknown rg type ${type}`) }
}

const RECOMMENDATION_AGENTS = ['review', 'debug'] as const
const RECOMMENDATION_HEAD = '**Recommendation**:'
const RECOMMENDATION_LINE = '**Recommendation**: {BLOCK | CHANGES_REQUESTED | APPROVED_WITH_COMMENTS | APPROVED}'

function collectLineDefects(label: string, text: string, head: string, expected: string): string[] {
  const lines = text.split('\n').filter(line => line.startsWith(head))
  return lines.length === 1 && lines[0] === expected ? [] : [`${label}: expected one ${expected}`]
}

describe('Review text facts', () => {
  it('does not use file extensions as rg types in the skill detection files', () => {
    const scans = detectionFiles().map(file => ({ file, ...collectTypeDefects(file, loadFile(`src/assets/skills/${file}`)) }))
    expect(scans.filter(scan => scan.types.length > 0).map(scan => scan.file)).toEqual(expect.arrayContaining([
      'accessibility/references/detection.md', 'java/references/detection.md', 'ui-design/references/detection.md',
    ]))
    expect(scans.flatMap(scan => scan.defects)).toEqual([])
  })

  it.each([['--type tsx', 'tsx'], ['-tjsx', 'jsx'], ['--type-not=scss', 'scss']])(
    'reports a seeded unknown rg type: %s', (flag, name) => {
      const { types, defects } = collectTypeDefects('probe', `rg 'x --type fake' --type css | rg 'y' ${flag}`)
      expect(types).toEqual(['css', name])
      expect(defects).toEqual([`probe: unknown rg type ${name}`])
    },
  )

  it('uses PCRE2 for the duplicate label search with a backreference', () => {
    const file = 'accessibility/references/detection.md'
    const text = loadFile(`src/assets/skills/${file}`)
    const head = String.raw`rg 'aria-label="([^"]+)"[^>]*>\1<'`
    const expected = `${head} -P -g '*.tsx'`
    expect(text).toContain(head)
    expect(collectLineDefects(file, text, head, expected)).toEqual([])
    const bad = text.replace(expected, `${head} -g '*.tsx'`)
    expect(collectLineDefects(file, bad, head, expected)).toEqual([`${file}: expected one ${expected}`])
  })

  const builds = RECOMMENDATION_AGENTS.flatMap(agent => compiledBuilds('agents', agent))

  it.each(builds)('$label states the correct recommendation options', ({ label, text }) => {
    expect(text).toContain(RECOMMENDATION_HEAD)
    expect(collectLineDefects(label, text, RECOMMENDATION_HEAD, RECOMMENDATION_LINE)).toEqual([])
  })

  it('reports an obsolete recommendation in the Review build', () => {
    const [{ label, text }] = builds
    const bad = text.replace('APPROVED_WITH_COMMENTS', 'APPROVED_WITH_CONDITIONS')
    expect(collectLineDefects(label, bad, RECOMMENDATION_HEAD, RECOMMENDATION_LINE)).toEqual([`${label}: expected one ${RECOMMENDATION_LINE}`])
  })
})
