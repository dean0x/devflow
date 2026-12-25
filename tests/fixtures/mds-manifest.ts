/**
 * MDS name manifests — the single definition of *which* files the build owns.
 *
 * A count answers "how many?"; these manifests answer "which?". Every assertion
 * site compares against them in both directions, so a rename plus an addition in
 * the same commit cannot stay green.
 *
 * Bidirectional-registry model, mirroring src/core/compliance-compose.ts:20/:36/:50
 * ("every token here must exist in the template; every template token must be
 * listed here"). Every file that imports these manifests, and what each enforces,
 * named here so a reader of the manifest can find its guards:
 *
 *   - tests/build-mds.test.ts
 *       "MDS host discovery"            — hosts and partials on disk, both directions
 *       "expected-command-set guard"    — the dist/commands/*.md output set
 *       "variant manifest"              — the hosts dist/variant-axes.json reports with a curation arm
 *                                         (CURATION_VARIANT_HOSTS) and with a compliance arm
 *                                         (COMPLIANCE_VARIANT_HOSTS), both directions
 *   - tests/build-mds-generator-hosts.test.ts
 *       "printed host/partial counts…"  — the counts the build itself prints
 *       "14 command outputs byte-…"     — the dist/-vs-src/ byte compare is non-vacuous
 *   - tests/packaging.test.ts
 *       Guard 6                         — the same output set, the generator hosts' compiled
 *                                         agents, the curation-off, compliance-off and both-off
 *                                         variants, the variant manifest and the shipped
 *                                         .mds sources, inside the tarball
 *   - tests/curation/curation-variants-build.test.ts
 *       CURATION_VARIANT_HOSTS          — the curation-off files on disk, both directions
 *   - tests/curation/curation-variants-arms.test.ts
 *       CURATION_VARIANT_HOSTS          — the hosts whose compiled body carries an arm, both directions
 *       SETTINGS_BLOCK_HOSTS_CURATION_OFF — the commands that keep the settings block with curation off
 *   - tests/mds-variants.test.ts
 *       "validateOutputName"            — every basename the build owns is accepted by the name rule
 *   - tests/commands/settings-partial.test.ts
 *       SETTINGS_BLOCK_HOSTS            — the compiled commands that carry the settings block
 *   - tests/guards/provider-scope.test.ts
 *       SETTINGS_BLOCK_HOSTS            — the files whose settings-line shape may name every provider
 *
 * Length floors (`>= 10` hosts, `>= 16` partials) are asserted alongside the set-equality in
 * tests/build-mds.test.ts and registered in tests/fixtures/numeric-floors.json.
 * A floor never decreases; a manifest entry may only be added or renamed in step
 * with the file on disk.
 */

import { GIT_OPERATIONS, POSTING_OPS, TRACK_OPERATIONS } from '../../src/core/mds-variants.js';

/** The 9 knowledge-workflow command hosts (src/assets/commands/<name>.mds). */
export const KNOWLEDGE_COMMAND_HOSTS = [
  'bug-analysis',
  'code-review',
  'debug',
  'explore',
  'implement',
  'plan',
  'research',
  'resolve',
  'self-review',
] as const;

/** The release command host (src/assets/commands/release.mds). */
export const RELEASE_COMMAND_HOSTS = ['release'] as const;

/**
 * The command hosts that load decisions behind the CURATION gate: every command host.
 * Each carries a curation arm.
 */
export const DECISIONS_COMMAND_HOSTS: readonly string[] = [
  ...KNOWLEDGE_COMMAND_HOSTS,
  ...RELEASE_COMMAND_HOSTS,
];

/** All 10 command hosts compiled into dist/commands/. */
export const MDS_COMMAND_HOSTS = [
  ...KNOWLEDGE_COMMAND_HOSTS,
  ...RELEASE_COMMAND_HOSTS,
] as const;

