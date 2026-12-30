/**
 * @file curation-move-notice.ts
 *
 * Where the markers of the `curation-move` shim stand for a project. The tests of the
 * shim compare its paths with these.
 */

import * as path from 'node:path';
import { curationMoveMarkerKey } from './project-paths.js';

/**
 * The markers the `curation-move` shim writes: `refused` for a refusal or a failure
 * of the move, whose file ends in `.skip`, and `tracked` or `unknown` for a move that
 * git stopped.
 */
export type MoveMarkerKind = 'refused' | 'tracked' | 'unknown';

/** The file suffix of each marker kind, as the shim writes it. */
const MARKER_SUFFIX: Readonly<Record<MoveMarkerKind, string>> = {
  refused: 'skip',
  tracked: 'tracked',
  unknown: 'unknown',
};

/**
 * The marker the `curation-move` shim writes for the ledger root `root`:
 * `<home>/.devflow/logs/curation-move.<key>.<suffix>`, the key being the root's
 * {@link curationMoveMarkerKey}. Without `kind` it is the refusal marker (`refused`, the
 * suffix `skip`). The shim builds the same paths in `_df_cm_markers`
 * (src/assets/scripts/hooks/curation-move); tests/shell-hooks.test.ts runs that function
 * and requires the two to agree for short, long and non-ASCII roots. Every marker stands
 * outside the project, so a skipped move writes nothing into it.
 */
export function getCurationMoveMarkerPath(home: string, root: string, kind: MoveMarkerKind = 'refused'): string {
  return path.join(home, '.devflow', 'logs', `curation-move.${curationMoveMarkerKey(root)}.${MARKER_SUFFIX[kind]}`);
}
