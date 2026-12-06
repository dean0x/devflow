import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { walkFiles } from '../helpers.js';

const sourceDir = fileURLToPath(new URL('../../src/', import.meta.url));
const wrappers = new Set(['reapplyAgentMapping', 'revertExternalAgents']);
const locked = new Set(['writeRoutingConfig', 'writeRoutingConfigHot', 'commitCandidate', 'applyExplicitBlockChange', 'reapplyAgentMappingLocked']);
const explicitOwner = /^(runEnableLocked|runProvider\w*)$/;

function scan(source: string, filename: string): string[] {
  const tree = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  const errors: string[] = [];
  function visit(node: ts.Node, insideLock = false, explicit = false): void {
    const mayChangeBlock = explicit || (filename === 'cli/commands/proxy.ts' && ts.isFunctionDeclaration(node) &&
      node.name !== undefined && explicitOwner.test(node.name.text));
    const holdsLock = insideLock || (ts.isFunctionLike(node) && (
      node.parameters.some(param => param.type?.getText() === 'ProxyUpdateLock' && param.questionToken === undefined) ||
      (ts.isCallExpression(node.parent) && /^(withProxyUpdateLock|runProxyUpdate)$/.test(node.parent.expression.getText()))));
    if (ts.isCallExpression(node)) {
      const call = node.expression.getText();
      if (holdsLock && wrappers.has(call)) errors.push(`Nested lock: ${call}`);
      if (call === 'applyExplicitBlockChange' && !(mayChangeBlock && holdsLock)) errors.push(`Unexpected block writer: ${filename}`);
    }
    if (ts.isFunctionDeclaration(node) && node.name && locked.has(node.name.text) &&
        node.parameters[0]?.type?.getText() !== 'ProxyUpdateLock') errors.push(`Missing handle: ${node.name.text}`);
    ts.forEachChild(node, child => visit(child, holdsLock, mayChangeBlock));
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
});
