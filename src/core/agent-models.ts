import { classifyRelayVersion, verifyRelayIdentity } from './relay-identity.js';
/**
 * Agent model mapping engine — schema, persistence, and convergence for the
 * per-agent model configuration feature.
 *
 * Pure core-layer module, no Claude Code adapter concerns.
 * All fallible operations return Result, no process.exit().
 *
 * Mapping file: ~/.devflow/agent-models.json
 *   { version: 1, agents: { [name]: { model?, provider?, effort?, fallback?, triggers? } } }
 *   Deviations-only: omit an agent to inherit its shipped default (model AND effort).
 *   Unknown agent names are tolerated and preserved on save (plugin may not be installed).
 *   Invalid effort values are dropped with a warning.
 *
 * Dormancy semantics:
 *   A mapping entry whose model is external (classified via
 *   isDormantExternalModel — the complement of isClaudeModelName) materializes
 *   into frontmatter ONLY when proxyEnabled=true. When the proxy is disabled,
 *   the entry stays saved but the SHIPPED DEFAULT model is applied instead.
 *   Valid rows keep their effort independently of proxy state. A rejected pair supplies neither field.
 *
 * Dependency direction:
 *   core/proxy-state ← core/agent-models ← cli commands
 *   (no cycles)
 */

import { lstatSync, opendirSync, promises as fs } from 'fs';
import { isDeepStrictEqual } from 'node:util';
import { modelCacheDir } from './cache.js';
import { parseStoredFallbacks, parseStoredTriggers, type FallbackTrigger } from './fallback-rules.js';
import { discoverExternalModels, getExternalModelsCached, isCatalogOfRelay, providerOfEntry, providerOfName, type ExternalModelCatalog, type EntryProvider } from './model-discovery.js';
import { ACCESS_WORDS, asksForCursorRoute, checkModelLinePair, isRoutingProviderId, isSavedCursorChoice, namesCursorRoute, parseQualifiedModel, ROUTING_PROVIDERS, type ModelLineEntry, type RoutingProviderId } from './routing-providers.js';
import { decideMode, readProviderView, type FrontmatterGate, type ProviderView } from './provider-fallback.js';
import { readOverride, withBlockOff, type OverrideRead } from './proxy-providers-override.js';
import { inspectRoutingBase, isProxyEnabled, readProxyState, readRoutingBase, readRoutingProviders, resolveProxyBin } from './proxy-state.js';
import { proxyUpdateLockMessage, withProxyUpdateLock, type ProxyUpdateLock } from './proxy-update-lock.js';
import { limitHere } from './windows-limits.js';
import { readOwnFileSync } from './read-own-file.js';
import { readFileBytes } from './read-file-bytes.js';
import * as path from 'path';
import { writeFileAtomicExclusive } from './fs-atomic.js';
import { isDormantExternalModel, isClaudeModelName, CLAUDE_MODEL_ALIASES } from './external-models.js';
import {
  rewriteAgentFrontmatter,
  readFrontmatterModel,
  readFrontmatterProvider,
  readFrontmatterEffort,
  isValidAgentModelName,
  isValidModelName,
  EFFORT_LEVELS,
  isEffortLevel,
  type EffortLevel,
} from './agent-frontmatter.js';
import { agentSourceDirs, type AgentSourceDirs } from './assets.js';
import { getAllAgentNames } from './plugins.js';
import { mdEntryName, mdFileName } from './orphan-sweep.js';
import { isContainedIn } from './paths.js';
import { newLinkReport, refuseUnrealFolder, warnLinkReport, writeFileReplacingLink } from '../targets/claude-code/linked-folder.js';

// ---------------------------------------------------------------------------
// Result type (local; matches codebase per-module pattern)
// ---------------------------------------------------------------------------

export type Result<T, E = string> =
  | { ok: true; value: T }
  | { ok: false; error: E };

function Ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

function Err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

// ---------------------------------------------------------------------------
// Stored effort
// ---------------------------------------------------------------------------

export { EFFORT_LEVELS, isEffortLevel, type EffortLevel };

/**
 * D-SHIPPED-EFFORT: the stored effort value that drops an agent's effort line
 * altogether. A mapping `inherit` yields no `effort:` line and does NOT fall
 * back to the shipped effort, so the agent follows the session's effort. It is
 * a stored value, unlike `default` (which deletes the key so the shipped
 * effort applies again), and it is effort-only: model-side inherit semantics
 * are a separate decision.
 */
export const EFFORT_INHERIT = 'inherit';

/** An effort as stored in agent-models.json: a level, or the `inherit` sentinel. */
export type StoredEffort = EffortLevel | typeof EFFORT_INHERIT;

// ---------------------------------------------------------------------------
// Workers
// ---------------------------------------------------------------------------

/**
 * D-WORKER-AGENTS: background workers whose model and effort are settable in
 * `devflow agents` although they are not agents. A worker runs as its own
 * `claude -p` process outside any session and has no installed agent file, so
 * there is nothing for a reapply to rewrite.
 *
 * Worker entries are stored under `agents.<name>` in agent-models.json, in the
 * same map as agent entries; an absent entry means the default declared here.
 * Because the map is shared, every agent-only path (the reapply walk, the init
 * reapply gate, countExternalMappedAgents, the list and TUI agent sets) goes
 * through agentOnlyMapping, the one definition of the agent-only subset.
 *
 * A worker is not a DEVFLOW_PLUGINS agent: getAllAgentNames() and the roster
 * count are unaffected.
 *
 * Shipped value of `memory`: `claude-sonnet-5-5` at `high` effort. User decision
 * 2026-10-08: memory quality is worth more than the cost saving of Haiku.
 *
 * D-MEMORY-WORKER-LEAN: background-memory-update reads `agents.memory` from
 * `~/.devflow/agent-models.json` at run time, validating `model` and `effort`
 * field by field against the domain below, and passes `--effort` when the CLI
 * version probe puts it at or above the lean-argv floor. A field it cannot use
 * falls back to this row. The hook spells that fallback out for bash
 * (`MEMORY_MODEL_DEFAULT`, `MEMORY_EFFORT_DEFAULT`, the alias and effort lists and
 * the model-name rules), and tests/agent-models-worker.test.ts holds every one
 * equal to this row and to the domain, so the two cannot drift apart.
 */
export const WORKER_AGENTS = {
  memory: { model: 'claude-sonnet-5-5', effort: 'high' },
} as const satisfies Readonly<Record<string, { model: string; effort: EffortLevel }>>;

/** The names of the workers in WORKER_AGENTS. */
export type WorkerName = keyof typeof WORKER_AGENTS;

/**
 * True when `name` is a worker key. Own-property check, so a hostile key such as
 * `constructor` or `__proto__` is never answered from the prototype chain.
 */
export function isWorkerAgent(name: string): name is WorkerName {
  return Object.hasOwn(WORKER_AGENTS, name);
}

/** A full Claude model identifier: the `claude-` prefix and at least one more character. */
const CLAUDE_FULL_ID_RE = /^claude-.+$/;

/**
 * D-WORKER-AGENTS: the worker value domain, owned here once and shared by
 * `validateSetArgs` (the write boundary) and `readAgentMapping` (the read
 * boundary), so a hand-edited file and a CLI argument are held to one rule.
 *
 *  - model:  `default`, a CLAUDE_MODEL_ALIASES alias, or a full identifier
 *            starting `claude-`. Anything else is rejected, `inherit` included
 *            (a worker has no session model to inherit). External models are
 *            rejected too: the worker runs `claude -p` outside a session and
 *            nothing here verifies it routes through the proxy, so allowing
 *            them later is a deliberate change to this function.
 *  - effort: `default` or an EFFORT_LEVELS level. `inherit` is rejected because
 *            a worker has no session effort to inherit.
 *
 * Pure function — no catalog lookup, no I/O.
 */
export function validateWorkerValue(field: 'model' | 'effort', value: string): Result<void, string> {
  if (field === 'effort') {
    if (value === 'default' || isEffortLevel(value)) return Ok(undefined);
    return Err(
      `Invalid effort "${value}" for a worker. Valid: default, ${EFFORT_LEVELS.join(', ')} ` +
      `(a worker has no session effort to inherit)`,
    );
  }

  const inDomain =
    isValidModelName(value) &&
    (value === 'default' ||
      (CLAUDE_MODEL_ALIASES as readonly string[]).includes(value) ||
      CLAUDE_FULL_ID_RE.test(value));
  if (inDomain) return Ok(undefined);
  return Err(
    `Invalid model "${value}" for a worker. Valid: default, ${CLAUDE_MODEL_ALIASES.join(', ')}, ` +
    `or a full claude- identifier (external models are not supported for workers)`,
  );
}

// ---------------------------------------------------------------------------
// Key migration
// ---------------------------------------------------------------------------

/**
 * Maps every retired agent key to the live slug that replaces it:
 *
 *   - The 2.0.0 action-verb rename (coder, reviewer, …) and the 1.x names that rename
 *     retired (scrutinizer, simplifier, bug-analyzer).
 *   - The rename of six agents to the names that state their job (code-fix, code-edit,
 *     scrutinize, simplify, diagnose, learning).
 *   - The rename of the tracker setup agent to Setup.
 *
 * SINGLE HOP: every value is a live slug and no value is itself a key. A 1.x name
 * therefore points straight at its final slug (scrutinizer → harden, never
 * scrutinizer → scrutinize → harden), so one pass of canonicaliseAgentKeys() lands
 * every key. The canonicalise-agent-keys migrations in migrations.ts call it to
 * rewrite ~/.devflow/agent-models.json; readAgentMapping() calls it on every read.
 *
 * PROTOTYPE SAFETY: Object.create(null) prevents prototype-pollution.
 * Every lookup MUST use Object.hasOwn — never key in LEGACY_AGENT_KEYS or
 * direct bracket access. `--set constructor` would otherwise return a function
 * that flows into path.join (the object-literal lookup on argv trap).
 *
 * ORDER: entries are declared oldest first. canonicaliseAgentKeys() reads that order
 * when two keys meet at one slug (scrutinizer and scrutinize both mean harden): the
 * entry declared later is the more recent name and wins.
 *
 * DORMANCY: entries here are stored whether or not the key rename has been
 * applied to the file yet. canonicaliseAgentKeys() is idempotent, so
 * double-execution from concurrent sessions is a harmless no-op — the second
 * run finds the file already migrated and makes zero writes.
 */
