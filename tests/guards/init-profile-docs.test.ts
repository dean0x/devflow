import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ROOT } from '../helpers.js';

const PAGES = [
  ['README.md', /On a new install, Recommended[^\n]+the gate level to `lean`/u, /In other runs, `standard` applies/u],
  ['docs/reference/init.md', /Recommended sets the gate level to `lean`/u, /If no level is set, `standard` applies/u],
  ['docs/cli-reference.md', /Recommended sets `lean` on a new install/u, /In other runs, `standard` applies/u],
  ['docs/team-settings.md', /On a new install, the recommended settings[^\n]+machine default to `lean`/u, /`standard` applies when neither is set/u],
] as const;

function missingClaims(text: string, recommended: RegExp, fallback: RegExp): string[] {
  return [
    ...(!recommended.test(text) ? ['lean on a new install with Recommended'] : []),
    ...(!fallback.test(text) ? ['standard when there is no saved choice'] : []),
  ];
}

it.each(PAGES)('%s gives the Recommended and fallback gate levels', (page, recommended, fallback) => {
  const text = readFileSync(join(ROOT, page), 'utf8');
  expect(missingClaims(text, recommended, fallback)).toEqual([]);
  expect(missingClaims(text.replace(recommended, ''), recommended, fallback)).toEqual(['lean on a new install with Recommended']);
  expect(missingClaims(text.replace(fallback, ''), recommended, fallback)).toEqual(['standard when there is no saved choice']);
});
