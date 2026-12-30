/**
 * Tests for src/core/project-paths.ts (TypeScript module) and
 * src/assets/scripts/hooks/lib/project-paths.cjs (CJS counterpart).
 *
 * Goals:
 * 1. Each function returns the expected path under a given projectRoot.
 * 2. TypeScript and CJS modules produce identical output for every function.
 * 3. Functions handle trailing slashes and normalised paths correctly.
 */

import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

// Import TypeScript module (ESM)
import {
  getMemoryDir,
  getFeaturesDir,
  getFeatureConfigPath,
  LEGACY_NAMES,
  CURATION_DIR_NAME,
  CURATION_TUNING_FILE_NAME,
  MOVE_LOCK_PREFIX,
  MOVE_LOCK_SUFFIX,
  MOVE_JOURNAL_SUFFIX,
} from '../src/core/project-paths.js';
import * as tsPathsNs from '../src/core/project-paths.js';

// Load CJS module
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const requireCjs = createRequire(import.meta.url);
const cjsPaths = requireCjs(path.join(__dirname, '..', 'src', 'assets', 'scripts', 'hooks', 'lib', 'project-paths.cjs'));

const ROOT = '/some/project';

describe('project-paths TypeScript module', () => {
  describe('core directories', () => {
    it('getMemoryDir returns .devflow/memory/', () => {
      expect(getMemoryDir(ROOT)).toBe('/some/project/.devflow/memory');
    });

    it('getFeaturesDir returns .devflow/features/', () => {
      expect(getFeaturesDir(ROOT)).toBe('/some/project/.devflow/features');
    });
  });

  describe('feature config', () => {
    it('getFeatureConfigPath returns .devflow/config.json', () => {
      expect(getFeatureConfigPath(ROOT)).toBe('/some/project/.devflow/config.json');
    });
  });

  describe('path normalisation', () => {
    it('handles a root path that ends with a slash', () => {
      // path.join strips trailing slashes
      expect(getMemoryDir('/some/project/')).toBe('/some/project/.devflow/memory');
    });

    it('returns absolute paths', () => {
      expect(path.isAbsolute(getMemoryDir(ROOT))).toBe(true);
      expect(path.isAbsolute(getFeaturesDir(ROOT))).toBe(true);
    });
  });
});

// ---------------------------------------------------------------------------
// CJS parity tests — verify TypeScript and CJS modules agree on every function
// ---------------------------------------------------------------------------

