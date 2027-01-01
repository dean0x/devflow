import { createPathSet, type RetiredSet } from './path-set.js';

/**
 * The names that earlier releases of devflow installed and the current release does not.
 *
 * A literal, frozen. It is built from the audit of every published package and every release tag
 * (0.1.0 to 3.9.0). It imports none of the `LEGACY_*` lists: those lists are cleanup manifests that
 * a PR may prune, while this one only grows.
 *
 * What the install does with a name depends on the list it is in:
 *   - `skills` holds skill folders. A skill folder in this list is moved whole, as one rename, and
 *     named. It is never deleted and never walked.
 *   - `commands`, `agents`, `rules` and `skillFiles` hold files. A file in these lists is removed
 *     and named, never moved. Devflow shipped every listed file in some release, so it is not a
 *     user file. tests/guards/install-backup-sets.test.ts proves it against
 *     tests/fixtures/released-shipped-names.ts.
 *
 * `commands`, `agents` and `rules` hold names without `.md`, as installed under
 * `commands/devflow/`, `agents/devflow/` and `rules/devflow/`. `skillFiles` maps a skill folder
 * that exists today to the files below it that a release shipped and the build no longer ships.
 *
 * A PR that ships one of these names again takes it out of this list and out of the legacy list
 * in the same PR. A name in both this list and the shipped set fails
 * tests/guards/install-backup-sets.test.ts.
 */
export interface RetiredShipped {
  readonly commands: readonly string[];
  readonly agents: readonly string[];
  readonly rules: readonly string[];
  readonly skills: readonly string[];
  readonly skillFiles: Readonly<Record<string, readonly string[]>>;
}

const names = (list: readonly string[]): readonly string[] => Object.freeze([...list]);

export const RETIRED_SHIPPED: RetiredShipped = Object.freeze({
  commands: names([
    'ambient',
    'audit-claude',
    'brainstorm',
    'breakdown',
    'catch-up',
    'commit',
    'design',
    'devlog',
    'dynamic-build',
    'dynamic-plan',
    'dynamic-profile',
    'dynamic-tickets',
    'get-issue',
    'plan-next-steps',
    'pre-commit',
    'pre-pr',
    'pull-request',
    'resolve-comments',
    'specify',
  ]),
  agents: names([
    'audit-architecture',
    'audit-complexity',
    'audit-database',
    'audit-dependencies',
    'audit-documentation',
    'audit-performance',
    'audit-security',
    'audit-tests',
    'audit-typescript',
    'brainstorm',
    'catch-up',
    'claude-md-auditor',
    'code-edit',
    'code-fix',
    'code-review',
    'coder',
    'commit',
    'curate',
    'diagnose',
    'get-issue',
    'learning',
    'pr-comments',
    'project-state',
    'pull-request',
    'refactor',
    'release',
    'resolver',
    'reviewer',
    'scrutinize',
    'scrutinizer',
    'shepherd',
    'simplifier',
    'simplify',
    'skimmer',
    'synthesizer',
    'tech-debt',
    'tracker',
    'validator',
  ]),
  rules: names([]),
  skills: names([
    'accessibility',
    'agent-teams',
    'ambient-router',
    'apply-feature-kb',
    'apply-knowledge',
    'architecture-patterns',
    'code-smell',
    'codebase-navigation',
    'commit',
    'complexity-patterns',
    'consistency-patterns',
    'core-patterns',
    'database-patterns',
    'debug',
    'debug-orchestration',
    'debug:guided',
    'debug:orch',
    'debug:triage',
    'decisions-format',
    'dependencies-patterns',
    'devflow',
    'devflow-accessibility',
    'devflow-agent-teams',
    'devflow-architecture-patterns',
    'devflow-code-smell',
    'devflow-codebase-navigation',
    'devflow-commit',
    'devflow-complexity-patterns',
    'devflow-consistency-patterns',
    'devflow-core-patterns',
    'devflow-database-patterns',
    'devflow-debug',
    'devflow-dependencies-patterns',
    'devflow-docs-framework',
    'devflow-documentation-patterns',
    'devflow-error-handling',
    'devflow-frontend-design',
    'devflow-git-safety',
    'devflow-git-workflow',
    'devflow-github-patterns',
    'devflow-implementation-patterns',
    'devflow-input-validation',
    'devflow-pattern-check',
    'devflow-performance-patterns',
    'devflow-pull-request',
    'devflow-react',
    'devflow-regression-patterns',
    'devflow-review-methodology',
    'devflow-security-patterns',
    'devflow-self-review',
    'devflow-test-design',
    'devflow-tests-patterns',
    'devflow-typescript',
    'devflow:agent-teams',
    'devflow:ambient-router',
    'devflow:apply-feature-kb',
    'devflow:apply-decisions',
    'devflow:apply-knowledge',
    'devflow:architecture-patterns',
    'devflow:complexity-patterns',
    'devflow:consistency-patterns',
    'devflow:core-patterns',
    'devflow:database-patterns',
    'devflow:debug',
    'devflow:debug-orchestration',
    'devflow:debug:guided',
    'devflow:debug:orch',
    'devflow:debug:triage',
    'devflow:dependencies-patterns',
    'devflow:documentation-patterns',
    'devflow:dream-curation',
    'devflow:dream-decisions',
    'devflow:dream-knowledge',
    'devflow:dream-memory',
    'devflow:explore',
    'devflow:explore:guided',
    'devflow:explore:orch',
    'devflow:explore:triage',
    'devflow:feature-kb',
    'devflow:frontend-design',
    'devflow:git-safety',
    'devflow:git-workflow',
    'devflow:github-patterns',
    'devflow:implement',
    'devflow:implement:guided',
    'devflow:implement:orch',
    'devflow:implement:triage',
    'devflow:implementation-orchestration',
    'devflow:implementation-patterns',
    'devflow:input-validation',
    'devflow:knowledge-persistence',
    'devflow:performance-patterns',
    'devflow:pipeline',
    'devflow:pipeline-orchestration',
    'devflow:pipeline:orch',
    'devflow:plan',
    'devflow:plan-orchestration',
    'devflow:plan:guided',
    'devflow:plan:orch',
    'devflow:plan:triage',
    'devflow:regression-patterns',
    'devflow:release:guided',
    'devflow:release:orch',
    'devflow:release:triage',
    'devflow:research',
    'devflow:research:guided',
    'devflow:research:orch',
    'devflow:research:triage',
    'devflow:resolve',
    'devflow:resolve-orchestration',
    'devflow:resolve:orch',
    'devflow:review',
    'devflow:review-orchestration',
    'devflow:review:guided',
    'devflow:review:orch',
    'devflow:review:triage',
    'devflow:router',
    'devflow:search-first',
    'devflow:security-patterns',
    'devflow:self-review',
    'devflow:sidecar',
    'devflow:test-patterns',
    'docs-framework',
    'documentation-patterns',
    'dream-curation',
    'dream-decisions',
    'dream-knowledge',
    'dream-memory',
    'error-handling',
    'explore',
    'explore:guided',
    'explore:orch',
    'explore:triage',
    'feature-kb',
    'frontend-design',
    'git-safety',
    'git-workflow',
    'github-patterns',
    'go',
    'implement',
    'implement:guided',
    'implement:orch',
    'implement:triage',
    'implementation-orchestration',
    'implementation-patterns',
    'input-validation',
    'java',
    'knowledge-persistence',
    'pattern-check',
    'performance-patterns',
    'pipeline',
    'pipeline-orchestration',
    'pipeline:orch',
    'plan',
    'plan-orchestration',
    'plan:guided',
    'plan:orch',
    'plan:triage',
    'pull-request',
    'python',
    'react',
    'regression-patterns',
    'release:guided',
    'release:orch',
    'release:triage',
    'research',
    'research:guided',
    'research:orch',
    'research:triage',
    'resolve',
    'resolve-orchestration',
    'resolve:orch',
    'review',
    'review-methodology',
    'review-orchestration',
    'review:guided',
    'review:orch',
    'review:triage',
    'router',
    'rust',
    'search-first',
    'security-patterns',
    'self-review',
    'sidecar',
    'test-design',
    'test-driven-development',
    'test-patterns',
    'tests-patterns',
    'typescript',
    'worktree-support',
  ]),
  skillFiles: Object.freeze({
    'devflow:agent-references': names([
      'references/curate/maintain.md',
      'references/learning/maintain.md',
    ]),
    'devflow:git': names([
      'references/tracker/github/create-release.md',
      'references/tracker/github/ensure-pr-ready.md',
      'references/tracker/github/post-wave-report.md',
      'references/tracker/github/setup-task.md',
      'references/tracker/jira/create-release.md',
      'references/tracker/jira/ensure-pr-ready.md',
      'references/tracker/jira/post-wave-report.md',
      'references/tracker/jira/setup-task.md',
      'references/tracker/linear/create-release.md',
      'references/tracker/linear/ensure-pr-ready.md',
      'references/tracker/linear/post-wave-report.md',
      'references/tracker/linear/setup-task.md',
    ]),
    'devflow:review-methodology': names([
      'references/report-template.md',
    ]),
  }),
});

