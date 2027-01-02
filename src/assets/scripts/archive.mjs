#!/usr/bin/env node

import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import consent from './lib/archive-consent.cjs';
import runtime from './lib/archive-runtime.cjs';

const CLEANUP_VERSION_FLAG = '--devflow-cleanup-version';
const prefix = `${CLEANUP_VERSION_FLAG}=`;
const args = process.argv.slice(2);
const cleanupArgs = args.filter(arg => arg === CLEANUP_VERSION_FLAG || arg.startsWith(prefix));

function archiveInvocation() {
  let devflowDir;
  try {
    devflowDir = join(realpathSync.native(homedir()), '.devflow');
  } catch {
    return undefined;
  }
  const selected = consent.readConsent(devflowDir);
  if (!selected.ok || selected.value.kind !== 'valid') return undefined;
  const saved = selected.value.consent.bundle;
  let version = saved;
  if (cleanupArgs.length > 0) {
    if (cleanupArgs.length !== 1 || !args[0].startsWith(prefix) || args[1] !== 'uninstall') return undefined;
    version = args[0].slice(prefix.length);
    if (!runtime.isArchiveVersion(version)) return undefined;
    const terms = runtime.compareArchiveTerms(saved, version);
    if (terms !== 'same' && terms !== 'higher') return undefined;
  }
  const bin = runtime.checkInstalledArchive(devflowDir, version);
  if (!bin.ok) return undefined;
  return { bin: pathToFileURL(bin.value).href, consentFile: consent.consentPath(devflowDir) };
}

const invocation = archiveInvocation();
if (invocation !== undefined) {
  // The archive records this entry, not the versioned bin, in the hook commands.
  process.env.ARCHIVE_CONSENT_FILE = invocation.consentFile;
  if (cleanupArgs.length > 0) process.argv.splice(2, 1);
  await import(invocation.bin);
} else if (cleanupArgs.length > 0) {
  process.exitCode = 1;
} else if (args[0] === 'notes') {
  process.stdout.write('(none)\n');
}
