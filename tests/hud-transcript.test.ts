// tests/hud-transcript.test.ts
// The transcript reader of the HUD (D-HUD-TRANSCRIPT-INCREMENTAL). Its totals: skills and
// todo progress. Its cost: a draw reads only the new end of the file and never more than one
// window, proved by the bytes that it reads. Its positions: a cut line, a line longer than
// the window, an empty file, a shorter file and another file at the same path.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { readTranscript, scanTranscript, type TranscriptScan } from '../src/hud/transcript.js';

const NO_TODOS = { completed: 0, total: 0 };

function toolLine(name: string, input: Record<string, unknown>): string {
  return JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name, id: 'id', input }] } }) + '\n';
}

const skillLine = (skill: string): string => toolLine('Skill', { skill });
const todoLine = (...statuses: string[]): string => toolLine('TodoWrite', { todos: statuses.map((status) => ({ status })) });
const userLine = (text: string): string => JSON.stringify({ type: 'user', message: { content: text } }) + '\n';

let tmpDir: string;
let file: string;
let devflowDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-transcript-'));
  file = path.join(tmpDir, 'transcript.jsonl');
  devflowDir = path.join(tmpDir, '.devflow');
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const read = (scanBytes?: number) => readTranscript(file, devflowDir, { scanBytes });
const savedScans = (): string[] => fs.readdirSync(path.join(devflowDir, 'cache', 'transcripts'));

/** Scan to the end of the file. Fails when that takes more than `maxSteps` windows. */
async function scanAll(scanBytes: number, maxSteps: number): Promise<{ scan: TranscriptScan; steps: number[] }> {
  let scan: TranscriptScan | null = null;
  const steps: number[] = [];
  while (steps.length < maxSteps) {
    const step = await scanTranscript(file, scan, scanBytes);
    if (step === null) throw new Error('not a file');
    steps.push(step.bytesRead);
    scan = step.scan;
    if (step.caughtUp) return { scan, steps };
  }
  throw new Error('the scan did not reach the end');
}

describe('the totals', () => {
  it('counts each skill once and keeps the last todo list', async () => {
    fs.writeFileSync(file, [
      skillLine('devflow:testing'), todoLine('pending'), userLine('next'), skillLine('devflow:git'),
      skillLine('devflow:testing'), todoLine('completed', 'pending', 'completed'),
    ].join(''));
    expect(await read()).toEqual({ skills: ['devflow:testing', 'devflow:git'], todos: { completed: 2, total: 3 } });
  });

  it('counts only tool calls of the assistant, and skips malformed lines', async () => {
    fs.writeFileSync(file, [
      userLine('say "Skill" and "TodoWrite"'),
      '{"type":"user","message":{"content":[{"type":"tool_use","name":"Skill","input":{"skill":"x"}}]}}\n',
      '{"name":"Skill", broken\n', 'null "Skill"\n', '\n',
      '{"type":"assistant","message":{"content":[null,{"type":"tool_use","name":"Skill"},{"type":"text","text":"Skill"}]}}\n',
      skillLine('devflow:git'),
    ].join(''));
    expect(await read()).toEqual({ skills: ['devflow:git'], todos: NO_TODOS });
  });

  it('is null when there is no transcript, and zero for an empty one', async () => {
    expect(await read()).toBeNull();
    fs.writeFileSync(file, '');
    expect(await read()).toEqual({ skills: [], todos: NO_TODOS });
  });
});

describe('the cost of a draw', () => {
  it('reads only what was added since the last draw', async () => {
    fs.writeFileSync(file, userLine('x'.repeat(200_000)) + skillLine('devflow:git'));
    const first = await scanTranscript(file, null);
    expect(first).toMatchObject({ caughtUp: true, bytesRead: fs.statSync(file).size });

    const added = skillLine('devflow:testing');
    fs.appendFileSync(file, added);
    const second = await scanTranscript(file, first!.scan);
    // One byte more: the line end before the new text.
    expect(second).toMatchObject({ caughtUp: true, bytesRead: added.length + 1 });
    expect(second!.scan.totals.skills).toEqual(['devflow:git', 'devflow:testing']);
  });

  it('reads at most one window of a long transcript, whatever its size', async () => {
    for (let i = 0; i < 400; i++) fs.appendFileSync(file, userLine('y'.repeat(i % 97)) + skillLine(`s${i % 10}`));
    const windowBytes = 4096;
    const { scan, steps } = await scanAll(windowBytes, 100);
    expect(steps.length).toBeGreaterThan(5);
    expect(Math.max(...steps)).toBeLessThanOrEqual(windowBytes + 1);
    expect(scan.totals.skills).toHaveLength(10);
  });

  it('saves its position between draws, and shows no total before the end', async () => {
    fs.writeFileSync(file, skillLine('a') + userLine('z'.repeat(300)) + skillLine('b') + todoLine('completed'));
    const draws = [];
    for (let i = 0; i < 20 && draws.at(-1) == null; i++) draws.push(await read(400));
    expect(draws.length).toBeGreaterThan(1);
    expect(draws.slice(0, -1).every((draw) => draw === null)).toBe(true);
    expect(draws.at(-1)).toEqual({ skills: ['a', 'b'], todos: { completed: 1, total: 1 } });
  });
});