export const LEGACY_AGENT_KEYS: Readonly<Record<string, string>> = Object.assign(
  Object.create(null) as Record<string, string>,
  {
    // 1.x names (noun form), retargeted to the live slug of their final rename.
    'scrutinizer':  'harden',
    'simplifier':   'polish',
    'bug-analyzer': 'debug',

    // 2.0.0 action-verb rename (old slug → new slug).
    'coder':        'code',
    'designer':     'design',
    'evaluator':    'evaluate',
    'researcher':   'research',
    'reviewer':     'review',
    'skimmer':      'skim',
    'synthesizer':  'synthesize',
    'tester':       'test',
    'triager':      'triage',
    'validator':    'validate',

    // Rename of six agents to the names that state their job.
    'code-fix':     'fix',
    'code-edit':    'refactor',
    'scrutinize':   'harden',
    'simplify':     'polish',
    'diagnose':     'debug',
    'learning':     'curate',

    // Rename of the tracker setup agent.
    'tracker':      'setup',
  },
);

/**
 * Canonicalise agent keys in a raw agents map by applying LEGACY_AGENT_KEYS.
 *
 * For each old key found in the map:
 *   - If the new (canonical) key is NOT already present: rename old → new.
 *   - If the new key IS already present (collision): new wins, old dropped, one warning.
 *
 * Collision detection is against the ORIGINAL map so results are order-independent.
 *
 * Two legacy keys that name one agent (scrutinizer and scrutinize both mean harden) meet
 * at one slug. The key declared later in LEGACY_AGENT_KEYS, the more recent name, wins;
 * the other is dropped. The pick reads the declaration order, never the file order.
 *
 * The function is pure and idempotent: calling it twice on the same input
 * produces the same result as calling it once (idempotent under concurrent execution).
 *
 * __proto__ is skipped on both read and write sides — setting it would mutate
 * the prototype instead of creating a property, violating byte-identity.
 *
 * @param rawAgents - The `agents` field from the raw JSON file (any value types).
 * @param onWarning - Optional callback for collision warnings.
 * @returns { agents, didMutate, renamed, dropped, guardDropped } — caller persists iff didMutate is true.
 *   renamed: legacy keys successfully renamed to their canonical form.
 *   dropped: legacy keys dropped due to canonical-key collision (new value wins).
 *   guardDropped: legacy keys dropped due to prototype-pollution guard (distinct from collision).
 */
export function canonicaliseAgentKeys<T>(
  rawAgents: Record<string, T>,
  onWarning?: (msg: string) => void,
): { agents: Record<string, T>; didMutate: boolean; renamed: string[]; dropped: string[]; guardDropped: string[] } {
  const warn = onWarning ?? (() => undefined);
  const renamed: string[] = [];
  const dropped: string[] = [];
  const guardDropped: string[] = [];

  // Fast path: no legacy keys defined — skip without reading input.
  if (Object.keys(LEGACY_AGENT_KEYS).length === 0) {
    return { agents: rawAgents, didMutate: false, renamed, dropped, guardDropped };
  }

  // Snapshot the original keys for collision detection (order-independent result).
  const originalKeys = new Set(Object.keys(rawAgents));

  // When several legacy keys in the file name one agent, the one declared latest in
  // LEGACY_AGENT_KEYS is the one that is renamed; the others are dropped below.
  const declared = Object.keys(LEGACY_AGENT_KEYS);
  const winnerByTarget = new Map<string, string>();
  for (const oldKey of originalKeys) {
    if (oldKey === '__proto__' || !Object.hasOwn(LEGACY_AGENT_KEYS, oldKey)) continue;
    const target = LEGACY_AGENT_KEYS[oldKey] as string;
    const held = winnerByTarget.get(target);
    if (held === undefined || declared.indexOf(oldKey) > declared.indexOf(held)) {
      winnerByTarget.set(target, oldKey);
    }
  }

  const result: Record<string, T> = { ...rawAgents };
  let didMutate = false;

  for (const oldKey of originalKeys) {
    // Skip the __proto__ old-key: iteration is safe but we must never rename or
    // assign it — even reading result['__proto__'] would touch the prototype chain.
    // If LEGACY_AGENT_KEYS declares it, treat as a guard-drop (removes the own
    // property that spread may have copied, and records the truthful outcome).
    if (oldKey === '__proto__') {
      if (Object.hasOwn(LEGACY_AGENT_KEYS, '__proto__')) {
        // Reflect.deleteProperty safely removes the own '__proto__' property
        // (created by spread's [[DefineOwnProperty]]) without touching the prototype chain.
        Reflect.deleteProperty(result, '__proto__');
        guardDropped.push('__proto__');
        didMutate = true;
      }
      continue;
    }
    if (!Object.hasOwn(LEGACY_AGENT_KEYS, oldKey)) continue;

    const newKey = LEGACY_AGENT_KEYS[oldKey] as string;
    // Guard new key: creating an own property named __proto__ would silently
    // set the prototype chain instead. Drop and remove the old key without creating target.
    // This is a pollution-guard drop, not a collision drop — report under guardDropped.
    if (newKey === '__proto__') {
      guardDropped.push(oldKey);
      delete result[oldKey];
      didMutate = true;
      continue;
    }

    if (originalKeys.has(newKey) || winnerByTarget.get(newKey) !== oldKey) {
      // Collision: new (canonical) key already present, or a more recent legacy key
      // names the same agent → that value wins, old dropped.
      // Warning is surfaced by the caller's structured dropped-block (e.g. migrations.ts)
      // to avoid printing the same collision twice in two different vocabularies (F8).
      dropped.push(oldKey);
    } else {
      result[newKey] = result[oldKey];
      renamed.push(oldKey);
    }
    // Remove the legacy key regardless of collision outcome.
    delete result[oldKey];
    didMutate = true;
  }

  return { agents: result, didMutate, renamed, dropped, guardDropped };
}

// ---------------------------------------------------------------------------
// parseAgentMappingEnvelope — raw envelope reader for migrations
// ---------------------------------------------------------------------------

export const MAX_AGENT_FILE_BYTES = 1024 * 1024;
const MAX_MAPPING_BYTES = 256 * 1024;
const MAX_MAPPING_ROWS = 1024;
const MAX_INSTALLED_AGENT_ENTRIES = 1024;

/** A limit that the mapping file itself breaks. Only a change to the file clears it. */
export type MappingLimit = 'too-many-rows' | 'too-large';

export function isMappingLimit(kind: string): kind is MappingLimit {
  return kind === 'too-many-rows' || kind === 'too-large';
}

/** Why the envelope could not be read: a limit, a read error, or content that is not a mapping. */
export type EnvelopeWarnCause = MappingLimit | 'unreadable' | 'invalid';

export type ParseEnvelopeResult =
  | { kind: 'skip' }
  | { kind: 'warn'; message: string; cause: EnvelopeWarnCause }
  | { kind: 'ok'; envelope: Record<string, unknown>; rawAgents: Record<string, unknown> };

/** After a failed read: an oversized file stays oversized, but a read error can pass. */
async function isOverByteLimit(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile() && stat.size > MAX_MAPPING_BYTES;
  } catch {
    return false;
  }
}

/**
 * Read and validate the agent-models.json envelope for migration purposes.
 *
 * Returns a discriminated result:
 *   skip — file absent, empty, or agents field absent; caller is a no-op.
 *   warn — IO error, JSON parse failure, or structural violation; caller
 *           pushes the message to its warnings array (no migration prefix here).
 *           `cause` names the failure so a caller can tell a limit from a read error.
 *   ok   — envelope and rawAgents are validated and ready for canonicalisation.
 *
 * Does NOT apply canonicaliseAgentKeys — that is the migration's responsibility.
 * Raw read (not readAgentMapping) intentionally avoids dropping unknown fields
 * on a round-trip (parseRawEnvelope discipline: read raw, validate defensively).
 *
 * Pure I/O; does not mutate the file.
 */
export async function parseAgentMappingEnvelope(filePath: string): Promise<ParseEnvelopeResult> {
  const bytes = await readFileBytes(filePath, MAX_MAPPING_BYTES);
  if (bytes === 'absent') return { kind: 'skip' };
  if (typeof bytes === 'string') {
    return await isOverByteLimit(filePath)
      ? { kind: 'warn', cause: 'too-large', message: `${filePath} is too large — skipping` }
      : { kind: 'warn', cause: 'unreadable', message: `cannot read ${filePath}: ${bytes}` };
  }
  const raw = bytes.toString('utf8');

  // Strip BOM (U+FEFF) — some Windows editors prepend it to JSON files.
  const content = raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw;
  if (content.trim() === '') return { kind: 'skip' };

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return { kind: 'warn', cause: 'invalid', message: `${filePath} contains invalid JSON — skipping` };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { kind: 'warn', cause: 'invalid', message: `${filePath} is not a JSON object — skipping` };
  }
  const envelope = parsed as Record<string, unknown>;

  const rawAgents = envelope['agents'];
  if (rawAgents === undefined || rawAgents === null) {
    return { kind: 'skip' }; // no agents field → nothing to migrate
  }
  if (typeof rawAgents !== 'object' || Array.isArray(rawAgents)) {
    return { kind: 'warn', cause: 'invalid', message: `${filePath} has non-object agents field — skipping` };
  }

  if (Object.keys(rawAgents).length > MAX_MAPPING_ROWS) {
    return { kind: 'warn', cause: 'too-many-rows', message: `${filePath} has too many agent rows — skipping` };
  }
  return { kind: 'ok', envelope, rawAgents: rawAgents as Record<string, unknown> };
}

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