describe('CJS project-paths parity', () => {
  const functions: Array<{
    name: string;
    ts: (root: string) => string;
    cjs: (root: string) => string;
  }> = [
    { name: 'getMemoryDir', ts: getMemoryDir, cjs: cjsPaths.getMemoryDir },
    { name: 'getFeaturesDir', ts: getFeaturesDir, cjs: cjsPaths.getFeaturesDir },
    { name: 'getFeatureConfigPath', ts: getFeatureConfigPath, cjs: cjsPaths.getFeatureConfigPath },
  ];

  for (const { name, ts, cjs } of functions) {
    it(`${name} — TypeScript and CJS agree`, () => {
      expect(cjs(ROOT)).toBe(ts(ROOT));
    });
  }

  it('getFeatureConfigPath returns .devflow/config.json in both TS and CJS', () => {
    expect(getFeatureConfigPath(ROOT)).toBe('/some/project/.devflow/config.json');
    expect(cjsPaths.getFeatureConfigPath(ROOT)).toBe('/some/project/.devflow/config.json');
  });

  // A function that only one module holds drifts with no test.
  it('each TypeScript function has a CJS twin', () => {
    const tsNames = Object.keys(tsPathsNs)
      .filter(k => typeof (tsPathsNs as Record<string, unknown>)[k] === 'function');
    expect(tsNames.length).toBeGreaterThan(0);
    expect(tsNames.filter(k => typeof (cjsPaths as Record<string, unknown>)[k] !== 'function')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The rename's name blocks: the old names live in one frozen block per mirror,
// the new folder and tuning file names beside it.
// ---------------------------------------------------------------------------

describe('curation rename name blocks', () => {
  it('LEGACY_NAMES lists the old folder, backup prefix and tuning file, in both mirrors', () => {
    const expected = { folder: 'learning', backupPrefix: 'learning.backup-', tuningFile: 'learning.json' };
    expect(LEGACY_NAMES).toEqual(expected);
    expect(cjsPaths.LEGACY_NAMES).toEqual(expected);
  });

  it('LEGACY_NAMES is frozen in both mirrors, so no caller can rewrite an old name', () => {
    expect(Object.isFrozen(LEGACY_NAMES)).toBe(true);
    expect(Object.isFrozen(cjsPaths.LEGACY_NAMES)).toBe(true);
  });

  it('both mirrors name the curation folder and tuning file the same', () => {
    expect(CURATION_DIR_NAME).toBe('curation');
    expect(cjsPaths.CURATION_DIR_NAME).toBe(CURATION_DIR_NAME);
    expect(CURATION_TUNING_FILE_NAME).toBe('curation.json');
    expect(cjsPaths.CURATION_TUNING_FILE_NAME).toBe(CURATION_TUNING_FILE_NAME);
  });

});

describe('the machine-side move names (CJS only)', () => {
  const MACHINE = '/home/dean/.devflow';

  it('the key is the first 16 hex characters of the sha256 of the root path', () => {
    const key = cjsPaths.curationMoveLockKey('/some/ledger/root');
    expect(key).toMatch(/^[0-9a-f]{16}$/);
    expect(cjsPaths.curationMoveLockKey('/some/ledger/root')).toBe(key);
    expect(cjsPaths.curationMoveLockKey('/some/other/root')).not.toBe(key);
  });

  it('the lock directory and the journal file sit in the machine directory under one key', () => {
    const key = cjsPaths.curationMoveLockKey('/some/ledger/root');
    expect(cjsPaths.curationMoveLockDir(MACHINE, '/some/ledger/root')).toBe(`${MACHINE}/.curation-move-${key}.lock`);
    expect(cjsPaths.curationMoveJournalPath(MACHINE, '/some/ledger/root')).toBe(`${MACHINE}/.curation-move-${key}.journal`);
  });
});

// ---------------------------------------------------------------------------
// One source per name (ARCH-5): every helper builds its path from the name constants.
// ---------------------------------------------------------------------------

describe('one source per name', () => {
  const ROOT_DIR = path.join(__dirname, '..');
  const HOOKS = path.join(ROOT_DIR, 'src', 'assets', 'scripts', 'hooks');
  const MIRRORS = [
    ['src/core/project-paths.ts', path.join(ROOT_DIR, 'src', 'core', 'project-paths.ts')],
    ['hooks/lib/project-paths.cjs', path.join(HOOKS, 'lib', 'project-paths.cjs')],
  ] as const;
  const read = (file: string): string => fs.readFileSync(file, 'utf-8');

  /** The lines of `text` that hold `literal`, as `n: line`. */
  const linesWith = (text: string, literal: string): string[] =>
    text.split('\n').flatMap((line, i) => (line.includes(literal) ? [`${i + 1}: ${line.trim()}`] : []));

  for (const [label, file] of MIRRORS) {
    it(`${label}: the 'curation' literal stands only at CURATION_DIR_NAME`, () => {
      expect(linesWith(read(file), "'curation'")).toEqual([expect.stringMatching(/const CURATION_DIR_NAME = 'curation';$/)]);
    });

    it(`${label}: the 'curation.json' literal stands only at CURATION_TUNING_FILE_NAME`, () => {
      expect(linesWith(read(file), "'curation.json'")).toEqual([expect.stringMatching(/const CURATION_TUNING_FILE_NAME = 'curation\.json';$/)]);
    });

    it(`${label}: an old name stands only in the LEGACY_NAMES block, which keeps all three`, () => {
      expect(linesWith(read(file), "'learning")).toEqual([
        expect.stringContaining("folder: 'learning',"),
        expect.stringContaining("backupPrefix: 'learning.backup-',"),
        expect.stringContaining("tuningFile: 'learning.json',"),
      ]);
    });
  }

  it('the move lock and journal names are the same in both mirrors, and uninstall holds no copy of the prefix', () => {
    expect([MOVE_LOCK_PREFIX, MOVE_LOCK_SUFFIX, MOVE_JOURNAL_SUFFIX]).toEqual(['.curation-move-', '.lock', '.journal']);
    expect([cjsPaths.MOVE_LOCK_PREFIX, cjsPaths.MOVE_LOCK_SUFFIX, cjsPaths.MOVE_JOURNAL_SUFFIX]).toEqual([MOVE_LOCK_PREFIX, MOVE_LOCK_SUFFIX, MOVE_JOURNAL_SUFFIX]);
    const uninstallCode = read(path.join(ROOT_DIR, 'src', 'cli', 'commands', 'uninstall.ts'))
      .split('\n')
      .filter((line) => !/^\s*(\*|\/\*|\/\/)/.test(line))
      .join('\n');
    expect(linesWith(uninstallCode, 'curation-move-'), 'non-vacuity: the scan reads code').toEqual([]);
    expect(uninstallCode).toContain('MOVE_LOCK_PREFIX');
  });

});
