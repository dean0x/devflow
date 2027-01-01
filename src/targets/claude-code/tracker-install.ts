/**
 * Tracker artifact installer for the Claude Code target.
 *
 * Convergence function for the Setup agent file. The generated reference
 * subtree converges too, but through the installer's one overlay spelling in
 * installer.ts — a mode flag on this function would have made it a second
 * (design review M2).
 *
 * I/O orchestration in src/targets/; pure helpers in src/core/.
 * Warn-not-throw, so one failing artifact never aborts an install.
 */
import { promises as fs } from 'fs';
import * as path from 'path';

import { stampAgentTools } from '../../core/agent-frontmatter.js';
import { carryAgentOverrides, MAX_AGENT_FILE_BYTES, readAgentCarryCatalog } from '../../core/agent-models.js';
import { agentSourceDirs, type AgentSourceDirs } from '../../core/assets.js';
import { mdFileName } from '../../core/orphan-sweep.js';
import { readFileBytes } from '../../core/read-file-bytes.js';
import { readOwnFileSync } from '../../core/read-own-file.js';
import { TRACKER_MCP_SERVERS_DEFAULT, trackerServerTools } from '../../core/tracker.js';
import { skipsForUserOwnedType } from './agent-type-owner.js';
import { newLinkReport, refuseUnrealFolder, warnLinkReport, writeFileReplacingLink } from './linked-folder.js';
import { installedPromptText } from './prompt-text.js';

// ── Types ──────────────────────────────────────────────────────────────────

/** What this run left the agent file in. */
export type TrackerAgentState = 'installed' | 'unchanged';

export interface ConvergeTrackerArtifactsOptions {
  devflowDir?: string;
  /** Path to the Claude config dir (e.g. ~/.claude). Must be absolute. */
  claudeDir: string;
  warn: (msg: string) => void;
  /**
   * Agent source directories, most-preferred first — see agentSourceDirs(),
   * which owns the ordering convention and supplies the default. Injectable so
   * a test can prove the preference order against a temp tree.
   */
  agentSourceDirs?: AgentSourceDirs;
  /**
   * The tracker tool servers stamped onto the agent's `tools:` line
   * (D-TRACKER-SERVER-ALLOWLIST). `devflow init` passes the manifest's setting; absent means
   * the default list, the meaning an absent manifest field has.
   */
  servers?: readonly string[];
}

export interface ConvergeTrackerArtifactsResult {
  /**
   * True when the agent file matches the stamped source with installed overrides.
   * False when any warn path was taken.
   *
   * Converge is warn-not-throw, so callers cannot detect partial failure
   * with a catch block; this field is how they learn of it.
   */
  converged: boolean;
  /** What happened to `{claudeDir}/agents/devflow/setup.md`. */
  agent: TrackerAgentState;
  /** `setup.md`, if it was a link, now a real file. What it pointed to was left as it was. */
  replacedLinks: readonly string[];
  /** `agents/devflow` when it is a link or not a folder. */
  refusedFolders: readonly string[];
}

/**
 * The agent this module owns.
 *
 * It stays DECLARED in `devflow-core-skills.agents`, so the agent SWEEP — which
 * keys on the full registry — never sees this file as an orphan, and is converged
 * here rather than by the installer's generic copy loop, which skips it.
 *
 * Exported because the name has more than one reader and may have only one
 * authority (D-TRACKER-AGENT-OWNER): {@link convergeTrackerArtifacts} below, and,
 * in installer.ts, both the generic agent copy loop — which has to skip the one
 * agent it does not own — and the full-install pre-clean, which has to empty the
 * agent directory around it. A second literal at any of those sites is the shape
 * this export exists to forbid.
 */
export const SETUP_AGENT_NAME = 'setup';

// ── Internals ──────────────────────────────────────────────────────────────

function agentTarget(claudeDir: string): string {
  return path.join(claudeDir, 'agents', 'devflow', mdFileName(SETUP_AGENT_NAME));
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch { return false; }
}

/** First path in `candidates` that exists, or undefined when none do. */
async function firstExisting(candidates: readonly string[]): Promise<string | undefined> {
  for (const candidate of candidates) {
    if (await pathExists(candidate)) return candidate;
  }
  return undefined;
}

// ── Convergence ────────────────────────────────────────────────────────────

