/**
 * `createInitSandbox()` makes a fresh HOME and Git project. Call `dispose()` after use.
 * `runInitTerminal(sandbox, answer, args?)` starts real init in an 80-column terminal.
 * `answer(question)` returns terminal keys for that exact text, or undefined to fail closed.
 * Use `CANCEL` to send Ctrl+C at a named question. The result lists questions in order.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { stripAnsi } from '../src/core/ansi.js';
import { managedCliArgs, requireBuiltCli, requireTerminalPython, sandboxEnv } from './helpers.js';

export const SUBPROCESS_TIMEOUT_MS = 30_000;
export const ENTER = '\r';
export const NEXT = '\x1b[B';
export const CANCEL = '\x03';
export const trash = process.platform === 'darwin' ? 'trash' : 'trash-put';
/** Arguments that remove the deny list. They live beside the start that redirects the managed file. */
export const REMOVE_DENY_LIST = ['--security', 'none'] as const;
const MAX_OUTPUT = 256_000;
const MAX_QUESTIONS = 64;

export interface InitTestOptions {
  lessons?: 'ready' | 'old-node' | 'missing';
  newCommand?: boolean;
  traceFirstWrite?: boolean;
}

function terminalEnv(home: string, bin: string, claudeCalls: string, options: InitTestOptions = {}): NodeJS.ProcessEnv {
  return sandboxEnv(home, {
    PATH: bin, TERM: 'xterm-256color', SHELL: '/bin/bash', XDG_CONFIG_HOME: join(home, '.config'),
    GIT_CONFIG_GLOBAL: join(home, '.gitconfig'), DEVFLOW_TEST_CLAUDE_CALLS: claudeCalls,
    TEST_INIT_LESSONS: options.lessons ?? '', TEST_INIT_NEW_COMMAND: options.newCommand ? '1' : '',
    TEST_INIT_TRACE_WRITE: options.traceFirstWrite ? '1' : '',
  });
}

const initPreload = join(import.meta.dirname, 'fixtures', 'init-variants.cjs');

export function createInitSandbox() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'devflow-init-pty-')));
  const home = join(root, 'home');
  const repo = join(root, 'repo');
  const bin = join(root, 'bin');
  const claudeCalls = join(root, 'claude-calls');
  const dispose = () => rmSync(root, { recursive: true, force: true });
  try {
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(join(home, '.claude', 'settings.json'), '{"env":{"DEVFLOW_TEST_MARKER":"keep"}}\n');
    mkdirSync(repo);
    mkdirSync(bin);
    writeFileSync(join(bin, 'sudo'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    writeFileSync(join(bin, trash), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    writeFileSync(join(bin, 'jq'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    writeFileSync(join(bin, 'claude'), '#!/bin/sh\nprintf "called\\n" >> "$DEVFLOW_TEST_CLAUDE_CALLS"\n', { mode: 0o700 });
    symlinkSync(process.execPath, join(bin, 'node'));
    for (const tool of ['git', 'which', 'sh', 'bash']) {
      const target = [`/usr/bin/${tool}`, `/bin/${tool}`].find(file => existsSync(file));
      if (!target) throw new Error(`The terminal fixture needs ${tool}`);
      symlinkSync(target, join(bin, tool));
    }
    const git = spawnSync(join(bin, 'git'), ['init', '-q', '-b', 'main'], {
      cwd: repo, env: terminalEnv(home, bin, claudeCalls), encoding: 'utf8', timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL',
    });
    if (git.status !== 0) throw new Error(`Fixture git init failed: ${git.error?.message ?? git.stderr}`);
    return { home, repo, bin, claudeCalls, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

/** Start a Devflow command with no terminal in the same sandbox. */
export function runHeadless(sandbox: ReturnType<typeof createInitSandbox>, args: readonly string[], options: InitTestOptions = {}) {
  return spawnSync(process.execPath, managedCliArgs(['--require', initPreload, requireBuiltCli(), ...args]), {
    cwd: sandbox.repo, env: terminalEnv(sandbox.home, sandbox.bin, sandbox.claudeCalls, options),
    encoding: 'utf8', timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL',
  });
}

export async function runInitTerminal(
  sandbox: ReturnType<typeof createInitSandbox>,
  answer: (question: string, visible: string) => string | undefined,
  args: readonly string[] = [],
  options: InitTestOptions = {},
) {
  const bridge = join(import.meta.dirname, 'fixtures', 'terminal.py');
  const child = spawn(requireTerminalPython(), ['-I', bridge, ...managedCliArgs(['--require', initPreload, requireBuiltCli(), 'init', ...args])], {
    cwd: sandbox.repo, env: terminalEnv(sandbox.home, sandbox.bin, sandbox.claudeCalls, options), detached: true,
  });
  const decoder = new StringDecoder('utf8');
  const questions: string[] = [];
  let output = '';
  let cursor = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<{ status: number | null; signal: NodeJS.Signals | null; questions: string[]; output: string }>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`Init terminal timed out:\n${stripAnsi(output).slice(-4000)}`)), SUBPROCESS_TIMEOUT_MS);
      child.once('error', reject);
      child.stdin.on('error', reject);
      child.stderr.on('data', chunk => {
        if (output.length + chunk.length > MAX_OUTPUT) reject(new Error('Init terminal output exceeded its limit'));
        else output += String(chunk);
      });
      child.stdout.on('data', (chunk: Buffer) => {
        if (output.length + chunk.length > MAX_OUTPUT) {
          reject(new Error('Init terminal output exceeded its limit'));
          return;
        }
        output += decoder.write(chunk);
        const text = stripAnsi(output);
        // Clack can redraw an active question when the selection changes.
        const frames = /^◆ {2}([^\n]+(?:\n[^│└◆◇■\n][^\n]*)*)\n│[^\n]*\n(?:[^└◆◇■\n][^\n]*\n)*└[ \t]*(?=\n)/gm;
        frames.lastIndex = cursor;
        for (const frame of text.matchAll(frames)) {
          cursor = (frame.index ?? 0) + frame[0].length;
          const question = frame[1]?.replaceAll('\n', ' ').trim();
          if (!question || question === questions.at(-1)) continue;
          if (questions.length === MAX_QUESTIONS) {
            reject(new Error('Init terminal asked too many questions'));
            return;
          }
          questions.push(question);
          try {
            const keys = answer(question, text);
            if (keys === undefined) throw new Error(`No answer for: ${question}\nEarlier questions: ${questions.slice(0, -1).join(' | ')}`);
            child.stdin.write(keys);
          } catch (error) {
            reject(error);
            return;
          }
        }
      });
      child.once('close', (status, signal) => resolve({ status, signal, questions, output: stripAnsi(output) }));
    });
  } finally {
    clearTimeout(timer);
    if (child.pid !== undefined) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error;
      }
    }
  }
}
