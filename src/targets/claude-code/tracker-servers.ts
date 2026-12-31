/**
 * Tracker-server stamp for the installed Track and Setup agents.
 *
 * D-TRACKER-SERVER-ALLOWLIST: the Track and Setup agents ship a tool ALLOWLIST (their
 * frontmatter `tools:` line), and the tracker tool servers a user has connected are
 * configured per machine, so the shipped line names none. The installer appends one
 * whole-server entry per configured server (`mcp__<server>`, which grants every tool the
 * server exposes) to the INSTALLED `tools:` line of those two agents, after the file is
 * copied. The list is `manifest.features.tracker.servers`, else TRACKER_MCP_SERVERS_DEFAULT,
 * and `devflow tracker --servers` changes it. Decided here:
 *
 *   - Stamped agents: Track and Setup, the two that call tracker tools. Code, Fix and
 *     Research keep a denylist and so every tool server; Harden and Polish deny them all.
 *   - Where the stamp is written. Every path that writes an installed copy of either agent either
 *     stamps it or carries the stamp it finds:
 *       1. `installViaFileCopy` stamps Track as it writes it (full install and `--plugin` alike);
 *          a `--plugin` run that does not install Track leaves its stamp alone.
 *       2. `convergeTrackerArtifacts` stamps Setup as it writes it, and compares the STAMPED text
 *          with the installed file, so a steady-state run reports `unchanged`.
 *       3. `convergeVariantAxes` (init, `devflow compliance`, `devflow tdd` and `devflow design`) carries the
 *          installed stamp onto the variant it writes (`carryStampedTools`), the way it carries
 *          `model:` and `effort:`, so a variant switch keeps the list and a repeat run is byte-equal.
 *       4. `devflow tracker --servers` re-stamps the installed copies at once ({@link restampTrackerAgents}).
 *     `reapplyAgentMapping` and `revertExternalAgents` (`devflow agents`, the proxy, an uninstall's
 *     revert) go through `rewriteAgentFrontmatter`, which manages `model:` and `effort:` only, so
 *     they preserve the line. An agent has no shadow override: only skills and rules do.
 *   - The agent sources stay vendor-neutral. No stamped name appears under src/.
 *   - A name no connected server answers to is inert. The agent then finds no tool for the capability
 *     it needs and reports `TRACEABILITY: DEGRADED (no tracker tool for {capability})`, so a wrong
 *     or missing name is visible and the remedy is `devflow tracker --servers`.
 *
 * Never throws: every failure is a warning, because the install must not die on a stamp.
 */
import * as path from 'path';

import { stampAgentTools } from '../../core/agent-frontmatter.js';
import { MAX_AGENT_FILE_BYTES } from '../../core/agent-models.js';
import { mdFileName } from '../../core/orphan-sweep.js';
import { readFileBytes } from '../../core/read-file-bytes.js';
import { TRACK_AGENT_NAME, trackerServerTools } from '../../core/tracker.js';
import { newLinkReport, refuseUnrealFolder, warnLinkReport, writeFileReplacingLink, type LinkReport } from './linked-folder.js';
import { SETUP_AGENT_NAME } from './tracker-install.js';

/** The registry name of the Git agent. */
const GIT_AGENT_NAME = 'git';

/** The installed agents that carry the stamp. */
export const TRACKER_STAMPED_AGENTS: readonly string[] = [SETUP_AGENT_NAME, TRACK_AGENT_NAME];

/** What a re-stamp did to each stamped agent. */
export interface RestampTrackerAgentsResult {
  /** Agents whose installed file was rewritten. */
  readonly rewritten: readonly string[];
  /** Agents whose installed file already held this list. */
  readonly unchanged: readonly string[];
  /** Agents with no installed copy; left absent. */
  readonly absent: readonly string[];
  /** Agents the stamp could not be applied to or written. */
  readonly failed: readonly string[];
  /** Installed agent files that were a link and now are a real file. What they pointed to was left as it was. */
  readonly replacedLinks: readonly string[];
  /** `agents/devflow`, if it is a link or not a folder: nothing was written there, and both agents are in `failed`. */
  readonly refusedFolders: readonly string[];
}

export interface RestampTrackerAgentsOptions {
  /** Absolute Claude config directory (e.g. ~/.claude). */
  readonly claudeDir: string;
  /** The servers to stamp, already validated. */
  readonly servers: readonly string[];
  readonly warn: (message: string) => void;
}