describe('the position in the file', () => {
  it('gives the same totals for every window size, wherever a window cuts a line', async () => {
    fs.writeFileSync(file, skillLine('é-one') + userLine('…') + todoLine('completed', 'pending') + skillLine('two'));
    const longest = Math.max(...fs.readFileSync(file, 'utf8').split('\n').map((line) => Buffer.byteLength(line) + 1));
    for (let windowBytes = longest; windowBytes < longest + 150; windowBytes++) {
      const { scan } = await scanAll(windowBytes, 20);
      expect(scan.totals).toEqual({ skills: ['é-one', 'two'], todos: { completed: 1, total: 2 } });
    }
  });

  it('reads a line that is not complete yet on a later draw', async () => {
    const line = skillLine('devflow:git');
    fs.writeFileSync(file, skillLine('a') + line.slice(0, 40));
    expect((await read())?.skills).toEqual(['a']);
    fs.appendFileSync(file, line.slice(40));
    expect((await read())?.skills).toEqual(['a', 'devflow:git']);
  });

  it('skips a line longer than the window and reads the lines after it', async () => {
    fs.writeFileSync(file, skillLine('a') + userLine('w'.repeat(5000)) + skillLine('b'));
    const { scan } = await scanAll(300, 40);
    expect(scan.totals.skills).toEqual(['a', 'b']);
  });

  it('starts again when the file gets shorter', async () => {
    fs.writeFileSync(file, skillLine('a') + skillLine('b'));
    expect((await read())?.skills).toEqual(['a', 'b']);
    fs.writeFileSync(file, skillLine('c'));
    expect((await read())?.skills).toEqual(['c']);
  });

  it('starts again when another file has the same path', async () => {
    fs.writeFileSync(file, skillLine('a'));
    await read();
    const other = path.join(tmpDir, 'other.jsonl');
    fs.writeFileSync(other, skillLine('b') + skillLine('c'));
    fs.renameSync(other, file);
    expect((await read())?.skills).toEqual(['b', 'c']);
  });

  it('starts again when no line ends at the saved position', async () => {
    fs.writeFileSync(file, skillLine('a'));
    await read();
    fs.writeFileSync(file, userLine('v'.repeat(500)) + skillLine('b'));
    expect(await read()).toBeNull();
    expect((await read())?.skills).toEqual(['b']);
  });

  it('starts again when the saved position is damaged', async () => {
    fs.writeFileSync(file, skillLine('a'));
    await read();
    const [name] = savedScans();
    const saved = path.join(devflowDir, 'cache', 'transcripts', name);
    const envelope = JSON.parse(fs.readFileSync(saved, 'utf8'));
    fs.writeFileSync(saved, JSON.stringify({ ...envelope, data: { ...envelope.data, totals: { skills: [1], todos: NO_TODOS } } }));
    expect((await read())?.skills).toEqual(['a']);
  });
});

describe('the saved positions', () => {
  it('has one file for each session, and removes the ones that are more than seven days old', async () => {
    fs.writeFileSync(file, skillLine('a'));
    await read();
    const old = path.join(devflowDir, 'cache', 'transcripts', savedScans()[0]);
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 3_600_000);
    fs.utimesSync(old, eightDaysAgo, eightDaysAgo);

    const second = path.join(tmpDir, 'second.jsonl');
    fs.writeFileSync(second, skillLine('b'));
    await readTranscript(second, devflowDir);
    expect(savedScans()).toHaveLength(1);
    expect(fs.existsSync(old)).toBe(false);
  });

  it('holds no text of the session and no path', async () => {
    fs.writeFileSync(file, userLine('private words') + skillLine('a'));
    await read();
    const [name] = savedScans();
    const saved = fs.readFileSync(path.join(devflowDir, 'cache', 'transcripts', name), 'utf8');
    expect(name + saved).not.toMatch(/private words|transcript\.jsonl/);
  });
});
