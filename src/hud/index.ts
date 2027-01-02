import * as fs from 'node:fs';
import * as path from 'node:path';
import { homedir } from 'node:os';
import { readStdin } from './stdin.js';
import { loadConfig, resolveComponents } from './config.js';
import { gatherGitStatus } from './git.js';
import { gatherTokenmeterReading } from './tokenmeter.js';
import { gatherPart } from './part-limit.js';
import { readTranscript } from './transcript.js';
import { persistSessionCost, aggregateCosts } from './cost-history.js';
import { gatherConfigCounts } from './components/config-counts.js';
import { gatherLedgerCurationCounts } from './components/curation-counts.js';
import { REFRESH_VERSION_ARG, refreshLatestVersion } from './components/version-badge.js';
import { render } from './render.js';
import type { GatherContext, HudPart, StdinData, UsageData } from './types.js';
import { readProviderState } from '../core/provider-state-file.js';
import { isProxyEnabled } from '../core/proxy-state.js';
import { readRelayHold } from '../core/relay-hold-file.js';
import { useSystemProgramPath } from '../core/windows-limits.js';

useSystemProgramPath(process.platform, process.env);

/** The limit of a whole draw. Only a session that never closes stdin gets here: each part has its own limit. */
const OVERALL_TIMEOUT = 2000;

/** What the line says when the whole draw failed. A blank line would hide the failure. */
const NOT_READY_LINE = 'Devflow: status line not ready';

/**
 * How long after the line a draw with a late part may live, in ms. The line shows when the
 * process ends, so a stuck part must not hold it. The time covers the cache writes and the
 * time limits that stop the git calls.
 */
const EXIT_GRACE_MS = 300;

interface Draw {
  readonly line: string;
  /** A part failed or is late, so something can still run. */
  readonly partial: boolean;
}

/**
 * Extract usage quota data from stdin rate_limits field.
 * Returns null if rate_limits is absent.
 * Percentages are clamped to 0-100.
 */
function extractUsageFromStdin(stdin: StdinData): UsageData | null {
  if (!stdin.rate_limits) return null;

  const fiveHour = stdin.rate_limits.five_hour;
  const sevenDay = stdin.rate_limits.seven_day;

  const fiveHourPercent =
    typeof fiveHour?.used_percentage === 'number'
      ? Math.max(0, Math.min(100, fiveHour.used_percentage))
      : null;
  const sevenDayPercent =
    typeof sevenDay?.used_percentage === 'number'
      ? Math.max(0, Math.min(100, sevenDay.used_percentage))
      : null;

  const fiveHourResetsAt =
    typeof fiveHour?.resets_at === 'number' ? fiveHour.resets_at : null;
  const sevenDayResetsAt =
    typeof sevenDay?.resets_at === 'number' ? sevenDay.resets_at : null;

  return {
    fiveHourPercent,
    sevenDayPercent,
    fiveHourResetsAt,
    sevenDayResetsAt,
  };
}

async function main(): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), OVERALL_TIMEOUT);
  });

  try {
    const draw = await Promise.race([run(), timeoutPromise]);
    process.stdout.write(draw.line);
    if (draw.partial) exitSoon();
  } catch {
    process.stdout.write(NOT_READY_LINE);
    exitSoon();
  } finally {
    // A live timer would keep node running for the rest of the budget after the
    // line is printed, delaying every status-line render by about 2 s.
    clearTimeout(timer);
  }
}

/** End the process after the grace time, or as soon as nothing runs. */
function exitSoon(): void {
  setTimeout(() => process.exit(0), EXIT_GRACE_MS).unref();
}

/** @D-RELAY-HOLD-DISPLAY Read the hold independently of the provider snapshot. */
async function gatherProviderState(devflowDir: string): Promise<Pick<GatherContext, 'providerState' | 'relayHold'>> {
  if (!(await isProxyEnabled(devflowDir))) return {};
  const now = Date.now();
  const state = readProviderState(devflowDir, now);
  return {
    providerState: state.kind === 'valid' ? { snapshot: state.value, now } : undefined,
    relayHold: readRelayHold(devflowDir, now) ?? undefined,
  };
}