/**
 * The 11 partials in src/assets/commands/_partials/, by BASENAME. A partial
 * declares no `output-dir:`, so the build skips it — it is imported by hosts
 * instead. The `_` prefix is the partial convention (and is refused by
 * validateOutputName, so a partial can never become an output filename by
 * accident).
 *
 * Not the whole partial roster: MDS_REFERENCE_PARTIALS below holds the ones that
 * live outside this directory, and ALL_MDS_PARTIALS is the union the build counts.
 */
export const MDS_PARTIALS = [
  '_compliance',
  '_decisions',
  '_docs_root',
  '_evidence_policy',
  '_knowledge',
  '_notes',
  '_plan_contract',
  '_publication',
  '_report_save',
  '_settings',
  '_tracker',
] as const;

/**
 * Partials that live OUTSIDE `src/assets/commands/_partials/`, by repo-relative
 * source path — the same addressing as MDS_REFERENCE_MODULES, and for the same
 * reason: a basename is only unique inside one directory.
 *
 * `_common.mds` holds the lines every tracker module writes
 * identically, including the CLI provider's — the counterpart to `_mcp.mds`,
 * which owns what is shared only by the TOOL-CALL providers. `_steps.mds` holds the
 * provider-neutral step text of the tracker operations that left the Git agent
 * (D-NEUTRAL-STEP-MOVE). `_ops.mds`, `_ops_pr.mds` and `_ops_steps.mds` hold each
 * Git operation's contract and inline steps once (D-OP-CONTRACT-ONCE). MDS 0.4.x
 * took much longer to compile modules with more defines. That cost led to a
 * separate `_steps.mds` and a split of the Git partials by importer.
 * `agents/_partials/_code.mds` holds the text the
 * three Code variants share (D-CODE-VARIANTS), imported by the `code`, `fix` and
 * `refactor` agent hosts. `agents/_partials/_design.mds` holds the text the two Design
 * variants share (D-DESIGN-VARIANTS), imported by the `design` and `architect` agent
 * hosts. `agents/_partials/_completion.mds` owns the shared completion rules and takes
 * each agent's report form and refusals as arguments. These partials declare no
 * `output-dir:`: the build skips them. Only their importers emit their text.
 *
 * This roster is what makes the partial discovery below a repo-wide walk rather
 * than a listing of one directory. A partial parked outside `_partials/` was
 * previously invisible to every assertion here while still being counted by the
 * build, so the printed count and the manifest could disagree with nothing red.
 */
export const MDS_REFERENCE_PARTIALS = [
  'src/assets/mds/tracker/_common.mds',
  'src/assets/mds/tracker/_steps.mds',
  'src/assets/mds/git/_ops.mds',
  'src/assets/mds/git/_setup_task.mds',
  'src/assets/mds/git/_ops_pr.mds',
  'src/assets/mds/git/_ops_steps.mds',
  'src/assets/agents/_partials/_code.mds',
  'src/assets/agents/_partials/_completion.mds',
  'src/assets/agents/_partials/_design.mds',
  'src/assets/agents/_partials/_safety.mds',
] as const;

/**
 * Every partial the build walks past, and therefore the number it prints as
 * "N partial(s) skipped (no output-dir:)". Addressed as repo-relative paths so
 * the two halves compose without a directory being implied.
 */
export const ALL_MDS_PARTIALS: readonly string[] = [
  ...MDS_PARTIALS.map(name => `src/assets/commands/_partials/${name}.mds`),
  ...MDS_REFERENCE_PARTIALS,
];

/**
 * The hosts that adopt `_partials/_tracker.mds` (P2-S9). Named as a set, not a
 * count, for the same reason as every other roster here: a count stays green when
 * one adopter is dropped and another added in the same commit.
 *
 * These are the three commands that either parse issue references out of
 * `$ARGUMENTS` or read a Git-agent Output block — the two things the partial's
 * defines govern. A fourth command that starts doing either must join this list
 * rather than restate the rule inline, which is the divergence P2-S9 removed.
 */
export const TRACKER_PARTIAL_ADOPTERS = [
  'debug',
  'implement',
  'plan',
] as const;

