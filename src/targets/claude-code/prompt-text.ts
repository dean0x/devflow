/**
 * The text of a prompt file as this system needs it.
 *
 * D-WINDOWS-PROMPT-TEXT: the sources name a skill folder `skills/devflow:<name>`, and Windows allows
 * no `:` in a folder name (D-SKILL-FOLDER-NAME in core/plugins.ts). So an install on Windows changes
 * these things in each prompt file that it writes:
 *   - a skill folder path gets the folder name of that system;
 *   - the line that reads `CLAUDE_CONFIG_DIR` uses the same path rule as the session-start hook;
 *   - a line that compares the current folder with a path asks for the form `C:/…`, which git and the
 *     prompts use. `$PWD` has the form `/c/…` in Git Bash;
 *   - `jq` gets `-b`, so that it ends a line with LF and not with CR LF;
 *   - `SKILL.md` states the full name `devflow:<name>`, since the folder no longer gives it.
 * On macOS and Linux every file keeps the bytes of its source. The change is the same when it is made
 * twice, so a comparison of an installed file with its source can apply it to both.
 */
import { isUtf8 } from 'node:buffer';
import { constants, promises as fs } from 'fs';
import * as path from 'path';

import { prefixSkillName, SKILL_NAMESPACE, skillFolderPrefix } from '../../core/plugins.js';
import { readRegularFileBytes } from '../../core/read-file-bytes.js';
import { escapeName } from './install-backup.js';

const SKILL_FILE = 'SKILL.md';
const POSIX_ABSOLUTE_CASE = 'case "$d" in /*) ;;';
const WINDOWS_ABSOLUTE_CASE = String.raw`case "$d" in [/\\][/\\]*) d="$HOME/.claude" ;; /*|[ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz]:[/\\]*) ;;`;
/** The current folder on one side of a comparison, with its quotes and the start of the other side. */
const CURRENT_FOLDER_TEST = /(\[\[? "?)\$PWD("? = ["'])/g;
/** A call of jq with options. `gh … --jq` is not one: gh has its own jq. */
const JQ_CALL = /(?<![-\w])jq -(?!b )/g;
const MAX_PROMPT_TEXT_BYTES = 1024 * 1024;
const FRONTMATTER = /^(\uFEFF?---[ \t]*(\r?\n))([\s\S]*?)(?<=\n)---[ \t]*(?=\r?\n|$)/;
const NAME_LINE = /^(?:name|'name'|"name"):[^\r\n]*/m;

function withSkillName(text: string, skill: string): string {
  const name = `name: ${prefixSkillName(skill)}`;
  const match = FRONTMATTER.exec(text);
  if (match === null) {
    const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    return `${bom}---${eol}${name}${eol}---${eol}${text.slice(bom.length)}`;
  }
  const [, opening, eol, body] = match;
  const named = NAME_LINE.test(body) ? body.replace(NAME_LINE, name) : `${name}${eol}${body}`;
  return opening + named + text.slice(opening.length + body.length);
}

/** Whether an install on `platform` changes the text of `file`. */
function isChanged(file: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' && file.endsWith('.md');
}

/** The text that an install writes for the prompt file `file` (a name or a path). Pure. */
export function installedPromptText(file: string, text: string, platform: NodeJS.Platform = process.platform, skillName?: string): string {
  if (!isChanged(file, platform)) return text;
  const paths = text
    .replaceAll(`skills/${SKILL_NAMESPACE}`, `skills/${skillFolderPrefix(platform)}`)
    .replaceAll(POSIX_ABSOLUTE_CASE, WINDOWS_ABSOLUTE_CASE)
    .replace(CURRENT_FOLDER_TEST, '$1$(pwd -W)$2')
    .replace(JQ_CALL, 'jq -b -');
  return skillName !== undefined && path.basename(file) === SKILL_FILE ? withSkillName(paths, skillName) : paths;
}

/** {@link installedPromptText} for the bytes of a file. Bytes that do not change are returned as they are. */
export function installedPromptBytes(file: string, bytes: Buffer, platform: NodeJS.Platform = process.platform, skillName?: string): Buffer {
  if (!isChanged(file, platform) || bytes.length > MAX_PROMPT_TEXT_BYTES || !isUtf8(bytes)) return bytes;
  const source = bytes.toString('utf-8');
  const rendered = installedPromptText(file, source, platform, skillName);
  return rendered === source ? bytes : Buffer.from(rendered, 'utf-8');
}

interface PromptCopyOptions {
  readonly skillName?: string;
  readonly warn?: (message: string) => void;
  readonly compose?: (text: string) => string;
  readonly exclusive?: boolean;
}

/** Copy a prompt file to its installed path, with the text that this system needs. */
export async function copyPromptFile(source: string, target: string, platform = process.platform, opts: PromptCopyOptions = {}): Promise<void> {
  const copyFlags = opts.exclusive ? constants.COPYFILE_EXCL : 0;
  const writeFlags = { flag: opts.exclusive ? 'wx' : 'w' };
  if (!isChanged(source, platform)) {
    if (opts.compose === undefined) return fs.copyFile(source, target, copyFlags);
    return fs.writeFile(target, opts.compose(await fs.readFile(source, 'utf-8')), writeFlags);
  }

  const input = await readRegularFileBytes(source, MAX_PROMPT_TEXT_BYTES);
  if (!input.ok) {
    if (input.code !== 'EFBIG') throw Object.assign(new Error(`Could not read ${escapeName(source)} (${input.code}).`), { code: input.code });
    if (opts.compose !== undefined) {
      const text = opts.compose(await fs.readFile(source, 'utf-8'));
      return fs.writeFile(target, installedPromptText(source, text, platform, opts.skillName), writeFlags);
    }
    opts.warn?.(`Copied ${escapeName(source)} without changes: the file is larger than 1 MiB.`);
    return fs.copyFile(source, target, copyFlags);
  }
  if (!isUtf8(input.bytes)) {
    opts.warn?.(`Copied ${escapeName(source)} without changes: the file is not UTF-8.`);
    return fs.writeFile(target, input.bytes, writeFlags);
  }
  const text = input.bytes.toString('utf-8');
  await fs.writeFile(target, installedPromptText(source, opts.compose?.(text) ?? text, platform, opts.skillName), writeFlags);
}
