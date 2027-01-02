import { lstatSync, opendirSync, realpathSync, unlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Command } from 'commander';
import { getDevFlowDirectory } from '../../targets/claude-code/claude-paths.js';
import { loadArchiveConsent, type ArchiveConsentChange, type ArchiveConsentModule, type ArchiveConsentSnapshot } from '../../core/archive-consent.js';
import { ARCHIVE_PACKAGE, archiveBundleHold, installArchiveBundle, loadArchiveRuntime, resolveArchivePackage, type ArchiveBundleError, type ArchivePackage, type ArchiveRuntimeModule } from '../../core/archive-bundle.js';
import { loadArchiveSetup, type ArchiveExecutableIssue, type ArchiveProject, type ArchivePurgeTarget, type ArchiveRun, type ArchiveSetupModule, type ArchiveStoreBlock } from '../../core/archive-setup.js';
import { describeEchoedValue, neutralizeTerminalControls } from '../../core/echo-value.js';
import { loadProjectConfigLib } from '../../core/evidence-policy.js';
import { ARCHIVE_NAME, archiveDisclosure } from './archive-copy.js';
import { formatArchiveBundleKept, formatArchiveError } from './install-report.js';

export { formatArchiveError } from './install-report.js';

interface ArchiveOutput {
  out(text: string): void;
  error(text: string): void;
}

export interface ArchiveContext extends ArchiveOutput {
  readonly dir: string;
  readonly cwd: string;
  readonly consent: ArchiveConsentModule;
  readonly runtime: ArchiveRuntimeModule;
  readonly setup: ArchiveSetupModule;
}

const MAX_PATH_TEXT = 4096;
const OLD_ENTRIES_STAY = `${ARCHIVE_NAME} never deletes the old decisions and pitfalls in .devflow/curation/ or .devflow/learning/.`;
const MAX_STORE_ENTRIES = 100_000;
const MAX_STORE_DEPTH = 64;
const IF_ABSENT = { throwIfNoEntry: false } as const;
const FORBIDDEN_BY_PROJECT = `Committed project settings do not permit ${ARCHIVE_NAME}.\n`;
const NO_PURGE_TARGET = `${ARCHIVE_NAME} cannot confirm a store for this purge. Leave all stores in place.`;
const echo = (raw: string) => describeEchoedValue(raw, MAX_PATH_TEXT);
const PROCESS_OUTPUT: ArchiveOutput = { out: text => process.stdout.write(text), error: text => process.stderr.write(text) };

/** The context that uses the archive scripts of this package, or `undefined` when one does not load. */
export function loadArchiveContext(dir: string, cwd: string): ArchiveContext | undefined {
  const consent = loadArchiveConsent();
  const runtime = loadArchiveRuntime();
  const setup = loadArchiveSetup();
  if (!consent.ok || !runtime.ok || !setup.ok) return undefined;
  return { ...PROCESS_OUTPUT, dir, cwd, consent: consent.value, runtime: runtime.value, setup: setup.value };
}

function showRun(io: ArchiveOutput, run: ArchiveRun): number {
  io.out(neutralizeTerminalControls(run.stdout, true));
  io.error(neutralizeTerminalControls(run.stderr, true));
  return run.status;
}

function showExecutableIssue(io: ArchiveOutput, issue: ArchiveExecutableIssue | undefined): void {
  if (issue === undefined) return;
  let message: string;
  if (issue.kind === 'old') {
    message = `${ARCHIVE_NAME} needs Claude Code ${echo(issue.minimum)} or later (CURATION_VERSION). Update Claude Code.`;
  } else if (issue.kind === 'version-check') {
    message = `${ARCHIVE_NAME} could not check the Claude Code version (${echo(issue.code)}). Check that \`claude --version\` works.`;
  } else if (issue.code === 'NOT_FOUND') {
    message = `${ARCHIVE_NAME} could not find Claude Code (${echo(issue.code)}). Check that \`claude\` is on PATH.`;
  } else {
    message = `${ARCHIVE_NAME} could not use Claude Code (${echo(issue.code)}). Check that \`claude\` is on PATH and works.`;
  }
  io.error(`${message} Then run devflow archive --enable.\n`);
}

function showForgetStep(ctx: ArchiveContext, store: Extract<ArchiveStoreBlock, { kind: 'other-sessions' }>): void {
  const project = ctx.setup.resolveArchiveProject(ctx.cwd);
  const policy = project.ok ? ctx.setup.readArchiveProjectPolicy(project.value) : undefined;
  const bundleIssue = selectedBundleProblem(ctx);
  let cause: string;
  if (policy?.ok && policy.value === 'forbidden') cause = 'The committed project settings also keep it off.';
  else if (bundleIssue === 'NO_BUNDLE') cause = 'No archive bundle is selected.';
  else if (bundleIssue !== undefined) cause = 'The selected archive bundle is not available.';
  else if (store.forgetProblem === 'anchor') cause = 'The store has no matching archive anchor.';
  else if (store.forgetProblem === 'session-id') cause = `${ARCHIVE_NAME} does not accept all these session names.`;
  else if (store.forgetId === undefined) cause = `${ARCHIVE_NAME} cannot use this store for forget.`;
  else {
    ctx.out(`To turn on ${ARCHIVE_NAME} here, remove each of these sessions first.\n` +
      `For example, run \`npx devflow-kit archive forget ${store.forgetId}\`.\n` +
      'Then run `npx devflow-kit archive --enable --project`.\n');
    return;
  }
  ctx.out(`${cause} ${ARCHIVE_NAME} stays off for this project.\n`);
}