/** D-FALLBACK-SCHEMA: Version 1 keeps the Claude primary in model. A named source is never stored here. */
export interface AgentMapping extends ModelLineEntry {
  model?: string;
  provider?: unknown;
  effort?: StoredEffort;
  fallback?: readonly string[];
  triggers?: readonly FallbackTrigger[];
}

/** The agent-models.json file schema. */
export interface AgentMappingFile {
  version: 1;
  agents: Record<string, AgentMapping>;
}

/**
 * D-WORKER-AGENTS: the agent-only subset of the mapping — every entry whose key
 * is not a worker. Unknown names stay: the file preserves entries for agents
 * whose plugin is not installed.
 *
 * This is the one definition of "the agents in the mapping". The reapply walk,
 * the init reapply gate, countExternalMappedAgents and the TUI's orphan rows all
 * call it, so a worker entry can never be mistaken for an agent with no
 * installed file.
 *
 * Pure function — returns a new record, never mutates the mapping.
 */
export function agentOnlyMapping(mapping: AgentMappingFile): Record<string, AgentMapping> {
  const agents: Record<string, AgentMapping> = Object.create(null);
  for (const [name, entry] of Object.entries(mapping.agents)) {
    if (!isWorkerAgent(name)) agents[name] = entry;
  }
  return agents;
}

/**
 * True when the mapping holds at least one agent entry. The `devflow init`
 * reapply gate: an agents.memory-only mapping keeps it closed, because there is
 * no agent file for a reapply to converge.
 */
export function hasAgentMappingEntries(mapping: AgentMappingFile): boolean {
  return Object.keys(agentOnlyMapping(mapping)).length > 0;
}

// ---------------------------------------------------------------------------
// readAgentMapping
// ---------------------------------------------------------------------------

/** D-WORKER-AGENTS: Reject the whole worker row for a provider or a qualified input, even a malformed one. */
function hasWorkerRoute(entry: { model?: unknown; provider?: unknown }): boolean {
  if (entry.provider !== undefined) return true;
  if (typeof entry.model !== 'string') return false;
  const qualified = parseQualifiedModel(entry.model);
  return qualified.ok || qualified.error.kind !== 'unqualified';
}

// Keep the original value of untouched rows, including fields the runtime does not use.
const rawMappingRows = new WeakMap<AgentMapping, { readonly value: unknown }>();
const unknownCatalog = { known: false } as const;
export { providerOfEntry };

/** Optional callback for warning events during mapping parse. */
export interface ReadAgentMappingOptions {
  onWarning?: (message: string) => void;
}

/** D-FALLBACK-SCHEMA: Read fallback fields without the model catalogs. A worker has no agent file. */
function parseFallbackFields(raw: Record<string, unknown>, name: string, warn: (message: string) => void): AgentMapping {
  if (raw.fallback === undefined && raw.triggers === undefined) return {};
  if (isWorkerAgent(name)) {
    warn(`agent-models: dropped fallback and triggers for worker "${name}".`);
    return {};
  }
  const fields: AgentMapping = {};
  if (raw.fallback !== undefined) {
    const fallback = parseStoredFallbacks(raw.fallback);
    if (fallback.ok) fields.fallback = fallback.value;
    else warn(`agent-models: dropped fallback for agent "${name}". ${fallback.error}`);
  }
  if (raw.triggers !== undefined) {
    const triggers = parseStoredTriggers(raw.triggers);
    if (fields.fallback === undefined) warn(`agent-models: dropped triggers for agent "${name}". Set a fallback first.`);
    else if (triggers.ok) fields.triggers = triggers.value;
    else warn(`agent-models: dropped triggers for agent "${name}". ${triggers.error}`);
  }
  return fields;
}

/**
 * Read and tolerantly parse ~/.devflow/agent-models.json.
 * Returns an empty mapping when the file is missing.
 * Drops invalid effort and fallback fields with a warning. Keeps unknown agent names.
 */
export async function readAgentMapping(
  devflowDir: string,
  opts?: ReadAgentMappingOptions,
): Promise<Result<AgentMappingFile, string>> {
  const filePath = path.join(devflowDir, 'agent-models.json');
  const warn = opts?.onWarning ?? (() => undefined);

  // parseAgentMappingEnvelope handles I/O, BOM-strip, JSON parse, and shape
  // validation — shared with the migration path so BOM tolerance is consistent.
  const envelope = await parseAgentMappingEnvelope(filePath);
  if (envelope.kind === 'skip') return Ok({ version: 1, agents: {} });
  if (envelope.kind === 'warn') {
    // A non-object agents field (e.g. agents:[]) is treated as empty mapping — graceful
    // degradation matches the prior inline logic and avoids Err for a recoverable state.
    // All other warn cases (IO error, bad JSON, root non-object) are hard errors.
    if (envelope.message.includes('non-object agents field')) {
      return Ok({ version: 1, agents: {} });
    }
    return Err(envelope.message);
  }

  // ok arm: iterate rawAgents and validate per-entry fields.
  const agents: Record<string, AgentMapping> = Object.create(null);
  for (const [name, entry] of Object.entries(envelope.rawAgents)) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      const rejected = {};
      rawMappingRows.set(rejected, { value: entry });
      agents[name] = rejected;
      continue;
    }
    const raw = entry as Record<string, unknown>;
    // D-WORKER-AGENTS: a worker key is held to the worker value domain on read,
    // by the same function the CLI write boundary uses.
    const worker = isWorkerAgent(name);
    if (worker && hasWorkerRoute(raw)) {
      warn(`agent-models: invalid model or provider for worker ${JSON.stringify(name)}. Use the shipped defaults.`);
      const rejected = {};
      rawMappingRows.set(rejected, { value: raw });
      agents[name] = rejected;
      continue;
    }
    const mapping = parseFallbackFields(raw, name, warn);
    if (Object.hasOwn(raw, 'provider')) mapping.provider = raw.provider;

    if (typeof raw.model === 'string') {
      // Match the frontmatter grammar for agents. Keep workers on bare names.
      const validateModelName = worker ? isValidModelName : isValidAgentModelName;
      if (!validateModelName(raw.model)) {
        if (mapping.provider === undefined) warn(`agent-models: invalid-model name for agent "${name}" — dropping entry`);
      } else {
        const workerCheck = worker ? validateWorkerValue('model', raw.model) : undefined;
        if (workerCheck !== undefined && !workerCheck.ok) {
          warn(`agent-models: dropping out-of-domain model "${raw.model}" for worker "${name}" — ${workerCheck.error}`);
        } else {
          mapping.model = raw.model;
        }
      }
    }

    if (typeof raw.effort === 'string') {
      // `inherit` is a stored agent value; a worker has no session effort to
      // inherit, so for a worker it is out of domain like any other non-level.
      if (isEffortLevel(raw.effort)) {
        mapping.effort = raw.effort;
      } else if (raw.effort === EFFORT_INHERIT && !worker) {
        mapping.effort = raw.effort;
      } else if (worker) {
        warn(`agent-models: dropping out-of-domain effort "${raw.effort}" for worker "${name}"`);
      } else {
        warn(`agent-models: dropping invalid effort "${raw.effort}" for agent "${name}"`);
      }
    }

    rawMappingRows.set(mapping, { value: raw });
    agents[name] = mapping;
  }

  // Apply key migration: old keys (e.g. 'coder', 'reviewer') are transparently renamed
  // on every read, covering all four call sites (agents.ts --set, proxy.ts, init.ts × 2).
  // Generic T=AgentMapping is inferred — no compensating cast needed.
  const { agents: migratedAgents } = canonicaliseAgentKeys(agents, warn);

  return Ok({ version: 1, agents: migratedAgents });
}

// ---------------------------------------------------------------------------
// readInstalledAgentNames

/** D-FALLBACK-REFRESH: Uncertain reads forbid reuse of retired slots. */
export function readInstalledFallbackSources(installDir: string, sources: ReadonlySet<string>,
  onUncertain?: (entry?: string) => void, onFound?: (agent: string, source: string) => void,
): ReadonlySet<string> {
  const protect = (entry?: string) => {
    onUncertain?.(entry);
    return sources;
  };
  try {
    const folder = lstatSync(installDir, { throwIfNoEntry: false });
    if (folder === undefined) return new Set();
    if (!folder.isDirectory()) return protect();
    const directory = opendirSync(installDir);
    const found = new Set<string>();
    let uncertain = false;
    try {
      for (let index = 0; index < MAX_INSTALLED_AGENT_ENTRIES; index++) {
        const entry = directory.readSync();
        if (entry === null) return uncertain ? sources : found;
        if (!entry.name.endsWith('.md')) continue;
        const file = readOwnFileSync(path.join(installDir, entry.name), { maxBytes: MAX_AGENT_FILE_BYTES, mode: 'any' });
        const content = file.kind === 'ok' ? file.bytes.toString('utf8') : undefined;
        const model = content === undefined ? undefined : readFrontmatterModel(content);
        // Protect all slots on an uncertain read. Still collect the other installed uses.
        if (!model?.ok || !isValidAgentModelName(model.value)) {
          if (onFound === undefined) return protect(entry.name);
          uncertain = true;
          continue;
        }
        if (sources.has(model.value)) {
          found.add(model.value);
          if (content !== undefined) {
            const provider = readFrontmatterProvider(content);
            if (provider.ok && provider.value === undefined) onFound?.(entry.name.slice(0, -3), model.value);
          }
        }
      }
    } finally {
      directory.closeSync();
    }
  } catch {
    return protect();
  }
  return protect();
}
/** Keep slot protection and proof of each installed use separate. */
export function readInstalledFallbackUses(installDir: string, sources: ReadonlySet<string>) {
  const installedAgentSources = new Map<string, string>();
  const installedSources = sources.size === 0 ? sources : readInstalledFallbackSources(installDir, sources, undefined,
    (agent, source) => installedAgentSources.set(agent, source));
  return { installedSources, installedAgentSources };
}
// ---------------------------------------------------------------------------

