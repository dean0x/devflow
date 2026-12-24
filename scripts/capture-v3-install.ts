import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../tests/helpers.js';
import {
  captureBaseline, createSandbox, diffTree, excludeGitAndLogs, normaliseText,
  readPackageVersion, readTree, removeSandbox, runCliOk, snapshotNormaliser,
} from '../tests/install-snapshot-helpers.js';

// Run with a build of 88fafb71: ./node_modules/.bin/tsx scripts/capture-v3-install.ts
// The rule in the fixture is from 92ba4aae^:shared/rules/commands.md. A clean 3.32 install does not ship it.
const version = readPackageVersion();
if (version !== '3.32.0') throw new Error('Build the version 3.32.0 source before capture.');
const fixture = join(ROOT, 'tests', 'fixtures', 'v3-install');
const sb = createSandbox();
try {
  const baseline = captureBaseline(sb);
  runCliOk(sb, ['init', '--recommended', '--ambient', '--memory', '--curation', '--security', 'user']);
  const manifest = readFileSync(join(sb.home, '.devflow', 'manifest.json'), 'utf-8');
  const data = JSON.parse(manifest);
  if (data.version !== version || Object.hasOwn(data, 'installFormat') ||
      data.features.memory !== true || data.features.ambient !== true || data.features.curation !== true) {
    throw new Error('Capture requires the original 3.32.0 install with memory, ambient mode and curation on.');
  }
  const normaliser = snapshotNormaliser(sb);
  const settings = readFileSync(join(sb.home, '.claude', 'settings.json'), 'utf-8');
  writeFileSync(join(fixture, 'manifest.json'), normaliseText(manifest, normaliser));
  writeFileSync(join(fixture, 'settings.json'), normaliseText(settings, normaliser));
  const capturePaths = (root: string, before: typeof baseline.home, label: string): string[] => {
    const after = readTree(root, excludeGitAndLogs, false);
    return diffTree(before, after).added.filter(p => after.get(p)?.kind === 'file').map(p => `${label}/${p}`);
  };
  const paths = [...capturePaths(sb.home, baseline.home, 'home'), ...capturePaths(sb.repo, baseline.repo, 'repo')];
  writeFileSync(join(fixture, 'paths.txt'), paths.join('\n') + '\n');
} finally {
  removeSandbox(sb);
}