function showArchiveStoreBlock(ctx: ArchiveContext, store: ArchiveStoreBlock, fromStatus = false): void {
  switch (store.kind) {
    case 'stand-alone':
      ctx.out(`This project uses the stand-alone archive. ${ARCHIVE_NAME} leaves it as it is. (${store.code})\n`);
      if (fromStatus) ctx.out('Use its existing setup in this project.\n');
      break;
    case 'store-unavailable':
      if (store.format) {
        ctx.out(`This version of ${ARCHIVE_NAME} cannot read the store format. It leaves the store as it is. (${store.code})\n`);
        ctx.out('Check the store. To update DevFlow: npx devflow-kit@latest init\n');
        return;
      }
      ctx.out(`${ARCHIVE_NAME} cannot check the archive store. It leaves the store as it is. (${store.code})\n`);
      if (fromStatus) ctx.out('Check the archive store. Then run devflow archive --status again.\n');
      break;
    case 'other-sessions':
      ctx.out(`This store holds sessions of other agents. ${ARCHIVE_NAME} keeps the store. (${store.code})\n`);
      showForgetStep(ctx, store);
      return;
    default: {
      const exhaustive: never = store;
      return exhaustive;
    }
  }
  if (!fromStatus) ctx.out('Run: devflow archive --status\n');
}

function problem(io: ArchiveOutput, message: string): 1 {
  io.error(`${message}\n`);
  return 1;
}

function noProject(io: ArchiveOutput, error: 'NO_PROJECT' | 'GIT_FAILED'): 1 {
  return problem(io, `Could not select an archive project (${error}).`);
}

function archiveError(io: ArchiveOutput, issue: ArchiveBundleError): 1 {
  return problem(io, formatArchiveError(issue));
}

function showChange(io: ArchiveOutput, change: ArchiveConsentChange): change is Extract<ArchiveConsentChange, { ok: true }> {
  if (!change.ok) {
    problem(io, `Could not save archive consent (${change.error}).`);
    return false;
  }
  if (change.value.resetInvalid) io.error('Warning: The archive consent file was invalid. Earlier project choices are lost.\n');
  return true;
}

function stopForOtherSessions(ctx: ArchiveContext, project: ArchiveProject, block: ArchiveStoreBlock, grantId?: string, includeRefusal = false): void {
  if (block.kind !== 'other-sessions') return;
  const selected = ctx.consent.readConsent(ctx.dir);
  if (!selected.ok || selected.value.kind !== 'valid') return;
  const entry = selected.value.consent.projects[project.key];
  if (entry?.state !== 'on' && !(includeRefusal && entry?.state === 'no')) return;
  const code = ctx.setup.recordStoreBlock(ctx.dir, project, block, grantId ?? entry.id);
  if (code === 'ARCHIVE_CLEANUP_PENDING') {
    ctx.error(`Devflow could not remove the archive hooks. The next session start tries again. (${code})\n`);
  } else if (code !== undefined && code !== block.code && code !== 'ARCHIVE_NEEDS_UPDATE') {
    problem(ctx, `Could not save archive consent (${echo(code)}).`);
  }
}

function checkArchiveLocation(ctx: ArchiveContext): boolean {
  const location = ctx.runtime.inspectBundlePath(ctx.dir);
  if (!location.ok) { archiveError(ctx, location.error); return false; }
  return true;
}

function checkLinks(ctx: ArchiveContext): boolean {
  if (!checkArchiveLocation(ctx)) return false;
  const selected = ctx.consent.readConsent(ctx.dir);
  if (!selected.ok || selected.value.kind !== 'valid') return true;
  const bundle = ctx.runtime.inspectBundlePath(ctx.dir, selected.value.consent.bundle);
  if (!bundle.ok) { archiveError(ctx, bundle.error); return false; }
  return true;
}

function selectedBundleProblem(ctx: ArchiveContext): ArchiveBundleError | 'INVALID_CONSENT' | 'NO_BUNDLE' | undefined {
  const location = ctx.runtime.inspectBundlePath(ctx.dir);
  if (!location.ok) return location.error;
  const selected = ctx.consent.readConsent(ctx.dir);
  if (!selected.ok) return 'INVALID_CONSENT';
  if (selected.value.kind !== 'valid') return 'NO_BUNDLE';
  const bundle = ctx.runtime.checkInstalledArchive(ctx.dir, selected.value.consent.bundle);
  return bundle.ok ? undefined : bundle.error;
}

function checkSelectedBundle(ctx: ArchiveContext): boolean {
  const issue = selectedBundleProblem(ctx);
  if (issue === undefined) return true;
  if (issue === 'INVALID_CONSENT') problem(ctx, 'The archive consent file is invalid.');
  else if (issue === 'NO_BUNDLE') problem(ctx, 'No archive bundle is selected. Run devflow archive --enable.');
  else archiveError(ctx, issue);
  return false;
}

type ArchiveEnableResult =
  | { readonly kind: 'ready'; readonly status: 0 }
  | { readonly kind: 'not-ready'; readonly status: number; readonly turnedOff?: true }
  | { readonly kind: 'not-enabled'; readonly status: number };

const notReady = (status: number) => ({ kind: 'not-ready', status } as const);
const notEnabled = (status: number): ArchiveEnableResult => ({ kind: 'not-enabled', status });

