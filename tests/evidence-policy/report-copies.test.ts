import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseDocument } from 'yaml';

import { resolveAgentSource, splitFrontmatter } from '../helpers.js';
import { CHILD_TIMEOUT_MS, childTestTimeout, scopedEnv, scriptedExec, type ExecFn } from './scripted-shim.js';

const script = path.resolve(import.meta.dirname, '../../src/assets/scripts/plan-files.cjs');
const require = createRequire(import.meta.url);
const cjsFs = require('fs') as typeof fs;
const { main } = require(script) as {
  main: (argv: string[], deps: { exec: ExecFn; now: () => Date; cwd: string; machineDir?: string; sessionId?: string }) =>
    { code: number; line: string };
};
const sessionId = 'test-session';
const report = '# Security Review Report\r\n\r\nNo\tfindings.\r\n<!-- end of review report -->\r\n';
const framedFence = '\n  ```md\n' + report.replace(/^(?=[^\n])/gm, '  ') + '  ```\n\n';
const handback = (message: unknown = report, agent_id: unknown = 'agent-1') => ({
  hook_event_name: 'PostToolUse', tool_name: 'SubagentHandback', tool_input: { message }, agent_id,
});
const stop = (permission_mode?: unknown) => ({
  hook_event_name: 'SubagentStop', last_assistant_message: report, permission_mode, agent_id: 'agent-2',
});