async function run(): Promise<Draw> {
  const stdin = await readStdin();

  // Debug: dump raw stdin to file when DEVFLOW_HUD_DEBUG is set
  if (process.env.DEVFLOW_HUD_DEBUG) {
    fs.writeFileSync(process.env.DEVFLOW_HUD_DEBUG, JSON.stringify(stdin, null, 2));
  }

  const config = loadConfig();
  const resolved = resolveComponents(config);
  const components = new Set(resolved);
  const cwd = stdin.cwd || process.cwd();
  // D-ONE-HOME: always $HOME/.devflow — no environment variable relocates it.
  const home = process.env.HOME || homedir();
  const devflowDir = path.join(home, '.devflow');

  // Determine what data to gather based on enabled components
  const needsGit =
    components.has('gitBranch') ||
    components.has('gitAheadBehind') ||
    components.has('diffStats') ||
    components.has('releaseInfo') ||
    components.has('worktreeCount');
  const needsTranscript =
    components.has('todoProgress') ||
    components.has('configCounts');
  const needsConfigCounts = components.has('configCounts');
  const needsCurationCounts = components.has('curationCounts');
  const needsTokenmeter = components.has('codexQuota') || components.has('limitQuota');
  const needsSessionCost = components.has('sessionCost');
  const needsProviders = components.has('providers');

  // Parallel data gathering — only fetch what's needed, each part with its own limit
  // (D-HUD-PART-LIMIT). The curation counts ride here because resolving the ledger
  // root is one git call.
  const notReady = new Set<HudPart>();
  const transcriptPath = stdin.transcript_path;
  const [git, transcript, curationCountsData, tokenmeter, providerDisplay] = await Promise.all([
    needsGit ? gatherPart('git', () => gatherGitStatus(cwd), null, notReady) : null,
    // The cache writes must not use time from the render budget.
    needsTranscript && transcriptPath
      ? gatherPart('transcript', () => readTranscript(transcriptPath, devflowDir, { waitForCache: false }), null, notReady)
      : null,
    needsCurationCounts ? gatherPart('curation', () => gatherLedgerCurationCounts(cwd), null, notReady) : null,
    needsTokenmeter
      ? gatherPart('quota', () => gatherTokenmeterReading(devflowDir, Date.now(), { waitForCache: false }), null, notReady)
      : null,
    needsProviders ? gatherPart('providers', () => gatherProviderState(devflowDir), {}, notReady) : {},
  ]);
  if (git?.timedOut) notReady.add('git');
  if (tokenmeter?.timedOut) notReady.add('quota');

  // Extract usage quota from stdin rate_limits (replaces OAuth fetch)
  const usage = components.has('usageQuota') ? extractUsageFromStdin(stdin) : null;

  // Session start time from transcript file creation time
  let sessionStartTime: number | null = null;
  if (stdin.transcript_path) {
    try {
      const stat = fs.statSync(stdin.transcript_path);
      sessionStartTime = stat.birthtime.getTime();
    } catch { /* file may not exist yet */ }
  }

  // Config counts (fast, synchronous filesystem reads)
  const configCountsData = needsConfigCounts
    ? await gatherPart('config', () => gatherConfigCounts(cwd), null, notReady)
    : null;

  // Cost tracking: persist current session cost, aggregate for weekly/monthly
  const sessionId = stdin.session_id;
  const costUsd = stdin.cost?.total_cost_usd ?? 0;

  if (needsSessionCost && sessionId && costUsd) {
    persistSessionCost(sessionId, costUsd, cwd);
  }

  const costHistory = needsSessionCost && sessionId
    ? await gatherPart('cost', () => aggregateCosts(sessionId, costUsd), null, notReady)
    : null;

  // The default width does not prove that the relay commands fit.
  const columns = process.stderr.isTTY ? process.stderr.columns : undefined;
  const terminalWidthMeasured = columns !== undefined && columns > 0;
  const terminalWidth = terminalWidthMeasured ? columns : 120;

  const ctx: GatherContext = {
    stdin,
    git,
    transcript,
    usage,
    codexUsage: tokenmeter?.codex ?? null,
    providerLimits: tokenmeter?.limits ?? [],
    ...providerDisplay,
    configCounts: configCountsData,
    curationCounts: curationCountsData,
    costHistory,
    config: { ...config, components: resolved } as GatherContext['config'],
    devflowDir,
    sessionStartTime,
    terminalWidth,
    terminalWidthMeasured,
    notReady: [...notReady],
  };

  return { line: await render(ctx), partial: notReady.size > 0 };
}

if (process.argv[2] === REFRESH_VERSION_ARG) {
  void refreshLatestVersion(path.join(process.env.HOME || homedir(), '.devflow'));
} else {
  void main();
}