export async function enableArchive(ctx: ArchiveContext, options: {
  readonly projectOnly?: boolean;
  readonly machineOnly?: boolean;
  readonly showDisclosure?: boolean;
  readonly source?: ArchivePackage;
  readonly expectedConsent?: ArchiveConsentSnapshot;
} = {}): Promise<ArchiveEnableResult> {
  if (!checkLinks(ctx)) return notEnabled(1);
  const { projectOnly, expectedConsent } = options;
  const machineEnable = !projectOnly && expectedConsent === undefined;
  const source = options.source === undefined ? await resolveArchivePackage() : { ok: true, value: options.source } as const;
  const snapshot = ctx.consent.readConsent(ctx.dir);
  const saved = snapshot.ok && snapshot.value.kind === 'valid' ? snapshot.value.consent : undefined;
  if (source.ok && saved !== undefined) {
    const kept = archiveBundleHold(ctx.runtime, saved.bundle, source.value.version);
    if (kept !== undefined) {
      const damaged = !ctx.runtime.checkInstalledArchive(ctx.dir, saved.bundle).ok;
      return notEnabled(problem(ctx, formatArchiveBundleKept(kept, damaged, ctx.consent.archiveConsentIsOn(saved))));
    }
  }
  const project = options.machineOnly
    ? { ok: false, error: 'NO_PROJECT' } as const
    : ctx.setup.resolveArchiveProject(ctx.cwd);
  if (!project.ok && (projectOnly || project.error !== 'NO_PROJECT')) return notEnabled(noProject(ctx, project.error));
  const candidate = source.ok ? source.value.version : saved?.bundle;
  const store = project.ok ? ctx.setup.checkArchiveStore(project.value, candidate) : undefined;
  const block = store?.kind === 'ready' ? undefined : store;
  const policy = project.ok ? ctx.setup.readArchiveProjectPolicy(project.value) : { ok: true, value: 'allowed' } as const;
  if (block && project.ok && (projectOnly || !source.ok || !policy.ok || (policy.value === 'forbidden' && !machineEnable))) {
    stopForOtherSessions(ctx, project.value, block);
  }
  if (projectOnly && block) {
    showArchiveStoreBlock(ctx, block);
    if (!policy.ok || policy.value === 'allowed') return notEnabled(1);
  }
  if (!policy.ok) return notEnabled(problem(ctx, `Could not read archive settings (${policy.error}).`));
  if (!source.ok) {
    if (block && !projectOnly) showArchiveStoreBlock(ctx, block);
    if (block && project.ok && policy.value === 'forbidden') {
      if (!showChange(ctx, ctx.consent.projectForbidden(ctx.dir, project.value.key))) return notEnabled(1);
      const saved = ctx.consent.readConsent(ctx.dir);
      ctx.out(saved.ok && saved.value.kind === 'missing'
        ? `Committed project settings do not permit ${ARCHIVE_NAME}. No project choice was saved.\n`
        : FORBIDDEN_BY_PROJECT);
    }
    return notEnabled(archiveError(ctx, source.error));
  }
  const version = installArchiveBundle(ctx.dir, source.value);
  if (!version.ok) {
    if (block && project.ok && machineEnable) stopForOtherSessions(ctx, project.value, block);
    return notEnabled(archiveError(ctx, version.error));
  }
  if (options.showDisclosure && (!projectOnly || policy.value !== 'forbidden')) {
    ctx.out(`${ARCHIVE_NAME}\n${archiveDisclosure(projectOnly ? 'project' : 'machine')}\n`);
  }
  if (expectedConsent !== undefined) {
    if (!showChange(ctx, ctx.consent.recommendedYes(ctx.dir, version.value, expectedConsent))) return notEnabled(1);
  }
  if (project.ok && policy.value === 'forbidden') {
    const key = project.value.key;
    if (machineEnable) {
      const change = ctx.consent.machineYes(ctx.dir, version.value, {
        projectGrant: { key, check: () => false },
        keepProjectOff: () => true,
      });
      if (!showChange(ctx, change)) {
        if (block?.kind === 'other-sessions') stopForOtherSessions(ctx, project.value, block);
        else if (showChange(ctx, ctx.consent.projectForbidden(ctx.dir, key)) && saved?.projects[key]?.state === 'on') {
          await cleanup(ctx, key, false, {}, async () => source);
        }
        return notEnabled(1);
      }
      if (block) stopForOtherSessions(ctx, project.value, block, undefined, true);
    } else {
      const forbiddenVersion = expectedConsent === undefined ? version.value : undefined;
      if (!showChange(ctx, ctx.consent.projectForbidden(ctx.dir, key, forbiddenVersion))) return notEnabled(1);
    }
    ctx.out(FORBIDDEN_BY_PROJECT);
    if (!block) return notReady(0);
    if (!projectOnly) showArchiveStoreBlock(ctx, block);
    return notReady(projectOnly ? 1 : 0);
  }
  let grantBlock: ArchiveStoreBlock | undefined;
  const check = (version: string) => {
    if (!project.ok) return false;
    const current = ctx.setup.checkArchiveStore(project.value, version);
    grantBlock = current.kind === 'ready' ? block : current;
    return grantBlock === undefined;
  };
  const key = project.ok ? project.value.key : undefined;
  let grantId: string | undefined;
  if (expectedConsent === undefined) {
    const optionsForMachine = key === undefined ? undefined : {
      projectGrant: { key, check },
      keepProjectOff: () => grantBlock?.kind === 'other-sessions',
    };
    const change = projectOnly && key !== undefined
      ? ctx.consent.projectYes(ctx.dir, key, version.value, { check })
      : ctx.consent.machineYes(ctx.dir, version.value, optionsForMachine);
    if (projectOnly && project.ok && grantBlock !== undefined) {
      stopForOtherSessions(ctx, project.value, grantBlock);
      showArchiveStoreBlock(ctx, grantBlock);
      return notEnabled(1);
    }
    if (!showChange(ctx, change)) {
      const unsafe = grantBlock ?? block;
      if (project.ok && unsafe) stopForOtherSessions(ctx, project.value, unsafe);
      return notEnabled(1);
    }
    grantId = change.value.grantId;
  }
  const currentBlock = grantBlock ?? block;
  if (!project.ok || currentBlock) {
    ctx.out(`${ARCHIVE_NAME} is on for this machine.\n`);
    if (project.ok && currentBlock?.kind === 'other-sessions') {
      if (expectedConsent !== undefined && !showChange(ctx, ctx.consent.projectOff(ctx.dir, project.value.key))) return notReady(1);
      stopForOtherSessions(ctx, project.value, currentBlock, undefined, true);
    }
    if (currentBlock) showArchiveStoreBlock(ctx, currentBlock);
    return notReady(0);
  }
  if (!projectOnly && grantId === undefined) {
    const added = ctx.consent.automaticYes(ctx.dir, project.value.key, { check });
    if (grantBlock !== undefined) {
      if (grantBlock.kind === 'other-sessions') {
        if (!showChange(ctx, ctx.consent.projectOff(ctx.dir, project.value.key))) return notReady(1);
        stopForOtherSessions(ctx, project.value, grantBlock, undefined, true);
      }
      ctx.out(`${ARCHIVE_NAME} is on for this machine.\n`);
      showArchiveStoreBlock(ctx, grantBlock);
      return notReady(0);
    }
    if (!showChange(ctx, added)) return notReady(1);
    grantId = added.value.grantId;
  }
  return setupEnabledArchive(ctx, project.value, projectOnly === true, grantId);
}