/**
 * Return the set of agent names currently installed in `installDir`.
 *
 * Uses a single fs.readdir call — O(dir) not O(agents) — replacing the
 * previous per-name fs.access loop (T8 assertion: exactly ONE readdir,
 * ZERO fs.access calls).
 *
 * A missing directory returns an empty set rather than throwing (ENOENT is
 * not an error — the install dir may not exist on a fresh machine before
 * `devflow init` runs). Any other OS error also returns an empty set
 * (degrade-not-throw) — a transient or misconfigured path must
 * not prevent the TUI or --list from starting.
 *
 * @param installDir - Path to ~/.claude/agents/devflow (or equivalent).
 */
export async function readInstalledAgentNames(
  installDir: string,
): Promise<ReadonlySet<string>> {
  try {
    const entries = await fs.readdir(installDir);
    return new Set(
      entries
        .map(mdEntryName)
        .filter((n): n is string => n !== null),
    );
  } catch {
    return new Set<string>();
  }
}

// ---------------------------------------------------------------------------
// saveAgentMapping
// ---------------------------------------------------------------------------

/**
 * Atomically write the agent mapping to ~/.devflow/agent-models.json.
 * Creates the directory if needed.
 */
export async function saveAgentMapping(
  devflowDir: string,
  mapping: AgentMappingFile,
  handle?: ProxyUpdateLock,
): Promise<Result<void, string>> {
  try {
    const rows = Object.entries(mapping.agents);
    if (rows.length > MAX_MAPPING_ROWS) return Err('Too many agent mapping rows.');
    const rejected = rows.filter(([name, entry]) => !rawMappingRows.has(entry) &&
      (isWorkerAgent(name) ? hasWorkerRoute(entry)
        : entry.provider !== undefined && checkModelLinePair(entry).kind === 'mismatch'));
    if (rejected.length !== 0) {
      const prior = await parseAgentMappingEnvelope(path.join(devflowDir, 'agent-models.json'));
      if (prior.kind !== 'ok' || rejected.some(([name, entry]) => {
        const raw = Object.hasOwn(prior.rawAgents, name) ? prior.rawAgents[name] : undefined;
        return raw === null || typeof raw !== 'object' || !('provider' in raw) ||
          !isDeepStrictEqual('model' in raw ? raw.model : undefined, entry.model) || !isDeepStrictEqual(raw.provider, entry.provider);
      })) return Err('Cannot save a new model and provider mismatch.');
    }
    const agents = Object.fromEntries(rows.map(([name, entry]) => {
      const saved = rawMappingRows.get(entry);
      return [name, saved === undefined ? entry : saved.value];
    }));
    const saved = await saveAgentMappingEnvelope(devflowDir, { ...mapping, agents }, handle);
    return saved.ok ? saved : Err(saved.error.message);
  } catch (err: unknown) {
    return Err(`Failed to write agent-models.json: ${(err as Error).message}`);
  }
}

/** A failed envelope save. A limit stays; a lost lock or a failed write can pass on a later try. */
export type SaveEnvelopeError = { readonly kind: MappingLimit | 'lock-lost' | 'write-failed'; readonly message: string };

/** Write a parsed envelope without changing existing rows. Migrations validate the rows they add. */
export async function saveAgentMappingEnvelope(
  devflowDir: string,
  mapping: { readonly agents: Readonly<Record<string, unknown>> },
  handle?: ProxyUpdateLock,
): Promise<Result<void, SaveEnvelopeError>> {
  const filePath = path.join(devflowDir, 'agent-models.json');
  const lockLost: SaveEnvelopeError = { kind: 'lock-lost', message: 'Devflow no longer holds the update lock.' };
  try {
    if (Object.keys(mapping.agents).length > MAX_MAPPING_ROWS) {
      return Err({ kind: 'too-many-rows', message: 'Too many agent mapping rows.' });
    }
    const text = JSON.stringify(mapping, null, 2) + '\n';
    if (Buffer.byteLength(text) > MAX_MAPPING_BYTES) return Err({ kind: 'too-large', message: 'The agent mapping is too large.' });
    if (handle === undefined) {
      await fs.mkdir(devflowDir, { recursive: true, mode: 0o700 });
      await writeFileAtomicExclusive(filePath, text);
    } else {
      if (handle.devflowDir !== path.resolve(devflowDir) || !handle.stillHeld()) return Err(lockLost);
      if (!await writeFileAtomicExclusive(filePath, text, undefined, handle.stillHeld)) return Err(lockLost);
    }
    return Ok(undefined);
  } catch (err: unknown) {
    return Err({ kind: 'write-failed', message: `Failed to write agent-models.json: ${(err as Error).message}` });
  }
}

// ---------------------------------------------------------------------------
// resolveEffective
// ---------------------------------------------------------------------------

export interface EffectiveConfig {
  /** The model to write to frontmatter. Undefined when no default is available. */
  model: string | undefined;
  provider?: RoutingProviderId;
  /** The effort to write (or undefined to remove). */
  effort: EffortLevel | undefined;
}

/**
 * Compute the effective model/effort for an agent, applying dormancy semantics.
 *
 * Dormancy rule (plan D5):
 *   If the mapping entry's model is an external GPT model (classified via
 *   isDormantExternalModel) AND proxyEnabled is false → the entry is DORMANT.
 *   The shipped default model is used instead. The entry remains saved.
 *
 * D-SHIPPED-EFFORT — effort rule, in order:
 *   1. a mapping effort level wins;
 *   2. a mapping `inherit` yields no effort line and does NOT fall back to the
 *      shipped effort;
 *   3. an absent mapping effort falls back to the shipped effort, which is
 *      undefined when the agent ships none.
 *   This rule applies to valid rows, even when the external model is dormant.
 *   A mismatch or an unproven pair supplies no override.
 *
 * Pure function — no I/O.
 *
 * @param agentName - The agent's short name (e.g., 'code').
 * @param mapping - The full mapping file.
 * @param shippedDefaults - Map of agent name → shipped model and effort.
 * @param proxyEnabled - Whether the Devflow proxy is currently active.
 * @param namedSource - Source confirmed by the locked refresh.
 */
export function resolveEffective(
  agentName: string,
  mapping: AgentMappingFile,
  shippedDefaults: Readonly<Record<string, ShippedAgentDefault>>,
  proxyEnabled: boolean,
  namedSource?: string,
  catalog: ExternalModelCatalog = unknownCatalog,
  relayVersion?: string | null,
): EffectiveConfig {
  const entry = mapping.agents[agentName] ?? {};
  const shipped = shippedDefaults[agentName];
  const pair = providerOfEntry(catalog, entry, relayVersion);
  // D-MODEL-PROVIDER-PAIR: A rejected row supplies neither a model nor an effort on revert.
  if (pair.kind === 'mismatch' || pair.kind === 'unproven') return { model: shipped?.model, effort: shipped?.effort };
  const effort = entry.effort === EFFORT_INHERIT ? undefined : (entry.effort ?? shipped?.effort);
  if (proxyEnabled && namedSource !== undefined && pair.kind === 'claude') return { model: namedSource, effort };
  if (entry.model === 'default' || isDormantExternalModel(entry.model, proxyEnabled)) {
    return { model: shipped?.model, effort };
  }
  // Legacy rows keep their single-line form until the user selects a new pair.
  const provider = pair.kind === 'agreed' && entry.provider !== undefined ? pair.provider : undefined;
  return { model: entry.model ?? shipped?.model, effort, ...(provider === undefined ? {} : { provider }) };
}

// ---------------------------------------------------------------------------
// loadShippedAgentDefaults
// ---------------------------------------------------------------------------

/**
 * D-SHIPPED-EFFORT: what devflow ships for one agent — its model, and its effort
 * when the agent's frontmatter carries an `effort:` line. The two always come
 * from the same file.
 */
export interface ShippedAgentDefault {
  readonly model: string;
  /** Present only when the shipped frontmatter declares a valid effort level. */
  readonly effort?: EffortLevel;
}

/** One agent file's shipped values as written; effort is '' when the file ships none. */
interface RawShippedDefault {
  readonly model: string;
  readonly effort: string;
}

/**
 * Parse the shipped model and effort out of every {name}.md in one directory.
 *
 * A missing or unreadable directory yields an empty map — dist/agents/ does not
 * exist until a generator host does, and a source tree that produced no agents
 * is caught by the registry-completeness guard rather than by a throw here.
 * Unknown or malformed files are skipped individually. The effort is returned as
 * written: only the directory that wins the merge has its effort validated, so a
 * typo in a losing file is never reported.
 */
async function readDirDefaults(dir: string): Promise<Record<string, RawShippedDefault>> {
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return {};
  }

  const pairs = await Promise.all(
    entries.map(async (file): Promise<readonly [string, RawShippedDefault] | null> => {
      const agentName = mdEntryName(file);
      if (agentName === null) return null;
      try {
        /** Bound the read before the parser checks untrusted `provider:` lines. */
        const bytes = await readFileBytes(path.join(dir, file), MAX_AGENT_FILE_BYTES);
        if (typeof bytes === 'string') return null;
        const content = bytes.toString('utf8');
        const model = readFrontmatterModel(content);
        const effort = readFrontmatterEffort(content);
        const provider = readFrontmatterProvider(content);
        if (model.ok && isValidModelName(model.value) && isClaudeModelName(model.value) &&
            effort.ok && provider.ok && provider.value === undefined) {
          return [agentName, { model: model.value, effort: effort.value }] as const;
        }
      } catch {
        // Silently skip unreadable files
      }
      return null;
    })
  );

  const defaults: Record<string, RawShippedDefault> = {};
  for (const pair of pairs) {
    if (pair !== null) {
      defaults[pair[0]] = pair[1];
    }
  }
  return defaults;
}

