import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DEVFLOW_PLUGINS, partitionSelectablePlugins } from '../../src/core/plugins.js';
import { detectLanguagePlugins } from '../../src/core/project-languages.js';

const { language } = partitionSelectablePlugins(DEVFLOW_PLUGINS);

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'devflow-languages-'));
  execFileSync('git', ['init', '-q', root]);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function addFile(name: string): void {
  mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  writeFileSync(path.join(root, name), '\n');
}

describe('detectLanguagePlugins', () => {
  it.each([
    ['src/a.ts', ['devflow-typescript']],
    ['src/App.tsx', ['devflow-typescript', 'devflow-react', 'devflow-accessibility', 'devflow-ui-design']],
    ['site/main.css', ['devflow-accessibility', 'devflow-ui-design']],
    ['main.go', ['devflow-go']],
    ['src/main/java/A.java', ['devflow-java']],
    ['tool.py', ['devflow-python']],
    ['src/lib.rs', ['devflow-rust']],
    ['README.md', []],
  ])('%s gives %j', async (file, expected) => {
    addFile(file);
    expect(await detectLanguagePlugins(root, language)).toEqual(expected);
  });

  it('finds a language for every language plugin', async () => {
    ['a.ts', 'a.tsx', 'a.go', 'a.java', 'a.py', 'a.rs'].forEach(addFile);
    expect(await detectLanguagePlugins(root, language)).toEqual(language.map(plugin => plugin.name));
  });

  it('does not count an ignored file', async () => {
    writeFileSync(path.join(root, '.gitignore'), 'vendor/\n');
    addFile('vendor/lib.py');
    expect(await detectLanguagePlugins(root, language)).toEqual([]);
  });

  it('still answers when the listing is longer than the read limit', async () => {
    const long = 'n'.repeat(200);
    for (let i = 0; i < 400; i++) addFile(`${long}${i}.go`);
    expect(await detectLanguagePlugins(root, language)).toEqual(['devflow-go']);
  });

  it('gives none for a folder that git can not list', async () => {
    rmSync(path.join(root, '.git'), { recursive: true, force: true });
    addFile('main.go');
    expect(await detectLanguagePlugins(root, language)).toEqual([]);
  });
});