function setupEnabledArchive(ctx: ArchiveContext, project: ArchiveProject, projectOnly: boolean, grantId: string | undefined): ArchiveEnableResult {
  const result = ctx.setup.setupArchiveProject(ctx.dir, project);
  switch (result.kind) {
    case 'busy': ctx.out(`Setup for ${ARCHIVE_NAME} is busy. The next session start tries again.\n`); return notReady(0);
    case 'forbidden': ctx.out(FORBIDDEN_BY_PROJECT); return notReady(0);
    case 'no-consent': ctx.out(`${ARCHIVE_NAME} has no consent for this project.\n`); return notReady(0);
    case 'stand-alone':
    case 'store-unavailable':
    case 'other-sessions':
      if (result.kind === 'other-sessions') stopForOtherSessions(ctx, project, result, grantId);
      else if (grantId !== undefined && !showChange(ctx, ctx.consent.projectOff(ctx.dir, project.key, { expectedGrantId: grantId }))) {
        return notReady(1);
      }
      showArchiveStoreBlock(ctx, result);
      return notReady(projectOnly ? 1 : 0);
    case 'turned-off':
      ctx.out(`${ARCHIVE_NAME} was turned off during the setup.\n`);
      return { ...notReady(1), turnedOff: true };
    case 'ready':
    case 'failed': {
      const runStatus = result.run ? showRun(ctx, result.run) : 1;
      const status = result.kind === 'failed'
        ? problem(ctx, `Archive setup stopped for ${echo(project.root)} (${echo(result.code)}).`)
        : runStatus;
      const doctor = result.run && ctx.setup.diagnoseArchiveProject(ctx.dir, project);
      showExecutableIssue(ctx, doctor?.executableIssue);
      if (status !== 0 || doctor?.run.status !== 0 || doctor.archiveSetup !== 'ok' || doctor.executableIssue !== undefined) {
        return notReady(status);
      }
      return { kind: 'ready', status };
    }
    default: {
      const exhaustive: never = result;
      return exhaustive;
    }
  }
}

function measureStore(store: string): string {
  let entries = 0;
  let bytes = 0;
  function count(dir: string, depth: number): boolean {
    if (depth === MAX_STORE_DEPTH) return false;
    const list = opendirSync(dir);
    try {
      for (; entries < MAX_STORE_ENTRIES;) {
        const entry = list.readSync();
        if (entry === null) return true;
        entries++;
        const file = join(dir, entry.name);
        const stat = lstatSync(file);
        if (stat.isDirectory() && !count(file, depth + 1)) return false;
        if (stat.isFile()) bytes += stat.size;
      }
      return false;
    } finally {
      list.closeSync();
    }
  }
  try { return count(store, 0) ? `${bytes} bytes` : `at least ${bytes} bytes`; }
  catch { return 'size unavailable'; }
}

function isLegacyArchiveStore(dir: string): boolean {
  try {
    const before = lstatSync(dir, IF_ABSENT);
    if (!before?.isDirectory()) return false;
    const lib = loadProjectConfigLib();
    if (!lib.ok) return false;
    const read = lib.value.readBoundedRegularFile(join(dir, 'project.json'), 64 * 1024, false);
    if (read.kind !== 'ok') return false;
    const record: unknown = JSON.parse(read.bytes.toString('utf8'));
    const after = lstatSync(dir, IF_ABSENT);
    return after?.isDirectory() === true && before.dev === after.dev && before.ino === after.ino &&
      typeof record === 'object' && record !== null && !Array.isArray(record) &&
      'schema' in record && record.schema === 1 && 'project_id' in record && typeof record.project_id === 'string';
  } catch { return false; }
}

/** Include the active store and an identified older store. Do not follow a link. */
function retainedArchiveStorePaths(project: ArchiveProject): readonly string[] {
  const active = join(project.key, 'archive-store');
  const legacy = join(project.root, '.archive');
  const stores: string[] = [];
  try {
    if (lstatSync(active, IF_ABSENT)?.isDirectory()) stores.push(active);
  } catch { /* The active store path cannot be checked. */ }
  if (isLegacyArchiveStore(legacy)) stores.push(legacy);
  return stores;
}

