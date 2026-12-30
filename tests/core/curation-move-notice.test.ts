/**
 * The marker paths of the `curation-move` shim. The shim's own copy is pinned in
 * tests/shell-hooks.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getCurationMoveMarkerPath } from '../../src/core/curation-move-notice.js';
import { curationMoveMarkerKey } from '../../src/core/project-paths.js';

describe('getCurationMoveMarkerPath', () => {
  it('is the refusal marker under the home directory, named by the root key', () => {
    expect(getCurationMoveMarkerPath('/home/dean', '/work/project')).toBe(
      path.join('/home/dean', '.devflow', 'logs', `curation-move.${curationMoveMarkerKey('/work/project')}.skip`),
    );
  });

  it('names the refusal marker with the file suffix skip, and the skip markers by the same key', () => {
    const key = curationMoveMarkerKey('/work/project');
    expect(getCurationMoveMarkerPath('/home/dean', '/work/project', 'tracked')).toBe(
      path.join('/home/dean', '.devflow', 'logs', `curation-move.${key}.tracked`),
    );
    expect(getCurationMoveMarkerPath('/home/dean', '/work/project', 'unknown')).toBe(
      path.join('/home/dean', '.devflow', 'logs', `curation-move.${key}.unknown`),
    );
    expect(getCurationMoveMarkerPath('/home/dean', '/work/project', 'refused')).toBe(getCurationMoveMarkerPath('/home/dean', '/work/project'));
  });

  it('keeps a short root and a non-ASCII root distinct, each under its own key', () => {
    const short = getCurationMoveMarkerPath('/h', '/a');
    const unicode = getCurationMoveMarkerPath('/h', '/tmp/ünï/projéct');
    expect(short).toBe(path.join('/h', '.devflow', 'logs', 'curation-move.' + curationMoveMarkerKey('/a') + '.skip'));
    expect(unicode).toBe(path.join('/h', '.devflow', 'logs', 'curation-move.44e2d000__tmp___n___proj__ct.skip'));
    expect(short).not.toBe(unicode);
  });
});
