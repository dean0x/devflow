/** Capture hooks append whole turns to the curation ledger. */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { createRequire } from 'module';
import { PROJECT_PATHS } from './decisions/curation-fixtures.js';
import { useWarmFakeExecutables } from './helpers/warm-fake-executable.js';
import { createSandbox, removeSandbox, runCliOk } from './install-snapshot-helpers.js';
import { HOOK_RUN_ALLOWANCE_MS, NODE_EXEC_STALL_MS, resolveOnPath, runHook as runSharedHook, spawnWithStdin } from './shell-hooks-helpers.js';

const HOOKS_DIR = path.resolve(__dirname, '..', 'src', 'assets', 'scripts', 'hooks');
const CAPTURE_PROMPT = path.join(HOOKS_DIR, 'capture-prompt');
const CAPTURE_TURN = path.join(HOOKS_DIR, 'capture-turn');
const CAPTURE_QUESTION = path.join(HOOKS_DIR, 'capture-question');

// ---------------------------------------------------------------------------
// Harness helpers
// ---------------------------------------------------------------------------

/**
 * The shared runHook (stdin-EPIPE safe: the DEVFLOW_BG_UPDATER guards below exit
 * before reading stdin). The gates read the manifest at $HOME/.devflow only
 * (D-ONE-HOME), so HOME alone decides which manifest they see.
 */
function runHook(
  hookPath: string,
  input: object,
  homeDir: string,
  extraEnv: Record<string, string> = {},
): { stdout: string; stderr: string; exitCode: number } {
  return runSharedHook(hookPath, input, homeDir, extraEnv);
}

const writeFakeExecutable = useWarmFakeExecutables();

function readJsonl(file: string): Record<string, unknown>[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

/**
 * A per-repo .devflow/config.json. Its top-level feature keys are retired
 * (D-FEATURES-NARROW-ONLY): tests write them only to prove no gate reads them.
 * Only `features.<name>: false` narrows — see writeRepoFile.
 */
function writeFeatureConfig(projectDir: string, fields: Record<string, unknown>): void {
  const dir = path.join(projectDir, '.devflow');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(fields));
}

/** Raw bytes for `<projectDir>/.devflow/<name>` (project.json or config.json). */
function writeRepoFile(projectDir: string, name: 'project.json' | 'config.json', bytes: string): void {
  const dir = path.join(projectDir, '.devflow');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), bytes);
}

/** A devflow-global manifest.json under `devflowDir` holding `features`. */
function writeManifestFeatures(devflowDir: string, features: Record<string, unknown>): void {
  fs.mkdirSync(devflowDir, { recursive: true });
  fs.writeFileSync(path.join(devflowDir, 'manifest.json'), JSON.stringify({ version: '2.0.0', features }));
}

/** Switch features machine-wide, the way `devflow init` records them. */
function writeMachineFeatures(homeDir: string, features: Record<string, unknown>): void {
  writeManifestFeatures(path.join(homeDir, '.devflow'), features);
}

/**
 * A real temporary repository. Capture asks git about the queue folder before each write.
 */
