import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { walkFiles } from '../helpers.js';

const sourceDir = fileURLToPath(new URL('../../src/', import.meta.url));
const proxyCommandFile = 'cli/commands/proxy.ts';
const removalHelper = 'removeProviderBlock';
const savedOffFile = 'core/proxy-state.ts';
const savedOffHelper = 'applySavedOffKeys';
const wrappers = new Set(['reapplyAgentMapping', 'revertExternalAgents']);
const locked = new Set(['writeRoutingConfig', 'writeRoutingConfigHot', 'commitCandidate', 'applyExplicitBlockChange', 'reapplyAgentMappingLocked', removalHelper, savedOffHelper]);

function scan(source: string, filename: string): string[] {
  const tree = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  const errors: string[] = [];
  function visit(node: ts.Node, insideLock = false, owner?: string): void {
    const declaration = ts.isFunctionDeclaration(node) ? node : undefined;
    const name = declaration?.name?.text;
    const blockOwner = filename === proxyCommandFile || filename === savedOffFile ? name ?? owner : undefined;
    const mayChangeBlock = filename === savedOffFile ? blockOwner === savedOffHelper
      : blockOwner === 'runEnableLocked' || blockOwner === 'runProvider';
    const holdsLock = insideLock || (ts.isFunctionLike(node) && (
      node.parameters.some(param => param.type?.getText() === 'ProxyUpdateLock' && param.questionToken === undefined) ||
      (ts.isCallExpression(node.parent) && /^(withProxyUpdateLock|runProxyUpdate)$/.test(node.parent.expression.getText()))));
    if (ts.isCallExpression(node)) {
      const call = node.expression.getText();
      if (holdsLock && wrappers.has(call)) errors.push(`Nested lock: ${call}`);
      if (call === 'applyExplicitBlockChange' && !(holdsLock && (mayChangeBlock || blockOwner === removalHelper))) {
        errors.push(`Unexpected block writer: ${filename}`);
      }
    }
    if (ts.isIdentifier(node) && node.text === removalHelper) {
      const isDeclaration = ts.isFunctionDeclaration(node.parent) && node.parent.name === node;
      const isDirectCall = ts.isCallExpression(node.parent) && node.parent.expression === node;
      if (!isDeclaration && !(isDirectCall && mayChangeBlock && holdsLock)) {
        errors.push(`Unexpected block removal helper use: ${filename}`);
      }
    }
    if (name !== undefined && locked.has(name) &&
        declaration?.parameters[0]?.type?.getText() !== 'ProxyUpdateLock') errors.push(`Missing handle: ${name}`);
    ts.forEachChild(node, child => visit(child, holdsLock, blockOwner));
  }
  visit(tree);
  return errors;
}

describe('proxy update lock call sites', () => {
  it('requires a held handle and keeps wrapper calls outside the same lock', () => {
    const files = walkFiles(sourceDir, file => file.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(0);
    expect(files.flatMap(file => scan(readFileSync(file, 'utf8'), relative(sourceDir, resolve(file))))).toEqual([]);
  });

  it('detects nested wrappers, missing handles, and unapproved explicit writers', () => {
    expect(scan(`
      function example(handle: ProxyUpdateLock) { reapplyAgentMapping(opts); }
      function writeRoutingConfig(dir: string) {}
      applyExplicitBlockChange(handle, change, base);
    `, 'other.ts')).toEqual([
      'Nested lock: reapplyAgentMapping', 'Missing handle: writeRoutingConfig', 'Unexpected block writer: other.ts',
    ]);
  });

  it('allows the saved-off writer only its own block change', () => {
    const call = (name: string) => `function ${name}(handle: ProxyUpdateLock) { applyExplicitBlockChange(handle, change, base); }`;
    expect(scan(call('applySavedOffKeys'), 'core/proxy-state.ts')).toEqual([]);
    expect(scan(call('other'), 'core/proxy-state.ts')).toEqual(['Unexpected block writer: core/proxy-state.ts']);
    expect(scan(call('applySavedOffKeys'), 'other.ts')).toEqual(['Unexpected block writer: other.ts']);
  });

  it.each([
    ['a different command with a lock', 'function runProviderStatus(handle: ProxyUpdateLock) { removeProviderBlock(handle, id); }'],
    ['the provider command without a lock', 'function runProvider() { removeProviderBlock(handle, id); }'],
    ['a reference that can escape the lock', 'function runEnableLocked(handle: ProxyUpdateLock) { return removeProviderBlock; }'],
  ])('rejects the removal helper from %s', (_, source) => {
    expect(scan(source, 'cli/commands/proxy.ts')).toEqual(['Unexpected block removal helper use: cli/commands/proxy.ts']);
  });
});
