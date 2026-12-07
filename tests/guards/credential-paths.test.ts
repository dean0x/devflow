import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';
import { ROOT, walkFiles, type CorpusEntry } from '../helpers.js';

const forbidden = /\bauth\.json\b|\.codex[/\\]|\bcredentials\.[a-z0-9]+|\.netrc\b|\bfind-generic-password\b|\b(?:decode[_-]?jwt|jwt[_-]?decode)\w*/i;

function collectCredentialReferences(corpus: readonly CorpusEntry[]): string[] {
  return corpus.flatMap(entry => entry.content.split('\n').flatMap((line, index) =>
    forbidden.test(line) ? [`${entry.path}:${index + 1}`] : []));
}

it('keeps credential paths and JWT decoders out of Devflow runtime sources', () => {
  const src = join(ROOT, 'src');
  // Prompt prose and settings templates describe sensitive paths but do not read them.
  const sources = walkFiles(src, file => /\.(?:[cm]?[jt]s|sh)$/.test(file) || !/\.[\w-]+$/.test(file));
  const corpus = sources.map(file => ({ path: relative(src, file), content: readFileSync(file, 'utf8') }));
  expect(corpus.map(entry => entry.path)).toContain('assets/scripts/hooks/ensure-proxy');
  expect(corpus.map(entry => entry.path)).toContain('cli/commands/proxy.ts');
  expect(collectCredentialReferences(corpus)).toEqual([]);
});

it.each(['auth.json', '.codex/', 'credentials.json', '.netrc', 'find-generic-password', 'decodeJwtPayload', 'jwt-decode']) (
  'reports a known-bad %s reference', content => {
    expect(collectCredentialReferences([{ path: 'example.ts', content }])).toEqual(['example.ts:1']);
  },
);

it('does not match the relay health path', () => {
  expect(collectCredentialReferences([{ path: 'relay.ts', content: '/__subswitch/health' }])).toEqual([]);
});