export interface RetainedArchiveStore {
  readonly path: string;
  readonly size: string;
}

export function retainedArchiveStores(project: ArchiveProject): readonly RetainedArchiveStore[] {
  return retainedArchiveStorePaths(project).map(path => ({ path, size: measureStore(path) }));
}

export function formatArchiveStore(store: RetainedArchiveStore): string {
  return `${echo(store.path)}, ${store.size}`;
}

function storeStaysAfterDisable(store: RetainedArchiveStore): string {
  return `The store stays: ${formatArchiveStore(store)}. Deletion of the clone deletes it too. To delete it, run in that project: devflow archive --purge --project`;
}

export function manualArchiveVersion(
  runtime: ArchiveRuntimeModule, saved: string | undefined, packaged?: string, store: CleanupStore = 'none',
): string | undefined {
  const version = saved !== undefined && packaged !== undefined && runtime.compareArchiveTerms(saved, packaged) === 'higher'
    ? packaged : saved;
  return runtime.isArchiveVersion(version) && canCleanStore(runtime, version, store) ? version : undefined;
}

export function manualArchiveProjectCleanup(root: string, consentFile: string, version?: string): string {
  const quoted = `'${consentFile.replaceAll("'", "'\\''")}'`;
  const prefix = echo(consentFile) === consentFile ? `ARCHIVE_CONSENT_FILE=${quoted} ` : '';
  const pathStep = prefix === '' ? 'Set ARCHIVE_CONSENT_FILE to the archive consent file.\n' : '';
  const versionStep = version === undefined ? 'DevFlow cannot name an Archive version.\n' : '';
  const spec = version === undefined ? ARCHIVE_PACKAGE : `${ARCHIVE_PACKAGE}@${version}`;
  return `In ${echo(root)}, run this command:\n${pathStep}${versionStep}${prefix}npx ${spec} uninstall\n` +
    'Do not run `archive init --stand-alone`. That command stores all sessions of this project, also earlier sessions.\n' +
    'If the hooks stay, remove only the entries for the old DevFlow `archive.mjs` script from `.claude/settings.local.json`.\n' +
    'Run `claude mcp get archive` in that folder. ' +
    'If a local entry still points to the old DevFlow `archive.mjs` script, run `claude mcp remove archive -s local`.';
}

function samePurgeTarget(ctx: ArchiveContext, project: ArchiveProject, target: ArchivePurgeTarget): boolean {
  const current = ctx.setup.archivePurgeTarget(project, target.path);
  return current !== undefined && current.storeId === target.storeId &&
    current.recordDev === target.recordDev && current.recordIno === target.recordIno;
}

function cleanupChanged(ctx: ArchiveContext, message: string): 'changed' {
  problem(ctx, message);
  return 'changed';
}

function purgeByHand(ctx: ArchiveContext, project: ArchiveProject, target: ArchivePurgeTarget | undefined, manual?: string): CleanupStatus {
  if (target === undefined || !samePurgeTarget(ctx, project, target)) return cleanupChanged(ctx, NO_PURGE_TARGET);
  if (manual !== undefined) ctx.out(`${manual}\n`);
  return problem(ctx, `${ARCHIVE_NAME} could not complete the purge. Delete only the store at ${echo(target.path)} by hand.`);
}

export interface ArchiveDisableOptions {
  readonly confirmedPurgeTarget?: ArchivePurgeTarget;
  readonly purgeProjects?: ReadonlyMap<string, ArchivePurgeTarget>;
  /** Full uninstall sets this. It replaces the line for a store that stays. */
  readonly retainedStoreMessage?: (store: RetainedArchiveStore) => string;
  /** With this message, a project folder that does not exist is no failure. */
  readonly goneProjectMessage?: (root: string, manual: string) => string;
  readonly stillHeld?: () => boolean;
  readonly repair?: (source: ArchivePackage) => ReturnType<typeof installArchiveBundle>;
}

type CleanupPackage = typeof resolveArchivePackage;
type CleanupStore = ReturnType<ArchiveSetupModule['checkArchiveCleanupStore']>;

function canCleanStore(runtime: ArchiveRuntimeModule, version: string, store: CleanupStore): boolean {
  return store !== 'newer' || (runtime.archiveTermsNumber(version) ?? 0) >= 2;
}

function cleanupFormatNotice(runtime: ArchiveRuntimeModule, version: string | undefined, store: CleanupStore): string {
  return store === 'legacy' && version !== undefined && (runtime.archiveTermsNumber(version) ?? 0) >= 2
    ? `${ARCHIVE_NAME} cleanup changes this archive store from format 1 to format 2.\n` : '';
}

async function selectCleanupVersion(ctx: ArchiveContext, saved: string | undefined, store: CleanupStore, packaged: CleanupPackage) {
  if (saved === undefined) return { ok: false, reason: 'No archive bundle is selected.' } as const;
  const installed = ctx.runtime.checkInstalledArchive(ctx.dir, saved);
  if (installed.ok && canCleanStore(ctx.runtime, saved, store)) return { ok: true, version: saved } as const;
  const reason = installed.ok ? 'The saved Archive cannot read this store format.' : formatArchiveError(installed.error);
  if (!installed.ok && installed.error !== 'MISSING_BIN') return { ok: false, reason } as const;
  const source = await packaged();
  if (!source.ok) return { ok: false, reason: `${reason} ${formatArchiveError(source.error)}` } as const;
  const { version } = source.value;
  if (archiveBundleHold(ctx.runtime, saved, version) || !canCleanStore(ctx.runtime, version, store)) {
    return { ok: false, reason: `${reason} The installed package has version ${version}.` } as const;
  }
  return { ok: true, version, source: source.value } as const;
}