/**
 * The hosts that adopt `_partials/_evidence_policy.mds` (SDLC-evidence PR3b,
 * #362). Named as a set for the same reason as TRACKER_PARTIAL_ADOPTERS.
 *
 * These are the six commands that act on the resolved evidence policy. Each
 * resolves it once per run through `evidence_policy()`, so the invocation and its
 * parse have one authority, and each imports the define rather than restating it.
 */
export const EVIDENCE_POLICY_PARTIAL_ADOPTERS = [
  'bug-analysis',
  'code-review',
  'implement',
  'plan',
  'release',
  'resolve',
] as const;

/**
 * The hosts whose compiled text carries the `_partials/_settings.mds` block (#392,
 * D-SETTINGS-LINE): every command host (10), each expanding
 * `settings_resolve()` exactly once, before the earliest of its consumers. The hosts import the partial themselves,
 * as alias imports; no partial does. Named as a set for the same reason as the rosters
 * above: the provider-scope guard allowlists the block's closed provider set in exactly
 * these files, and tests/commands/settings-partial.test.ts holds the set to the build.
 *
 * The block count (10) and the curation-off count (7) are test-local constants beside
 * their assertions, not manifest rows: a count held here would be a second place to
 * keep in step with this set.
 */
export const SETTINGS_BLOCK_HOSTS = [
  'bug-analysis',
  'code-review',
  'debug',
  'explore',
  'implement',
  'plan',
  'release',
  'research',
  'resolve',
  'self-review',
] as const

/**
 * The hosts whose curation-OFF build still carries the settings block: the ones with
 * a consumer other than curation (a compliance lens, a publication gate or a knowledge
 * write-back). The other three of SETTINGS_BLOCK_HOSTS (bug-analysis, release,
 * research) only read the line for the
 * decisions gate or a Skim spawn, so the block sits inside their curation-on arm.
 * Named as a set; the curation-off count (7) is a test-local constant beside its
 * assertion.
 */
export const SETTINGS_BLOCK_HOSTS_CURATION_OFF = [
  'code-review',
  'debug',
  'explore',
  'implement',
  'plan',
  'resolve',
  'self-review',
] as const

/**
 * Generator hosts: .mds sources outside src/assets/commands/ that compile to a
 * destination other than dist/commands. All are agents:
 * src/assets/agents/{name}.mds → dist/agents/{name}.md. Evaluate has a design arm.
 * The agents that declare curation input, plus Skim, are hosts so the build can
 * produce their curation-off variants. Code is three hosts
 * (D-CODE-VARIANTS): `code`, `fix` and `refactor`, which share
 * `src/assets/agents/_partials/_code.mds`. Design is two hosts (D-DESIGN-VARIANTS):
 * `design` and `architect`, which share `src/assets/agents/_partials/_design.mds`. The rest of the agents stay hand-authored,
 * and an agent never has both an .md and an .mds source.
 */
export const MDS_GENERATOR_HOSTS = [
  'architect',
  'code',
  'debug',
  'design',
  'evaluate',
  'fix',
  'git',
  'harden',
  'knowledge',
  'refactor',
  'research',
  'review',
  'skim',
  'track',
  'triage',
] as const;

/**
 * The hosts whose compiled body carries a curation arm, and therefore have a
 * curation-off variant: each is `<kind>/<name>`, the path under
 * `dist/curation-off/` without its `.md`. Named as a set, not a count, for the
 * same reason as every other roster here: a count stays green when one host
 * loses its arm and another gains one in the same commit.
 *
 * Every command host (10; each loads decisions, or hands them on, behind an arm)
 * and the twelve agent hosts that declare `DECISIONS_CONTEXT` (eleven, the three Code
 * variants and the two Design variants among them) or take the `CURATION` input (Skim). The Curate agent, `curate.md`, is hand-authored
 * and runs only when curation is on, so it has no variant. The assertions over
 * this set hold at every step: the printed variant count and the files under
 * `dist/curation-off/` both equal it in both directions, the packed tarball
 * carries exactly these files, and an arm added without a row (or a row left
 * after its arm goes) turns one of them red.
 */
