import { relative, join } from 'node:path'
import { expect, it } from 'vitest'
import { MDS_COMMAND_HOSTS } from '../fixtures/mds-manifest.js'
import { ROOT, loadFile, walkFiles } from '../helpers.js'

const COMMAND = `/(?:${MDS_COMMAND_HOSTS.join('|')})`
const BOLD_PREFIX = `(?:\\*\\*(?=${COMMAND}\\*\\*))?`
const BARE_COMMAND = new RegExp(
  `(?<![\\w./{}*:\\-])${BOLD_PREFIX}(${COMMAND})(?![\\w/-]|\\.[\\w*?{\\[]|\\*(?!\\*))`, 'g',
)

const USER_DOCS = [
  'README.md', 'CONTRIBUTING.md', 'docs/commands.md', 'docs/cli-reference.md', 'docs/working-memory.md',
  'docs/reference/release-process.md', 'templates/lint-pack/README.md',
]
const COMMAND_SOURCES = ['src/assets/commands', 'src/assets/skills/agent-references/references/commands']

// These headings keep their link targets. The TypeScript comments refer to internal names.
const EXCEPTIONS: Readonly<Record<string, readonly RegExp[]>> = {
  'docs/commands.md': [/^## \/[a-z-]+$/],
  'src/cli/commands/init.ts': [/^\s*\/\/ mapping is reapplied below\./],
  'src/cli/commands/uninstall.ts': [/^\s*\/\/ D-LANGUAGE-FOCUS-STAMP: re-stamp /, /^\s*\/\/ name would stay on the stamped line,/],
}

function bareNames(file: string, text: string): string[] {
  return text.split('\n').flatMap((line, index) => {
    if (EXCEPTIONS[file]?.some(exception => exception.test(line))) return []
    return [...line.matchAll(BARE_COMMAND)].map(([, name]) => `${file}:${index + 1}: ${name}`)
  })
}

it('uses the full Devflow command name in prompt, CLI, and user text', () => {
  expect(MDS_COMMAND_HOSTS).toHaveLength(10)
  const tree = (dir: string, suffixes: RegExp) =>
    walkFiles(join(ROOT, dir), file => suffixes.test(file)).map(file => relative(ROOT, file))
  const sources = COMMAND_SOURCES.flatMap(dir => tree(dir, /\.(?:mds|md)$/))
  expect(sources).toContain('src/assets/commands/_partials/_report_save.mds')
  for (const name of MDS_COMMAND_HOSTS) expect(sources).toContain(`src/assets/commands/${name}.mds`)
  const cli = tree('src/cli', /\.ts$/)
  expect(cli).toContain('src/cli/commands/gate-level-prompts.ts')
  const hits = [...sources, ...cli, ...USER_DOCS].flatMap(file => bareNames(file, loadFile(file)))
  expect(hits, hits.join('\n')).toEqual([])
})

it('detects bare advice even beside a full name and paths', () => {
  expect(bareNames('README.md', 'Try `/devflow:debug` or **/devflow:plan**. Read .devflow/docs/plan or /plan.md.')).toEqual([])
  expect(bareNames('README.md', 'Read **/plan, **/plan.md, /plan.*, /plan.{md,mds} or src/**/plan/**.')).toEqual([])
  expect(bareNames('README.md', 'Try `/devflow:debug` or `/plan` with a task.')).toEqual(['README.md:1: /plan'])
  expect(bareNames('README.md', 'Run /plan. Then run **/code-review**.')).toEqual(['README.md:1: /plan', 'README.md:1: /code-review'])
})