/**
 * Classify the stored path without letting a replacement link select another project.
 * `gone` means only that the main checkout folder does not exist. A read error is `unavailable`.
 */
export function inspectArchiveProjectPath(key: string): 'ready' | 'gone' | 'missing' | 'unavailable' {
  const root = dirname(key);
  try {
    if (basename(key) !== '.git') return 'unavailable';
    if (!lstatSync(root).isDirectory()) return 'unavailable';
    const gitStat = lstatSync(key, IF_ABSENT);
    if (gitStat === undefined) return 'missing';
    if (!gitStat.isDirectory()) return 'unavailable';
    return realpathSync.native(key) === key ? 'ready' : 'unavailable';
  } catch (error) {
    const { code, path } = error as NodeJS.ErrnoException;
    return code === 'ENOENT' && path === root ? 'gone' : 'unavailable';
  }
}

/** A usable project that has a store to keep or to purge. */
export function archiveStoreExists(key: string): boolean {
  return inspectArchiveProjectPath(key) === 'ready' && retainedArchiveStorePaths({ key, root: dirname(key) }).length > 0;
}

export const ARCHIVE_CODE = 'devflow-archive-code';

/** The next session reads this notice before it can check project consent. */
export function clearArchiveNotice(key: string): boolean {
  try {
    for (const name of [ARCHIVE_CODE, 'devflow-archive-cleanup']) {
      const file = join(key, name);
      if (lstatSync(file, IF_ABSENT)?.isFile()) unlinkSync(file);
    }
    return true;
  } catch {
    return false;
  }
}

type CleanupStatus = 0 | 1 | 'changed';

async function cleanup(ctx: ArchiveContext, key: string, purge: boolean, options: ArchiveDisableOptions, packaged: CleanupPackage): Promise<CleanupStatus> {
  const root = dirname(key);
  const target = options.purgeProjects?.get(key) ?? options.confirmedPurgeTarget;
  const readChoice = () => {
    const selected = ctx.consent.readConsent(ctx.dir);
    return selected.ok && selected.value.kind === 'valid' ? selected.value.consent : undefined;
  };
  const saved = readChoice()?.bundle;
  const manual = async (store: CleanupStore = 'none', formatNoticeShown = false) => {
    const source = await packaged();
    const version = manualArchiveVersion(ctx.runtime, saved, source.ok ? source.value.version : undefined, store);
    const notice = formatNoticeShown ? '' : cleanupFormatNotice(ctx.runtime, version, store);
    return notice + manualArchiveProjectCleanup(root, ctx.consent.consentPath(ctx.dir), version);
  };
  const pathState = inspectArchiveProjectPath(key);
  if (target !== undefined && pathState !== 'ready') return cleanupChanged(ctx, NO_PURGE_TARGET);
  if (pathState === 'gone' && options.goneProjectMessage !== undefined) {
    ctx.out(`${options.goneProjectMessage(root, await manual())}\n`);
    return 0;
  }
  if (pathState === 'gone' || pathState === 'missing') return problem(ctx, `Archive cleanup could not find the project at ${echo(root)}.`);
  if (pathState !== 'ready') return problem(ctx, `Archive cleanup could not check the project at ${echo(root)}.`);
  const project = ctx.setup.resolveArchiveProject(root);
  if (!project.ok) return problem(ctx, `Archive cleanup stopped for ${echo(root)} (${project.error}).`);
  if (project.value.key !== key) return problem(ctx, `Archive cleanup refused a different project at ${echo(root)}.`);
  const store = ctx.setup.checkArchiveCleanupStore(project.value);
  const reportStores = (stores = retainedArchiveStores(project.value)) => {
    const storeStays = options.retainedStoreMessage ?? (purge || store === 'stand-alone'
      ? (retained: RetainedArchiveStore) => `The store stays: ${formatArchiveStore(retained)}.` : storeStaysAfterDisable);
    for (const store of stores) ctx.out(`${storeStays(store)}\n`);
  };
  const purgeTargetIsCurrent = () => !purge || (target === undefined
    ? retainedArchiveStorePaths(project.value).length === 0
    : samePurgeTarget(ctx, project.value, target));
  const failed = async (reason: string, formatNoticeShown = false): Promise<CleanupStatus> => {
    const steps = await manual(store, formatNoticeShown);
    if (!purgeTargetIsCurrent()) return cleanupChanged(ctx, NO_PURGE_TARGET);
    reportStores();
    ctx.out(`${steps}\n`);
    return problem(ctx, `Archive cleanup stopped for ${echo(root)}. ${reason}`);
  };
  const failedToStart = async (reason: string) => options.confirmedPurgeTarget === undefined
    ? failed(reason)
    : purgeByHand(ctx, project.value, options.confirmedPurgeTarget, await manual(store));
  const finish = (): 0 => {
    // Full uninstall clears the notices together after every project succeeds.
    if (!options.retainedStoreMessage && !clearArchiveNotice(key)) {
      ctx.error(`Could not clear the archive notice for ${echo(root)}.\n`);
    }
    return 0;
  };
  if (store === 'stand-alone' && target === undefined) {
    ctx.out('The hooks of the stand-alone archive stay.\n');
    reportStores();
    return finish();
  }
  if (!purgeTargetIsCurrent()) return cleanupChanged(ctx, NO_PURGE_TARGET);
  const version = await selectCleanupVersion(ctx, saved, store, packaged);
  if (!purgeTargetIsCurrent()) return cleanupChanged(ctx, NO_PURGE_TARGET);
  const choice = readChoice();
  if (options.stillHeld?.() === false || choice?.bundle !== saved || choice?.projects[key]?.state === 'on' ||
    inspectArchiveProjectPath(key) !== 'ready' || ctx.setup.checkArchiveCleanupStore(project.value) !== store) {
    return cleanupChanged(ctx, `Archive cleanup stopped for ${echo(root)}. The project or archive consent changed. Run the command again.`);
  }
  if (!version.ok && options.confirmedPurgeTarget !== undefined) return failedToStart(version.reason);
  if (store === 'unavailable') return failed('DevFlow cannot check the archive store (ARCHIVE_NEEDS_UPDATE).');
  if (!version.ok) return failed(version.reason);
  const override = version.version !== saved ? version.version : undefined;
  if (!ctx.setup.checkArchiveCleanupLauncher(ctx.dir, override !== undefined)) {
    return failedToStart(override === undefined ? 'The installed archive launcher is not available.' :
      'The installed archive launcher cannot use a one-time cleanup version.');
  }
  if (version.source !== undefined) {
    const repaired = options.repair?.(version.source) ?? installArchiveBundle(ctx.dir, version.source);
    if (!repaired.ok) return failedToStart(formatArchiveError(repaired.error));
  }
  const formatNotice = cleanupFormatNotice(ctx.runtime, version.version, store);
  if (formatNotice !== '') ctx.out(formatNotice);
  if (!purgeTargetIsCurrent()) return cleanupChanged(ctx, NO_PURGE_TARGET);
  const run = ctx.setup.uninstallArchiveProject(ctx.dir, project.value, purge, override);
  const stores = retainedArchiveStores(project.value);
  // A project can have a consent entry without a store, for example after purge.
  if (!purge && run.code === 'NOT_ACTIVE' && stores.length === 0) {
    if (options.retainedStoreMessage !== undefined) showRun(ctx, run);
    return finish();
  }
  showRun(ctx, run);
  if (run.status === 0) {
    reportStores(stores);
    return finish();
  }
  if (run.code === 'NO_ANSWER') checkSelectedBundle(ctx);
  return failed(`The archive command did not complete (${run.code ?? 'ARCHIVE_CALL_FAILED'}).`, formatNotice !== '');
}

