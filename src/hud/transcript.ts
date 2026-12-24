import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { MAX_TTL_MS, hudCacheDir, readCache, writeCache } from '../core/cache.js';
import type { TranscriptData } from './types.js';

/**
 * The most transcript bytes one draw reads: four windows of 8 MiB, about 30 ms in all from
 * the page cache.
 *
 * D-HUD-TRANSCRIPT-INCREMENTAL: a transcript only grows, for as long as its session lives, so
 * a draw reads only what was added since the last draw, and never more than this. The reader
 * saves its position and its totals for each session. When it is behind (a long session it
 * sees for the first time), the next draws read the rest. Until it reaches the end it
 * reports nothing, because a total from a part of the file is a false value.
 */
export const TRANSCRIPT_WINDOW_BYTES = 8 * 1024 * 1024;
const WINDOWS_PER_DRAW = 4;

/**
 * After this time, in ms, a draw starts no other window. On a slow disk it then still saves
 * its position before the limit of the part (PART_LIMIT_MS), and the next draw goes on there.
 */
const SCAN_BUDGET_MS = 300;

const MAX_SKILLS = 1000;
const MAX_SKILL_NAME_LENGTH = 256;
const NEWLINE = 0x0a;

/** Only a line that holds one of these can change a total. The rest is not parsed. */
const TOOL_NAMES: readonly Buffer[] = [Buffer.from('"Skill"'), Buffer.from('"TodoWrite"')];

/** Where the last draw stopped in one transcript, and the totals up to there. */
export interface TranscriptScan {
  readonly dev: number;
  readonly ino: number;
  /** The next byte to read: the start of a line, unless `midLine` is set. */
  readonly offset: number;
  /** `offset` is inside a line longer than the window. The reader skips the rest of that line. */
  readonly midLine: boolean;
  readonly totals: TranscriptData;
}

export interface TranscriptScanStep {
  readonly scan: TranscriptScan;
  /** The scan reached the end of the file, so its totals are complete. */
  readonly caughtUp: boolean;
  readonly bytesRead: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isSkillName(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value.length <= MAX_SKILL_NAME_LENGTH;
}

function parseScan(value: unknown): TranscriptScan | null {
  if (!isRecord(value) || !isRecord(value.totals) || !isRecord(value.totals.todos)) return null;
  const { dev, ino, offset, midLine, totals } = value;
  const { skills, todos } = value.totals;
  if (typeof dev !== 'number' || typeof ino !== 'number' || !isCount(offset) || typeof midLine !== 'boolean') return null;
  if (!Array.isArray(skills) || skills.length > MAX_SKILLS || !skills.every(isSkillName)) return null;
  const { completed, total } = todos as Record<string, unknown>;
  if (!isCount(completed) || !isCount(total)) return null;
  return { dev, ino, offset, midLine, totals: { skills, todos: { completed, total } } };
}

/** Add the tool calls of one transcript line to the totals. A malformed line changes nothing. */
function addLine(totals: TranscriptData, line: string): TranscriptData {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return totals;
  }
  if (!isRecord(entry) || entry.type !== 'assistant' || !isRecord(entry.message)) return totals;
  const { content } = entry.message;
  if (!Array.isArray(content)) return totals;

  let { skills, todos } = totals;
  for (const block of content) {
    if (!isRecord(block) || block.type !== 'tool_use' || !isRecord(block.input)) continue;
    if (block.name === 'Skill') {
      const { skill } = block.input;
      if (isSkillName(skill) && !skills.includes(skill) && skills.length < MAX_SKILLS) skills = [...skills, skill];
    } else if (block.name === 'TodoWrite' && Array.isArray(block.input.todos)) {
      const items: unknown[] = block.input.todos;
      todos = {
        completed: items.filter((item) => isRecord(item) && item.status === 'completed').length,
        total: items.length,
      };
    }
  }
  return { skills, todos };
}

/** Add every complete line of `bytes`, which must start at a line start and end with a newline. */
function addLines(totals: TranscriptData, bytes: Buffer): TranscriptData {
  let result = totals;
  for (let start = 0; start < bytes.length;) {
    const end = bytes.indexOf(NEWLINE, start);
    const line = bytes.subarray(start, end);
    if (TOOL_NAMES.some((name) => line.includes(name))) result = addLine(result, line.toString('utf-8'));
    start = end + 1;
  }
  return result;
}

