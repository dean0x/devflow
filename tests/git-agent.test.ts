/**
 * Static content guards for the Git agent.
 *
 * Pin the Git agent's safety-critical literals so silent edits fail loud.
 * The agent is read through resolveAgentSource, which is dist-preferred: since
 * Phase 1 that means the compiled dist/agents/git.md, the artifact that ships.
 *
 * Guard 6 in registry-integrity.test.ts performs forward/reverse OPERATION-name
 * checking between compiled commands and git.md (build-gated). These guards cover
 * what Guard 6 does not: the specific traceability operations that must exist,
 * load-bearing numeric bounds, the D9 resolution gate, D4 rate-limit backpressure
 * clauses, and dedup marker formats.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { createRequire } from 'module';
import * as path from 'path';
import { skillsDir, rulesDir, commandsDir, compiledSkillRefsDir } from '../src/core/assets.js';
import { getAllAgentNames } from '../src/core/plugins.js';
import { TRACKER_PROVIDER_IDS } from '../src/core/tracker.js';
import {
  VARIANT_MANIFEST_REL_PATH,
  machineVariantKey,
  parseVariantManifest,
  variantOffRelPath,
  type VariantSwitches,
} from '../src/core/curation-variants.js';
import {
  COMPLIANCE_OFF_SKILL_REFS_OUTPUT_DIR,
  SKILL_REFS_OUTPUT_DIR,
  complianceOffOmittedRelPaths,
  installedReferenceManifest,
  TRACKER_GITHUB_OPS,
  GIT_CROSS_CUTTING_DOCS,
  GIT_OPERATIONS,
  PR_HOST_DESTINATION_ROOT,
  PR_HOST_OPS,
  VARIANT_MODULES,
  operationReferenceRel,
} from '../src/core/mds-variants.js';
import { ROOT, resolveAgentSource, resolveVariantOffSource, resolveAllAgents, gitAgentSinkCorpus, gitOperationReferenceCorpus, extractOpSectionFromCorpus, collectUnfencedH2, collectSafetySections, compiledBuilds, loadFile, requireDistFile, walkFiles, isPrHostEntryPath, NAME_FILE_TRAP, NAME_FILE_REMOVAL, WRITE_FAILURE, JUDGE_BY_READING, SHELL_WRITE_PROBES, countShellWritesIntoF, DEFAULT_BRANCH_PROBE, PRODUCER_STATUS_CAPTURE, PRODUCER_NAME_TAIL, GH_FAILED_RULE, NO_PR_CLAUSE, NO_PR_DEFINITION, OTHER_GH_FAILURE_CLAUSE, ORIGIN_HEAD_READ, MAIN_PROBE, MASTER_FALLBACK, DEFAULT_BRANCH_FILL, type CorpusEntry } from './helpers.js';
import { RESOLVE_BASE_SCRIPT } from './evidence/seam.js';
import { COMPLIANCE_ARMED_REFERENCES, POSTING_OPERATIONS } from './fixtures/mds-manifest.js';

/**
 * How many corpus files declare a `## Operation:` section for a TRACKER op: one
 * generated reference per registered provider. The agent body declares none
 * (D-OP-ONE-REF).
 *
 * Derived from the registry rather than typed, because the number moves with a
 * provider and not with anything a reader of this file would think to check. A
 * literal here was correct while GitHub was the only provider and became wrong
 * the moment a second one registered — with a message ("expected exactly 1")
 * that reads as a regression in the extractor rather than as a new provider.
 */
const TRACKER_OP_DECLARING_FILES =
  VARIANT_MODULES.filter(mod => mod.subdir.startsWith('tracker/')).length;

// Dist-preferred resolver — Phase 1 needs zero test edits here when git.md → git.mds
const GIT_AGENT_SOURCE = resolveAgentSource('git');
const GIT_AGENT_PATH = GIT_AGENT_SOURCE.path;

/**
 * Extract the content of a named operation section from a corpus.
 * Thin wrapper around extractOpSectionFromCorpus — kept so callers stay readable.
 * Use mode: 'sole' for single-authority lookups (seam test forward direction),
 * mode: 'union' for sink-class guards (D11 forward/reverse).
 */
function extractOpSection(corpus: CorpusEntry[], opName: string, mode: 'union' | 'sole'): string {
  return extractOpSectionFromCorpus(corpus, opName, { mode }).content;
}

/**
 * The op's section when some corpus file declares it, `''` when none does.
 *
 * For the known-bad probes that drop a tree: an op whose only declaring file was
 * dropped has no section at all, which is exactly the answer those probes want to
 * read, and `extractOpSection` would throw instead of answering.
 */
function extractOpSectionOrEmpty(corpus: CorpusEntry[], opName: string): string {
  try {
    return extractOpSection(corpus, opName, 'union');
  } catch {
    return '';
  }
}

// ── Corpus memos ────────────────────────────────────────────────────────────
//
// `gitAgentSinkCorpus()` and `inlineBodyCorpus()` are pure functions of the
// on-disk tree, and no guard in this file writes to that tree — so within a run
// every call re-reads bytes that cannot have changed. Unmemoised they were built
// 18× and 2× respectively, and the second one re-walks `skills/`, `dist/commands/`
// and `rules/` on top of the sink corpus each time: ~700 redundant synchronous
// reads for one file's worth of guards.
//
// The memo is at MODULE scope on purpose, not inside a `describe`: the fence-aware
// collectors read the corpus from several different blocks, and a per-block memo
// would just multiply the builds it was added to remove. The builders themselves
// live in `tests/helpers.ts` and stay unmemoised there — other test files run in
// their own worker and may want a fresh read (and both take an injectable `root`,
// which a shared cache inside the helper would quietly ignore).
//
// Both accessors hand back the cached value itself. Every reader here is read-only
// — `.map`, `.filter`, `for…of`, a spread into a fresh array — and a reader that
// needs to mutate must copy first, as with any shared fixture.

let sinkCorpusMemo: CorpusEntry[] | undefined;

/** `gitAgentSinkCorpus()`, built once per module. */
function cachedSinkCorpus(): CorpusEntry[] {
  return (sinkCorpusMemo ??= gitAgentSinkCorpus());
}

/**
 * Every operation's single reference for the GitHub provider, and NOTHING else.
 *
 * The corpus for a DETECTION guard — one where the corpus decides WHICH ops are
 * the subject, not merely whether a fixed op can reach a literal. AC-0.6b's
 * remote-I/O sweep is that shape, and the cost is not theoretical: over the full
 * sink corpus an op that is remote-I/O under ONE provider is detected through that
 * provider's mechanics, silently changing the subject of a guard about the
 * operations themselves. A detection guard must therefore see each operation once,
 * in the file the agent tells it to read — widening it to `gitAgentSinkCorpus()`
 * is a blanket widening rather than a classification.
 *
 * The literal-presence guards in this file read the full union on purpose: their
 * op set is fixed by the caller, the corpus only answers whether that op can
 * reach the text, and each is held non-vacuous by `sinkCorpusWithoutPrHost()`.
 */
function operationReferencesCorpus(): CorpusEntry[] {
  return (opReferencesMemo ??= gitOperationReferenceCorpus());
}

let opReferencesMemo: CorpusEntry[] | undefined;

/**
 * A copy of a corpus with one PR-host file's content replaced by `transform`.
 *
 * `corpus` defaults to the sink corpus; a probe whose live guard reads another corpus
 * (the operation references) passes that one, so the seed always edits the corpus the
 * collector reads.
 *
 * Shared by the known-bad probes below that seed a defect into a single
 * `references/pr/{op}.md` entry and drive the live guard's own predicate over
 * the result — the seeding is scaffolding common to both probes, the
 * defect and the predicate are what make each one distinct.
 */
function seedPrHostFile(
  op: string,
  transform: (content: string) => string,
  corpus: CorpusEntry[] = cachedSinkCorpus(),
): CorpusEntry[] {
  return corpus.map(entry =>
    isPrHostEntryPath(entry.path, op)
      ? { path: entry.path, content: transform(entry.content) }
      : entry,
  );
}

/**
 * The sink corpus with the PR-host references removed — the known-bad probe every
 * 'union' guard over a PR-host literal is proven live against.
 *
 * A widening is only honest if dropping what it widened TO turns the guard red.
 * Without this, `mode: 'union'` is indistinguishable from `mode: 'sole'` on a
 * corpus that happens to still contain the literal somewhere, and the per-literal
 * classification collapses into "widen everything until green" — the exact
 * failure that classification exists to forbid.
 *
 * Path-prefix matching on the corpus entry, not a re-read: every entry's `path`
 * is the absolute file it was read from, so the discriminator is the directory
 * the build wrote it to.
 */
function sinkCorpusWithoutPrHost(): CorpusEntry[] {
  return sinkCorpusWithout(`${PR_HOST_DESTINATION_ROOT}/`);
}

/**
 * A corpus entry's path relative to the generated `references/` root, or null
 * for an entry outside it (git.md itself). Separator-normalised.
 */
function referenceRelPath(entryPath: string): string | null {
  const posix = entryPath.replace(/\\/g, '/');
  const at = posix.lastIndexOf('/references/');
  return at === -1 ? null : posix.slice(at + '/references/'.length);
}

/**
 * The sink corpus with every generated reference under `prefix` (relative to the
 * references root, e.g. `pr/` or `tracker/jira/`) removed — the known-bad probe
 * for a literal that moved into that tree. Throws when nothing is dropped: a probe
 * over a tree the build never emitted is vacuous.
 */
function sinkCorpusWithout(prefix: string): CorpusEntry[] {
  const dropped = cachedSinkCorpus().filter(
    entry => !(referenceRelPath(entry.path)?.startsWith(prefix) ?? false),
  );
  if (dropped.length === cachedSinkCorpus().length) {
    throw new Error(
      `sinkCorpusWithout: dropped nothing — no corpus entry sits under references/${prefix}, ` +
      'so every probe built on this helper is vacuous. ' +
      'Run `npm run build` so the generated references exist.',
    );
  }
  return dropped;
}

// ── Inline-body (D11 bypass) scan ───────────────────────────────────────────
//
// A single-line, `--(body|notes)`-only regex reads a shell recipe the way a
// human skims it, not the way a shell parses it: a backslash-continued
// `gh issue create \` … `--body "…"` is ONE command spread over five lines, and
// a body attached to `gh issue close --comment` is a posted body like any other.
// Both escaped the old pattern entirely (#341), so an empty exclusion list meant
// "no offender the regex could see", never "no offender".
//
// Two changes make the scan see the corpus as the shell does:
//   (a) joinContinuations() folds every `\`-newline into a space BEFORE matching,
//       so the unit matched is the command, not the source line;
//   (b) INLINE_BODY_SHAPES names each posting form separately, so an offender
//       reports WHICH shape caught it and a probe can prove each arm live on its
//       own (an unnamed alternation inside one regex cannot say
//       which branch carried the match).

/**
 * Fold shell line-continuations so one command is one string.
 *
 * `\`-newline-indent → a single space: exactly what the shell does before it
 * parses words, and the only reason a `--body` five lines below its `gh` verb is
 * reachable by a single-line pattern at all.
 */
function joinContinuations(text: string): string {
  return text.replace(/\\\n[ \t]*/g, ' ');
}

/**
 * Bounds a match to ONE command: no backtick (a Markdown code span ends the
 * shell context), no newline, and none of `|`, `;`, `&` (a pipe or a chain
 * starts a new command). Without the last three, `gh pr diff … | grep -n` reads
 * as a `gh` invocation carrying a `-n` flag.
 *
 * The three are excluded unconditionally — this class carries no quoting state, so it
 * cuts inside a quoted argument too. What that costs is the last NOT COVERED bullet on
 * `INLINE_BODY_SHAPES` below.
 */
const IN_COMMAND = '[^`\\n|;&]*';

interface InlineBodyShape {
  /** Reported on every offender, so a failure names the form, not just the text. */
  readonly name: string;
  readonly re: RegExp;
}

/**
 * The posting forms that reach a tracker with a body devflow composed.
 *
 * Every entry is a SINK shape (something is published) or a BYPASS shape (a file
 * ref that is not the scrubber's output). The two `unscrubbed-*` entries are
 * strict: only the quoted scrubber variable passes, because `--body-file $X` with
 * any other value posts a file the scrubber never wrote.
 *
 * NOT COVERED, deliberately (an empty offender list proves the WEAKEST of
 * the claims it stacks, so the matcher's edge has to be written down rather than
 * inferred from a green run). `gh` accepts several spellings this table does not
 * read as sinks, each verified absent from the whole scanned corpus at the time it
 * was written:
 *   - the `=` spellings — `--body=…`, `--body-file=…`, `--notes-file=…` (the shapes
 *     require a space or a quote after the flag);
 *   - a quoted API field — `-f 'body=…'`, `-F "body=@…"` (the shapes expect the
 *     `body=` token unquoted);
 *   - `gh api --input file.json`, which posts a whole JSON payload rather than a
 *     named `body` field;
 *   - provider-composed notes — `--generate-notes`, `--notes-from-tag` — which
 *     publish text GitHub wrote, not a body devflow composed, so the scrub has no
 *     input to run on;
 *   - a body flag sitting behind a QUOTED `&`, `|` or `;`. `IN_COMMAND` above excludes
 *     those three characters with no quoting state, so it cuts inside a quoted argument
 *     as readily as between two commands: `gh issue create --title "A & B" --body "x"`
 *     ends at the `&` and matches no shape at all. The remedy is not another row but a
 *     quote-aware bound — one that tracks open quotes across a folded continuation —
 *     and no title, label or notes string in the corpus needs one. False-NEGATIVE
 *     direction: a body posted that way is NOT reported, and this bullet is all that
 *     stands between that and a silent bypass.
 * Each is a non-goal only while nothing ships it. The moment a recipe adopts one,
 * it is a real bypass: add the shape here WITH its own row in the shape-table probe
 * below, in the same commit as the recipe, so the pair is reviewed as one change —
 * never a silent alternation.
 */
const INLINE_BODY_SHAPES: readonly InlineBodyShape[] = [
  // `gh pr create … --body "…"`, `gh issue close … --comment "…"`,
  // `gh release create … --notes "…"`. `[ "]` after the flag keeps `--body-file`
  // and `--notes-file` (hyphen) out.
  {
    name: 'long-flag',
    re: new RegExp(`gh (?:pr|issue|release) [a-z-]+${IN_COMMAND}--(?:body|notes|comment)[ "]`, 'g'),
  },
  // The short spellings of the same three flags. Verb-restricted to the
  // body-carrying subcommands so `gh pr checkout 123 -b my-branch` — where `-b`
  // names a branch, not a body — is not read as a sink.
  {
    name: 'short-flag',
    re: new RegExp(
      `gh (?:pr|issue|release) (?:create|comment|review|close|reopen|edit)\\b${IN_COMMAND}-[bnc] `,
      'g',
    ),
  },
  // `gh api … -f body=…` — the REST form. `-F body=@…` is the file-ref form and
  // is judged by `unscrubbed-api-file` instead, so `@` is excluded here.
  { name: 'api-field', re: /(?:^|[ \t])(?:-f|-F|--field|--raw-field) body=(?!@)/gm },
  // A file ref that is not the scrubber's output. The trailing `[^\s`]` means a
  // prose mention (`--body-file` inside a code span, followed by a backtick) is
  // never a match — only a flag with a real argument is.
  { name: 'unscrubbed-file', re: /--(?:body-file|notes-file) (?!"\$DEVFLOW_(?:BODY|NOTES)")[^\s`]/g },
  { name: 'unscrubbed-api-file', re: /-F body=@(?!"\$DEVFLOW_BODY")[^\s`]/g },
];

/**
 * The hand-authored GitHub references a declared inline-body exception may name:
 * `github-api.md` and `github-posting.md`, which holds the recipes that post.
 * Any other scanned file is outside the exception list.
 */
const GITHUB_HAND_AUTHORED_REFERENCES: readonly string[] = ['github-api.md', 'github-posting.md'];

/** Whether a scanned path is one of `GITHUB_HAND_AUTHORED_REFERENCES`, by file name. */
function isGithubHandAuthoredReference(file: string): boolean {
  return GITHUB_HAND_AUTHORED_REFERENCES.includes(path.basename(file));
}

/**
 * Declared inline-body exceptions in the hand-authored `references/github-api.md`
 * and `references/github-posting.md`, each frozen by the exact text an
 * `INLINE_BODY_SHAPES` entry matches. See D-INLINE-BODY-EXCLUSIONS at the guard's
 * call site.
 *
 * The list is EMPTY: every recipe in those files composes its body to
 * `$DEVFLOW_BODY_RAW`, scrubs it, and posts the scrubbed `$DEVFLOW_BODY` through
 * `--body-file` / `-F body=@`. It stays here because it is the only way to declare
 * an exception, and because both arms below are asserted over it — an offender no
 * entry names is red, and an entry that matches nothing is red. A new exception
 * therefore has to be written down, with the text it excuses, to exist at all.
 */
const KNOWN_GITHUB_API_INLINE_BODIES: readonly string[] = [];

interface InlineBodyOffender {
  readonly file: string;
  /** Which INLINE_BODY_SHAPES entry caught it. */
  readonly shape: string;
  readonly match: string;
}

/** Every shape that fires on a text, after continuations are folded. */
function matchInlineBodyShapes(text: string): { shape: string; match: string }[] {
  const joined = joinContinuations(text);
  const hits: { shape: string; match: string }[] = [];
  for (const shape of INLINE_BODY_SHAPES) {
    for (const match of joined.match(shape.re) ?? []) {
      hits.push({ shape: shape.name, match });
    }
  }
  return hits;
}

/**
 * Named collector (forward arm): offenders that no entry in `known` accounts for.
 *
 * Parameterised on both inputs so the known-bad probe drives the SAME predicate
 * the live assertion does.
 */
function collectUndeclaredOffenders(
  offenders: readonly InlineBodyOffender[],
  known: readonly string[],
): string[] {
  return offenders
    .filter(o => !(isGithubHandAuthoredReference(o.file) && known.includes(o.match)))
    .map(o => `${o.file}: ${o.match}`);
}

/** Named collector (reverse arm): entries of `known` that no offender matches. */
function collectStaleExclusions(
  offenders: readonly InlineBodyOffender[],
  known: readonly string[],
): string[] {
  const seen = new Set(offenders.map(o => o.match));
  return known.filter(entry => !seen.has(entry));
}

/**
 * Named collector: every inline-body form in a corpus.
 *
 * Parameterised on the corpus so the live assertion, the shape probe and the
 * baseline known-bad probe all drive the SAME predicate — the baseline
 * probe in particular needs a second, permanently-known-bad corpus to run it over.
 */
function collectInlineBodyOffenders(corpus: readonly CorpusEntry[]): InlineBodyOffender[] {
  const offenders: InlineBodyOffender[] = [];
  for (const entry of corpus) {
    for (const hit of matchInlineBodyShapes(entry.content)) {
      offenders.push({ file: entry.path, shape: hit.shape, match: hit.match });
    }
  }
  return offenders;
}

interface InlineBodyCorpus {
  readonly corpus: CorpusEntry[];
  /** Agents contributed, for provenance. */
  readonly agents: number;
  /** Generated skill references contributed, for provenance. */
  readonly generated: number;
}

/**
 * The whole installed prompt surface — every file a devflow session can put in
 * front of a model that could teach it to post a body.
 *
 * Scope is the fix #341 asks for: the old scope (git.md ∪ the generated
 * references ∪ skills/git/**) made the Git agent's own neighbourhood the only
 * policed one, and a `gh api … -f body=` recipe in the review-methodology skill
 * was a second publication path outside both the D10 gate and the D11 scrub with
 * nothing looking at it. Agents, commands and rules ship the same way skills do,
 * so they are scanned the same way.
 *
 * Deduped by path — skills/git/** arrives twice (once here, once inside
 * gitAgentSinkCorpus) and a doubled file would double every offender.
 */
function inlineBodyCorpus(): InlineBodyCorpus {
  const byPath = new Map<string, CorpusEntry>();
  const add = (filePath: string, content: string): void => {
    if (!byPath.has(filePath)) byPath.set(filePath, { path: filePath, content });
  };

  const agentSources = resolveAllAgents();
  for (const source of agentSources.values()) add(source.path, source.content);

  const refsRoot = compiledSkillRefsDir();
  let generated = 0;
  for (const entry of cachedSinkCorpus()) {
    if (entry.path.startsWith(refsRoot)) generated++;
    add(entry.path, entry.content);
  }

  for (const file of walkFiles(skillsDir(), f => f.endsWith('.md'))) {
    add(file, readFileSync(file, 'utf-8'));
  }
  for (const file of walkFiles(commandsDir(), f => f.endsWith('.md'), 1)) {
    add(file, readFileSync(file, 'utf-8'));
  }
  for (const file of walkFiles(rulesDir(), f => f.endsWith('.md'), 1)) {
    add(file, readFileSync(file, 'utf-8'));
  }

  return { corpus: [...byPath.values()], agents: agentSources.size, generated };
}

let inlineBodyCorpusMemo: InlineBodyCorpus | undefined;

/** `inlineBodyCorpus()`, built once per module — see the corpus-memo note above. */
function cachedInlineBodyCorpus(): InlineBodyCorpus {
  return (inlineBodyCorpusMemo ??= inlineBodyCorpus());
}

/**
 * The hand-authored reference both exception arms are about, spelled through the
 * same source-tree accessor `collectInlineBodyOffenders` reads it with.
 *
 * The probes below seed offenders at this path so a seed carries the path shape the
 * live collector actually produces — a relative stand-in would exercise the
 * `endsWith` check against a string the guard never sees.
 */
const GITHUB_API_MD_PATH = path.join(skillsDir(), 'git', 'references', 'github-api.md');

/**
 * The hand-authored reference that holds every recipe which posts, spelled the same
 * way. It is installed only with compliance on, so the scan must read it from the
 * source tree: a compliance-off install never carries it.
 */
const GITHUB_POSTING_MD_PATH = path.join(skillsDir(), 'git', 'references', 'github-posting.md');

/**
 * A sibling reference in the same scanned corpus, spelled through the same accessor.
 *
 * The forward collector excuses a declared exception only inside the two hand-authored
 * GitHub references. Seeding an identical match here is what drives that file-scoping half
 * of the predicate — a seed at GITHUB_API_MD_PATH alone can never distinguish it from an
 * unscoped list.
 */
const SIBLING_REFERENCE_MD_PATH = path.join(skillsDir(), 'git', 'references', 'patterns.md');

// ── Decision-marker legend (AC-2.13 / E10) ──────────────────────────────────

/** A legend row defines a label: `| D4 | Degradation contract — … |`. */
const LEGEND_ROW_RE = /^\|\s*(D\d{1,2})\s*\|/gm;

/** A label is REFERENCED as `(D4)`, `(D2, D9)` or `per D11` in prose and tables. */
const LABEL_REFERENCE_RE = /\bD\d{1,2}\b/g;

/** Named collector: the D-labels a text DEFINES in a legend table. */
function collectLegendDefinitions(text: string): Set<string> {
  return new Set([...text.matchAll(LEGEND_ROW_RE)].map(m => m[1]));
}

/**
 * Named collector: the D-labels a text USES.
 *
 * Legend rows are stripped first — a definition is not a use, and counting it as
 * one would make every label trivially "referenced" and the set relation circular.
 */
function collectLabelReferences(text: string): Set<string> {
  const withoutLegendRows = text
    .split('\n')
    .filter(line => !/^\|\s*D\d{1,2}\s*\|/.test(line))
    .join('\n');
  return new Set(withoutLegendRows.match(LABEL_REFERENCE_RE) ?? []);
}

// ── D10 publication-gate scope collectors [DR-20] ───────────────────────────

