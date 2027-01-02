import { lstatSync, opendirSync, realpathSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Command } from 'commander';
import { getDevFlowDirectory } from '../../targets/claude-code/claude-paths.js';
import { loadArchiveConsent, type ArchiveConsentChange, type ArchiveConsentModule } from '../../core/archive-consent.js';
import { installArchiveBundle, loadArchiveRuntime, resolveArchivePackage, type ArchiveBundleError, type ArchivePackage, type ArchiveRuntimeModule } from '../../core/archive-bundle.js';
import { loadArchiveSetup, type ArchiveExecutableIssue, type ArchiveProject, type ArchiveRun, type ArchiveSetupModule } from '../../core/archive-setup.js';
import { describeEchoedValue, neutralizeTerminalControls } from '../../core/echo-value.js';
import { loadProjectConfigLib } from '../../core/evidence-policy.js';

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
export const OLD_ENTRIES_STAY = 'The archive never deletes the old decisions and pitfalls in .devflow/curation/ or .devflow/learning/.';
export const LESSONS_OFF = 'The lessons do not run on Windows yet. The archive saves your sessions.';
export const WINDOWS_STORE_RETENTION = 'The archive keeps its store in your user folder. The store stays when you delete the clone.';
const PURGE_CHANGED = 'The active archive store changed. No store was deleted.';
const MAX_KEY_ENTRIES = 4096;
const STORE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![\s\S])/u;
const MAX_STORE_ENTRIES = 100_000;
const MAX_STORE_DEPTH = 64;
const IF_ABSENT = { throwIfNoEntry: false } as const;
const FORBIDDEN_BY_PROJECT = 'Committed project settings do not permit the archive.\n';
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
    message = `The archive needs Claude Code ${echo(issue.minimum)} or later (CURATION_VERSION). Update Claude Code.`;
  } else if (issue.kind === 'version-check') {
    message = `The archive could not check the Claude Code version (${echo(issue.code)}). Check that \`claude --version\` works.`;
  } else if (issue.code === 'NOT_FOUND') {
    message = `The archive could not find Claude Code (${echo(issue.code)}). Check that \`claude\` is on PATH.`;
  } else {
    message = `The archive could not use Claude Code (${echo(issue.code)}). Check that \`claude\` is on PATH and works.`;
  }
  io.error(`${message} Then run devflow archive --enable.\n`);
}

function problem(io: ArchiveOutput, message: string): 1 {
  io.error(`${message}\n`);
  return 1;
}

function noProject(io: ArchiveOutput, error: 'NO_PROJECT' | 'GIT_FAILED'): 1 {
  return problem(io, `Could not select an archive project (${error}).`);
}

