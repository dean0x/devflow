import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { showRoutingNotices } from '../src/core/routing-notices.js';

const pictures = 'External model routing now sends pictures, also from earlier turns, to OpenAI when a request uses a Codex model or fallback. To stop this for Devflow agents and fallbacks, run devflow proxy --provider codex --off, then start a new session. Your own agents and rules do not change.';
const gemini = 'External model routing no longer offers Gemini. Agents set to Gemini use their default model. To choose another model, run devflow agents, then start a new session.';

describe('routing notices', () => {
  let devflowDir: string;
  let folder: string;
  let pictureClaim: string;
  let geminiClaim: string;
  let mapping: string;
  const saveAgent = (entry: { model: string; provider?: string; fallback?: readonly string[] }) =>
    writeFileSync(mapping, JSON.stringify({ version: 1, agents: { code: entry } }), { mode: 0o600 });

  beforeEach(() => {
    devflowDir = mkdtempSync(join(realpathSync(tmpdir()), 'routing-notices-'));
    folder = join(devflowDir, '.proxy-notice-seen');
    pictureClaim = join(folder, 'codex-pictures-v1');
    geminiClaim = join(folder, 'gemini-removed-v1');
    mapping = join(devflowDir, 'agent-models.json');
  });
  afterEach(() => rmSync(devflowDir, { recursive: true, force: true }));

  it('prints the picture notice once even with Codex off and keeps Gemini unclaimed', async () => {
    writeFileSync(join(devflowDir, 'proxy-providers.json'), '{"version":1,"providers":{"codex":"off"}}', { mode: 0o600 });
    saveAgent({ model: 'sonnet', fallback: ['gemini:fixture'] });
    const print = vi.fn();
    await showRoutingNotices(devflowDir, print);
    await showRoutingNotices(devflowDir, print);
    expect(print).toHaveBeenCalledExactlyOnceWith(pictures);
    expect(statSync(folder).mode & 0o7777).toBe(0o700);
    expect(statSync(pictureClaim).mode & 0o7777).toBe(0o700);
    expect(existsSync(geminiClaim)).toBe(false);
  });

  it.each([{ model: 'legacy', provider: 'gemini' }, { model: 'gemini:fixture' }])('prints both notices once for $model', async entry => {
    saveAgent(entry);
    const saved = readFileSync(mapping);
    const print = vi.fn();
    await showRoutingNotices(devflowDir, print);
    await showRoutingNotices(devflowDir, print);
    expect(print.mock.calls).toEqual([[pictures], [gemini]]);
    expect(statSync(geminiClaim).mode & 0o7777).toBe(0o700);
    expect(readFileSync(mapping)).toEqual(saved);
    expect(Buffer.byteLength(print.mock.calls.flat().join('\n'))).toBeLessThanOrEqual(500);
  });

  it.each(['oversize', 'invalid'])('does not print or claim the Gemini notice for an %s mapping', async input => {
    const bytes = input === 'oversize'
      ? JSON.stringify({ version: 1, agents: { code: { model: 'gemini:fixture' } }, extra: 'x'.repeat(256 * 1024) })
      : '{"agents":{"code":{"model":"gemini:fixture"}}';
    writeFileSync(mapping, bytes, { mode: 0o600 });
    const print = vi.fn();
    await showRoutingNotices(devflowDir, print);
    expect(print).toHaveBeenCalledExactlyOnceWith(pictures);
    expect(existsSync(geminiClaim)).toBe(false);
  });

  it.each(['parent mode', 'claim mode', 'parent link', 'claim link', 'write error'] as const)(
    'prints again and logs each failed claim for %s', async fault => {
      const outside = join(devflowDir, 'other');
      mkdirSync(outside, { mode: 0o700 });
      mkdirSync(join(outside, 'codex-pictures-v1'), { mode: 0o700 });
      if (fault === 'parent link') symlinkSync(outside, folder);
      else {
        mkdirSync(folder, { mode: fault === 'parent mode' ? 0o750 : 0o700 });
        if (fault === 'claim link') symlinkSync(outside, pictureClaim);
        if (fault === 'claim mode') mkdirSync(pictureClaim, { mode: 0o750 });
        if (fault === 'write error') writeFileSync(pictureClaim, 'not a folder');
      }
      const print = vi.fn();
      await showRoutingNotices(devflowDir, print);
      await showRoutingNotices(devflowDir, print);
      expect(print.mock.calls).toEqual([[pictures], [pictures]]);
      const log = readFileSync(join(devflowDir, 'logs', 'proxy.log'), 'utf-8').trim().split('\n');
      expect(log).toEqual(Array(2).fill(expect.stringMatching(/cannot claim/i)));
    },
  );

  it('leaves a failed print unclaimed and still prints the next notice', async () => {
    saveAgent({ model: 'gemini:fixture' });
    const print = vi.fn().mockImplementationOnce(() => { throw new Error('print failed'); });
    await showRoutingNotices(devflowDir, print);
    expect(existsSync(pictureClaim)).toBe(false);
    expect(existsSync(geminiClaim)).toBe(true);
    await showRoutingNotices(devflowDir, print);
    expect(print.mock.calls).toEqual([[pictures], [gemini], [pictures]]);
  });
});

