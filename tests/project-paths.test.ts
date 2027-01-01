/**
 * Tests for src/core/project-paths.ts.
 *
 * Goals:
 * 1. Each function returns the expected path under a given projectRoot.
 * 2. Functions handle trailing slashes and normalised paths correctly.
 * 3. Every folder and file name has one source in the module.
 */

import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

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
// The names of the folders and files an earlier release made.
// ---------------------------------------------------------------------------

describe('curation name blocks', () => {
  it('LEGACY_NAMES lists the old folder, backup prefix and tuning file', () => {
    expect(LEGACY_NAMES).toEqual({ folder: 'learning', backupPrefix: 'learning.backup-', tuningFile: 'learning.json' });
  });

  it('LEGACY_NAMES is frozen, so no caller can rewrite an old name', () => {
    expect(Object.isFrozen(LEGACY_NAMES)).toBe(true);
  });

  it('names the curation folder and tuning file', () => {
    expect(CURATION_DIR_NAME).toBe('curation');
    expect(CURATION_TUNING_FILE_NAME).toBe('curation.json');
  });
});

// ---------------------------------------------------------------------------
// One source per name (ARCH-5): every helper builds its path from the name constants.
// ---------------------------------------------------------------------------

describe('one source per name', () => {
  const ROOT_DIR = path.join(import.meta.dirname, '..');
  const read = (file: string): string => fs.readFileSync(path.join(ROOT_DIR, file), 'utf-8');
  const MODULE = 'src/core/project-paths.ts';

  /** The lines of `text` that hold `literal`, as `n: line`. */
  const linesWith = (text: string, literal: string): string[] =>
    text.split('\n').flatMap((line, i) => (line.includes(literal) ? [`${i + 1}: ${line.trim()}`] : []));

  it("the 'curation' literal stands only at CURATION_DIR_NAME", () => {
    expect(linesWith(read(MODULE), "'curation'")).toEqual([expect.stringMatching(/const CURATION_DIR_NAME = 'curation';$/)]);
  });

  it("the 'curation.json' literal stands only at CURATION_TUNING_FILE_NAME", () => {
    expect(linesWith(read(MODULE), "'curation.json'")).toEqual([expect.stringMatching(/const CURATION_TUNING_FILE_NAME = 'curation\.json';$/)]);
  });

  it('an old name stands only in the LEGACY_NAMES block, which keeps all three', () => {
    expect(linesWith(read(MODULE), "'learning")).toEqual([
      expect.stringContaining("folder: 'learning',"),
      expect.stringContaining("backupPrefix: 'learning.backup-',"),
      expect.stringContaining("tuningFile: 'learning.json',"),
    ]);
  });

  it('uninstall matches the move lock and journal names by the constants, with no copy of the prefix', () => {
    expect([MOVE_LOCK_PREFIX, MOVE_LOCK_SUFFIX, MOVE_JOURNAL_SUFFIX]).toEqual(['.curation-move-', '.lock', '.journal']);
    const uninstallCode = read('src/cli/commands/uninstall.ts')
      .split('\n')
      .filter((line) => !/^\s*(\*|\/\*|\/\/)/.test(line))
      .join('\n');
    expect(linesWith(uninstallCode, 'curation-move-'), 'non-vacuity: the scan reads code').toEqual([]);
    expect(uninstallCode).toContain('MOVE_LOCK_PREFIX');
  });
});