export const CURATION_VARIANT_HOSTS: readonly string[] = [
  ...DECISIONS_COMMAND_HOSTS.map(h => `commands/${h}`),
  ...[
    'architect',
    'code',
    'debug',
    'design',
    'fix',
    'harden',
    'knowledge',
    'refactor',
    'research',
    'review',
    'skim',
    'triage',
  ].map(h => `agents/${h}`),
];

/** The `dist/curation-off/`-relative file of every host in CURATION_VARIANT_HOSTS. */
export const CURATION_OFF_FILES: readonly string[] = CURATION_VARIANT_HOSTS.map(h => `${h}.md`);

/**
 * The hosts whose compiled body carries a compliance arm, and therefore have a
 * compliance-off variant: each is `<kind>/<name>`, the same spelling as
 * CURATION_VARIANT_HOSTS and the key of the host in `dist/variant-axes.json`. Named
 * as a set for the same reason as the curation roster: a count stays green when one
 * host loses its arm and another gains one in the same commit.
 *
 * The build's variant manifest is asserted against it in both directions
 * (tests/build-mds.test.ts), so an arm added without a row, or a row left after its
 * arm goes, turns that assertion red. A host joins the roster in the commit that adds
 * its first compliance arm.
 */
export const COMPLIANCE_VARIANT_HOSTS: readonly string[] = [
  'agents/git',
  'agents/track',
  'agents/triage',
  'commands/implement',
  'commands/resolve',
  'commands/code-review',
  'commands/bug-analysis',
  'commands/plan',
  'commands/release',
];

/** The `dist/compliance-off/`-relative file of every host in COMPLIANCE_VARIANT_HOSTS. */
export const COMPLIANCE_OFF_FILES: readonly string[] = COMPLIANCE_VARIANT_HOSTS.map(h => `${h}.md`);

/**
 * The hosts whose compiled body carries a tdd arm, and therefore have a tdd-off variant:
 * each is `<kind>/<name>`, the spelling of the other rosters. Two agents have one: the
 * Code agent (its preload of the test-driven-development skill and the test-first
 * wording of its steps 3 and 4) and Triage (its Careful tier says the Code agent works
 * test-first only while tdd is on). Fix and Refactor are not test-first builds and carry
 * no arm. Triage also has a curation and a compliance arm, so it is the one host in all
 * four tdd trees.
 *
 * The build's variant manifest, its printed count, the tdd trees and the packed tarball
 * are asserted against it, so an arm added without a row, or a row left after its arm
 * goes, turns one of them red. A host joins the roster in the commit that adds its first
 * tdd arm.
 */
export const TDD_VARIANT_HOSTS: readonly string[] = ['agents/code', 'agents/triage'];

/** The `dist/tdd-off/`-relative file of every host in TDD_VARIANT_HOSTS. */
export const TDD_OFF_FILES: readonly string[] = TDD_VARIANT_HOSTS.map(h => `${h}.md`);

/** The `dist/curation-tdd-off/`-relative file of every tdd host that also has a curation arm. */
export const CURATION_TDD_OFF_FILES: readonly string[] = TDD_VARIANT_HOSTS
  .filter(h => CURATION_VARIANT_HOSTS.includes(h))
  .map(h => `${h}.md`);

/** The `dist/compliance-tdd-off/`-relative file of every tdd host that also has a compliance arm. */
export const COMPLIANCE_TDD_OFF_FILES: readonly string[] = TDD_VARIANT_HOSTS
  .filter(h => COMPLIANCE_VARIANT_HOSTS.includes(h))
  .map(h => `${h}.md`);

/** The `dist/curation-compliance-tdd-off/`-relative file of every tdd host that has both other arms. */
export const CURATION_COMPLIANCE_TDD_OFF_FILES: readonly string[] = TDD_VARIANT_HOSTS
  .filter(h => CURATION_VARIANT_HOSTS.includes(h) && COMPLIANCE_VARIANT_HOSTS.includes(h))
  .map(h => `${h}.md`);