/** Read up to `length` bytes at `position`. Fewer bytes mean that the file ended. */
async function readAt(handle: fs.promises.FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await handle.read(buffer, filled, length - filled, position + filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return buffer.subarray(0, filled);
}

/**
 * Read the next window of a transcript, from where `prior` stopped. The scan starts again
 * from the first byte when the file is not the one that `prior` describes: another file, a
 * shorter one, or one with no line end where `prior` stopped.
 */
export async function scanTranscript(
  transcriptPath: string,
  prior: TranscriptScan | null,
  windowBytes: number = TRANSCRIPT_WINDOW_BYTES,
): Promise<TranscriptScanStep | null> {
  // O_NONBLOCK: an open that waits (a FIFO) would hold the process after the line is drawn.
  const handle = await fs.promises.open(transcriptPath, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return null;
    const { dev, ino, size } = stat;
    const fresh: TranscriptScan = { dev, ino, offset: 0, midLine: false, totals: { skills: [], todos: { completed: 0, total: 0 } } };
    const scan = prior !== null && prior.dev === dev && prior.ino === ino && prior.offset <= size ? prior : fresh;

    // The byte before a line start is a newline. Read it too, to see that the file is still the same.
    const overlap = scan.offset > 0 && !scan.midLine ? 1 : 0;
    const window = await readAt(handle, scan.offset - overlap, Math.min(size - scan.offset, windowBytes) + overlap);
    const bytesRead = window.length;
    if (overlap === 1 && window[0] !== NEWLINE) return { scan: fresh, caughtUp: false, bytesRead };

    const bytes = window.subarray(overlap);
    const windowEnd = scan.offset + bytes.length;
    const caughtUp = windowEnd >= size;
    const linesStart = scan.midLine ? bytes.indexOf(NEWLINE) + 1 : 0;
    const linesEnd = bytes.lastIndexOf(NEWLINE) + 1;

    if (linesEnd > 0) {
      const totals = addLines(scan.totals, bytes.subarray(linesStart, linesEnd));
      return { scan: { ...scan, offset: scan.offset + linesEnd, midLine: false, totals }, caughtUp, bytesRead };
    }
    // No line ends in this window. At the end of the file the line is not complete yet, so
    // the next draw reads it again. Elsewhere the line is longer than the window: skip it.
    if (caughtUp && !scan.midLine) return { scan, caughtUp, bytesRead };
    return { scan: { ...scan, offset: windowEnd, midLine: true }, caughtUp, bytesRead };
  } finally {
    await handle.close();
  }
}

/** Remove the saved scans of sessions that have not drawn for the longest cache life. */
async function pruneScans(scanDir: string): Promise<void> {
  try {
    const cutoff = Date.now() - MAX_TTL_MS;
    for (const name of await fs.promises.readdir(scanDir)) {
      const file = path.join(scanDir, name);
      if ((await fs.promises.stat(file)).mtimeMs < cutoff) await fs.promises.unlink(file);
    }
  } catch {
    // Another draw can remove the same file. The next new session prunes again.
  }
}

/** Read window after window: to the end of the file, or until this draw has read enough. */
async function scanWindows(
  transcriptPath: string,
  prior: TranscriptScan | null,
  windowBytes: number | undefined,
): Promise<TranscriptScanStep | null> {
  const stopAt = Date.now() + SCAN_BUDGET_MS;
  let step = await scanTranscript(transcriptPath, prior, windowBytes);
  for (let windows = 1; windows < WINDOWS_PER_DRAW && Date.now() < stopAt; windows++) {
    if (step === null || step.caughtUp) break;
    step = await scanTranscript(transcriptPath, step.scan, windowBytes);
  }
  return step;
}

async function saveScan(scanDir: string, key: string, scan: TranscriptScan, isNew: boolean): Promise<void> {
  await writeCache(scanDir, key, scan, MAX_TTL_MS);
  if (isNew) await pruneScans(scanDir);
}

/**
 * The skills and the todo progress of a session. Null when the transcript does not exist,
 * or when the reader has not reached its end yet (D-HUD-TRANSCRIPT-INCREMENTAL).
 */
export async function readTranscript(
  transcriptPath: string,
  devflowDir: string,
  options: { readonly windowBytes?: number; readonly waitForCache?: boolean } = {},
): Promise<TranscriptData | null> {
  const scanDir = path.join(hudCacheDir(devflowDir), 'transcripts');
  const key = createHash('sha256').update(transcriptPath).digest('hex');
  const prior = readCache(scanDir, key, parseScan);
  let step: TranscriptScanStep | null;
  try {
    step = await scanWindows(transcriptPath, prior, options.windowBytes);
  } catch (error: unknown) {
    // A new session has no transcript yet. Any other failure is the caller's to report.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (step === null) return null;
  if (step.scan !== prior) {
    // The write must not use time from the draw.
    const saved = saveScan(scanDir, key, step.scan, prior === null);
    if (options.waitForCache !== false) await saved;
  }
  return step.caughtUp ? step.scan.totals : null;
}