/** Record off first. Keep consent and scripts available for every cleanup call. */
export async function disableArchive(
  ctx: ArchiveContext, project?: ArchiveProject, purge = false, options: ArchiveDisableOptions = {},
): Promise<number> {
  if (!checkArchiveLocation(ctx)) return 1;
  if (project === undefined) {
    if (!recordMachineArchiveOff(ctx)) return 1;
  } else {
    const change = ctx.consent.projectOff(ctx.dir, project.key);
    if (!(purge && !change.ok && change.error === 'INVALID_CONSENT') && !showChange(ctx, change)) return 1;
    if (!change.ok) {
      purgeByHand(ctx, project, options.confirmedPurgeTarget);
      return 1;
    }
  }
  return await cleanDisabledArchiveProjects(ctx, options, project, purge) === 0 ? 0 : 1;
}

export function recordMachineArchiveOff(ctx: ArchiveContext): boolean {
  return checkArchiveLocation(ctx) && showChange(ctx, ctx.consent.machineOff(ctx.dir, true));
}

/** Clean project hooks and stores after the caller records off. */
export async function cleanDisabledArchiveProjects(
  ctx: ArchiveContext, options: ArchiveDisableOptions, project?: ArchiveProject, purge = false,
): Promise<CleanupStatus> {
  if (!checkLinks(ctx)) return 1;
  const projects = ctx.consent.listProjects(ctx.dir);
  if (!projects.ok) return problem(ctx, `Could not list archive projects (${projects.error}).`);
  if (project && !purge && !projects.value.some(([key]) => key === project.key)) {
    const selected = ctx.consent.readConsent(ctx.dir);
    if (selected.ok && selected.value.kind === 'missing') {
      ctx.out(`Nothing changed: ${ARCHIVE_NAME} is not set up on this computer. If you turn it on later, run this command again to keep this project off.\n`);
    }
    return 0;
  }
  let status: 0 | 1 = 0;
  let source: ReturnType<CleanupPackage> | undefined;
  const packaged = () => source ??= resolveArchivePackage();
  // The consent file bounds the number of projects. Ordinary failures do not stop the loop.
  for (const key of project ? [project.key] : projects.value.map(([listed]) => listed)) {
    const result = await cleanup(ctx, key, purge || options.purgeProjects?.has(key) === true, options, packaged);
    if (result === 'changed') return result;
    if (result === 1) status = 1;
  }
  if (project || projects.value.length > 0) ctx.out(`${OLD_ENTRIES_STAY}\n`);
  return status;
}