export interface LoadShippedAgentDefaultsOptions {
  /**
   * Called once when registry-declared agents resolve to no shipped default, and
   * once per agent whose shipped `effort:` is not an EFFORT_LEVELS member.
   */
  onWarning?: (message: string) => void;
}

/**
 * Load the shipped default model and effort of every agent from the agent files.
 *
 * D-SHIPPED-EFFORT: this is the only production reader of shipped model and
 * effort values. An agent's effort is part of its shipped default, so a reapply
 * that did not see it would strip it (the mapping has no entry to say
 * otherwise).
 *
 * Directories are MOST-PREFERRED FIRST — the convention owned by
 * agentSourceDirs() — and the first directory to supply a name wins, so once an
 * agent is generated into dist/agents/ its frontmatter is the shipped default.
 * First-hit-wins applies to the whole record: an agent's effort is never read
 * from a different file than its model.
 *
 * A shipped `effort:` outside EFFORT_LEVELS (`inherit` included — it is a
 * mapping value, not a shipped one) is dropped with a warning naming the agent;
 * its model survives.
 *
 * A registry agent that no directory supplies is reported through `onWarning`
 * as ONE aggregate message naming every missing agent and the build step. The
 * installer throws on the same invariant; this is a read path whose callers must
 * keep rendering (`devflow agents --list`), so it warns instead. Staying silent
 * is what makes the gap dangerous: resolveEffective returns an undefined model,
 * reapplyAgentMapping buckets the agent 'unchanged', and disabling the proxy
 * leaves an externally-pinned agent unreverted with nothing said.
 *
 * @param dirs - Agent directories, most-preferred first. Injectable so tests can
 *   prove the precedence against a temp tree; all real callers use the default.
 * @param opts - Optional warning channel; the gap is silent without one.
 */
export async function loadShippedAgentDefaults(
  dirs: AgentSourceDirs = agentSourceDirs(),
  opts?: LoadShippedAgentDefaultsOptions,
): Promise<Record<string, ShippedAgentDefault>> {
  const perDir = await Promise.all(dirs.map(readDirDefaults));

  const winners: Record<string, RawShippedDefault> = {};
  for (const dirDefaults of perDir) {
    for (const [agentName, raw] of Object.entries(dirDefaults)) {
      if (!Object.hasOwn(winners, agentName)) {
        winners[agentName] = raw;
      }
    }
  }

  const defaults: Record<string, ShippedAgentDefault> = {};
  for (const [agentName, raw] of Object.entries(winners)) {
    if (raw.effort === '') {
      defaults[agentName] = { model: raw.model };
    } else if (isEffortLevel(raw.effort)) {
      defaults[agentName] = { model: raw.model, effort: raw.effort };
    } else {
      defaults[agentName] = { model: raw.model };
      opts?.onWarning?.(
        `Shipped agent "${agentName}" declares effort "${raw.effort}", which is not one of ` +
        `${EFFORT_LEVELS.join(', ')} — ignoring it.`,
      );
    }
  }

  const missing = getAllAgentNames().filter(name => !Object.hasOwn(defaults, name));
  if (missing.length > 0) {
    opts?.onWarning?.(
      `No shipped default found for declared agent(s): ${missing.join(', ')}. ` +
      `Run \`npm run build:mds\` if they are compiled from .mds generator hosts, otherwise ` +
      `ensure the agent files exist in src/assets/agents/ (searched: ${dirs.join(', ')}).`,
    );
  }

  return defaults;
}

// ---------------------------------------------------------------------------
// carryAgentOverrides — the frontmatter a converge keeps
// ---------------------------------------------------------------------------

/**
 * D-AGENT-OVERRIDE-CARRY: the text a prompt converge installs for an agent is the
 * variant `source` with the installed copy's `model:`, `provider:`, and `effort:`.
 *
 * These are the only frontmatter keys reapplyAgentMapping manages. Keep them
 * across a converge so it does not reset the model before reapply. If the variant
 * and overrides already match, a converge does not write the file.
 *
 * D-MODEL-PROVIDER-PAIR: A mismatch uses the shipped source and emits a warning.
 * Without current proof, keep the installed values. This does not authorize a
 * new route. reapplyAgentMapping still decides which saved values to apply.
 * Both use rewriteAgentFrontmatter to validate and write the fields.
 *
 * `source` is returned unchanged when there is nothing safe to carry: either side
 * has no well-formed frontmatter, the installed copy has no model, its model
 * fails the model-name charset or its effort is not an EFFORT_LEVELS member. An
 * installed copy with no `effort:` line carries no effort (a mapping effort of
 * `inherit` yields exactly that).
 *
 * Pure function — no I/O.
 */
export interface AgentCarryOptions {
  catalog?: ExternalModelCatalog;
  relayVersion?: string | null;
  onWarning?: (message: string) => void;
  agent?: string;
}

export async function readAgentCarryCatalog(devflowDir: string): Promise<AgentCarryOptions> {
  const relayVersion = (await readAgentRelay(devflowDir))?.version;
  if (relayVersion == null) return {};
  return { relayVersion, catalog: getExternalModelsCached(modelCacheDir(devflowDir), relayVersion) };
}

function pairWarning(agent: string, entry: ModelLineEntry): string {
  const describe = (value: unknown) => typeof value === 'string' ? JSON.stringify(value.slice(0, 160))
    : value === undefined ? '(absent)' : '(invalid value)';
  if (isSavedCursorChoice(entry)) {
    return `agent-models: ${describe(agent)} has a model of the removed Cursor route: model ${describe(entry.model)}, ` +
      `provider ${describe(entry.provider)}. The agent uses its default model.`;
  }
  return `agent-models: model/provider mismatch for ${describe(agent)}: model ${describe(entry.model)}, provider ${describe(entry.provider)}.`;
}

export function carryAgentOverrides(source: string, installed: string, options: AgentCarryOptions = {}): string {
  const model = readFrontmatterModel(installed);
  const effort = readFrontmatterEffort(installed);
  const provider = readFrontmatterProvider(installed);
  if (!model.ok || !effort.ok || !provider.ok || model.value === '') return source;
  const entry = { model: model.value, provider: provider.value };
  const pair = providerOfEntry(options.catalog ?? unknownCatalog, entry, options.relayVersion);
  // A Cursor line without a provider line also goes, because the relay can read it as Grok.
  if (pair.kind === 'mismatch' || asksForCursorRoute(model.value, provider.value)) {
    options.onWarning?.(pairWarning(options.agent ?? 'installed agent', entry));
    return source;
  }
  if (effort.value !== '' && !isEffortLevel(effort.value)) return source;

  const carried = rewriteAgentFrontmatter(source, {
    model: model.value,
    provider: provider.value,
    effort: effort.value === '' ? null : effort.value,
  });
  return carried.ok ? carried.value.content : source;
}

// ---------------------------------------------------------------------------
// Saved external choices: their proof, and the installed files that hold them
// ---------------------------------------------------------------------------

/** No list names the provider of this choice. A bare pair needs the list of the live relay; an older row needs any list. */
function hasNoProvider(pair: EntryProvider): boolean {
  return pair.kind === 'unproven' || (pair.kind === 'legacy' && pair.provider === null);
}

/** The names that the user routes in the routing config. The list of the relay does not show them. */
export function readUserRoutes(devflowDir: string): ReadonlySet<string> | undefined {
  const routing = inspectRoutingBase(readRoutingBase(devflowDir));
  return routing.ok ? new Set([...routing.value.providerAliases, ...routing.value.routes]) : undefined;
}

/** The relay has no route for the saved name and sends it to Anthropic, so an agent file must not hold it. */
export function isGoneFromRelay(entry: ModelLineEntry, catalog: ExternalModelCatalog, relayVersion: string | null | undefined,
  userRoutes: ReadonlySet<string> | undefined): boolean {
  return entry.model !== undefined && userRoutes !== undefined && !userRoutes.has(entry.model) &&
    isCatalogOfRelay(catalog, relayVersion) && hasNoProvider(providerOfEntry(catalog, entry, relayVersion));
}

/** True if `catalog` is not the list of this relay and a saved choice waits for that list. */
export function needsModelList(
  choices: Readonly<Record<string, ModelLineEntry>>, catalog: ExternalModelCatalog, relayVersion?: string | null,
): boolean {
  return !isCatalogOfRelay(catalog, relayVersion) &&
    Object.values(choices).some(entry => hasNoProvider(providerOfEntry(catalog, entry, relayVersion)));
}

/** D-SAVED-CHOICE-PROOF: Ask the installed relay once. Only the list of the live relay version replaces `catalog`. */
async function proveSavedChoices(
  choices: Readonly<Record<string, ModelLineEntry>>, catalog: ExternalModelCatalog, relayVersion: string | null | undefined,
  devflowDir: string, discover: typeof discoverExternalModels = discoverExternalModels,
): Promise<ExternalModelCatalog> {
  if (relayVersion == null || !needsModelList(choices, catalog, relayVersion)) return catalog;
  const discovered = await discover(modelCacheDir(devflowDir), path.join(devflowDir, 'logs', 'proxy.log'), { requiredVersion: relayVersion });
  return isCatalogOfRelay(discovered, relayVersion) ? discovered : catalog;
}