export function formatArchiveError(issue: ArchiveBundleError): string {
  if (typeof issue === 'object') return `Replace the symbolic link at ${echo(issue.path)} with a regular directory to use the archive.`;
  if (issue === 'ARCHIVE_PACKAGE_UNAVAILABLE') return 'The archive package is not available.';
  if (issue === 'UNSUPPORTED_PLATFORM') return 'The archive needs macOS or Linux.';
  if (issue === 'UNSUPPORTED_NODE') return 'The archive needs Node 22.22 or later.';
  return `The archive is not available (${issue}). Run devflow init.`;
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

/**
 * What `init` can say about the old entries of a project. `forbidden`: its committed settings.
 * `no` and `off`: a command turns the archive on. `unknown`: no command can be promised.
 */
export type ArchiveStanding = 'on' | 'off' | 'no' | 'forbidden' | 'unknown';

/** The committed refusal comes first: it is stored as a `no` too, and no command can undo it. */
export function archiveStanding(ctx: ArchiveContext, cwd: string): ArchiveStanding {
  const project = ctx.setup.resolveArchiveProject(cwd);
  if (!project.ok) return 'unknown';
  const policy = ctx.setup.readArchiveProjectPolicy(project.value);
  if (!policy.ok) return 'unknown';
  if (policy.value === 'forbidden') return 'forbidden';
  const platform = ctx.runtime.checkArchivePlatform();
  if (!platform.ok && (platform.error !== 'UNSUPPORTED_PLATFORM' || !ctx.runtime.isWindows())) return 'unknown';
  const selected = ctx.consent.readConsent(ctx.dir);
  // An invalid file reads as no consent, and a new yes replaces it.
  if (!selected.ok || selected.value.kind !== 'valid') return platform.ok ? 'off' : 'unknown';
  const { consent } = selected.value;
  if (!platform.ok && !ctx.runtime.checkArchivePlatform(consent.bundle).ok) return 'unknown';
  const { key } = project.value;
  if (!Object.hasOwn(consent.projects, key)) return consent.all ? 'on' : 'off';
  if (consent.projects[key]?.state === 'no') return 'no';
  return ctx.consent.projectHasConsent(consent, key) ? 'on' : 'off';
}

export async function enableArchive(ctx: ArchiveContext, options: {
  readonly projectOnly?: boolean;
  readonly machineOnly?: boolean;
  readonly showLessonsNotice?: boolean;
  readonly source?: ArchivePackage;
} = {}): Promise<ArchiveEnableResult> {
  if (!checkLinks(ctx)) return notEnabled(1);
  const source = options.source === undefined
    ? await resolveArchivePackage()
    : { ok: true, value: options.source } as const;
  if (!source.ok) return notEnabled(archiveError(ctx, source.error));
  const { projectOnly } = options;
  const project = options.machineOnly
    ? { ok: false, error: 'NO_PROJECT' } as const
    : ctx.setup.resolveArchiveProject(ctx.cwd);
  if (!project.ok && (projectOnly || project.error !== 'NO_PROJECT')) return notEnabled(noProject(ctx, project.error));
  const policy = project.ok ? ctx.setup.readArchiveProjectPolicy(project.value) : { ok: true, value: 'allowed' } as const;
  if (!policy.ok) return notEnabled(problem(ctx, `Could not read archive settings (${policy.error}).`));
  const version = installArchiveBundle(ctx.dir, source.value);
  if (!version.ok) return notEnabled(archiveError(ctx, version.error));
  if (project.ok && policy.value === 'forbidden') {
    if (!showChange(ctx, ctx.consent.projectForbidden(ctx.dir, project.value.key, version.value))) return notEnabled(1);
    if (!projectOnly && !showChange(ctx, ctx.consent.machineYes(ctx.dir, version.value))) return notEnabled(1);
    ctx.out(FORBIDDEN_BY_PROJECT);
    return notReady(0);
  }
  const change = projectOnly && project.ok
    ? ctx.consent.projectYes(ctx.dir, project.value.key, version.value)
    : ctx.consent.machineYes(ctx.dir, version.value);
  if (!showChange(ctx, change)) return notEnabled(1);
  if (!project.ok) { ctx.out('The archive is on for this machine.\n'); return notReady(0); }
  if (!projectOnly && !showChange(ctx, ctx.consent.automaticYes(ctx.dir, project.value.key))) return notReady(1);
  const result = ctx.setup.setupArchiveProject(ctx.dir, project.value);
  switch (result.kind) {
    case 'busy': ctx.out('The archive setup is busy. The next session start tries again.\n'); return notReady(0);
    case 'forbidden': ctx.out(FORBIDDEN_BY_PROJECT); return notReady(0);
    case 'no-consent': ctx.out('The archive has no consent for this project.\n'); return notReady(0);
    case 'turned-off':
      ctx.out('The archive was turned off during the setup.\n');
      return { ...notReady(1), turnedOff: true };
    case 'ready':
    case 'failed': {
      const runStatus = result.run ? showRun(ctx, result.run) : 1;
      const status = result.kind === 'failed'
        ? problem(ctx, `Archive setup stopped for ${echo(project.value.root)} (${echo(result.code)}).`)
        : runStatus;
      const doctor = result.run && ctx.setup.diagnoseArchiveProject(ctx.dir, project.value);
      showExecutableIssue(ctx, doctor?.executableIssue);
      const setupReady = doctor?.run.status === 0 && doctor.archiveSetup === 'ok';
      if (doctor?.lessonsOff && options.showLessonsNotice) ctx.out(`${LESSONS_OFF}\n`);
      if (doctor && !setupReady && (doctor.lessonsOff || ctx.runtime.isWindows())) showRun(ctx, doctor.run);
      if (status !== 0 || !setupReady || doctor.executableIssue !== undefined) {
        return notReady(status);
      }
      return { kind: 'ready', status };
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

interface ArchiveStorePath {
  readonly path: string;
  readonly active: boolean;
}

type ArchiveStoreScan<T extends ArchiveStorePath> = readonly T[] & { readonly problem?: string };

function windowsArchiveStorePaths(folder: string, key: string): ArchiveStoreScan<ArchiveStorePath> {
  const unavailable: ArchiveStoreScan<never> = Object.assign([], { problem: `The archive store folder cannot be checked: ${echo(folder)}.` });
  const stores: ArchiveStorePath[] = [];
  try {
    const ready = inspectArchiveProjectPath(key) === 'ready';
    const lib = loadProjectConfigLib();
    const anchor = lib.ok && ready ? lib.value.readBoundedRegularFile(join(key, 'archive-anchor'), 38, false) : undefined;
    const id = anchor?.kind === 'ok' ? anchor.bytes.toString('utf8').replace(/\r?\n$/u, '') : undefined;
    if (ready && anchor?.kind !== 'absent' && (id === undefined || !STORE_ID.test(id))) {
      Object.assign(stores, { problem: `The active archive store cannot be checked: ${echo(folder)}.` });
    }
    const local = dirname(dirname(folder));
    for (const dir of [dirname(local), local, dirname(folder), folder]) {
      const stat = lstatSync(dir, IF_ABSENT);
      if (!stat?.isDirectory()) return stat === undefined ? stores : unavailable;
    }
    const list = opendirSync(folder);
    try {
      for (let i = 0; i < MAX_KEY_ENTRIES; i++) {
        const entry = list.readSync();
        if (entry === null) return stores;
        if (STORE_ID.test(entry.name) && entry.isDirectory()) stores.push({ path: join(folder, entry.name), active: entry.name === id });
      }
      return list.readSync() === null ? stores : unavailable;
    } finally { list.closeSync(); }
  } catch { return unavailable; }
}

function retainedArchiveStorePaths(project: ArchiveProject, runtime: ArchiveRuntimeModule): ArchiveStoreScan<ArchiveStorePath> {
  if (runtime.isWindows()) return windowsArchiveStorePaths(runtime.windowsArchiveKeyFolder(project.key, homedir()), project.key);
  const active = join(project.key, 'archive-store');
  const legacy = join(project.root, '.archive');
  const stores: ArchiveStorePath[] = [];
  try {
    if (lstatSync(active, IF_ABSENT)?.isDirectory()) stores.push({ path: active, active: true });
  } catch { /* The active store path cannot be checked. */ }
  if (isLegacyArchiveStore(legacy)) stores.push({ path: legacy, active: stores.length === 0 });
  return stores;
}

export interface RetainedArchiveStore extends ArchiveStorePath {
  readonly size: string;
}

export function retainedArchiveStores(project: ArchiveProject, runtime: ArchiveRuntimeModule, firstOnly = false): ArchiveStoreScan<RetainedArchiveStore> {
  const paths = retainedArchiveStorePaths(project, runtime);
  return Object.assign(paths.map((store, i) => ({ ...store, size: firstOnly && i > 0 ? '' : measureStore(store.path) })), { problem: paths.problem });
}

export function goneWindowsArchiveStores(project: ArchiveProject, runtime: ArchiveRuntimeModule): string | undefined {
  if (!runtime.isWindows()) return undefined;
  const stores = retainedArchiveStores(project, runtime);
  if (stores.problem) return `The project folder is not there.\n${stores.problem}`;
  if (stores.length === 0) return undefined;
  return ['The project folder is not there.', ...stores.map(store => `The store stays: ${formatArchiveStore(store)}.`),
    `To remove the stores, delete ${echo(runtime.windowsArchiveKeyFolder(project.key, homedir()))} by hand.`].join('\n');
}

export function formatArchiveStore(store: RetainedArchiveStore): string {
  return `${echo(store.path)}, ${store.size}`;
}

export function formatArchivePurgeStore(store: RetainedArchiveStore): string {
  return `${store.active ? 'Store for this purge' : 'Older store that stays'}: ${formatArchiveStore(store)}.`;
}

function storeStaysAfterDisable(store: RetainedArchiveStore, windows: boolean): string {
  const retention = windows ? WINDOWS_STORE_RETENTION : 'Deletion of the clone deletes it too.';
  const removal = windows && !store.active ? 'delete this folder by hand.' : 'run in that project: devflow archive --purge --project';
  return `The store stays: ${formatArchiveStore(store)}. ${retention} To delete it, ${removal}`;
}

/** The off holds without a usable bundle too, so a later repair does not start the storage again. */
function purgeByHand(ctx: ArchiveContext, project: ArchiveProject): 1 {
  const change = ctx.consent.projectOff(ctx.dir, project.key);
  // An invalid consent file already reads as no for each project.
  if (!change.ok && change.error !== 'INVALID_CONSENT') showChange(ctx, change);
  const stores = retainedArchiveStorePaths(project, ctx.runtime);
  if (stores.problem) return problem(ctx, stores.problem);
  const paths = stores.map(store => store.path);
  if (ctx.runtime.isWindows()) {
    const [first] = paths;
    if (first === undefined) return problem(ctx, 'The archive is not installed. No archive store was found.');
    return problem(ctx, `The archive is not installed. Delete the folder at ${echo(dirname(first))} by hand.\nThis deletes each store in the folder: ${paths.map(echo).join(' and ')}.`);
  }
  const destinations = paths.length === 0 ? [join(project.key, 'archive-store')] : paths;
  const store = destinations.length === 1 ? 'the store' : 'the stores';
  return problem(ctx, `The archive is not installed; delete ${store} at ${destinations.map(echo).join(' and ')} by hand.`);
}

export interface ArchiveDisableOptions {
  readonly purgeProjects?: ReadonlyMap<string, string>;
  readonly offNotice?: { readonly reason?: string };
  /** Full uninstall sets this. It replaces the line for a store that stays. */
  readonly retainedStoreMessage?: (store: RetainedArchiveStore) => string;
  /** With this message, a project folder that does not exist is no failure. */
  readonly goneProjectMessage?: (root: string) => string;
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
export function archiveStoreExists(key: string, runtime: ArchiveRuntimeModule, named?: string): boolean {
  if (inspectArchiveProjectPath(key) !== 'ready') return false;
  const stores = retainedArchiveStorePaths({ key, root: dirname(key) }, runtime);
  return (stores.problem !== undefined && named === undefined) || stores.some(store => named === undefined ||
    (store.active && (!runtime.isWindows() || store.path === named)));
}

export function archivePurgeChange(key: string, runtime: ArchiveRuntimeModule, named?: string): string | undefined {
  return runtime.isWindows() && (named === undefined || !archiveStoreExists(key, runtime, named)) ? PURGE_CHANGED : undefined;
}

export const ARCHIVE_CODE = 'devflow-archive-code';

/** The next session reads this notice before it can check project consent. */
export function clearArchiveNotice(key: string): boolean {
  try {
    const file = join(key, ARCHIVE_CODE);
    if (lstatSync(file, IF_ABSENT)?.isFile()) unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

function cleanup(ctx: ArchiveContext, key: string, purge: boolean, options: ArchiveDisableOptions): number {
  const root = dirname(key);
  const pathState = inspectArchiveProjectPath(key);
  if (pathState === 'gone') {
    const stores = goneWindowsArchiveStores({ key, root }, ctx.runtime);
    if (stores !== undefined && options.goneProjectMessage === undefined) return problem(ctx, stores);
    if (options.goneProjectMessage !== undefined) {
      ctx.out(`${stores ?? options.goneProjectMessage(root)}\n`);
      return 0;
    }
  }
  if (pathState === 'gone' || pathState === 'missing') return problem(ctx, `Archive cleanup could not find the project at ${echo(root)}.`);
  if (pathState !== 'ready') return problem(ctx, `Archive cleanup could not check the project at ${echo(root)}.`);
  const project = ctx.setup.resolveArchiveProject(root);
  if (!project.ok) return problem(ctx, `Archive cleanup stopped for ${echo(root)} (${project.error}).`);
  if (project.value.key !== key) return problem(ctx, `Archive cleanup refused a different project at ${echo(root)}.`);
  // Full uninstall clears these notices together after every project succeeds.
  if (!options.retainedStoreMessage && !clearArchiveNotice(key)) {
    ctx.error(`Could not clear the archive notice for ${echo(root)}.\n`);
  }
  const changed = purge && archivePurgeChange(key, ctx.runtime, options.purgeProjects?.get(key));
  if (changed) return problem(ctx, changed);
  const run = ctx.setup.uninstallArchiveProject(ctx.dir, project.value, purge);
  const stores = retainedArchiveStores(project.value, ctx.runtime);
  // A project can have a consent entry without a store, for example after purge.
  if (stores.problem) ctx.out(`${stores.problem}\n`);
  const windows = ctx.runtime.isWindows();
  const inactive = !purge && run.code === 'NOT_ACTIVE' && (windows ? !stores.problem && !stores.some(store => store.active) : stores.length === 0);
  if (inactive && stores.length === 0) {
    if (options.retainedStoreMessage !== undefined) showRun(ctx, run);
    return 0;
  }
  showRun(ctx, run);
  for (const store of stores) ctx.out(`${options.retainedStoreMessage?.(store) ?? storeStaysAfterDisable(store, windows)}\n`);
  if (inactive || run.status === 0) return 0;
  if (run.code === 'NO_ANSWER') checkSelectedBundle(ctx);
  return problem(ctx, `Archive cleanup stopped for ${echo(root)} (${run.code ?? 'ARCHIVE_CALL_FAILED'}).`);
}

/** Record off first. Keep consent and scripts available for every cleanup call. */
export function disableArchive(
  ctx: ArchiveContext, project?: ArchiveProject, purge = false, options: ArchiveDisableOptions = {},
): number {
  if (purge && project && selectedBundleProblem(ctx) !== undefined) return purgeByHand(ctx, project);
  if (!checkArchiveLocation(ctx)) return 1;
  const change = project ? ctx.consent.projectOff(ctx.dir, project.key) : ctx.consent.machineOff(ctx.dir);
  if (!showChange(ctx, change)) return 1;
  if (options.offNotice !== undefined) {
    const { reason } = options.offNotice;
    if (change.value.changed) ctx.out(`${reason === undefined ? '' : `${reason} `}The archive is off. The stores stay.\n`);
    else if (reason !== undefined) ctx.error(`${reason}\n`);
  }
  return cleanDisabledArchiveProjects(ctx, options, project, purge);
}

/** Clean project hooks and stores after the caller records off. */
export function cleanDisabledArchiveProjects(
  ctx: ArchiveContext, options: ArchiveDisableOptions, project?: ArchiveProject, purge = false,
): number {
  if (!checkLinks(ctx)) return 1;
  const projects = ctx.consent.listProjects(ctx.dir);
  if (!projects.ok) return problem(ctx, `Could not list archive projects (${projects.error}).`);
  if (project && !purge && !projects.value.some(([key]) => key === project.key)) {
    const selected = ctx.consent.readConsent(ctx.dir);
    if (selected.ok && selected.value.kind === 'missing') {
      ctx.out('Nothing changed: the archive is not set up on this computer. If you turn it on later, run this command again to keep this project off.\n');
    }
    return 0;
  }
  let status = 0;
  // The consent file bounds the number of projects. A failure does not stop the loop.
  for (const key of project ? [project.key] : projects.value.map(([listed]) => listed)) {
    const named = options.purgeProjects?.get(key);
    const purgeProject = purge || (named !== undefined && (ctx.runtime.isWindows() || archiveStoreExists(key, ctx.runtime, named)));
    if (cleanup(ctx, key, purgeProject, options) !== 0) status = 1;
  }
  if (project || projects.value.length > 0) ctx.out(`${OLD_ENTRIES_STAY}\n`);
  return status;
}

function status(ctx: ArchiveContext, projectOnly: boolean): number {
  if (!checkLinks(ctx)) return 1;
  const selected = ctx.consent.readConsent(ctx.dir);
  if (!selected.ok) return problem(ctx, 'The archive consent file is invalid.');
  const project = ctx.setup.resolveArchiveProject(ctx.cwd);
  if (!projectOnly) ctx.out(`Archive machine switch: ${selected.value.kind === 'valid' && selected.value.consent.all ? 'on' : 'off'}\n`);
  if (selected.value.kind === 'valid') {
    for (const [key, entry] of Object.entries(selected.value.consent.projects)) {
      if (projectOnly && (!project.ok || key !== project.value.key)) continue;
      ctx.out(`${echo(key)}: ${entry.state}\n`);
      if (ctx.runtime.isWindows() && inspectArchiveProjectPath(key) === 'gone') {
        const stores = goneWindowsArchiveStores({ key, root: dirname(key) }, ctx.runtime);
        if (stores !== undefined) ctx.out(`${stores}\n`);
      }
    }
  }
  if (!project.ok) return projectOnly || project.error !== 'NO_PROJECT' ? noProject(ctx, project.error) : 0;
  if (selected.value.kind !== 'valid') { ctx.out('No archive bundle is selected.\n'); return 0; }
  if (!checkSelectedBundle(ctx)) return 1;
  const doctor = ctx.setup.diagnoseArchiveProject(ctx.dir, project.value);
  const doctorStatus = showRun(ctx, doctor.run);
  showExecutableIssue(ctx, doctor.executableIssue);
  if (doctor.lessonsOff) ctx.out(`${LESSONS_OFF}\n`);
  if (doctorStatus !== 0) return doctorStatus;
  if (doctor.run.stdout === '') return problem(ctx, 'The archive doctor did not answer (NO_ANSWER).');
  if (doctor.lessonsOff) return doctor.archiveSetup === 'ok' && doctor.executableIssue === undefined ? 0 : 1;
  return showRun(ctx, ctx.setup.runArchiveEntry(ctx.dir, project.value.root, ['curation', 'status']));
}

async function confirmPurge(ctx: ArchiveContext, project: ArchiveProject): Promise<number> {
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) return problem(ctx, 'The archive store stays. Purge needs a terminal and a typed yes.');
  const stores = retainedArchiveStores(project, ctx.runtime, !ctx.runtime.isWindows());
  const active = stores.find(store => store.active);
  if (active !== undefined) {
    ctx.out(`Store for this purge: ${formatArchiveStore(active)}. All worktrees of this clone share it.\n`);
  } else if (stores.length === 0 && !stores.problem) ctx.out('No archive store was found.\n');
  for (const store of stores) {
    if (store.active) continue;
    ctx.out(ctx.runtime.isWindows() ? `${formatArchivePurgeStore(store)}\n` : 'The older store in .archive/ stays.\n');
  }
  if (stores.problem) return problem(ctx, stores.problem);
  const input = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  const action = active === undefined ? 'continue archive cleanup' : 'delete the archive store';
  let yes = false;
  try { yes = await input.question(`To ${action}, type yes: `) === 'yes'; }
  catch { /* No answer. */ }
  finally { input.close(); }
  if (!yes) return problem(ctx, 'The archive store stays. Purge needs a terminal and a typed yes.');
  if (!ctx.runtime.isWindows()) return disableArchive(ctx, project, true);
  if (active !== undefined) return disableArchive(ctx, project, true, { purgeProjects: new Map([[project.key, active.path]]) });
  return selectedBundleProblem(ctx) === undefined ? disableArchive(ctx, project, false) : purgeByHand(ctx, project);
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
  if (action === '--enable') return (await enableArchive(ctx, { projectOnly, showLessonsNotice: true })).status;
  if (action === '--disable' && projectOnly && !checkArchiveLocation(ctx)) return 1;
  if (!projectOnly) return disableArchive(ctx);
  const project = ctx.setup.resolveArchiveProject(cwd);
  if (!project.ok) return noProject(ctx, project.error);
  if (action !== '--purge') return disableArchive(ctx, project.value);
  return confirmPurge(ctx, project.value);
}

export const archiveCommand = new Command('archive')
  .description('Set consent for the session archive or run an archive command')
  .argument('[command...]', 'Archive command and its arguments')
  .option('--enable', 'Enable the archive')
  .option('--disable', 'Disable the archive without deleting stores')
  .option('--status', 'Show consent and the current project status')
  .option('--project', 'Apply the operation to the current project only')
  .option('--purge', 'Delete the current project store after confirmation');
