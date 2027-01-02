import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { rewriteAgentFrontmatter } from '../../core/agent-frontmatter.js';
import { loadShippedAgentDefaults, readAgentMapping, resolveEffective } from '../../core/agent-models.js';
import { agentSourceDirs } from '../../core/assets.js';
import { machineSwitches } from '../../core/curation-variants.js';
import type { ManifestData } from '../../core/manifest.js';
import { WORKFLOW_FOLDERS, type WorkflowFolder } from '../../core/mds-variants.js';
import { createPathSet } from '../../core/path-set.js';
import { getPackageRoot } from '../../core/paths.js';
import { skillFolderName, skillNameOfFolder } from '../../core/plugins.js';
import { digestRegularFile, readRegularFileBytes } from '../../core/read-file-bytes.js';
import { RETIRED_SHIPPED, retiredPathSet } from '../../core/retired-shipped-names.js';
import { createBackupSession, DEFAULT_ENTRY_CAP, escapeName, MAX_INSTALL_COPY_BYTES, MAX_INSTALL_FILE_BYTES, MAX_WALK_DEPTH, type PrepassTarget } from './install-backup.js';
import { getInstallTarget } from './install-targets.js';
import { LEGACY_SKILL_NAMES } from './legacy.js';
import { judgeBareLegacySkill } from './legacy-sweep.js';
import { hashBytes } from './packaged-hashes.js';
import { installedPromptBytes } from './prompt-text.js';
import { loadShippedSet } from './shipped-set.js';

type UninstallGuard = (file: string, onError?: (code: string) => void) => Promise<boolean>;

type Options = {
  readonly scope: 'user' | 'local';
  readonly claudeDir: string;
  readonly devflowDir: string;
  readonly backupDevflowDir: string;
  readonly packageRoot: string;
  readonly hashes: ReadonlySet<string>;
  readonly manifest: ManifestData | null;
  readonly preview: boolean;
  readonly mayRead: UninstallGuard;
  readonly previewFilter?: (file: string) => boolean;
  /** Select exact paths relative to the Claude directory, with `/` separators. */
  readonly include?: (relative: string) => boolean;
  readonly workflowFolders?: readonly WorkflowFolder[];
  readonly chargeCopy?: (bytes: number) => boolean;
};

export type UninstallPlan = {
  readonly mayRead: UninstallGuard;
  readonly saveCopies: (guard?: UninstallGuard) => Promise<boolean>;
  readonly remove: (guard: UninstallGuard, wipe?: boolean) => Promise<boolean>;
  readonly lines: () => readonly string[];
  readonly backupRun: () => string | null;
  readonly wipePaths: readonly string[];
  readonly removalFolders: readonly string[];
  readonly wipeInventory: (userPaths: readonly string[], entryCap?: number) => Promise<string | null>;
  readonly removesAgent: (name: string) => boolean;
  readonly retiredAgentsRemoved: () => readonly string[];
};

type Result = { readonly ok: true; readonly plan: UninstallPlan } | { readonly ok: false; readonly reason: string };
const BACKUPS = '~/.devflow/install-backups';
const own = (file: string) => `${escapeName(file)} (kept: devflow did not install it)`;
const left = (file: string, reason: string) => `${escapeName(file)} (kept: ${reason})`;
const bareSkills = new Set(LEGACY_SKILL_NAMES.filter(name => !name.startsWith('devflow:')));
const retiredSkills = new Set(RETIRED_SHIPPED.skills.map(name => skillFolderName(name)));

function uninstallShippedSet(
  devflowDir: string, packageRoot: string, workflowFolders: readonly WorkflowFolder[],
  mayReadShadow: UninstallGuard, onUnreadableShadow: (folder: string) => void = () => {},
) {
  return loadShippedSet({ devflowDir, packageRoot, workflowFolders, mayReadShadow, onUnreadableShadow });
}

async function linkTargetAbsent(file: string): Promise<boolean> {
  return fs.stat(file).then(() => false, (error: NodeJS.ErrnoException) => error.code === 'ENOENT' || error.code === 'ENOTDIR');
}