describe('private report copies', () => {
  let root: string;
  let home: string;
  let machineDir: string;
  let parent: string;
  let copies: string;
  let target: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'report-copies-'));
    home = path.join(root, 'home');
    machineDir = path.join(home, '.devflow');
    parent = path.join(machineDir, 'report-copies');
    copies = path.join(parent, sessionId);
    target = path.join(copies, 'agent-1.md');
    fs.mkdirSync(machineDir, { recursive: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  // Keep the claim clock apart from the file system clock.
  const now = () => new Date('2040-12-24T12:00:00Z');
  const call = (args: string[], dirs: { machineDir?: string; sessionId?: string } = { machineDir, sessionId }) => {
    const { exec } = scriptedExec([{ tool: 'git', args: ['rev-parse', '--show-toplevel'], stdout: `${root}\n` },
      { tool: 'git', args: ['--no-literal-pathspecs', '-c', 'core.fsmonitor=false', 'ls-files', '-z', '--',
        ':(icase,literal).devflow/docs/plan', ':(icase,literal).devflow/doc' + String.fromCodePoint(0x17f) + '/plan',
        ':(icase,literal).dev' + String.fromCodePoint(0xfb02) + 'ow/docs/plan',
        ':(icase,literal).dev' + String.fromCodePoint(0xfb02) + 'ow/doc' + String.fromCodePoint(0x17f) + '/plan'], stdout: '' }]);
    return main(['node', script, ...args], { exec, now, cwd: root, ...dirs });
  };
  const claim = (family = 'reviews') => call(['claim', family, 'topic']);
  const store = (input: string | Buffer) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [script, 'store'], {
      cwd: root, env: scopedEnv(home, { CLAUDE_CODE_SESSION_ID: sessionId }),
      input, encoding: 'utf8', timeout: CHILD_TIMEOUT_MS, killSignal: 'SIGKILL',
    });
    expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: '', stderr: '' });
  };
  const send = (event: unknown) => store(JSON.stringify(event));
  const arm = () => fs.mkdirSync(copies, { recursive: true, mode: 0o700 });
  const storeHere = (message: string, firstReadError?: string) => {
    const input = Buffer.from(JSON.stringify(handback(message)));
    let consumed = 0;
    let first = true;
    const readSync = cjsFs.readSync;
    const read = vi.spyOn(cjsFs, 'readSync').mockImplementation(((fd: number, buffer: Buffer, ...rest: [number, number, null]) => {
      if (fd !== 0) return readSync(fd, buffer, ...rest);
      const error = first ? firstReadError : undefined;
      first = false;
      if (error !== undefined) throw Object.assign(new Error('stdin not ready'), { code: error });
      const size = input.copy(buffer, rest[0], consumed, consumed + rest[1]);
      consumed += size;
      return size;
    }) as typeof cjsFs.readSync);
    try { expect(call(['store'])).toEqual({ code: 0, line: '' }); } finally { read.mockRestore(); }
  };

  it.each(['reviews', 'bug-analysis', 'research'])('claims a run and arms private copies for %s', family => {
    expect(claim(family).line).toMatch(/^RUN_DIR=\//);
    expect(fs.statSync(parent).mode & 0o777).toBe(0o700);
    expect(fs.statSync(copies).mode & 0o777).toBe(0o700);
  });

  it('does not arm a plan or design claim', () => {
    expect(call(['claim']).line).toMatch(/^RUN_DIR=\//);
    expect(call(['claim', 'design']).line).toMatch(/^DIR=\//);
    expect(fs.existsSync(parent)).toBe(false);
  });

  describe('collect with no saved copies', () => {
    const collect = (dir: string, pairs: string[], withoutUid: boolean) => {
      const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      const getuid = Object.getOwnPropertyDescriptor(process, 'getuid');
      if (withoutUid) Reflect.deleteProperty(process, 'getuid');
      try {
        const result = call(['collect', dir, ...pairs]);
        return { ...result, stderr: stderr.mock.calls.map(([line]) => String(line)) };
      } finally {
        if (withoutUid && getuid !== undefined) Object.defineProperty(process, 'getuid', getuid);
        stderr.mockRestore();
      }
    };

    const runDir = () => {
      const run = claim();
      expect(run.code).toBe(0);
      return run.line.slice('RUN_DIR='.length);
    };

    it('gives one notice for two agent replies when the system has no user ID', () => {
      expect(collect(runDir(), ['security=agent-1', 'performance=agent-2'], true)).toEqual({
        code: 0,
        line: 'security: no copy\nperformance: no copy',
        stderr: ['plan-files: Saved report copies do not work on this system.\n'],
      });
    });

    it.skipIf(process.getuid === undefined)('gives no notice when the system has a user ID', () => {
      expect(collect(runDir(), ['security=agent-1'], false)).toEqual({
        code: 0, line: 'security: no copy', stderr: [],
      });
    });

    it('saves a staged report with no notice when no pair requests a copy', () => {
      const dir = runDir();
      fs.writeFileSync(path.join(dir, 'security.md.part'), report);
      expect(collect(dir, ['security=@written', 'performance=none'], true)).toEqual({
        code: 0, line: 'security: saved\nperformance: no copy', stderr: [],
      });
      expect(fs.readFileSync(path.join(dir, 'security.md'), 'utf8')).toBe(report);
    });

    it('gives no notice for invalid or ambiguous report IDs', () => {
      expect(collect(runDir(), ['security=../agent-1', 'performance=agent-2', 'testing=agent-2'], true)).toEqual({
        code: 0, line: 'security: no copy\nperformance: no copy\ntesting: no copy', stderr: [],
      });
    });
  });

  it('clears earlier copies and removes only old session folders', () => {
    arm();
    fs.writeFileSync(target, report, { mode: 0o600 });
    fs.writeFileSync(path.join(copies, `.claim-${now().getTime()}-${'a'.repeat(24)}.tmp`), '');
    const old = path.join(parent, 'old');
    const fresh = path.join(parent, 'new');
    const other = path.join(parent, 'other.folder');
    for (const dir of [old, fresh, other]) {
      fs.mkdirSync(dir, { mode: 0o700 });
      const file = path.join(dir, 'old-agent.md');
      fs.writeFileSync(file, report);
      fs.utimesSync(file, 1, 1);
    }
    const past = new Date(now().getTime() - 25 * 60 * 60 * 1000);
    for (const dir of [old, other]) fs.utimesSync(dir, past, past);
    fs.utimesSync(fresh, now(), now());
    fs.writeFileSync(path.join(parent, 'foreign'), 'untouched');
    const run = claim();
    expect(run.code).toBe(0);
    expect(fs.readdirSync(copies)).toEqual([expect.stringMatching(/^\.claim-/)]);
    expect(call(['collect', run.line.slice('RUN_DIR='.length), 'security=agent-1'])).toEqual(
      { code: 0, line: 'security: no copy' },
    );
    expect(fs.readdirSync(parent).sort()).toEqual(['foreign', 'new', 'other.folder', sessionId].sort());
  });

  it.each(['before cleanup', 'after the age check', 'after the entry scan'])('keeps a session that claims %s', order => {
    arm();
    fs.utimesSync(copies, 1, 1);
    let claimedAt: number | undefined;
    let runDir = '';
    const refresh = () => {
      const run = claim();
      expect(run.code).toBe(0);
      runDir = run.line.slice('RUN_DIR='.length);
      claimedAt = fs.statSync(copies).mtimeMs;
    };
    if (order === 'before cleanup') refresh();
    else if (order === 'after the age check') {
      const lstat = cjsFs.lstatSync;
      vi.spyOn(cjsFs, 'lstatSync').mockImplementation((file, ...options) => {
        const stat = lstat(file, ...options);
        if (file === copies && claimedAt === undefined) {
          vi.mocked(cjsFs.lstatSync).mockRestore();
          refresh();
        }
        return stat;
      });
    } else {
      const rmdir = cjsFs.rmdirSync;
      vi.spyOn(cjsFs, 'rmdirSync').mockImplementationOnce((dir) => {
        expect(dir).toBe(copies);
        refresh();
        rmdir(dir);
      });
    }
    expect(call(['claim', 'reviews', 'other-topic'], { machineDir, sessionId: 'other-session' }).code).toBe(0);
    expect(fs.existsSync(copies)).toBe(true);
    expect(claimedAt).toBe(now().getTime());
    send(handback());
    expect(fs.readFileSync(target, 'utf8') === report).toBe(true);
    expect(call(['collect', runDir, 'security=agent-1'])).toEqual(
      { code: 0, line: 'security: saved' },
    );
    expect(fs.readFileSync(path.join(runDir, 'security.md'), 'utf8') === report).toBe(true);
  }, childTestTimeout());

  it('recreates the session if cleanup removes it just before the claim refresh', () => {
    arm();
    const write = cjsFs.writeFileSync;
    let removed = false;
    vi.spyOn(cjsFs, 'writeFileSync').mockImplementation((file, ...args) => {
      if (typeof file === 'string' && path.dirname(file) === copies && !removed) {
        fs.rmdirSync(copies);
        removed = true;
      }
      return write(file, ...args);
    });
    expect(claim().code).toBe(0);
    expect(removed).toBe(true);
    expect(fs.statSync(copies).mtimeMs).toBe(now().getTime());
  });

  it('stops cleanup after 1,000 entries across the claim', () => {
    arm();
    for (let i = 0; i < 1_001; i++) fs.writeFileSync(path.join(copies, `${i}.md`), '');
    const old = path.join(parent, 'old');
    fs.mkdirSync(old, { mode: 0o700 });
    fs.utimesSync(old, 1, 1);
    expect(claim().code).toBe(0);
    const entries = fs.readdirSync(copies);
    expect(entries.filter(name => name.endsWith('.md'))).toHaveLength(1);
    expect(entries.filter(name => name.startsWith('.claim-'))).toHaveLength(1);
    expect(fs.statSync(old).isDirectory()).toBe(true);
  });

  it('keeps the claim result and prints nothing when cleanup fails', () => {
    arm();
    fs.writeFileSync(target, report);
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    vi.spyOn(cjsFs, 'unlinkSync').mockImplementationOnce(() => { throw new Error('copy cleanup failed'); });
    const run = claim();
    expect(run).toEqual({ code: 0, line: expect.stringMatching(/^RUN_DIR=\//) });
    expect(fs.statSync(run.line.slice('RUN_DIR='.length)).isDirectory()).toBe(true);
    expect(fs.readFileSync(target, 'utf8')).toBe(report);
    expect(stderr).not.toHaveBeenCalled();
  });

  it('leaves links and foreign entries in old sessions and removes only copy and temporary files', () => {
    arm();
    const old = path.join(parent, 'old');
    fs.mkdirSync(old, { mode: 0o700 });
    const keep = path.join(old, 'notes.txt');
    fs.writeFileSync(keep, 'keep');
    fs.symlinkSync(keep, path.join(old, 'link.md'));
    for (const leaf of ['plain.md', '.copy-0123456789abcdef01234567.tmp']) {
      const stale = path.join(old, leaf);
      fs.writeFileSync(stale, report);
      fs.utimesSync(stale, 1, 1);
    }
    const staleMarker = path.join(old, `.claim-1000-${'a'.repeat(24)}.tmp`);
    fs.writeFileSync(staleMarker, '');
    fs.utimesSync(staleMarker, now(), now());
    const fresh = path.join(old, 'fresh.md');
    fs.writeFileSync(fresh, report);
    fs.utimesSync(fresh, now(), now());
    fs.utimesSync(old, 1, 1);
    expect(claim().code).toBe(0);
    expect(fs.readdirSync(old).sort()).toEqual(['fresh.md', 'link.md', 'notes.txt']);
    expect(fs.readFileSync(keep, 'utf8')).toBe('keep');
  });

  it.each(['machine', 'parent', 'session'])('never writes or removes copies through a linked %s folder', which => {
    const link = which === 'machine' ? machineDir : which === 'parent' ? parent : copies;
    const outside = path.join(root, 'outside');
    const relativeCopy = path.relative(link, target);
    fs.mkdirSync(path.dirname(path.join(outside, relativeCopy)), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(outside, relativeCopy), report);
    if (link === machineDir) fs.rmdirSync(machineDir);
    else fs.mkdirSync(path.dirname(link), { recursive: true, mode: 0o700 });
    fs.symlinkSync(outside, link);
    expect(claim().code).toBe(0);
    send(handback('changed'));
    expect(fs.readFileSync(path.join(outside, relativeCopy), 'utf8')).toBe(report);
  }, childTestTimeout());

  it.each([
    { defect: 'parent group permissions', mode: 0o750 }, { defect: 'parent other permissions', mode: 0o705 },
    { defect: 'session group permissions', mode: 0o750 }, { defect: 'session other permissions', mode: 0o705 },
    { defect: 'owner', mode: undefined },
  ])('does not use a copies folder with bad $defect', ({ defect, mode }) => {
    arm();
    if (mode !== undefined) fs.chmodSync(defect.startsWith('parent') ? parent : copies, mode);
    else {
      const lstat = cjsFs.lstatSync;
      vi.spyOn(cjsFs, 'lstatSync').mockImplementation((file, ...options) => {
        const stat = lstat(file, ...options);
        if (file === parent && stat !== undefined) Object.assign(stat, { uid: Number(stat.uid) + 1 });
        return stat;
      });
    }
    const run = claim();
    expect(run.code).toBe(0);
    fs.writeFileSync(target, report, { mode: 0o600 });
    expect(call(['collect', run.line.slice('RUN_DIR='.length), 'security=agent-1'])).toEqual(
      { code: 0, line: 'security: no copy' },
    );
    storeHere('changed');
    expect(fs.readFileSync(target, 'utf8')).toBe(report);
  });

  it('retries stdin when it is not ready on the first read', () => {
    arm();
    storeHere(report, 'EAGAIN');
    expect(fs.existsSync(target)).toBe(true);
    expect(fs.readFileSync(target, 'utf8') === report).toBe(true);
  });

  it('cancels a different copy that another hook publishes first', () => {
    arm();
    const link = cjsFs.linkSync;
    vi.spyOn(cjsFs, 'linkSync').mockImplementationOnce((from, to) => {
      fs.writeFileSync(to, report.replace('findings', 'issues'), { mode: 0o600 });
      link(from, to);
    });
    storeHere(report);
    expect(fs.statSync(target).size).toBe(0);
  });

  it('removes the old copy if the empty replacement cannot get its name', () => {
    arm();
    storeHere(report);
    expect(fs.readFileSync(target, 'utf8') === report).toBe(true);
    vi.spyOn(cjsFs, 'renameSync').mockImplementationOnce(() => { throw new Error('rename'); });
    storeHere('A different reply.');
    expect(fs.readdirSync(copies)).toEqual([]);
  });

  it('does not arm a session without both valid test inputs or create a missing machine folder', () => {
    fs.rmdirSync(machineDir);
    for (const dirs of [{ machineDir }, { machineDir, sessionId: '../bad' }, { sessionId }, { machineDir, sessionId }]) {
      expect(call(['claim', 'reviews', `topic-${Object.keys(dirs).join('-')}-${dirs.sessionId === '../bad'}`], dirs).code).toBe(0);
    }
    expect(fs.existsSync(machineDir)).toBe(false);
  });

  it('does not arm an existing machine folder without a valid session ID', () => {
    expect(call(['claim', 'reviews', 'missing'], { machineDir }).code).toBe(0);
    expect(call(['claim', 'reviews', 'bad'], { machineDir, sessionId: `${sessionId}\n` }).code).toBe(0);
    expect(fs.existsSync(parent)).toBe(false);
  });

  it('stores both accepted event shapes with their original bytes and a private single link', () => {
    arm();
    send(handback(framedFence));
    send(stop('default'));
    expect(fs.readFileSync(target, 'utf8') === framedFence).toBe(true);
    expect(fs.readFileSync(path.join(copies, 'agent-2.md'), 'utf8') === report).toBe(true);
    expect(fs.statSync(target).mode & 0o777).toBe(0o600);
    expect(fs.statSync(target).nlink).toBe(1);
    expect(fs.readdirSync(copies).sort()).toEqual(['agent-1.md', 'agent-2.md']);
  }, childTestTimeout(2));

  it('stores the original bytes of a reply with text before its title', () => {
    arm();
    const message = `\r\n## Mode: Review\r\n\r\n${report}`;
    send(handback(message));
    expect(fs.readdirSync(copies)).toEqual(['agent-1.md']);
    expect(fs.readFileSync(target)).toEqual(Buffer.from(message));
  }, childTestTimeout(1));

  it('does not store a reply with its title only inside a code block', () => {
    arm();
    send(handback(`Report follows.\r\n\`\`\`md\r\n${report}\`\`\`\r\n`));
    expect(fs.readdirSync(copies)).toEqual([]);
  }, childTestTimeout(1));

  it('does not store a reply with a finding label before its title', () => {
    arm();
    send(handback(`- [I1] HIGH: Drops updates\r\n${report}`));
    expect(fs.readdirSync(copies)).toEqual([]);
  }, childTestTimeout(1));

  it('ignores inputs outside both event shapes', () => {
    arm();
    const invalid = [stop('auto'), stop(), stop(['default']), handback(report, ['agent-1']), handback(report, '../other'),
      handback(report, 'agent-1\n'), handback(5), { ...handback(), tool_name: 'OtherTool' },
      { ...handback(), hook_event_name: 'PreToolUse' }];
    for (const event of invalid) send(event);
    store('{');
    expect(fs.readdirSync(copies)).toEqual([]);
    expect(fs.readdirSync(parent)).toEqual([sessionId]);
  }, childTestTimeout(10));

  it('refuses hook bytes and escaped text that cannot give an exact UTF-8 copy', () => {
    arm();
    const malformed = Buffer.from(JSON.stringify(handback()));
    malformed[malformed.indexOf('findings')] = 0xff;
    store(malformed);
    send(handback(report.replace('findings', '\ud800')));
    expect(fs.readdirSync(copies)).toEqual([]);
    const valid = report.replace('findings', '\u{1f680}');
    send(handback(valid));
    expect(fs.readFileSync(target, 'utf8')).toBe(valid);
  }, childTestTimeout(3));

  it('reads an input of exactly 16 MiB and refuses even one extra byte', () => {
    arm();
    const json = JSON.stringify(handback());
    const exact = json.padEnd(16 * 1024 * 1024, ' ');
    store(exact + ' ');
    expect(fs.readdirSync(copies)).toEqual([]);
    store(exact);
    expect(fs.readFileSync(target, 'utf8') === report).toBe(true);
  }, childTestTimeout(2));

  it('stores nothing without an armed session or a recognized start line', () => {
    send(handback());
    expect(fs.existsSync(parent)).toBe(false);
    arm();
    send(handback('Not a report.'));
    expect(fs.readdirSync(copies)).toEqual([]);
  }, childTestTimeout(2));

  it.each([
    report.replace('findings', 'issues'),
    'Short reply.',
    report.replace('findings', '\ud800'),
  ])('cancels a copy on a different reply: %j', text => {
    arm();
    send(handback());
    send(handback());
    expect(fs.readFileSync(target, 'utf8') === report).toBe(true);
    send(handback(text));
    expect(fs.statSync(target).size).toBe(0);
    send(handback());
    expect(fs.statSync(target).size).toBe(0);
  }, childTestTimeout(4));

  it.each(['symlink', 'hardlink', 'file'])('replaces a planted %s with an empty private copy without following it', kind => {
    arm();
    const outside = path.join(root, 'outside');
    fs.writeFileSync(outside, report);
    if (kind === 'symlink') fs.symlinkSync(outside, target);
    else if (kind === 'hardlink') fs.linkSync(outside, target);
    else fs.writeFileSync(target, report, { mode: 0o644 });
    send(handback());
    const stat = fs.lstatSync(target);
    expect(stat.isFile()).toBe(true);
    expect(stat.nlink).toBe(1);
    expect(stat.mode & 0o777).toBe(0o600);
    expect(stat.size).toBe(0);
    expect(fs.readFileSync(outside, 'utf8')).toBe(report);
    expect(fs.readdirSync(copies)).toEqual(['agent-1.md']);
  }, childTestTimeout());

  describe.each(['review', 'debug', 'research', 'synthesize'])('%s report hooks', agent => {
    const scriptsDir = () => path.join(machineDir, 'scripts');
    const installScript = () => fs.symlinkSync(path.dirname(script), scriptsDir(), 'dir');
    const entries = () => fs.readdirSync(root, { recursive: true }).sort();

    function runHook(event: 'PostToolUse' | 'Stop', input: string, extra: Record<string, string> = {}) {
      const source = resolveAgentSource(agent);
      if (agent !== 'synthesize') expect(source.origin).toBe('dist');
      const doc = parseDocument(splitFrontmatter(source.content)?.inner ?? '');
      const command: unknown = doc.getIn(['hooks', event, 0, 'hooks', 0, 'command']);
      assert(typeof command === 'string' && command !== '', `${agent}: missing ${event} hook command`);
      const { status, stdout, stderr } = spawnSync('/bin/sh', ['-c', command], {
        cwd: root, env: scopedEnv(fs.realpathSync(home), { CLAUDE_CODE_SESSION_ID: sessionId, ...extra }),
        input, encoding: 'utf8', timeout: CHILD_TIMEOUT_MS, killSignal: 'SIGKILL',
      });
      expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: '', stderr: '' });
    }

    it.each([
      { event: 'PostToolUse', input: handback(), file: 'agent-1.md' },
      { event: 'Stop', input: stop('default'), file: 'agent-2.md' },
    ] as const)('$event saves a copy from stdin', ({ event, input, file }) => {
      arm();
      installScript();
      runHook(event, JSON.stringify(input));
      expect(fs.readdirSync(copies)).toEqual([file]);
      expect(fs.readFileSync(path.join(copies, file), 'utf8')).toBe(report);
    }, childTestTimeout());

    it('does not start Node before the copies folder exists', () => {
      installScript();
      const before = entries();
      // Node creates a coverage file if the hook starts it.
      const coverage = path.join(root, 'coverage');
      const run = () => runHook('PostToolUse', JSON.stringify(handback()), { NODE_V8_COVERAGE: coverage });
      run();
      expect(entries()).toEqual(before);
      arm();
      run();
      expect(fs.readdirSync(coverage)).not.toEqual([]);
    }, childTestTimeout(2));

    it('writes nothing if Node is absent', () => {
      arm();
      installScript();
      const before = entries();
      runHook('PostToolUse', JSON.stringify(handback()), { PATH: scriptsDir() });
      expect(entries()).toEqual(before);
    }, childTestTimeout());

    it('writes nothing if the installed script is absent', () => {
      arm();
      const before = entries();
      runHook('PostToolUse', JSON.stringify(handback()));
      expect(entries()).toEqual(before);
    }, childTestTimeout());

    it('writes nothing if stdin is not JSON', () => {
      arm();
      installScript();
      const before = entries();
      runHook('PostToolUse', '{');
      expect(entries()).toEqual(before);
    }, childTestTimeout());
  });
});
