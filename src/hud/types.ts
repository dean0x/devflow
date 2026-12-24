import type { CurationMoveNotice } from '../core/curation-move-notice.js';
import type { ProviderState } from '../core/provider-state-file.js';
import type { readRelayHold } from '../core/relay-hold-file.js';
import type { LimitPool, LimitProviderId, LimitWindowKind } from '../core/routing-providers.js';

export type { LimitPool, LimitProviderId, LimitWindowKind } from '../core/routing-providers.js';

/**
 * StdinData — the JSON that Claude Code pipes to statusLine commands.
 */
export interface StdinData {
  model?: { display_name?: string; id?: string };
  cwd?: string;
  context_window?: {
    context_window_size?: number;
    /** Null before the first API call of a session. */
    current_usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation_input_tokens?: number;
    } | null;
    used_percentage?: number | null;
  };
  cost?: { total_cost_usd?: number };
  session_id?: string;
  transcript_path?: string;
  rate_limits?: {
    five_hour?: { used_percentage?: number; /** Epoch seconds */ resets_at?: number };
    seven_day?: { used_percentage?: number; /** Epoch seconds */ resets_at?: number };
  };
}

/**
 * Component IDs — all HUD component identifiers. Not all may be enabled by default (see HUD_COMPONENTS in config.ts).
 */
export type ComponentId =
  | 'directory'
  | 'gitBranch'
  | 'gitAheadBehind'
  | 'diffStats'
  | 'model'
  | 'contextUsage'
  | 'versionBadge'
  | 'sessionDuration'
  | 'usageQuota'
  | 'weekForecast'
  | 'codexQuota'
  | 'limitQuota'
  | 'providers'
  | 'todoProgress'
  | 'configCounts'
  | 'curationCounts'
  | 'sessionCost'
  | 'releaseInfo'
  | 'worktreeCount';

/**
 * HUD config persisted to ~/.devflow/hud.json.
 */
export interface HudConfig {
  enabled: boolean;
  detail: boolean;
  forecast: boolean;
}

/**
 * Component render result.
 */
export interface ComponentResult {
  text: string; // ANSI-formatted
  raw: string; // plain text (for width calculation)
}

/**
 * Component function signature.
 */
export type ComponentFn = (ctx: GatherContext) => Promise<ComponentResult | null>;

/**
 * Git status data gathered from the working directory.
 *
 * D-HUD-GIT-UNKNOWN: null means that git gave no answer, so the value is not known. It is
 * never drawn as a clean tree or as a zero. `lastTag` alone is also null with no tag.
 */
export interface GitStatus {
  branch: string | null;
  dirty: boolean | null;
  staged: boolean | null;
  ahead: number | null;
  behind: number | null;
  filesChanged: number | null;
  additions: number | null;
  deletions: number | null;
  lastTag: string | null;
  commitsSinceTag: number | null;
  worktreeCount: number | null;
  /** At least one git call did not answer in time. */
  timedOut: boolean;
}

/**
 * Transcript data parsed from session JSONL.
 */
export interface TranscriptData {
  readonly todos: { readonly completed: number; readonly total: number };
  readonly skills: readonly string[];
}

/** The parts of the line that are gathered on their own, each with its own time limit. */
export type HudPart = 'git' | 'transcript' | 'curation' | 'quota' | 'providers' | 'config' | 'cost';

/**
 * Usage quota data extracted from stdin rate_limits.
 */
export interface UsageData {
  fiveHourPercent: number | null;
  sevenDayPercent: number | null;
  fiveHourResetsAt: number | null;
  sevenDayResetsAt: number | null;
}

/**
 * One Codex rate-limit window. See D-CODEX-WINDOW-BY-MINUTES in `parseUsage` in `tokenmeter.ts`.
 */
export interface CodexWindow {
  /** Window length in minutes. */
  minutes: 300 | 10080;
  /** Used percent in the range 0 to 100. */
  usedPercent: number;
  /** Window reset time in epoch seconds. */
  resetsAt: number;
}

/**
 * Codex quota from the tokenmeter `hud` command. Windows are in ascending order by length.
 */
export interface CodexUsage {
  windows: readonly CodexWindow[];
  /** 'reached' when tokenmeter reports a limit, else null. */
  limitReached: 'reached' | null;
  /** Time of the newest window reading in epoch milliseconds. */
  observedAt: number;
}

/** One normalized pool candidate for a provider limit window. */
export interface ProviderLimitWindow {
  readonly kind: LimitWindowKind;
  readonly pool: LimitPool;
  /** Used percent in the range 0 to 100. */
  readonly usedPercent: number;
  /** Window reset time in epoch seconds. */
  readonly resetsAt: number;
  readonly limited: boolean;
}

export interface ProviderLimit {
  readonly id: LimitProviderId;
  /** Time of the last good reading in epoch milliseconds. */
  readonly observedAt: number;
  readonly windows: readonly ProviderLimitWindow[];
}

/**
 * Aggregated cost across sessions for weekly/monthly tracking.
 */
export interface CostAggregation {
  weeklyCost: number | null;
  monthlyCost: number | null;
}

/**
 * Config counts data for the configCounts component.
 */
export interface ConfigCountsData {
  claudeMdFiles: number;
  rules: number;
  mcpServers: number;
  hooks: number;
}

/**
 * Decisions/pitfalls counts data for the curationCounts component. `move` is set only
 * when the old folder exists. With both counts zero it is the pointer to a session start
 * or `devflow init` (the move has not run), the refused line (the move was tried and
 * refused), or a skip notice (the move was tried and git tracks files in a data folder,
 * or git did not answer). With a count above zero it is a skip notice only, which the
 * component shows after the counts.
 */
export interface CurationCountsData {
  decisions: number;
  pitfalls: number;
  move?: CurationMoveNotice;
}

/**
 * Gather context passed to all component render functions.
 */
export interface GatherContext {
  stdin: StdinData;
  git: GitStatus | null;
  transcript: TranscriptData | null;
  usage: UsageData | null;
  codexUsage: CodexUsage | null;
  providerLimits?: readonly ProviderLimit[];
  providerState?: { readonly snapshot: ProviderState; readonly now: number } | undefined;
  relayHold?: NonNullable<ReturnType<typeof readRelayHold>> | undefined;
  configCounts: ConfigCountsData | null;
  curationCounts: CurationCountsData | null;
  costHistory: CostAggregation | null;
  config: HudConfig & { components: ComponentId[] };
  devflowDir: string;
  sessionStartTime: number | null;
  terminalWidth: number;
  terminalWidthMeasured?: boolean;
  /** Parts that failed or did not answer in time. The line names them. */
  notReady?: readonly HudPart[];
}
