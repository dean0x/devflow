import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compiledBuilds, ROOT } from '../helpers.js'

// Built-in type names from ripgrep 15.2.0. The guard needs no local ripgrep binary.
const RG_TYPES = new Set(`
ada agda aidl alire amake asciidoc asm asp ats avro awk bat batch bazel bitbake boxlang brotli
buildstream bzip2 c cabal candid carp cbor ceylon cfml clojure cmake cmd cml coffeescript config container
coq cpp creole crystal cs csharp cshtml csproj css csv cuda cython d dart devicetree dhall diff dita
docker dockercompose dts dvc ebuild edn elisp elixir elm erb erlang fennel fidl fish flatbuffers fortran
fsharp fut gap gdscript gleam gn go gprbuild gradle graphql groovy gzip h haml hare haskell hbs hs html
hurl hy idris janet java jinja jl js json jsonl julia jupyter k kconfig kotlin lean less license lilypond
lisp llvm lock log lua lz4 lzma m4 make mako man markdown matlab md meson minified mint mk ml mojo
motoko msbuild nim nix objc objcpp ocaml org pants pascal pdf perl php pkgbuild po pod postscript prolog
proto protobuf ps puppet purs py python qmake qml qrc qui r racket raku rdoc readme reasonml red rescript
robot rocq rst ruby rust sass scala scdoc seed7 sh slim smarty sml solidity soy spark spec sql ssa stylus
sv svelte svg swift swig systemd taskpaper tcl tex texinfo textile tf thrift toml ts twig txt typescript
typoscript typst usd v vala vb vcl verilog vhdl vim vimscript vue webidl wgsl wiki xml xz yacc yaml yang
z zig zsh zstd
`.trim().split(/\s+/))

function readSkill(relative: string, root = ROOT): string {
  return readFileSync(join(root, 'src', 'assets', 'skills', relative), 'utf8')
}

function detectionFiles(root = ROOT): string[] {
  const dir = join(root, 'src', 'assets', 'skills')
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
  return { types, defects: types.filter(type => !RG_TYPES.has(type)).map(type => `${label}: unknown rg type ${type}`) }
}

const SEVERITY_ROWS = [
  ['complexity/SKILL.md', '| **MEDIUM** |', '| **MEDIUM** | Functions 30-49 lines, files > 500 lines, complexity 5-9, magic values, minor duplication |'],
  ['architecture/SKILL.md', '| **LOW** |', '| **LOW** | Minor organization, missing architecture docs |'],
  ['database/SKILL.md', '| **LOW** |', '| **LOW** | Minor improvements | Index organization |'],
  ['testing/SKILL.md', '| **LOW** |', '| **LOW** | Organization |'],
  ['testing/references/report-template.md', '| **LOW** |', '| **LOW** | Minor improvements | Organization |'],
] as const

const RECOMMENDATION_AGENTS = ['review', 'debug'] as const
const RECOMMENDATION_HEAD = '**Recommendation**:'
const RECOMMENDATION_LINE = '**Recommendation**: {BLOCK | CHANGES_REQUESTED | APPROVED_WITH_COMMENTS | APPROVED}'

function collectLineDefects(label: string, text: string, head: string, expected: string): string[] {
  const lines = text.split('\n').filter(line => line.startsWith(head))
  return lines.length === 1 && lines[0] === expected ? [] : [`${label}: expected one ${expected}`]
}

describe('Review text facts', () => {
  it('uses only built-in rg type names in the skill detection files', () => {
    const scans = detectionFiles().map(file => ({ file, ...collectTypeDefects(file, readSkill(file)) }))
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
    const text = readSkill(file)
    const head = String.raw`rg 'aria-label="([^"]+)"[^>]*>\1<'`
    const expected = `${head} -P -g '*.tsx'`
    expect(text).toContain(head)
    expect(collectLineDefects(file, text, head, expected)).toEqual([])
    const bad = text.replace(expected, `${head} -g '*.tsx'`)
    expect(collectLineDefects(file, bad, head, expected)).toEqual([`${file}: expected one ${expected}`])
  })

  it.each(SEVERITY_ROWS)('%s states the correct severity row', (file, head, expected) => {
    const text = readSkill(file)
    expect(text).toContain(head)
    expect(collectLineDefects(file, text, head, expected)).toEqual([])
  })

  it.each(SEVERITY_ROWS)('%s reports a wrong severity row', (file, head, expected) => {
    expect(collectLineDefects(file, `${head} Other text |`, head, expected)).toEqual([`${file}: expected one ${expected}`])
  })

  const builds = RECOMMENDATION_AGENTS.flatMap(agent => compiledBuilds('agents', agent))

  it.each(builds)('$label states the correct recommendation options', ({ label, text }) => {
    expect(text).toContain(RECOMMENDATION_HEAD)
    expect(collectLineDefects(label, text, RECOMMENDATION_HEAD, RECOMMENDATION_LINE)).toEqual([])
  })

  it.each(builds)('$label reports an obsolete recommendation', ({ label, text }) => {
    const bad = text.replace('APPROVED_WITH_COMMENTS', 'APPROVED_WITH_CONDITIONS')
    expect(collectLineDefects(label, bad, RECOMMENDATION_HEAD, RECOMMENDATION_LINE)).toEqual([`${label}: expected one ${RECOMMENDATION_LINE}`])
  })
})
