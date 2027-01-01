/**
 * The text of a prompt file as this system needs it.
 *
 * D-WINDOWS-PROMPT-TEXT: the sources name a skill folder `skills/devflow:<name>`, and Windows allows
 * no `:` in a folder name (D-SKILL-FOLDER-NAME in core/plugins.ts). So an install on Windows changes
 * these things in each prompt file that it writes:
 *   - a skill folder path gets the folder name of that system;
 *   - the line that reads `CLAUDE_CONFIG_DIR` also accepts a path with a drive letter;
 *   - a line that compares the current folder with a path asks for the form `C:/…`, which git and the
 *     prompts use. `$PWD` has the form `/c/…` in Git Bash;
 *   - `jq` gets `-b`, so that it ends a line with LF and not with CR LF;
 *   - `SKILL.md` states the full name `devflow:<name>`, since the folder no longer gives it.
 * On macOS and Linux every file keeps the bytes of its source. The change is the same when it is made
 * twice, so a comparison of an installed file with its source can apply it to both.
 */
import { promises as fs } from 'fs';
import * as path from 'path';

import { SKILL_NAMESPACE, skillFolderPrefix } from '../../core/plugins.js';

const SKILL_FILE = 'SKILL.md';
const POSIX_ABSOLUTE_CASE = 'case "$d" in /*) ;;';
const WINDOWS_ABSOLUTE_CASE = 'case "$d" in /*|?:*) ;;';
/** The current folder on one side of a comparison, with its quotes and the start of the other side. */
const CURRENT_FOLDER_TEST = /(\[\[? "?)\$PWD("? = ["'])/g;
/** A call of jq with options. `gh … --jq` is not one: gh has its own jq. */
const JQ_CALL = /(?<![-\w])jq -(?!b )/g;
/** The `name:` key of the frontmatter, up to its value, when the value has no namespace. */
const BARE_SKILL_NAME = new RegExp(`^(---\\r?\\n(?:(?!---)[^\\n]*\\n)*?name:[ \\t]*["']?)(?!["' \\t]|${SKILL_NAMESPACE})`);

/** Whether an install on `platform` changes the text of `file`. */
function isChanged(file: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' && file.endsWith('.md');
}

/** The text that an install writes for the prompt file `file` (a name or a path). Pure. */
export function installedPromptText(file: string, text: string, platform: NodeJS.Platform = process.platform): string {
  if (!isChanged(file, platform)) return text;
  const paths = text
    .replaceAll(`skills/${SKILL_NAMESPACE}`, `skills/${skillFolderPrefix(platform)}`)
    .replaceAll(POSIX_ABSOLUTE_CASE, WINDOWS_ABSOLUTE_CASE)
    .replace(CURRENT_FOLDER_TEST, '$1$(pwd -W)$2')
    .replace(JQ_CALL, 'jq -b -');
  return path.basename(file) === SKILL_FILE ? paths.replace(BARE_SKILL_NAME, `$1${SKILL_NAMESPACE}`) : paths;
}

/** {@link installedPromptText} for the bytes of a file. Bytes that do not change are returned as they are. */
export function installedPromptBytes(file: string, bytes: Buffer, platform: NodeJS.Platform = process.platform): Buffer {
  return isChanged(file, platform) ? Buffer.from(installedPromptText(file, bytes.toString('utf-8'), platform), 'utf-8') : bytes;
}

/** Copy a shipped file to its installed path, with the text that this system needs. */
export async function copyPromptFile(source: string, target: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (!isChanged(source, platform)) return fs.copyFile(source, target);
  await fs.writeFile(target, installedPromptBytes(source, await fs.readFile(source), platform));
}