function makeGitProject(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

function hookLogPath(projectDir: string, homeDir: string, hookName: string): string {
  const slug = projectDir.replace(/^\//, '').replace(/\//g, '-');
  return path.join(homeDir, '.devflow', 'logs', slug, `.${hookName}.log`);
}

// =============================================================================
// capture-prompt
// =============================================================================
describe('capture-prompt', () => {
  let projectDir: string;
  let homeDir: string;

  beforeEach(() => {
    projectDir = makeGitProject('cap-prompt-');
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-prompt-home-'));
  });

  afterEach(() => {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  it('captures a prompt for curation without creating a memory folder when stored memory is on', () => {
    writeMachineFeatures(homeDir, { memory: true, curation: true, learning: true });
    const { exitCode } = runHook(CAPTURE_PROMPT, { cwd: projectDir, prompt: 'keep for curation' }, homeDir);

    expect(exitCode).toBe(0);
    expect(readJsonl(path.join(projectDir, '.devflow', 'curation', '.pending-turns.jsonl'))).toEqual([
      { role: 'user', content: 'keep for curation', ts: expect.any(Number) },
    ]);
    expect(fs.existsSync(path.join(projectDir, '.devflow', 'memory'))).toBe(false);
  });

  it('AC-F1: long prompt passes through whole (no truncation)', () => {
    const longPrompt = 'x'.repeat(2500);
    runHook(CAPTURE_PROMPT, { cwd: projectDir, prompt: longPrompt }, homeDir);
    const rows = readJsonl(path.join(projectDir, '.devflow', 'curation', '.pending-turns.jsonl'));
    expect((rows[0].content as string)).toBe(longPrompt);
  });

  it('empty prompt -> zero appends, no .devflow scaffolding', () => {
    runHook(CAPTURE_PROMPT, { cwd: projectDir, prompt: '' }, homeDir);
    expect(fs.existsSync(path.join(projectDir, '.devflow'))).toBe(false);
  });

  it('AC-F4: curation switched off closes capture', () => {
    writeMachineFeatures(homeDir, { learning: false });
    runHook(CAPTURE_PROMPT, { cwd: projectDir, prompt: 'test' }, homeDir);
    expect(fs.existsSync(path.join(projectDir, '.devflow'))).toBe(false);
  });

  it('AC-F14: DEVFLOW_BG_UPDATER=1 -> exit 0, zero filesystem writes', () => {
    const { exitCode } = runHook(CAPTURE_PROMPT, { cwd: projectDir, prompt: 'test' }, homeDir, { DEVFLOW_BG_UPDATER: '1' });
    expect(exitCode).toBe(0);
    expect(fs.existsSync(path.join(projectDir, '.devflow'))).toBe(false);
  });
});

// =============================================================================
// capture-turn
// =============================================================================
describe('capture-turn', () => {
  let projectDir: string;
  let homeDir: string;

  beforeEach(() => {
    projectDir = makeGitProject('cap-turn-');
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-turn-home-'));
  });

  afterEach(() => {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  it('captures one assistant row without creating a memory folder when stored memory is on', () => {
    writeMachineFeatures(homeDir, { memory: true, curation: true, learning: true });
    const { exitCode } = runHook(CAPTURE_TURN, { cwd: projectDir, session_id: 't', last_assistant_message: 'response text' }, homeDir);

    expect(exitCode).toBe(0);
    expect(readJsonl(path.join(projectDir, '.devflow', 'curation', '.pending-turns.jsonl'))).toEqual([
      { role: 'assistant', content: 'response text', ts: expect.any(Number) },
    ]);
    expect(fs.existsSync(path.join(projectDir, '.devflow', 'memory'))).toBe(false);
  });

  it('AC-F2: empty message -> zero appends', () => {
    runHook(CAPTURE_TURN, { cwd: projectDir, session_id: 't', last_assistant_message: '' }, homeDir);
    expect(fs.existsSync(path.join(projectDir, '.devflow'))).toBe(false);
  });

  it('AC-F14: DEVFLOW_BG_UPDATER=1 -> exit 0, zero filesystem writes', () => {
    const { exitCode } = runHook(
      CAPTURE_TURN,
      { cwd: projectDir, session_id: 't', last_assistant_message: 'hi' },
      homeDir,
      { DEVFLOW_BG_UPDATER: '1' },
    );
    expect(exitCode).toBe(0);
    expect(fs.existsSync(path.join(projectDir, '.devflow'))).toBe(false);
  });

  it('long message passes through whole (no truncation)', () => {
    const longMessage = 'b'.repeat(5000);
    runHook(CAPTURE_TURN, { cwd: projectDir, session_id: 't', last_assistant_message: longMessage }, homeDir);
    const rows = readJsonl(path.join(projectDir, '.devflow', 'curation', '.pending-turns.jsonl'));
    expect((rows[0].content as string)).toBe(longMessage);
  });

  it('ignores legacy response_text field — only last_assistant_message gates capture', () => {
    // Regression guard: a payload carrying only the old field name
    // (response_text) and not last_assistant_message must produce zero appends.
    runHook(CAPTURE_TURN, { cwd: projectDir, session_id: 't', response_text: 'this should be ignored' }, homeDir);
    expect(fs.existsSync(path.join(projectDir, '.devflow'))).toBe(false);
  });

  it('creates its own log file tagged [capture-turn] on successful capture', () => {
    runHook(CAPTURE_TURN, { cwd: projectDir, session_id: 't', last_assistant_message: 'hello' }, homeDir);
    const logFile = hookLogPath(projectDir, homeDir, 'capture-turn');
    expect(fs.existsSync(logFile)).toBe(true);
    expect(fs.readFileSync(logFile, 'utf-8')).toContain('[capture-turn]');
  });
});

// =============================================================================
// capture-question
// =============================================================================
describe('capture-question', () => {
  let projectDir: string;
  let homeDir: string;

  beforeEach(() => {
    projectDir = makeGitProject('cap-question-');
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-question-home-'));
  });

  afterEach(() => {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  // Fixture mined from a real transcript (~/.claude/projects/-Users-dean-Sandbox-devflow),
  // structurally identical to the captured toolUseResult shape (verified byte-identical
  // to the PostToolUse tool_response field via a scratch-project probe).
  const REAL_MULTI_QUESTION_PAYLOAD = {
    session_id: 'test',
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    tool_input: {
      questions: [
        {
          question: 'How should I handle the Phase 5 Harden review?',
          header: 'Harden',
          multiSelect: false,
          options: [{ label: 'Re-run, inert probes only' }, { label: 'Skip Harden entirely' }],
        },
        {
          question: 'Going forward, how do you want me to handle subagents?',
          header: 'Shell policy',
          multiSelect: false,
          options: [{ label: 'Flag before running' }],
        },
      ],
    },
    tool_response: {
      questions: [],
      answers: {
        'How should I handle the Phase 5 Harden review?': 'Re-run, inert probes only',
        'Going forward, how do you want me to handle subagents?': 'Flag before running',
      },
      annotations: {},
    },
  };

  // Real errored sample mined from ~/.claude/projects (a different project's
  // transcript): an AskUserQuestion call with a missing required `questions` param.
  const REAL_ERRORED_PAYLOAD = {
    session_id: 'test',
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    tool_input: {},
    tool_response:
      'InputValidationError: [\n  {\n    "expected": "array",\n    "code": "invalid_type",\n    "path": [\n      "questions"\n    ],\n    "message": "Invalid input: expected array, received undefined"\n  }\n]',
  };

  it('appends each answered question with one row build and no session ID', () => {
    const session_id = 'A_q-1';
    const jq = resolveOnPath('jq', process.env.PATH ?? '/usr/bin:/bin');
    expect(jq, 'the process count uses the jq backend').toBeDefined();
    const calls = path.join(homeDir, 'json-calls');
    writeFakeExecutable(path.join(homeDir, 'jq'), '#!/bin/bash\necho jq >> "$TEST_CALLS"\nexec "$TEST_JQ" "$@"\n');
    const env = { PATH: `${homeDir}:${process.env.PATH ?? '/usr/bin:/bin'}`, TEST_JQ: jq ?? '', TEST_CALLS: calls };

    const result = runHook(CAPTURE_QUESTION, { ...REAL_MULTI_QUESTION_PAYLOAD, cwd: projectDir, session_id }, homeDir, env);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(fs.readFileSync(calls, 'utf8')).toBe('jq\n'.repeat(4));

    const rows = readJsonl(path.join(projectDir, '.devflow', 'curation', '.pending-turns.jsonl'));
    expect(rows).toEqual([
      { role: 'qa', content: 'Q: How should I handle the Phase 5 Harden review?\nA: Re-run, inert probes only', ts: expect.any(Number) },
      { role: 'qa', content: 'Q: Going forward, how do you want me to handle subagents?\nA: Flag before running', ts: expect.any(Number) },
    ]);
  });

  it('writes nothing for a different tool even when the payload holds answers', () => {
    const result = runHook(CAPTURE_QUESTION, { ...REAL_MULTI_QUESTION_PAYLOAD, cwd: projectDir, tool_name: 'Read' }, homeDir);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(fs.existsSync(path.join(projectDir, '.devflow'))).toBe(false);
  });

  it('malformed/errored tool_response (real InputValidationError sample) -> exit 0, zero writes', () => {
    const { exitCode } = runHook(CAPTURE_QUESTION, { ...REAL_ERRORED_PAYLOAD, cwd: projectDir }, homeDir);
    expect(exitCode).toBe(0);
    expect(fs.existsSync(path.join(projectDir, '.devflow'))).toBe(false);
  });

  it('absent tool_response -> exit 0, zero writes', () => {
    const { exitCode } = runHook(
      CAPTURE_QUESTION,
      { cwd: projectDir, tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'q?' }] } },
      homeDir,
    );
    expect(exitCode).toBe(0);
    expect(fs.existsSync(path.join(projectDir, '.devflow'))).toBe(false);
  });

  it('multiSelect array answer -> joined with "; "', () => {
    runHook(
      CAPTURE_QUESTION,
      {
        cwd: projectDir,
        tool_name: 'AskUserQuestion',
        tool_input: { questions: [{ question: 'Pick colors', multiSelect: true, options: [{ label: 'Red' }, { label: 'Blue' }] }] },
        tool_response: { answers: { 'Pick colors': ['Red', 'Blue'] } },
      },
      homeDir,
    );
    const rows = readJsonl(path.join(projectDir, '.devflow', 'curation', '.pending-turns.jsonl'));
    expect(rows[0].content).toBe('Q: Pick colors\nA: Red; Blue');
  });

  it('long Q and A pass through whole (no truncation)', () => {
    const longQ = 'Q'.repeat(1500);
    const longA = 'A'.repeat(1500);
    runHook(
      CAPTURE_QUESTION,
      {
        cwd: projectDir,
        tool_name: 'AskUserQuestion',
        tool_input: { questions: [{ question: longQ, multiSelect: false, options: [] }] },
        tool_response: { answers: { [longQ]: longA } },
      },
      homeDir,
    );
    const rows = readJsonl(path.join(projectDir, '.devflow', 'curation', '.pending-turns.jsonl'));
    const content = rows[0].content as string;
    const [qPart, aPart] = content.split('\nA: ');
    expect(qPart.replace('Q: ', '')).toBe(longQ);
    expect(aPart).toBe(longA);
  });

  it('hostile answer content is safely escaped (quotes, $(...), newlines collapsed)', () => {
    const hostileAnswer = 'yes "quoted" $(rm -rf /) `backtick`';
    runHook(
      CAPTURE_QUESTION,
      {
        cwd: projectDir,
        tool_name: 'AskUserQuestion',
        tool_input: { questions: [{ question: 'proceed?', multiSelect: false, options: [] }] },
        tool_response: { answers: { 'proceed?': hostileAnswer } },
      },
      homeDir,
    );
    const rows = readJsonl(path.join(projectDir, '.devflow', 'curation', '.pending-turns.jsonl'));
    expect(rows[0].content).toBe(`Q: proceed?\nA: ${hostileAnswer}`);
  });

  it('no question append when curation is off', () => {
    writeMachineFeatures(homeDir, { learning: false });
    runHook(CAPTURE_QUESTION, { ...REAL_MULTI_QUESTION_PAYLOAD, cwd: projectDir }, homeDir);
    expect(fs.existsSync(path.join(projectDir, '.devflow'))).toBe(false);
  });

  it('AC-F14: DEVFLOW_BG_UPDATER=1 -> exit 0, zero writes', () => {
    const r1 = runHook(CAPTURE_QUESTION, { ...REAL_MULTI_QUESTION_PAYLOAD, cwd: projectDir }, homeDir, { DEVFLOW_BG_UPDATER: '1' });
    expect(r1.exitCode).toBe(0);
    expect(fs.existsSync(path.join(projectDir, '.devflow'))).toBe(false);
  });
});

// =============================================================================
// Capture order and input boundaries
// =============================================================================
describe('capture-prompt + capture-turn integration', () => {
  let projectDir: string;
  let homeDir: string;

  beforeEach(() => {
    projectDir = makeGitProject('cap-integ-');
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-integ-home-'));
  });

  afterEach(() => {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  it('keeps turn order and field bytes with one parse and one build per event', () => {
    const jq = resolveOnPath('jq', process.env.PATH ?? '/usr/bin:/bin');
    expect(jq, 'the process count uses the jq backend').toBeDefined();
    const calls = path.join(homeDir, 'json-calls');
    writeFakeExecutable(path.join(homeDir, 'jq'), `#!/bin/bash\necho jq >> "${calls}"\nexec "${jq}" "$@"\n`);
    const env = { PATH: `${homeDir}:${process.env.PATH ?? '/usr/bin:/bin'}` };
    const prompt = 'implement\tfeature\x01X';

    expect(runHook(CAPTURE_PROMPT, { cwd: projectDir, session_id: 'A_1', prompt }, homeDir, env).exitCode).toBe(0);
    expect(fs.readFileSync(calls, 'utf-8')).toBe('jq\n'.repeat(2));
    expect(runHook(CAPTURE_TURN, { cwd: projectDir, session_id: 'B-2', last_assistant_message: 'done' }, homeDir, env).exitCode).toBe(0);
    expect(fs.readFileSync(calls, 'utf-8')).toBe('jq\n'.repeat(4));

    const user = { role: 'user', content: prompt, ts: expect.any(Number) };
    const assistant = { role: 'assistant', content: 'done', ts: expect.any(Number) };
    expect(readJsonl(path.join(projectDir, '.devflow', 'curation', '.pending-turns.jsonl'))).toEqual([user, assistant]);
  });

  it.each([
    ['NUL', '\x00'],
    ['SOH', '\x01'],
  ])('skips capture and exits cleanly if the prompt cwd contains %s', (_name, character) => {
    const result = runHook(CAPTURE_PROMPT, { cwd: `${projectDir}${character}`, prompt: 'text' }, homeDir);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(fs.existsSync(path.join(projectDir, '.devflow'))).toBe(false);
  });


});

/**
 * The budget of every test in the narrowing groups, and of the odd-manifest cases
 * that hold a narrowing repository file: one hook run plus
 * one node exec that may meet the syspolicyd wait. A repository file that can
 * narrow costs a hook run exactly one node exec — resolve-settings.cjs's fold
 * (D-GATES-FAST-PATH, pinned at one fork by TP-34 in queue-append.test.ts) —
 * and that exec is intended: the parser, not a shell copy of it, decides the
 * file. The hook's stdin parse is jq when jq is installed; where it falls back
 * to node, that exec comes first and the fold then meets a drained queue, so a
 * test still pays the wait at most once.
 */
const NARROWING_TEST_BUDGET_MS = HOOK_RUN_ALLOWANCE_MS + NODE_EXEC_STALL_MS;

it('captures turns only while curation is on and keeps both switch keys equal', () => {
  const sb = createSandbox();
  try {
    runCliOk(sb, ['init', '--recommended', '--security', 'user', '--no-curation']);
    const queue = path.join(sb.repo, '.devflow', 'curation', '.pending-turns.jsonl');
    const manifest = path.join(sb.home, '.devflow', 'manifest.json');
    const capture = (message: string) => runHook(CAPTURE_TURN, {
      cwd: sb.repo, session_id: 'switch', last_assistant_message: message,
    }, sb.home);
    const checkSwitch = (enabled: boolean) => {
      runCliOk(sb, ['curation', enabled ? '--enable' : '--disable']);
      const saved: unknown = JSON.parse(fs.readFileSync(manifest, 'utf-8'));
      expect(saved).toMatchObject({ features: { curation: enabled, learning: enabled } });
    };

    checkSwitch(true);
    expect(capture('first turn').exitCode).toBe(0);
    expect(readJsonl(queue)).toEqual([{ role: 'assistant', content: 'first turn', ts: expect.any(Number) }]);

    checkSwitch(false);
    const before = readJsonl(queue);
    expect(capture('second turn').exitCode).toBe(0);
    expect(readJsonl(queue)).toEqual(before);
  } finally {
    removeSandbox(sb);
  }
}, 120_000);

// =============================================================================
// The machine switch and retired repository keys
// =============================================================================
describe('capture hooks honor the machine curation switch', () => {
  let projectDir: string;
  let homeDir: string;

  beforeEach(() => {
    projectDir = makeGitProject('cap-switch-');
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-switch-home-'));
  });

  afterEach(() => {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  // These assertions are about which manifest is read; HOME alone decides it.
  const ENV = {};
  const curationQueue = () => path.join(projectDir, '.devflow', 'curation', '.pending-turns.jsonl');

  /**
   * Manifests of a shape no writer produces. Each holds a `\u` escape, which sends
   * the gate's fast path to the full parse, so the resolver's fold sees the shape.
   */
  const ODD_MANIFESTS: ReadonlyArray<readonly [string, string]> = [
    ['a manifest that is an array', '["\\u0041"]'],
    ['features set to a string', '{"features":"\\u0041"}'],
    ['an object-valued gateLevel', '{"features":{"gateLevel":{"level":"\\u0041"}}}'],
  ];

  const HOOKS: ReadonlyArray<readonly [string, string, () => object, number]> = [
    ['capture-prompt', CAPTURE_PROMPT, () => ({ cwd: projectDir, prompt: 'we chose X over Y' }), 1],
    ['capture-turn', CAPTURE_TURN, () => ({ cwd: projectDir, session_id: 's', last_assistant_message: 'done' }), 1],
    [
      'capture-question',
      CAPTURE_QUESTION,
      () => ({
        cwd: projectDir,
        tool_name: 'AskUserQuestion',
        tool_input: { questions: [{ question: 'Proceed?' }] },
        tool_response: { answers: { 'Proceed?': 'yes' } },
      }),
      1,
    ],
  ];

  for (const [name, hook, input, rows] of HOOKS) {
    it(`${name}: switched off machine-wide → no curation append although the repo config says true`, () => {
      writeFeatureConfig(projectDir, { memory: true, learning: true });
      writeManifestFeatures(path.join(homeDir, '.devflow'), { learning: false });

      const { exitCode } = runHook(hook, input(), homeDir, ENV);
      expect(exitCode).toBe(0);
      expect(fs.existsSync(curationQueue())).toBe(false);
    });

    it(`${name}: switched off machine-wide → no curation append in a repo with no config`, () => {
      writeManifestFeatures(path.join(homeDir, '.devflow'), { learning: false });

      runHook(hook, input(), homeDir, ENV);
      expect(fs.existsSync(curationQueue())).toBe(false);
    });

    it(`${name}: a manifest without the key leaves curation on (fail-open)`, () => {
      writeManifestFeatures(path.join(homeDir, '.devflow'), { ambient: true });

      runHook(hook, input(), homeDir, ENV);
      expect(readJsonl(curationQueue())).toHaveLength(rows);
    });

    it(`${name}: a stale repo config with the legacy learning key false does not switch curation off`, () => {
      writeFeatureConfig(projectDir, { memory: false, learning: false });
      writeManifestFeatures(path.join(homeDir, '.devflow'), { memory: true, learning: true });

      runHook(hook, input(), homeDir, ENV);
      expect(readJsonl(curationQueue())).toHaveLength(rows);
    });

    it(`${name}: no config and no manifest → curation captures (fail-open)`, () => {
      runHook(hook, input(), homeDir, ENV);
      expect(readJsonl(curationQueue())).toHaveLength(rows);
    });

    for (const [label, manifestText] of ODD_MANIFESTS) {
      it(`${name}: ${label} does not override a personal curation opt-out`, () => {
        writeRepoFile(projectDir, 'config.json', '{"features":{"curation":false}}');
        fs.mkdirSync(path.join(homeDir, '.devflow'), { recursive: true });
        fs.writeFileSync(path.join(homeDir, '.devflow', 'manifest.json'), manifestText);

        expect(runHook(hook, input(), homeDir, ENV).exitCode).toBe(0);
        expect(fs.existsSync(curationQueue())).toBe(false);
      }, NARROWING_TEST_BUDGET_MS);
    }
  }

  it('the manifest is read from $HOME/.devflow; an exported DEVFLOW_DIR is ignored and stays empty (D-ONE-HOME, AC-10)', () => {
    const overrideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-switch-override-'));
    try {
      // A decoy under the retired override that would say "off" if it were read.
      writeManifestFeatures(overrideDir, { learning: false });
      writeManifestFeatures(path.join(homeDir, '.devflow'), { learning: true });

      runHook(CAPTURE_PROMPT, { cwd: projectDir, prompt: 'hello' }, homeDir, { DEVFLOW_DIR: overrideDir });
      expect(readJsonl(curationQueue())).toHaveLength(1);
      expect(fs.readdirSync(overrideDir).sort()).toEqual(['manifest.json']);
    } finally {
      fs.rmSync(overrideDir, { recursive: true, force: true });
    }
  });
});

// =============================================================================
// TP-34 (AC-30): a repository narrows capture for itself (D-FEATURES-NARROW-ONLY).
// `features.learning: false` in a committed project.json — or in the worktree's
// own config.json — silences that queue here while the machine switch stays on.

describe('capture hooks honour a repository narrowing (D-FEATURES-NARROW-ONLY)', { timeout: NARROWING_TEST_BUDGET_MS }, () => {
  let projectDir: string;
  let homeDir: string;

  beforeEach(() => {
    projectDir = makeGitProject('cap-narrow-');
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-narrow-home-'));
    writeMachineFeatures(homeDir, { memory: true, learning: true });
  });

  afterEach(() => {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  const curationQueue = () => path.join(projectDir, '.devflow', 'curation', '.pending-turns.jsonl');

  const HOOKS: ReadonlyArray<readonly [string, string, () => object]> = [
    ['capture-prompt', CAPTURE_PROMPT, () => ({ cwd: projectDir, prompt: 'we chose X over Y' })],
    ['capture-turn', CAPTURE_TURN, () => ({ cwd: projectDir, session_id: 's', last_assistant_message: 'done' })],
    [
      'capture-question',
      CAPTURE_QUESTION,
      () => ({
        cwd: projectDir,
        tool_name: 'AskUserQuestion',
        tool_input: { questions: [{ question: 'Proceed?' }] },
        tool_response: { answers: { 'Proceed?': 'yes' } },
      }),
    ],
  ];

  for (const [name, hook, input] of HOOKS) {
    it(`${name}: the legacy project.json features.learning false silences curation capture`, () => {
      writeRepoFile(projectDir, 'project.json', '{"version":1,"features":{"learning":false}}');

      expect(runHook(hook, input(), homeDir).exitCode).toBe(0);
      expect(fs.existsSync(curationQueue())).toBe(false);
    });

    it(`${name}: a personal memory key does not affect curation`, () => {
      writeRepoFile(projectDir, 'config.json', '{"features":{"memory":false}}');

      expect(runHook(hook, input(), homeDir).exitCode).toBe(0);
      expect(readJsonl(curationQueue())).toHaveLength(1);
    });

    it(`${name}: a repository true never widens a machine off`, () => {
      writeMachineFeatures(homeDir, { learning: false });
      writeRepoFile(projectDir, 'project.json', '{"features":{"learning":true,"memory":true}}');

      runHook(hook, input(), homeDir);
      expect(fs.existsSync(curationQueue())).toBe(false);
    });

    it(`${name}: the legacy top-level keys in project.json narrow nothing`, () => {
      writeRepoFile(projectDir, 'project.json', '{"memory":false,"learning":false,"decisions":false}');

      runHook(hook, input(), homeDir);
      expect(readJsonl(curationQueue())).toHaveLength(1);
    });
  }

  it('a session started in a subdirectory reads the toplevel\'s project.json', () => {
    // A real repository, so the root comes from git: PROJECT_ROOT (DF_ROOT) is
    // the toplevel, not the directory Claude Code was launched in.
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-narrow-repo-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: repo });
      const sub = path.join(repo, 'packages', 'app');
      fs.mkdirSync(sub, { recursive: true });
      writeRepoFile(repo, 'project.json', '{"features":{"learning":false}}');

      expect(runHook(CAPTURE_PROMPT, { cwd: sub, prompt: 'hello' }, homeDir).exitCode).toBe(0);
      expect(fs.existsSync(path.join(repo, '.devflow', 'curation', '.pending-turns.jsonl'))).toBe(false);
      expect(fs.existsSync(path.join(sub, '.devflow'))).toBe(false);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('capture hooks never write through a symbolic link under .devflow (D-HOOKS-NO-SYMLINK)', { timeout: HOOK_RUN_ALLOWANCE_MS + NODE_EXEC_STALL_MS }, () => {
  const UNTOUCHED = 'a file outside the project, which no hook may write\n';
  let tmp: string;
  let projectDir: string;
  let homeDir: string;
  let outsideFile: string;
  let outsideDir: string;

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cap-nolink-')));
    projectDir = path.join(tmp, 'repo');
    homeDir = path.join(tmp, 'home');
    outsideFile = path.join(tmp, 'outside.txt');
    outsideDir = path.join(tmp, 'outside');
    fs.mkdirSync(projectDir, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: projectDir, stdio: 'ignore' });
    fs.mkdirSync(homeDir);
    fs.mkdirSync(outsideDir);
    fs.writeFileSync(outsideFile, UNTOUCHED);
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const curationQueue = (root = projectDir): string => path.join(root, '.devflow', 'curation', '.pending-turns.jsonl');
  const isLink = (file: string): boolean => fs.lstatSync(file).isSymbolicLink();
  const modeOf = (file: string): string => (fs.statSync(file).mode & 0o777).toString(8);

  /** The lines of `hookName`'s own log for `cwd` that report a refused write. */
  const refusals = (hookName: string, cwd = projectDir): string[] => {
    const log = hookLogPath(cwd, homeDir, hookName);
    return fs.existsSync(log) ? fs.readFileSync(log, 'utf-8').split('\n').filter((l) => l.includes('symbolic link')) : [];
  };

  const HOOKS: ReadonlyArray<readonly [string, string, () => object]> = [
    ['capture-prompt', CAPTURE_PROMPT, () => ({ cwd: projectDir, prompt: 'we chose X over Y' })],
    ['capture-turn', CAPTURE_TURN, () => ({ cwd: projectDir, session_id: 's', last_assistant_message: 'done' })],
    [
      'capture-question',
      CAPTURE_QUESTION,
      () => ({
        cwd: projectDir,
        tool_name: 'AskUserQuestion',
        tool_input: { questions: [{ question: 'Proceed?' }] },
        tool_response: { answers: { 'Proceed?': 'yes' } },
      }),
    ],
  ];

  for (const [name, hook, input] of HOOKS) {
    it(`${name}: a link at the curation queue path leaves its target byte-identical`, () => {
      fs.mkdirSync(path.dirname(curationQueue()), { recursive: true });
      fs.symlinkSync(outsideFile, curationQueue());

      expect(runHook(hook, input(), homeDir).exitCode).toBe(0);

      expect(fs.readFileSync(outsideFile, 'utf-8'), 'the link target is byte-identical').toBe(UNTOUCHED);
      expect(isLink(curationQueue()), 'the link is left as it was').toBe(true);
      expect(refusals(name), 'the refusal is logged once').toHaveLength(1);
    });

  }

  it('a linked .devflow/curation folder is refused', () => {
    fs.mkdirSync(path.join(projectDir, '.devflow'));
    fs.symlinkSync(outsideDir, path.join(projectDir, '.devflow', 'curation'));

    expect(runHook(CAPTURE_PROMPT, { cwd: projectDir, prompt: 'we chose X over Y' }, homeDir).exitCode).toBe(0);

    expect(fs.readdirSync(outsideDir), 'nothing is created in the folder the link names').toEqual([]);
    expect(refusals('capture-prompt')).toHaveLength(1);
  });

  it('a linked .devflow folder: the hook exits 0 and creates nothing where the link points', () => {
    fs.symlinkSync(outsideDir, path.join(projectDir, '.devflow'));

    expect(runHook(CAPTURE_PROMPT, { cwd: projectDir, prompt: 'we chose X over Y' }, homeDir).exitCode).toBe(0);

    expect(fs.readdirSync(outsideDir), 'nothing is created in the folder the link names').toEqual([]);
    expect(refusals('capture-prompt'), 'the refusal is logged once').toHaveLength(1);
  });

  it('a normal path still appends, and the queue it creates is 0600 whatever the caller umask', () => {
    const run = spawnWithStdin('bash', ['-c', 'umask 022 && exec bash "$0"', CAPTURE_PROMPT], {
      input: JSON.stringify({ cwd: projectDir, prompt: 'we chose X over Y' }),
      env: { ...process.env, HOME: homeDir },
    });

    expect(run.kind, run.stderr).toBe('clean');
    const queue = curationQueue();
    expect(readJsonl(queue), `${queue} captured the turn`).toEqual([{ role: 'user', content: 'we chose X over Y', ts: expect.any(Number) }]);
    expect(modeOf(queue), 'the queue is owner-only').toBe('600');
    expect(refusals('capture-prompt'), 'nothing was refused').toEqual([]);
  });

  // A real repository under a linked parent: git names its roots with every link
  // resolved, while the cwd keeps the spelling it was given. Each queue is built from
  // the root it is checked against, so the two spellings never meet in one check; a
  // queue checked against the other spelling would be refused as not below its root.
  describe('a real git repository reached through a linked parent', () => {
    const git = (cwd: string, ...args: string[]): void => {
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'maintenance.auto=false', ...args], { cwd, stdio: 'ignore' });
    };
    let realParent: string;
    let linkedParent: string;

    beforeEach(() => {
      realParent = path.join(tmp, 'real-parent');
      linkedParent = path.join(tmp, 'linked-parent');
      fs.mkdirSync(path.join(realParent, 'main'), { recursive: true });
      git(path.join(realParent, 'main'), 'init', '-q');
      fs.symlinkSync(realParent, linkedParent);
    });

    it('a checkout captures to its curation queue', () => {
      const cwd = path.join(linkedParent, 'main');

      expect(runHook(CAPTURE_PROMPT, { cwd, prompt: 'we chose X over Y' }, homeDir).exitCode).toBe(0);

      expect(readJsonl(curationQueue(path.join(realParent, 'main')))).toHaveLength(1);
      expect(refusals('capture-prompt', cwd), 'nothing was refused').toEqual([]);
    });

    it('a linked worktree captures to the main checkout queue', () => {
      const main = path.join(realParent, 'main');
      git(main, 'commit', '-q', '--allow-empty', '-m', 'init');
      fs.mkdirSync(path.join(main, '.devflow'));
      git(main, 'worktree', 'add', '-q', path.join(realParent, 'wt'), '-b', 'wt');
      const cwd = path.join(linkedParent, 'wt');

      expect(runHook(CAPTURE_PROMPT, { cwd, prompt: 'we chose X over Y' }, homeDir).exitCode).toBe(0);

      expect(readJsonl(curationQueue(main)), 'the ledger is the repository\'s: the main checkout\'s').toHaveLength(1);
      expect(fs.existsSync(curationQueue(path.join(realParent, 'wt'))), 'no curation queue in the worktree').toBe(false);
      expect(refusals('capture-prompt', cwd), 'nothing was refused').toEqual([]);
    });
  });

});

// =============================================================================
// TP-30 (#529): a held ledger move never makes a capture wait, drop a row or make a folder
//
// The capture hooks reach the move through ensure-devflow-init. A move another process
// holds is skipped (the shim never waits), the row goes to the old folder, and no
// creator makes the new folder beside it. The next event, once the lock is gone, moves
// the folder with every row in it once.
// =============================================================================
describe('capture hooks while the ledger move is held (TP-30)', { timeout: 2 * (HOOK_RUN_ALLOWANCE_MS + NODE_EXEC_STALL_MS) }, () => {
  const store = createRequire(import.meta.url)(PROJECT_PATHS) as { curationMoveLockKey(realRoot: string): string };
  const SEED_ROW = '{"role":"user","content":"seeded turn","ts":1}';
  let tmp: string;
  let projectDir: string;
  let homeDir: string;

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cap-held-move-')));
    projectDir = path.join(tmp, 'repo');
    homeDir = path.join(tmp, 'home');
    fs.mkdirSync(projectDir, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: projectDir, stdio: 'ignore' });
    fs.mkdirSync(homeDir);
    fs.mkdirSync(path.join(projectDir, '.devflow', 'learning'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, '.devflow', 'learning', '.pending-turns.jsonl'), `${SEED_ROW}\n`, { mode: 0o600 });
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const folder = (name: string): string => path.join(projectDir, '.devflow', name);
  const queue = (name: string): string => path.join(folder(name), '.pending-turns.jsonl');
  const moveLock = (): string => path.join(homeDir, '.devflow', `.curation-move-${store.curationMoveLockKey(projectDir)}.lock`);

  const HOOKS: ReadonlyArray<readonly [string, string, () => object]> = [
    ['capture-prompt', CAPTURE_PROMPT, () => ({ cwd: projectDir, prompt: 'we chose X over Y' })],
    ['capture-turn', CAPTURE_TURN, () => ({ cwd: projectDir, session_id: 's', last_assistant_message: 'done' })],
    [
      'capture-question',
      CAPTURE_QUESTION,
      () => ({
        cwd: projectDir,
        tool_name: 'AskUserQuestion',
        tool_input: { questions: [{ question: 'Proceed?' }] },
        tool_response: { answers: { 'Proceed?': 'yes' } },
      }),
    ],
  ];

  for (const [name, hook, input] of HOOKS) {
    it(`${name}: returns at once, appends to the old folder and makes no new one; the next event moves every row once`, () => {
      fs.mkdirSync(moveLock(), { recursive: true });
      const started = Date.now();

      const held = runHook(hook, input(), homeDir);

      expect(held.exitCode, held.stderr).toBe(0);
      // The lock is fresh for 60 s, so a hook that waited on it could not have returned in this time.
      expect(Date.now() - started, 'the hook does not wait for the held move').toBeLessThan(HOOK_RUN_ALLOWANCE_MS + NODE_EXEC_STALL_MS);
      expect(fs.existsSync(folder('curation')), 'no creator makes the new folder beside the old one').toBe(false);
      expect(readJsonl(queue('learning')), 'the row is not dropped').toHaveLength(2);
      expect(fs.existsSync(moveLock()), 'the held lock is left as it was').toBe(true);

      fs.rmdirSync(moveLock());
      const next = runHook(hook, input(), homeDir);

      expect(next.exitCode, next.stderr).toBe(0);
      expect(fs.existsSync(folder('learning')), 'the next event moves the folder').toBe(false);
      const rows = readJsonl(queue('curation'));
      expect(rows, 'every row is in the new queue once').toHaveLength(3);
      expect(rows[0]).toEqual(JSON.parse(SEED_ROW));
    });
  }
});
