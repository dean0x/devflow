/**
 * What devflow 3 left in a project: the folders with old entries and the files with raw turns.
 *
 * It names paths only. It reads no file content, follows no symbolic link and writes nothing.
 */

import { lstat, opendir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { runGit, type GitRunResult } from './git.js';
import { CURATION_DIR_NAME, getMemoryDir, LEGACY_NAMES } from './project-paths.js';
import { isSameLocation } from './same-location.js';
import { loadTrackedAreas, type TrackedAreasModule } from './tracked-areas.js';

/** The two ledger folders, in the order the session archive reads them. */
const LEDGER_FOLDERS = [CURATION_DIR_NAME, LEGACY_NAMES.folder] as const;
const ENTRY_FILES = ['decisions.md', 'pitfalls.md'] as const;
/** The session archive refuses a larger entry file. */
const MAX_ENTRY_BYTES = 1024 * 1024;

/** The queue of captured turns, its claimed batch, and each file a queue step left beside them. */
const RAW_TURN_FILE = new RegExp(
  '^\\.pending-turns\\.(?:' +
  'jsonl(?:\\.overflow-.+|\\.tmp\\.\\d+)?' +
  '|rejected\\.jsonl' +
  '|processing(?:\\.claimed|\\.merge|\\.tmp\\.\\d+)?' +
  '|(?:jsonl|processing)\\.(?:merging|swept)-.+' +
  ')$',
  's',
);

const MAX_FOLDER_ENTRIES = 10_000;
const GIT_TIMEOUT_MS = 5_000;
const GIT_MAX_BUFFER = 1024 * 1024;
const PATH_FORMAT = '--path-format=absolute';

export interface OldProjectData {
  /** The main checkout of this project. */
  readonly mainRoot: string;
  /** The folders that hold old entries. */
  readonly entryFolders: readonly string[];
  /**
   * The one folder of `entryFolders` that the session archive reads, if any. Null in a worktree
   * of a bare repository and with Git before 2.31.
   */
  readonly archiveFolder: string | null;
  readonly rawTurnFiles: readonly string[];
}

interface Checkouts {
  readonly top: string;
  readonly main: string;
  /** False in a worktree of a bare repository and with Git before 2.31. */
  readonly archiveCanRead: boolean;
}

interface Git {
  readonly env: NodeJS.ProcessEnv;
  readonly judge: TrackedAreasModule['judgeTrackedAreas'];
}

function runIn(git: Git, cwd: string, args: readonly string[]): Promise<GitRunResult> {
  return runGit(args, { cwd, env: git.env, timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER });
}

/** This checkout and the main one, or null when git does not give them. */
async function findCheckouts(git: Git, cwd: string): Promise<Checkouts | null> {
  const here = await runIn(git, cwd, ['rev-parse', PATH_FORMAT, '--show-toplevel', '--absolute-git-dir', '--git-common-dir']);
  if (here.status !== 0) return null;
  const lines = here.stdout.replace(/\n$/u, '').split('\n');
  // Git before 2.31 prints the unknown option back. Version 3 then kept its data in this checkout.
  if (lines[0] === PATH_FORMAT) {
    const [, echoedTop] = lines;
    return lines.length === 4 && isAbsolute(echoedTop) ? { top: echoedTop, main: echoedTop, archiveCanRead: false } : null;
  }
  const [top, gitDir, commonDir, ...extra] = lines;
  if (!top || !gitDir || !commonDir || extra.length !== 0) return null;
  if (gitDir === commonDir) return { top, main: top, archiveCanRead: true };

  const list = await runIn(git, cwd, ['-c', 'core.fsmonitor=false', 'worktree', 'list', '--porcelain']);
  if (list.status !== 0) return null;
  const [first, second] = list.stdout.split('\n');
  // A path with a line break gives neither line here. A bare repository has no main checkout: the
  // first line names the folder that holds a bare `.git`, or else the bare folder itself.
  const bare = second === 'bare';
  if (!first?.startsWith('worktree ') || !(bare || second?.startsWith('HEAD '))) return null;
  return { top, main: first.slice('worktree '.length), archiveCanRead: !bare };
}

async function statNoLink(target: string) {
  try {
    return await lstat(target);
  } catch {
    return null;
  }
}

/** A real folder `<root>/.devflow`: nothing below a link is looked at. */
async function hasDataRoot(root: string): Promise<boolean> {
  return (await statNoLink(join(root, '.devflow')))?.isDirectory() === true;
}

/**
 * True only when nothing is at `<root>/.devflow`. A link, a file or a failed check is not that:
 * the session archive reads no other checkout then.
 */
async function lacksDataRoot(root: string): Promise<boolean> {
  try {
    await lstat(join(root, '.devflow'));
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

async function folderNames(folder: string): Promise<string[]> {
  const names: string[] = [];
  try {
    const listing = await opendir(folder);
    // Leaving the loop closes the folder.
    for await (const entry of listing) {
      names.push(entry.name);
      if (names.length === MAX_FOLDER_ENTRIES) break;
    }
  } catch {
    return [];
  }
  return names.sort();
}

/** The ledger folders and the backup folders of `root` that are real folders. */
async function oldFolders(root: string): Promise<string[]> {
  if (!await hasDataRoot(root)) return [];
  const data = join(root, '.devflow');
  const backups = (await folderNames(data)).filter(name => name.startsWith(LEGACY_NAMES.backupPrefix));
  const folders = [...LEDGER_FOLDERS, ...backups].map(name => join(data, name));
  const real = await Promise.all(folders.map(async folder => (await statNoLink(folder))?.isDirectory() === true));
  return folders.filter((_, index) => real[index]);
}

async function hasEntries(folder: string): Promise<boolean> {
  const files = await Promise.all(ENTRY_FILES.map(name => statNoLink(join(folder, name))));
  return files.some(file => file?.isFile() === true);
}

async function isUntracked(git: Git, root: string, name: string): Promise<boolean> {
  const result = await runIn(git, root, [
    '--no-literal-pathspecs', '-c', 'core.fsmonitor=false', 'ls-files', '-z', '--', `:(icase,literal).devflow/${name}`,
  ]);
  return git.judge(result).answer === 'untracked';
}

/**
 * The ledger folder the session archive reads: the first one that holds entries. A folder it
 * can not use (a link, a tracked folder, an unusual entry file) ends its search.
 */
async function findArchiveFolder(git: Git, root: string): Promise<string | null> {
  if (!await hasDataRoot(root)) return null;
  for (const name of LEDGER_FOLDERS) {
    const folder = join(root, '.devflow', name);
    const stat = await statNoLink(folder);
    if (stat === null) continue;
    if (!stat.isDirectory() || !await isUntracked(git, root, name)) return null;
    const files = (await Promise.all(ENTRY_FILES.map(file => statNoLink(join(folder, file))))).filter(file => file !== null);
    if (files.some(file => !file.isFile() || file.size > MAX_ENTRY_BYTES)) return null;
    if (files.length > 0) return folder;
  }
  return null;
}

async function rawTurnFilesIn(folder: string): Promise<string[]> {
  const found: string[] = [];
  for (const name of (await folderNames(folder)).filter(entry => RAW_TURN_FILE.test(entry))) {
    const file = join(folder, name);
    if ((await statNoLink(file))?.isFile() === true) found.push(file);
  }
  return found;
}

/**
 * Look for old data. The ledger folders are those of the main checkout, or of this one when the
 * main checkout has no `.devflow/`. The memory folder is that of this checkout. In a worktree of a
 * bare repository, the folder that holds a bare `.git` counts as the main checkout. With Git before
 * 2.31, this checkout does. The session archive reads no folder in these two cases.
 * Null when `cwd` is in no project: no git answer, or a repository at the home folder.
 */
export async function findOldProjectData(cwd: string, homeDir: string): Promise<OldProjectData | null> {
  const areas = loadTrackedAreas();
  if (!areas.ok) return null;
  const git: Git = { env: areas.value.gitEnvWithoutRedirects(process.env), judge: areas.value.judgeTrackedAreas };
  const checkouts = await findCheckouts(git, cwd);
  if (checkouts === null) return null;
  const { top, main, archiveCanRead } = checkouts;
  if (await isSameLocation(top, homeDir) || await isSameLocation(main, homeDir)) return null;

  const ledgerRoot = await lacksDataRoot(main) ? top : main;
  const folders = await oldFolders(ledgerRoot);
  const withEntries = await Promise.all(folders.map(hasEntries));
  const memory = await hasDataRoot(top) && (await statNoLink(getMemoryDir(top)))?.isDirectory() === true
    ? [getMemoryDir(top)]
    : [];
  const rawTurnFiles = (await Promise.all([...folders, ...memory].map(rawTurnFilesIn))).flat();
  return {
    mainRoot: main,
    entryFolders: folders.filter((_, index) => withEntries[index]),
    archiveFolder: archiveCanRead ? await findArchiveFolder(git, ledgerRoot) : null,
    rawTurnFiles,
  };
}