/** Named collector: every `## Operation:` name declared in a text. */
function collectOpNames(text: string): string[] {
  return (text.match(/## Operation: (\S+)/g) ?? []).map(m => m.replace('## Operation: ', ''));
}

/** The slice of `text` belonging to one operation, ending at the next operation. */
function opSlice(text: string, op: string): string {
  const start = text.indexOf(`## Operation: ${op}`);
  if (start === -1) return '';
  const next = text.indexOf('\n## Operation: ', start + 1);
  return next === -1 ? text.slice(start) : text.slice(start, next);
}

/** Named collector: the operations whose own body names `references/<refName>`. */
function collectOpsNamingReference(text: string, refName: string): string[] {
  return collectOpNames(text).filter(op => opSlice(text, op).includes(`references/${refName}`));
}

/**
 * Named collector: every site in the corpus that carries the `gh repo view`
 * visibility probe, labelled `git.md:<op>` / `git.md:(cross-cutting)` for the
 * agent and by basename for a generated reference.
 */
function collectGhRepoViewSites(corpus: CorpusEntry[]): string[] {
  const PROBE = 'gh repo view';
  const sites: string[] = [];
  for (const entry of corpus) {
    if (entry.path === GIT_AGENT_PATH) {
      const firstOp = entry.content.indexOf('## Operation: ');
      const crossCutting = firstOp === -1 ? entry.content : entry.content.slice(0, firstOp);
      if (crossCutting.includes(PROBE)) sites.push('git.md:(cross-cutting)');
      for (const op of collectOpNames(entry.content)) {
        if (opSlice(entry.content, op).includes(PROBE)) sites.push(`git.md:${op}`);
      }
    } else if (entry.content.includes(PROBE)) {
      sites.push(path.basename(entry.path));
    }
  }
  return sites.sort();
}

// ── P2-S4 cross-cutting detector scan (GAP-03) ──────────────────────────────

interface ProviderDetector {
  /** Reported on every hit, so a failure names the shape, not just the line. */
  readonly label: string;
  readonly pattern: RegExp;
  /** Why this shape is a provider detector — a row without one is a grep, not a rule. */
  readonly justification: string;
}

/**
 * Provider-detector shapes that must not survive in always-loaded text.
 *
 * A regex table with a justification per row — the shape `LOOP_MARKERS` /
 * `PROBE_MARKERS` already use in `tests/guards/capability-hoist.test.ts`.
 *
 * Every row is WORD-BOUNDED, and that is the whole point of the table. Its
 * predecessor was three SUBSTRINGS matched with `line.includes(d)`, and `'gh '` is
 * a substring of `through `, `high `, `enough ` and `although `. Nothing in git.md
 * happens to use one of those words today, so the `toEqual([])` below was green by
 * luck rather than by the property it claims — and a generated reference already
 * ships one ("… reaches GitHub through `$DEVFLOW_BODY`"). The first time prose like
 * that lands in a cross-cutting section the guard goes red for a word that is not a
 * provider detector at all, and the next reader narrows the guard instead of reading
 * the hit.
 *
 * NOT COVERED, deliberately (the matcher's edge is written down rather than
 * inferred from a green run). Each was checked absent from BOTH the live agent's
 * cross-cutting text and the pre-split baseline at the time this table was written:
 *   - the provider's NAME in prose (`GitHub`, `github.com`). Always-loaded text may
 *     say which provider the tracker abstraction resolved to; what it may not carry
 *     is that provider's command surface or its wire signals.
 *   - the uppercase `GH` spelling, and `gh` with no following argument at end of line
 *     (`… then run gh`) — no site spells either, so a row for them would be a shape
 *     with no evidence behind it.
 * Each is a non-goal only while nothing ships it. The moment a cross-cutting line
 * adopts one, add the row here WITH its own row in the detector probe below, in the
 * same commit, so the pair is reviewed as one change.
 */
const PROVIDER_DETECTORS: readonly ProviderDetector[] = [
  {
    label: 'gh-code-span',
    pattern: /`gh`/,
    justification:
      'The CLI named as a bare code span, the way the pre-split D4 degradation clause spelled it ' +
      '("No remote / `gh` unauthenticated / no PR → …"). It carries no argument, so the ' +
      'command-word row cannot see it — the two rows are disjoint by construction and the table ' +
      'needs both.',
  },
  {
    label: 'gh-command-word',
    pattern: /\bgh(?=[ \t])/,
    justification:
      'The CLI invoked, or named, as its own word: `gh repo view --json visibility`, the elided ' +
      '`&& gh …`, and the D1 legend row\'s "a bounded git/gh scan". The leading `\\b` is what ' +
      'separates the command word from the four English words that merely contain `gh `; the ' +
      'lookahead keeps the row to the FLAG-carrying form the substring `\'gh \'` was reaching for, ' +
      'so a code span stays the row above\'s business.',
  },
  {
    label: 'rate-limit-header',
    pattern: /\bX-RateLimit/,
    justification:
      'GitHub\'s rate-limit response headers — the D4 SIGNAL P2-S4 moved into the resolved ' +
      'provider\'s reference while the invariant stayed. Matched as a prefix so ' +
      '`X-RateLimit-Remaining` and any sibling header are both read, `\\b`-bounded so a longer ' +
      'token ending in `X` cannot open the match.',
  },
];

/**
 * Named collector: the CROSS-CUTTING slices of the agent — everything outside a
 * `## Operation:` section. The agent body declares no operation (D-OP-ONE-REF), so
 * that is the whole file: the text every spawn loads whatever provider it resolved —
 * the D4 block, the loading table, the D11 section, the operations table, the marker
 * legend, `## Output`, `## Principles`, `## Core rules` and `## Boundaries`.
 *
 * The section starts come from `collectUnfencedH2` rather than a raw
 * `/^## (.+)$/gm` split. A `## ` line inside an operation's fenced Output template
 * is the literal text that operation PRINTS — not a slice of always-loaded agent
 * text. Splitting on the raw shape reported 21 "cross-cutting sections"
 * for a file that has three, because 18 of them were Output-template headings
 * lifted out of operation bodies: the exact opposite of what this docblock claims
 * to scan, and a corpus that would report an operation's own `gh` line as a
 * cross-cutting detector the moment one appeared under a fenced heading.
 */
function collectCrossCuttingSections(text: string): Array<{ label: string; body: string }> {
  const sections: Array<{ label: string; body: string }> = [];
  const starts = collectUnfencedH2(text).map(h => ({ heading: h.text.slice(3), index: h.index }));
  const firstOp = starts.findIndex(s => s.heading.startsWith('Operation: '));
  if (firstOp === -1) {
    // An agent that declares no operation (D-OP-ONE-REF) is cross-cutting from end to end:
    // the text before its first `## ` heading is the header and every section after it is
    // named on its own, so a new always-loaded section cannot hide inside a longer slice.
    sections.push({ label: '(header)', body: text.slice(0, starts[0]?.index ?? text.length) });
    starts.forEach((start, i) => {
      const end = i + 1 < starts.length ? starts[i + 1].index : text.length;
      sections.push({ label: start.heading, body: text.slice(start.index, end) });
    });
    return sections;
  }
  const head = text.slice(0, starts[firstOp].index);
  sections.push({ label: '(header)', body: head });
  for (let i = 0; i < starts.length; i++) {
    if (starts[i].heading.startsWith('Operation: ')) continue;
    if (starts[i].index < (firstOp === -1 ? text.length : starts[firstOp].index)) continue;
    const end = i + 1 < starts.length ? starts[i + 1].index : text.length;
    sections.push({ label: starts[i].heading, body: text.slice(starts[i].index, end) });
  }
  return sections;
}

/**
 * Named collector: `section [row]: line` sites where a provider detector appears.
 *
 * The matching row is named in the hit, for the same reason `INLINE_BODY_SHAPES`
 * reports which shape caught an offender: a table whose failures cannot say which
 * row fired cannot tell a live row from a dead one.
 */
function collectProviderDetectors(
  sections: ReadonlyArray<{ label: string; body: string }>,
): string[] {
  const hits: string[] = [];
  for (const section of sections) {
    section.body.split('\n').forEach(line => {
      const detector = PROVIDER_DETECTORS.find(d => d.pattern.test(line));
      if (detector) {
        hits.push(`${section.label} [${detector.label}]: ${line.trim().slice(0, 90)}`);
      }
    });
  }
  return hits;
}

/**
 * KNOWN-BAD document for the cross-cutting detector probe.
 *
 * An always-loaded header that names the GitHub CLI and GitHub's own rate-limit
 * headers in its degradation clause, its comment-sink section and its boundaries —
 * the shape the contract/mechanics split had to reach zero from, and the one a
 * provider-neutral agent must never take again. The `## Operation:` section in the
 * middle carries a detector too, deliberately: it is MECHANICS, so the collectors
 * must leave it alone, and a probe with no legitimate detector in it could not say
 * so.
 *
 * Seeded rather than read off disk: the property is that the collectors recognise
 * and LOCATE these shapes, and a whole document kept on disk to carry six lines
 * goes stale the moment the real file moves on.
 */
const CROSS_CUTTING_DETECTOR_SAMPLE = [
  '# Git Agent',
  '',
  '## Degradation (D4)',
  '',
  '- No remote / `gh` unauthenticated / no PR → emit `TRACEABILITY: DEGRADED ({reason})`',
  '- Before each iteration, read `X-RateLimit-Remaining` from the last response header',
  '- Secondary limit (403/429 or `X-RateLimit-Remaining` < 10) → STOP and report THROTTLED',
  '',
  '## Comment-sink scrub (D11)',
  '',
  'Scrub the body, then `&& gh issue comment "$ISSUE" --body-file "$DEVFLOW_BODY"`.',
  '',
  '## Principles',
  '',
  '1. Every operation runs a bounded git/gh scan before it writes anything.',
  '',
  '## Operation: setup-task',
  '',
  'Resolve the issue with gh issue view "$REF" --json title,body — mechanics, not doctrine.',
  '',
  '## Boundaries',
  '',
  '- Never run gh pr merge without an explicit request.',
].join('\n');

/** git.md ∪ every generated reference, joined — mode 'union' at file scope [DR-18]. */
function joinedSinkText(): string {
  return cachedSinkCorpus().map(e => e.content).join('\n');
}

/** Read a generated reference; throws with a build hint rather than returning ''. */
function readGeneratedReference(relPath: string): string {
  const file = path.join(ROOT, 'dist', 'skills', 'git', 'references', ...relPath.split('/'));
  try {
    return readFileSync(file, 'utf-8');
  } catch {
    throw new Error(
      `dist/skills/git/references/${relPath} is absent — run \`npm run build:mds\` first\n` +
      '  (this guard reads a generated reference and cannot be skipped)',
    );
  }
}

// ── Single-authority literal scan (GAP-25) ──────────────────────────────────

/**
 * `dist/agents/git.md ∪ src/assets/skills/git/**` — the text a Git spawn preloads
 * plus every reference it can reach, which is the scope GAP-25's two literal rules
 * are stated over.
 */
function gitAuthorityCorpus(): CorpusEntry[] {
  const corpus: CorpusEntry[] = [resolveAgentSource('git')].map(s => ({
    path: s.path,
    content: s.content,
  }));
  for (const file of walkFiles(path.join(skillsDir(), 'git'), f => f.endsWith('.md'))) {
    corpus.push({ path: file, content: readFileSync(file, 'utf-8') });
  }
  return corpus;
}

/** Named collector: every occurrence of a literal in a corpus, with its file. */
function collectLiteralOccurrences(corpus: CorpusEntry[], literal: string): string[] {
  const hits: string[] = [];
  for (const entry of corpus) {
    entry.content.split('\n').forEach((line, index) => {
      if (line.includes(literal)) hits.push(`${entry.path}:${index + 1}`);
    });
  }
  return hits;
}

/**
 * KNOWN-BAD posting recipes — the corpus the D11 inline-body probe runs over.
 *
 * Eighteen command lines, byte-exact, each of which posts a body devflow composed
 * without sending it through the scrubber first. They are quoted rather than
 * synthesised: every one is a recipe devflow itself shipped before the D11 gate
 * landed, so the shapes are the ones a real author really wrote, and the probe
 * proves the collector's RECALL against them without the fix ever being un-landed
 * to show red.
 *
 * This is a probe corpus, never a specimen of anything current: the live arms read
 * `cachedInlineBodyCorpus()`, and nothing here is on disk anywhere else. Kept as
 * lines rather than as whole documents because one line is all each of them
 * contributes — a collector is proven by the shapes it must report, not by the
 * word count around them.
 */
const UNSCRUBBED_POSTING_SAMPLES: readonly string[] = [
  'gh api  -X POST  "repos/${OWNER}/${REPO}/pulls/${PR_NUMBER}/comments"  -f body="$COMMENT_BODY"  -f commit_id="$HEAD_SHA"  -f path="$FILE_PATH"  -F line=$LINE_NUMBER  -f side="RIGHT"',
  'gh issue create  --title "Bug: Login fails for SSO users"  --label "bug,priority-high"  --assignee "username"  --body "$(cat <<\'EOF\'',
  'gh issue comment $TECH_DEBT_ISSUE --body "$new_item"',
  'gh issue close $old_issue --comment "## Archived',
  'TECH_DEBT_ISSUE=$(gh issue create  --title "Tech Debt Backlog"  --label "tech-debt"  --body "Continued from #${old_issue}',
  'gh issue comment $old_issue --body "**Continued in:** #${TECH_DEBT_ISSUE}"',
  'gh release create "v${version}"  --title "v${version}"  --notes "$changelog"',
  'gh release create "v${VERSION}"  --title "v${VERSION} - ${RELEASE_TITLE}"  --notes-file CHANGELOG.md  ./dist/*.tar.gz ./dist/*.zip',
  'gh pr create --title "Add user authentication" --body "$(cat <<\'EOF\'',
  'gh pr create --draft --title "WIP: Feature X" --body "Work in progress, not ready for review"',
  'gh pr review $PR_NUMBER --approve --body "LGTM! Tested locally and all checks pass."',
  'gh pr review $PR_NUMBER --request-changes --body "$(cat <<\'EOF\'',
  'PR_NUMBER=$(gh pr create --title "..." --body "..." --json number -q \'.number\')',
  'gh api -X POST "repos/.../pulls/${PR}/comments" -f body="Comment" -f path="file.ts"',
  'gh api -X POST "repos/.../pulls/${PR}/comments" -f body="Issue" -f path="$file"',
  'gh pr create --title "WIP: Feature" --body "Not ready yet"',
  '\' -f threadId="$THREAD_ID" -f body="$REPLY_BODY"',
  'gh release create "v${VERSION}" --title "v${VERSION}" --notes "$NOTES"',
];

/** The known-bad posting recipes as a corpus the shared collectors accept. */
function unscrubbedPostingCorpus(): CorpusEntry[] {
  return UNSCRUBBED_POSTING_SAMPLES.map((content, index) => ({
    path: `known-bad/unscrubbed-posting-${index + 1}`,
    content,
  }));
}

/**
 * KNOWN-BAD rate-limit recipes — three `sleep 60` sites, byte-exact.
 *
 * Same provenance and the same job as the posting samples above: D4 says STOP the
 * fan-out and report THROTTLED, and these are the three lines that said wait
 * instead. The GAP-25 rule below is an absence assertion, so it is green over a
 * corpus the collector can no longer read; this is what keeps it honest.
 */
const RATE_LIMIT_SLEEP_SAMPLES: readonly string[] = [
  'if [ "$REMAINING" -lt 10 ]; then sleep 60; fi',
  '        sleep 60',
  '            sleep 60',
];

/** The known-bad rate-limit recipes as a corpus the shared collectors accept. */
function rateLimitSleepCorpus(): CorpusEntry[] {
  return RATE_LIMIT_SLEEP_SAMPLES.map((content, index) => ({
    path: `known-bad/rate-limit-sleep-${index + 1}`,
    content,
  }));
}

/** A provider's generated setup-task reference, wherever the build root is. */
const PROVIDER_SETUP_TASK_PATH = /[\\/]tracker[\\/][a-z]+[\\/]setup-task\.md$/;

/**
 * Collect conventions-commit placement violations from a corpus.
 *
 * Pins, so the conventions commit lands on the feature branch and a missing batch ref is
 * reported rather than dropped:
 *   (a) setup-task step 4b commits `.devflow/conventions.md` after branch creation. The step is
 *       provider-neutral text that moved out of git.md into EVERY provider's setup-task reference
 *       (D-NEUTRAL-STEP-MOVE), so it is read per provider reference from the sink corpus — mode
 *       'union' at the call site, each provider's section checked on its own so one provider
 *       losing the step cannot hide behind the others. The Output trailer that names
 *       `CONVENTIONS_COMMIT` is in the operation's contract block and is read in 'sole' mode.
 *   (b) learn-conventions contains NO `commit --only` — the commit has moved to setup-task step 4b
 *       (end state only; the old **Commit (non-blocking):** block must not reappear).
 *   (c) fetch-issues-batch reports `NOT_FOUND ({refs})` and strips #-prefixed refs before parsing.
 *   (d) fetch-issue strips #-prefixed refs in step 1 before the numeric/text branch.
 *
 * Two corpora, because the four arms ask two different questions (DR-18):
 *
 *   contractCorpus — the operation references, one file per operation for the GitHub
 *     provider. Arms (a), (c) and (d) read the operation's Input/Output declaration and
 *     its inline steps, which are in the one reference a spawn reads to run it
 *     (D-OP-ONE-REF). Every provider's reference carries a `## Operation: X` anchor, so
 *     a sink-wide corpus makes each of these lookups match more than once and 'sole'
 *     throws by design; the contract corpus keeps one file per operation.
 *
 *   sinkCorpus — git.md ∪ every generated reference. Arm (b) is a NEGATIVE check
 *     ("no commit --only anywhere in learn-conventions"), and a negative check
 *     narrowed to one file would go blind the moment the text moves. It stays wide on
 *     purpose.
 *
 * Missing op = violation, never a silent pass.
 */
function collectConventionsCommitPlacementViolations(
  contractCorpus: CorpusEntry[],
  sinkCorpus: CorpusEntry[],
): string[] {
  const violations: string[] = [];

  if (contractCorpus.length === 0 || sinkCorpus.length === 0) {
    violations.push('corpus is empty — cannot verify any operation');
    return violations;
  }

  // Helper: extract a section; a missing op is a violation, not an unhandled throw.
  function getSection(
    corpus: CorpusEntry[],
    opName: string,
    mode: 'union' | 'sole',
  ): string | null {
    try {
      return extractOpSectionFromCorpus(corpus, opName, { mode }).content;
    } catch {
      violations.push(`operation '${opName}' not found in corpus — cannot verify placement`);
      return null;
    }
  }

  // ── (a) setup-task ─────────────────────────────────────────────────────────
  // The Output trailer names the skip reasons and is part of the contract block: sole mode,
  // the operation's one reference is the single authority for the contract.
  const setupTask = getSection(contractCorpus, 'setup-task', 'sole');
  if (setupTask !== null && !setupTask.includes('CONVENTIONS_COMMIT: skipped (no branch)')) {
    violations.push(
      'setup-task: missing "CONVENTIONS_COMMIT: skipped (no branch)" in the Output trailer — ' +
      'the caller must be told when step 4 left HEAD on the base branch',
    );
  }

  // The steps themselves moved into each provider's setup-task reference. Mode 'union' over the
  // sink corpus, one provider reference at a time: the sections are read through the same
  // extractor, but each is checked alone so a provider that lost the step is named.
  const providerSetupRefs = sinkCorpus.filter(entry => PROVIDER_SETUP_TASK_PATH.test(entry.path));
  if (providerSetupRefs.length === 0) {
    violations.push(
      'setup-task: no provider reference declares the operation in the corpus — the conventions commit ' +
      'steps moved out of git.md and cannot be verified from git.md alone',
    );
  }
  for (const ref of providerSetupRefs) {
    const label = `setup-task (${path.basename(path.dirname(ref.path))})`;
    const section = getSection([ref], 'setup-task', 'union');
    if (section === null) continue;
    if (!section.includes('commit --only -m "docs(devflow): record project conventions" -- .devflow/conventions.md')) {
      violations.push(
        `${label}: missing 'commit --only -m "docs(devflow): record project conventions" -- .devflow/conventions.md' — ` +
        'conventions commit must happen in setup-task step 4b, not inside learn-conventions',
      );
    }
    if (!section.includes('CONVENTIONS_COMMIT: skipped (no branch)')) {
      violations.push(
        `${label}: missing "CONVENTIONS_COMMIT: skipped (no branch)" — ` +
        'step 4b must guard against a detached/base HEAD before committing',
      );
    }
    // 4b. step must appear AFTER the git checkout -b line, in the same reference.
    const lines = section.split('\n');
    const checkoutIdx = lines.findIndex(l => l.includes('git checkout -b "$DEVFLOW_BRANCH"'));
    const step4bIdx = lines.findIndex(l => /^\s*4b\./.test(l));
    if (step4bIdx === -1) {
      violations.push(
        `${label}: "4b." step is absent — conventions commit step must be present in setup-task, ` +
        'immediately after the git checkout -b step',
      );
    } else if (checkoutIdx === -1) {
      violations.push(
        `${label}: "git checkout -b \\"$DEVFLOW_BRANCH\\"" line not found — ` +
        'cannot verify that 4b. appears after branch creation',
      );
    } else if (step4bIdx <= checkoutIdx) {
      violations.push(
        `${label}: "4b." step appears at or before the git checkout -b line — ` +
        'conventions commit must happen AFTER branch creation so it lands on the feature branch',
      );
    }
  }

  // ── (b) learn-conventions ──────────────────────────────────────────────────
  // Sink-wide on purpose: this arm is a NEGATIVE check, and a negative check
  // narrowed to git.md goes blind the moment the body moves into a reference.
  const learnConventions = getSection(sinkCorpus, 'learn-conventions', 'union');
  if (learnConventions !== null && learnConventions.includes('commit --only')) {
    violations.push(
      'learn-conventions: contains "commit --only" — the conventions commit must not be inside ' +
      'learn-conventions; it belongs in setup-task step 4b so it lands on the feature branch',
    );
  }

  // ── (c) fetch-issues-batch ─────────────────────────────────────────────────
  // sole mode: the operation's one reference is the single authority.
  const fetchBatch = getSection(contractCorpus, 'fetch-issues-batch', 'sole');
  if (fetchBatch !== null) {
    if (!fetchBatch.includes('NOT_FOUND ({refs})')) {
      violations.push(
        'fetch-issues-batch: missing "NOT_FOUND ({refs})" — null GraphQL aliases must be reported, ' +
        'never silently dropped; the batch must never abort on a single missing ref',
      );
    }
    if (!fetchBatch.includes('Strip a leading `#`')) {
      violations.push(
        'fetch-issues-batch: missing "Strip a leading `#`" — #-prefixed references must be normalised ' +
        'before parsing so #42 takes the numeric path, not the search path',
      );
    }
  }

  // ── (d) fetch-issue ────────────────────────────────────────────────────────
  // sole mode: the operation's one reference is the single authority.
  const fetchIssue = getSection(contractCorpus, 'fetch-issue', 'sole');
  if (fetchIssue !== null) {
    if (!fetchIssue.includes('Strip a leading `#`')) {
      violations.push(
        'fetch-issue: missing "Strip a leading `#`" in step 1 — #-prefixed references must be ' +
        'normalised before the numeric/text branch so #42 fetches directly, not as a search term',
      );
    }
  }

  return violations;
}

describe('git agent — static content guards', () => {
  // `content` is the agent body (shared rules, loading table, D11); `soleCorpus` is the
  // operation references for the GitHub provider — one file per operation, the file the
  // agent tells a spawn to read (D-OP-ONE-REF). An operation's Input, degradation notes,
  // Output template and steps are in that one file, so a 'sole' lookup in it is the
  // single-authority lookup for the operation.
  let content: string;
  let soleCorpus: CorpusEntry[];

  beforeAll(() => {
    content = GIT_AGENT_SOURCE.content;
    soleCorpus = operationReferencesCorpus();
  });

  // ── Guard 0: Non-vacuousness ────────────────────────────────────────────────

  it('file is non-empty', () => {
    expect(content.length, `${GIT_AGENT_PATH} is empty`).toBeGreaterThan(0);
  });

  // ── Guard 1: Required traceability operation sections exist ─────────────────
  //
  // Guard 6 in registry-integrity.test.ts cross-checks OPERATION: names in
  // compiled commands against ## Operation: headings in git.md (build-gated).
  // This guard checks the source file directly without requiring a build, and
  // asserts a specific enumerated set of traceability operations.

  const REQUIRED_OPS: readonly string[] = [
    'learn-conventions',
    'fetch-review-threads',
    'resolve-review-threads',
    'ensure-traceable-issue',
    'check-merge-readiness',
    'post-review-summary',
    'post-resolution-summary',
    'backlink-shipped-issues',
    'gather-release-evidence',
    'setup-task',
    'validate-branch',
    'check-ci-status',
    'manage-debt',
    'create-release',
    // Wired live from plan.mds Gate 0 (single-issue and multi-issue fetch paths) — AC-0.11
    'fetch-issue',
    'fetch-issues-batch',
    // #363 (PR4): splices the test-plan block into the PR body and posts the
    // SHA-keyed evidence comment — remote I/O on both sinks.
    'update-pr-evidence',
    // #364 (PR5): adds each shipped issue to the release's tracker marker — a
    // milestone, fixVersion or label write per provider, and no posted body.
    'associate-release',
  ];

  for (const op of REQUIRED_OPS) {
    it(`operation section exists: ## Operation: ${op}`, () => {
      // Throws when the operation's one reference carries no such anchor.
      expect(
        extractOpSection(soleCorpus, op, 'sole'),
        `${op}'s reference is missing "## Operation: ${op}" — silent removal breaks the traceability contract`,
      ).toContain(`## Operation: ${op}`);
    });
  }

  it('the agent body declares no operation section (AC-101)', () => {
    // The operation text lives in the references. A `## Operation:` heading in git.md
    // would be a second copy of an operation every spawn pays for.
    expect(
      collectOpNames(content),
      'the Git agent body holds an operation section — an operation belongs in its one reference',
    ).toEqual([]);
  });

  // ── Guard 2: Load-bearing numeric bounds ────────────────────────────────────

  it('post-review-summary: 60000-char comment cap is present', () => {
    // Mode 'union' [DR-18]: the compose step that states the cap lives in
    // references/pr/post-review-summary.md, so the pin reads the op's union
    // section (the mode is named at the call site).
    const sec = extractOpSection(cachedSinkCorpus(), 'post-review-summary', 'union');
    expect(
      sec,
      'post-review-summary: missing 60000-char cap — GitHub rejects > 65536 chars; 4xx silent-skip would hide the failure',
    ).toContain('60000');
  });

  it('post-review-summary: 60000-char cap known-bad probe — dropping the PR-host tree loses it', () => {
    // The union read above is only honest if the operation is gone from the
    // narrower corpus. If this ever finds a section, the operation (and its cap)
    // came back outside the PR-host reference — git.md or a second tree — and the
    // guard should be re-classified 'sole', not left widened.
    expect(
      extractOpSectionOrEmpty(sinkCorpusWithoutPrHost(), 'post-review-summary'),
      'the 60000 cap must live ONLY in the PR-host reference — a second copy anywhere else is a ' +
      'second authority on the same bound',
    ).not.toContain('60000');
  });

  it('post-resolution-summary: 60000-char comment cap is present', () => {
    // Mode 'union' [DR-18] — the compose step lives in the PR-host reference, as
    // for the sibling summary op above.
    const sec = extractOpSection(cachedSinkCorpus(), 'post-resolution-summary', 'union');
    expect(
      sec,
      'post-resolution-summary: missing 60000-char cap',
    ).toContain('60000');
  });

  it('post-resolution-summary: 60000-char cap known-bad probe — dropping the PR-host tree loses it', () => {
    expect(
      extractOpSectionOrEmpty(sinkCorpusWithoutPrHost(), 'post-resolution-summary'),
      'the 60000 cap must live ONLY in the PR-host reference',
    ).not.toContain('60000');
  });

  it('manage-debt: 60000-char archive threshold is present (AC-0.12)', () => {
    // Union corpus: the pin follows the text when Phase 2 moves manage-debt
    // mechanics into compiled reference files under dist/skills/git/references/.
    // Floor must stay ≥ 60000 — reducing the threshold silently allows oversized
    // archives that exceed GitHub's comment limit.
    const sec = extractOpSection(cachedSinkCorpus(), 'manage-debt', 'union');
    expect(
      sec,
      'manage-debt: missing 60000-char archive threshold — must be pinned before Phase 2 moves the mechanics',
    ).toContain('60000');
  });

  it('backlink-shipped-issues: ≤50 issues processing bound is present', () => {
    const sec = extractOpSection(soleCorpus, 'backlink-shipped-issues', 'sole');
    expect(
      sec,
      'backlink-shipped-issues: missing ≤50 issues bound — unbounded posting violates D4 rate contract',
    ).toMatch(/≤50/);
  });

  it('resolve-review-threads: ≤50 threads processing bound is present', () => {
    // Mode 'union' [DR-18]: the bounded loop lives in
    // references/pr/resolve-review-threads.md. A bare `/≤50/` would be met by the
    // op's `**Output:**` enum in git.md alone (its TRUNCATED arm spells `≤50`), so
    // it would pin an output label and stay green with the loop's bound gone. The
    // guard pins the loop's own sentence instead, which only the PR-host half
    // carries — the probe below holds it there.
    const sec = extractOpSection(cachedSinkCorpus(), 'resolve-review-threads', 'union');
    expect(
      sec,
      'resolve-review-threads: missing the ≤50 loop bound — unbounded mutation calls violate the GitHub rate contract',
    ).toContain('sequentially, ≤50, 1s between operations');
  });

  it('resolve-review-threads: ≤50 bound known-bad probe — the loop text is in the PR-host tree', () => {
    // Dropping the PR-host tree must lose the loop's statement of the bound, or
    // the live arm above could be met by a copy elsewhere. The Output enum is
    // allowed to keep the `≤50` token; the loop sentence is not.
    expect(
      extractOpSectionOrEmpty(sinkCorpusWithoutPrHost(), 'resolve-review-threads'),
      'the bounded-loop statement must live in the PR-host reference — if another file still ' +
      'carries it, re-classify this guard rather than leaving it widened',
    ).not.toContain('sequentially, ≤50, 1s between operations');
  });

  // AC-0.3 named these three assertions as Guard 2's pinning test for
  // fetch-issues-batch, but they were never written: the only occurrences of
  // ≤50 / TRUNCATED / "## Issues Batch" under tests/ were inside the golden
  // fixtures, which are data. The golden pins them transitively via whole-file
  // byte equality; these give the bound its own named failure instead.

  it('fetch-issues-batch: ≤50 issues processing bound is present (AC-0.3)', () => {
    const sec = extractOpSection(soleCorpus, 'fetch-issues-batch', 'sole');
    expect(
      sec,
      'fetch-issues-batch: missing 50-issue bound — an unbounded batch fetch can exhaust the GraphQL rate budget',
    ).toMatch(/at most 50|≤50|first 50/);
  });

  it('fetch-issues-batch: TRUNCATED ({n} not processed) overflow report is present (AC-0.3)', () => {
    const sec = extractOpSection(soleCorpus, 'fetch-issues-batch', 'sole');
    expect(
      sec,
      'fetch-issues-batch: missing "TRUNCATED ({n} not processed)" — without it a truncated batch ' +
      'is reported as complete and the caller plans against issues that were never fetched',
    ).toContain('TRUNCATED ({n} not processed)');
  });

  it('fetch-issues-batch: "## Issues Batch ({n} issues)" output header is present (AC-0.3)', () => {
    // Op-scoped: the header is a `## ` line inside this op's Output fence, and a
    // fenced heading is payload rather than a section boundary, so the
    // assertion pins the header to the operation that renders it rather than to
    // the file as a whole.
    const sec = extractOpSection(soleCorpus, 'fetch-issues-batch', 'sole');
    expect(
      sec,
      'fetch-issues-batch: missing "## Issues Batch ({n} issues)" output header — plan.mds Gate 0 ' +
      'parses the batch response by this heading',
    ).toContain('## Issues Batch ({n} issues)');
  });

  it('fetch-issues-batch: issues are fetched in a single GraphQL query, not N REST calls [DR-07]', () => {
    // Mode 'union' [DR-18]: P2-S6 moved the batch query itself — the one genuinely
    // GitHub-specific step of this op — into the generated fetch-issues-batch
    // reference, so the pin follows the text (GAP-21). The literals are unchanged;
    // only the corpus widened. The op's provider-neutral contract (the `#`-strip, the
    // ≤50 bound, TRUNCATED and NOT_FOUND) stays in git.md and is still pinned in
    // 'sole' mode by the assertions above and by arm (c) of the conventions collector.
    const sec = extractOpSection(cachedSinkCorpus(), 'fetch-issues-batch', 'union');
    expect(
      sec,
      'fetch-issues-batch: missing the single-GraphQL-query mechanic — a per-issue loop reintroduces ' +
      'the N-call rate exposure the A1 rewrite removed',
    ).toContain('gh api graphql');
    expect(
      sec,
      'fetch-issues-batch: the "single" GraphQL query wording is load-bearing [DR-07]',
    ).toMatch(/\*\*single\*\* GraphQL query|single GraphQL query/);
  });

  it('fetch-review-threads: ≤2-page / 100-thread GraphQL bound is present', () => {
    // Mode 'union' [DR-18]: step 1 — which states the bound — and the cursor trap
    // that makes it real live in references/pr/fetch-review-threads.md. The op's
    // purpose line in git.md says "bounded: ≤2 pages of 50", which a loose
    // `/2 pages of 50/` would accept alone, so the guard pins the step's own
    // `bounds:` wording and the trap; the probe below holds both in the PR-host half.
    const sec = extractOpSection(cachedSinkCorpus(), 'fetch-review-threads', 'union');
    expect(
      sec,
      'fetch-review-threads: missing ≤2-page / 100-thread GraphQL bound — unbounded pagination can exhaust rate limits',
    ).toMatch(/bounds: ≤2 pages of 50 \(100 max\)/);
    expect(
      sec,
      'fetch-review-threads: missing the cursor-correctness trap — without it the ≤2-page bound ' +
      'yields page 1 twice instead of 100 distinct threads',
    ).toContain('Cursor correctness trap');
  });

  it('fetch-review-threads: ≤2-page bound known-bad probe — the cursor trap is in the PR-host tree', () => {
    const withoutPrHost = extractOpSectionOrEmpty(sinkCorpusWithoutPrHost(), 'fetch-review-threads');
    expect(
      withoutPrHost,
      'the step-1 bound must live with the step, in the PR-host reference — a copy elsewhere would ' +
      'meet the live arm without it',
    ).not.toMatch(/bounds: ≤2 pages of 50/);
    expect(
      withoutPrHost,
      'the cursor-correctness trap is what makes the ≤2-page bound yield 100 DISTINCT threads; ' +
      'it must live with the step, in the PR-host reference',
    ).not.toContain('Cursor correctness trap');
  });

  // Guard 2's four learn-conventions bound pins read the MOVED copy.
  //
  // P2-S5 cut 1 moved this op's `**Process:**` block into the generated
  // references/learn-conventions.md, which carries its own `## Operation:
  // learn-conventions` anchor (arm (b) of the conventions collector needs that
  // anchor to keep seeing the moved body). Mode is therefore 'union' [DR-18] over
  // the sink corpus at all four sites, in the same commit that moved the text
  // (GAP-21) and with every literal unchanged. 'sole' is not available here: the
  // anchor now matches in two corpus files by design, and 'sole' throws on that.
  it('learn-conventions: branch scan bound (head -50) is present', () => {
    const sec = extractOpSection(cachedSinkCorpus(), 'learn-conventions', 'union');
    expect(
      sec,
      'learn-conventions: missing branch scan bound "head -50"',
    ).toContain('head -50');
  });

  it('learn-conventions: tag scan bound (head -20) is present', () => {
    const sec = extractOpSection(cachedSinkCorpus(), 'learn-conventions', 'union');
    expect(
      sec,
      'learn-conventions: missing tag scan bound "head -20"',
    ).toContain('head -20');
  });

  it('learn-conventions: merged-PR scan bound (--limit 30) is present', () => {
    const sec = extractOpSection(cachedSinkCorpus(), 'learn-conventions', 'union');
    expect(
      sec,
      'learn-conventions: missing merged-PR scan bound "--limit 30"',
    ).toContain('--limit 30');
  });

  it('learn-conventions: rev-list --max-count=200 integration-branch bound is present', () => {
    const sec = extractOpSection(cachedSinkCorpus(), 'learn-conventions', 'union');
    expect(
      sec,
      'learn-conventions: missing "--max-count=200" rev-list bound for integration-branch candidate scoring',
    ).toContain('--max-count=200');
  });

  // ── Guard 3: D9 resolution gate ─────────────────────────────────────────────

  it('D9: resolveReviewThread requires VERIFICATION_STATUS == PASS AND verdict FIXED AND commit_sha non-empty', () => {
    const sec = extractOpSection(soleCorpus, 'resolve-review-threads', 'sole');
    expect(
      sec,
      'D9 gate: must state "ONLY when VERIFICATION_STATUS == PASS AND verdict == FIXED AND commit_sha non-empty" — this is the single authority for thread resolution',
    ).toContain('ONLY when VERIFICATION_STATUS == PASS AND verdict == FIXED AND commit_sha non-empty');
  });

  it('D9: FALSE_POSITIVE verdict is reply-only (no resolveReviewThread)', () => {
    const sec = extractOpSection(soleCorpus, 'resolve-review-threads', 'sole');
    expect(
      sec,
      'D9 gate: FALSE_POSITIVE must be reply-only — reviewers retain control over closing their own threads',
    ).toMatch(/FALSE_POSITIVE.*reply.only/s);
  });

  it('D9: BY_DESIGN verdict is reply-only (no resolveReviewThread)', () => {
    const sec = extractOpSection(soleCorpus, 'resolve-review-threads', 'sole');
    expect(
      sec,
      'D9 gate: BY_DESIGN must be reply-only — reviewers retain control over closing their own threads',
    ).toMatch(/BY_DESIGN.*reply.only/s);
  });

  it('D9: ESCALATED, and every non-PASS verification status, is reply-only', () => {
    // The gate's condition table was the only other place these three rows were
    // spelled; it was removed from the agent as a restatement of the sentence the
    // pins above read (#358), so the sentence now carries them alone.
    const sec = extractOpSection(soleCorpus, 'resolve-review-threads', 'sole');
    expect(
      sec,
      'D9 gate: ESCALATED threads and FAILED/SKIPPED verification must stay reply-only',
    ).toContain('ESCALATED, FAILED, and SKIPPED are always reply-only');
  });

  // ── Guard 4: D4 rate-limit backpressure clauses ─────────────────────────────

  it('D4: secondary rate limit triggers STOP', () => {
    expect(
      content,
      'D4: secondary rate limit must trigger STOP — "never continue into an active rate limit" is a safety invariant that protects GitHub\'s penalty window',
    ).toMatch(/[Ss]econdary rate limit.*STOP/s);
  });

  it('D4: secondary rate limit triggers THROTTLED report', () => {
    expect(
      content,
      'D4: secondary rate limit must produce a THROTTLED report — callers need the remaining-items count',
    ).toContain('THROTTLED');
  });

  // The two threshold pins follow the moved text [DR-18]. P2-S4 relocated both
  // rate-limit SIGNALS out of the always-loaded D4 block and into the resolved
  // provider's reference (GAP-03); the thresholds themselves are unchanged, so the
  // literals below are untouched and only the corpus widened — mode 'union' over
  // git.md ∪ the generated references. Scanning git.md alone would pin a number
  // that is not stated there.
  it('D4: X-RateLimit-Remaining < 10 is the full-STOP threshold', () => {
    expect(
      joinedSinkText(),
      'D4: X-RateLimit-Remaining < 10 must be the exact STOP boundary — changing this threshold silently widens the penalty window',
    ).toMatch(/X-RateLimit-Remaining[^<\n]*<\s*10/);
  });

  it('D4: X-RateLimit-Remaining < 50 is the backpressure threshold (1s → 3s delay)', () => {
    expect(
      joinedSinkText(),
      'D4: X-RateLimit-Remaining < 50 backpressure threshold must be present — raises inter-op delay from 1s to 3s; removing it silently disables backpressure',
    ).toMatch(/remaining < 50|X-RateLimit-Remaining[^<\n]*<\s*50/);
  });

  // ── Guard 4b: P2-S4 — invariants stay, detectors leave (GAP-03) ────────────
  //
  // The D4 and D11 blocks, the Decision Marker Legend, `## Principles` and
  // `## Boundaries` are CROSS-CUTTING: every Git spawn loads them whatever provider
  // it resolved. A provider DETECTOR there (`gh`, an `X-RateLimit-…` header name) is
  // a second authority on a provider fact, loaded even when that provider is not the
  // one in play — the two-authorities defect GAP-03 names. The invariants stay; the
  // detectors move into the provider references, where the resolved provider's file
  // is the single place its own signals are spelled.

  it('P2-S4: no provider detector literal survives in a cross-cutting section of git.md', () => {
    const sections = collectCrossCuttingSections(content);
    // A NAMED set, not a bare count. `toBeGreaterThan(1)` was satisfied by 21
    // "sections" of which 18 were fenced Output-template headings from inside
    // operation bodies — a count cannot tell an honest corpus from that one, and the
    // scan was simultaneously too wide (operation payload) and unable to say so. The
    // agent body declares no operation (D-OP-ONE-REF), so every one of its sections is
    // cross-cutting and each is named: the input contract with D4, the loading table, D11,
    // the operations table with the marker legend, `## Output` (the report cap, #425),
    // `## Principles`, `## Core rules` (the digest of the core rules the agent keeps now
    // that it omits the rule files) and `## Boundaries` (the narrower corpus is
    // reclassified here, not accommodated by loosening the assertion).
    expect(
      sections.map(s => s.label),
      'the cross-cutting slices changed shape: a new always-loaded `## ` section was added, or ' +
      'one was renamed. Name it here — an unnamed section is text ' +
      'every spawn loads that nothing scans (GAP-03)',
    ).toEqual([
      '(header)',
      'Input',
      'Loading the mechanics',
      'Comment-sink scrub (D11)',
      'Operations',
      'Output',
      'Principles',
      'Core rules',
      'Boundaries',
    ]);
    expect(
      collectProviderDetectors(sections),
      'provider detector(s) in always-loaded text. The invariant belongs here; the signal that ' +
      'triggers it belongs in the resolved provider\'s reference (GAP-03, P2-S4)',
    ).toEqual([]);
  });

  it('P2-S4 known-bad probe: a fenced `## ` is operation payload, the same heading unfenced is a section', () => {
    // Both arms drive the real collector. The fenced arm is the shape git.md
    // actually ships — every operation closes with an Output template whose headings
    // are the text the operation prints — and the unfenced arm is the control that
    // stops "ignore every `## ` after the first operation" from passing as fence-aware.
    const body = (fenced: boolean): string => [
      '# Git Agent',
      '',
      '## Operations',
      '',
      '## Operation: seeded-op',
      '',
      '**Output:**',
      '',
      ...(fenced ? ['```markdown'] : []),
      '## Task Setup: {branch-name}',
      ...(fenced ? ['```'] : []),
      '',
      '## Principles',
      '',
      '1. Rate limit aware',
      '',
    ].join('\n');

    expect(
      collectCrossCuttingSections(body(true)).map(s => s.label),
      'a `## ` inside a fenced Output template is the literal text the operation prints; ' +
      'reading it as a cross-cutting section attributes an operation body to always-loaded text',
    ).toEqual(['(header)', 'Principles']);
    expect(
      collectCrossCuttingSections(body(false)).map(s => s.label),
      'the same heading UNFENCED is structure and must open a section — otherwise the collector ' +
      'is blind to new always-loaded text rather than fence-aware',
    ).toEqual(['(header)', 'Task Setup: {branch-name}', 'Principles']);
  });

  it('known-bad probe: a header carrying provider detectors is reported, section by section', () => {
    // The live rule above asserts an EMPTY hit list, which a collector that read no
    // sections would also satisfy. This drives the SAME pair of collectors over a
    // known-bad document: an always-loaded header, a D11 section and a Boundaries
    // section that each name `gh` or a GitHub rate-limit header — the shape the
    // contract/mechanics split had to reach zero from. The assertion is a FLOOR, not
    // an equality: the claim is that the collectors still recognise and LOCATE
    // detectors, and pinning an exact count would tie a probe about the collectors to
    // a detector table that may legitimately gain a row.
    const hits = collectProviderDetectors(collectCrossCuttingSections(CROSS_CUTTING_DETECTOR_SAMPLE));
    expect(
      hits.length,
      'the collectors must find the seeded cross-cutting detectors — otherwise the rule above ' +
      'is satisfied by a scan that recognises nothing',
    ).toBeGreaterThanOrEqual(6);
    // …located, not merely counted: a collector that returned every line of one
    // section would clear the floor while saying nothing about where a detector sits.
    expect(
      [...new Set(hits.map(hit => hit.slice(0, hit.indexOf(' ['))))].sort(),
      'detectors in more than one cross-cutting section must be reported under their own ' +
      'section labels',
    ).toEqual(['(header)', 'Boundaries']);
    // …and the operation body is NOT cross-cutting: its detector is legitimate
    // mechanics and must stay out of the hit list.
    expect(
      hits.filter(hit => hit.includes('setup-task')),
      'an operation section is mechanics, never cross-cutting text',
    ).toEqual([]);
  });

  it('known-bad probe: every detector row fires on its own shape, and `through ` on none', () => {
    // Both directions, per ROW. The RED half is the usual H10 claim — a table is only
    // as good as the shapes it can be SHOWN to express. The GREEN half is the half this
    // guard was missing: its predecessor matched three substrings, and `'gh '` sits
    // inside `through `, `high `, `enough ` and `although `, so the rule could fail on a
    // line carrying no provider detector at all and the next reader would narrow the
    // guard rather than read the hit. Both halves drive the real collector.
    const hits = (line: string): string[] =>
      collectProviderDetectors([{ label: '(probe)', body: line }]);

    const rowProbes: ReadonlyArray<{ label: string; line: string }> = [
      {
        label: 'gh-code-span',
        line: '- No remote / `gh` unauthenticated / no PR → emit `TRACEABILITY: DEGRADED ({reason})`',
      },
      {
        label: 'gh-command-word',
        line: "3. Probe once: run gh pr view 12 --json state --jq '.state'",
      },
      {
        label: 'rate-limit-header',
        line: '- Before each iteration, read `X-RateLimit-Remaining` from the last response header',
      },
    ];
    for (const { label, line } of rowProbes) {
      expect(
        hits(line),
        `PROVIDER_DETECTORS names the row "${label}" but the collector does not fire on the shape ` +
        'it exists for — a row that cannot be shown live is a row that can be deleted unnoticed',
      ).toEqual([`(probe) [${label}]: ${line.trim().slice(0, 90)}`]);
    }

    // The opposite direction: English prose that merely CONTAINS `gh `. The first line
    // is shipped text — `tracker/github/manage-debt.md` states the D11 chain this way —
    // so the substring form was one relocation away from reporting it.
    for (const benign of [
      'Every body below reaches GitHub through `$DEVFLOW_BODY`, the file the D11 scrub wrote.',
      'A high retry rate is enough to extend the window, although the batch bound still holds.',
    ]) {
      expect(
        hits(benign),
        'a word that merely contains `gh ` is not a provider detector; reporting it sends the ' +
        'next reader to narrow the guard instead of to read the hit',
      ).toEqual([]);
    }
  });

  it('P2-S4: each moved detector has exactly one home in the GitHub provider tree', () => {
    const providerFiles = walkFiles(
      path.join(ROOT, 'dist', 'skills', 'git', 'references', 'tracker'),
      f => f.endsWith('.md'),
    );
    expect(providerFiles.length, 'no provider reference was read').toBeGreaterThan(0);
    for (const detector of ['X-RateLimit-Remaining` header < 10', 'X-RateLimit-Remaining` < 50']) {
      const homes = providerFiles.filter(f => readFileSync(f, 'utf-8').includes(detector));
      expect(
        homes.map(f => path.basename(f)),
        `the detector ${JSON.stringify(detector)} must be stated exactly once per provider — ` +
        'a second copy is a second authority on that provider\'s rate-limit signal',
      ).toHaveLength(1);
    }
  });

  /**
   * The same property, widened from two exact spellings to the TOKEN (AC-3, M-2).
   *
   * The two full detectors above are the sentences the authority file happens to
   * use. A restatement elsewhere does not have to reuse either of them to be a
   * second authority: `gather-release-evidence.md` stated GitHub's stop rung as
   * ``Secondary rate limit (403/429 or `X-RateLimit-Remaining` < 10)`` — neither
   * spelling, and so invisible to the exact-string arm, while jira and linear
   * both POINT at their provider-signals section instead of restating it.
   *
   * So the guard is on the bare header name. Wherever it appears, that file is
   * claiming to know the threshold; only the operation that owns a provider's
   * fan-out may, and for every provider that is `backlink-shipped-issues.md`.
   */
  it('P2-S4: only the fan-out operation names a provider\'s rate-limit header (AC-3)', () => {
    const TOKEN = 'X-RateLimit-Remaining';
    const AUTHORITY = 'backlink-shipped-issues.md';
    const trackerRoot = path.join(ROOT, 'dist', 'skills', 'git', 'references', 'tracker');
    const providerFiles = walkFiles(trackerRoot, f => f.endsWith('.md'));
    expect(providerFiles.length, 'no provider reference was read').toBeGreaterThan(0);

    const naming = providerFiles.filter(f => readFileSync(f, 'utf-8').includes(TOKEN));
    expect(
      naming.map(f => path.basename(f)),
      `${TOKEN} must be stated only in ${AUTHORITY} — the operation that owns the fan-out and ` +
      'therefore the rung. A restatement in another operation is a second authority on the ' +
      'same threshold, free to drift from it, and it is what AC-3 asks every provider to ' +
      'replace with a pointer:\n  ' +
      naming.map(f => path.relative(trackerRoot, f)).join('\n  '),
    ).toEqual([AUTHORITY]);

    // Non-vacuity: the authority really does carry the token, so an empty result
    // would be a deleted rung rather than a clean tree.
    expect(
      readFileSync(naming[0], 'utf-8'),
      'the authority file must still state the rung it is the authority for',
    ).toContain(TOKEN);
  });

  it('P2-S4: the D4 and D11 INVARIANTS stay in the always-loaded agent', () => {
    // The other half of the split: nothing that decides whether to stop, or whether a
    // body may be posted, may become a file the spawn might not have.
    for (const invariant of [
      'STOP the current fan-out operation immediately',
      'THROTTLED ({n} not processed)',
      'DO NOT POST',
      'TRACEABILITY: DEGRADED (redaction unavailable)',
      'never pipelines',
      '**Always post `$DEVFLOW_BODY` (scrubbed), never `$DEVFLOW_BODY_RAW`.**',
      'DEVFLOW_BODY_RAW="$(mktemp)"',
      'redact-secrets.cjs',
    ]) {
      expect(content, `P2-S4: the invariant ${JSON.stringify(invariant)} must stay in git.md`)
        .toContain(invariant);
    }
  });

  // ── Guard 5: Dedup marker formats ───────────────────────────────────────────

  it('review-summary dedup marker uses cycle:{N} ts: pair form', () => {
    // Mode 'union' [DR-18]: both the dedup SEARCH (step 1) and the marker's two
    // template renderings (step 5) live in the PR-host reference, so every site
    // of the literal is there.
    const sec = extractOpSection(cachedSinkCorpus(), 'post-review-summary', 'union');
    expect(
      sec,
      'review-summary dedup: missing "devflow:review-summary cycle:{N} ts:" marker pair — changing either token breaks idempotency for existing comments',
    ).toMatch(/devflow:review-summary cycle:[^ ]+ ts:/);
  });

  it('resolution-summary dedup marker uses ts: form', () => {
    // Mode 'union' [DR-18] — the marker's sites live in the PR-host reference, as
    // for the sibling above.
    const sec = extractOpSection(cachedSinkCorpus(), 'post-resolution-summary', 'union');
    expect(
      sec,
      'resolution-summary dedup: missing "devflow:resolution-summary ts:" marker — changing this format breaks idempotency for existing comments',
    ).toContain('devflow:resolution-summary ts:');
  });

  it('dedup marker FORM known-bad probe — both marker literals live only in their PR-host reference', () => {
    // The non-vacuity probe for the pair above. Neither marker may survive outside
    // its PR-host reference — in the agent body or in a second tree: an op that
    // restates its own dedup marker elsewhere is the GAP-20 shape (two authorities
    // on one idempotency key).
    const narrowed = sinkCorpusWithoutPrHost();
    expect(
      extractOpSectionOrEmpty(narrowed, 'post-review-summary'),
      'devflow:review-summary must live only in the PR-host mechanics',
    ).not.toMatch(/devflow:review-summary cycle:/);
    expect(
      extractOpSectionOrEmpty(narrowed, 'post-resolution-summary'),
      'devflow:resolution-summary must live only in the PR-host mechanics',
    ).not.toContain('devflow:resolution-summary ts:');
  });

  // ── Guard 6: D10 publication visibility gate ─────────────────────────────

  it('D10: ## Publication gate (D10) section exists', () => {
    // Follows the corpus [DR-18]: P2-S5 cut 2 moved the section into
    // references/publication-gate.md, which the two summary ops name. The section
    // must still EXIST somewhere a spawn can reach — that is what this pins; where
    // it may be loaded FROM is [DR-20](i) below.
    const joined = cachedSinkCorpus().map(e => e.content).join('\n');
    expect(
      joined,
      'git.md ∪ the generated references is missing the "## Publication gate (D10)" section — ' +
      'silent removal breaks the visibility-gated posting contract',
    ).toContain('## Publication gate (D10)');
  });

  // Both summary operations' step 3 (the probe, the three visibility values, the
  // fail-closed rule) and step 5 (the stub template) live in the PR-host
  // references, so the four literals below are asserted per op over each summary
  // op's UNION section rather than over a whole file, where a file-scoped
  // `toContain` could not say WHICH operation carried the control: the control
  // must be reachable from the operation that applies it, not merely present
  // somewhere on the spawn surface. A containment control is owed by each op
  // independently, so it is asserted per op rather than once for the file.
  const D10_SUMMARY_OPS = ['post-review-summary', 'post-resolution-summary'] as const;

  /**
   * The fail-closed rule, named because two readers need the SAME string: the
   * table below, which requires every summary op to reach it, and the known-bad
   * probe, which seeds it away from one of them. Re-spelt at the probe it was a
   * second authority that could keep its own copy of a literal the live guard no
   * longer checks.
   */
  const D10_FAIL_CLOSED_LITERAL = 'treat as PUBLIC';

  /** The rule's marker spelling, named once: the first row below and the probes that seed it away read this string. */
  const PRIVATE_MARKER_LITERAL = 'the word `Private` (any case)';

  /**
   * The private-section rule's load-bearing clauses, each of which a summary op must be
   * able to reach: the rule is one LLM-applied control, so each op's reference must carry
   * every clause. The same rows feed the non-vacuity arm below.
   */
  const PRIVATE_SECTION_ROWS: readonly { readonly literal: string; readonly why: string }[] = [
    {
      literal: PRIVATE_MARKER_LITERAL,
      why: 'the marker spelling; a private section would reach the posted comment',
    },
    {
      literal: 'of 0-3 spaces, 1-6 `#`,',
      why: 'the start shape; an indented code line or a level-7 line would start or miss a private section',
    },
    {
      literal: 'a space or tab and the word',
      why: 'the start shape; a tab after the heading marks starts a private section too',
    },
    {
      literal: 'fenced or not',
      why: 'a start inside a fence must still strip; a fenced start would stay in the post',
    },
    {
      literal: 'not followed by a letter or digit',
      why: 'the follow-set; a comma, dash or period after the word is still a private heading',
    },
    {
      literal: 'It ends before the next unfenced heading (0-3 spaces) with as many `#` as its start or fewer',
      why: 'the end rule; text under a nested heading of a private section would reach the post',
    },
    {
      literal: 'else at end of file; an unclosed fence in it runs it to end of file',
      why: 'the end rule; a last or unclosed private section would stay in the post',
    },
    {
      literal: 'When unsure, strip more.',
      why: 'the tie-break; an unclear case would stay in the post',
    },
    {
      literal: 'The read strips them before either mode',
      why: 'strip at the read, so STUB never reads private text either',
    },
    {
      literal: 'closing at each cut any fence the cut leaves open',
      why: 'a private heading inside a public fence strips its closing fence; the post would render later text as code',
    },
    {
      literal: 'use only the stripped text; the file stays unedited',
      why: 'compose, cap and re-cap use only the stripped text; the local file is not edited',
    },
    {
      literal: 'A failed read or strip',
      why: 'a failed read or strip would let unstripped text reach the compose step',
    },
    {
      literal: 'blank stripped text',
      why: 'when no public text remains, no comment is posted',
    },
    {
      literal: 'before the scrub, a body line of that start shape',
      why: 'the backstop scan on the composed body',
    },
    {
      literal: '→ post nothing',
      why: 'the failure outcome; any other outcome would still comment on the PR',
    },
    {
      literal: '`**Status**: DEGRADED (no postable summary)`',
      why: 'the fail-closed report, with the fixed reason the registry holds',
    },
    {
      literal: 'never quote private text',
      why: 'the failure report must not repeat the private text it withheld',
    },
    {
      literal: '**Stripped**: {n} private sections',
      why: 'the op report tells the caller how many sections the strip removed, so a long cut is not silent',
    },
  ];

  /** Every D10 literal each summary op must be able to reach, with its reason. */
  const D10_PER_OP_LITERALS: readonly { readonly literal: string; readonly why: string }[] = [
    {
      literal: 'gh repo view --json visibility',
      why: 'the visibility probe is the sole mechanism for determining FULL vs STUB mode',
    },
    { literal: 'PRIVATE', why: 'removing a visibility value silently disables a gate branch' },
    { literal: 'INTERNAL', why: 'removing a visibility value silently disables a gate branch' },
    { literal: 'PUBLIC', why: 'removing a visibility value silently disables a gate branch' },
    {
      literal: D10_FAIL_CLOSED_LITERAL,
      why: 'the fail-closed rule — any probe error must default to STUB, never FULL',
    },
    {
      literal: 'Full summary withheld (public repository).',
      why: 'changing this line alters the stub template seen by PR reviewers',
    },
    ...PRIVATE_SECTION_ROWS,
  ];

  /**
   * The D10 per-op containment predicate: can `op` reach `literal` in `corpus`?
   *
   * Mode 'union' [DR-18] — named here, once. The live guard and its
   * known-bad probe both call it, so narrowing the predicate takes the probe red
   * instead of leaving a copy of the old spelling standing behind the guard it is
   * supposed to freeze.
   */
  const d10Reaches = (corpus: CorpusEntry[], op: string, literal: string): boolean =>
    extractOpSection(corpus, op, 'union').includes(literal);

  it('D10: every summary op reaches the probe, the three visibility values, the fail-closed rule, the stub sentence and every private-section rule row', () => {
    for (const op of D10_SUMMARY_OPS) {
      for (const { literal, why } of D10_PER_OP_LITERALS) {
        expect(
          d10Reaches(cachedSinkCorpus(), op, literal),
          `D10: ${op} cannot reach "${literal}" — ${why}`,
        ).toBe(true);
      }
    }
  });

  it('D10 known-bad probe: deleting one literal from ONE pr/ file is reported for that op only', () => {
    // Seeds a corpus in which post-review-summary's PR-host
    // mechanics have lost the fail-closed rule, and drives the live guard's OWN
    // predicate (d10Reaches) over the result. A file-scoped `toContain` over
    // git.md ∪ references could not report it: the sibling op's copy of the same
    // sentence would keep it green.
    const seeded = seedPrHostFile('post-review-summary', c =>
      c.split(D10_FAIL_CLOSED_LITERAL).join('treat as WHATEVER'),
    );
    const reached = D10_SUMMARY_OPS.filter(op =>
      d10Reaches(seeded, op, D10_FAIL_CLOSED_LITERAL),
    );
    expect(
      reached,
      'the per-op predicate must lose exactly the op whose mechanics were emptied — if it loses ' +
      'both or neither, the seeding missed the file and the probe is inert',
    ).toEqual(['post-resolution-summary']);
  });

  // ── Private sections stay out of the posted summaries ──────────────────────
  //
  // One LLM-applied rule, defined once in `_ops_pr.mds` and expanded into both summary
  // contracts. Each arm below names its collector and drives a known-bad seed through that
  // same collector, so a narrowed collector takes its probe red.

  const PRIVATE_RULE_LABEL = '**Private sections:**';
  const PRIVATE_RULE_CALL = '{{private_sections_rule()}}';
  const PRIVATE_SOURCE_REL = 'src/assets/mds/git/_ops_pr.mds';

  /** The rule line of one op's own section ('sole': the file the agent tells a spawn to read). */
  const privateRuleLine = (corpus: CorpusEntry[], op: string): string =>
    extractOpSection(corpus, op, 'sole')
      .split('\n')
      .find(line => line.startsWith(PRIVATE_RULE_LABEL)) ?? '';

  /** Each summary op's own placeholder for the stripped file; the FULL template must read it. */
  const FULL_PLACEHOLDERS: Readonly<Record<(typeof D10_SUMMARY_OPS)[number], string>> = {
    'post-review-summary': '{stripped review-summary.md}',
    'post-resolution-summary': '{stripped resolution-summary.md}',
  };

  /**
   * Collector: per summary op, the FULL template defects — a section that names the old
   * whole-file placeholder, or a FULL block (`**FULL mode:**` up to `**STUB mode`) that
   * lacks the op's own stripped placeholder. 'union' over the sink corpus: the template
   * lives in the PR-host tree. Each defect reports its own reason, so a probe can prove
   * one condition at a time.
   */
  function collectFullPlaceholderDefects(corpus: CorpusEntry[]): string[] {
    return D10_SUMMARY_OPS.flatMap(op => {
      const sec = extractOpSection(corpus, op, 'union');
      const start = sec.indexOf('**FULL mode:**');
      const end = sec.indexOf('**STUB mode', start);
      const fullBlock = start === -1 || end === -1 ? '' : sec.slice(start, end);
      return [
        ...(sec.includes('{full content of') ? [`${op}: names the whole-file placeholder`] : []),
        ...(fullBlock.includes(FULL_PLACEHOLDERS[op]) ? [] : [`${op}: FULL block lacks ${FULL_PLACEHOLDERS[op]}`]),
      ];
    });
  }

  /**
   * Collector: defects in the rule line across the two ops' own sections — a missing line,
   * or two lines that differ. The copies are one define expanded twice, so they match by
   * construction; a hand edit to one copy is the drift this reports.
   */
  function collectPrivateRuleDrift(corpus: CorpusEntry[]): string[] {
    const lines = D10_SUMMARY_OPS.map(op => ({ op, line: privateRuleLine(corpus, op) }));
    const defects = lines.filter(({ line }) => line === '').map(({ op }) => `${op}: no rule line`);
    const distinct = new Set(lines.map(({ line }) => line));
    return distinct.size > 1 ? [...defects, 'the two rule lines differ'] : defects;
  }

  /**
   * Collector: every file of the corpus that holds the wrong number of rule labels — exactly
   * one in each summary op's own PR-host reference, none anywhere else (git.md and every
   * provider's references included), and a summary op whose reference is absent. Counted per
   * file over the whole sink corpus ('union'), so a copy in any generated reference is a
   * defect; the drift collector above reads only the first line of each op's own section.
   */
  function collectPrivateRuleLabelDefects(corpus: CorpusEntry[]): string[] {
    const absent = D10_SUMMARY_OPS
      .filter(op => !corpus.some(entry => isPrHostEntryPath(entry.path, op)))
      .map(op => `${op}: no PR-host reference in the corpus`);
    const miscounted = corpus.flatMap(entry => {
      const expected = D10_SUMMARY_OPS.some(op => isPrHostEntryPath(entry.path, op)) ? 1 : 0;
      const found = entry.content.split(PRIVATE_RULE_LABEL).length - 1;
      return found === expected
        ? []
        : [`${referenceRelPath(entry.path) ?? path.basename(entry.path)}: label count ${found}, expected ${expected}`];
    });
    return [...absent, ...miscounted];
  }

  /**
   * Collector: the ops whose rule line does not sit above `### Process`. The compose step is
   * a step inside Process, so a rule above the heading is above the compose step as well; a
   * separate compose condition could never report a defect alone.
   */
  function collectPrivateRuleOrderDefects(corpus: CorpusEntry[]): string[] {
    return D10_SUMMARY_OPS.filter(op => {
      const sec = extractOpSection(corpus, op, 'sole');
      const rule = sec.indexOf(PRIVATE_RULE_LABEL);
      const process = sec.indexOf('### Process');
      return rule === -1 || process === -1 || rule > process;
    });
  }

  /** Collector: the contract defines in a partial whose body calls the private-sections rule. */
  function collectPrivateRuleCallers(source: string): string[] {
    const callers: string[] = [];
    for (const m of source.matchAll(/^@define (\w+)\(\):\n([\s\S]*?)\n@end$/gm)) {
      if (m[1] !== 'private_sections_rule' && m[2].includes(PRIVATE_RULE_CALL)) callers.push(m[1]);
    }
    return callers.sort();
  }

  it('private sections: every private-section row is absent without the PR-host tree (union arms are non-vacuous)', () => {
    for (const op of D10_SUMMARY_OPS) {
      const narrowed = extractOpSectionOrEmpty(sinkCorpusWithoutPrHost(), op);
      for (const { literal } of PRIVATE_SECTION_ROWS) {
        expect(
          narrowed.includes(literal),
          `${op}: "${literal}" is reachable without references/pr/, so the union arm proves nothing`,
        ).toBe(false);
      }
    }
  });

  it('private sections known-bad probe: dropping the marker spelling from ONE pr/ file is reported for that op only', () => {
    const seeded = seedPrHostFile('post-review-summary', c => c.split(PRIVATE_MARKER_LITERAL).join('the word `Secret`'));
    expect(
      D10_SUMMARY_OPS.filter(op => d10Reaches(seeded, op, PRIVATE_MARKER_LITERAL)),
      'the per-op predicate must lose exactly the op whose reference lost the spelling',
    ).toEqual(['post-resolution-summary']);
  });

  /**
   * Weaker spellings of the rule. Each one drops an effect the rule exists for, so some row of
   * PRIVATE_SECTION_ROWS must stop reaching the edited op, or that edit would pass this guard.
   */
  const PRIVATE_RULE_WEAKENINGS: readonly { readonly from: string; readonly to: string; readonly effect: string }[] = [
    {
      from: 'It ends before the next unfenced heading (0-3 spaces) with as many `#` as its start or fewer, else',
      to: 'It ends before the next heading, else',
      effect: 'text under a nested heading of a private section would reach the post',
    },
    {
      from: 'blank stripped text or, ',
      to: '',
      effect: 'a summary with no public text would still be posted',
    },
    {
      from: '→ post nothing; report',
      to: '→ post the stub; report',
      effect: 'a failed strip would still post a comment',
    },
    {
      from: ' and never quote private text',
      to: '',
      effect: 'the failure report could repeat private text',
    },
    {
      from: 'When unsure, strip more.',
      to: 'When unsure, keep it.',
      effect: 'an unclear case would stay in the post',
    },
    {
      from: 'of 0-3 spaces, 1-6 `#`, a space',
      to: 'of any `#`, a space',
      effect: 'an indented code line or a level-7 line would start or miss a private section',
    },
  ];

  it('private sections known-bad probe: each weaker spelling of the rule is reported for that op only', () => {
    const unreported = PRIVATE_RULE_WEAKENINGS.filter(({ from, to }) => {
      const seeded = seedPrHostFile('post-review-summary', c => c.split(from).join(to));
      const reportedOps = D10_SUMMARY_OPS.filter(op =>
        PRIVATE_SECTION_ROWS.some(({ literal }) => !d10Reaches(seeded, op, literal)),
      );
      return reportedOps.join() !== 'post-review-summary';
    }).map(({ effect }) => effect);
    expect(
      unreported,
      'no row reports these weaker rules for the edited op alone — or the seed missed its anchor',
    ).toEqual([]);
  });

  it("private sections: each FULL template reads its own op's stripped file, and no op keeps the whole-file placeholder", () => {
    expect(collectFullPlaceholderDefects(cachedSinkCorpus())).toEqual([]);
  });

  it('private sections known-bad probe: each FULL template defect is reported alone, for that op only', () => {
    const resolution = FULL_PLACEHOLDERS['post-resolution-summary'];
    const review = FULL_PLACEHOLDERS['post-review-summary'];
    const defectsAfter = (op: string, transform: (content: string) => string): string[] =>
      collectFullPlaceholderDefects(seedPrHostFile(op, transform));

    // Whole-file placeholder added, stripped placeholder kept: the first condition alone.
    expect(
      defectsAfter('post-resolution-summary', c =>
        c.replace(resolution, `${resolution}\n{full content of resolution-summary.md}`),
      ),
    ).toEqual(['post-resolution-summary: names the whole-file placeholder']);

    // Stripped placeholder removed, nothing added: the second condition alone.
    expect(defectsAfter('post-resolution-summary', c => c.replace(resolution, ''))).toEqual([
      `post-resolution-summary: FULL block lacks ${resolution}`,
    ]);

    // The placeholder present elsewhere in the section, but not inside the FULL block.
    expect(
      defectsAfter('post-resolution-summary', c => `${c.replace(resolution, '')}\n${resolution}\n`),
    ).toEqual([`post-resolution-summary: FULL block lacks ${resolution}`]);

    // The other op's stripped placeholder in this op's FULL block is not its own.
    expect(defectsAfter('post-review-summary', c => c.replace(review, resolution))).toEqual([
      `post-review-summary: FULL block lacks ${review}`,
    ]);
  });

  it('private sections: both ops carry one byte-identical, non-empty rule line', () => {
    expect(collectPrivateRuleDrift(operationReferencesCorpus())).toEqual([]);
  });

  it('private sections known-bad probe: a rule line edited in one op is reported by the drift collector', () => {
    // Seeds the corpus the collector reads (the operation-references corpus), not the sink corpus.
    const seeded = seedPrHostFile(
      'post-review-summary',
      c => c.replace('When unsure, strip more.', 'When unsure, keep it.'),
      operationReferencesCorpus(),
    );
    expect(collectPrivateRuleDrift(seeded)).toEqual(['the two rule lines differ']);
  });

  it("private sections: the rule label occurs once in each summary op's reference and in no other generated reference", () => {
    expect(collectPrivateRuleLabelDefects(cachedSinkCorpus())).toEqual([]);
  });

  it('private sections known-bad probe: a second copy of the rule is reported in a summary op and in any other reference', () => {
    const copy = (c: string): string => `${c}\n${PRIVATE_RULE_LABEL} a hand-written copy\n`;
    expect(collectPrivateRuleLabelDefects(seedPrHostFile('post-review-summary', copy))).toEqual([
      'pr/post-review-summary.md: label count 2, expected 1',
    ]);
    expect(collectPrivateRuleLabelDefects(seedPrHostFile('check-ci-status', copy))).toEqual([
      'pr/check-ci-status.md: label count 1, expected 0',
    ]);
    expect(
      collectPrivateRuleLabelDefects(
        seedPrHostFile('post-resolution-summary', c => c.replace(PRIVATE_RULE_LABEL, 'Private sections:')),
      ),
    ).toEqual(['pr/post-resolution-summary.md: label count 0, expected 1']);
  });

  it('private sections: in each op the rule sits above the Process heading', () => {
    expect(collectPrivateRuleOrderDefects(operationReferencesCorpus())).toEqual([]);
  });

  it('private sections known-bad probe: a rule moved below the Process heading is reported for that op only', () => {
    const seeded = seedPrHostFile(
      'post-resolution-summary',
      c => {
        const lines = c.split('\n');
        const at = lines.findIndex(line => line.startsWith(PRIVATE_RULE_LABEL));
        const [rule] = lines.splice(at, 1);
        lines.splice(lines.findIndex(line => line.startsWith('5. Compose body')), 0, rule);
        return lines.join('\n');
      },
      operationReferencesCorpus(),
    );
    expect(collectPrivateRuleOrderDefects(seeded)).toEqual(['post-resolution-summary']);
  });

  it('private sections: one define at the source, called from exactly the two summary contracts', () => {
    const ops = loadFile(PRIVATE_SOURCE_REL);
    expect(ops, `${PRIVATE_SOURCE_REL} has no private_sections_rule define`).toContain('@define private_sections_rule():');
    expect(collectPrivateRuleCallers(ops)).toEqual(['post_resolution_summary_contract', 'post_review_summary_contract']);
    for (const file of ['_pr.mds', '_references.mds']) {
      const text = loadFile(`src/assets/mds/git/${file}`);
      expect(text, `${file} restates the rule label`).not.toContain(PRIVATE_RULE_LABEL);
      expect(text, `${file} restates the marker spelling`).not.toContain(PRIVATE_MARKER_LITERAL);
    }
  });

  it('private sections known-bad probe: a third caller of the rule is reported by the callers collector', () => {
    const seeded = loadFile(PRIVATE_SOURCE_REL).replace(
      'Check CI/PR check status for a branch\'s pull request.',
      `Check CI/PR check status for a branch's pull request.\n\n${PRIVATE_RULE_CALL}`,
    );
    expect(collectPrivateRuleCallers(seeded)).toEqual([
      'check_ci_status_contract',
      'post_resolution_summary_contract',
      'post_review_summary_contract',
    ]);
  });

  it('private sections: the publication gate no longer says full content and defers composing to each op', () => {
    const gate = readGeneratedReference('publication-gate.md');
    expect(gate).not.toContain('full content');
    expect(gate).toContain('4. Compose body (defined per op).');
  });

  it('D10: review-summary dedup marker appears ≥2× in post-review-summary (full mode + stub template)', () => {
    // Mode 'union' [DR-18]: both renderings live with step 5 in the PR-host
    // reference. The floor of 2 is the bound; the mode only names the corpus.
    const sec = extractOpSection(cachedSinkCorpus(), 'post-review-summary', 'union');
    const matches = sec.match(/devflow:review-summary cycle:/g);
    expect(
      matches,
      'post-review-summary: "devflow:review-summary cycle:" must appear ≥2 times (full body + stub template)',
    ).not.toBeNull();
    expect((matches ?? []).length).toBeGreaterThanOrEqual(2); // floor: d10-dedup-marker-floor (numeric-floors.json)
  });

  it('D10: resolution-summary dedup marker appears ≥2× in post-resolution-summary (full mode + stub template)', () => {
    // Mode 'union' [DR-18] — both renderings live in the PR-host reference, as above.
    const sec = extractOpSection(cachedSinkCorpus(), 'post-resolution-summary', 'union');
    const matches = sec.match(/devflow:resolution-summary ts:/g);
    expect(
      matches,
      'post-resolution-summary: "devflow:resolution-summary ts:" must appear ≥2 times (full body + stub template)',
    ).not.toBeNull();
    expect((matches ?? []).length).toBeGreaterThanOrEqual(2); // floor: d10-dedup-marker-floor (numeric-floors.json)
  });

  it('D10: REVIEW_PUBLICATION is documented with all four values: auto, full, off, stub', () => {
    // RE-POINTED, not weakened. The three-value enumeration used to
    // be spelled in BOTH summary op sections AND, byte-identically, in
    // references/publication-gate.md — three copies of one enum, each free to drift.
    // The reference is the authority both ops name (the [DR-20](i) arm below proves
    // exactly those two name it), so the enum is asserted THERE and the op sections
    // are asserted to still route the input into it.
    //
    // What deliberately did NOT move: the fail-closed visibility probe. That is a
    // containment control, so it stays spelled inline in both ops and the
    // [DR-20](ii) arm below is what holds it there.
    //
    // `stub` joined in #362: a caller whose evidence policy turns `off` into a
    // counts-only record passes it, and the op must RECOGNISE it — an unrecognised
    // value falls through to `auto`, which on a private repository posts the FULL
    // body the caller asked to withhold. It lands on a sub-bullet under step 2
    // rather than on step 2's own line, which is a frozen fixture sample.
    const gate = readGeneratedReference('publication-gate.md');
    expect(gate, 'D10: `off` → SKIPPED resolution step not present').toContain('`off` → report');
    expect(gate, 'D10: `full` → mode FULL resolution step not present').toContain('`full` → mode FULL, skip probe');
    expect(gate, 'D10: `auto` → probe resolution step not present').toContain('`auto` or absent/unrecognised → probe');
    expect(gate, 'D10: `stub` → mode STUB resolution step not present')
      .toMatch(/^ {3}- `stub` \(never unrecognised\) → mode STUB, skip probe; report `STUB \(evidence policy\)`\.$/m);

    for (const op of ['post-review-summary', 'post-resolution-summary']) {
      const sec = extractOpSection(soleCorpus, op, 'sole');
      expect(sec, `D10: REVIEW_PUBLICATION not documented in ${op}`).toContain('REVIEW_PUBLICATION');
      expect(sec, `D10: ${op}'s **Input:** line must accept \`stub\``)
        .toContain('values: `auto` | `full` | `off` | `stub`; absent/unrecognised → `auto`');
      expect(sec, `D10: ${op}'s **Publication** enum must be able to report the policy stub`)
        .toMatch(/^\*\*Publication\*\*: .*\| STUB \(evidence policy\)$/m);
      expect(
        sec,
        `D10: ${op} must name references/publication-gate.md — an op that resolves ` +
        'REVIEW_PUBLICATION without naming the gate has no route to the four values',
      ).toContain('references/publication-gate.md');
    }
  });

  it('D10: publication output enum line is present in both summary ops\' references', () => {
    for (const op of D10_SUMMARY_OPS) {
      expect(
        extractOpSection(soleCorpus, op, 'sole'),
        `D10: ${op} is missing the publication output enum line — removing it breaks the caller\'s ability to parse publication status`,
      ).toContain('**Publication**: FULL (private repo) | FULL (config override) | STUB (public repository) | OFF (publication disabled by config)');
    }
  });

  // ── [DR-20] the D10 scope guard's successor pair ───────────────────────────
  //
  // P2-S5 cut 2 moved `## Publication gate (D10)` into references/publication-gate.md.
  // The old negative-scope `it` asked "which git.md op sections contain `gh repo
  // view`" — recomputing that over the joined corpus would only establish that the
  // literal EXISTS somewhere, and the scope property (CONTEXT-PACK B3: the probe is
  // allowed in the two summary ops and nowhere else) would evaporate. The successor
  // is two assertions, both non-vacuous, and they REPLACE one `it` with three, so
  // AC-2.6's guard count rises rather than falls.
  //
  // The scope property is a THREE-site rule, and each site holds the literal for a
  // different reason (containment is several separate obligations, not one):
  //
  //   publication-gate.md            the gate's own step order, the one authority
  //                                  on how REVIEW_PUBLICATION resolves;
  //   pr/post-review-summary.md      the fail-closed probe spelled inline in that
  //   pr/post-resolution-summary.md  operation's own mechanics, one file each.
  //
  // Why the probe is spelled three times rather than deferred to the gate: it is a
  // containment control, and a control an operation must load a SECOND file to
  // learn is a control that can go missing when that load does not happen.
  // The gate states the resolution order; each operation states the probe it must
  // run itself. `git.md` is NOT a site — both step 3s live in the PR-host
  // references — which is why the set below names files and no op inside git.md.

  it('D10 [DR-20](i): references/publication-gate.md is named from EXACTLY the two summary ops', () => {
    // Every operation's one reference, joined: each starts at its own `## Operation:` anchor,
    // so an op's slice is the whole file that op loads.
    const operationText = operationReferencesCorpus().map(e => e.content).join('\n');
    const opNames = collectOpNames(operationText);
    expect(
      opNames.length,
      `corpus is only ${opNames.length} ops — expected > 2 for a non-vacuous scope check`,
    ).toBeGreaterThan(2);
    expect(
      collectOpsNamingReference(operationText, 'publication-gate.md').sort(),
      'D10 scope violation: the publication gate must be loaded by the two summary ops and by ' +
      'no other operation — any other op naming it is an op that probes repo visibility',
    ).toEqual(['post-resolution-summary', 'post-review-summary']);
    // …and the always-loaded body names it nowhere: a name there bills every spawn for a
    // gate two operations read.
    expect(
      content,
      'git.md names references/publication-gate.md — the gate is named from the two summary ' +
      'operations\' references only',
    ).not.toContain('references/publication-gate.md');
  });

  it('D10 [DR-20](i) known-bad probe: a seeded third op naming the gate is detected', () => {
    const seeded =
      `${operationReferencesCorpus().map(e => e.content).join('\n')}\n## Operation: post-fake-summary\n\nSee \`references/publication-gate.md\`.\n`;
    expect(
      collectOpsNamingReference(seeded, 'publication-gate.md').sort(),
      'the collector must see a third naming op — otherwise the exact-set assertion is inert',
    ).toEqual(['post-fake-summary', 'post-resolution-summary', 'post-review-summary']);
  });

  it('D10 [DR-20](ii): `gh repo view` appears only in publication-gate.md and the two summary ops\' own mechanics', () => {
    const EXPECTED_SITES = [
      'post-resolution-summary.md',
      'post-review-summary.md',
      'publication-gate.md',
    ];

    // The collector labels a generated reference by BASENAME, so the expected set
    // is only readable while each of those three names belongs to exactly one file.
    // Scoped to the three, deliberately: `ensure-pr-ready.md` legitimately exists
    // in four trees (`pr/` plus one per provider), so a corpus-wide distinctness
    // claim would be false — and asserting a false thing to protect a true one is
    // how a guard acquires a exception list. What must hold is that THESE labels
    // name one file each; if a provider ever grew a `post-review-summary.md`, this
    // arm fails and the collector gets a path-relative label rather than the
    // expected set quietly meaning two files.
    for (const name of EXPECTED_SITES) {
      const carriers = cachedSinkCorpus().filter(e => path.basename(e.path) === name);
      expect(
        carriers.map(e => e.path),
        `"${name}" must name exactly one file for the basename label to be unambiguous`,
      ).toHaveLength(1);
    }

    expect(
      collectGhRepoViewSites(cachedSinkCorpus()),
      'D10 scope violation: the visibility probe escaped the publication gate and the two summary ' +
      'operations\' own mechanics — every other site is an op deciding publication for itself',
    ).toEqual(EXPECTED_SITES);
  });

  it('D10 [DR-20](ii) known-bad probe: a seeded fourth probe site is reported by the same collector', () => {
    const seeded: CorpusEntry[] = [
      ...cachedSinkCorpus(),
      { path: '/synthetic/tracker/github/setup-task.md', content: "gh repo view --json visibility\n" },
    ];
    expect(
      collectGhRepoViewSites(seeded),
      'the collector must see a probe site outside the allowed set — otherwise (ii) is inert',
    ).toContain('setup-task.md');
  });

  // ── Guard 7: D11 comment-sink scrub ─────────────────────────────────────

  it('D11: ## Comment-sink scrub (D11) section exists', () => {
    expect(
      content,
      'git.md is missing "## Comment-sink scrub (D11)" section — silent removal disables unconditional secret redaction',
    ).toContain('## Comment-sink scrub (D11)');
  });

  it('D11: redact-secrets.cjs script path with the machine-root prefix is present', () => {
    expect(content, 'D11: redact-secrets.cjs not referenced').toContain('redact-secrets.cjs');
    expect(
      content,
      'D11: $HOME/.devflow/scripts/ prefix not present — changing the install path silently breaks the scrubber invocation',
    ).toContain('$HOME/.devflow/scripts/');
  });

  it('D11: DO NOT POST and TRACEABILITY: DEGRADED (redaction unavailable) are present', () => {
    expect(content, 'D11: "DO NOT POST" directive missing').toContain('DO NOT POST');
    expect(
      content,
      'D11: "TRACEABILITY: DEGRADED (redaction unavailable)" missing — callers need this exact string to detect scrubber failure',
    ).toContain('TRACEABILITY: DEGRADED (redaction unavailable)');
  });

  it('D11: no-pipeline clause is present (&&-chain discipline, never pipelines)', () => {
    // A pipeline swallows scrubber crashes (fail-open); the &&-chain is the fail-closed mechanism
    expect(
      content,
      'D11: "never pipelines" discipline clause missing — without it, pipeline exits mask scrubber failures',
    ).toContain('never pipelines');
  });

  /**
   * Does this op section post a body to GitHub? The D11 posting predicate.
   *
   * Stated once because two guards decide the SAME question with it: the forward
   * guard below, which requires every posting op to name the scrub, and the
   * known-bad probe, which re-asks it over the corpus with the PR-host tree
   * dropped. Re-spelt at the probe, narrowing the live predicate would leave the
   * probe green against a set the guard no longer scans — a frozen copy of a
   * rule nobody enforces.
   */
  const isPostingSection = (sec: string): boolean =>
    sec.includes('--body-file') || sec.includes('-F body=@');

  it('D11: every posting op (--body-file or -F body=@) references D11 (forward guard, ≥7 ops)', () => {
    // Non-vacuous: assert ≥ 7 posting ops exist AND each one references D11
    // Sink corpus = git.md ∪ dist/skills/git/references/*.md (ENOENT-tolerant on dist).
    // Mode 'union' — a posting op's D11 reference may live in a moved mechanics file
    // (Phase 2+); unioning ensures the floor never silently drops below 7 [DR-18, AC-0.8].
    // 8 → 9 with #363's update-pr-evidence (the PR-body edit and the evidence comment);
    // 9 → 8 with #455, which moved that op's two posts into verify-evidence.cjs publish — its
    // reference points at the script and holds no --body-file, and the scrub-before-post check
    // runs against the script in tests/evidence/update-pr-evidence.test.ts.
    // LOWERED 8 → 7 by #756 (a deliberate exception to "a floor may only rise") on 2026-11-05: the
    // post-wave-report operation and its posts left with the dynamic feature, so the counted code is
    // removed and no coverage is lost; every remaining posting op still names the scrub. Old value 8;
    // accepted by the maintainer 2026-11-05.
    const sinkCorpus = cachedSinkCorpus();
    const opNames: readonly string[] = GIT_OPERATIONS;

    const postingOps: string[] = [];
    const postingOpsWithoutD11: string[] = [];

    for (const op of opNames) {
      const sec = extractOpSection(sinkCorpus, op, 'union');
      if (isPostingSection(sec)) {
        postingOps.push(op);
        if (!sec.includes('Comment-sink scrub (D11)')) postingOpsWithoutD11.push(op);
      }
    }

    expect(
      postingOps.length,
      `D11 forward guard: expected ≥ 7 posting ops, found ${postingOps.length}: [${postingOps.join(', ')}]`,
    ).toBeGreaterThanOrEqual(7);
    expect(
      postingOpsWithoutD11,
      `D11 forward guard: posting ops missing Comment-sink scrub (D11) named reference: [${postingOpsWithoutD11.join(', ')}]`,
    ).toHaveLength(0);
  });

  it('D11: every op that references the Comment-sink scrub also has a posting call (reverse guard)', () => {
    // Ensures the named reference is never orphaned — every D11 reference must pair with an actual posting.
    // Sink corpus = git.md ∪ dist/skills/git/references/*.md (ENOENT-tolerant on dist).
    // Mode 'union' — same rationale as forward guard [DR-18].
    const sinkCorpus = cachedSinkCorpus();
    const opNames: readonly string[] = GIT_OPERATIONS;
    expect(
      opNames.length,
      `reverse guard is vacuous: found ${opNames.length} ops (expected > 0)`,
    ).toBeGreaterThan(0);

    const d11OpsWithoutPost: string[] = [];
    for (const op of opNames) {
      const sec = extractOpSection(sinkCorpus, op, 'union');
      if (sec.includes('Comment-sink scrub (D11)')) {
        if (!sec.includes('--body-file') && !sec.includes('-F body=@') && !sec.includes('--notes-file')) {
          d11OpsWithoutPost.push(op);
        }
      }
    }
    expect(
      d11OpsWithoutPost,
      `D11 reverse guard: ops referencing Comment-sink scrub without a posting call: [${d11OpsWithoutPost.join(', ')}]`,
    ).toHaveLength(0);
  });

  it('D11 known-bad probe: dropping the PR-host tree narrows the posting set from 7 to 4 (SG-8 non-vacuity)', () => {
    // SG-8's proof obligation, and the one thing the floor of 7 above cannot show
    // on its own: the forward guard is green whichever file carries a posting
    // op's sink, so green alone never establishes that the union corpus is what
    // carries three of those seven. This drives the SAME predicate over the
    // narrowed corpus and pins the number that only the widening supplies.
    //
    // Three of the seven vanish entirely — post-review-summary,
    // post-resolution-summary and resolve-review-threads post only from `pr/`. The four tracker-side posters stay: backlink-shipped-issues,
    // ensure-traceable-issue and manage-debt post from
    // `tracker/{provider}/`, and so does ensure-pr-ready — a tracker operation whose
    // per-provider reference carries the PR skeleton too, so both of its PR-body
    // writes (step 4a's create and step 4b's scrub-then-edit) sit beside its
    // tracker half.
    const EXPECTED_WITHOUT_PR_HOST = [
      'manage-debt',
      'backlink-shipped-issues',
      'ensure-traceable-issue',
      'ensure-pr-ready',
    ];
    const narrowed = sinkCorpusWithoutPrHost();
    const opNames: readonly string[] = GIT_OPERATIONS;
    const postingOps = opNames.filter(op =>
      isPostingSection(extractOpSectionOrEmpty(narrowed, op)),
    );
    // A NAMED set, not a count: a count of 4 is equally satisfied by losing
    // `ensure-pr-ready` and gaining an unrelated op, which would be a real
    // regression reported as agreement (the `scanned > 0` anti-pattern, one level up).
    expect(
      [...postingOps].sort(),
      `without references/${PR_HOST_DESTINATION_ROOT}/ the posting set must fall from 7 to exactly these 4 ` +
      'ops — a set that does not move proves the union corpus was never load-bearing',
    ).toEqual([...EXPECTED_WITHOUT_PR_HOST].sort());
  });

  it('D11: no gh call passes a body inline — every body reaches GitHub through a scrubbed file (bypass guard)', () => {
    // The forward guard above only inspects ops that ALREADY use --body-file, so it is
    // blind to a bypass: `gh pr create --body "…"` posts an unscrubbed body and would
    // never be visited. This guard is the reverse check — it fails on any inline body
    // form anywhere in the scanned corpus, which is exactly how a new sink escapes D11.
    //
    // #341 widened it again on both axes:
    //   pattern — continuations are folded first and the forms are a named table
    //     (INLINE_BODY_SHAPES), so a backslash-continued `gh issue create` and a
    //     `--comment` attached to a close are sinks like any other;
    //   scope  — every installed agent, command, rule and skill, not just the Git
    //     agent's own neighbourhood. A posting recipe in the review-methodology
    //     skill was a publication path outside both the D10 gate and the D11
    //     scrub, and nothing was looking at it.
    const { corpus } = cachedInlineBodyCorpus();
    const offenders = collectInlineBodyOffenders(corpus);
    expect(
      corpus.length,
      'inline-body scan corpus is empty — the guard would pass by scanning nothing',
    ).toBeGreaterThan(1);
    // The posting recipes live in github-posting.md. A corpus without it would leave
    // every recipe that posts a body unread, and the empty offender list below would
    // certify nothing.
    expect(
      corpus.some(entry => entry.path === GITHUB_POSTING_MD_PATH),
      'github-posting.md is not in the inline-body scan — its posting recipes would be unpoliced',
    ).toBe(true);

    // D-INLINE-BODY-EXCLUSIONS — an inline-body recipe in references/github-api.md or
    // references/github-posting.md is allowed only when KNOWN_GITHUB_API_INLINE_BODIES
    // names it by the exact text an
    // INLINE_BODY_SHAPES entry matched. The list is empty, so the corpus must hold no
    // inline body at all. Declaring an exception rather than narrowing the scope back is
    // what keeps a named exception from being a weakened guard (§14.6's release.md
    // precedent); narrowing the scope would have been.
    expect(
      collectUndeclaredOffenders(offenders, KNOWN_GITHUB_API_INLINE_BODIES),
      'D11 bypass: inline body form(s) found — route the body through the scrubber and ' +
      'post with --body-file / -F body=@ / --notes-file',
    ).toEqual([]);

    // The list must stay live: an entry that matches nothing is a stale exclusion
    // silencing a line that no longer exists.
    expect(
      collectStaleExclusions(offenders, KNOWN_GITHUB_API_INLINE_BODIES),
      'declared github-api.md / github-posting.md exclusion(s) no longer match anything — delete them from the list',
    ).toEqual([]);

    // Non-vacuous: the pattern must still match BOTH shapes P2-S7 guarded against —
    // the pre-existing one and the release-notes arm — now reported by name.
    expect(
      matchInlineBodyShapes('gh pr create --title "x" --body "unscrubbed"').map(h => h.shape),
      'bypass guard no longer matches a known-bad inline body form — the guard is inert',
    ).toEqual(['long-flag']);
    expect(
      matchInlineBodyShapes('gh release create v1 --notes "unscrubbed"').map(h => h.shape),
      'bypass guard no longer matches an inline release-notes body — that arm is inert',
    ).toEqual(['long-flag']);
  });

  it('D11: shape table probe — each of the five inline-body shapes fires, and the scrubbed forms do not', () => {
    // One arm per INLINE_BODY_SHAPES entry, each proven live on its own:
    // a five-way alternation inside one regex cannot say which branch carried a
    // match, so a dead arm would be invisible behind the four that still work.
    const positives: readonly (readonly [string, string, string])[] = [
      ['long-flag', 'inline PR body', 'gh pr create --title "x" --body "unscrubbed"'],
      [
        'long-flag',
        // The joiner is what makes this reachable: the `--body` sits four lines
        // below its verb, which is how every real offender #341 found was written.
        'backslash-continued issue body',
        'gh issue create \\\n    --title "Bug" \\\n    --label "bug" \\\n    --body "$(cat <<\'EOF\'',
      ],
      ['long-flag', 'body attached to a close', 'gh issue close 12 --comment "## Archived'],
      ['short-flag', 'short PR body flag', 'gh pr create --title "x" -b "unscrubbed"'],
      ['api-field', 'REST body field', "gh api repos/o/r/pulls/1/comments -f body=\"$BODY\""],
      ['unscrubbed-file', 'a file the scrubber never wrote', 'gh release create v1 --notes-file CHANGELOG.md'],
      ['unscrubbed-api-file', 'a file ref the scrubber never wrote', 'gh api graphql -F body=@reply.txt'],
    ];
    const missed = positives
      .filter(([shape, , text]) => !matchInlineBodyShapes(text).some(h => h.shape === shape))
      .map(([shape, label]) => `${shape}: ${label}`);
    expect(
      missed,
      `inline-body shape(s) that no longer fire on their own known-bad sample — the arm is ` +
      `inert and the corpus is unpoliced for that form:\n  ${missed.join('\n  ')}`,
    ).toEqual([]);

    // GREEN controls. A collector that flagged everything would satisfy the arms
    // above and still be useless; these are the forms the recipes are supposed to
    // end up in, plus the two prose shapes that must never read as commands.
    const negatives: readonly (readonly [string, string])[] = [
      ['scrubbed body file', 'gh issue comment 12 --body-file "$DEVFLOW_BODY"'],
      ['scrubbed api body file', 'gh api repos/o/r/pulls/1/comments -F body=@"$DEVFLOW_BODY"'],
      ['scrubbed notes file', 'gh release create v1 --notes-file "$DEVFLOW_NOTES"'],
      [
        'the github-api.md head blockquote',
        '> via `--body-file` / `-F body=@`, `$DEVFLOW_NOTES` via `--notes-file` — chained',
      ],
      ['a pipe ends the command', 'gh pr diff "$PR_NUMBER" --name-only | grep -n "^src/a.ts$"'],
      ['-b names a branch, not a body', 'gh pr checkout 123 -b review/pr-123'],
      [
        // The shipped manage-debt size check, verbatim: a `gh issue` verb, the bare
        // word `body` twice, and no body ever leaves. `--json body` is the closest
        // real text in the corpus to a sink, so it is the control worth keeping.
        'a --json field named body is a read, not a post',
        "current_body=$(gh issue view $TECH_DEBT_ISSUE --json body -q '.body')",
      ],
    ];
    const falsePositives = negatives
      .flatMap(([label, text]) => matchInlineBodyShapes(text).map(h => `${label} → ${h.shape}: ${h.match}`));
    expect(
      falsePositives,
      `scrubbed or prose form(s) reported as inline bodies — a guard that flags the correct ` +
      `recipe teaches the next author to work around it:\n  ${falsePositives.join('\n  ')}`,
    ).toEqual([]);
  });

  it('D11: known-bad probe — every unscrubbed posting recipe is reported by the same collector', () => {
    // The live arms above assert an EMPTY offender list, which a collector that
    // matched nothing would also satisfy. This drives the SAME collector over the
    // known-bad corpus, so a shape that stopped matching is named here.
    const offenders = collectInlineBodyOffenders(unscrubbedPostingCorpus());
    const reported = new Set(offenders.map(o => o.file));
    const unreported = unscrubbedPostingCorpus()
      .filter(entry => !reported.has(entry.path))
      .map(entry => entry.content);
    expect(
      unreported,
      `known-bad posting recipe(s) the inline-body shapes no longer see — each one posts a body ` +
      `devflow composed without scrubbing it:\n  ${unreported.join('\n  ')}`,
    ).toEqual([]);

    // Double spaces are the joiner's signature: the space before a `\` survives and
    // the fold adds its own, so a match spelled with single spaces would be a match
    // against text the collector never produces.
    const texts = offenders.map(o => o.match);
    const expected = [
      'gh issue create  --title "Bug: Login fails for SSO users"  --label "bug,priority-high"  --assignee "username"  --body ',
      'gh issue close $old_issue --comment ',
      'gh issue create  --title "Tech Debt Backlog"  --label "tech-debt"  --body ',
      ' -f body=',
      '--notes-file C',
    ];
    const absent = expected.filter(text => !texts.includes(text));
    expect(
      absent,
      `the shapes no longer produce the matched text they used to:\n  ${absent.join('\n  ')}`,
    ).toEqual([]);
  });

  it('D11: the scan reaches the whole installed prompt surface, not just the Git agent neighbourhood', () => {
    const { corpus, agents, generated } = cachedInlineBodyCorpus();
    // Provenance, not a total: a corpus floor met by the skills tree alone would
    // still claim to scan agents, commands and rules.
    expect(
      agents,
      'every declared agent must be scanned — a missing one is a prompt nobody policed',
    ).toBe(getAllAgentNames().length);
    expect(
      generated,
      'the generated tracker references must be scanned — they hold the posting mechanics',
    ).toBeGreaterThanOrEqual(TRACKER_GITHUB_OPS.length + GIT_CROSS_CUTTING_DOCS.length);

    // Sentinels rather than per-tree counts: a count would be a floor someone has to
    // register and re-register every time a skill or command lands, and the property
    // is reach, not size.
    const paths = new Set(corpus.map(e => e.path));
    const sentinels = [
      path.join(ROOT, 'dist', 'agents', 'review.md'),
      path.join(ROOT, 'dist', 'agents', 'git.md'),
      path.join(skillsDir(), 'review-methodology', 'references', 'patterns.md'),
      path.join(commandsDir(), 'release.md'),
      path.join(rulesDir(), 'security.md'),
    ];
    const unreached = sentinels.filter(p => !paths.has(p));
    expect(
      unreached,
      `these files are installed in front of a model and are not in the scan:\n  ${unreached.join('\n  ')}`,
    ).toEqual([]);
    expect(
      corpus.length,
      'the deduped corpus collapsed — the scan is far smaller than the installed surface',
    ).toBeGreaterThan(200);
  });

  it('D11: known-bad probe — an undeclared offender is reported by the same forward collector', () => {
    // The live forward arm runs over a corpus that holds no inline body, so its
    // empty result proves the corpus and not the predicate. Seed one offender and
    // drive the SAME collector: a filter that stopped reporting extras takes this
    // probe red alongside the guard it backs.
    const seeded: InlineBodyOffender[] = [
      { file: GITHUB_API_MD_PATH, shape: 'long-flag', match: 'gh pr create --title "x" --body ' },
      { file: GITHUB_POSTING_MD_PATH, shape: 'long-flag', match: 'gh pr create --title "x" --body ' },
      { file: SIBLING_REFERENCE_MD_PATH, shape: 'long-flag', match: 'gh pr create --title "x" --body ' },
    ];
    expect(
      collectUndeclaredOffenders(seeded, KNOWN_GITHUB_API_INLINE_BODIES),
      'an inline body with no declared exception must be reported — otherwise the forward arm ' +
      'is green because it filtered everything away, not because the corpus is clean',
    ).toEqual([
      `${GITHUB_API_MD_PATH}: gh pr create --title "x" --body `,
      `${GITHUB_POSTING_MD_PATH}: gh pr create --title "x" --body `,
      `${SIBLING_REFERENCE_MD_PATH}: gh pr create --title "x" --body `,
    ]);
    // …and a declared one is excused, so the exception mechanism itself still works —
    // but only in the two hand-authored GitHub references. The identical match text in a
    // sibling reference is still reported, which is the file-scoping half of the predicate.
    expect(
      collectUndeclaredOffenders(seeded, [seeded[0].match]),
      'a declared exception must excuse its match in github-api.md and github-posting.md ONLY — ' +
      'the same text in another scanned reference must still be reported, or the exception list ' +
      'silences files it was never scoped to',
    ).toEqual([`${SIBLING_REFERENCE_MD_PATH}: gh pr create --title "x" --body `]);
  });

  it('D11: known-bad probe — a declared exception that matches nothing is reported by the same reverse collector', () => {
    // The reverse arm ranges over KNOWN_GITHUB_API_INLINE_BODIES, which is empty, so
    // it is vacuous on the live inputs. Seed the list instead and drive the
    // SAME collector, so the ratchet that forces a stale entry out is proven live.
    const offenders: InlineBodyOffender[] = [
      { file: GITHUB_API_MD_PATH, shape: 'api-field', match: '-f body=' },
    ];
    expect(
      collectStaleExclusions(offenders, ['-f body=', 'gh pr create --title "gone" --body ']),
      'an exception matching no offender must be reported — otherwise the list can be left ' +
      'half-drained and keeps silencing text that no longer exists',
    ).toEqual(['gh pr create --title "gone" --body ']);
  });

  it('D11: ensure-pr-ready scrubs the PR body it creates (gh pr create is a publication sink)', () => {
    // Mode 'union' [DR-18]: step 4a — which states both the scrub and the
    // `--body-file` create it gates — is PR-host mechanics written once and
    // expanded into every provider's ensure-pr-ready reference.
    const sec = extractOpSection(cachedSinkCorpus(), 'ensure-pr-ready', 'union');
    // extractOpSection throws when the anchor is absent — sec.length is always > 0 here (not a guard).
    expect(
      sec,
      'ensure-pr-ready: gh pr create must post --body-file "$DEVFLOW_BODY" — a PR body is published at repo visibility like any comment',
    ).toContain('gh pr create … --body-file "$DEVFLOW_BODY"');
    expect(
      sec,
      'ensure-pr-ready: PR creation must reference the Comment-sink scrub (D11)',
    ).toContain('Comment-sink scrub (D11)');
  });

  it('D11: ensure-pr-ready known-bad probe — the create sink is in the tracker trees', () => {
    // Non-vacuity for the widening above. The probe asks for the CREATE call
    // specifically: each ensure-pr-ready reference holds two scrubbed writes (4a's
    // create and 4b's edit), and asking for "Comment-sink scrub (D11)" would not say
    // which one the narrowed corpus lost. ensure-pr-ready is a tracker operation, so
    // dropping the PR-host tree must NOT lose it, and dropping the tracker trees must.
    expect(
      extractOpSection(sinkCorpusWithoutPrHost(), 'ensure-pr-ready', 'union'),
      'ensure-pr-ready is a tracker operation: the PR-host tree is not where its create sink lives',
    ).toContain('gh pr create … --body-file "$DEVFLOW_BODY"');
    expect(
      extractOpSectionOrEmpty(sinkCorpusWithout('tracker/'), 'ensure-pr-ready'),
      'step 4a\'s `gh pr create` sink must live in the per-provider ensure-pr-ready references only',
    ).not.toContain('gh pr create … --body-file "$DEVFLOW_BODY"');
  });

  it('D11: erasure guidance — rotation (/rotat/i) and edit-history retention are documented', () => {
    expect(content, 'D11: rotation guidance (/rotat/i) missing — a found live secret requires rotation, not just deletion').toMatch(/rotat/i);
    expect(content, 'D11: "edit history" retention note missing — GitHub retains edit history; deletion is not remediation').toContain('edit history');
  });

  // ── Guard 7b: GAP-25 single-authority literals ─────────────────────────────
  //
  // Two rules over `dist/agents/git.md ∪ src/assets/skills/git/**`. Both are absence
  // assertions, so each carries a probe that runs the SAME collector over a
  // known-bad corpus — the fix is never un-landed to show red.

  it('GAP-25: no `sleep 60` survives in git.md ∪ skills/git/** — D4 says STOP, not wait', () => {
    const hits = collectLiteralOccurrences(gitAuthorityCorpus(), 'sleep 60');
    expect(
      hits,
      'a rate-limit `sleep 60` is a second, opposed policy alongside D4\'s "STOP the ' +
      'fan-out and report THROTTLED". Waiting out an active secondary limit extends ' +
      `GitHub's penalty window:\n  ${hits.join('\n  ')}`,
    ).toEqual([]);
  });

  it('GAP-25 probe: the known-bad `sleep 60` recipes are reported by the same collector', () => {
    const hits = collectLiteralOccurrences(rateLimitSleepCorpus(), 'sleep 60');
    expect(
      hits.length,
      'the collector must find every known-bad `sleep 60` site — otherwise the rule above is ' +
      'satisfied by a scan that reads nothing',
    ).toBe(RATE_LIMIT_SLEEP_SAMPLES.length);
    expect(
      collectLiteralOccurrences(rateLimitSleepCorpus(), 'sleep 90'),
      'a literal the corpus does not carry must not be reported — the collector has to discriminate',
    ).toEqual([]);
  });

  it('GAP-25: the learn-conventions branch bound is stated exactly once', () => {
    // NOT COVERED, deliberately (what the corpus cannot see is written down
    // rather than inferred from a green count). `gitAuthorityCorpus()` is the AUTHORED
    // preload surface only, so it cannot see `dist/skills/git/references/`, where the
    // OPERATIVE bound now lives in its command spelling
    // (`learn-conventions.md:22`, `… | head -50`). Widening the corpus is refused:
    // the property here is "one authority within the text a spawn preloads",
    // and a joined corpus would only prove that the literal exists somewhere while
    // losing the scope that makes the count mean anything. The moved spelling is not
    // unpinned by that refusal — `learn-conventions: branch scan bound (head -50) is
    // present` reads it union-mode over the sink corpus. What no guard asserts is that
    // the two spellings agree on the NUMBER; a prose `≤50 branches` beside a `head -80`
    // is the shape that would survive both.
    const hits = collectLiteralOccurrences(gitAuthorityCorpus(), '≤50 branches');
    expect(
      hits,
      'the bounded-scan branch limit must be declared exactly once across git.md ∪ ' +
      'skills/git/**; a second statement is a second authority on the bound:\n  ' +
      hits.join('\n  '),
    ).toHaveLength(1);
  });

  it('GAP-25 probe: a seeded second statement of the bound is detected', () => {
    const corpus = [
      ...gitAuthorityCorpus(),
      { path: '/synthetic/second-authority.md', content: 'scan ≤50 branches for prefixes\n' },
    ];
    expect(
      collectLiteralOccurrences(corpus, '≤50 branches').length,
      'the collector must see a second statement — otherwise the count assertion is inert',
    ).toBe(2);
  });

  // ── Guard 7c: AC-2.13 — no surviving D-label lacks its definition (E10) ────
  //
  // P2-S5 cut 3 keeps a two-row inline legend (D4, D11) and re-homes D1–D3 / D5–D10
  // to the generated references/decision-markers.md. Asserted as a SET RELATION, not
  // row by row: a per-row check passes while a label nobody remembered goes
  // undefined, which is the exact failure the cut can cause.
  //
  // NOTE on the AC's wording. It was drafted as "referenced ⊆ defined in git.md's
  // inline legend", which the cut makes unsatisfiable by construction — moving those
  // definitions out is the cut. The relation below is the AC's stated property ("no
  // surviving label lacks its definition") over the set of places a definition may
  // now live, plus the separate clause that D4 and D11 are defined ONLY inline.

  it('AC-2.13: every D-label used in git.md is defined in the inline legend or decision-markers.md', () => {
    const defined = new Set([
      ...collectLegendDefinitions(content),
      ...collectLegendDefinitions(readGeneratedReference('decision-markers.md')),
    ]);
    const undefinedLabels = [...collectLabelReferences(content)].filter(l => !defined.has(l));
    expect(
      undefinedLabels,
      `D-label(s) used in git.md with no definition in the inline legend or ` +
      `references/decision-markers.md: ${undefinedLabels.join(', ')}`,
    ).toEqual([]);
    expect(defined.size, 'no D-label definitions were parsed at all — the relation is vacuous')
      .toBeGreaterThanOrEqual(11);
  });

  it('AC-2.13: D4 and D11 are defined inline and ONLY inline (E10)', () => {
    const inline = collectLegendDefinitions(content);
    const rehomed = collectLegendDefinitions(readGeneratedReference('decision-markers.md'));
    expect(
      [...inline].sort(),
      'the inline legend must define exactly D4 and D11 — their controls are always-loaded, ' +
      'so making either definition a file the spawn might not have lets that control go missing',
    ).toEqual(['D11', 'D4']);
    expect(
      [...inline].filter(label => rehomed.has(label)),
      'a label is defined in both places — two authorities for one definition',
    ).toEqual([]);
    expect(rehomed.size, 'decision-markers.md defines nothing — the cut dropped the rows')
      .toBeGreaterThan(0);
  });

  it('AC-2.13 known-bad probe: a referenced label with no definition is reported', () => {
    const seeded = `${content}\n| \`some-op\` | does a thing (D42) | none |\n`;
    const defined = new Set([
      ...collectLegendDefinitions(content),
      ...collectLegendDefinitions(readGeneratedReference('decision-markers.md')),
    ]);
    expect(
      [...collectLabelReferences(seeded)].filter(l => !defined.has(l)),
      'the collectors must see an undefined label — otherwise the set relation is inert',
    ).toEqual(['D42']);
  });

  // ── Guard 8: D9 caller guard (AC-0.5) ──────────────────────────────────────

  it('D9: resolve.mds and dist/commands/resolve.md carry the D9 rule literal from the reference (AC-0.5)', () => {
    // The seam test deliberately ignores D9: lines (DECISION_ANNOTATION_KEYS), so this
    // guard is the only cross-file pin for the D9 caller-contract.
    // Authoritative source: the resolve-review-threads reference's D9 paragraph (NOT the
    // operations-table row in git.md, which has different casing and backtick-quoted terms).
    const sec = extractOpSection(soleCorpus, 'resolve-review-threads', 'sole');
    // Unique fragment: the reference uses 'ONLY' (uppercase) and 'verdict == FIXED' (with ==),
    // whereas the table row uses 'only' (lowercase) and 'verdict `FIXED`' (backtick-quoted, no ==).
    const D9_RULE_FRAGMENT = 'ONLY when VERIFICATION_STATUS == PASS AND verdict == FIXED AND commit_sha non-empty';
    expect(
      sec,
      'the resolve-review-threads reference must contain the authoritative D9 rule fragment',
    ).toContain(D9_RULE_FRAGMENT);
    // RED proof: any string lacking this exact fragment would fail the assertions below.
    const resolveMds = loadFile('src/assets/commands/resolve.mds');
    expect(
      resolveMds,
      'resolve.mds must carry the D9 rule fragment from the resolve-review-threads reference (seam test ignores D9: lines)',
    ).toContain(D9_RULE_FRAGMENT);
    const resolveDist = requireDistFile('resolve.md');
    expect(
      resolveDist,
      'dist/commands/resolve.md must carry the D9 rule fragment from the resolve-review-threads reference',
    ).toContain(D9_RULE_FRAGMENT);
  });

  // ── Guard 9: D4 degradation clauses (AC-0.6) ───────────────────────────────

  it('manage-debt: **Degradation (D4):** clause and (pending — TRACEABILITY: DEGRADED site present (AC-0.6a)', () => {
    const sec = extractOpSection(soleCorpus, 'manage-debt', 'sole');
    expect(
      sec,
      'manage-debt: **Degradation (D4):** clause missing — every remote op must degrade gracefully',
    ).toContain('**Degradation (D4):**');
    expect(
      sec,
      'manage-debt: (pending — TRACEABILITY: DEGRADED site missing — caller must see the degraded state',
    ).toContain('(pending — TRACEABILITY: DEGRADED');
  });

  it('every REQUIRED_OP with remote I/O carries **Degradation (D4):** (AC-0.6b)', () => {
    // "Does remote I/O": the op set is derived from REQUIRED_OPS, but the remote-I/O
    // indicators below are an explicit list (not derived from op text). The base resolver
    // is one of them: it fetches from the remote.
    // D4 scope: all ops that call gh CLI or a remote tracker (posting, mutation, or read-only fetch).
    // G1 added D4 to fetch-issue (~:268) and fetch-issues-batch (~:314) — both fetch remotely via gh.
    // Two corpora, one per question, and the split is the point:
    //   DETECTION reads each op's single reference for the GitHub provider — the
    //     file the agent tells a spawn to read, which carries both the contract and
    //     the steps. Not the full sink corpus: over it an op is detected as
    //     remote-I/O through ANY provider's mechanics, a different guard about
    //     different files.
    //   D4 EVIDENCE is 'sole' over the same references — each op's degradation notes
    //     are in the reference the spawn reads to run it (D-OP-ONE-REF), and the
    //     generic D4 contract that governs every op stays in git.md.
    const remoteOps: string[] = [];
    const missingD4: string[] = [];
    for (const op of REQUIRED_OPS) {
      const sec = extractOpSection(operationReferencesCorpus(), op, 'sole');
      // Remote I/O indicators: body-file posting, git push, explicit gh subcommands
      // that write state, plus read-only API calls (gh api, gh issue view/list, GraphQL,
      // and backtick-quoted `gh` which appears in D4 lines of fetch-issue/fetch-issues-batch).
      const doesRemoteIO =
        sec.includes('--body-file') ||
        sec.includes('-F body=@') ||
        sec.includes('git push') ||
        sec.includes('gh pr merge') ||
        sec.includes('gh pr comment') ||
        sec.includes('gh issue comment') ||
        sec.includes('gh release create') ||
        sec.includes('gh pr review') ||
        sec.includes('gh api') ||
        sec.includes('gh issue view') ||
        sec.includes('gh issue list') ||
        /graphql/i.test(sec) ||
        sec.includes('`gh`') ||
        sec.includes('resolve-base.cjs');
      if (!doesRemoteIO) continue;
      // D4 evidence: either the formal `**Degradation (D4):**` label or an inline
      // TRACEABILITY: DEGRADED site (ops that carry the degradation concept but use
      // the inline form rather than a separate labelled clause — e.g. setup-task,
      // create-release in git.md@5fc76aa).
      const own = extractOpSection(soleCorpus, op, 'sole');
      const hasD4Evidence = own.includes('**Degradation (D4):**') || own.includes('TRACEABILITY: DEGRADED');
      remoteOps.push(op);
      if (!hasD4Evidence) missingD4.push(op);
    }
    // Non-vacuity: fetch-issue and fetch-issues-batch must be detected as remote-I/O.
    expect(
      remoteOps,
      'non-vacuity: fetch-issue must be detected as remote-I/O (backtick-quoted `gh` in its D4 line)',
    ).toContain('fetch-issue');
    expect(
      remoteOps,
      'non-vacuity: fetch-issues-batch must be detected as remote-I/O (gh api graphql in Process)',
    ).toContain('fetch-issues-batch');
    expect(
      remoteOps,
      'create-release must stay detected as remote-I/O: its steps carry `gh release create`, which ' +
      'every provider\'s create-release reference holds beside the provider\'s shipped-issues step',
    ).toContain('create-release');
    expect(
      remoteOps.length,
      'no REQUIRED_OPS detected as remote-I/O — guard is vacuous',
    ).toBeGreaterThan(0);
    // A FLOOR, not a `> 0` shrug. `> 0` is met by one op, so it could not tell a
    // corpus narrowing from a real removal — which is exactly what a 'sole'
    // detection read does here (15 → 14, silently). Registered as
    // git-agent-remote-io-ops in numeric-floors.json; 14 → 15 with #363's
    // update-pr-evidence, 15 → 16 with #364's associate-release.
    expect(
      remoteOps.length,
      `remote-I/O ops detected: ${remoteOps.length} [${remoteOps.join(', ')}] — the set may only ` +
      'grow. A drop means either an op stopped touching the remote or the corpus this guard ' +
      'reads got narrower; both need a decision, not a green run',
    ).toBeGreaterThanOrEqual(16); // floor: git-agent-remote-io-ops (numeric-floors.json)
    expect(
      missingD4,
      `REQUIRED_OPS with remote I/O missing **Degradation (D4):** clause: [${missingD4.join(', ')}]`,
    ).toHaveLength(0);
  });

  it('resolve.mds and dist/commands/resolve.md have 4 (pending sites each naming DEGRADED on the same line (AC-0.6c)', () => {
    // The four sites in resolve.mds (lines 244, 354, 501, 541) all mention TRACEABILITY: DEGRADED
    // on the same line — either directly or as the "or" alternative. AC-0.6 pins the count at 4.
    // If A1 reports 5 sites, assert the true number and note the AC says 4.
    function pendingLines(content: string): string[] {
      return content.split('\n').filter(l => l.includes('(pending'));
    }
    function linesWithoutDegraded(lines: string[]): string[] {
      return lines.filter(l => !l.includes('DEGRADED'));
    }
    const resolveMds = loadFile('src/assets/commands/resolve.mds');
    const mdsLines = pendingLines(resolveMds);
    expect(mdsLines.length, 'resolve.mds: expected 4 (pending sites (AC-0.6)').toBe(4);
    expect(
      linesWithoutDegraded(mdsLines),
      'resolve.mds: every (pending line must name DEGRADED on the same line',
    ).toHaveLength(0);
    const resolveDist = requireDistFile('resolve.md');
    const distLines = pendingLines(resolveDist);
    expect(distLines.length, 'dist/commands/resolve.md: expected 4 (pending sites (AC-0.6)').toBe(4);
    expect(
      linesWithoutDegraded(distLines),
      'dist/commands/resolve.md: every (pending line must name DEGRADED on the same line',
    ).toHaveLength(0);
  });

  // ── Guard 10: Containment guard (AC-0.10) ──────────────────────────────────
  // AC-0.10 mechanisation record (P0-S11): "every op Output block rendering a remote-sourced field"
  // is split into two independent assertions — one per containment class (Principle 8):
  //
  //   (a) <untrusted-issue-body>: setup-task, fetch-issue, fetch-issues-batch wrap issue bodies.
  //       Non-vacuity proof: on main, <untrusted-issue-body> appears ZERO times → floor 3 fails.
  //       The prior combined predicate (<untrusted-issue-body> OR <external-thread>) scored 3 on
  //       main from the pre-existing <external-thread> ops, making the issue-body detection vacuous.
  //
  //   (b) <external-thread>: fetch-review-threads, post-resolution-summary.
  //       Pre-existing on main (stabilisation assertion, named-set ensures no silent op drift).
  //
  // OP-SCOPED: an op's slice is its OWN section, cut at the next unfenced `## ` heading, so the
  // shared `## Principles` / `## Boundaries` trailer can never satisfy the predicate for the last
  // operation in the file. Every listed op carries its containment marker itself:
  // `fetch-review-threads` wraps the bodies it returns, while `post-resolution-summary`
  // states the non-reproduction half of Principle 8 for the remote-derived artifact it posts.

  /**
   * The remote-body placeholders a summary op's compose template must never carry.
   *
   * Declared at describe scope so the negative arm and its known-bad probe read the
   * SAME predicate. Spelling the alternation twice would leave the probe green after
   * the live arm was narrowed — an absence check proven by a regex the live arm no
   * longer uses proves nothing about the live arm.
   */
  const REMOTE_PLACEHOLDER_RE = /\{body\}|\{description\}|\{title\}/;

  /**
   * The surface a summary op's negative arm scans: its section in EVERY corpus file
   * that declares it, in mode 'union'.
   *
   * One function for the live arm and its known-bad probe, so the probe exercises
   * the arm's corpus choice and not only its regex. The live arm additionally pins
   * a witness that lives only outside git.md, so a scope that shrinks back to the
   * agent file fails loudly instead of passing an absence check over less text.
   */
  const summaryComposeSurface = (corpus: CorpusEntry[], op: string): string =>
    extractOpSection(corpus, op, 'union');

  it('containment (AC-0.10): ops rendering remote-sourced fields wrap them in containment tags (op-scoped)', () => {
    const opNames: readonly string[] = GIT_OPERATIONS;
    /** An operation's own section — cut at the next unfenced `## `, never a shared trailer. */
    const opSection = (op: string) => extractOpSection(soleCorpus, op, 'sole');

    // ── (a) Issue-body containment ────────────────────────────────────────────
    // Predicate: <untrusted-issue-body> ONLY.
    // Named set: ensures an unrelated op cannot satisfy the floor by accident.
    // Non-vacuity: on main's git.md, 0 ops have <untrusted-issue-body> → the floor-3 assertion below FAILS.
    const EXPECTED_ISSUE_BODY_OPS = ['setup-task', 'fetch-issue', 'fetch-issues-batch'];
    const opsWithUntrustedIssueBody = opNames.filter(
      op => opSection(op).includes('<untrusted-issue-body>'),
    );
    for (const expectedOp of EXPECTED_ISSUE_BODY_OPS) {
      expect(
        opsWithUntrustedIssueBody,
        `containment (issue-body): expected '${expectedOp}' to wrap issue content in <untrusted-issue-body>`,
      ).toContain(expectedOp);
    }
    expect(
      opsWithUntrustedIssueBody.length,
      `containment (issue-body): expected >= 3 ops with <untrusted-issue-body>; found [${opsWithUntrustedIssueBody.join(', ')}]`,
    ).toBeGreaterThanOrEqual(3); // floor: containment-issue-body-floor (numeric-floors.json)

    // ── (b) External-thread containment ──────────────────────────────────────
    // Predicate: <external-thread> ONLY.
    // Named set: stabilises the set; any silent removal of an expected op is loud.
    // These ops pre-existed on main; the assertion existed there too — its non-vacuity
    // is proved by the named-set: removing <external-thread> from any listed op fails toContain.
    const EXPECTED_EXTERNAL_THREAD_OPS = ['fetch-review-threads', 'post-resolution-summary'];
    // Every op's non-reproduction reminder is in its own reference (D-OP-ONE-REF), so both
    // are read in 'sole' mode.
    const opsWithExternalThread = opNames.filter(
      op => opSection(op).includes('<external-thread>'),
    );
    for (const expectedOp of EXPECTED_EXTERNAL_THREAD_OPS) {
      expect(
        opsWithExternalThread,
        `containment (external-thread): expected '${expectedOp}' to carry <external-thread> in its section`,
      ).toContain(expectedOp);
    }
    expect(
      opsWithExternalThread.length,
      `containment (external-thread): expected >= 2 ops with <external-thread>; found [${opsWithExternalThread.join(', ')}]`,
    // LOWERED 3 -> 2 by #756 (a deliberate exception to "a floor may only rise") on 2026-11-05: the
    // post-wave-report operation, one of the three that wrapped remote thread text, left with the dynamic
    // feature; the two named ops above still carry the tag. Old value 3; accepted by the maintainer 2026-11-05.
    ).toBeGreaterThanOrEqual(2); // floor: containment-external-thread-floor (numeric-floors.json)

    // Negative arm: summary/reply ops must not interpolate remote body placeholders.
    //
    // Mode 'union' [DR-18]: each of these ops is read over every file that declares it
    // — references/pr/ for the two review-summary ops — and a placeholder is most likely
    // to appear in a compose template. A negative check narrowed to one file goes blind
    // exactly where the risk is (the same reasoning that keeps `learn-conventions`'
    // negative arm on the sink corpus).
    //
    // In-scope witness: every compose template states the 60000-char cap, and the
    // contract block does not. A surface without `60000` is not reading the compose
    // half, and the absence check below would be green over the wrong text.
    const SUMMARY_OPS = ['post-review-summary', 'post-resolution-summary'];
    for (const op of SUMMARY_OPS) {
      const surface = summaryComposeSurface(cachedSinkCorpus(), op);
      expect(
        surface,
        `${op}: the negative arm is not reading the compose template — its 60000 cap is missing ` +
        'from the scanned surface',
      ).toContain('60000');
      // {body} / {description} / {title} as MDS template placeholders (curly-brace form)
      // would echo remote origin content verbatim. Shell vars ($DEVFLOW_BODY) are safe.
      expect(
        REMOTE_PLACEHOLDER_RE.test(surface),
        `${op}: must not interpolate remote body fields ({body}/{description}/{title}) in its Output template`,
      ).toBe(false);
    }
  });

  it('containment negative arm known-bad probe: a placeholder seeded in a pr/ body is reported', () => {
    // The arm above is an ABSENCE check over a corpus that spans two files, and an
    // absence proves nothing until a seeded hit is caught. Seeds `{title}` into the
    // PR-host compose template and drives the arm's own surface function and
    // predicate over it; the arm's in-scope witness is what holds the live call on
    // that same surface.
    const seeded = seedPrHostFile(
      'post-review-summary',
      c => `${c}\nEcho the thread {title} verbatim.\n`,
    );
    expect(
      REMOTE_PLACEHOLDER_RE.test(summaryComposeSurface(seeded, 'post-review-summary')),
      'a remote placeholder seeded in the PR-host compose template must be detected — otherwise ' +
      'the negative arm is only reading the contract half of the reference',
    ).toBe(true);
  });

  // ── Guard 11: D11 matchCount + known-bad probe (M9, AC-0.8) ────────────────

  it('D11: extractOpSectionFromCorpus matchCount is surfaced for union calls (non-vacuous, AC-0.8)', () => {
    // The extractOpSection wrapper in this file discards matchCount — this test calls
    // extractOpSectionFromCorpus directly to assert the matchCount contract [DR-18].
    // Exact expectation: count how many sink-corpus files contain the anchor independently,
    // then assert matchCount equals that count (exact count, not an unfalsifiable >= 1).
    const sinkCorpus = cachedSinkCorpus();
    const expectedMatchCount = sinkCorpus.filter(
      e => e.content.includes('## Operation: post-review-summary'),
    ).length;
    expect(
      expectedMatchCount,
      'expected matchCount must be > 0 — otherwise the union guard would be vacuous',
    ).toBeGreaterThan(0);
    const { content: sec, matchCount } = extractOpSectionFromCorpus(
      sinkCorpus, 'post-review-summary', { mode: 'union' },
    );
    expect(
      matchCount,
      `union matchCount for post-review-summary must be exactly ${expectedMatchCount} — computed independently from the corpus`,
    ).toBe(expectedMatchCount);
    expect(sec.length, 'union result content must be non-empty').toBeGreaterThan(0);
  });

  it('the `## Operation:` anchor is line-bounded: `fetch-issue` does not pull in `fetch-issues-batch`', () => {
    // Read over the REAL sink corpus, not a fixture: the collision is a property of the
    // shipped operation roster (`fetch-issue` is a prefix of `fetch-issues-batch`), so a
    // synthetic pair would prove the extractor fixed without proving this corpus clean.
    // An unbounded `indexOf('## Operation: fetch-issue')` matched
    // `fetch-issues-batch.md`'s own line-1 heading at offset 0, so every union lookup
    // for `fetch-issue` returned the sibling operation's entire mechanics file as well.
    const sinkCorpus = cachedSinkCorpus();
    const { content: sec, matchCount } = extractOpSectionFromCorpus(
      sinkCorpus, 'fetch-issue', { mode: 'union' },
    );
    expect(
      sec,
      'the `fetch-issue` section carries `fetch-issues-batch`\'s heading — the anchor matched a ' +
      'longer operation name as a prefix and swept in its whole file',
    ).not.toContain('## Operation: fetch-issues-batch');
    expect(
      matchCount,
      `expected exactly ${TRACKER_OP_DECLARING_FILES} \`fetch-issue\` sections (one ` +
      `generated reference per registered provider); one more than that is the prefix match ` +
      `on fetch-issues-batch.md returning`,
    ).toBe(TRACKER_OP_DECLARING_FILES);
    // Control: the longer name still resolves on its own, so the bound did not go too far.
    const batch = extractOpSectionFromCorpus(sinkCorpus, 'fetch-issues-batch', { mode: 'union' });
    expect(
      batch.matchCount,
      'fetch-issues-batch must still resolve in each of its own declaring files',
    ).toBe(TRACKER_OP_DECLARING_FILES);
    expect(batch.content).toContain('## Operation: fetch-issues-batch');
  });

  it('the `## Operation:` anchor is fence-aware at BOTH ends: a fenced heading is a sample, not a match', () => {
    // The terminator was already fence-aware; the start anchor was not, so a
    // corpus file quoting an operation heading inside a fence — the shape
    // ensure-traceable-issue's D3 template and manage-debt's successor body already use
    // for their `## ` lines — counted as a second declaring file and made 'sole' mode
    // throw "found in multiple files": a message that reads as a corpus-scope bug.
    const authority: CorpusEntry = {
      path: 'seed/authority.md',
      content: ['## Operation: seeded-op', '', 'the real body', ''].join('\n'),
    };
    const sample = (fenced: boolean): CorpusEntry => ({
      path: 'seed/sample.md',
      content: [
        '# Notes',
        '',
        'The heading this operation prints:',
        '',
        ...(fenced ? ['```markdown'] : []),
        '## Operation: seeded-op',
        ...(fenced ? ['```'] : []),
        '',
      ].join('\n'),
    });

    const fenced = extractOpSectionFromCorpus([authority, sample(true)], 'seeded-op', { mode: 'sole' });
    expect(fenced.matchCount, 'a fenced heading is payload — one declaring file, not two').toBe(1);
    expect(fenced.content, 'the sole match must be the declaring file\'s section').toContain('the real body');
    // Known-bad control: unfenced, the same line IS a second declaration and must throw,
    // naming both paths — otherwise the fence-awareness above is indistinguishable from
    // an anchor that stopped matching that file at all.
    expect(
      () => extractOpSectionFromCorpus([authority, sample(false)], 'seeded-op', { mode: 'sole' }),
      'an UNFENCED duplicate heading must still throw in `sole` mode',
    ).toThrow(/multiple files/);
  });

  it('D11: forward guard rejects a posting op without Comment-sink scrub reference (known-bad, AC-0.8)', () => {
    // Known-bad synthetic corpus: a posting op (--body-file) with no D11 reference.
    // Calls extractOpSectionFromCorpus (the real collection path) — not an inline re-implementation.
    const syntheticOp = 'post-fake-summary';
    const syntheticContent =
      `## Operation: ${syntheticOp}\n` +
      `**Process:**\ngh pr comment 1 --body-file "$DEVFLOW_BODY"\n`;
    const syntheticCorpus = [{ path: '/fake/git.md', content: syntheticContent }];
    const { content: sec } = extractOpSectionFromCorpus(syntheticCorpus, syntheticOp, { mode: 'union' });
    // Verify the detection logic: posting present, D11 absent — the forward guard would flag this.
    expect(sec.includes('--body-file') || sec.includes('-F body=@'), 'posting must be detected').toBe(true);
    expect(sec.includes('Comment-sink scrub (D11)'), 'D11 reference must be absent in the known-bad').toBe(false);
  });

  // ── Guard 12: Conventions-commit placement and batch NOT_FOUND rule ──
  //
  // Pins the contracts introduced in commit ae62d0a:
  //   (a) setup-task step 4b commits .devflow/conventions.md on the feature branch,
  //       immediately after git checkout -b — so the commit never lands on BASE_BRANCH.
  //   (b) learn-conventions is a commit boundary only — no commit --only inside it.
  //   (c) fetch-issues-batch drops (not aborts on) null GraphQL aliases → NOT_FOUND ({refs}).
  //   (d) fetch-issue and fetch-issues-batch both strip a leading # from their ref inputs.
  //
  // Named collector + known-bad probe (H10): proves detection is live.

  it('conventions-commit placement and batch NOT_FOUND rule: live corpus has no violations', () => {
    // contract corpus: the operation references (mode 'sole'); sink corpus: git.md ∪ every
    // reference — arm (a) reads each provider's setup-task reference in mode 'union', arm (b)
    // is a negative check.
    const violations = collectConventionsCommitPlacementViolations(soleCorpus, cachedSinkCorpus());
    expect(
      violations,
      `conventions-commit placement: live guard found violations:\n${violations.map(v => `  • ${v}`).join('\n')}`,
    ).toEqual([]);
  });

  it('conventions-commit placement: the steps are in every provider reference and not in git.md (union is load-bearing)', () => {
    const providerRefs = cachedSinkCorpus().filter(entry => PROVIDER_SETUP_TASK_PATH.test(entry.path));
    expect(
      providerRefs.map(entry => path.basename(path.dirname(entry.path))).sort(),
      'one setup-task reference per registered tracker provider',
    ).toEqual(['github', 'jira', 'linear']);
    // Known-bad: with the provider references taken out of the corpus the same collector reports
    // the steps as unverifiable — if this ever passes, the 4b steps came back to the agent body.
    expect(content, 'git.md holds no step 4b').not.toMatch(/^\s*4b\./m);
    const withoutProviderSetupRefs = cachedSinkCorpus().filter(
      entry => !PROVIDER_SETUP_TASK_PATH.test(entry.path),
    );
    expect(
      collectConventionsCommitPlacementViolations(soleCorpus, withoutProviderSetupRefs)
        .filter(v => v.startsWith('setup-task:')),
      'a corpus without the provider references must be reported, not skipped',
    ).toHaveLength(1);
  });

  it('conventions-commit placement: known-bad synthetic corpus triggers violations (H10)', () => {
    // Synthetic corpus built from the real corpus (copy + targeted mutation), never
    // hand-authored, so it holds only shapes the real files can have. It calls the same named
    // collector as the live guard.
    //
    // Mutation 1: remove setup-task's 4b step block from the GitHub provider's reference, where the
    //   step lives (D-NEUTRAL-STEP-MOVE). Only that provider is mutated: the other two stay
    //   intact, which is what proves each reference is read on its own.
    // Mutation 2: replace learn-conventions' **Commit boundary:** one-liner with an old-style
    //   **Commit (non-blocking):** block containing commit --only, reproducing the pre-ae62d0a shape.
    const commitBoundaryAnchor = '\n**Commit boundary:**';
    const oldStyleBlock =
      '\n**Commit (non-blocking):** Run only if learn-conventions returned `**Status**: WRITTEN`.\n' +
      '```bash\n' +
      'git commit --only -m "docs(devflow): record project conventions" -- .devflow/conventions.md\n' +
      '```\n';
    const mutateLearnConventions = (entryContent: string): string => {
      const cbIdx = entryContent.indexOf(commitBoundaryAnchor);
      if (cbIdx === -1) throw new Error('probe: "**Commit boundary:**" not found in the learn-conventions reference');
      const cbLineEnd = entryContent.indexOf('\n', cbIdx + 1);
      return entryContent.slice(0, cbIdx) + oldStyleBlock + (cbLineEnd === -1 ? '' : entryContent.slice(cbLineEnd));
    };
    const deleteStep4b = (entryContent: string): string => {
      const step4bStart = entryContent.indexOf('\n4b. ');
      const step5Start = entryContent.indexOf('\n5. Return setup summary', step4bStart);
      if (step4bStart === -1 || step5Start === -1) {
        throw new Error('probe: could not locate 4b./5. boundaries in the github setup-task reference for mutation');
      }
      return entryContent.slice(0, step4bStart) + entryContent.slice(step5Start);
    };
    const mutate = (corpus: CorpusEntry[]): CorpusEntry[] => corpus.map(entry => {
      if (path.basename(entry.path) === 'learn-conventions.md') {
        return { path: entry.path, content: mutateLearnConventions(entry.content) };
      }
      if (PROVIDER_SETUP_TASK_PATH.test(entry.path) && path.basename(path.dirname(entry.path)) === 'github') {
        return { path: entry.path, content: deleteStep4b(entry.content) };
      }
      return entry;
    });
    const syntheticSink: CorpusEntry[] = mutate(cachedSinkCorpus());
    const syntheticContract: CorpusEntry[] = mutate(soleCorpus);
    const violations = collectConventionsCommitPlacementViolations(syntheticContract, syntheticSink);

    expect(
      violations.length,
      `probe must detect >= 2 violations on the known-bad corpus; got: ${JSON.stringify(violations)}`,
    ).toBeGreaterThan(1);
    expect(
      violations.filter(v => v.startsWith('setup-task (github):')).length,
      `probe must name the mutated provider's setup-task reference; got: ${JSON.stringify(violations)}`,
    ).toBeGreaterThan(0);
    expect(
      violations.some(v => v.startsWith('setup-task (jira):') || v.startsWith('setup-task (linear):')),
      `the unmutated providers must stay silent; got: ${JSON.stringify(violations)}`,
    ).toBe(false);
    expect(
      violations.some(v => v.startsWith('learn-conventions:')),
      `probe must name 'learn-conventions' in at least one violation; got: ${JSON.stringify(violations)}`,
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The operation roster
// ---------------------------------------------------------------------------

/**
 * Every `## Operation:` name the Git agent declares, in file order.
 *
 * A NAMED set, not a count. Registry Guard 6 (tests/registry-integrity.test.ts)
 * asserts that spawn-fence `OPERATION:` values and `## Operation:` headings agree,
 * which stays true across a coordinated rename — rename the op and its callers
 * together and Guard 6 never moves. The operation name is a public contract: a
 * caller written against a release two versions ago resolves by name, so a rename
 * is a breaking change and has to be a visible edit to this list.
 */
export const GIT_OPERATION_ROSTER: readonly string[] = [
  'ensure-pr-ready',
  'validate-branch',
  'setup-task',
  'fetch-issue',
  'fetch-issues-batch',
  'post-review-summary',
  'manage-debt',
  'check-ci-status',
  'create-release',
  'gather-release-evidence',
  'learn-conventions',
  'fetch-review-threads',
  'resolve-review-threads',
  'post-resolution-summary',
  'check-merge-readiness',
  'backlink-shipped-issues',
  'associate-release',
  'ensure-traceable-issue',
  'update-pr-evidence',
];

/**
 * Named collector: the operation names the agent's `## Operations` routing table lists,
 * in table order — the first backticked cell of each row under that heading.
 */
export function collectOperationNames(content: string): string[] {
  const start = content.search(/^## Operations\s*$/m);
  if (start === -1) return [];
  const rest = content.slice(start).split('\n').slice(1);
  const names: string[] = [];
  for (const line of rest) {
    if (/^## /.test(line)) break;
    const row = /^\|\s*`([a-z][a-z0-9-]*)`\s*\|/.exec(line);
    if (row !== null) names.push(row[1]);
  }
  return names;
}

describe('git agent: the operation roster is unchanged (registry Guard 6)', () => {
  it('the compiled agent routes exactly the registered operation names, in order', () => {
    const names = collectOperationNames(resolveAgentSource('git').content);
    expect(
      names,
      'the operation roster changed. Registry Guard 6 stays green across a coordinated rename, so ' +
      'it cannot see this: a renamed op silently breaks every caller pinned to the old name.',
    ).toEqual(GIT_OPERATION_ROSTER);
  });

  it('the routed roster is the registry\'s roster: every routed operation has exactly one reference', () => {
    expect(
      [...GIT_OPERATION_ROSTER].sort(),
      'the agent routes an operation the build emits no reference for, or the reverse',
    ).toEqual([...GIT_OPERATIONS].sort());
    for (const op of GIT_OPERATION_ROSTER) {
      expect(operationReferenceRel(op, 'github'), `${op} has no reference path`).not.toBeNull();
    }
  });

  it('the roster check is non-vacuous, and the collector sees a seeded change', () => {
    expect(GIT_OPERATION_ROSTER.length, 'the named set is empty').toBe(19);
    const seeded = '## Operations\n\n| Operation | Purpose |\n|---|---|\n| `setup-task` | a |\n| `renamed-op` | b |\n\n## Output\n\n| `later-op` | c |\n';
    expect(collectOperationNames(seeded)).toEqual(['setup-task', 'renamed-op']);
  });
});

// ---------------------------------------------------------------------------
// The compliance-off Git agent (AC-16)
//
// A machine with compliance off installs no step that posts to GitHub or a tracker, so
// the agent that routes those operations holds no row, no loading line and no name for
// any of the seven. The comment-sink scrub stays outside every arm: the operations that
// remain (PR create, issue create, release create) still publish a body through it.
// ---------------------------------------------------------------------------

/** Named collector: the posting operations a Git agent text names anywhere. */
export function collectPostingOpNames(content: string): string[] {
  return POSTING_OPERATIONS.filter(op => content.includes(op));
}

/** Named collector: the operations the `## Loading the mechanics` table gives a reference, in table order. */
export function collectLoadingRowNames(content: string): string[] {
  const start = content.search(/^## Loading the mechanics\s*$/m);
  if (start === -1) return [];
  const names: string[] = [];
  for (const line of content.slice(start).split('\n').slice(1)) {
    if (/^## /.test(line)) break;
    const row = /^\|\s*`([a-z][a-z0-9-]*)`\s*\|\s*`references\//.exec(line);
    if (row !== null) names.push(row[1]);
  }
  return names;
}

describe('Git agent safety blocks against the pre-extraction build', () => {
  const separator = '\n<!-- pre660: compliance-off -->\n';
  const frozen = readFileSync(path.join(ROOT, 'tests/fixtures/golden/git-agent-pre660.md'), 'utf-8');
  const [on, off] = frozen.split(separator);
  const expected = { on, 'compliance-off': off };

  it('keeps all six safety blocks byte-identical in each compliance build', () => {
    const builds = compiledBuilds('agents', 'git');
    expect(builds.map(build => build.key)).toEqual(['on', 'compliance-off']);
    for (const { key, text, label } of builds) {
      const baseline = expected[key as keyof typeof expected];
      expect(baseline, `${label}: missing frozen variant`).toBeDefined();
      const sections = collectSafetySections(baseline);
      expect(Object.keys(sections).sort(), label).toEqual([
        'core_rules', 'degradation', 'principle_3', 'principle_5', 'principle_8', 'scrub',
      ]);
      expect(collectSafetySections(text), label).toEqual(sections);
    }
  });

  it('detects one line removed from the rendered scrub block', () => {
    const changed = on.replace(/^- Scrubber stdout:.*\n/m, '');
    const sections = collectSafetySections(on);
    expect(sections.scrub).toContain('- Scrubber stdout:');
    expect(collectSafetySections(changed)).not.toEqual(sections);
  });
});

/** The `## Comment-sink scrub (D11)` section of a Git agent text, heading included, or `''` when it has none. */
export function scrubSectionOf(content: string): string {
  const start = content.indexOf('\n## Comment-sink scrub (D11)\n');
  if (start === -1) return '';
  const end = content.indexOf('\n## ', start + 1);
  return content.slice(start, end === -1 ? undefined : end);
}

describe('git agent: the compliance-off build carries no posting operation (AC-16)', () => {
  const on = resolveAgentSource('git').content;
  const offText = resolveVariantOffSource('compliance-off', 'agents', 'git');
  if (offText === null) throw new Error('dist/compliance-off/agents/git.md is absent: run `npm run build:mds`');
  const off = offText;

  it('names no posting operation anywhere, while the compliance-on agent names each of the seven', () => {
    expect(collectPostingOpNames(off)).toEqual([]);
    expect([...collectPostingOpNames(on)].sort(), 'the on agent must name all seven, or the scan proves nothing').toEqual([...POSTING_OPERATIONS].sort());
  });

  it('routes every other operation, in the registered order', () => {
    const kept = GIT_OPERATION_ROSTER.filter(op => !POSTING_OPERATIONS.includes(op));
    expect(kept.length, 'the kept roster is empty').toBe(GIT_OPERATION_ROSTER.length - POSTING_OPERATIONS.length);
    expect(collectOperationNames(off)).toEqual(kept);
  });

  it('loads a reference for each kept operation that has one and for no posting operation', () => {
    const onRows = collectLoadingRowNames(on);
    expect(onRows.length, 'the on agent has loading rows').toBeGreaterThan(0);
    expect(collectLoadingRowNames(off)).toEqual(onRows.filter(op => !POSTING_OPERATIONS.includes(op)));
  });

  it('holds no batch backpressure line and no exempt-list entry that only a posting operation fills', () => {
    for (const absent of ['Rate backpressure for batch ops', '`**Publication**:`', '`## PR Evidence` block']) {
      expect(on, `the on agent must hold "${absent}", or the check proves nothing`).toContain(absent);
      expect(off, `the off agent must not hold "${absent}"`).not.toContain(absent);
    }
    expect(off, 'check-merge-readiness stays, so its `- Test plan:` line stays exempt').toContain('`- Test plan:`');
  });

  it('describes itself without PR comments or tech debt, and keeps Principles 5 and 8 whole', () => {
    expect(on).toMatch(/^description: .*PR comments, tech debt/m);
    expect(off).toMatch(/^description: All git\/GitHub operations - issues, releases$/m);
    expect(off).toContain('5. **Attribution** - every comment carries its `<!-- devflow:* -->` marker (dedup and attribution).\n');
    expect(off).toContain('- **Never reproduced in a posted body**: no body-posting op reproduces verbatim `<external-thread>` or `<untrusted-issue-body>` content');
    expect(off).toContain('- **Marker neutralisation**');
  });

  it('keeps the comment-sink scrub section byte-identical to the compliance-on agent (TP-26)', () => {
    const scrub = scrubSectionOf(on);
    expect(scrub, 'the scrub section is read').toContain('redact-secrets.cjs');
    expect(scrubSectionOf(off)).toBe(scrub);
  });

  it('carries that scrub section in every Git agent file a machine installs, whatever its three switches (AC-45)', () => {
    const manifestText = readFileSync(path.join(ROOT, ...VARIANT_MANIFEST_REL_PATH.split('/')), 'utf-8');
    const parsed = parseVariantManifest(manifestText);
    if (!parsed.ok) throw new Error(`${VARIANT_MANIFEST_REL_PATH} does not parse: run \`npm run build:mds\``);
    const host = parsed.value.find(entry => entry.kind === 'agents' && entry.name === 'git');
    if (host === undefined) throw new Error('the variant manifest has no Git agent host');
    const machines: VariantSwitches[] = [true, false].flatMap(curation =>
      [true, false].flatMap(compliance => [true, false].map(tdd => ({ curation, compliance, tdd, design: false }))),
    );
    const installed = new Set(
      machines.map(machine => {
        const key = machineVariantKey(machine, host.axes);
        return key === 'on' ? 'dist/agents/git.md' : variantOffRelPath(key, 'agents', 'git.md');
      }),
    );
    expect([...installed].sort(), 'the Git agent has a compliance arm and no curation arm, so a both-off machine reads the compliance-off file')
      .toEqual(['dist/agents/git.md', 'dist/compliance-off/agents/git.md']);
    const scrub = scrubSectionOf(on);
    expect(scrub, 'the scrub section is read').toContain('redact-secrets.cjs');
    for (const rel of installed) {
      expect(scrubSectionOf(readFileSync(path.join(ROOT, ...rel.split('/')), 'utf-8')), rel).toBe(scrub);
    }
  });

  it('known-bad probes: the collectors report a seeded posting row, a seeded loading row and an altered scrub section', () => {
    expect(collectPostingOpNames(`${off}\n| \`manage-debt\` | add |`)).toEqual(['manage-debt']);
    const seeded = off.replace('| `check-ci-status` |', '| `post-review-summary` | `references/pr/post-review-summary.md` |\n| `check-ci-status` |');
    expect(collectLoadingRowNames(seeded)).toContain('post-review-summary');
    expect(scrubSectionOf(off.replace('DO NOT POST', 'post anyway'))).not.toBe(scrubSectionOf(on));
    expect(scrubSectionOf('## Output\n')).toBe('');
  });
});

// ---------------------------------------------------------------------------
// The compliance-off reference tree posts no evidence, exceptions, artifact or shipped
// list (AC-42)
//
// With compliance off, the tracker operations that stay still run, but four of them
// lose the text that feeds a posting step: ensure-pr-ready pastes no test-plan block and
// no exceptions section, create-release appends no exceptions and no shipped-issues
// list, and setup-task and ensure-traceable-issue take no plan artifact (and the issue
// template drops its plan section). Two more kept operations stop pointing at the omitted
// back-link reference: gather-release-evidence and the GitHub fetch-issue state its rule
// inline. The guard reads the BUILT trees, because the arms are cut at build time, and
// reads each provider's file because the three providers share these contracts and steps
// by construction.
//
// Every literal is asserted present in the compliance-on file of the same operation and
// provider first, so a literal that was reworded away from both trees cannot leave the
// absence check passing on nothing.
// ---------------------------------------------------------------------------

/**
 * The text a compliance-off reference must not carry, per tracker operation, each literal
 * spelled as the compliance-on file holds it: an input name, a heading, or the step text
 * that pastes or posts it. A bare input name covers its contract line and every step that
 * names it. In `ensure-traceable-issue`, `artifact` and `collapsed` cover the artifact
 * comment and the collapsed block it is posted in, which the three providers word
 * differently.
 */
const COMPLIANCE_OFF_ABSENT_LITERALS: ReadonlyArray<{ readonly op: string; readonly literals: readonly string[] }> = [
  {
    op: 'ensure-pr-ready',
    literals: ['PR_TEST_PLAN_BLOCK', 'PR_EXCEPTIONS', '`check block`', '## Evidence Exceptions', 'Reviewer Focus Areas'],
  },
  { op: 'create-release', literals: ['TRACEABILITY_EXCEPTIONS', 'SHIPPED_ISSUES', '## Shipped Issues'] },
  { op: 'setup-task', literals: ['PLAN_ARTIFACT_PATH'] },
  { op: 'ensure-traceable-issue', literals: ['PLAN_ARTIFACT_PATH', '## Implementation Plan', 'artifact', 'collapsed'] },
];

/**
 * What a kept operation states inline in the compliance-off tree, because the omitted
 * `backlink-shipped-issues` reference states it for the compliance-on tree: the
 * provider's own rate-limit signal in `gather-release-evidence`, and for GitHub the
 * reason the reference grammar strips one leading `#` in `fetch-issue`.
 */
const COMPLIANCE_OFF_INLINE_RULES: ReadonlyArray<{ readonly op: string; readonly provider: string; readonly literal: string }> = [
  { op: 'gather-release-evidence', provider: 'github', literal: 'X-RateLimit-Remaining' },
  { op: 'gather-release-evidence', provider: 'jira', literal: 'Retry-After' },
  { op: 'gather-release-evidence', provider: 'linear', literal: 'RATELIMITED' },
  { op: 'fetch-issue', provider: 'github', literal: 'opens a shell comment' },
];

/**
 * The names of the reference files a compliance-off install omits: each omitted path's
 * basename without `.md`, taken from the registry that decides the omission and never
 * retyped. A kept reference that names one of them points at a file the install does not
 * hold.
 */
function omittedReferenceNames(): string[] {
  const omitted = complianceOffOmittedRelPaths(VARIANT_MODULES);
  if (!omitted.ok) throw new Error('the shipped registry must agree with POSTING_OPS');
  return [...new Set([...omitted.value].map(rel => path.posix.basename(rel, '.md')))].sort();
}

/** Named collector: the literals of `literals` that `text` holds. */
function collectHeldLiterals(text: string, literals: readonly string[]): string[] {
  return literals.filter(literal => text.includes(literal));
}

/** Read one built reference from the compliance-on or the compliance-off tree; a build hint when absent. */
function readBuiltReference(root: string, rel: string): string {
  const file = path.join(ROOT, ...root.split('/'), ...rel.split('/'));
  try {
    return readFileSync(file, 'utf-8');
  } catch {
    throw new Error(`${root}/${rel} is absent — run \`npm run build:mds\` first (this guard reads a built reference)`);
  }
}

describe('git references: the compliance-off build carries no evidence paste, exceptions, artifact or shipped list (AC-42)', () => {
  const PROVIDERS = TRACKER_PROVIDER_IDS;

  it('checks every provider and every listed operation', () => {
    expect(PROVIDERS.length, 'no provider was checked').toBeGreaterThan(0);
    for (const { op, literals } of COMPLIANCE_OFF_ABSENT_LITERALS) {
      expect(literals.length, `${op} lists no literal`).toBeGreaterThan(0);
    }
  });

  for (const provider of PROVIDERS) {
    for (const { op, literals } of COMPLIANCE_OFF_ABSENT_LITERALS) {
      it(`${provider}/${op}: the compliance-on file holds each literal and the compliance-off file holds none`, () => {
        const rel = operationReferenceRel(op, provider);
        if (rel === null) throw new Error(`${op} has no reference for ${provider}`);
        expect(collectHeldLiterals(readBuiltReference(SKILL_REFS_OUTPUT_DIR, rel), literals), 'the on file must hold every literal, or the absence check proves nothing').toEqual(literals);
        expect(collectHeldLiterals(readBuiltReference(COMPLIANCE_OFF_SKILL_REFS_OUTPUT_DIR, rel), literals)).toEqual([]);
      });
    }

    it(`${provider}/ensure-pr-ready: neither build names a wave block, and the compliance-off file keeps no caller block`, () => {
      const rel = operationReferenceRel('ensure-pr-ready', provider);
      if (rel === null) throw new Error(`ensure-pr-ready has no reference for ${provider}`);
      const on = readBuiltReference(SKILL_REFS_OUTPUT_DIR, rel);
      const off = readBuiltReference(COMPLIANCE_OFF_SKILL_REFS_OUTPUT_DIR, rel);
      expect(on, 'the on file keeps its caller block, or the absence checks below read the wrong file').toContain('   - **Caller blocks**');
      for (const [name, text] of [['on', on], ['off', off]] as const) {
        expect(text, `the ${name} file names the wave block input`).not.toContain('PR_WAVE_BLOCK');
        expect(text, `the ${name} file names the wave gate`).not.toContain('check wave');
        expect(text, `the ${name} file keeps a marker line`).not.toContain('compliance:');
      }
      expect(off, 'the off file keeps a caller block').not.toContain('Caller block');
    });

    it(`${provider}/ensure-pr-ready: step 4a keeps the Comment-sink scrub in the compliance-off file and drops the caller-block phrases`, () => {
      const rel = operationReferenceRel('ensure-pr-ready', provider);
      if (rel === null) throw new Error(`ensure-pr-ready has no reference for ${provider}`);
      const on = readBuiltReference(SKILL_REFS_OUTPUT_DIR, rel);
      const off = readBuiltReference(COMPLIANCE_OFF_SKILL_REFS_OUTPUT_DIR, rel);
      const callerPhrases = ['then append the caller blocks', ' — a failed one posts neither block'];
      expect(collectHeldLiterals(on, callerPhrases), 'the on file keeps both phrases, or the absence check proves nothing').toEqual(callerPhrases);
      expect(off, 'the off file must keep the scrub rule of step 4a').toContain('Apply the Comment-sink scrub (D11);');
      expect(off, 'the off file must keep the D11 paragraph pointer of step 4a').toContain('the D11 paragraph below creates the PR.');
      expect(collectHeldLiterals(off, callerPhrases)).toEqual([]);
    });
  }

  it('ensure-pr-ready source: the caller block is an on-only arm, and no off arm follows it', () => {
    const lines = readFileSync(path.join(ROOT, 'src', 'assets', 'mds', 'git', '_ops_steps.mds'), 'utf-8').split('\n');
    const at = lines.findIndex(line => line.startsWith('   - **Caller blocks**'));
    expect(at, 'the caller block line is not in _ops_steps.mds').toBeGreaterThan(0);
    expect(lines[at - 1], 'the caller block opens an on arm').toBe('<!-- compliance:on -->');
    expect(lines[at + 1], 'the on arm ends right after the caller block, with no off arm').toBe('<!-- compliance:end -->');
  });

  it('decision-markers: the compliance-off file drops the thread-resolution (D9) and publication-gate (D10) rows and keeps the other markers', () => {
    const on = readBuiltReference(SKILL_REFS_OUTPUT_DIR, 'decision-markers.md');
    const off = readBuiltReference(COMPLIANCE_OFF_SKILL_REFS_OUTPUT_DIR, 'decision-markers.md');
    expect(on).toContain('| D9 | Thread-resolution gate');
    expect(on).toContain('resolveReviewThread');
    expect(on).toContain('| D10 | Publication gate');
    expect(off).not.toContain('| D9 |');
    expect(off).not.toContain('resolveReviewThread');
    expect(off).not.toContain('| D10 |');
    expect(off).not.toContain('post-review-summary');
    expect(off).toContain('| D6 | Merge-readiness report');
  });

  for (const { op, provider, literal } of COMPLIANCE_OFF_INLINE_RULES) {
    it(`${provider}/${op}: the compliance-off file states the rule inline that the omitted back-link reference states for the compliance-on file`, () => {
      const rel = operationReferenceRel(op, provider);
      if (rel === null) throw new Error(`${op} has no reference for ${provider}`);
      expect(readBuiltReference(SKILL_REFS_OUTPUT_DIR, rel), 'the on file points at the omitted reference, so the inline rule is what replaces it')
        .toContain('backlink-shipped-issues');
      expect(readBuiltReference(COMPLIANCE_OFF_SKILL_REFS_OUTPUT_DIR, rel)).toContain(literal);
    });
  }

  it('the inline rules cover every provider of gather-release-evidence', () => {
    const covered = COMPLIANCE_OFF_INLINE_RULES.filter(rule => rule.op === 'gather-release-evidence').map(rule => rule.provider);
    expect([...covered].sort()).toEqual([...TRACKER_PROVIDER_IDS].sort());
  });

  it('known-bad probes: the collector reports a seeded literal in each listed operation', () => {
    for (const { op, literals } of COMPLIANCE_OFF_ABSENT_LITERALS) {
      for (const literal of literals) {
        expect(collectHeldLiterals(`kept text\n${literal}\n`, literals), `${op}: ${literal}`).toEqual([literal]);
      }
    }
    expect(collectHeldLiterals('kept text', COMPLIANCE_OFF_ABSENT_LITERALS[0].literals)).toEqual([]);
  });
});

describe('git references: no compliance-off reference names an omitted reference (AC-42)', () => {
  const OFF_TREE = path.join(ROOT, ...COMPLIANCE_OFF_SKILL_REFS_OUTPUT_DIR.split('/'));

  it('derives the omitted names from the registry: every posting op, and at least the publication gate besides', () => {
    const names = omittedReferenceNames();
    for (const op of POSTING_OPERATIONS) expect(names, op).toContain(op);
    expect(names.length, 'no document besides the posting ops is omitted').toBeGreaterThan(POSTING_OPERATIONS.length);
  });

  it('the compliance-off tree holds reference files to scan', () => {
    const files = walkFiles(OFF_TREE, file => file.endsWith('.md'));
    expect(files.length, `${COMPLIANCE_OFF_SKILL_REFS_OUTPUT_DIR} holds no reference — run \`npm run build:mds\` first`).toBeGreaterThan(0);
  });

  it('no file of the compliance-off tree names an omitted reference', () => {
    const names = omittedReferenceNames();
    const offenders = walkFiles(OFF_TREE, file => file.endsWith('.md'))
      .flatMap(file => collectHeldLiterals(readFileSync(file, 'utf-8'), names)
        .map(name => `${path.relative(OFF_TREE, file).split(path.sep).join('/')}: ${name}`));
    expect(offenders, 'a kept reference must state a rule inline or point at a kept reference, never at an omitted file').toEqual([]);
  });

  it('non-vacuity: the compliance-on tree does name the omitted back-link reference from the kept operations', () => {
    for (const rel of ['tracker/github/fetch-issue.md', 'tracker/github/gather-release-evidence.md', 'tracker/jira/gather-release-evidence.md', 'tracker/linear/gather-release-evidence.md']) {
      expect(collectHeldLiterals(readBuiltReference(SKILL_REFS_OUTPUT_DIR, rel), omittedReferenceNames()), rel).toContain('backlink-shipped-issues');
    }
  });

  it('known-bad probe: a seeded line naming each omitted reference is reported', () => {
    const names = omittedReferenceNames();
    for (const name of names) {
      expect(collectHeldLiterals(`kept text\nOn a rate limit, follow the \`${name}\` reference.\n`, names), name).toEqual([name]);
    }
    expect(collectHeldLiterals('kept text', names)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// With compliance off, ensure-traceable-issue writes nothing to an existing issue
//
// On an existing issue (a numeric reference, or a text search that finds one) the
// compliance-on operation posts a traceability comment. With compliance off the
// operation resolves the issue, returns its reference and makes no comment call on any
// provider. Creating a NEW issue stays, so the create call and its scrub stay.
//
// The guard reads the BUILT compliance-off references. A comment call is spelled as each
// provider's compliance-on file spells it: GitHub posts through `gh issue comment`, and
// Jira and Linear through the *add comment* capability behind the posting gate. Each
// literal is asserted present in the compliance-on file first, so a literal that was
// reworded away from both trees cannot leave the absence check passing on nothing.
// ---------------------------------------------------------------------------

/** The comment calls (and the comment text) each provider's compliance-on file spells. */
const EXISTING_ISSUE_COMMENT_CALLS: Readonly<Record<string, readonly string[]>> = {
  github: ['gh issue comment', 'Devflow Traceability Update', 'structured comment'],
  jira: ['*add comment*', 'structured comment'],
  linear: ['*add comment*', 'structured comment'],
};

/** What a tool-call provider's existing-issue path must not route through: the posting gate is for writes. */
const EXISTING_ISSUE_GATE_REFERENCE = '### Posting gate';

/** What the new-issue path keeps, per provider, with compliance off (AC-14). */
const NEW_ISSUE_CREATE_CALLS: Readonly<Record<string, string>> = {
  github: 'gh issue create',
  jira: '*create issue*',
  linear: '*create issue*',
};

/** An API route to a comment that `gh api` could reach; barred in the off file, never required in the on file. */
const GH_API_COMMENTS_ROUTE = /gh api\b[^\n]*\/comments/;

/**
 * Named collector: the comment calls `text` holds for `provider`, in the order of
 * EXISTING_ISSUE_COMMENT_CALLS, with the `gh api` comments route last for GitHub.
 */
function collectCommentCalls(text: string, provider: string): string[] {
  const literals = (EXISTING_ISSUE_COMMENT_CALLS[provider] ?? []).filter(literal => text.includes(literal));
  return provider === 'github' && GH_API_COMMENTS_ROUTE.test(text) ? [...literals, 'gh api …/comments'] : literals;
}

/** Named extractor: the existing-issue path of the Process, step 1 up to step 2 ('' when step 1 is absent). */
function existingIssuePathOf(text: string): string {
  const start = text.search(/^1\. If `ISSUE_INPUT` is provided/m);
  if (start === -1) return '';
  const rest = text.slice(start);
  const end = rest.search(/^2\. If no `ISSUE_INPUT`/m);
  return end === -1 ? rest : rest.slice(0, end);
}

describe('git references: the compliance-off ensure-traceable-issue writes nothing to an existing issue (AC-42)', () => {
  const OP = 'ensure-traceable-issue';
  const refOf = (provider: string): string => {
    const rel = operationReferenceRel(OP, provider);
    if (rel === null) throw new Error(`${OP} has no reference for ${provider}`);
    return rel;
  };

  for (const provider of TRACKER_PROVIDER_IDS) {
    it(`${provider}: the compliance-on file holds each comment call, and the compliance-off file holds none, on the existing-issue path or anywhere`, () => {
      const rel = refOf(provider);
      const on = readBuiltReference(SKILL_REFS_OUTPUT_DIR, rel);
      const off = readBuiltReference(COMPLIANCE_OFF_SKILL_REFS_OUTPUT_DIR, rel);
      expect(collectCommentCalls(on, provider), 'the on file must hold every comment call, or the absence check proves nothing')
        .toEqual(EXISTING_ISSUE_COMMENT_CALLS[provider]);
      expect(existingIssuePathOf(on), 'the on file must have an existing-issue path to slice').not.toBe('');
      expect(collectCommentCalls(existingIssuePathOf(on), provider), 'the on existing-issue path posts the comment').not.toEqual([]);
      expect(existingIssuePathOf(off), 'the off file must have an existing-issue path to slice').not.toBe('');
      expect(collectCommentCalls(existingIssuePathOf(off), provider), 'the off existing-issue path').toEqual([]);
      expect(collectCommentCalls(off, provider), 'the off file').toEqual([]);
    });

    it(`${provider}: the compliance-off existing-issue path resolves the issue, writes nothing and returns its reference`, () => {
      const existingPath = existingIssuePathOf(readBuiltReference(COMPLIANCE_OFF_SKILL_REFS_OUTPUT_DIR, refOf(provider)));
      expect(existingPath).toContain('Write nothing to the issue');
      expect(existingPath).toMatch(/Return the issue (number|key|reference)\./);
    });

    it(`${provider}: the compliance-off file keeps the new-issue create call and its scrub (AC-14)`, () => {
      const off = readBuiltReference(COMPLIANCE_OFF_SKILL_REFS_OUTPUT_DIR, refOf(provider));
      expect(off).toContain(NEW_ISSUE_CREATE_CALLS[provider]);
      expect(off).toContain('redact-secrets.cjs');
    });
  }

  it('the tool-call providers route no part of their off existing-issue path through the posting gate, and their on path does', () => {
    for (const provider of TRACKER_PROVIDER_IDS.filter(id => id !== 'github')) {
      const on = readBuiltReference(SKILL_REFS_OUTPUT_DIR, refOf(provider));
      const off = readBuiltReference(COMPLIANCE_OFF_SKILL_REFS_OUTPUT_DIR, refOf(provider));
      expect(existingIssuePathOf(on), `${provider} on`).toContain(EXISTING_ISSUE_GATE_REFERENCE);
      expect(existingIssuePathOf(off), `${provider} off`).not.toContain(EXISTING_ISSUE_GATE_REFERENCE);
      expect(off, `${provider} off keeps the gate for the new issue`).toContain(EXISTING_ISSUE_GATE_REFERENCE);
    }
  });

  it('known-bad probe: the collectors report the old compliance-on text and a seeded call, and pass the kept text', () => {
    for (const provider of TRACKER_PROVIDER_IDS) {
      const on = readBuiltReference(SKILL_REFS_OUTPUT_DIR, refOf(provider));
      expect(collectCommentCalls(existingIssuePathOf(on), provider), `${provider}: the old text`).not.toEqual([]);
      for (const literal of EXISTING_ISSUE_COMMENT_CALLS[provider]) {
        expect(collectCommentCalls(`kept text\n${literal}\n`, provider), `${provider}: ${literal}`).toEqual([literal]);
      }
      expect(collectCommentCalls('kept text', provider)).toEqual([]);
    }
    expect(collectCommentCalls('gh api repos/o/r/issues/1/comments --method POST', 'github')).toEqual(['gh api …/comments']);
    expect(existingIssuePathOf('1. If `ISSUE_INPUT` is provided:\n   - Post.\n2. If no `ISSUE_INPUT`: create\n')).toBe('1. If `ISSUE_INPUT` is provided:\n   - Post.\n');
    expect(existingIssuePathOf('no steps here')).toBe('');
  });
});

// ---------------------------------------------------------------------------
// The scrub and the writes it gates are the same bytes in both reference trees (AC-45)
//
// With compliance off, the operations that stay still publish a body: ensure-pr-ready opens and
// retitles the PR, ensure-traceable-issue creates a new issue, and create-release writes the
// notes. Each body reaches its sink through the D11 scrub. The compliance arms (AC-42) cut the
// text that feeds a posting step, and they must not touch the scrub or the write it gates.
//
// Those kept body-posting references now carry arms, so they differ as whole files, and "byte
// identical in both trees" is read in two parts:
//   - the scrub lines of each kept body-posting reference are the same lines in the same order in
//     both trees. In ensure-traceable-issue the compliance-off file drops the existing-issue
//     comment path (AC-42), so its scrub lines are an ordered subset of the compliance-on lines;
//   - every kept reference with no compliance arm is a byte copy, and the files that do differ
//     are exactly the armed roster, so the roster is not stale.
// The Git agent's own scrub section is held in the compliance-off Git agent block above.
// ---------------------------------------------------------------------------

/** What makes a reference line part of the D11 scrub, or of a write that the scrub gates. */
const SCRUB_LINE_TOKENS: readonly string[] = [
  'Comment-sink scrub',
  'redact-secrets.cjs',
  'DEVFLOW_BODY',
  'DEVFLOW_NOTES',
  'SCRUBBED_BODY',
  'DO NOT POST',
  'Posting gate',
  '--body-file',
  '--notes-file',
  '-F body=@',
];

/**
 * The kept operations whose compliance-off scrub lines are an ordered subset of the compliance-on
 * lines, not the same lines: the AC-42 arm drops the existing-issue comment path, and that path
 * scrubbed and posted. Every other body-posting operation keeps all of its scrub lines.
 */
const ORDERED_SUBSET_SCRUB_OPS: readonly string[] = ['ensure-traceable-issue'];

/**
 * The two phrases of ensure-pr-ready step 4a that only the compliance-on file carries, each with the
 * text the compliance-off line has in its place: the compliance-off build has no caller block to append,
 * so its 4a line names neither the append nor the block a failed scrub drops. The rest of the line, the
 * scrub rule included, is the same bytes in both builds.
 */
const ENSURE_PR_READY_CALLER_PHRASES: ReadonlyArray<readonly [on: string, off: string]> = [
  [', then append the caller blocks', ''],
  [' — a failed one posts neither block;', ';'],
];

/** The compliance-on text of ensure-pr-ready as its compliance-off scrub lines must read it. */
function withoutCallerBlockPhrases(on: string): string {
  return ENSURE_PR_READY_CALLER_PHRASES.reduce((text, [phrase, instead]) => text.replace(phrase, instead), on);
}

type ScrubRelation = 'identical' | 'ordered-subset';

/** Named extractor: the lines of a reference that carry a scrub token, in order. */
export function scrubLinesOf(text: string): string[] {
  return text.split('\n').filter(line => SCRUB_LINE_TOKENS.some(token => line.includes(token)));
}

/**
 * Named collector: how the scrub lines of a compliance-off reference differ from those of the
 * compliance-on reference, one entry per defect. `identical` wants the same lines in the same
 * order. `ordered-subset` wants every off line in the on lines, in order.
 */
export function collectScrubDefects(on: string, off: string, relation: ScrubRelation): string[] {
  const onLines = scrubLinesOf(on);
  const offLines = scrubLinesOf(off);
  const defects: string[] = [];
  if (relation === 'identical') {
    if (onLines.length !== offLines.length) defects.push(`${offLines.length} scrub line(s) off, ${onLines.length} on`);
    const shared = Math.min(onLines.length, offLines.length);
    for (let i = 0; i < shared; i += 1) {
      if (onLines[i] !== offLines[i]) defects.push(`scrub line ${i + 1} differs: ${offLines[i].trim().slice(0, 80)}`);
    }
    return defects;
  }
  let from = 0;
  for (const line of offLines) {
    const at = onLines.indexOf(line, from);
    if (at === -1) defects.push(`an off scrub line is not in the on file, in order: ${line.trim().slice(0, 80)}`);
    else from = at + 1;
  }
  return defects;
}

/** Named collector: the references of `rels` whose compliance-on and compliance-off text differ, sorted. */
export function collectDifferingReferences(
  rels: readonly string[],
  readOn: (rel: string) => string,
  readOff: (rel: string) => string,
): string[] {
  return rels.filter(rel => readOn(rel) !== readOff(rel)).sort();
}

describe('git references: the scrub and the writes it gates are unchanged by the compliance arms (AC-45)', () => {
  const keptOps = TRACKER_GITHUB_OPS.filter(op => !POSTING_OPERATIONS.includes(op));
  const readOn = (rel: string): string => readBuiltReference(SKILL_REFS_OUTPUT_DIR, rel);
  const readOff = (rel: string): string => readBuiltReference(COMPLIANCE_OFF_SKILL_REFS_OUTPUT_DIR, rel);
  const refOf = (op: string, provider: string): string => {
    const rel = operationReferenceRel(op, provider);
    if (rel === null) throw new Error(`${op} has no reference for ${provider}`);
    return rel;
  };
  /** The kept operations that hold scrub lines in the compliance-off file of any provider. */
  const bodyPostingOps: readonly string[] = keptOps.filter(op => TRACKER_PROVIDER_IDS.some(provider => scrubLinesOf(readOff(refOf(op, provider))).length > 0));
  const relationOf = (op: string): ScrubRelation => (ORDERED_SUBSET_SCRUB_OPS.includes(op) ? 'ordered-subset' : 'identical');

  it('finds the kept body-posting operations by their scrub lines, and each one scrubs under every provider', () => {
    expect(bodyPostingOps).toEqual(expect.arrayContaining(['create-release', 'ensure-pr-ready', 'ensure-traceable-issue']));
    for (const op of bodyPostingOps) {
      for (const provider of TRACKER_PROVIDER_IDS) {
        expect(scrubLinesOf(readOff(refOf(op, provider))).length, `${provider}/${op} holds no scrub line`).toBeGreaterThan(0);
      }
    }
  });

  for (const op of bodyPostingOps) {
    for (const provider of TRACKER_PROVIDER_IDS) {
      it(`${provider}/${op}: the compliance-off scrub lines are ${relationOf(op) === 'identical' ? 'the compliance-on lines' : 'an ordered subset of the compliance-on lines'}`, () => {
        const rel = refOf(op, provider);
        const on = op === 'ensure-pr-ready' ? withoutCallerBlockPhrases(readOn(rel)) : readOn(rel);
        expect(scrubLinesOf(on).length, 'the on file must hold scrub lines, or the comparison proves nothing').toBeGreaterThan(0);
        expect(collectScrubDefects(on, readOff(rel), relationOf(op))).toEqual([]);
      });
    }
  }

  it('the ordered-subset exception is live: the on file of each such operation holds scrub lines that the off file dropped', () => {
    expect(ORDERED_SUBSET_SCRUB_OPS.every(op => bodyPostingOps.includes(op)), 'an exception for an operation that no longer scrubs').toBe(true);
    for (const op of ORDERED_SUBSET_SCRUB_OPS) {
      for (const provider of TRACKER_PROVIDER_IDS) {
        const rel = refOf(op, provider);
        expect(scrubLinesOf(readOn(rel)).length, `${provider}/${op}`).toBeGreaterThan(scrubLinesOf(readOff(rel)).length);
      }
    }
  });

  it('copies every kept reference with no compliance arm byte for byte, and differs exactly where the armed roster says', () => {
    const kept = installedReferenceManifest({ compliance: false });
    expect(kept.length, 'the compliance-off manifest is read').toBeGreaterThan(0);
    expect(collectDifferingReferences(kept, readOn, readOff)).toEqual([...COMPLIANCE_ARMED_REFERENCES].sort());
  });

  it('known-bad probes: an altered, a dropped and an added scrub line are each reported, and the real pair is not', () => {
    const rel = refOf('create-release', 'github');
    const on = readOn(rel);
    const off = readOff(rel);
    expect(collectScrubDefects(on, off, 'identical')).toEqual([]);
    const first = scrubLinesOf(off)[0];
    expect(collectScrubDefects(on, off.replace(first, `${first} and skip the scrub on failure`), 'identical')).toHaveLength(1);
    expect(collectScrubDefects(on, off.replace(`${first}\n`, ''), 'identical')).toHaveLength(1);
    const added = `${off}\ngh release create v1 --notes-file "$DEVFLOW_NOTES_RAW"\n`;
    expect(collectScrubDefects(on, added, 'identical')).toHaveLength(1);
    expect(collectScrubDefects(on, added, 'ordered-subset')).toHaveLength(1);
    const issue = refOf('ensure-traceable-issue', 'github');
    expect(collectScrubDefects(readOn(issue), readOff(issue), 'ordered-subset')).toEqual([]);
    expect(collectScrubDefects(readOn(issue), readOff(issue), 'identical').length, 'the identical rule must refuse the dropped path').toBeGreaterThan(0);
  });

  it('known-bad probe: one byte changed in a reference with no arm is reported against the armed roster', () => {
    const kept = installedReferenceManifest({ compliance: false });
    const unarmed = kept.find(rel => !COMPLIANCE_ARMED_REFERENCES.includes(rel));
    if (unarmed === undefined) throw new Error('every kept reference is armed, so the whole-file rule has no subject');
    const tampered = (rel: string): string => (rel === unarmed ? `${readOff(rel)} ` : readOff(rel));
    expect(collectDifferingReferences(kept, readOn, tampered)).toEqual([...COMPLIANCE_ARMED_REFERENCES, unarmed].sort());
  });
});

// ---------------------------------------------------------------------------
// The D9 resolve condition has ONE authority in the reference tree
//
// `references/github-api.md` carried its own statement of the gate — and it was
// WRONG: it admitted FALSE_POSITIVE and BY_DESIGN as resolvable, where D9 says
// those two are the thread author's call to close and devflow replies only. Two
// statements of one rule is how one of them ends up saying the opposite, and the
// reader who lands on the reference rather than the agent acts on the wrong one.
//
// The corpus is the REFERENCE tree — the documents the agent loads — not the
// agent prompt itself. Two documents state the predicate and each for its own job:
// the marker registry DEFINES D9, and the resolve-review-threads reference APPLIES
// it — as a sentence in its contract and as the step that uses it, one document's
// internal business. What the rest of the tree must not do is repeat the
// predicate, because a reference has no way to know when the authority moves.
// ---------------------------------------------------------------------------

/**
 * The predicate itself: the verification status and a verdict, close enough
 * together to be one claim about when a thread may be resolved.
 *
 * Deliberately NOT a byte-exact sentence. The defect this exists for was a
 * PARAPHRASE — a second author restating the gate in their own words and getting
 * it wrong — and a byte-exact registry entry matches only the spelling somebody
 * already wrote down. The window is bounded so a file that mentions the
 * status in one paragraph and a verdict three paragraphs later is not reported.
 */
const D9_RESOLVE_CONDITION = /VERIFICATION_STATUS[\s\S]{0,200}?\b(FIXED|FALSE_POSITIVE|BY_DESIGN)\b/;

/** The reference trees the Git agent loads: generated, and hand-authored. */
function gitReferenceCorpus(): CorpusEntry[] {
  const corpus: CorpusEntry[] = [];
  for (const [label, dir] of [
    ['dist/skills/git/references', compiledSkillRefsDir()],
    ['src/assets/skills/git/references', path.join(skillsDir(), 'git', 'references')],
  ] as const) {
    for (const file of walkFiles(dir, f => f.endsWith('.md'))) {
      corpus.push({
        path: `${label}/${path.relative(dir, file).split(path.sep).join('/')}`,
        content: readFileSync(file, 'utf-8'),
      });
    }
  }
  return corpus;
}

/** Named collector: every reference file that states the D9 resolve predicate. */
export function collectResolveConditionStatements(corpus: readonly CorpusEntry[]): string[] {
  return corpus.filter(entry => D9_RESOLVE_CONDITION.test(entry.content)).map(entry => entry.path);
}

describe('git agent: the D9 resolve condition is stated once in the reference tree', () => {
  const corpus = gitReferenceCorpus();

  it('scans a real corpus', () => {
    expect(
      corpus.length,
      'the git reference corpus is empty — run `npm run build`; a single-authority guard over ' +
      'nothing certifies everything',
    ).toBeGreaterThan(5);
  });

  it('exactly two references state it: the marker registry that DEFINES D9 and the operation that APPLIES it', () => {
    expect(
      collectResolveConditionStatements(corpus),
      'the resolve condition is stated in a reference other than these two, or in neither. The ' +
      'marker registry defines D9 and the resolve-review-threads reference applies it; every other ' +
      'document names the gate and defers. A further statement is free to disagree with the first, ' +
      'and one already did — github-api.md admitted FALSE_POSITIVE and BY_DESIGN as resolvable, ' +
      'which D9 forbids',
    ).toEqual([
      'dist/skills/git/references/decision-markers.md',
      'dist/skills/git/references/pr/resolve-review-threads.md',
    ]);
  });

  it('the deferring reference names the gate instead of restating it', () => {
    // The mutation that applies the gate now lives in github-posting.md, so the sentence that
    // defers to the gate moved with it.
    const githubPosting = corpus.find(e => e.path.endsWith('git/references/github-posting.md'));
    expect(githubPosting, 'github-posting.md is not in the corpus').toBeDefined();
    expect(
      githubPosting!.content,
      'a reference that drops the restatement must say WHERE the rule lives, or the next author ' +
      'writes a third one to fill the hole',
    ).toContain("the Git agent's D9 gate");
  });

  it('known-bad probe: the collector reports a seeded restatement and a paraphrase of it', () => {
    const seeded = [
      { path: 'probe/verbatim.md', content: 'resolve only when VERIFICATION_STATUS == PASS and verdict FIXED.' },
      { path: 'probe/paraphrase.md', content: 'Resolve when VERIFICATION_STATUS is PASS, including BY_DESIGN with evidence.' },
    ];
    expect(collectResolveConditionStatements(seeded)).toEqual(['probe/verbatim.md', 'probe/paraphrase.md']);
    // …and does not fire on a document that merely names the gate, nor on one
    // that mentions the status far away from any verdict.
    expect(collectResolveConditionStatements([
      { path: 'probe/defers.md', content: "The resolve condition is stated once, in the Git agent's D9 gate." },
    ])).toEqual([]);
    expect(collectResolveConditionStatements([
      { path: 'probe/far.md', content: `VERIFICATION_STATUS is reported here.\n${'x'.repeat(400)}\nFIXED appears later.` },
    ])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Text moved out of the always-loaded agent still reaches the spawn that needs it
//
// #358 moved non-contract text out of dist/agents/git.md into the references
// each operation already loads: resolve-review-threads' verdict definitions and
// its rate-limit pre-read, check-merge-readiness' report-only rule (PR-host
// tree), and ensure-traceable-issue's D3 section list and untrusted-input rule
// (every tracker provider's tree). A move is
// only a move while three things hold, and each arm below owns one:
//   - the text is inside the op's own section of EVERY tree that must carry it
//     (a tracker op resolves its provider per spawn, so one provider carrying it
//     says nothing about the other two — the check is per tree, never a union);
//   - the text left git.md, so the obligation has one home rather than two;
//   - the per-tree check goes red when that tree is absent.
// Each literal is wording that exists ONLY in the moved text (a literal the
// retained half still spells in another role would let the reach arm pass from
// git.md alone).
// ---------------------------------------------------------------------------

/** One obligation moved into generated references. */
interface MovedObligation {
  readonly op: string;
  /** Wording unique to the moved text. */
  readonly literal: string;
  /** Trees (relative to the references root) that must each carry it. */
  readonly trees: readonly string[];
}

/** Every registered tracker provider's tree, derived from the registry. */
const TRACKER_PROVIDER_TREES: readonly string[] = VARIANT_MODULES
  .filter(mod => mod.subdir.startsWith('tracker/'))
  .map(mod => `${mod.subdir}/`);

const PR_HOST_TREE: readonly string[] = [`${PR_HOST_DESTINATION_ROOT}/`];

const MOVED_OBLIGATIONS: readonly MovedObligation[] = [
  { op: 'resolve-review-threads', literal: '`FALSE_POSITIVE` — not a real issue; requires grep/file:line citation as evidence', trees: PR_HOST_TREE },
  { op: 'resolve-review-threads', literal: '`BY_DESIGN` — intentional; requires a recorded decision, stated in words, or code citation as evidence', trees: PR_HOST_TREE },
  { op: 'resolve-review-threads', literal: '`ESCALATED` — requires human review', trees: PR_HOST_TREE },
  { op: 'resolve-review-threads', literal: 'read the remaining-budget rungs in `references/github-api.md` before the first iteration', trees: PR_HOST_TREE },
  { op: 'check-merge-readiness', literal: 'Never take action on the PR', trees: PR_HOST_TREE },
  { op: 'ensure-traceable-issue', literal: '**D3 issue template sections:** `## Initial Request`, `## Product Requirements`, `## Implementation Plan`', trees: TRACKER_PROVIDER_TREES },
  { op: 'ensure-traceable-issue', literal: '`TASK_DESCRIPTION`, `INITIAL_REQUEST`, `REQUIREMENTS` and `LABELS` are caller-supplied and untrusted', trees: TRACKER_PROVIDER_TREES },
];

/**
 * The contract partial that holds an operation's contract define, relative to the repo root.
 * PR-host contracts are in `_ops_pr.mds`, every other operation's in `_ops.mds`.
 */
function contractSourceFor(op: string): string {
  return (PR_HOST_OPS as readonly string[]).includes(op)
    ? 'src/assets/mds/git/_ops_pr.mds'
    : 'src/assets/mds/git/_ops.mds';
}

/** The trees (relative to the references root) that must each carry an operation's reference. */
function treesFor(op: string): readonly string[] {
  if ((PR_HOST_OPS as readonly string[]).includes(op)) return PR_HOST_TREE;
  if ((TRACKER_GITHUB_OPS as readonly string[]).includes(op)) return TRACKER_PROVIDER_TREES;
  return [''];
}

/**
 * One obligation per operation: the `**Input:**` line of its contract define, read from the
 * partial that writes it once. The line exists only in the contract block, so finding it in a
 * reference's section for the op proves the contract reached that reference.
 */
const CONTRACT_OBLIGATIONS: readonly MovedObligation[] = GIT_OPERATIONS.map(op => {
  const source = readFileSync(path.join(ROOT, contractSourceFor(op)), 'utf-8');
  const define = `@define ${op.replace(/-/g, '_')}_contract():`;
  const at = source.indexOf(define);
  if (at === -1) throw new Error(`${contractSourceFor(op)} has no ${define}`);
  const body = source.slice(at + define.length, source.indexOf('\n@end', at));
  const lines = body.split('\n');
  const at2 = lines.findIndex(line => line.startsWith('**Input:**'));
  if (at2 === -1) throw new Error(`${op}'s contract define has no **Input:** line`);
  // A bare `**Input:**` label (setup-task's parameter list) also occurs in the agent body's
  // own prose, so the literal carries its first list line too.
  const input = lines[at2].trim() === '**Input:**' ? `${lines[at2]}\n${lines[at2 + 1]}` : lines[at2];
  return { op, literal: input, trees: treesFor(op) };
});

/**
 * Named collector: every (tree, obligation) pair whose reference does not carry
 * the moved text inside the op's own section — fence-aware, so text stranded
 * below a stray unfenced `## ` would be reported rather than counted.
 */
function collectUnreachedObligations(
  corpus: readonly CorpusEntry[],
  obligations: readonly MovedObligation[],
): string[] {
  const missing: string[] = [];
  for (const { op, literal, trees } of obligations) {
    for (const tree of trees) {
      const rel = `${tree}${op}.md`;
      const entry = corpus.find(e => referenceRelPath(e.path) === rel);
      const section = entry === undefined
        ? ''
        // 'sole' over a one-entry corpus: the section of exactly this tree's file.
        : extractOpSectionFromCorpus([entry], op, { mode: 'sole' }).content;
      if (!section.includes(literal)) missing.push(`${rel}: ${literal}`);
    }
  }
  return missing;
}

describe('git agent: text moved out of the always-loaded agent still reaches its spawn (#358)', () => {

  it('the obligation set and the tree set are non-empty', () => {
    expect(MOVED_OBLIGATIONS.length, 'no moved obligation is registered').toBeGreaterThan(0);
    expect(
      TRACKER_PROVIDER_TREES,
      'the tracker trees are derived from VARIANT_MODULES; GitHub must be among them',
    ).toContain('tracker/github/');
  });

  it('every moved obligation is inside its op section in every tree that must carry it', () => {
    expect(
      collectUnreachedObligations(cachedSinkCorpus(), MOVED_OBLIGATIONS),
      'moved text is missing from a reference the operation loads — a spawn running that op ' +
      'under that tree would never see it',
    ).toEqual([]);
  });

  it('every moved obligation left git.md — one home, not two', () => {
    const stillInAgent = MOVED_OBLIGATIONS
      .filter(({ literal }) => GIT_AGENT_SOURCE.content.includes(literal))
      .map(({ op, literal }) => `${op}: ${literal}`);
    expect(stillInAgent, 'moved text is still stated in git.md as well').toEqual([]);
  });

  it('every operation\'s contract is in its own reference, in every tree that must carry it (AC-101, AC-102)', () => {
    // One obligation per operation, derived from the contract source rather than retyped: the
    // operation's `**Input:**` line, which exists only in the contract block. A spawn that reads
    // its one reference must find its Input there under every provider.
    const missing = collectUnreachedObligations(cachedSinkCorpus(), CONTRACT_OBLIGATIONS);
    expect(
      CONTRACT_OBLIGATIONS.map(o => o.op).sort(),
      'every Git operation must be covered by a contract obligation',
    ).toEqual([...GIT_OPERATIONS].sort());
    expect(missing, 'an operation\'s contract is missing from a reference it loads').toEqual([]);
    expect(
      CONTRACT_OBLIGATIONS.filter(({ literal }) => GIT_AGENT_SOURCE.content.includes(literal)).map(o => o.op),
      'a contract is still stated in the agent body — one home, not two',
    ).toEqual([]);
  });

  it('known-bad probe: dropping a tree reports every obligation that tree carries', () => {
    // Probe cardinality matches arm cardinality: every tree any
    // obligation names is removed in turn, and each must report exactly the
    // obligations routed through it.
    const trees = [...new Set(MOVED_OBLIGATIONS.flatMap(o => o.trees))];
    expect(trees.length, 'no tree to probe').toBeGreaterThan(1);
    for (const tree of trees) {
      const routed = MOVED_OBLIGATIONS
        .filter(o => o.trees.includes(tree))
        .map(o => ({ ...o, trees: [tree] }));
      expect(
        collectUnreachedObligations(sinkCorpusWithout(tree), routed),
        `with references/${tree} removed, the collector must report all ${routed.length} of its obligations`,
      ).toHaveLength(routed.length);
    }
  });

  it('known-bad probe: a present file with the text stripped is reported by name', () => {
    const [target] = MOVED_OBLIGATIONS;
    const rel = `${target.trees[0]}${target.op}.md`;
    const seeded = cachedSinkCorpus().map(entry =>
      referenceRelPath(entry.path) === rel
        ? { path: entry.path, content: entry.content.replace(target.literal, '') }
        : entry,
    );
    expect(collectUnreachedObligations(seeded, [target])).toEqual([`${rel}: ${target.literal}`]);
  });
});

// ---------------------------------------------------------------------------
// PR ops use a fresh base for branch diffs (#495)
//
// `ensure-pr-ready` (step 5) and `validate-branch` (steps 6 and 7) are the two Git ops that
// read a base. Each writes the PR's base name to a temp file, judges it by reading against
// the strict class, and runs the base resolver once in `pr` mode with that file on stdin: the
// name never reaches a command line. It keeps the commit id the resolver prints, and every
// later diff takes that id and never the name. Steps 4a and 4c hand the base and the title to
// `gh` from a file the same way. Both ops are read from their single GitHub reference;
// `ensure-pr-ready` step 5 is the same text under every provider, which
// tests/guards/base-ref-guard.test.ts compares.
// ---------------------------------------------------------------------------

const BASE_RESOLVER = createRequire(import.meta.url)(RESOLVE_BASE_SCRIPT) as { readonly STRICT_NAME_RE: RegExp };
const BASE_CHECK = `\`${BASE_RESOLVER.STRICT_NAME_RE.source}\``;
/** The resolver call: pr mode, the name read on stdin from the file, the exit status echoed. */
const PR_MODE_CALL = 'node "$HOME/.devflow/scripts/resolve-base.cjs" pr --name-stdin --cross "${X}" < "$F"; echo "exit=$?"';
/** What both ops run in one Bash call: bind the name file with its trap, read the cross flag, run the resolver. */
const PR_RESOLVER_RUN = `${NAME_FILE_TRAP} cd "{worktree}" && X=<isCrossRepository, else false> && ${PR_MODE_CALL}`;
/** The one Bash call that opens ensure-pr-ready step 5: the cross flag to stdout, the PR base name to a fresh file. */
const ENSURE_PRODUCER = `cd "{worktree}" && F="$(mktemp)" && echo "F=$F" && gh pr view --json isCrossRepository --jq .isCrossRepository; ${PRODUCER_STATUS_CAPTURE} ${PRODUCER_NAME_TAIL}`;
/** The one Bash call that opens validate-branch step 6: the PR details to stdout, the PR base name to a fresh file. */
const VALIDATE_PRODUCER = `cd "{worktree}" && F="$(mktemp)" && echo "F=$F" && gh pr view {number} --json isCrossRepository,maintainerCanModify,number,headRepositoryOwner,headRepository; ${PRODUCER_STATUS_CAPTURE} {number} ${PRODUCER_NAME_TAIL}`;
/** The one reason-to-fix sentence: ensure-pr-ready 5b and validate-branch step 6 each carry it byte for byte. */
const BASE_FIX_TABLE = 'Fix by REASON: no-merge-base `git fetch --unshallow`; no-ref or timeout `git fetch origin <base>` (`<base>` stays as written); resolver-unavailable `re-run; if it repeats, run devflow init`; invalid-name the allowed set, never the name; any other REASON none, and `; fix: {fix}` is left out.';
const BASE_DEGRADED_LINE = '`TRACEABILITY: DEGRADED (base {REASON}; fix: {fix})`';

/** One top-level numbered step of an op section: its first line and the indented lines under it. */
function numberedStep(section: string, label: string): string {
  const lines = section.split('\n');
  const first = lines.findIndex(l => l.startsWith(`${label}. `));
  if (first === -1) return '';
  let last = first + 1;
  while (last < lines.length && /^\s+\S/.test(lines[last])) last++;
  return lines.slice(first, last).join('\n');
}

/** One lettered sub-step (`   5a. ...`) of a step's text, with the deeper-indented bullet lines under it. */
function subStep(step: string, id: string): string {
  const lines = step.split('\n');
  const first = lines.findIndex(l => new RegExp(`^\\s+${id}\\. `).test(l));
  if (first === -1) return '';
  const indentOf = (l: string): number => l.length - l.trimStart().length;
  let last = first + 1;
  while (last < lines.length && indentOf(lines[last]) > indentOf(lines[first])) last++;
  return lines.slice(first, last).join('\n');
}

/** A step's text from its label to the next step's label, blank lines inside it included; empty when either label is absent. */
function stepSpan(section: string, label: string, next: string): string {
  const from = section.indexOf(`\n${label}. `);
  const to = from === -1 ? -1 : section.indexOf(`\n${next}. `, from + 1);
  return to === -1 ? '' : section.slice(from + 1, to);
}

/** `section` without the first copy of `text` that sits at or after the step `label`; the section itself when there is none. */
function dropFromStep(section: string, label: string, text: string): string {
  const from = section.indexOf(`\n${label}. `);
  const at = from === -1 ? -1 : section.indexOf(text, from);
  return at === -1 ? section : section.slice(0, at) + section.slice(at + text.length);
}

/** The default-branch read both ops carry: origin/HEAD by for-each-ref (no pipe), then main, then master. */
/** Two seeded bad reads of the default branch: one through a pipe, one by symbolic-ref. */
const PIPED_DEFAULT_BRANCH_PROBE = 'git -C "{worktree}" rev-parse --abbrev-ref origin/HEAD 2>/dev/null | sed \'s|origin/||\'';
const SYMBOLIC_REF_PROBE = 'git -C "{worktree}" symbolic-ref --quiet --short refs/remotes/origin/HEAD';
/** What ensure-pr-ready 5a tries before the origin read: a BASE_BRANCH the caller gave. */
const GIVEN_BASE = 'a given `BASE_BRANCH`';

/** True when `text` takes `lead`, then reads origin/HEAD by for-each-ref, then tries main, then master (checked the same way as main), with no symbolic-ref, abbrev-ref or pipe. */
function probesDefaultBranch(text: string, lead: readonly string[]): boolean {
  const at = [...lead, ORIGIN_HEAD_READ, MAIN_PROBE, MASTER_FALLBACK].map(part => text.indexOf(part));
  return at.every((i, n) => i >= 0 && (n === 0 || i > at[n - 1])) && !/symbolic-ref|abbrev-ref/.test(text) && !/\| *sed/.test(text);
}

/** The names of the checks `text` fails; empty when every check holds. */
function failed(checks: ReadonlyArray<readonly [string, boolean]>): string[] {
  return checks.filter(([, ok]) => !ok).map(([name]) => name);
}

/** What a step states about its name or title file: [the step it sits in, what it must say, the text that says it]. */
type FilePart = readonly [label: string, what: string, text: string];

/** Steps 4a, 4c and 5a of ensure-pr-ready: the base name, the base and the title each reach `gh` and the resolver through a file. */
const ENSURE_FILE_PARTS: readonly FilePart[] = [
  ['4a', '4a checks a given BASE_BRANCH by reading, before it runs any command', `When \`BASE_BRANCH\` is given, check it first against the step-5a name check (${JUDGE_BY_READING}). A mismatch ends with Status BLOCKED and no PR, naming only the allowed set.`],
  ['4a', '4a writes a given BASE_BRANCH with the Write tool to a new file in a mktemp -d folder', 'Then Write `BASE_BRANCH` to a new file in a `mktemp -d` folder (`{name file}`).'],
  ['4a', '4a treats a failed Write as a missing value', WRITE_FAILURE],
  ['4a', '4a runs every PR create, the scrubber-failure one too, in the D11 shell behind test -s', 'Each PR create, the scrubber-failure one too, runs in the existing D11 shell:'],
  ['4a', '4a passes the base to gh pr create only from the name file, after test -s', 'then `test -s "$F" && gh pr create … --base="$(cat -- "$F")"`'],
  ['4a', '4a removes the name file after the last create attempt, and says an INT or TERM signal skips that removal', `${NAME_FILE_REMOVAL}.`],
  ['4a', '4a keeps the D11 trap unchanged and arms no second exit trap', 'The D11 trap stays unchanged: its rm list does not gain the name file, and no second EXIT trap is armed.'],
  ['4a', '4a opens no PR when test -s fails on an empty or missing name file', 'A failed `test -s` (an empty file, or none after a failed Write) ends with Status BLOCKED and no PR.'],
  ['4c', '4c judges the title by reading and keeps its deny-list', `Skip the retitle (leave the PR title as-is, no error) if the composed title contains any of \`\` $ \` \\ " ' ; | & < > \`\` or a newline; ${JUDGE_BY_READING}.`],
  ['4c', '4c writes the title with the Write tool to a new file in a mktemp -d folder', 'Write the title with the Write tool to a new file in a `mktemp -d` folder (`{title file}`).'],
  ['4c', '4c treats a failed Write as a missing value', WRITE_FAILURE],
  ['4c', '4c skips the retitle on a missing title, removing the title file and its folder', 'A missing title skips the retitle after `F="{title file}"; rm -- "$F"; rmdir -- "${F%/*}"`.'],
  ['4c', '4c passes the title to gh pr edit only from the title file, under the flagless trap that also removes the folder', 'Otherwise run `F="{title file}"; trap \'rm -- "$F"; rmdir -- "${F%/*}"\' EXIT; test -s "$F" && gh pr edit {PR_NUMBER} --title="$(cat -- "$F")"; echo "gh=$?"`.'],
  ['4c', '4c degrades on a failed edit and never blocks the PR', 'On any 4xx/5xx from `gh pr edit`: emit `TRACEABILITY: DEGRADED ({reason})` and continue — a failed retitle never blocks the PR.'],
  ['5', '5a reads the cross flag and writes the PR base name to a fresh temp file in one Bash call, with gh= echoed', `\`${ENSURE_PRODUCER}\``],
  ['5', '5a reads a gh failure from either printed status', GH_FAILED_RULE],
  ['5', '5a takes the default branch only when gh failed and its output shows that no PR applies', `If ${NO_PR_CLAUSE}, the name is the default branch`],
  ['5', '5a defines "no PR applies" as none for the branch, gh missing or logged out, or no GitHub remote', NO_PR_DEFINITION],
  ['5', '5a fills the default branch by the origin read, main, master and the Write tool, an empty line counting as empty', DEFAULT_BRANCH_FILL],
  ['5', '5a treats a failed Write as a missing value', WRITE_FAILURE],
  ['5', '5a reads the name file with the Read tool', 'Read `{name file}` with the Read tool: its one line is the name.'],
  ['5', '5a removes the name file on every exit but the last, which the trap removes', 'Every exit below but the last runs `rm -- "{name file}"`.'],
];

/** Step 6 of validate-branch: the PR details and the base name come from one Bash call, and every stop removes the name file. */
const VALIDATE_FILE_PARTS: readonly FilePart[] = [
  ['6', 'step 6 reads the PR details and writes the base name to a fresh temp file in one Bash call, with gh= echoed', `\`${VALIDATE_PRODUCER}\``],
  ['6', 'step 6 reads a gh failure from either printed status', GH_FAILED_RULE],
  ['6', 'step 6 takes the default branch only when gh failed and its output shows that no PR applies', `If ${NO_PR_CLAUSE}, take the default branch`],
  ['6', 'step 6 defines "no PR applies" as none for the branch, gh missing or logged out, or no GitHub remote', NO_PR_DEFINITION],
  ['6', 'step 6 fills the default branch by the origin read, main, master and the Write tool, an empty line counting as empty', DEFAULT_BRANCH_FILL],
  ['6', 'step 6 treats a failed Write as a missing value', WRITE_FAILURE],
  ['6', 'step 6 reads the name file with the Read tool', 'Read `{name file}` with the Read tool: its one line is `base_branch`'],
  ['6', 'step 6 returns BLOCKED, removing the name file and skipping step 7, when the base cannot be determined', `If \`base_branch\` cannot be determined (${OTHER_GH_FAILURE_CLAUSE}, or the file is empty after every fallback): run \`rm -- "{name file}"\`, return BLOCKED, never an empty \`### Diff Scope\`; skip step 7`],
  ['6', 'step 6 judges the name by reading, and a mismatch removes the name file, returns BLOCKED and skips step 7', `${JUDGE_BY_READING}. On a mismatch run \`rm -- "{name file}"\`, return BLOCKED with that allowed set, never the name; skip step 7`],
];

/** Named collector: the checks the ensure-pr-ready steps 4a, 4c and 5 text fails (the base and title files, the base name, its check, the resolver call and the exits). */
function collectEnsurePrReadyBaseDefects(section: string): string[] {
  const step4a = stepSpan(section, '4a', '4b');
  const step4c = stepSpan(section, '4c', '5');
  const step5 = numberedStep(section, '5');
  const a = subStep(step5, '5a');
  const b = subStep(step5, '5b');
  const exits = a.split('\n').filter(l => /^\s+- /.test(l));
  const [noName = '', refused = '', givenRef = '', resolve = ''] = exits;
  const outputLine = section.split('\n').find(l => l.startsWith('{`TRACEABILITY: DEGRADED (base ')) ?? '';
  const scope: Readonly<Record<string, string>> = { '4a': step4a, '4c': step4c, '5': a };
  return failed([
    ['the Output returns the base ref right after the Base line', section.includes('- **Base**: {base_branch}\n- **Base ref**: {base_ref}\n')],
    ['5a gives each of its four exits its own sub-bullet', exits.length === 4],
    ['5a takes the default branch when there is no PR, by for-each-ref then main then master, before any exit', probesDefaultBranch(a, [GIVEN_BASE]) && a.indexOf(ORIGIN_HEAD_READ) < a.indexOf(exits[0] ?? '') && a.split('\n')[0].includes('its output shows that no PR applies')],
    ['5a takes the unreadable exit, not the default branch, on any other gh failure', noName.includes(OTHER_GH_FAILURE_CLAUSE) && noName.includes('the file is empty after every fallback') && noName.includes('any other `gh` failure') && !/`gh` fail(?:s|ed)(?! and its output shows that no PR applies)/.test(a.split('\n')[0].replace(GH_FAILED_RULE, ''))],
    ['5a keeps the PR line, degrades and skips the rest of step 5 when no name is found', noName.includes('keep the PR line') && noName.includes('`(unreadable)`') && noName.includes('`TRACEABILITY: DEGRADED (base name unreadable; fix: re-run)`') && noName.includes('skip the rest of step 5') && noName.includes('no default branch')],
    ['5a carries the exact base-name check, judged by reading', refused.includes(`${BASE_CHECK} (${JUDGE_BY_READING})`)],
    ['5a shows the rejected Base line and names only the allowed set', refused.includes('`(rejected)`') && refused.includes('never the name') && refused.includes('ASCII letters, digits and `._/+@,#-`')],
    ['5a reads the cross flag from isCrossRepository', a.includes('--json isCrossRepository --jq .isCrossRepository') && resolve.includes('X=<isCrossRepository, else false>')],
    ['5a skips the resolver for a given hex BASE_REF on the same base name', givenRef.includes('When `BASE_REF` is 40 or 64 lowercase hex and the name equals `BASE_BRANCH`, skip the resolver and 5b: `base_ref` is `BASE_REF`')],
    ['5a runs the pr-mode call last, after the check, in one Bash call', resolve.includes(PR_RESOLVER_RUN) && resolve.includes('in one Bash call') && a.indexOf(BASE_CHECK) < a.indexOf('When `BASE_REF`') && a.indexOf('When `BASE_REF`') < a.indexOf(PR_RESOLVER_RUN)],
    ['5a keeps the name off every command line: the resolver reads it from the file on stdin', resolve.includes('< "$F"') && !/\$\{B\}|\bB=|\{BASE_BRANCH\}|\{base_branch\}/.test(a)],
    ['4a hands the base to gh pr create only from the name file', (step4a.match(/--base\S*/g) ?? []).length > 0 && (step4a.match(/--base\S*/g) ?? []).every(flag => flag === '--base="$(cat')],
    ['4a arms no second exit trap', !step4a.includes("trap '")],
    ['5a fills the name file only by its two reads and the Write tool: no shell write of the value', countShellWritesIntoF(a) === 2],
    ['4a and 4c fill their files only with the Write tool: no shell redirect into the file', countShellWritesIntoF(step4a) === 0 && countShellWritesIntoF(step4c) === 0],
    ['a failed scrub creates the PR, and the name file stays until the last create attempt', section.includes('**On scrubber failure** (non-zero exit or script missing): still create the PR') && step4a.includes('after the last create attempt')],
    ['4c hands the title to gh pr edit only from the title file', (step4c.match(/--title\S*/g) ?? []).length > 0 && (step4c.match(/--title\S*/g) ?? []).every(flag => flag === '--title="$(cat')],
    ...ENSURE_FILE_PARTS.map(([label, what, text]): readonly [string, boolean] => [what, scope[label].includes(text)]),
    ['the Input lists BASE_REF as optional', section.includes('`BASE_BRANCH` (optional), `BASE_REF` (optional)')],
    ['5b takes the one BASE_REF line only with exit=0 and reads other output as resolver-unavailable', b.includes('`BASE_REF=`') && b.includes('together with `exit=0`') && b.includes('`REASON=resolver-unavailable`') && b.includes('run devflow init')],
    ['5b returns base_ref and prints REASON', b.includes('`base_ref`') && b.includes('print REASON')],
    ['5b stops only on an invalid name', b.includes('Only an invalid name stops this operation')],
    ['5b prints the DEGRADED base line with its fix for degraded and stop', b.includes('`degraded`') && b.includes('`stop`') && b.includes(BASE_DEGRADED_LINE)],
    ['5b carries the reason-to-fix table', b.includes(BASE_FIX_TABLE)],
    ['the Output names the step-5 DEGRADED lines, an invalid base name and an unwritable step-4a base as the only BLOCKED causes', outputLine.includes(BASE_DEGRADED_LINE) && outputLine.includes('`(base name unreadable; fix: re-run)`') && outputLine.includes('only an invalid base name, or a step-4a base that cannot be written, makes the Status BLOCKED')],
  ]);
}

/** Named collector: the checks the validate-branch steps 6 and 7 text fails (the name file, the default-branch read, the base check, the resolver call and the diff). */
function collectValidateBranchBaseDefects(section: string): string[] {
  const step6 = numberedStep(section, '6');
  const step7 = numberedStep(section, '7');
  const contract = section.slice(0, section.indexOf('**Input:**'));
  return failed([
    ['step 6 carries the exact base-name check, judged by reading', step6.includes(`${BASE_CHECK}`) && step6.includes(`; ${JUDGE_BY_READING}.`)],
    ['step 6 returns BLOCKED with the allowed set on a refused name', /BLOCKED with that allowed set, never the name/.test(step6)],
    ['step 6 fills the name file only by its two reads and the Write tool: no shell write of the value', countShellWritesIntoF(step6) === 2],
    ['step 6 reads the cross flag from isCrossRepository', step6.includes('--json isCrossRepository,') && step6.includes('X=<isCrossRepository, else false>')],
    ['step 6 runs the pr-mode call', step6.includes(PR_RESOLVER_RUN)],
    ['step 6 keeps the name off every command line: the resolver reads it from the file on stdin', step6.includes('< "$F"') && !/\$\{B\}|\bB=|\{BASE_BRANCH\}|\{base_branch\}/.test(step6)],
    ['step 6 returns BLOCKED when the base ref is none or not hex', /`base_ref` of `none` or not 40 or 64 hex returns BLOCKED/.test(step6)],
    ['step 6 reads other resolver output as resolver-unavailable', step6.includes('`REASON=resolver-unavailable`') && step6.includes('run devflow init')],
    ['step 6 takes the BASE_REF line only with exit=0', step6.includes('one `BASE_REF=` line with `exit=0`')],
    ['step 6 names the fix in its BLOCKED result', /returns BLOCKED naming REASON and its fix/.test(step6)],
    ['step 6 carries the reason-to-fix table', step6.includes(BASE_FIX_TABLE)],
    ['step 6 continues on a degraded base with the DEGRADED line and its fix', step6.includes(BASE_DEGRADED_LINE) && step6.includes('`degraded`')],
    ['step 6 never gives an empty Diff Scope', step6.includes('never an empty `### Diff Scope`') && !/intentional empty/i.test(section)],
    ['step 6 takes the default branch by for-each-ref with no pipe, then main, then master', probesDefaultBranch(step6, [])],
    ['step 6 probes the default branch without a name placeholder', !/\{(?:default|base_branch)\}/.test(step6.replace(/`base_branch`/g, ''))],
    ...VALIDATE_FILE_PARTS.map(([, what, text]): readonly [string, boolean] => [what, step6.includes(text)]),
    ['step 7 diffs against the hex base ref and echoes the exit status', step7.includes('git -C "{worktree}" diff --name-only {base_ref}...HEAD; echo "exit=$?"') && step7.includes('40 or 64 hex')],
    ['step 7 treats a non-zero exit as BLOCKED and an empty list as valid only with exit 0', step7.includes('a non-zero exit is BLOCKED') && step7.includes('empty list counts only with `exit=0`')],
    ['the contract says it fetches the base and lists the diff against base_ref', contract.includes('it fetches the base branch at most once (the remote-tracking ref only), lists the diff against `base_ref`') && !/read-only/i.test(contract)],
  ]);
}

describe('git agent: PR ops use a fresh base for branch diffs (#495)', () => {
  const ensureSection = (): string => extractOpSection(operationReferencesCorpus(), 'ensure-pr-ready', 'sole');
  const validateSection = (): string => extractOpSection(operationReferencesCorpus(), 'validate-branch', 'sole');

  it('ensure-pr-ready returns the base ref, checks the name, resolves it once and stops only on an invalid name', () => {
    expect(collectEnsurePrReadyBaseDefects(ensureSection())).toEqual([]);
  });

  it('validate-branch steps 6 and 7 resolve their own base and return BLOCKED when none is usable', () => {
    expect(collectValidateBranchBaseDefects(validateSection())).toEqual([]);
  });

  it('the cross-repository flag of ensure-pr-ready comes from the same PR field that validate-branch step 6 reads', () => {
    expect(numberedStep(validateSection(), '6')).toContain('--json isCrossRepository,');
    expect(subStep(numberedStep(ensureSection(), '5'), '5a')).toContain('--json isCrossRepository --jq .isCrossRepository');
  });

  it('the remote-I/O sweep counts the resolver: both ops that run it name its script', () => {
    const naming = GIT_OPERATION_ROSTER.filter(op => extractOpSection(operationReferencesCorpus(), op, 'sole').includes('resolve-base.cjs'));
    expect(naming).toEqual(['ensure-pr-ready', 'validate-branch']);
  });

  it.each(ENSURE_FILE_PARTS)('known-bad probe: dropping the text of step %s that says "%s" from ensure-pr-ready is reported', (label, what, text) => {
    const ensure = ensureSection();
    const seeded = dropFromStep(ensure, label, text);
    expect(seeded, 'the seed must land').not.toBe(ensure);
    expect(collectEnsurePrReadyBaseDefects(seeded)).toContain(what);
  });

  it.each(VALIDATE_FILE_PARTS)('known-bad probe: dropping the text of step %s that says "%s" from validate-branch is reported', (label, what, text) => {
    const validate = validateSection();
    const seeded = dropFromStep(validate, label, text);
    expect(seeded, 'the seed must land').not.toBe(validate);
    expect(collectValidateBranchBaseDefects(seeded)).toContain(what);
  });

  it('known-bad probes: a gh failure with no PR is routed to the default branch and never to the unreadable exit', () => {
    const ensure = ensureSection();
    const unreadable = '5a takes the unreadable exit, not the default branch, on any other gh failure';
    // ensure-pr-ready: only the first line may route a gh failure, and only one that shows no PR applies.
    expect(collectEnsurePrReadyBaseDefects(ensure.replace(' and any other `gh` failure', ''))).toEqual([unreadable]);
    expect(collectEnsurePrReadyBaseDefects(ensure.replace('`gh` failed and its output does not show that no PR applies, or the file', 'the file'))).toEqual([unreadable]);
    expect(collectEnsurePrReadyBaseDefects(ensure.replace('or the file is empty after every fallback; a PR', 'a PR'))).toEqual([unreadable]);
    expect(collectEnsurePrReadyBaseDefects(ensure.replace('If `gh` failed and its output shows that no PR applies (', 'If `gh` failed ('))).toContain(unreadable);
    expect(collectEnsurePrReadyBaseDefects(ensure.replace('its output shows that no PR applies', 'its output shows that a PR applies'))).toContain('5a takes the default branch when there is no PR, by for-each-ref then main then master, before any exit');
    // validate-branch: the same trigger on both sides.
    const validate = validateSection();
    const noPr = 'step 6 takes the default branch only when gh failed and its output shows that no PR applies';
    const noPrDefinition = 'step 6 defines "no PR applies" as none for the branch, gh missing or logged out, or no GitHub remote';
    expect(collectValidateBranchBaseDefects(validate.replace(NO_PR_CLAUSE, '`gh` failed'))).toEqual([noPr, noPrDefinition]);
    expect(collectValidateBranchBaseDefects(validate.replace(` ${NO_PR_DEFINITION}`, ''))).toEqual([noPr, noPrDefinition]);
    expect(collectValidateBranchBaseDefects(validate.replace('(`gh` failed and its output does not show that no PR applies, or the file is empty after every fallback)', '(the file is empty after every fallback)'))).toEqual(['step 6 returns BLOCKED, removing the name file and skipping step 7, when the base cannot be determined']);
  });

  it('known-bad probes: a name word, a call that reads no file and a flagged rm in the trap are each reported', () => {
    const ensure = ensureSection();
    const resolverRun = '5a runs the pr-mode call last, after the check, in one Bash call';
    const offCommandLine = '5a keeps the name off every command line: the resolver reads it from the file on stdin';
    const wounded = [
      PR_RESOLVER_RUN.replace(' --name-stdin --cross "${X}" < "$F"', ' "${B}" --cross "${X}"'),
      PR_RESOLVER_RUN.replace(' < "$F"', ''),
      PR_RESOLVER_RUN.replace('trap \'rm -- "$F"\'', 'trap \'rm -f "$F"\''),
      PR_RESOLVER_RUN.replace('trap \'rm -- "$F"\' EXIT; ', ''),
      PR_RESOLVER_RUN.replace(' pr --name-stdin', ' local --name-stdin'),
    ];
    for (const run of wounded) {
      expect(run, 'the seed must land').not.toBe(PR_RESOLVER_RUN);
      const seeded = ensure.replace(PR_RESOLVER_RUN, () => run);
      expect(seeded, 'the seed must land').not.toBe(ensure);
      expect(collectEnsurePrReadyBaseDefects(seeded), run).toContain(resolverRun);
    }
    expect(collectEnsurePrReadyBaseDefects(ensure.replace(' < "$F"; echo "exit=$?"', '; echo "exit=$?"'))).toContain(offCommandLine);
    expect(collectEnsurePrReadyBaseDefects(ensure.replace('X=<isCrossRepository, else false> && ', 'B="{name}" && X=<isCrossRepository, else false> && '))).toContain(offCommandLine);
    const validate = validateSection();
    for (const run of wounded) {
      const seeded = validate.replace(PR_RESOLVER_RUN, () => run);
      expect(seeded, 'the seed must land').not.toBe(validate);
      expect(collectValidateBranchBaseDefects(seeded), run).toContain('step 6 runs the pr-mode call');
    }
  });

  it('known-bad probes: a shell write of the name, the base or the title into its file is reported, in every spelling', () => {
    const ensure = ensureSection();
    const validate = validateSection();
    for (const [spelling, shellWrite] of SHELL_WRITE_PROBES) {
      const seeds: ReadonlyArray<readonly [string, string, string]> = [
        ['write a literal name with the Write tool, after a Read of the file', `write a literal name with \`${shellWrite}\``, '5a fills the name file only by its two reads and the Write tool: no shell write of the value'],
        ['Then Write `BASE_BRANCH` to a new file in a `mktemp -d` folder (`{name file}`).', `Then run \`${shellWrite}\`.`, '4a and 4c fill their files only with the Write tool: no shell redirect into the file'],
        ['Write the title with the Write tool to a new file in a `mktemp -d` folder (`{title file}`).', `Run \`${shellWrite}\`.`, '4a and 4c fill their files only with the Write tool: no shell redirect into the file'],
      ];
      for (const [from, to, what] of seeds) {
        const seeded = ensure.replace(from, () => to);
        expect(seeded, 'the seed must land').not.toBe(ensure);
        expect(collectEnsurePrReadyBaseDefects(seeded), `${spelling}: ${what}`).toContain(what);
      }
      const written = validate.replace('write a literal name with the Write tool, after a Read of the file', () => `write a literal name with \`${shellWrite}\``);
      expect(written, 'the seed must land').not.toBe(validate);
      expect(collectValidateBranchBaseDefects(written), `${spelling}: step 6`).toContain('step 6 fills the name file only by its two reads and the Write tool: no shell write of the value');
    }
  });

  it('a read from the name file and a longer variable are not shell writes', () => {
    expect(countShellWritesIntoF('node resolve-base.cjs pr --name-stdin < "$F"; echo "$FILE" > "$FILE"; cat -- "$F" | wc -c')).toBe(0);
    expect(countShellWritesIntoF('gh pr view --json baseRefName --jq .baseRefName > "$F"; echo "gh=$?"')).toBe(1);
    expect(countShellWritesIntoF('x >"${F}" && y | tee -a $F')).toBe(2);
  });

  it('known-bad probes: a base or title that reaches gh as command text, and a second exit trap, are each reported', () => {
    const ensure = ensureSection();
    const baseFile = '4a hands the base to gh pr create only from the name file';
    const titleFile = '4c hands the title to gh pr edit only from the title file';
    expect(collectEnsurePrReadyBaseDefects(ensure.replace('--base="$(cat -- "$F")"', '--base "$BASE_BRANCH"'))).toContain(baseFile);
    expect(collectEnsurePrReadyBaseDefects(ensure.replace('--base="$(cat -- "$F")"', '--base="{BASE_BRANCH}"'))).toContain(baseFile);
    expect(collectEnsurePrReadyBaseDefects(ensure.replace('--title="$(cat -- "$F")"', '--title="{title}"'))).toContain(titleFile);
    expect(collectEnsurePrReadyBaseDefects(ensure.replace('--title="$(cat -- "$F")"', '--title "$TITLE"'))).toContain(titleFile);
    const secondTrap = ensure.replace('then `test -s "$F" && gh pr create', 'then `trap \'rm -- "$F"\' EXIT; test -s "$F" && gh pr create');
    expect(secondTrap, 'the seed must land').not.toBe(ensure);
    expect(collectEnsurePrReadyBaseDefects(secondTrap)).toContain('4a arms no second exit trap');
  });

  it('known-bad probes: a scrubber failure that skips the PR, or a name file removed before the last create attempt, is reported', () => {
    const ensure = ensureSection();
    const scrub = 'a failed scrub creates the PR, and the name file stays until the last create attempt';
    const failedScrub = ensure.replace('**On scrubber failure** (non-zero exit or script missing): still create the PR', '**On scrubber failure** (non-zero exit or script missing): create no PR');
    expect(failedScrub, 'the seed must land').not.toBe(ensure);
    expect(collectEnsurePrReadyBaseDefects(failedScrub)).toEqual([scrub]);
    const early = ensure.replace('after the last create attempt', 'after the first create attempt');
    expect(early, 'the seed must land').not.toBe(ensure);
    expect(collectEnsurePrReadyBaseDefects(early)).toContain(scrub);
  });

  it('known-bad probes: each defect in seeded text is reported by name', () => {
    const ensure = ensureSection();
    const validate = collectValidateBranchBaseDefects(validateSection());
    expect(validate).toEqual([]);
    const defaultBranch = '5a takes the default branch when there is no PR, by for-each-ref then main then master, before any exit';
    expect(collectEnsurePrReadyBaseDefects(ensure.replace('- **Base ref**: {base_ref}\n', ''))).toEqual(['the Output returns the base ref right after the Base line']);
    expect(collectEnsurePrReadyBaseDefects(ensure.replace(BASE_CHECK, '`^[a-z]+$`'))).toContain('5a carries the exact base-name check, judged by reading');
    expect(collectEnsurePrReadyBaseDefects(ensure.replace(`${BASE_CHECK} (${JUDGE_BY_READING})`, BASE_CHECK))).toContain('5a carries the exact base-name check, judged by reading');
    expect(collectEnsurePrReadyBaseDefects(ensure.replace('X=<isCrossRepository', 'X=<false'))).toContain('5a reads the cross flag from isCrossRepository');
    expect(collectEnsurePrReadyBaseDefects(ensure.replace('Only an invalid name stops this operation', 'Any failure stops this operation'))).toContain('5b stops only on an invalid name');
    expect(collectEnsurePrReadyBaseDefects(ensure.replace(BASE_FIX_TABLE, ''))).toContain('5b carries the reason-to-fix table');
    expect(collectEnsurePrReadyBaseDefects(ensure.replace('together with `exit=0`', ''))).toContain('5b takes the one BASE_REF line only with exit=0 and reads other output as resolver-unavailable');
    expect(collectEnsurePrReadyBaseDefects(ensure.replace('keep the PR line', 'drop the PR line'))).toContain('5a keeps the PR line, degrades and skips the rest of step 5 when no name is found');
    expect(collectEnsurePrReadyBaseDefects(ensure.replace('skip the rest of step 5', 'skip 5b'))).toContain('5a keeps the PR line, degrades and skips the rest of step 5 when no name is found');
    expect(collectEnsurePrReadyBaseDefects(ensure.replace('skip the resolver and 5b', 'run the resolver'))).toContain('5a skips the resolver for a given hex BASE_REF on the same base name');
    expect(collectEnsurePrReadyBaseDefects(ensure.replace(DEFAULT_BRANCH_PROBE, PIPED_DEFAULT_BRANCH_PROBE))).toContain(defaultBranch);
    expect(collectEnsurePrReadyBaseDefects(ensure.replace(DEFAULT_BRANCH_PROBE, SYMBOLIC_REF_PROBE))).toContain(defaultBranch);
    expect(collectEnsurePrReadyBaseDefects(ensure.replace(GIVEN_BASE, 'the literal `main`'))).toContain(defaultBranch);
    expect(collectEnsurePrReadyBaseDefects(ensure.replace(MAIN_PROBE, 'git -C "{worktree}" rev-parse --verify --quiet master'))).toContain(defaultBranch);
    expect(collectEnsurePrReadyBaseDefects(ensure.replace(MASTER_FALLBACK, 'otherwise `master`'))).toContain(defaultBranch);
    expect(collectEnsurePrReadyBaseDefects(ensure.replace('\n      - No name', '\n         No name'))).toContain('5a gives each of its four exits its own sub-bullet');
    expect(collectEnsurePrReadyBaseDefects(ensure.replace('`BASE_REF` (optional), ', ''))).toEqual(['the Input lists BASE_REF as optional']);
    expect(collectEnsurePrReadyBaseDefects(ensure.replace(' or `(base name unreadable; fix: re-run)`', ''))).toEqual(['the Output names the step-5 DEGRADED lines, an invalid base name and an unwritable step-4a base as the only BLOCKED causes']);
    expect(collectEnsurePrReadyBaseDefects(ensure.replace(', or a step-4a base that cannot be written,', ''))).toEqual(['the Output names the step-5 DEGRADED lines, an invalid base name and an unwritable step-4a base as the only BLOCKED causes']);
    const sectionValidate = validateSection();
    const validateDefault = 'step 6 takes the default branch by for-each-ref with no pipe, then main, then master';
    const validateFill = 'step 6 fills the default branch by the origin read, main, master and the Write tool, an empty line counting as empty';
    expect(collectValidateBranchBaseDefects(sectionValidate.replace(BASE_FIX_TABLE, ''))).toContain('step 6 carries the reason-to-fix table');
    expect(collectValidateBranchBaseDefects(sectionValidate.replace('with `exit=0`', ''))).toContain('step 6 takes the BASE_REF line only with exit=0');
    expect(collectValidateBranchBaseDefects(sectionValidate.replace('naming REASON and its fix', 'naming REASON'))).toContain('step 6 names the fix in its BLOCKED result');
    expect(collectValidateBranchBaseDefects(sectionValidate.replace('it fetches the base branch at most once (the remote-tracking ref only), lists', 'it is a read-only check, lists'))).toEqual(['the contract says it fetches the base and lists the diff against base_ref']);
    expect(collectValidateBranchBaseDefects(sectionValidate.replace(DEFAULT_BRANCH_PROBE, PIPED_DEFAULT_BRANCH_PROBE))).toEqual([validateDefault, validateFill]);
    expect(collectValidateBranchBaseDefects(sectionValidate.replace(DEFAULT_BRANCH_PROBE, SYMBOLIC_REF_PROBE))).toEqual([validateDefault, validateFill]);
    expect(collectValidateBranchBaseDefects(sectionValidate.replace(MAIN_PROBE, 'git -C "{worktree}" rev-parse --verify --quiet master'))).toContain(validateDefault);
    expect(collectValidateBranchBaseDefects(sectionValidate.replace(MASTER_FALLBACK, 'else `master`'))).toContain(validateDefault);
    expect(collectValidateBranchBaseDefects(sectionValidate.replace(MAIN_PROBE, 'git -C "{worktree}" rev-parse --verify --quiet {base_branch}'))).toContain('step 6 probes the default branch without a name placeholder');
    expect(collectValidateBranchBaseDefects(sectionValidate.replace(MAIN_PROBE, 'git -C "{worktree}" rev-parse --verify --quiet {default}'))).toContain('step 6 probes the default branch without a name placeholder');
    expect(collectValidateBranchBaseDefects(sectionValidate.replace('never an empty `### Diff Scope`', 'an empty `### Diff Scope` is fine'))).toContain('step 6 never gives an empty Diff Scope');
    expect(collectValidateBranchBaseDefects(sectionValidate.replace('diff --name-only {base_ref}...HEAD; echo "exit=$?"', 'diff {base_branch}...HEAD --name-only'))).toContain('step 7 diffs against the hex base ref and echoes the exit status');
    expect(collectValidateBranchBaseDefects(sectionValidate.replace('X=<isCrossRepository', 'X=<false'))).toContain('step 6 reads the cross flag from isCrossRepository');
    expect(collectValidateBranchBaseDefects(sectionValidate.replace(PR_MODE_CALL, () => PR_MODE_CALL.replace(' pr --name-stdin', ' local --name-stdin')))).toContain('step 6 runs the pr-mode call');
    expect(collectValidateBranchBaseDefects(sectionValidate.replace('`REASON=resolver-unavailable`', 'a stop'))).toContain('step 6 reads other resolver output as resolver-unavailable');
    expect(collectValidateBranchBaseDefects(sectionValidate.replace('`base_ref` of `none` or not 40 or 64 hex returns BLOCKED', '`base_ref` of `none` goes on'))).toContain('step 6 returns BLOCKED when the base ref is none or not hex');
    expect(collectValidateBranchBaseDefects(`${sectionValidate}\nWhen the base cannot be determined, emit an intentional empty \`### Diff Scope\` block.`)).toContain('step 6 never gives an empty Diff Scope');
    expect(collectEnsurePrReadyBaseDefects(ensure.replace('`REASON=resolver-unavailable`', 'a stop'))).toContain('5b takes the one BASE_REF line only with exit=0 and reads other output as resolver-unavailable');
    expect(collectEnsurePrReadyBaseDefects(ensure.replaceAll(BASE_DEGRADED_LINE, '`x`'))).toContain('5b prints the DEGRADED base line with its fix for degraded and stop');
  });
});

// ---------------------------------------------------------------------------
// The posting recipes have one home, github-posting.md (AC-43, TP-60)
//
// With compliance off a machine installs no step that posts. The recipes that post a
// comment, a review or a thread reply used to sit in github-api.md, which installs in
// every state, so they moved to github-posting.md, which installs only with compliance
// on. These guards hold the split from both sides: github-api.md carries no posting
// recipe, github-posting.md carries them, and a pointer to the second file from a file
// that installs everywhere says where the pointer is true.
// ---------------------------------------------------------------------------

interface PostingRecipePattern {
  readonly name: string;
  readonly re: RegExp;
}

/**
 * What marks a posting recipe in a hand-authored GitHub reference: the commands and
 * calls that write a comment, a review, an edit or a thread reply, and the name of any
 * posting operation. Continuations are folded first, so a REST call split over
 * several lines is one command.
 */
const POSTING_RECIPE_PATTERNS: readonly PostingRecipePattern[] = [
  { name: 'gh pr comment', re: /\bgh pr comment\b/ },
  { name: 'gh issue comment', re: /\bgh issue comment\b/ },
  { name: 'gh pr review', re: /\bgh pr review\b/ },
  { name: 'gh edit', re: /\bgh (?:pr|issue) edit\b/ },
  { name: 'REST comment write', re: /-X\s+(?:POST|PATCH)\b[^\n]*\/comments/ },
  { name: 'review-thread mutation', re: /\b(?:addPullRequestReviewThreadReply|resolveReviewThread)\b/ },
  ...POSTING_OPERATIONS.map(op => ({ name: `posting operation ${op}`, re: new RegExp(`(?<![\\w-])${op}(?![\\w-])`) })),
];

/** Named collector: the posting-recipe patterns a text matches. */
function collectPostingRecipes(text: string): string[] {
  const joined = joinContinuations(text);
  return POSTING_RECIPE_PATTERNS.filter(pattern => pattern.re.test(joined)).map(pattern => pattern.name);
}

/** Named collector: lines that name github-posting.md without saying it may be absent. */
function collectUnqualifiedPostingPointers(file: string, text: string): string[] {
  return text
    .split('\n')
    .flatMap((line, index) => (line.includes('github-posting.md') && !line.includes('where installed') ? [`${file}:${index + 1}`] : []));
}

describe('git references: the posting recipes live in github-posting.md only (AC-43, TP-60)', () => {
  const githubApi = readFileSync(GITHUB_API_MD_PATH, 'utf-8');
  const githubPosting = readFileSync(GITHUB_POSTING_MD_PATH, 'utf-8');

  it('github-api.md holds no posting recipe', () => {
    expect(
      collectPostingRecipes(githubApi),
      'github-api.md installs with compliance off, so a posting recipe here reaches a machine that posts nothing',
    ).toEqual([]);
  });

  it('github-posting.md holds the comment, review and thread recipes', () => {
    expect(collectPostingRecipes(githubPosting)).toEqual(
      expect.arrayContaining(['gh pr review', 'REST comment write', 'review-thread mutation']),
    );
  });

  it('github-posting.md says what it holds and that it installs only with compliance on', () => {
    expect(githubPosting).toContain('A machine with compliance on installs this file. A machine with compliance off does not.');
    expect(githubPosting, 'the temp files and the trap stay in github-api.md').toContain('"The D11 temp files, and their removal"');
    expect(githubApi).toContain('## The D11 temp files, and their removal');
  });

  it('a file that installs in every state names github-posting.md only where it may be absent', () => {
    const skill = readFileSync(path.join(skillsDir(), 'git', 'SKILL.md'), 'utf-8');
    expect(collectUnqualifiedPostingPointers('SKILL.md', skill)).toEqual([]);
    expect(collectUnqualifiedPostingPointers('github-api.md', githubApi)).toEqual([]);
    expect(skill, 'the pointer exists, or the qualifier check above passes on nothing').toContain('references/github-posting.md');
    expect(githubApi).toContain('github-posting.md');
  });

  it('known-bad probe: each pattern fires on its own shape, and the pointer check names an unqualified line', () => {
    const shapes: readonly (readonly [string, string])[] = [
      ['gh pr comment', 'gh pr comment 12 --body-file "$DEVFLOW_BODY"'],
      ['gh issue comment', 'gh issue comment 12 --body-file "$DEVFLOW_BODY"'],
      ['gh pr review', 'gh pr review 12 --approve --body-file "$DEVFLOW_BODY"'],
      ['gh edit', 'gh pr edit 12 --body-file "$DEVFLOW_BODY"'],
      ['REST comment write', 'gh api \\\n  -X POST \\\n  "repos/o/r/pulls/1/comments"'],
      ['review-thread mutation', 'mutation { resolveReviewThread(input: {}) }'],
      ...POSTING_OPERATIONS.map(op => [`posting operation ${op}`, `Run ${op} next.`] as const),
    ];
    const missed = shapes.filter(([name, text]) => !collectPostingRecipes(text).includes(name)).map(([name]) => name);
    expect(missed, 'a pattern that fires on nothing guards nothing').toEqual([]);
    expect(collectPostingRecipes('gh pr diff 12 --name-only')).toEqual([]);
    expect(collectUnqualifiedPostingPointers('probe.md', 'See `references/github-posting.md`.\nOK, where installed: `github-posting.md`.')).toEqual(['probe.md:1']);
  });

  it('review-methodology keeps its prohibitions: a review writes findings into its report and posts nothing', () => {
    const patterns = readFileSync(path.join(skillsDir(), 'review-methodology', 'references', 'patterns.md'), 'utf-8');
    const violations = readFileSync(path.join(skillsDir(), 'review-methodology', 'references', 'violations.md'), 'utf-8');
    expect(patterns).toContain('A review writes findings into its report.');
    expect(violations).toContain('A review that posts its own comments bypasses the repo-visibility gate');
    expect(patterns, 'the 6-step process no longer has a step that posts').not.toMatch(/Post Comments|Use GitHub API for PR comments/);
  });
});