describe('Cursor removed notice', () => {
  const cursor = 'External model routing no longer offers Cursor or Composer. Agents set to a Cursor model use their default model. Start a new session, because an open session can keep the old model. To use Grok, install Grok Build, sign in with grok, then choose Grok in devflow agents, or run devflow agents --set <agent> --model grok:grok. A saved Cursor off does not turn Grok off. To turn Grok off, run devflow proxy --provider grok --off.';
  let devflowDir: string;
  let claim: string;
  let seen: string[];
  const save = (file: string, content: object) =>
    writeFileSync(join(devflowDir, file), JSON.stringify(content), { mode: 0o600 });
  const show = async (): Promise<void> => showRoutingNotices(devflowDir, text => { seen.push(text); });

  beforeEach(() => {
    devflowDir = mkdtempSync(join(realpathSync(tmpdir()), 'routing-notices-cursor-'));
    claim = join(devflowDir, '.proxy-notice-seen', 'cursor-removed-v1');
    seen = [];
  });
  afterEach(() => rmSync(devflowDir, { recursive: true, force: true }));

  it.each([
    ['a saved agent with the Cursor provider', 'agent-models.json', { version: 1, agents: { code: { model: 'grok', provider: 'cursor' } } }],
    ['a saved cursor: model', 'agent-models.json', { version: 1, agents: { code: { model: 'cursor:opus' } } }],
    ['a saved bare grok with no provider', 'agent-models.json', { version: 1, agents: { code: { model: 'grok' } } }],
    ['a saved bare composer with no provider', 'agent-models.json', { version: 1, agents: { code: { model: 'composer' } } }],
    ['a saved off for cursor', 'proxy-providers.json', { version: 1, providers: { cursor: 'off' } }],
    ['a saved on for cursor', 'proxy-providers.json', { version: 1, providers: { cursor: 'on' } }],
    ['a sign-in fallback for a cursor: name', 'proxy-routing.json', { authFallbacks: { 'cursor:composer': { claudeModel: 'sonnet' } } }],
    ['a sign-in fallback for composer', 'proxy-routing.json', { authFallbacks: { composer: { claudeModel: 'sonnet' } } }],
    ['a routing block that turns cursor off', 'proxy-routing.json', { providers: { cursor: { enabled: false } } }],
  ])('prints once for %s and keeps the saved file', async (_name, file, content) => {
    save(file, content);
    const before = readFileSync(join(devflowDir, file));
    await show();
    await show();
    expect(seen.filter(text => text === cursor)).toHaveLength(1);
    expect(statSync(claim).mode & 0o7777).toBe(0o700);
    expect(readFileSync(join(devflowDir, file))).toEqual(before);
  });

  it.each([
    ['nothing saved', undefined, undefined],
    ['a Grok agent', 'agent-models.json', { version: 1, agents: { code: { model: 'grok', provider: 'grok' } } }],
    ['another saved mode', 'proxy-providers.json', { version: 1, providers: { grok: 'off' } }],
    ['a sign-in fallback of another provider', 'proxy-routing.json', { authFallbacks: { 'kimi:k3.1-pro': { claudeModel: 'sonnet' } } }],
    ['a routing config that is not valid', 'proxy-routing.json', { authFallbacks: 'cursor:composer' }],
    ['a cursor block that is on', 'proxy-routing.json', { providers: { cursor: {} } }],
  ] as const)('stays silent and unclaimed with %s', async (_name, file, content) => {
    if (file !== undefined) save(file, content);
    await show();
    expect(seen).not.toContain(cursor);
    expect(existsSync(claim)).toBe(false);
  });
});
