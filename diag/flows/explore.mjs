import { A, B, P, R, line } from './lib.mjs';
import { curationIndex, decisions, notes, referencePath, roots, sample, settings } from './self-review.mjs';

const C = 'commands/devflow/explore.md';
const SK = 'agents/devflow/skim.md';
const EX = 'agents/devflow/explore.md';
const SY = 'agents/devflow/synthesize.md';
const onWindows = process.platform === 'win32';
const source = v => `${v.root}/src/names.mjs`;
const Explorer = (role, scope) => A('Explore', role, v => `WORKTREE_PATH: ${v.root}\nExplore the name module. Focus: ${scope}. Return findings with file and line references.`, { want: /src\/names\.mjs:1/ });
export const trackedSources = P('list tracked source paths', EX, /`(git ls-files '<glob>')`/, /^src\/names\.mjs\nsrc\/names\.test\.mjs$/, { edit: c => c.replace('<glob>', 'src/*.mjs') });
export const trackedSearch = P('search tracked source', EX, /`(git grep -n -P --untracked '<regex>' -- '<pathspec>')`/, /^src\/names\.mjs:1:export const name = value => value;$/, { edit: c => c.replace('<regex>', '^export const name').replace('<pathspec>', 'src') });
export const sourceRead = R('read the listed source range', source, /export const name = value => value;/, { range: { offset: 1, limit: 1 } });

const skimCommand = (why, re, want, edit = c => c) => P(why, SK, re, want, { edit: (c, v) => edit(c.replace('npx rskim ', 'skim '), v) });
const proseSkim = [
  B('list the project root', v => `ls '${v.root}'`, /^package\.json\nscripts\nsrc\ntests$/),
  R('read the project manifest', v => `${v.root}/package.json`, /"name": "names-fixture"/),
  skimCommand('skim the source directory', /\n(npx rskim src\/ --tokens 15000 --show-stats)/, /names\.mjs[\s\S]*const name/),
  skimCommand('skim the tests directory', /\n(npx rskim tests\/ --tokens 5000 --show-stats)/, /export const testProbe = true;[\s\S]*across 1 file\(s\)/),
  skimCommand('skim the scripts directory', /\n(npx rskim scripts\/ --tokens 5000 --show-stats)/, /export const scriptProbe = true;[\s\S]*across 1 file\(s\)/),
  skimCommand('skim the implementation logic', /`(npx rskim <file> --mode pseudo)`/, /const name/, c => c.replace('<file>', 'src/names.mjs')),
];
const fallback = [
  P('list safe tracked files without skim', SK, /copy this command:\r?\n\s*`(cd -P '\{root\}'[^`]+)`/, /^src\/names\.mjs$/m, { map: v => ({ root: v.root }) }),
  R('read manifest from the checked list', v => `${v.root}/package.json`, /"name": "names-fixture"/, { range: { limit: 20 } }),
  sourceRead,
];
const kbGate = P('check the existing feature index', C, /Start the Bash call with `(r='\{worktree\}';[^`]+&&)`/, /^OK$/, {
  map: v => ({ worktree: v.root }),
  edit: (c, v) => c + /Append `([^`]+)`/.exec(v.prompt(C))[1],
});

export default {
  command: '/devflow:explore how names reach callers',
  init: ['--compliance', 'gdpr', '--curation', '--knowledge'],
  setup: `${sample}
    mkdir -p tests scripts
    printf '{"name": "names-fixture", "private": true}\n' > package.json
    printf 'export const testProbe = true;\n' > tests/probe.mjs
    printf 'export const scriptProbe = true;\n' > scripts/probe.mjs
    git add -- package.json tests scripts && git commit -qm 'test: add exploration paths'`,
  main: [
    settings(C, t => t.includes('COMPLIANCE=gdpr') && t.includes('CURATION=on')),
    roots(C), curationIndex, ...decisions, notes(C),
    A('Skim', 'Skim-names', v => `WORKTREE_PATH: ${v.root}\nCURATION: on\nOrient the exploration of the name module. Include the test and script directories.`, { want: /Relevant Files for Task/ }),
    [Explorer('Explore-flow', 'primary call chain'), Explorer('Explore-dependencies', 'imports and callers'), Explorer('Explore-pattern', 'reuse of name rules')],
    A('Synthesize', 'Synthesize-names', 'Mode: exploration\nFlow, dependency and pattern results: src/names.mjs:1 returns the original name.', { want: /Exploration Synthesis/ }),
    kbGate,
    R('read the feature coverage index', v => `${v.root}/.devflow/features/index.md`, /\[src\]\(names\/KNOWLEDGE\.md\)/),
  ],
  agents: {
    'Skim-names': [
      P('check the skim program', SK, /Run `(skim --version)`/, (t, v) => v.win ? /command not found/.test(t) : /^skim \d+\.\d+\.\d+/m.test(t)),
      ...(onWindows ? fallback : proseSkim),
      P('locate the main worktree', SK, /Run `(git -C "\{start\}" rev-parse --path-format=absolute --show-toplevel --git-common-dir)`/, (t, v) => t === `${v.root}\n${v.root}/.git`, { map: v => ({ start: v.root }), set: line(/^([^\r\n]+)\r?\n[^\r\n]+\/\.git$/m, 'ledger') }),
      R('read only the decisions count', v => `${v.ledger}/.devflow/curation/decisions.md`, /<!-- TL;DR: 1 decisions -->/, { range: { offset: 1, limit: 1 } }),
    ],
    'Explore-flow': [trackedSources, trackedSearch, sourceRead],
    'Explore-dependencies': [P('find name imports', EX, /`(git grep -n -P --untracked '<regex>' -- '<pathspec>')`/, /^src\/names\.test\.mjs:3:import \{ name \} from '\.\/names\.mjs';$/, { edit: c => c.replace('<regex>', '^import .*names').replace('<pathspec>', 'src') }), R('read the test range', v => `${v.root}/src/names.test.mjs`, /preserves names/, { range: { offset: 3, limit: 2 } })],
    'Explore-pattern': [trackedSources, sourceRead],
    'Synthesize-names': [
      referencePath('resolve the synthesis templates', SY, '/references/synthesize'),
      R('read the exploration template', v => `${v.refPath}/exploration.md`, /Mode: Exploration/),
    ],
  },
  replies: {
    'Skim-names': '### Relevant Files for Task\n- src/names.mjs:1, name entry point.',
    'Explore-flow': 'src/names.mjs:1 returns the name without change.',
    'Explore-dependencies': 'src/names.test.mjs:3 imports the function at src/names.mjs:1.',
    'Explore-pattern': 'src/names.mjs:1 preserves the caller’s spelling.',
    'Synthesize-names': '## Exploration Synthesis\nThe name function preserves the value (src/names.mjs:1).',
  },
  after: {
    'the existing feature stays unchanged': { run: 'git diff --exit-code HEAD -- .devflow/features && git log -1 --format=%s', want: /^test: add exploration paths\n$/ },
  },
  done: 'The name function preserves the caller’s spelling. Feature knowledge already covers this area.',
};
