/**
 * settings-atomic-write — every write of a Claude settings file in `src/` goes
 * through `writeSettingsFileAtomic` (D-SETTINGS-ATOMIC, src/core/fs-atomic.ts).
 *
 * The rule: a write call (`writeFile`, `writeFileSync`, `appendFile`,
 * `appendFileSync`, `writeFileAtomicExclusive`, `copyFile`) whose first argument
 * names a settings path is a violation. Managed settings (`managed-settings.json`,
 * written through sudo) are a different file with their own writer and are not
 * matched.
 *
 * What a green run does NOT prove: the matcher reads the target argument
 * as spelled, so a settings path held in a variable whose name does not say
 * "settings" is not seen. Every current writer names it `settingsPath` or
 * `userSettingsPath…`. The reach tests check calls to both atomic settings writers.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import * as path from 'path';
import ts from 'typescript';
import { ROOT, walkFiles } from '../helpers.js';

const DIRECT_WRITER = 'writeSettingsFileAtomic';
const TARGET_WRITER = 'writeTargetSettings';
const RAW_WRITERS = new Set(['writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'writeFileAtomicExclusive', 'copyFile']);
const SETTINGS_TARGET_RE = /settings/i;
const MANAGED_TARGET_RE = /managed/i;

interface Source { readonly rel: string; readonly content: string }

function callName(callee: ts.Expression): string | undefined {
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return undefined;
}

function scanWrites(sources: readonly Source[]) {
  const directWriters = new Set<string>();
  const targetWriters = new Set<string>();
  const offenders: string[] = [];
  for (const { rel, content } of sources) {
    const file = ts.createSourceFile(rel, content, ts.ScriptTarget.Latest);
    function visit(node: ts.Node): void {
      if (ts.isCallExpression(node)) {
        const name = callName(node.expression);
        if (name === DIRECT_WRITER) directWriters.add(rel);
        else if (name === TARGET_WRITER) targetWriters.add(rel);
        else if (name !== undefined && RAW_WRITERS.has(name)) {
          const target = node.arguments[0]?.getText(file);
          if (target !== undefined && SETTINGS_TARGET_RE.test(target) && !MANAGED_TARGET_RE.test(target)) {
            offenders.push(`${rel}: ${name}(${target}, …)`);
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return { directWriters, targetWriters, offenders };
}

function probeNonAtomicWrites(content: string): string[] {
  return scanWrites([{ rel: 'probe.ts', content }]).offenders;
}

const SRC = path.join(ROOT, 'src');
const CORPUS: Source[] = walkFiles(SRC, f => f.endsWith('.ts'))
  .map(abs => ({ rel: path.relative(ROOT, abs), content: readFileSync(abs, 'utf-8') }))
  .filter(s => s.rel !== path.join('src', 'core', 'fs-atomic.ts'));
const SCAN = scanWrites(CORPUS);

describe('D-SETTINGS-ATOMIC: settings.json is written only through writeSettingsFileAtomic', () => {
  it.each([
    'src/cli/commands/debug.ts',
    'src/cli/commands/uninstall.ts',
    'src/targets/claude-code/install-targets.ts',
    'src/targets/claude-code/post-install.ts',
  ])('reaches the direct settings writer in %s', (rel) => {
    expect(SCAN.directWriters.has(rel)).toBe(true);
  });

  it.each([
    'src/cli/commands/init.ts',
    'src/cli/commands/hud.ts',
    'src/cli/commands/flags.ts',
  ])('reaches the target settings writer in %s', (rel) => {
    expect(SCAN.targetWriters.has(rel)).toBe(true);
  });

  it('no other write call targets a settings path', () => {
    expect(SCAN.offenders).toEqual([]);
  });

  it('reports the complete inline settings path in a raw write', () => {
    expect(probeNonAtomicWrites('await fs.writeFile(getInstallTarget(claudeDir).settingsPath, updated);'))
      .toEqual(['probe.ts: writeFile(getInstallTarget(claudeDir).settingsPath, …)']);
  });

  it('allows the target settings writer with an inline path', () => {
    expect(probeNonAtomicWrites('await writeTargetSettings(getInstallTarget(claudeDir).settingsPath, updated);'))
      .toEqual([]);
  });

  it.each([
    ['a plain writeFile', "await fs.writeFile(settingsPath, updated, 'utf-8');"],
    ['a sync write', 'writeFileSync(userSettingsPath, body);'],
    ['the non-following atomic writer', 'await writeFileAtomicExclusive(settingsPath, merged);'],
  ])('red probe: %s is reported', (_label, line) => {
    expect(probeNonAtomicWrites(line)).toHaveLength(1);
  });

  it('the helper itself, and managed settings, are not reported', () => {
    expect(probeNonAtomicWrites([
      'await writeSettingsFileAtomic(settingsPath, updated);',
      "await fs.writeFile(managedSettingsPath, content, 'utf-8');",
    ].join('\n'))).toEqual([]);
  });
});
