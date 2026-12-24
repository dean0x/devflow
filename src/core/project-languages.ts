import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as path from 'path';
import { rulesDir } from './assets.js';
import type { PluginDefinition } from './plugins.js';

/** Time one `git ls-files` query may take. A slow repository installs no language plugin. */
const LIST_TIMEOUT_MS = 5000;

/** One file is enough to answer, so the listing is cut here. */
const LIST_MAX_BUFFER = 64 * 1024;

/** The globs in the `paths:` frontmatter of a shipped rule: the files the rule applies to. */
async function rulePaths(rule: string): Promise<string[]> {
  try {
    const text = await fs.readFile(path.join(rulesDir(), `${rule}.md`), 'utf-8');
    const line = /^paths: (\[.*\])$/m.exec(text);
    const globs: unknown = line === null ? [] : JSON.parse(line[1]);
    return Array.isArray(globs) ? globs.filter((glob): glob is string => typeof glob === 'string') : [];
  } catch {
    return [];
  }
}

/** Whether the repository holds a file that matches a glob: tracked, or new and not ignored. */
function hasMatchingFile(root: string, globs: readonly string[]): Promise<boolean> {
  if (globs.length === 0) return Promise.resolve(false);
  const args = ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...globs.map(glob => `:(glob)${glob}`)];
  return new Promise((resolve) => {
    execFile('git', args, { cwd: root, timeout: LIST_TIMEOUT_MS, maxBuffer: LIST_MAX_BUFFER, encoding: 'utf-8' },
      // A listing over the buffer is an error with partial output, and still proves a match.
      (_error, stdout) => resolve(stdout.length > 0));
  });
}

/**
 * The language plugins that fit the files of a project, in the order given.
 *
 * A plugin fits when the project holds a file that one of the plugin's rules applies to. The rule's
 * `paths:` globs are the one record of which files a language covers. A project that git can not
 * list gives none.
 */
export async function detectLanguagePlugins(
  root: string,
  languagePlugins: readonly PluginDefinition[],
): Promise<string[]> {
  const fits = await Promise.all(languagePlugins.map(async (plugin) => {
    const globs = (await Promise.all(plugin.rules.map(rulePaths))).flat();
    return hasMatchingFile(root, globs);
  }));
  return languagePlugins.filter((_, index) => fits[index]).map(plugin => plugin.name);
}
