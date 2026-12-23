#!/usr/bin/env node

import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import consent from './lib/archive-consent.cjs';
import runtime from './lib/archive-runtime.cjs';

function archiveInvocation() {
  let devflowDir;
  try {
    devflowDir = join(realpathSync.native(homedir()), '.devflow');
  } catch {
    return undefined;
  }
  const selected = consent.readConsent(devflowDir);
  if (!selected.ok || selected.value.kind !== 'valid') return undefined;
  const bin = runtime.checkArchiveRuntime(runtime.archiveBundleBin(devflowDir, selected.value.consent.bundle));
  if (!bin.ok) return undefined;
  return { bin: pathToFileURL(bin.value).href, consentFile: consent.consentPath(devflowDir) };
}

const invocation = archiveInvocation();
if (invocation !== undefined) {
  // The archive records this entry, not the versioned bin, in the hook commands.
  process.env.ARCHIVE_CONSENT_FILE = invocation.consentFile;
  await import(invocation.bin);
} else if (process.argv[2] === 'notes') {
  process.stdout.write('(none)\n');
}