/** The text of an installed agent file. An absent or unreadable file, or a name outside the folder, gives undefined. */
async function readInstalledAgentText(installDir: string, agentName: string): Promise<string | undefined> {
  if (path.basename(agentName) !== agentName || !isContainedIn(installDir, mdFileName(agentName))) return undefined;
  const bytes = await readFileBytes(path.join(installDir, mdFileName(agentName)), MAX_AGENT_FILE_BYTES).catch(() => undefined);
  return Buffer.isBuffer(bytes) ? bytes.toString('utf8') : undefined;
}

function holdsSavedChoice(content: string, entry: ModelLineEntry): boolean {
  const model = readFrontmatterModel(content);
  const provider = readFrontmatterProvider(content);
  return model.ok && provider.ok && model.value === entry.model && provider.value === entry.provider;
}

/**
 * D-AGENT-OVERRIDE-CARRY, install half: the installed text of each agent whose file holds its saved external
 * choice. Read it before an install replaces the files, so the install can carry the choice. A file that differs
 * from the saved choice is not in the map, and with routing off the map is empty.
 */
export async function readAppliedExternalAgents(installDir: string, devflowDir: string): Promise<ReadonlyMap<string, string>> {
  if (!(await isProxyEnabled(devflowDir))) return new Map();
  const mapping = await readAgentMapping(devflowDir);
  return mapping.ok ? findAppliedExternalAgents(installDir, mapping.value) : new Map();
}

export async function findAppliedExternalAgents(installDir: string, mapping: AgentMappingFile): Promise<ReadonlyMap<string, string>> {
  const applied = new Map<string, string>();
  for (const [name, entry] of Object.entries(agentOnlyMapping(mapping))) {
    if (!isDormantExternalModel(entry.model, false)) continue;
    const content = await readInstalledAgentText(installDir, name);
    if (content !== undefined && holdsSavedChoice(content, entry)) applied.set(name, content);
  }
  return applied;
}

/** Agents whose installed file does not hold the saved external choice, by the command that repairs them. */
export interface UnappliedChoices {
  /** The choice is good or has no proof yet: `devflow proxy --enable` applies it. */
  readonly apply: readonly string[];
  /** The choice itself is wrong (the provider or the name): the user must choose again. */
  readonly choose: readonly string[];
  /** The provider has no sign-in or key. */
  readonly signIn: ReadonlyMap<RoutingProviderId, readonly string[]>;
}

/** A provider that the user turned off is left out. */
export async function findUnappliedChoices({ installDir, devflowDir, mapping, view, catalog, relayVersion }: {
  installDir: string;
  devflowDir: string;
  mapping: AgentMappingFile;
  view: ProviderView;
  catalog: ExternalModelCatalog;
  relayVersion?: string | null;
}): Promise<UnappliedChoices> {
  const apply: string[] = [];
  const choose: string[] = [];
  const signIn = new Map<RoutingProviderId, readonly string[]>();
  if (view.phase === 'disabled') return { apply, choose, signIn };
  const userRoutes = readUserRoutes(devflowDir);
  for (const [name, entry] of Object.entries(agentOnlyMapping(mapping))) {
    const pair = providerOfEntry(catalog, entry, relayVersion);
    if (pair.kind === 'claude') continue;
    const content = await readInstalledAgentText(installDir, name);
    if (content === undefined) continue;
    if (pair.kind === 'mismatch' || isGoneFromRelay(entry, catalog, relayVersion, userRoutes)) {
      choose.push(name);
      continue;
    }
    if (holdsSavedChoice(content, entry)) continue;
    const provider = 'provider' in pair ? pair.provider : entry.provider;
    if (typeof provider === 'string' && isRoutingProviderId(provider)) {
      const { gate, segment } = view.providers[provider];
      if (gate === 'default') continue;
      if (segment === 'problem') {
        signIn.set(provider, [...signIn.get(provider) ?? [], name]);
        continue;
      }
    }
    (hasNoProvider(pair) && isCatalogOfRelay(catalog, relayVersion) ? choose : apply).push(name);
  }
  return { apply, choose, signIn };
}

/** The same answer from the files on disk: the saved mapping, the cached list and the running relay. */
export async function readUnappliedChoices(installDir: string, devflowDir: string): Promise<UnappliedChoices> {
  const mapping = await readAgentMapping(devflowDir);
  if (!mapping.ok || !hasAgentMappingEntries(mapping.value)) return { apply: [], choose: [], signIn: new Map() };
  const relayVersion = (await readAgentRelay(devflowDir))?.version;
  return findUnappliedChoices({ installDir, devflowDir, mapping: mapping.value, view: await readProviderView(devflowDir),
    catalog: getExternalModelsCached(modelCacheDir(devflowDir), relayVersion ?? undefined, { displayFallback: true }), relayVersion });
}

