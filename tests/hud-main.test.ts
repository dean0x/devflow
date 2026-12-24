// tests/hud-main.test.ts
// The statusline entry point (src/hud/index.ts) runs main() on import. These tests
// import it under fake timers with its data gatherers and renderer stubbed, and
// assert the time limits: a finished render leaves no timer that keeps node alive, a late
// part costs only itself, and a draw that fails or outlasts the 2 s budget says so.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { LEDGER_ROOT_TIMEOUT_MS } from '../src/core/ledger-root.js';
import { GIT_BUDGET_MS } from '../src/hud/git.js';
import { PART_LIMIT_MS } from '../src/hud/part-limit.js';
import type { GatherContext } from '../src/hud/types.js';

const OVERALL_TIMEOUT_MS = 2000;
const EXIT_GRACE_MS = 300;
const NOT_READY_LINE = 'Devflow: status line not ready';

it('gives git less time than a part, and a part less than the curation lookup (D-HUD-PART-LIMIT)', () => {
  expect(GIT_BUDGET_MS).toBeLessThan(PART_LIMIT_MS);
  expect(PART_LIMIT_MS).toBeLessThan(LEDGER_ROOT_TIMEOUT_MS);
});

describe('statusline entry point', () => {
  let written: string[];
  let exit: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    written = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      written.push(String(chunk));
      return true;
    });
    exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    vi.doMock('../src/hud/stdin.js', () => ({ readStdin: async () => ({}) }));
    vi.doMock('../src/hud/git.js', () => ({ gatherGitStatus: async () => null }));
    vi.doMock('../src/core/proxy-state.js', () => ({ isProxyEnabled: async () => false }));
    vi.doMock('../src/hud/components/curation-counts.js', () => ({
      gatherLedgerCurationCounts: async () => null,
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.doUnmock('../src/hud/render.js');
    vi.doUnmock('../src/hud/tokenmeter.js');
  });

  it('prints the render and leaves no pending timer once it finishes', async () => {
    vi.doMock('../src/hud/render.js', () => ({ render: async () => 'status line' }));
    await import('../src/hud/index.js');
    await vi.advanceTimersByTimeAsync(0);

    expect(written).toEqual(['status line']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['is late', () => new Promise<never>(() => {})],
    ['fails', () => Promise.reject(new Error('part crashed'))],
  ])('draws the rest and names the part when one %s', async (_name, gatherGitStatus) => {
    vi.doMock('../src/hud/git.js', () => ({ gatherGitStatus }));
    const drawn: GatherContext[] = [];
    vi.doMock('../src/hud/render.js', () => ({
      render: async (ctx: GatherContext) => {
        drawn.push(ctx);
        return 'the rest';
      },
    }));
    await import('../src/hud/index.js');
    await vi.advanceTimersByTimeAsync(PART_LIMIT_MS);

    expect(written).toEqual(['the rest']);
    expect(drawn[0]).toMatchObject({ git: null, notReady: ['git'] });
    // The part can still run, so the process ends itself.
    await vi.advanceTimersByTimeAsync(EXIT_GRACE_MS);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('names the values that a part reports as late', async () => {
    vi.doMock('../src/hud/git.js', () => ({ gatherGitStatus: async () => ({ branch: 'main', timedOut: true }) }));
    vi.doMock('../src/hud/tokenmeter.js', () => ({
      gatherTokenmeterReading: async () => ({ codex: null, limits: [], timedOut: true }),
    }));
    let notReady: GatherContext['notReady'];
    vi.doMock('../src/hud/render.js', () => ({
      render: async (ctx: GatherContext) => {
        notReady = ctx.notReady;
        return '';
      },
    }));
    await import('../src/hud/index.js');
    await vi.advanceTimersByTimeAsync(0);

    expect(notReady).toEqual(['git', 'quota']);
  });

  it('says that the line is not ready when the render outlasts the overall timeout', async () => {
    vi.doMock('../src/hud/render.js', () => ({ render: () => new Promise<string>(() => {}) }));
    await import('../src/hud/index.js');
    await vi.advanceTimersByTimeAsync(OVERALL_TIMEOUT_MS - 1);
    expect(written).toEqual([]);
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(written).toEqual([NOT_READY_LINE]);
    await vi.advanceTimersByTimeAsync(EXIT_GRACE_MS);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('says that the line is not ready when the render fails', async () => {
    vi.doMock('../src/hud/render.js', () => ({
      render: async () => {
        throw new Error('component crashed');
      },
    }));
    await import('../src/hud/index.js');
    await vi.advanceTimersByTimeAsync(0);

    expect(written).toEqual([NOT_READY_LINE]);
  });
});