/**
 * Install Setup for every provider unless the user owns an agent named Setup.
 *
 * D-INSTALL-ALL-PROVIDERS: a repository can select Jira on a machine whose default
 * is GitHub. The session-start hook emits the directive only if devflow's copy is
 * present and the provider needs conventions.
 *
 * Compare the installed file with the source after the server stamp and model and effort carry.
 * A byte match reports `unchanged`; a difference in the rest of the file triggers a repair.
 * The saved mapping remains the authority. Init applies it after this converge.
 *
 * An `agents/devflow` that is a link, or not a folder, is refused: nothing is written there, and the
 * folder is named in `refusedFolders` and in a warning. A `setup.md` that is a link is replaced by a
 * real file, and named in `replacedLinks` and in a warning.
 *
 * Never throws. A caller reads `converged`; it does not catch. The one refusal
 * that is not an I/O degradation — a claudeDir that is not absolute — is reported
 * the same way rather than thrown, because an install must not die on it.
 */
export async function convergeTrackerArtifacts(
  opts: ConvergeTrackerArtifactsOptions,
): Promise<ConvergeTrackerArtifactsResult> {
  const { claudeDir, warn } = opts;

  const links = newLinkReport();
  const finish = (converged: boolean, agent: TrackerAgentState): ConvergeTrackerArtifactsResult => {
    warnLinkReport(links, warn);
    return { converged, agent, replacedLinks: links.replacedLinks, refusedFolders: links.refusedFolders };
  };

  // Precondition, asserted in production code rather than only in tests: an
  // empty or relative claudeDir would make the target resolve somewhere
  // unexpected.
  if (!path.isAbsolute(claudeDir)) {
    warn(`tracker: claudeDir is not an absolute path ("${claudeDir}") — skipping convergence`);
    return finish(false, 'unchanged');
  }

  const target = agentTarget(claudeDir);
  const agentsTarget = path.dirname(target);
  // Check the Devflow folder before the guard can remove a file or convergence can write one.
  if (await refuseUnrealFolder(links, agentsTarget)) return finish(false, 'unchanged');
  if (await skipsForUserOwnedType(SETUP_AGENT_NAME, claudeDir, agentsTarget, warn)) return finish(false, 'unchanged');

  const dirs = opts.agentSourceDirs ?? agentSourceDirs();
  const candidates = dirs.map(dir => path.join(dir, mdFileName(SETUP_AGENT_NAME)));
  const source = await firstExisting(candidates);
  if (source === undefined) {
    warn(
      `tracker: agent source not found for "${SETUP_AGENT_NAME}" (searched: ${candidates.join(', ')}) — ` +
      `run \`npm run build:mds\` if it is compiled from an .mds generator host`,
    );
    return finish(false, 'unchanged');
  }

  /** The carry path parses untrusted `provider:` lines from this file. */
  const bytes = await readFileBytes(source, MAX_AGENT_FILE_BYTES);
  if (!Buffer.isBuffer(bytes)) {
    warn(`tracker: cannot read the Setup agent source (${source}) — ${bytes}`);
    return finish(false, 'unchanged');
  }
  const stamped = stampAgentTools(installedPromptText(source, bytes.toString('utf-8')), trackerServerTools(opts.servers ?? TRACKER_MCP_SERVERS_DEFAULT));
  if (!stamped.ok) {
    warn(`tracker: the Setup agent source could not take the tracker servers (${stamped.error}) — not installed`);
    return finish(false, 'unchanged');
  }
  let wanted = stamped.value.content;

  // Carry only from a regular installed file, never from the target of a link.
  const installed = readOwnFileSync(target, { maxBytes: MAX_AGENT_FILE_BYTES, mode: 'any' });
  if (installed.kind === 'ok') {
    const carry = opts.devflowDir === undefined ? {} : await readAgentCarryCatalog(opts.devflowDir);
    wanted = carryAgentOverrides(wanted, installed.bytes.toString('utf-8'), { ...carry, agent: SETUP_AGENT_NAME, onWarning: warn });
    if (installed.bytes.equals(Buffer.from(wanted))) return finish(true, 'unchanged');
  }

  try {
    await fs.mkdir(path.dirname(target), { recursive: true });
    await writeFileReplacingLink(target, wanted, links);
  } catch (err) {
    warn(`tracker: failed to install the Setup agent (${target}) — ${String(err)}`);
    return finish(false, 'unchanged');
  }

  return finish(true, 'installed');
}