/** Hosts whose prompts add UI design instructions. */
export const DESIGN_VARIANT_HOSTS: readonly string[] = ['agents/evaluate', 'commands/implement'];

/** Prompt paths in the four design-off trees. */
export const DESIGN_OFF_TREES = [
  ['dist/design-off', DESIGN_VARIANT_HOSTS],
  ['dist/curation-design-off', DESIGN_VARIANT_HOSTS.filter(h => CURATION_VARIANT_HOSTS.includes(h))],
  ['dist/compliance-design-off', DESIGN_VARIANT_HOSTS.filter(h => COMPLIANCE_VARIANT_HOSTS.includes(h))],
  ['dist/curation-compliance-design-off', DESIGN_VARIANT_HOSTS.filter(h => CURATION_VARIANT_HOSTS.includes(h) && COMPLIANCE_VARIANT_HOSTS.includes(h))],
] as const;

/**
 * The generated references whose compiled text carries a compliance arm, and therefore
 * differ between the compliance-on tree (`dist/skills/git/references/`) and the
 * compliance-off tree (`dist/compliance-off/skills/git/references/`): each is a path
 * relative to those roots, such as `pr/check-ci-status.md`. Every other reference the
 * compliance-off install carries is a byte copy of its compliance-on file, because the
 * compliance-off tree is complete (scripts/build-mds.ts).
 *
 * Named as a set, as the host rosters above are, and asserted in both directions
 * (tests/build-mds.test.ts): an arm added without a row, or a row left after its arm
 * goes, turns that assertion red. A reference joins this roster in the commit that adds
 * its first compliance arm.
 */
export const COMPLIANCE_ARMED_REFERENCES: readonly string[] = [
  'decision-markers.md',
  'pr/create-release.md',
  'pr/ensure-pr-ready.md',
  'tracker/github/ensure-traceable-issue.md',
  'tracker/github/fetch-issue.md',
  'tracker/github/gather-release-evidence.md',
  'tracker/github/prepare-task-issue.md',
  'tracker/jira/ensure-traceable-issue.md',
  'tracker/jira/gather-release-evidence.md',
  'tracker/jira/prepare-task-issue.md',
  'tracker/linear/ensure-traceable-issue.md',
  'tracker/linear/gather-release-evidence.md',
  'tracker/linear/prepare-task-issue.md',
];

/**
 * The eight Git operations that post to GitHub or a tracker: a compliance-off install
 * carries no row, loading line or text that names one of them in a command or agent
 * prompt (tests/guards/posting-absence.test.ts). The scan covers the compliance-off
 * build of every host in COMPLIANCE_VARIANT_HOSTS, the curation-on and curation-off
 * build of every command and compiled agent host outside it, and the hand-authored
 * agents. The reference files under `dist/skills/` are outside that scan. A named set,
 * never a count, so an op that moves in or out is a visible edit in POSTING_OPS.
 *
 * The roster has one owner, POSTING_OPS in src/core/mds-variants.ts: it also decides
 * which reference files a compliance-off install omits, so a second list here could
 * drift from it. This is the same array, under the name the tests use.
 */
export const POSTING_OPERATIONS: readonly string[] = POSTING_OPS;
const postingOperationsFor = (roster: readonly string[]): readonly string[] =>
  POSTING_OPERATIONS.filter(op => roster.includes(op));

export const POSTING_OPERATIONS_BY_AGENT = {
  git: postingOperationsFor(GIT_OPERATIONS),
  track: postingOperationsFor(TRACK_OPERATIONS),
} as const;


