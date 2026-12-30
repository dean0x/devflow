/**
 * @file project-paths.ts
 *
 * Centralized path construction for all project-relative directories and files.
 *
 * DESIGN: Every function takes `projectRoot: string` (an absolute path to the
 * git repository root or worktree root) and returns an absolute path string.
 * All construction uses `path.join()` — no string concatenation.
 *
 * ARCHITECTURE: This module is the single source of truth for path layout.
 *
 * CJS COUNTERPART: src/assets/scripts/hooks/lib/project-paths.cjs holds each function
 * of this file under the same name, with the same answer. Keep them in sync.
 */

import * as path from 'path';

// ---------------------------------------------------------------------------
// The rename's names: the old names in one frozen block, the new ones beside it
// ---------------------------------------------------------------------------

/**
 * The old names of the curation data, in one place. Uninstall matches them. The CJS
 * mirror lists the same names (tests/project-paths.test.ts pins both).
 */
export const LEGACY_NAMES = Object.freeze({
  /** The old ledger folder under .devflow/. */
  folder: 'learning',
  /** The prefix of the folder the move leaves behind: `<prefix><UTC stamp>-<random>`. */
  backupPrefix: 'learning.backup-',
  /** The old project tuning file, inside the old folder. */
  tuningFile: 'learning.json',
});

/** The new ledger folder under .devflow/. */
export const CURATION_DIR_NAME = 'curation';

/** The new project tuning file, inside the new folder. */
export const CURATION_TUNING_FILE_NAME = 'curation.json';

/**
 * The names of the ledger move's lock and journal in the machine directory (`~/.devflow`):
 * `<prefix><16 hex characters of the root key><suffix>`. Uninstall matches them by these
 * constants, and the CJS mirror builds the paths from its own copy of the same three
 * values (tests/project-paths.test.ts pins both).
 */
export const MOVE_LOCK_PREFIX = '.curation-move-';
export const MOVE_LOCK_SUFFIX = '.lock';
export const MOVE_JOURNAL_SUFFIX = '.journal';

// ---------------------------------------------------------------------------
// Core directories
// ---------------------------------------------------------------------------

/** .devflow/memory/ — legacy data checked at uninstall */
export function getMemoryDir(projectRoot: string): string {
  return path.join(projectRoot, '.devflow', 'memory');
}

/** .devflow/features/ — per-feature knowledge bases */
export function getFeaturesDir(projectRoot: string): string {
  return path.join(projectRoot, '.devflow', 'features');
}

// ---------------------------------------------------------------------------
// Feature config (neutral .devflow root — not inside curation/)
// ---------------------------------------------------------------------------

/** .devflow/config.json — per-repo facts {reviewPublication, tracker override} */
export function getFeatureConfigPath(projectRoot: string): string {
  return path.join(projectRoot, '.devflow', 'config.json');
}