async function status(ctx: ArchiveContext, projectOnly: boolean): Promise<number> {
  const platform = ctx.runtime.checkArchivePlatform();
  if (!platform.ok && platform.error === 'UNSUPPORTED_PLATFORM') ctx.out(`${formatArchiveError(platform.error)}\n`);
  if (!checkLinks(ctx)) return 1;
  const selected = ctx.consent.readConsent(ctx.dir);
  if (!selected.ok) return problem(ctx, 'The archive consent file is invalid.');
  const saved = selected.value.kind === 'valid' ? selected.value.consent.bundle : undefined;
  const source = await resolveArchivePackage();
  ctx.out(`Saved Archive version: ${saved === undefined ? 'none' : echo(saved)}\n`);
  ctx.out(`Packaged Archive version: ${source.ok ? echo(source.value.version) : 'not available'}\n`);
  const project = ctx.setup.resolveArchiveProject(ctx.cwd);
  if (!projectOnly) ctx.out(`${ARCHIVE_NAME} machine switch: ${selected.value.kind === 'valid' && selected.value.consent.all ? 'on' : 'off'}\n`);
  if (selected.value.kind === 'valid') {
    for (const [key, entry] of Object.entries(selected.value.consent.projects)) {
      if (!projectOnly || (project.ok && key === project.value.key)) ctx.out(`${echo(key)}: ${entry.state}\n`);
    }
  }
  if (!project.ok) return projectOnly || project.error !== 'NO_PROJECT' ? noProject(ctx, project.error) : 0;
  const store = ctx.setup.checkArchiveStore(project.value, saved);
  if (store.kind !== 'ready') {
    showArchiveStoreBlock(ctx, store, true);
    return store.kind === 'store-unavailable' ? 1 : 0;
  }
  if (selected.value.kind !== 'valid') { ctx.out('No archive bundle is selected.\n'); return 0; }
  if (!checkSelectedBundle(ctx)) return 1;
  const doctor = ctx.setup.diagnoseArchiveProject(ctx.dir, project.value);
  const doctorStatus = showRun(ctx, doctor.run);
  showExecutableIssue(ctx, doctor.executableIssue);
  if (doctorStatus !== 0) return doctorStatus;
  if (doctor.run.stdout === '') return problem(ctx, 'The archive doctor did not answer (NO_ANSWER).');
  return showRun(ctx, ctx.setup.runArchiveEntry(ctx.dir, project.value.root, ['curation', 'status']));
}

async function confirmPurge(ctx: ArchiveContext, project: ArchiveProject): Promise<ArchiveDisableOptions | undefined> {
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) return undefined;
  const [path, older] = retainedArchiveStorePaths(project);
  const target = path === undefined ? undefined : ctx.setup.archivePurgeTarget(project, path);
  if (path === undefined) ctx.out('No archive store was found.\n');
  else if (target === undefined) ctx.out('The store stays.\n');
  else {
    ctx.out(`Store for this purge: ${formatArchiveStore({ path, size: measureStore(path) })}. All worktrees of this clone share it.\n`);
    if (older !== undefined) ctx.out('The older store in .archive/ stays.\n');
  }
  const input = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  const action = target === undefined ? 'continue archive cleanup' : 'delete the archive store';
  try {
    if (await input.question(`To ${action}, type yes: `) !== 'yes') return undefined;
    return target === undefined ? {} : { confirmedPurgeTarget: target };
  } catch { return undefined; }
  finally { input.close(); }
}

const SWITCHES = ['--enable', '--disable', '--status', '--purge'] as const;

/** Use raw argv so Commander does not consume any option of a passed command. */
export async function runArchiveCommand(args: readonly string[], cwd = process.cwd()): Promise<number> {
  const operand = args.find(arg => !arg.startsWith('-'));
  const lifecycle = args[0]?.startsWith('-') ? args.find(arg => arg === 'init' || arg === 'uninstall') : operand;
  if (lifecycle === 'init' || lifecycle === 'uninstall') {
    return problem(PROCESS_OUTPUT, `Use devflow archive --${lifecycle === 'init' ? 'enable' : 'disable'} instead.`);
  }
  const action = args.find(arg => SWITCHES.some(flag => flag === arg));
  const projectOnly = args.includes('--project');
  if (operand === undefined && (action === undefined || args.length !== (projectOnly ? 2 : 1) || (action === '--purge' && !projectOnly))) {
    return problem(PROCESS_OUTPUT, 'Use devflow archive --help to see the available operations.');
  }
  const ctx = loadArchiveContext(getDevFlowDirectory(), cwd);
  if (ctx === undefined) return problem(PROCESS_OUTPUT, 'Archive scripts are not available. Run devflow init.');
  if (operand !== undefined) {
    if (operand !== 'notes' && !checkSelectedBundle(ctx)) return 1;
    return showRun(ctx, ctx.setup.runArchiveEntry(ctx.dir, cwd, args));
  }
  if (action === '--status') return status(ctx, projectOnly);
  if (action === '--enable') return (await enableArchive(ctx, { projectOnly, showDisclosure: true })).status;
  if (action === '--disable' && projectOnly && !checkArchiveLocation(ctx)) return 1;
  if (!projectOnly) return disableArchive(ctx);
  const project = ctx.setup.resolveArchiveProject(cwd);
  if (!project.ok) return noProject(ctx, project.error);
  if (action !== '--purge') return disableArchive(ctx, project.value);
  const confirmation = await confirmPurge(ctx, project.value);
  if (!confirmation) return problem(ctx, 'The archive store stays. Purge needs a terminal and a typed yes.');
  return disableArchive(ctx, project.value, true, confirmation);
}

export const archiveCommand = new Command('archive')
  .description(`Set consent for ${ARCHIVE_NAME} or run an archive command`)
  .argument('[command...]', 'Archive command and its arguments')
  .option('--enable', `Turn on ${ARCHIVE_NAME}`)
  .option('--disable', `Turn off ${ARCHIVE_NAME} and keep the stores`)
  .option('--status', 'Show consent and the current project status')
  .option('--project', 'Apply the operation to the current project only')
  .option('--purge', 'Delete the current project store after confirmation');