/** Check for a shipped asset without treating personal files or folders as an install. */
export async function isDevFlowInstalled(
  claudeDir: string, devflowDir: string, mayRead: UninstallGuard = async () => true,
): Promise<boolean> {
  const shipped = await uninstallShippedSet(devflowDir, getPackageRoot(), WORKFLOW_FOLDERS, mayRead);
  if (!shipped.ok) return false;
  const paths = createPathSet([
    ...shipped.shipped.files, ...retiredPathSet().files,
    ...[...retiredSkills, ...bareSkills].map(name => `skills/${name}/SKILL.md`),
    ...[...bareSkills].map(name => `skills/devflow/${name}/SKILL.md`),
  ]);
  let remaining = DEFAULT_ENTRY_CAP;
  const scan = async (relative: string): Promise<boolean> => {
    const folder = path.join(claudeDir, relative);
    if (remaining === 0 || !await mayRead(folder)) return false;
    const dir = await fs.opendir(folder).catch(() => null);
    if (dir === null) return false;
    try {
      for (; remaining > 0;) {
        remaining--;
        const entry = await dir.read();
        if (entry === null) return false;
        const child = `${relative}/${entry.name}`;
        if (entry.isDirectory() && paths.holds(child) && await scan(child)) return true;
        if (!paths.files.has(child) || !(entry.isFile() || entry.isSymbolicLink())) continue;
        const file = path.join(folder, entry.name);
        if (!await mayRead(file) || (entry.isSymbolicLink() && await linkTargetAbsent(file))) continue;
        const name = path.basename(folder);
        if (relative !== `skills/${name}` || !bareSkills.has(name) || await judgeBareLegacySkill(folder, name) === 'devflow') return true;
      }
    } catch { /* absent or unreadable */ }
    finally { await dir.close().catch(() => {}); }
    return false;
  };
  return await scan('commands/devflow') || await scan('agents/devflow') || await scan('skills');
}

async function savedAgentHashes(opts: Options): Promise<(file: string, digest: string) => Promise<boolean>> {
  const mappingPath = path.join(opts.devflowDir, 'agent-models.json');
  if (!await opts.mayRead(mappingPath)) return async () => false;
  const mapping = await readAgentMapping(opts.devflowDir);
  if (!mapping.ok) return async () => false;
  const dirs = agentSourceDirs(opts.packageRoot, opts.manifest === null ? undefined : machineSwitches(opts.manifest.features));
  let defaults: ReturnType<typeof loadShippedAgentDefaults> | undefined;
  return async (file, digest) => {
    if (path.dirname(file) !== getInstallTarget(opts.claudeDir).agentsDir) return false;
    const name = path.basename(file, '.md');
    if (!Object.hasOwn(mapping.value.agents, name)) return false;
    for (const dir of dirs) {
      const source = path.join(dir, path.basename(file));
      const read = await readRegularFileBytes(source, MAX_INSTALL_FILE_BYTES);
      if (!read.ok) {
        if (read.code === 'ENOENT') continue;
        return false;
      }
      const bytes = installedPromptBytes(source, read.bytes);
      const shipped = await (defaults ??= loadShippedAgentDefaults(dirs));
      for (const proxyEnabled of [false, true]) {
        const { model, provider, effort } = resolveEffective(name, mapping.value, shipped, proxyEnabled);
        if (model === undefined) continue;
        const rendered = rewriteAgentFrontmatter(bytes.toString('utf8'), { model, provider, effort: effort ?? null });
        if (rendered.ok && hashBytes(Buffer.from(rendered.value.content)) === digest) return true;
      }
      return false;
    }
    return false;
  };
}