/** True when `agentName` is an agent that carries the stamp. */
export function isTrackerStampedAgent(agentName: string): boolean {
  return TRACKER_STAMPED_AGENTS.includes(agentName);
}

/**
 * Stamp the installed Track and Setup agents with `servers` and remove the old Git stamp.
 *
 * Rewrites only an installed copy (an absent one stays absent), compares against the bytes on
 * disk at the moment of writing, and writes atomically only when they differ, so a run that
 * changes nothing writes nothing. An `agents/devflow` that is a link, or not a folder, is refused:
 * nothing is written there, both agents are `failed`, and the folder is named in `refusedFolders` and
 * in a warning. An agent file that is a link is replaced by a real file, and named in `replacedLinks`
 * and in a warning. Never throws.
 */
export async function restampTrackerAgents(opts: RestampTrackerAgentsOptions): Promise<RestampTrackerAgentsResult> {
  const { claudeDir, servers, warn } = opts;
  const rewritten: string[] = [];
  const unchanged: string[] = [];
  const absent: string[] = [];
  const failed: string[] = [];
  const links = newLinkReport();
  const finish = (): RestampTrackerAgentsResult => {
    warnLinkReport(links, warn);
    return { rewritten, unchanged, absent, failed, replacedLinks: links.replacedLinks, refusedFolders: links.refusedFolders };
  };

  // Precondition, asserted in production code: a relative claudeDir would resolve the targets
  // against the working directory.
  if (!path.isAbsolute(claudeDir)) {
    warn(`tracker servers: claudeDir is not an absolute path ("${claudeDir}") — the installed agents were not stamped`);
    failed.push(...TRACKER_STAMPED_AGENTS);
    return finish();
  }

  // A link at the folder sends every write below it into another place, so the folder is proven first.
  if (await refuseUnrealFolder(links, path.join(claudeDir, 'agents', 'devflow'))) {
    failed.push(...TRACKER_STAMPED_AGENTS);
    return finish();
  }

  const tools = trackerServerTools(servers);
  for (const agent of TRACKER_STAMPED_AGENTS) {
    const outcome = await rewriteInstalledAgentTools(path.join(claudeDir, 'agents', 'devflow'), agent, tools, links, warn);
    ({ rewritten, unchanged, absent, failed })[outcome].push(agent);
  }
  const git = await stripGitTrackerStamp(path.join(claudeDir, 'agents', 'devflow'), links, warn);
  if (git === 'rewritten') rewritten.push(GIT_AGENT_NAME);
  if (git === 'failed') failed.push(GIT_AGENT_NAME);

  return finish();
}

type StampOutcome = 'rewritten' | 'unchanged' | 'absent' | 'failed';

/** Clean up a prior Git stamp without replacing the prompt or its model and effort. */
export function stripGitTrackerStamp(agentsDir: string, links: LinkReport, warn: (message: string) => void): Promise<StampOutcome> {
  return rewriteInstalledAgentTools(agentsDir, GIT_AGENT_NAME, [], links, warn);
}

async function rewriteInstalledAgentTools(
  agentsDir: string, agent: string, tools: readonly string[], links: LinkReport, warn: (message: string) => void,
): Promise<StampOutcome> {
  const target = path.join(agentsDir, mdFileName(agent));
  const current = await readFileBytes(target, MAX_AGENT_FILE_BYTES);
  if (current === 'absent') return 'absent';
  if (typeof current === 'string') {
    warn(`tracker servers: cannot read ${mdFileName(agent)} (${target}) — ${current}`);
    return 'failed';
  }

  const stamped = stampAgentTools(current.toString('utf8'), tools);
  if (!stamped.ok) {
    warn(`tracker servers: ${mdFileName(agent)} could not update its allowlist (${stamped.error}). Run devflow init to reinstall it.`);
    return 'failed';
  }
  if (!stamped.value.changed) return 'unchanged';
  if (Buffer.byteLength(stamped.value.content) > MAX_AGENT_FILE_BYTES) {
    warn(`tracker servers: the new list would make ${mdFileName(agent)} too large. Run devflow init to reinstall it.`);
    return 'failed';
  }
  try {
    await writeFileReplacingLink(target, stamped.value.content, links);
    return 'rewritten';
  } catch (err) {
    warn(`tracker servers: could not rewrite ${mdFileName(agent)} (${target}) — ${String(err)}`);
    return 'failed';
  }
}