/**
 * The files of {@link RETIRED_SHIPPED} as paths relative to the Claude dir: the command, agent and
 * rule files, and the listed files of a skill folder. A skill folder of `skills` is not a path
 * here, since the install moves it whole.
 */
export function retiredPathSet(): RetiredSet {
  const paths: string[] = [];
  for (const name of RETIRED_SHIPPED.commands) paths.push(`commands/devflow/${name}.md`);
  for (const name of RETIRED_SHIPPED.agents) paths.push(`agents/devflow/${name}.md`);
  for (const name of RETIRED_SHIPPED.rules) paths.push(`rules/devflow/${name}.md`);
  for (const [skill, files] of Object.entries(RETIRED_SHIPPED.skillFiles)) {
    for (const file of files) paths.push(`skills/${skill}/${file}`);
  }
  return createPathSet(paths);
}

/**
 * The hook scripts of turn capture and curation, their libraries, and the old name of
 * dir-lock, under scripts/hooks/. The package does not ship them, and an install removes
 * the copies of an earlier one. The three capture hooks come first: a session that is
 * still open may run one while the removal goes on, and each of them loads the scripts
 * after it.
 */
export const RETIRED_HOOK_SCRIPTS: readonly string[] = [
  'capture-prompt',
  'capture-turn',
  'capture-question',
  'queue-append',
  'ensure-devflow-init',
  'curation-move',
  'curation-lock',
  'lib/curation-move.cjs',
  'lib/curation-store.cjs',
  'lib/decisions-format.cjs',
  'lib/render-decisions.cjs',
  'lib/safe-path.cjs',
  'lib/project-paths.cjs',
];

/**
 * Modules that an earlier release copied beside the HUD, below `~/.devflow/scripts/`. The
 * script copy only adds files, so init removes each of them by name.
 */
export const RETIRED_HUD_MODULES: readonly string[] = [
  'hud/codex-usage.js',
  'hud/components/curation-counts.js',
  'hud/components/learning-counts.js',
  'core/assets.js',
  'core/curation-move-notice.js',
  'core/curation-move-skip.js',
  'core/curation-variants.js',
  'core/evidence-policy.js',
  'core/ledger-root.js',
  'core/mds-variants.js',
  'core/observations.js',
  'core/project-paths.js',
  'core/tracked-areas.js',
];