/** Plan one scope without a write. The same plan applies in preview mode. */
export async function planUninstall(opts: Options, report: (line: string, level?: 'info' | 'error') => void): Promise<Result> {
  const { claudeDir, devflowDir, mayRead, preview, previewFilter, include } = opts;
  const workflowFolders = opts.workflowFolders ?? WORKFLOW_FOLDERS;
  const notes = new Map<string, string>();
  let failed: string | undefined;
  const cannotRemove = (file: string) => {
    failed = file;
    notes.set(file, `${escapeName(file)} (failed: could not remove it)`);
  };
  const { agentsDir } = getInstallTarget(claudeDir);
  const shipped = await uninstallShippedSet(devflowDir, opts.packageRoot, workflowFolders, mayRead,
    folder => notes.set(folder, left(folder, 'could not read the shadow')));
  if (!shipped.ok) return { ok: false, reason: `Could not read the package: ${shipped.reason}` };
  const session = createBackupSession({
    ...opts, keep: true, now: () => new Date(), bytes: randomBytes, shipped: shipped.shipped,
    retired: createPathSet([...retiredPathSet().files, 'rules/devflow/commands.md']),
  });
  const folders: PrepassTarget[] = [];
  const whole: string[] = [];
  const links: string[] = [];
  const flatWorkflowCommands = new Set(workflowFolders.map(({ name }) => `commands/devflow/${name}.md`));
  const addFolder = async (folder: string, legacy = false, bare?: string, namespace?: string): Promise<void> => {
    if (!await mayRead(folder, () => { failed = folder; })) return;
    const stat = await fs.lstat(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') failed = folder;
      return null;
    });
    if (stat === null) return;
    if (bare !== undefined) {
      if (!await mayRead(path.join(folder, 'SKILL.md'))) return;
      const verdict = await judgeBareLegacySkill(folder, bare);
      if (verdict === 'devflow') whole.push(folder);
      else if (verdict !== 'absent') notes.set(folder, left(folder, verdict === 'other'
        ? 'devflow did not make this folder' : 'devflow could not tell if it made this folder'));
    } else if (stat.isSymbolicLink() && opts.scope === 'user' && opts.include === undefined) {
      links.push(folder);
    } else if (!stat.isDirectory()) {
      notes.set(folder, own(folder));
    } else if (legacy) {
      whole.push(folder);
    } else {
      folders.push({ folder, include: namespace === undefined || include === undefined ? undefined : (rel, kind) => {
        const logical = `${namespace}/${rel}`;
        const verdict = session.classify(logical, kind);
        if (logical === 'rules/devflow/commands.md') return include(logical);
        return verdict !== 'junk' && (include(logical) || flatWorkflowCommands.has(logical) || verdict !== 'shipped');
      } });
    }
  };
  for (const kind of ['commands', 'agents', 'rules']) {
    await addFolder(path.join(claudeDir, kind, 'devflow'), false, undefined, `${kind}/devflow`);
  }
  const skills = path.join(claudeDir, 'skills');
  if (await mayRead(skills, () => { failed = skills; })) {
    let names: string[] = [];
    try {
      const dir = await fs.opendir(skills);
      try {
        for (let n = 0; n <= DEFAULT_ENTRY_CAP; n++) {
          const entry = await dir.read();
          if (entry === null) break;
          names.push(entry.name);
        }
      } finally {
        await dir.close();
      }
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'ENOTDIR') notes.set(skills, own(skills));
      else if (code !== 'ENOENT') failed = skills;
      names = [];
    }
    if (names.length > DEFAULT_ENTRY_CAP) notes.set(skills, left(skills, 'too many entries'));
    else for (const name of names.sort()) {
      const folder = path.join(skills, name);
      const logical = `skills/${name}`;
      const prefixed = skillNameOfFolder(name) !== null;
      if (shipped.shipped.holds(logical)) {
        if (include === undefined || include(logical)) await addFolder(folder);
      } else if ((prefixed || include === undefined) && (name === 'devflow' || retiredSkills.has(name))) {
        await addFolder(folder, true);
      } else if (include === undefined && bareSkills.has(name)) {
        await addFolder(folder, false, name);
      } else if ((prefixed || (include === undefined && name.endsWith('.old'))) && await mayRead(folder)) {
        notes.set(folder, own(folder));
      }
    }
  }

  const scanned = await session.prepass(folders);
  failed ??= scanned.failures.find(({ reason }) => reason !== 'linked-ancestor')?.path;
  if (failed !== undefined) return { ok: false, reason: `Could not check ${failed}` };
  const records = session.snapshot().records;
  if (records === undefined) return { ok: false, reason: 'Could not list files for removal' };
  const listedLinks = new Set(records.filter(entry => entry.kind === 'link' && entry.action === 'remove').map(entry => entry.path));
  const expected = await savedAgentHashes(opts);
  const checked = new Map<string, { digest: string; copy: boolean }>();
  const agents = new Set<string>();
  async function read(file: string) {
    let refusal = 'changed-since-scan';
    if (!await mayRead(file, code => { refusal = code; })) return { ok: false, code: refusal } as const;
    const code = await session.listedReadRefusal(file);
    return code === null ? readRegularFileBytes(file, MAX_INSTALL_FILE_BYTES, { noFollow: true }) : { ok: false, code } as const;
  }
  for (const entry of records) {
    if (entry.kind !== 'file' || entry.action !== 'remove' || path.basename(entry.path) === '.DS_Store') continue;
    if (path.dirname(entry.path) === agentsDir) agents.add(entry.path);
    const result = await read(entry.path);
    if (!result.ok) {
      if (result.code === 'ENOENT') continue;
      if (result.code !== 'changed-since-scan') {
        return { ok: false, reason: `Could not read ${entry.path} (${result.code})` };
      }
      notes.set(entry.path, left(entry.path, 'could not read it'));
      continue;
    }
    const digest = hashBytes(result.bytes);
    checked.set(entry.path, { digest, copy: !opts.hashes.has(digest) && !await expected(entry.path, digest) });
  }

  const changed = new Set([...checked].filter(([, entry]) => entry.copy).map(([file]) => file));
  const wipePaths = [...changed, ...whole].sort();

  async function wipeInventory(userPaths: readonly string[], entryCap = DEFAULT_ENTRY_CAP): Promise<string | null> {
    const cap = Math.min(entryCap, DEFAULT_ENTRY_CAP);
    if (!Number.isSafeInteger(cap) || cap < 1 || wipePaths.length > cap) return null;
    const entries: string[] = [];
    async function visit(file: string, depth: number, optional = false): Promise<boolean> {
      const stat = await fs.lstat(file, { bigint: true }).catch((error: NodeJS.ErrnoException) =>
        optional && error.code === 'ENOENT' ? null : undefined);
      if (stat === null) return true;
      if (stat === undefined || depth > MAX_WALK_DEPTH || entries.length >= cap) return false;
      let detail = '';
      if (stat.isSymbolicLink()) detail = await fs.readlink(file);
      else if (changed.has(file)) {
        if (!stat.isFile()) return false;
        const result = await read(file);
        if (!result.ok) return false;
        detail = hashBytes(result.bytes);
      } else if (stat.isFile()) {
        const result = await digestRegularFile(file);
        if (!result.ok) return false;
        detail = result.digest;
      }
      entries.push(JSON.stringify([file, String(stat.mode), String(stat.size), String(stat.mtimeNs), detail]));
      if (!stat.isDirectory()) return true;
      const dir = await fs.opendir(file);
      try {
        for (let i = 0; i <= cap; i++) {
          const child = await dir.read();
          if (child === null) return true;
          if (!await visit(path.join(file, child.name), depth + 1)) return false;
        }
        return false;
      } finally {
        await dir.close();
      }
    }
    try {
      for (const file of wipePaths) if (!await visit(file, 0)) return null;
      for (const file of userPaths) if (!await visit(file, 0, true)) return null;
      return JSON.stringify(entries.sort());
    } catch {
      return null;
    }
  }

  const savedCopies = new Set<string>();
  let copiedBytes = 0;
  const chargeCopy = opts.chargeCopy ?? ((size: number) => (copiedBytes += size) <= MAX_INSTALL_COPY_BYTES);
  const saveCopies = async (guard?: UninstallGuard): Promise<boolean> => {
    for (const [file, { digest, copy }] of checked) {
      if (!copy || savedCopies.has(file) || await guard?.(file) === false) continue;
      const source = await read(file);
      if (!source.ok) {
        if (source.code === 'ENOENT') continue;
        report(`Could not read ${escapeName(file)} (${source.code}). Nothing was removed.`, 'error');
        return false;
      }
      const { bytes } = source;
      if (hashBytes(bytes) !== digest) {
        notes.set(file, left(file, 'it changed during uninstall'));
        continue;
      }
      if (!chargeCopy(bytes.length)) {
        report(`Could not save ${escapeName(file)}: copy size limit. Nothing was removed.`, 'error');
        return false;
      }
      const result = await session.copyChanged(file, bytes);
      if (!result.ok) {
        report(`Could not save ${escapeName(file)} in ${escapeName(result.path)} (${result.code}). Nothing was removed.`, 'error');
        return false;
      }
      savedCopies.add(file);
    }
    return true;
  };

  const remove = async (guard: UninstallGuard, wipe = false): Promise<boolean> => {
    const danglingLinks = new Set<string>();
    for (const file of [...links, ...listedLinks]) {
      if (await guard(file) && await linkTargetAbsent(file)) {
        notes.set(file, left(file, 'its target is absent'));
        danglingLinks.add(file);
      }
    }
    const mayRemove = async (file: string) => await guard(file, () => cannotRemove(file)) && !danglingLinks.has(file);
    for (const folder of links) {
      if (await mayRemove(folder)) await session.removeExact(folder, true);
    }
    for (const { folder } of folders) {
      await session.removeListed(folder, async file => {
        const wanted = checked.get(file);
        const result = await read(file);
        if (!result.ok || hashBytes(result.bytes) !== wanted?.digest) {
          if (!result.ok && result.code !== 'changed-since-scan' && result.code !== 'ENOENT') cannotRemove(file);
          if (!notes.has(file)) notes.set(file, left(file, 'it changed during uninstall'));
          return false;
        }
        return wipe || !wanted.copy || savedCopies.has(file);
      }, mayRemove);
    }
    for (const folder of whole) {
      if (!await mayRemove(folder)) continue;
      const name = path.basename(folder);
      if (bareSkills.has(name) && (!await mayRemove(path.join(folder, 'SKILL.md')) ||
          await judgeBareLegacySkill(folder, name) !== 'devflow')) {
        notes.set(folder, left(folder, 'it changed during uninstall'));
        continue;
      }
      if ((await session.moveWhole(folder)).status === 'kept') cannotRemove(folder);
    }
    for (const { path, action } of session.snapshot().failures) if (action === 'remove') cannotRemove(path);
    if (!preview) {
      const snap = session.snapshot();
      const saved = [...snap.copied, ...(wipe ? [] : snap.moved)];
      if (saved.length > 0 && snap.runFolder !== null) {
        report(`Files saved in ${escapeName(snap.runFolder)}:`);
        for (const { original } of saved) report(`  ${escapeName(original)}`);
      }
      for (const line of lines(true)) report(line);
    }
    return failed === undefined;
  };

  function lines(keptOnly = false): string[] {
    const result = new Map(notes);
    const snap = session.snapshot();
    for (const { folder } of snap.capHits) result.set(folder, left(folder, 'too many entries'));
    const selectedRoots = new Set(include === undefined ? [] : folders.map(({ folder }) => folder));
    for (const entry of snap.records ?? []) {
      if (result.has(entry.path)) continue;
      if (entry.action === 'keep') {
        if (!selectedRoots.has(entry.path)) result.set(entry.path, own(entry.path));
      } else if (entry.action === 'failed') result.set(entry.path, left(entry.path, 'could not check or remove it'));
      else if (!keptOnly) result.set(entry.path, entry.action === 'copy-remove'
        ? `${escapeName(entry.path)} (${whole.includes(entry.path) ? `moves to ${BACKUPS}` : `a copy goes to ${BACKUPS}: it differs from this version`})`
        : escapeName(entry.path));
    }
    return [...result].filter(([file]) => previewFilter?.(file) !== false)
      .sort(([a], [b]) => a.localeCompare(b)).map(([, line]) => line);
  }

  return { ok: true, plan: {
    mayRead: previewFilter === undefined ? mayRead : async file => previewFilter(file) && mayRead(file),
    saveCopies, remove, lines, wipePaths, wipeInventory, backupRun: () => session.snapshot().runFolder,
    removalFolders: [...whole, ...records.filter(entry => entry.kind === 'directory' &&
      (entry.action === 'remove' || entry.action === 'copy-remove')).map(entry => entry.path)],
    removesAgent: name => agents.has(path.join(agentsDir, `${name}.md`)),
    retiredAgentsRemoved: () => session.snapshot().retiredRemoved
      .filter(file => path.dirname(file) === agentsDir).map(file => path.basename(file, '.md')),
  } };
}