/**
 * Reference modules: .mds sources under src/assets/mds/ that the build COMPILES,
 * each fanning out into MANY output files instead of one. Six today:
 *   src/assets/mds/tracker/_github.mds  → dist/skills/git/references/tracker/github/*.md
 *     (kind 'fanout' — one file per entry of TRACKER_OPS)
 *   src/assets/mds/tracker/_jira.mds    → dist/skills/git/references/tracker/jira/*.md
 *     (kind 'fanout' — the same TRACKER_OPS roster, which is what makes file-set
 *      parity across providers a compile-time property)
 *   src/assets/mds/tracker/_linear.mds  → dist/skills/git/references/tracker/linear/*.md
 *     (kind 'fanout' — the same roster again; three providers is where the parity
 *      scan stops being vacuous, §8.11)
 *   src/assets/mds/tracker/_mcp.mds     → dist/skills/git/references/tracker/_mcp.md
 *     (kind 'contract' — GENERATION IS GATED on a provider that reaches its
 *      tracker through a tool call being registered. Such a provider is
 *      registered, so the gate is open and this module compiles like any other.
 *      The gate and its roster live in src/core/mds-variants.ts, not here:
 *      MCP_CONTRACT_MODULE / mcpContractIsGenerated decide whether it compiles,
 *      GATED_REFERENCE_MODULE_SOURCES is the roster of modules the gate can hold
 *      back, and deferredReferenceModuleSources() is the subset it holds back for
 *      a given registry.)
 *   src/assets/mds/git/_pr.mds          → dist/skills/git/references/pr/*.md
 *     (kind 'fanout' — one file per entry of PR_HOST_OPS. Under no provider:
 *      pull requests, PR reviews and PR checks stay on GitHub whatever the
 *      issue tracker is, so these are the same eight files for everyone.)
 *   src/assets/mds/git/_references.mds  → dist/skills/git/references/*.md
 *     (kind 'named' — the cross-cutting documents, GIT_CROSS_CUTTING_DOCS)
 *
 * Named by repo-relative source path, not by basename, and deliberately NOT part
 * of ALL_MDS_HOSTS: that roster exists because each of its entries becomes an
 * output FILENAME, and a reference module's filenames come from its operation
 * registry in src/core/mds-variants.ts. `_github` would not even pass
 * validateOutputName — which is the point, and why the two sets are separate
 * rather than one set with an exception.
 *
 * The emitted file set itself is not restated here: it is derived from
 * TRACKER_OPS / PR_HOST_OPS / GIT_CROSS_CUTTING_DOCS in src/core/mds-variants.ts,
 * so there is one roster, not a production copy and a test copy that can drift.
 */
export const MDS_REFERENCE_MODULES = [
  'src/assets/mds/tracker/_github.mds',
  'src/assets/mds/tracker/_jira.mds',
  'src/assets/mds/tracker/_linear.mds',
  'src/assets/mds/tracker/_mcp.mds',
  'src/assets/mds/tracker/_contract.mds',
  'src/assets/mds/tracker/_contract_offgithub.mds',
  'src/assets/mds/git/_pr.mds',
  'src/assets/mds/git/_references.mds',
] as const;

/**
 * The 10 files that must exist in dist/commands/ after a build: one per command
 * host. This is DIST_FILES — deployed-behaviour scope (§14.5). Every command is a
 * compiled host, so no file here is copied rather than compiled.
 */
export const DIST_COMMAND_FILES: readonly string[] = MDS_COMMAND_HOSTS.map(h => `${h}.md`);

/**
 * Every host basename that becomes an output FILENAME: command hosts + generator
 * hosts. Reference modules are excluded by construction — see
 * MDS_REFERENCE_MODULES.
 */
export const ALL_MDS_HOSTS: readonly string[] = [
  ...MDS_COMMAND_HOSTS,
  ...MDS_GENERATOR_HOSTS,
];

/**
 * Total hosts the build DISCOVERS — everything declaring `output-dir:`, which is
 * the number the build prints as "N host(s) to compile:".
 */
export const ALL_DISCOVERED_HOSTS: readonly string[] = [
  ...MDS_COMMAND_HOSTS,
  ...MDS_GENERATOR_HOSTS,
  ...MDS_REFERENCE_MODULES,
];