/** One line for each repair command, or none. */
export function formatUnappliedChoices({ apply, choose, signIn }: UnappliedChoices): string[] {
  const names = (agents: readonly string[]) => agents.map(name => /^[a-z][a-z0-9-]{0,49}$/.test(name) ? name : JSON.stringify(name.slice(0, 50))).join(', ');
  return [
    ...(apply.length > 0 ? [`These agents do not use their saved model yet: ${names(apply)}. Devflow tries again when a later session starts. To apply it now, run \`devflow proxy --enable\`.`] : []),
    ...(choose.length > 0 ? [`The saved model of these agents is not available from its provider: ${names(choose)}. Run \`devflow agents\` to choose again.`] : []),
    ...[...signIn].map(([id, agents]) => {
      const { label, access, signIn: command, step } = ROUTING_PROVIDERS[id];
      return `These agents wait for a ${label} ${ACCESS_WORDS[access].noun}: ${names(agents)}. ${command === null ? step ?? '' : `Run \`${command}\`.`}`.trimEnd();
    }),
  ];
}

// ---------------------------------------------------------------------------
// reapplyAgentMapping — convergence function
// ---------------------------------------------------------------------------

export interface ReapplyOptions {
  /** Directory containing installed agent *.md files (e.g., ~/.claude/agents/devflow/). */
  installDir: string;
  /** Devflow state directory (e.g., ~/.devflow/). */
  devflowDir: string;
  /** Whether the Devflow proxy is currently enabled. */
  proxyEnabled: boolean;
  /**
   * Agent source directories, most-preferred first — see agentSourceDirs(),
   * which owns the ordering convention and supplies the default. Injectable so
   * tests can drive the shipped defaults from a temp tree instead of the live
   * build state.
   */
  agentSourceDirs?: AgentSourceDirs;
  /** Optional warning callback. */
  onWarning?: (message: string) => void;
  /** Init applies Setup separately, after its owner installs it. */
  includeAgent?: (name: string) => boolean;
  /** Asks the relay for its list. Tests inject it. */
  discoverCatalog?: typeof discoverExternalModels;
  linkPolicy?: 'skip' | 'replace';
}

export interface LockedReapplyOptions extends ReapplyOptions {
  /** Provider view and catalog from the caller's locked read, if available. */
  view?: ProviderView;
  catalog?: ExternalModelCatalog;
  /** Version proved for the listener, or for its verified start path if absent. */
  relayVersion?: string | null;
  /** Refresh gate for saved external models only. */
  agentGate?: (agentName: string, model: string) => FrontmatterGate;
  /** D-FALLBACK-SCHEMA: The locked refresh supplies only confirmed live sources. */
  namedSources?: ReadonlyMap<string, string>;
  retainedAgentSources?: ReadonlyMap<string, string>;
  /** One current listener proof for the batch, if the caller already has it. */
  currentRelayCapable?: boolean;
  /** Use the same locked inputs for routing keys and agent effects. */
  mapping?: AgentMappingFile;
  shippedDefaults?: Readonly<Record<string, ShippedAgentDefault>>;
}

export interface ReapplyResult {
  /** Agent names whose installed files were updated. */
  updated: string[];
  /** Agent names whose model line changed. Excludes effort-only writes. */
  updatedModel: string[];
  /** Agent names whose installed files were already correct (unchanged). */
  unchanged: string[];
  /** Agent names whose installed files were not found (skipped silently). */
  skippedMissing: string[];
  /**
   * Agent names skipped because their model name in agent-models.json is invalid.
   * Distinct bucket so callers can point the user at the right artifact
   * (agent-models.json, not the installed .md file).
   */
  invalidMapping: string[];
  /** Errors that prevent the mapping or an installed agent file from being applied. */
  failed: string[];
  /** Warning messages emitted during processing. */
  warnings: string[];
  /** Installed agent files that were a link and now are a real file. What they pointed to was left as it was. */
  replacedLinks: string[];
  /** The install directory, if it is a link or not a folder: no agent was read or written. */
  refusedFolders: string[];
}

/**
 * Idempotent convergence function: walk every installed agent file and
 * rewrite frontmatter model/effort to match the effective mapping.
 *
 * - Reads shipped defaults (model AND effort) LIVE from the agent sources —
 *   agentSourceDirs(), dist/agents/ preferred over src/assets/agents/. An agent
 *   no source supplies is reported through the warning channel rather than
 *   passing as 'unchanged' with no explanation. D-SHIPPED-EFFORT: an agent that
 *   ships an effort keeps it across a reapply unless its mapping says otherwise.
 * - Gets the agent name list from the registry (getAllAgentNames()) plus
 *   any mapping entries for agents not in the registry.
 * - Missing installed files → skip silently (recorded in skippedMissing).
 * - Malformed frontmatter → warn and leave file untouched.
 * - An install directory that is a link, or not a folder, is refused: nothing in it is read or
 *   written, and it is named in `refusedFolders` and in a warning. An agent file that is a link is
 *   replaced by a real file (a rename, never a write through the link), and named in `replacedLinks`
 *   and in a warning.
 * - DOES NOT store previousModel anywhere (plan D4): computes from shipped defaults.
 */
export async function reapplyAgentMapping(opts: ReapplyOptions): Promise<ReapplyResult> {
  const result = await withProxyUpdateLock(opts.devflowDir, { wait: 'bounded' }, handle => reapplyAgentMappingLocked(handle, opts));
  return result.ok ? result.value : failedReapply(opts, proxyUpdateLockMessage(result.error));
}

function emptyReapply(warnings: string[] = []): ReapplyResult {
  return { updated: [], updatedModel: [], unchanged: [], skippedMissing: [], invalidMapping: [], failed: [], warnings, replacedLinks: [], refusedFolders: [] };
}

function failedReapply(opts: ReapplyOptions, message: string): ReapplyResult {
  opts.onWarning?.(message);
  return { ...emptyReapply([message]), failed: [message] };
}

/** D-PROVIDER-AUTHORITY: One live proof serves the entire locked agent batch. */
export async function readAgentRelayProof(devflowDir: string) {
  const proxy = await readProxyState(devflowDir);
  if (!proxy.ok || !proxy.value.enabled) return undefined;
  const { port } = proxy.value;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  const proof = await verifyRelayIdentity(port, undefined, 2_000);
  return proof.ok ? proof.value : undefined;
}

/**
 * D-SAVED-CHOICE-PROOF: The relay that serves the agents. With no listener on the port it is the installed relay,
 * because the next session starts that one. Another program on the port, or another saved path, gives undefined.
 */
export async function readAgentRelay(devflowDir: string): Promise<{ readonly version: string | null; readonly capable: boolean } | undefined> {
  if (limitHere('routing') !== null) return undefined;
  const proxy = await readProxyState(devflowDir);
  if (!proxy.ok || !proxy.value.enabled) return undefined;
  const { port, binPath } = proxy.value;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  const proof = await verifyRelayIdentity(port, undefined, 2_000);
  if (proof.ok) return { version: proof.value.version, capable: proof.value.relayClass === 'capable' };
  if (proof.error !== 'absent') return undefined;
  const installed = await resolveProxyBin();
  if (!installed.ok || installed.value.binPath !== binPath) return undefined;
  const version = installed.value.version ?? null;
  return { version, capable: classifyRelayVersion(version, true) === 'capable' };
}

/** @D-AGENT-REAPPLY-LOCK Require a held handle and fresh permission for a CLI restore. */
export async function reapplyAgentMappingLocked(handle: ProxyUpdateLock, opts: LockedReapplyOptions): Promise<ReapplyResult> {
  if (handle.devflowDir !== path.resolve(opts.devflowDir) || !handle.stillHeld()) {
    return failedReapply(opts, 'Devflow no longer holds the update lock.');
  }
  const proxyEnabled = opts.proxyEnabled && await isProxyEnabled(opts.devflowDir);
  const useView = proxyEnabled && opts.agentGate === undefined;
  const reader = useView && opts.view === undefined ? await readProviderView(opts.devflowDir) : undefined;
  const proof = useView && opts.relayVersion === undefined && opts.currentRelayCapable === undefined
    ? await readAgentRelay(opts.devflowDir) : undefined;
  const relayVersion = opts.relayVersion ?? proof?.version;
  const currentRelayCapable = opts.currentRelayCapable ?? (proof?.capable === true);
  const view = opts.view ?? reader?.at(Date.now());
  const cachedCatalog = opts.catalog ?? (view === undefined ? unknownCatalog
    : getExternalModelsCached(modelCacheDir(opts.devflowDir), relayVersion ?? undefined, { displayFallback: true }));
  const gate = (agentName: string, model: string, pair: EntryProvider): FrontmatterGate => {
    if (!proxyEnabled || pair.kind === 'mismatch') return 'default';
    if (pair.kind === 'unproven') return 'keep';
    if (opts.agentGate !== undefined) return opts.agentGate(agentName, model);
    if (view === undefined || !('provider' in pair) || pair.provider === null) return 'keep';
    const { gate } = view.providers[pair.provider];
    return gate === 'external' && !currentRelayCapable ? 'keep' : gate;
  };
  const warnings: string[] = [];
  const warn = (msg: string): void => {
    warnings.push(msg);
    opts.onWarning?.(msg);
  };

  // A link at the folder sends every write below it into another place, so the folder is proven first.
  const folderLinks = newLinkReport();
  if (await refuseUnrealFolder(folderLinks, opts.installDir)) {
    warnLinkReport(folderLinks, warn);
    return { ...emptyReapply(warnings), refusedFolders: folderLinks.refusedFolders };
  }

  const mappingResult = opts.mapping === undefined ? await readAgentMapping(opts.devflowDir, { onWarning: warn }) : Ok(opts.mapping);
  if (!mappingResult.ok) {
    const error = `reapplyAgentMapping: failed to read mapping — ${mappingResult.error}`;
    warn(error);
    return { ...emptyReapply(warnings), failed: [error] };
  }
  const mapping = mappingResult.value;
  // A caller that gives its own catalog has asked already.
  const catalog = opts.catalog !== undefined || view === undefined ? cachedCatalog : await proveSavedChoices(
    Object.fromEntries(Object.entries(agentOnlyMapping(mapping)).filter(([name]) => opts.includeAgent?.(name) !== false)),
    cachedCatalog, relayVersion, opts.devflowDir, opts.discoverCatalog);

  const userRoutes = readUserRoutes(opts.devflowDir);
  const shippedDefaults = opts.shippedDefaults ?? await loadShippedAgentDefaults(opts.agentSourceDirs, { onWarning: warn });

  // A full reapply also includes configured agents that are not in the registry.
  const names = [...new Set([...getAllAgentNames(), ...Object.keys(agentOnlyMapping(mapping))])];
  const allNamesList = opts.includeAgent === undefined ? names : names.filter(opts.includeAgent);

  type AgentOutcome = { localWarnings: string[] } & (
    | { bucket: 'updated'; replacedLinks: string[]; modelChanged: boolean }
    | { bucket: 'unchanged' | 'skipped' | 'invalid-mapping' }
    | { bucket: 'failed'; error: string }
  );

  const perResults = await Promise.all(
    allNamesList.map(async (agentName): Promise<AgentOutcome> => {
      const localWarnings: string[] = [];
      // Emit to callback immediately for live feedback; collect for deterministic aggregation.
      const localWarn = (msg: string): void => {
        localWarnings.push(msg);
        opts.onWarning?.(msg);
      };

      const fail = (error: string): AgentOutcome => {
        localWarn(error);
        return { bucket: 'failed', error, localWarnings };
      };

      const installPath = path.join(opts.installDir, mdFileName(agentName));

      // Guard: reject mapping keys that would read/write outside the install directory.
      // A corrupted or adversarial agent-models.json could contain path-traversal keys
      // such as '../../etc/passwd'; this check prevents any filesystem access beyond
      // opts.installDir. Degrade-not-throw: this emits a warning and skips gracefully.
      if (path.basename(agentName) !== agentName || !isContainedIn(opts.installDir, mdFileName(agentName))) {
        localWarn(
          `reapplyAgentMapping: agent name "${agentName}" resolves outside the install ` +
          `directory — skipped (containment guard)`,
        );
        return { bucket: 'skipped', localWarnings };
      }

      const skipLinks = opts.linkPolicy === 'skip';
      let currentContent: string;
      try {
        if (skipLinks) {
          const read = readOwnFileSync(installPath, { maxBytes: MAX_AGENT_FILE_BYTES, mode: 'any' });
          if (read.kind === 'absent') return { bucket: 'skipped', localWarnings };
          if (read.kind === 'rejected') {
            if (read.reason !== 'link') return fail(`Cannot read ${agentName}.md.`);
            localWarn(`Skipped ${agentName}.md because it is a link.`);
            return { bucket: 'unchanged', localWarnings };
          }
          currentContent = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(read.bytes);
        } else {
          const bytes = await readFileBytes(installPath, MAX_AGENT_FILE_BYTES);
          if (bytes === 'absent') return { bucket: 'skipped', localWarnings };
          if (typeof bytes === 'string') return fail(`Cannot read ${agentName}.md.`);
          currentContent = bytes.toString('utf8');
        }
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { bucket: 'skipped', localWarnings };
        return fail(`reapplyAgentMapping: cannot read ${agentName}.md — ${(err as Error).message}`);
      }

      const entry = mapping.agents[agentName] ?? {};
      const pair = providerOfEntry(catalog, entry, relayVersion);
      if (pair.kind === 'mismatch') localWarn(pairWarning(agentName, entry));
      const gone = isGoneFromRelay(entry, catalog, relayVersion, userRoutes);
      if (proxyEnabled && pair.kind === 'unproven' && !gone) return { bucket: 'unchanged', localWarnings };
      const modelGate = pair.kind === 'mismatch' || gone ? 'default' : entry.model !== undefined && isDormantExternalModel(entry.model, false)
        ? gate(agentName, entry.model, pair) : 'external';
      const allowNamed = proxyEnabled && pair.kind === 'claude';
      const namedSource = allowNamed ? opts.namedSources?.get(agentName) : undefined;
      const keptSource = allowNamed ? opts.retainedAgentSources?.get(agentName) : undefined;
      const installedModel = keptSource === undefined ? undefined : readFrontmatterModel(currentContent);
      const installedProvider = readFrontmatterProvider(currentContent);
      const keepNamed = installedModel?.ok === true && installedModel.value === keptSource &&
        installedProvider.ok && installedProvider.value === undefined;
      const keepModel = namedSource === undefined && (keepNamed || modelGate === 'keep');
      const effective = resolveEffective(agentName, mapping, shippedDefaults, namedSource !== undefined || modelGate === 'external', namedSource, catalog, relayVersion);
      if (effective.model === undefined && !keepModel) return { bucket: 'unchanged', localWarnings };

      const model = keepModel ? undefined : effective.model;
      const provider = keepModel ? undefined : effective.provider;
      const rewriteResult = rewriteAgentFrontmatter(currentContent, { model, provider, effort: effective.effort ?? null });

      if (!rewriteResult.ok) {
        if (rewriteResult.error === 'invalid-model') {
          // The invalid model came from agent-models.json (the mapping),
          // not from the installed .md file. Name the real artifact so the user
          // knows where to look; file under invalidMapping (not skippedMissing).
          localWarn(
            `reapplyAgentMapping: invalid-model name in agent-models.json for "${agentName}" — skipping`
          );
          return { bucket: 'invalid-mapping', localWarnings };
        }
        return fail(`reapplyAgentMapping: cannot rewrite frontmatter in ${agentName}.md (${rewriteResult.error})`);
      }

      if (!rewriteResult.value.changed) return { bucket: 'unchanged', localWarnings };

      try {
        const links = newLinkReport();
        const written = await writeFileReplacingLink(installPath, rewriteResult.value.content, links, () =>
          handle.stillHeld() && lstatSync(opts.installDir).isDirectory() && (!skipLinks || lstatSync(installPath).isFile()));
        if (!written) return fail(`Cannot commit the update to ${agentName}.md.`);
        const original = readFrontmatterModel(currentContent);
        const modelChanged = model !== undefined && original.ok &&
          (original.value !== model || (installedProvider.ok && installedProvider.value !== provider));
        return { bucket: 'updated', localWarnings, replacedLinks: links.replacedLinks, modelChanged };
      } catch (err: unknown) {
        return fail(`reapplyAgentMapping: failed to write ${agentName}.md — ${(err as Error).message}`);
      }
    })
  );

  // Aggregate in allNamesList order — deterministic warning order and bucket assignment.
  const updated: string[] = [];
  const updatedModel: string[] = [];
  const unchanged: string[] = [];
  const skippedMissing: string[] = [];
  const invalidMapping: string[] = [];
  const failed: string[] = [];
  const replacedLinks: string[] = [];

  for (let i = 0; i < allNamesList.length; i++) {
    const agentName = allNamesList[i];
    const outcome = perResults[i];
    warnings.push(...outcome.localWarnings);
    switch (outcome.bucket) {
      case 'updated':
        updated.push(agentName);
        if (outcome.modelChanged) updatedModel.push(agentName);
        replacedLinks.push(...outcome.replacedLinks);
        break;
      case 'unchanged':       unchanged.push(agentName); break;
      case 'skipped':         skippedMissing.push(agentName); break;
      case 'invalid-mapping': invalidMapping.push(agentName); break;
      case 'failed':          failed.push(outcome.error); break;
    }
  }

  warnLinkReport({ replacedLinks, refusedFolders: [] }, warn);
  return { updated, updatedModel, unchanged, skippedMissing, invalidMapping, failed, warnings, replacedLinks, refusedFolders: [] };
}

// ---------------------------------------------------------------------------
// revertExternalAgents
// ---------------------------------------------------------------------------

export interface RevertOptions {
  includeAgent?: ReapplyOptions['includeAgent'];
  linkPolicy?: ReapplyOptions['linkPolicy'];
  /** Directory containing installed agent *.md files. */
  installDir: string;
  /** Devflow state directory. */
  devflowDir: string;
  /** Agent source directories, most-preferred first (see ReapplyOptions). */
  agentSourceDirs?: AgentSourceDirs;
  /** Optional warning callback. */
  onWarning?: (message: string) => void;
}

/**
 * Revert all installed agent files to their shipped default models.
 * Equivalent to reapplyAgentMapping({proxyEnabled: false}).
 *
 * Used by: proxy --disable, uninstall pre-cleanup.
 */
export async function revertExternalAgents(opts: RevertOptions): Promise<ReapplyResult> {
  return reapplyAgentMapping({
    installDir: opts.installDir,
    devflowDir: opts.devflowDir,
    proxyEnabled: false,
    includeAgent: opts.includeAgent,
    linkPolicy: opts.linkPolicy,
    agentSourceDirs: opts.agentSourceDirs,
    onWarning: opts.onWarning,
  });
}

/** The installed agent files that name the removed route, and the ones that cannot be read. This follows links and writes nothing. */
async function findCursorRouteFiles(installDir: string): Promise<Result<{ readonly routed: readonly string[]; readonly unread: readonly string[] }>> {
  let names: string[];
  try {
    const entries = await fs.readdir(installDir, { withFileTypes: true });
    names = entries.filter(entry => !entry.isDirectory()).map(entry => mdEntryName(entry.name)).filter((name): name is string => name !== null);
  } catch (err: unknown) {
    const { code } = err as NodeJS.ErrnoException;
    return code === 'ENOENT' || code === 'ENOTDIR' ? Ok({ routed: [], unread: [] }) : Err(`Cannot read ${installDir}.`);
  }
  if (names.length > MAX_INSTALLED_AGENT_ENTRIES) return Err(`${installDir} has too many files.`);

  const routed: string[] = [];
  const unread: string[] = [];
  for (const name of names) {
    const bytes = await readFileBytes(path.join(installDir, mdFileName(name)), MAX_AGENT_FILE_BYTES);
    if (bytes === 'absent') continue;
    if (typeof bytes === 'string') { unread.push(name); continue; }
    const content = bytes.toString('utf8');
    const model = readFrontmatterModel(content);
    const provider = readFrontmatterProvider(content);
    if (model.ok && provider.ok && namesCursorRoute({ model: model.value, provider: provider.value })) routed.push(name);
  }
  return Ok({ routed, unread });
}

/**
 * D-CURSOR-ROUTE-GONE: Give each installed file that names the removed route its shipped default, before a
 * relay that reads those names as Grok starts. The saved choices do not change. An error means that such a
 * file is still there or that a file cannot be read, so the caller must not start that relay. A folder with
 * no such file is never an error, also when it is a link.
 */
export async function resetCursorRouteFilesLocked(
  handle: ProxyUpdateLock, opts: Pick<ReapplyOptions, 'installDir' | 'agentSourceDirs'>,
): Promise<Result<void>> {
  const found = await findCursorRouteFiles(opts.installDir);
  if (!found.ok) return found;
  const { routed, unread } = found.value;
  const failures = unread.map(name => `Cannot read ${mdFileName(name)}.`);
  if (routed.length > 0) {
    const reapplied = await reapplyAgentMappingLocked(handle, {
      ...opts, devflowDir: handle.devflowDir, proxyEnabled: false, includeAgent: name => routed.includes(name),
      // An empty row for each file gives its shipped default, and a damaged mapping file cannot stop the reset.
      mapping: { version: 1, agents: Object.fromEntries(routed.map(name => [name, {}])) },
    });
    const left = routed.filter(name => !reapplied.updated.includes(name));
    failures.push(...left.map(name => `${mdFileName(name)} names the removed Cursor route.`));
    if (left.length > 0) failures.push(...reapplied.warnings);
  }
  return failures.length === 0 ? Ok(undefined) : Err(failures.join(' '));
}

// ---------------------------------------------------------------------------
// countExternalMappedAgents
// ---------------------------------------------------------------------------

/**
 * Count the number of mapping entries whose model requires the Devflow proxy
 * (i.e., is not a Claude model name and not 'default').
 *
 * Uses the complement predicate (isClaudeModelName — isDormantExternalModel's
 * building block) so that alias-shaped names are correctly counted as
 * external — preventing "External-mapped agents: none" when a user has
 * pinned every agent to a non-Claude alias (avoids AC-C6 live-correctness
 * bug where discovery-driven counting would miss such entries).
 *
 * Used by: proxy --status display.
 * An optional authority check limits the count to models proved by the reader.
 * Pure function — no I/O.
 */
export function countExternalMappedAgents(mapping: AgentMappingFile, authorized?: (model: string, provider: RoutingProviderId | null) => boolean,
  catalog: ExternalModelCatalog = unknownCatalog, relayVersion?: string | null): number {
  let count = 0;
  for (const entry of Object.values(agentOnlyMapping(mapping))) {
    if (entry.model === undefined || !isDormantExternalModel(entry.model, false)) continue;
    const pair = providerOfEntry(catalog, entry, relayVersion);
    if ('provider' in pair && (authorized?.(entry.model, pair.provider) ?? true)) count++;
  }
  return count;
}

/** D-RELAY-HOLD-DISPLAY: Count saved choices, not routes. Do not require sign-in or live relay proof. */
export function countHeldAgents(mapping: AgentMappingFile, override: OverrideRead, catalog: ExternalModelCatalog): number {
  let count = 0;
  for (const entry of Object.values(agentOnlyMapping(mapping))) {
    const { model } = entry;
    if (model === undefined || !isDormantExternalModel(model, false)) continue;
    const pair = checkModelLinePair(entry);
    if (pair.kind === 'claude' || pair.kind === 'mismatch') continue;
    const provider = pair.kind === 'bare' || pair.kind === 'agreed' ? pair.provider : providerOfName(catalog, model);
    if (provider === null) continue;
    const { mode } = decideMode(provider, override);
    if (mode !== 'on' && mode !== 'auto') continue;
    count++;
    if (count === 999) break;
  }
  return count;
}

/** Read only saved data. An invalid mapping gives no held choices. */
export async function readHeldCount(devflowDir: string): Promise<number> {
  const mapping = await readAgentMapping(devflowDir);
  if (!mapping.ok) return 0;
  const { turnedOff } = await readRoutingProviders(devflowDir);
  return countHeldAgents(mapping.value, withBlockOff(readOverride(devflowDir), turnedOff),
    getExternalModelsCached(modelCacheDir(devflowDir)));
}
