// tests/decisions/curation-store-seam.test.ts
//
// The split between the curation store and the one-time ledger move: the store
// exports no move op, and its write guard reads the machine-side journal without
// loading the move module.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createRequire } from 'module';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { CURATION_MOVE, CURATION_STORE, PROJECT_PATHS } from './curation-fixtures.js';

const NODE_REQUIRE = createRequire(import.meta.url);

let tmp: string;

const MOVE_OPS = ['moveLedger', 'sweepLedgerBackups', 'backupPendingRows', 'backupQueueFiles'];

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'curation-store-seam-')));
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('the one-time ledger move is its own module', () => {
  it('the store no longer exports the move ops, and the move module does', () => {
    const store = NODE_REQUIRE(CURATION_STORE) as Record<string, unknown>;
    const mover = NODE_REQUIRE(CURATION_MOVE) as Record<string, unknown>;
    for (const name of MOVE_OPS) {
      expect(store[name], `store.${name}`).toBeUndefined();
      expect(typeof mover[name], `move.${name}`).toBe('function');
    }
  });

  it('the move lock key and the journal path come from the path helpers, which the store reads for its write guard', () => {
    const store = NODE_REQUIRE(CURATION_STORE) as Record<string, unknown>;
    const paths = NODE_REQUIRE(PROJECT_PATHS) as Record<string, unknown>;
    for (const name of ['curationMoveLockKey', 'curationMoveLockDir', 'curationMoveJournalPath']) {
      expect(store[name], `store.${name}`).toBeUndefined();
      expect(typeof paths[name], `paths.${name}`).toBe('function');
    }
  });

  describe('the store write guard reads the machine-side journal without loading the move module', () => {
    const PROBE = [
      "'use strict';",
      "const path = require('path');",
      'const [storePath, root] = process.argv.slice(2);',
      'const store = require(storePath);',
      "const result = store.withDecisionsLock('probe', root, () => ({ ok: true, value: null }));",
      'const loaded = Object.keys(require.cache).map(file => path.basename(file));',
      'process.stdout.write(JSON.stringify({ result, loaded }));',
      '',
    ].join('\n');

    /** Run one guarded write in a child with HOME at `home`; answer its Result and the lib modules it loaded. */
    function guardedWrite(root: string, home: string): { result: { ok: boolean; error?: { kind: string } }; loaded: string[] } {
      const probe = path.join(tmp, 'guard-probe.cjs');
      fs.writeFileSync(probe, PROBE, 'utf8');
      const run = spawnSync(process.execPath, [probe, CURATION_STORE, root], {
        encoding: 'utf8',
        env: { ...process.env, HOME: home },
        timeout: 60_000,
      });
      expect(run.status, run.stderr).toBe(0);
      return JSON.parse(run.stdout);
    }

    function project(name: string, oldFolder: boolean): { root: string; home: string } {
      const root = path.join(tmp, name, 'project');
      const home = path.join(tmp, name, 'home');
      fs.mkdirSync(path.join(root, '.devflow', 'curation'), { recursive: true });
      if (oldFolder) fs.mkdirSync(path.join(root, '.devflow', 'learning'));
      fs.mkdirSync(path.join(home, '.devflow'), { recursive: true });
      return { root, home };
    }

    it('a write with no journal goes on, and loads neither the move module', () => {
      const { root, home } = project('guard-clear', true);
      const { result, loaded } = guardedWrite(root, home);
      expect(result.ok).toBe(true);
      expect(loaded).toContain('curation-store.cjs');
      expect(loaded).not.toContain('curation-move.cjs');
    });

    it('a write that finds the root\'s journal beside an old folder is busy, and loads no move module', () => {
      const { root, home } = project('guard-busy', true);
      const paths = NODE_REQUIRE(PROJECT_PATHS) as { curationMoveJournalPath(machineDir: string, realRoot: string): string };
      fs.writeFileSync(paths.curationMoveJournalPath(path.join(home, '.devflow'), fs.realpathSync(root)), '{}');
      const { result, loaded } = guardedWrite(root, home);
      expect(result).toMatchObject({ ok: false, error: { kind: 'busy' } });
      expect(loaded).not.toContain('curation-move.cjs');
    });
  });
});
