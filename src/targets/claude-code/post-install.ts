import { promises as fs, realpathSync, unlinkSync, type Stats } from 'fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'child_process';
import * as path from 'path';
import { neutralizeTerminalControls } from '../../core/echo-value.js';
import { readFileBytes } from '../../core/read-file-bytes.js';
import * as p from '@clack/prompts';
import { getManagedSettingsPath } from './claude-paths.js';
import { scriptCommand } from './hooks.js';
import { getInstallTarget, writeTargetSettings } from './install-targets.js';
import type { Result } from '../../core/evidence-policy.js';
import { readSettingsForUpdate, writeSettingsFileAtomic } from '../../core/fs-atomic.js';
import { firstSymbolicLink } from '../../core/linked-path.js';
import type { SecurityMode } from '../../core/manifest.js';

/**
 * Type guard for Node.js system errors with error codes.
 */
interface NodeSystemError extends Error {
  code: string;
}

function isNodeSystemError(error: unknown): error is NodeSystemError {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof (error as NodeSystemError).code === 'string'
  );
}

/**
 * Replace ${DEVFLOW_DIR} placeholders in a settings template.
 *
 * D-ONE-HOME: the settings template's install-time placeholder is the one
 * surviving spelling of that name. It is a template token substituted here with
 * the machine root (always ~/.devflow) — not an environment variable, and no
 * runtime reader resolves it (tests/guards/one-home.test.ts pins both sites).
 */
export function substituteSettingsTemplate(
  template: string,
  devflowDir: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== 'win32') return template.replace(/\$\{DEVFLOW_DIR\}/g, devflowDir);
  return template.replace(/"\$\{DEVFLOW_DIR\}(\/[^\s"]+) ?([^"]*)"/g, (_match, script: string, args: string) =>
    JSON.stringify(scriptCommand(`${devflowDir}${script}`, args, platform)));
}

/**
 * Sentinel line whose presence means the current (v3-and-later) carve-out block is
 * installed. Devflow-unique: no user writes `!.devflow/conventions.md` by hand.
 */
const DEVFLOW_GITIGNORE_SENTINEL_V3 = '!.devflow/conventions.md';

/** Sentinel line whose presence means the v2 carve-out block is installed (no conventions.md line). */
const DEVFLOW_GITIGNORE_SENTINEL_V2 = '!.devflow/features/*/KNOWLEDGE.md';

/**
 * The block's final line ignores `.claudeignore` in Git.
 * This is not a sentinel. Users can add this line themselves.
 */
const CLAUDEIGNORE_LINE = '.claudeignore';

/** A user's explicit un-ignore of `.claudeignore`; never overridden. */
const CLAUDEIGNORE_NEGATION = '!.claudeignore';

/**
 * Re-includes the retired evidence-policy file (D-GITIGNORE-V5,
 * D-POLICY-JSON-RETIRED). A COMPLETION line, never a presence sentinel: users may author it themselves, so its presence
 * proves nothing about the devflow block. It sits after `.devflow/*`
 * (which it overrides under last-match-wins) and before `.claudeignore`, so the
 * block's final line stays `.claudeignore`.
 */
const DEVFLOW_POLICY_LINE = '!.devflow/policy.json';

/**
 * Re-includes the team-committed project settings file (D-GITIGNORE-V6). The same
 * contract as the policy line: a COMPLETION line, never a presence sentinel — a
 * user may author it before devflow ever runs, so its presence proves nothing about
 * the block. It sits after the policy line and before `.claudeignore`,
 * so a v5 block, which ends in `.claudeignore`, gains it just before that line
 * (D-GITIGNORE-IN-BLOCK, computeDevflowGitignore). Without it
 * `.devflow/*` ignores `.devflow/project.json`, and a team could only commit it with
 * `git add -f`. Devflow never writes the file itself.
 */
const DEVFLOW_PROJECT_LINE = '!.devflow/project.json';

/**
 * The shared .devflow/ gitignore block. Everything under .devflow/ is local
 * (memory, curation, docs, locks) EXCEPT:
 * - Feature knowledge bases: index.md and every {slug}/KNOWLEDGE.md are tracked
 *   + committed (the Knowledge agent commits them at workflow end).
 * - conventions.md: naming-convention authority written by the Git learn-conventions
 *   operation; GIT-TRACKED so the team shares a single naming source.
 * - policy.json: the retired evidence-policy file. resolve-evidence-policy.cjs never
 *   parses it, but where project.json has no `evidence` its presence holds the
 *   repository at `required` (D-POLICY-JSON-RETIRED); GIT-TRACKED so a team's
 *   committed copy stays shared until its value moves into project.json. Devflow
 *   never writes it.
 * - project.json: the team-committed settings (evidence, compliance, tracker, review
 *   publication, narrow-only feature switches) both resolvers read; GIT-TRACKED for
 *   the same reason (D-GITIGNORE-V6). Devflow never writes it.
 *
 * Re-including files under an ignored tree needs a `dir/*` + `!dir/keep` pair at
 * each level — a bare `.devflow/` excludes the directory so git never descends and
 * later negations are dead.
 *
 * Kept BYTE-IDENTICAL to the block emitted by src/assets/scripts/hooks/ensure-root-gitignore
 * so the init-time path and the always-on hook path produce the same file.
 */
const DEVFLOW_GITIGNORE_BLOCK_LINES = [
  '# Devflow runtime data — local by default (memory, curation, docs, locks).',
  '# Shared via git: feature knowledge bases under .devflow/features/ (index.md and',
  '# every {slug}/KNOWLEDGE.md), .devflow/conventions.md (naming authority),',
  '# .devflow/policy.json (retired; presence only) and .devflow/project.json (team settings).',
  '# To stop sharing the first two, re-add `.devflow/features/` or',
  '# `.devflow/conventions.md` to your own .gitignore.',
  '.devflow/*',
  '!.devflow/features/',
  '.devflow/features/*',
  '!.devflow/features/index.md',
  '!.devflow/features/*/',
  '.devflow/features/*/*',
  DEVFLOW_GITIGNORE_SENTINEL_V2,
  DEVFLOW_GITIGNORE_SENTINEL_V3,
  DEVFLOW_POLICY_LINE,
  DEVFLOW_PROJECT_LINE,
  CLAUDEIGNORE_LINE,
];

/** The full carve-out block, `.claudeignore` line included. */
export const DEVFLOW_GITIGNORE_BLOCK = DEVFLOW_GITIGNORE_BLOCK_LINES.join('\n');

/**
 * The entries directly under a repository's `.devflow/` that the team shares
 * through git (a trailing `/` marks a directory): the feature knowledge bases,
 * the naming conventions, the retired evidence-policy file and the committed
 * project settings.
 *
 * D-UNINSTALL-CARVE-OUT: uninstall's project-data step never deletes these — a
 * confirmed removal takes everything else under `.devflow/` and keeps them
 * byte-identical, because an uncommitted edit to a tracked file is not
 * recoverable from git. Kept next to the gitignore block it mirrors: every path
 * the block re-includes must appear here (pinned by tests/uninstall-logic.test.ts).
 */
export const DEVFLOW_TRACKED_PATHS: readonly string[] = Object.freeze([
  'features/',
  'conventions.md',
  'policy.json',
  'project.json',
]);

/**
 * The carve-out block without its final `.claudeignore` line — emitted instead of
 * the full block when the target .gitignore already carries a `.claudeignore` or
 * `!.claudeignore` entry of the user's own.
 */
export const DEVFLOW_GITIGNORE_BLOCK_WITHOUT_CLAUDEIGNORE =
  DEVFLOW_GITIGNORE_BLOCK_LINES.slice(0, -1).join('\n');

/** The legacy wholesale comment our pre-carve-out writers emitted. */
const LEGACY_DEVFLOW_COMMENT = '# Devflow runtime data (local by default; remove to share via git)';

/**
 * The most lines a top-up run extends below its anchor — one per line the run may
 * hold (the sentinel, the policy line, the project line). The shell twin's loop has
 * the same bound.
 */
const BLOCK_RUN_MAX = 3;

/**
 * PURE: given existing .gitignore content, return the content that ignores
 * `.devflow/` with the feature-knowledge + conventions.md + policy.json + project.json
 * carve-out — or `null` when no change is needed. Idempotent: feeding its own output
 * back returns `null`.
 *
 * D-GITIGNORE-V5 / D-GITIGNORE-V6: the block is detected ONLY by its own
 * devflow-unique sentinel (`!.devflow/conventions.md`). `.claudeignore`,
 * `!.devflow/policy.json` and `!.devflow/project.json` are COMPLETION lines — users
 * legitimately author all three themselves — so each is topped up when missing and
 * never read as proof the block exists. A presence check on a
 * user-authored line inverts both halves of the contract: projects that already carry
 * that line are told the block is installed when it is not, and a user's
 * `!.claudeignore` un-ignore is silently reversed by re-appending `.claudeignore`
 * under last-match-wins.
 *
 * `hasClaudeignoreEntry` is true when some whole line, trimmed, is exactly
 * `.claudeignore` OR `!.claudeignore`. Treating both forms as "present" both honours
 * an un-ignore and makes every branch converge on re-run. `hasPolicyLine` and
 * `hasProjectLine` are true when some whole line, trimmed, is exactly
 * `!.devflow/policy.json` / `!.devflow/project.json`. The missing completion lines, in
 * block order, are [policy line, project line, `.claudeignore` (only when
 * `!hasClaudeignoreEntry`)].
 *
 * 1. A `/.devflow/` line present → `null` (user opt-out; respect manual config).
 * 2. v3 sentinel present → insert the missing completion lines into the block;
 *    `null` when none are missing. This is the v4→v6 and v5→v6 upgrade: a v5 block
 *    gains only the project line, just before its `.claudeignore` line, and a v4
 *    block the policy and project lines, each keeping its old comment.
 * 3. v2 sentinel present, no v3 → insert `!.devflow/conventions.md` followed by the
 *    missing completion lines right after the v2 sentinel.
 * 4. Legacy bare `.devflow/` present → strip it (+ our old comment), then append the
 *    block; no block at all → append the block. The block is emitted MINUS its final
 *    `.claudeignore` line when `hasClaudeignoreEntry`. A user's own policy or project
 *    line is duplicated harmlessly here, and the re-run is a no-op.
 * 5. No completion line is ever a sentinel. The marker file
 *    (`.devflow/.root-gitignore-configured-v6`) is a fast-path claim, never proof.
 *
 * D-GITIGNORE-IN-BLOCK: lines topped up into an existing block (2 and 3) go INSIDE
 * it, where a fresh block holds them — never at the end of the file. gitignore is
 * last-match-wins, so a `!.devflow/project.json` appended after a user's own later
 * `.devflow/project.json` would silently override their re-ignore. The missing
 * lines are inserted as one run, in block order, after the first sentinel line and
 * the lines right after it that a fresh block places before the first missing line
 * (blockRunBefore; at most three). Every other byte of the file is kept.
 *
 * Line matching is whole-line, whitespace-tolerant, exact text — never substring.
 * The insert and the append form are mirrored byte-for-byte in the shell twin
 * (src/assets/scripts/hooks/ensure-root-gitignore), which is what the cross-implementation
 * parity table in tests/shell-hooks.test.ts pins.
 */
export function computeDevflowGitignore(existingContent: string): string | null {
  const lines = existingContent.split('\n');
  const trimmed = lines.map(l => l.trim());

  const hasClaudeignoreEntry = trimmed.some(
    l => l === CLAUDEIGNORE_LINE || l === CLAUDEIGNORE_NEGATION,
  );
  const hasPolicyLine = trimmed.includes(DEVFLOW_POLICY_LINE);
  const hasProjectLine = trimmed.includes(DEVFLOW_PROJECT_LINE);

  /** The block-completing lines this file lacks, in block order. */
  const missingCompletionLines: readonly string[] = [
    ...(hasPolicyLine ? [] : [DEVFLOW_POLICY_LINE]),
    ...(hasProjectLine ? [] : [DEVFLOW_PROJECT_LINE]),
    ...(hasClaudeignoreEntry ? [] : [CLAUDEIGNORE_LINE]),
  ];

  /**
   * The block lines a top-up run follows: the v3 sentinel, then whichever of the
   * policy and project lines a fresh block places before the first missing line.
   * Mirrors `_ERG_RUN_RE` in the shell twin.
   */
  const blockRunBefore: readonly string[] = !hasPolicyLine
    ? [DEVFLOW_GITIGNORE_SENTINEL_V3]
    : !hasProjectLine
      ? [DEVFLOW_GITIGNORE_SENTINEL_V3, DEVFLOW_POLICY_LINE]
      : [DEVFLOW_GITIGNORE_SENTINEL_V3, DEVFLOW_POLICY_LINE, DEVFLOW_PROJECT_LINE];

  /**
   * Insert `inserted` into an existing devflow block: after the first line whose
   * trimmed text is `anchor`, and after up to BLOCK_RUN_MAX lines right below it
   * whose trimmed text is in `run`. Every other byte is kept. A run that ends on a
   * last line with no newline gets one first, so the inserted lines never fuse onto
   * it. Mirrors `_erg_insert_in_block` in the shell twin (D-GITIGNORE-IN-BLOCK).
   */
  const insertInBlock = (anchor: string, run: readonly string[], inserted: readonly string[]): string => {
    let end = trimmed.indexOf(anchor);
    for (let k = 0; k < BLOCK_RUN_MAX && end + 1 < lines.length && run.includes(trimmed[end + 1]); k++) {
      end++;
    }
    if (end === lines.length - 1) return `${existingContent}\n${inserted.join('\n')}\n`;
    return [...lines.slice(0, end + 1), ...inserted, ...lines.slice(end + 1)].join('\n');
  };

  /**
   * Start a new block after unrelated content: one blank separator line. Existing
   * trailing newlines are preserved verbatim (no trimEnd, no blank-line dedupe) so
   * the shell twin's `tail -c 1` guard produces the identical bytes.
   */
  const appendBlock = (body: string, block: string): string =>
    body.length === 0
      ? `${block}\n`
      : `${body}${body.endsWith('\n') ? '' : '\n'}\n${block}\n`;

  // 1. User opt-out wins over every sentinel.
  if (trimmed.includes('/.devflow/')) return null;

  // 2. Block installed (v3 and later) — top up only the completion lines it lacks.
  if (trimmed.includes(DEVFLOW_GITIGNORE_SENTINEL_V3)) {
    return missingCompletionLines.length === 0
      ? null
      : insertInBlock(DEVFLOW_GITIGNORE_SENTINEL_V3, blockRunBefore, missingCompletionLines);
  }

  // 3. v2 block installed — insert the lines it lacks, in block order, right after
  //    its sentinel, the last carve-out line it has.
  if (trimmed.includes(DEVFLOW_GITIGNORE_SENTINEL_V2)) {
    return insertInBlock(
      DEVFLOW_GITIGNORE_SENTINEL_V2,
      [],
      [DEVFLOW_GITIGNORE_SENTINEL_V3, ...missingCompletionLines],
    );
  }

  // 4. No devflow block — install one, respecting any .claudeignore entry of the user's own.
  const block = hasClaudeignoreEntry
    ? DEVFLOW_GITIGNORE_BLOCK_WITHOUT_CLAUDEIGNORE
    : DEVFLOW_GITIGNORE_BLOCK;

  if (trimmed.includes('.devflow/')) {
    // Upgrade our legacy wholesale entry: drop the bare line + old comment, append block.
    const kept = lines
      .filter(l => l.trim() !== '.devflow/' && l.trim() !== LEGACY_DEVFLOW_COMMENT)
      .join('\n');
    return appendBlock(kept, block);
  }

  return appendBlock(existingContent, block);
}

/**
 * Merge Devflow deny entries into an existing settings JSON object.
 * Preserves existing entries (including allow and sibling keys) except those named
 * in `retired`, deduplicates, and returns the merged JSON string with trailing newline.
 *
 * `retired` is how an install converges an older one: pass retiredDenyEntries(template)
 * so entries Devflow once shipped and has since dropped do not linger. An entry that
 * `newDenyEntries` carries is never dropped, whatever `retired` says.
 *
 * PURE + idempotent: calling with the same inputs always yields byte-equal output.
 * Non-array `deny` (e.g. a string, null) is treated as empty — neither throws nor spreads chars.
 *
 * @throws {SyntaxError} on malformed JSON — callers must pre-validate (e.g. via detectDenyState)
 *   or wrap in try/catch.
 */
export function mergeDenyList(
  existingJson: string,
  newDenyEntries: string[],
  retired: ReadonlySet<string> = new Set(),
): string {
  const existing = JSON.parse(existingJson) as Record<string, unknown>;
  const rawDeny = (existing.permissions as Record<string, unknown> | undefined)?.deny;
  const currentDeny: string[] = Array.isArray(rawDeny) ? rawDeny as string[] : [];
  return withDenyList(existing, existing.permissions as Record<string, unknown> | undefined, currentDeny, newDenyEntries, retired);
}

function withDenyList(
  settings: Record<string, unknown>,
  permissions: Record<string, unknown> | undefined,
  current: readonly string[],
  added: readonly string[],
  retired: ReadonlySet<string>,
): string {
  const kept = current.filter(e => !retired.has(e));
  const deny = [...new Set([...kept, ...added])];
  return JSON.stringify({ ...settings, permissions: { ...permissions, deny } }, null, 2) + '\n';
}

/**
 * Historical superset of every deny entry Devflow has ever shipped.
 * Append every future entry here; never remove entries — a retired template entry
 * stays here so removal (stripUserDenyList, removeManagedSettings) and install
 * convergence (retiredDenyEntries) still recognise it in an older install.
 *
 * Load-time assertion below verifies this is a superset of the current template.
 */
// D-SECURITY-01: frozen at module load — any future template entry must appear here too.
// D-SECURITY-02 (#399): the nine v1 piped rules (`Bash(curl * | bash*)` and kin) are
// RETIRED — kept here, dropped from the template. Claude Code splits a Bash command at
// `|` (and `&&`, `||`, `;`, `|&`, `&`, newlines) and matches every rule against each
// subcommand alone, so a rule holding ` | ` can never match anything. The exact
// shell-on-stdin denies in the v2 batch (`Bash(bash)`, `Bash(sh -s *)`, ...) match the
// shell subcommand of such a pipeline instead.
// D-SECURITY-03: the three 3.0.0 root-mount rules (`Bash(docker run*-v /:*)` and the
// two `--volume` spellings) are RETIRED too. A trailing `:*` is Claude Code's legacy
// prefix syntax, which makes the rest of the rule a literal prefix — the `*` after
// `docker run` is never expanded — so they matched nothing and drew a startup warning.
// Their replacements end `/:/*` instead: a container path is always absolute, so `/:/`
// follows every mount of the host root, while an ordinary `-v /home/me/proj:/app` never
// holds it. (Claude Code's own suggestion, `-v /*`, would deny every absolute mount.)
// Only entries a release actually shipped belong here: removal and install convergence
// strip every entry this set names that the template does not, so a rule Devflow never
// shipped would be taken from a user who wrote it (prove-you-wrote-it).
export const DEVFLOW_HISTORICAL_DENY: ReadonlySet<string> = Object.freeze(new Set<string>([
  // v1 batch — 154 entries shipped in src/targets/claude-code/templates/managed-settings.json
  'Bash(rm -rf /*)',
  'Bash(rm -rf ~*)',
  'Bash(rm -rf .*)',
  'Bash(* rm -rf /*)',
  'Bash(rm -r /*)',
  'Bash(rm -r ~*)',
  'Bash(rm -r .*)',
  'Bash(rm -fr /*)',
  'Bash(rm -fr ~*)',
  'Bash(rm -fr .*)',
  'Bash(rm -f /*)',
  'Bash(rm -f ~*)',
  'Bash(rm -f .*)',
  'Bash(dd if=*)',
  'Bash(dd*of=/dev/*)',
  'Bash(mkfs*)',
  'Bash(fdisk*)',
  'Bash(parted*)',
  'Bash(shred*)',
  'Bash(> /dev/sda*)',
  'Bash(> /dev/nvme*)',
  'Bash(sh -c *)',
  'Bash(bash -c *)',
  'Bash(curl * | bash*)',
  'Bash(curl * | sh*)',
  'Bash(wget * | bash*)',
  'Bash(wget * | sh*)',
  'Bash(fetch | sh*)',
  'Bash(lynx -source | bash*)',
  'Bash(base64 -d | bash*)',
  'Bash(base64 -d | sh*)',
  'Bash(base64 --decode | bash*)',
  'Bash(eval *)',
  'Bash(exec *)',
  'Bash(sudo *)',
  'Bash(su *)',
  'Bash(doas *)',
  'Bash(pkexec *)',
  'Bash(passwd*)',
  'Bash(useradd*)',
  'Bash(userdel*)',
  'Bash(usermod*)',
  'Bash(groupadd*)',
  'Bash(chmod*777*)',
  'Bash(chmod*666*)',
  'Bash(chmod -R 666*)',
  'Bash(chmod a+w*)',
  'Bash(chown*root*)',
  'Bash(chgrp*root*)',
  'Bash(kill -9 *)',
  'Bash(kill -KILL *)',
  'Bash(killall *)',
  'Bash(pkill -9 *)',
  'Bash(pkill *)',
  'Bash(xkill*)',
  'Bash(reboot*)',
  'Bash(shutdown*)',
  'Bash(halt*)',
  'Bash(poweroff*)',
  'Bash(init 0*)',
  'Bash(init 6*)',
  'Bash(systemctl*stop*)',
  'Bash(systemctl*disable*)',
  'Bash(systemctl*mask*)',
  'Bash(service*stop*)',
  'Bash(nc -l*)',
  'Bash(nc -e*)',
  'Bash(netcat -l*)',
  'Bash(ncat -l*)',
  'Bash(socat*)',
  'Bash(telnet*)',
  'Bash(python -c *)',
  'Bash(python3 -c *)',
  'Bash(php -r *)',
  'Bash(perl -e *)',
  'Bash(ruby -rsocket*)',
  'Bash(nmap*)',
  'Bash(masscan*)',
  'Bash(ufw disable*)',
  'Bash(iptables -F*)',
  'Bash(iptables --flush*)',
  'Bash(insmod*)',
  'Bash(rmmod*)',
  'Bash(modprobe*)',
  'Bash(sysctl -w *)',
  'Bash(docker run --privileged*)',
  'Bash(docker run -v /:/host*)',
  'Bash(docker run --pid=host*)',
  'Bash(docker run --net=host*)',
  'Bash(nsenter*)',
  'Bash(crontab*)',
  'Bash(rm /var/log*)',
  'Bash(rm -rf /var/log*)',
  'Bash(rm -r /var/log*)',
  'Bash(rm -f /var/log*)',
  'Bash(rm -fr /var/log*)',
  'Bash(> /var/log*)',
  'Bash(truncate /var/log*)',
  'Bash(history -c*)',
  'Bash(history -w*)',
  'Bash(rm ~/.bash_history*)',
  'Bash(rm -f ~/.bash_history*)',
  'Bash(rm ~/.zsh_history*)',
  'Bash(rm -f ~/.zsh_history*)',
  'Bash(unset HISTFILE*)',
  'Bash(curl 169.254.169.254*)',
  'Bash(wget 169.254.169.254*)',
  'Bash(rsync --daemon*)',
  'Bash(sftp *)',
  'Bash(ssh -o *)',
  'Bash(xmrig*)',
  'Bash(cgminer*)',
  'Bash(bfgminer*)',
  'Bash(ethminer*)',
  'Bash(minerd*)',
  'Bash(npm install -g *)',
  'Bash(npm i -g *)',
  'Bash(pip install --system*)',
  'Bash(pip3 install --system*)',
  'Bash(apt*install*)',
  'Bash(yum*install*)',
  'Bash(brew*install*)',
  'Bash(mount *)',
  'Bash(umount *)',
  'Bash(> /etc/*)',
  'Bash(> /usr/*)',
  'Bash(> /bin/*)',
  'Bash(> /sys/*)',
  'Bash(> /proc/*)',
  'Read(.env)',
  'Read(.env.*)',
  'Read(**/.env)',
  'Read(**/.env.*)',
  'Read(**/secrets/**)',
  'Read(**/credentials/**)',
  'Read(~/.ssh/id_*)',
  'Read(~/.ssh/*.pem)',
  'Read(~/.ssh/config)',
  'Read(~/.aws/credentials)',
  'Read(~/.aws/config)',
  'Read(~/.config/gcloud/**)',
  'Read(**/*.pem)',
  'Read(**/*.key)',
  'Read(**/*.pfx)',
  'Read(**/*.p12)',
  'Read(**/private.key)',
  'Read(**/privkey.pem)',
  'Read(**/id_rsa)',
  'Read(**/id_ed25519)',
  'Read(**/id_ecdsa)',
  'Read(**/id_dsa)',
  'Read(/etc/shadow)',
  'Read(/etc/sudoers)',
  'Read(/etc/passwd)',
  // v2 batch (#399) — 25 entries shipped in 3.0.0: a shell reading its script from
  // stdin, `zsh -c` beside the v1 `sh -c`/`bash -c`, OrbStack VM control, docker
  // pull/delete/prune and whole-disk or privileged runs. Its three `:*` root-mount
  // rules are retired (D-SECURITY-03); the other 22 are still template entries.
  'Bash(bash)',
  'Bash(sh)',
  'Bash(zsh)',
  'Bash(bash - *)',
  'Bash(sh - *)',
  'Bash(zsh - *)',
  'Bash(bash -s *)',
  'Bash(sh -s *)',
  'Bash(zsh -s *)',
  'Bash(zsh -c *)',
  'Bash(docker run*--privileged*)',
  'Bash(docker run*-v /:*)',
  'Bash(docker run*--volume /:*)',
  'Bash(docker run*--volume=/:*)',
  'Bash(docker pull *)',
  'Bash(docker image pull *)',
  'Bash(docker rm *)',
  'Bash(docker container rm *)',
  'Bash(docker rmi *)',
  'Bash(docker image rm *)',
  'Bash(docker volume rm *)',
  'Bash(docker*prune*)',
  'Bash(orb *)',
  'Bash(orbctl *)',
  'Bash(open *OrbStack*)',
  // Root-mount rules in wildcard form — 3 template entries replacing the v2 batch's
  // three `:*` root-mount rules 1:1 (D-SECURITY-03), so the template stays at 170.
  'Bash(docker run*-v /:/*)',
  'Bash(docker run*--volume /:/*)',
  'Bash(docker run*--volume=/:/*)',
]));

/**
 * The Devflow deny entries an older install may carry that the current template no
 * longer ships: DEVFLOW_HISTORICAL_DENY minus the template. PURE.
 *
 * An empty template (loadTemplateDenyEntries' failure value) retires nothing — an
 * unreadable template must never read as "Devflow dropped every entry it ever shipped".
 *
 * Accepted trade-off: a deny entry is a bare string, so a user who typed a
 * retired entry themselves is indistinguishable from Devflow's copy and loses it on the
 * next install, exactly as `security --disable` and uninstall already strip every
 * historical entry. Retire an entry only when losing a user's identical copy is
 * harmless; the #399 piped rules and the 3.0.0 `:*` root-mount rules qualify because
 * none could ever match (D-SECURITY-02, D-SECURITY-03).
 */
export function retiredDenyEntries(templateEntries: readonly string[]): ReadonlySet<string> {
  if (templateEntries.length === 0) return new Set();
  const current = new Set(templateEntries);
  return new Set([...DEVFLOW_HISTORICAL_DENY].filter(e => !current.has(e)));
}

/**
 * Assert that DEVFLOW_HISTORICAL_DENY is a superset of the provided template entries.
 * Throws if any template entry is missing from the historical set.
 * Call this after loading the template to catch drift where a new template entry
 * was not also added to DEVFLOW_HISTORICAL_DENY.
 *
 * @param templateEntries - the deny array from the current managed-settings template
 */
export function assertHistoricalDenySuperset(templateEntries: string[]): void {
  const missing = templateEntries.filter(e => !DEVFLOW_HISTORICAL_DENY.has(e));
  if (missing.length > 0) {
    throw new Error(
      `DEVFLOW_HISTORICAL_DENY is missing ${missing.length} template entries. ` +
      `Add these to DEVFLOW_HISTORICAL_DENY in post-install.ts:\n${missing.join('\n')}`,
    );
  }
}

/**
 * Strip Devflow-managed deny entries from a user settings JSON string.
 * PURE + idempotent — mirror of removeMemoryHooks in shape.
 *
 * - Parses the JSON; if permissions.deny is absent or not an array → returns input unchanged.
 * - Removes entries that are in historicalSet; preserves user-only entries.
 * - When remaining is empty: deletes permissions.deny; if permissions then has no keys, deletes permissions.
 * - Never deletes the file — may return `{}\n`.
 * - Preserves allow and all sibling keys.
 * - Returns { json, removed[] } where removed is the list of entries actually stripped.
 *
 * @throws {SyntaxError} on malformed JSON — callers must pre-validate (e.g. via detectDenyState)
 *   or wrap in try/catch.
 */
export function stripUserDenyList(
  existingJson: string,
  historicalSet: ReadonlySet<string>,
): { json: string; removed: string[] } {
  const obj = JSON.parse(existingJson) as Record<string, unknown>;
  const perms = obj.permissions as Record<string, unknown> | undefined;
  if (!perms) return { json: existingJson, removed: [] };

  const rawDeny = perms.deny;
  if (!Array.isArray(rawDeny)) return { json: existingJson, removed: [] };

  const currentDeny = rawDeny as string[];
  const removed = currentDeny.filter(e => historicalSet.has(e));
  const remaining = currentDeny.filter(e => !historicalSet.has(e));

  if (remaining.length === 0) {
    delete perms.deny;
    if (Object.keys(perms).length === 0) {
      delete obj.permissions;
    }
  } else {
    perms.deny = remaining;
  }

  return {
    json: JSON.stringify(obj, null, 2) + '\n',
    removed,
  };
}

export function hasDevflowDenyEntries(entries: readonly string[]): boolean {
  return entries.some(entry => DEVFLOW_HISTORICAL_DENY.has(entry));
}

/** Find the deny list in raw settings for commands that show its status. */
export function detectDenyState(
  userSettingsJson: string | null,
  managedExists: boolean,
  managedContentJson: string | null,
): { user: boolean; managed: boolean; unknown: boolean } {
  const user = userSettingsJson === null ? null : parseDenySettings(userSettingsJson);
  const managed = managedExists && managedContentJson !== null ? parseDenySettings(managedContentJson) : null;
  return {
    user: user?.ok === true && hasDevflowDenyEntries(user.value.permissions?.deny ?? []),
    managed: managed?.ok === true && hasDevflowDenyEntries(managed.value.permissions?.deny ?? []),
    unknown: user?.ok === false || (managedExists && managed?.ok !== true),
  };
}

export type DenyPlacement = SecurityMode | 'both';

interface SecurityAction {
  target: SecurityMode;
  action: 'merge' | 'strip' | 'keep';
  notice?: 'kept' | 'both' | 'removed';
}

/** Select an action after both settings files pass preflight. */
export function resolveSecurityAction({ flag, answer, saved, disk, userFile, start, uninstallCopy }: {
  flag?: SecurityMode;
  answer?: SecurityMode;
  saved?: SecurityMode;
  disk: DenyPlacement;
  userFile: boolean;
  start: SecurityMode;
  uninstallCopy: boolean;
}): SecurityAction {
  const choice = flag ?? answer;
  if (choice !== undefined) {
    return { target: choice, action: choice === 'none' ? 'strip' : 'merge' };
  }
  switch (disk) {
    case 'both':
      return { target: 'managed', action: 'keep', notice: 'both' };
    case 'managed':
      return { target: 'managed', action: 'keep', notice: saved === 'managed' ? undefined : 'kept' };
    case 'user':
      return {
        target: 'user', action: saved === 'user' || saved === 'managed' ? 'merge' : 'keep',
        notice: saved === 'user' ? undefined : 'kept',
      };
    case 'none':
      if (saved === 'none') return { target: 'none', action: 'keep' };
      if (saved !== undefined) {
        return userFile && !uninstallCopy
          ? { target: 'none', action: 'keep', notice: 'removed' }
          : { target: 'user', action: 'merge' };
      }
      return { target: start, action: start === 'none' ? 'keep' : 'merge' };
    default: {
      const unreachable: never = disk;
      return unreachable;
    }
  }
}

/**
 * Load the deny entry array from the managed-settings.json template.
 * Canonical single-source helper used by installManagedSettings, init.ts's security
 * step, and security.ts's --enable path. Removal keys on DEVFLOW_HISTORICAL_DENY instead.
 *
 * Defensive read: treats file as `Record<string, unknown>`, guards with Array.isArray,
 * coerces each element to string. Returns [] on any read or parse failure (never throws).
 */
export function loadTemplateDenyEntries(rootDir: string): Promise<string[]> {
  const sourceManaged = path.join(rootDir, 'src', 'targets', 'claude-code', 'templates', 'managed-settings.json');
  return fs.readFile(sourceManaged, 'utf-8')
    .then((raw) => {
      const tmpl = JSON.parse(raw) as Record<string, unknown>;
      const rawDeny = (tmpl.permissions as Record<string, unknown> | undefined)?.deny;
      return Array.isArray(rawDeny) ? rawDeny.map(String) : [];
    })
    .catch(() => []);
}

type ManagedPermissions = Record<string, unknown> & { readonly deny?: readonly string[] };
type ManagedSettings = Record<string, unknown> & { readonly permissions?: ManagedPermissions };
type ManagedSettingsFile =
  | { readonly kind: 'absent'; readonly path: string }
  | { readonly kind: 'present'; readonly path: string; readonly stat: Stats; readonly settings: ManagedSettings };

type ManagedSettingsReadError =
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'read-failed' | 'invalid-json' | 'invalid-settings'; readonly path: string };

export type ManagedSettingsReadResult = Result<ManagedSettingsFile, ManagedSettingsReadError>;
type ManagedWriteResult = Result<void, 'changed' | 'check-failed' | 'access-denied' | 'write-failed' | 'read-back-failed'>;

const MAX_DENY_SETTINGS_BYTES = 1024 * 1024;
const MANAGED_ADMIN_TIMEOUT_MS = 120_000;

function managedRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function textList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(entry => typeof entry === 'string');
}

function parseDenySettings(json: string): Result<ManagedSettings, 'invalid-json' | 'invalid-root' | 'invalid-settings'> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { ok: false, error: 'invalid-json' };
  }
  if (!managedRecord(parsed)) return { ok: false, error: 'invalid-root' };
  const { permissions } = parsed;
  if (permissions === undefined) return { ok: true, value: parsed };
  if (!managedRecord(permissions)) return { ok: false, error: 'invalid-settings' };
  const { deny } = permissions;
  if (deny !== undefined && !textList(deny)) return { ok: false, error: 'invalid-settings' };
  return { ok: true, value: { ...parsed, permissions: { ...permissions, deny } } };
}

function decodeSettings(bytes: Buffer): string {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

type UserDenyReadError =
  | { kind: 'read-failed'; message: string; code: string }
  | { kind: 'invalid-json'; message: string }
  | { kind: 'invalid-settings'; message: string; json: string };

/** A missing user file is valid. Keep valid JSON for settings unrelated to the deny list. */
export async function readUserDenySettings(target: string): Promise<Result<{
  json: string;
  entries: readonly string[];
} | null, UserDenyReadError>> {
  const read = await readSettingsForUpdate(target, { maxBytes: MAX_DENY_SETTINGS_BYTES, allowEmpty: false });
  if (!read.ok) {
    return { ok: false, error: read.code === undefined
      ? { kind: 'invalid-json', message: read.error }
      : { kind: 'read-failed', message: read.error, code: read.code } };
  }
  const json = read.text;
  if (json === null) return { ok: true, value: null };
  const settings = parseDenySettings(json);
  if (settings.ok) return { ok: true, value: { json, entries: settings.value.permissions?.deny ?? [] } };
  const label = neutralizeTerminalControls(target);
  return settings.error === 'invalid-settings'
    ? { ok: false, error: { kind: 'invalid-settings', message: `Cannot use the deny list in ${label}. Correct the file, then run the command again.`, json } }
    : { ok: false, error: { kind: 'invalid-json', message: `${label} does not hold a JSON object. Correct the file, then run the command again.` } };
}

function userDenyReadFailure(error: UserDenyReadError): Error {
  if (error.kind === 'read-failed') return Object.assign(new Error(error.message), { code: error.code });
  return error.kind === 'invalid-json' ? new SyntaxError(error.message) : new Error(error.message);
}

function isCode(error: unknown, code: string): boolean {
  return isNodeSystemError(error) && error.code === code;
}

async function managedFileStat(target: string): Promise<Stats | null> {
  try {
    return await fs.lstat(target);
  } catch (error) {
    if (isCode(error, 'ENOENT')) return null;
    throw error;
  }
}

async function managedFileMatches(target: string, prior: Stats | null): Promise<boolean> {
  const live = await managedFileStat(target);
  if (prior === null || live === null) return prior === live;
  return live.dev === prior.dev && live.ino === prior.ino && live.ctimeMs === prior.ctimeMs
    && live.mtimeMs === prior.mtimeMs && live.size === prior.size;
}

/** Read the current managed settings. Only a missing file counts as absent. */
export async function readManagedSettings(target?: string): Promise<ManagedSettingsReadResult> {
  let managedPath: string;
  try {
    managedPath = target ?? getManagedSettingsPath();
  } catch {
    return { ok: false, error: { kind: 'unsupported' } };
  }
  const readFailed = { ok: false, error: { kind: 'read-failed', path: managedPath } } as const;
  try {
    const stat = await managedFileStat(managedPath);
    if (stat === null) return { ok: true, value: { kind: 'absent', path: managedPath } };
    if (!stat.isFile()) return readFailed;
    const bytes = await readFileBytes(managedPath, MAX_DENY_SETTINGS_BYTES);
    if (!Buffer.isBuffer(bytes) || !await managedFileMatches(managedPath, stat)) return readFailed;
    let json: string;
    try {
      json = decodeSettings(bytes);
    } catch {
      return { ok: false, error: { kind: 'invalid-json', path: managedPath } };
    }
    const parsed = parseDenySettings(json);
    return parsed.ok
      ? { ok: true, value: { kind: 'present', path: managedPath, stat, settings: parsed.value } }
      : { ok: false, error: { kind: parsed.error === 'invalid-root' ? 'invalid-settings' : parsed.error, path: managedPath } };
  } catch {
    return readFailed;
  }
}

function reportManagedReadFailure(error: ManagedSettingsReadError): false {
  if (error.kind === 'read-failed') p.log.warn(`Could not read managed settings. Kept ${error.path}.`);
  if (error.kind === 'invalid-json' || error.kind === 'invalid-settings') {
    p.log.warn(`Could not use the content of managed settings. Kept ${error.path}.`);
  }
  return false;
}

function managedAdmin(command: string, args: string[], input?: Buffer): Buffer {
  return execFileSync('sudo', [command, ...args], {
    input,
    stdio: [input === undefined ? 'inherit' : 'pipe', 'pipe', 'inherit'],
    timeout: MANAGED_ADMIN_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    maxBuffer: MAX_DENY_SETTINGS_BYTES,
  });
}

async function stageManagedSettings(
  target: string,
  prior: Stats | null,
  bytes: Buffer,
  admin: boolean,
): Promise<ManagedWriteResult> {
  const parent = path.dirname(target);
  const prefix = path.join(parent, '.managed-settings-');
  let stage: string | undefined;
  try {
    if (admin) {
      managedAdmin('mkdir', ['-p', parent]);
      const created = managedAdmin('mktemp', ['-d', `${prefix}XXXXXXXXXX`]).toString('utf-8').trimEnd();
      if (!created.startsWith(prefix) || !/^[a-zA-Z0-9]{10}$/.test(created.slice(prefix.length))) {
        return { ok: false, error: 'write-failed' };
      }
      stage = created;
    } else {
      await fs.mkdir(parent, { recursive: true });
      stage = await fs.mkdtemp(prefix);
    }

    const candidate = path.join(stage, path.basename(target));
    const mode = prior === null ? 0o644 : prior.mode & 0o7777;
    if (admin) {
      managedAdmin('tee', [candidate], bytes);
      if (!managedAdmin('cat', [candidate]).equals(bytes)) return { ok: false, error: 'check-failed' };
      if (prior !== null) managedAdmin('chown', [`${prior.uid}:${prior.gid}`, candidate]);
      managedAdmin('chmod', [mode.toString(8), candidate]);
    } else {
      await fs.writeFile(candidate, bytes, { flag: 'wx', mode: 0o600 });
      if (!(await fs.readFile(candidate)).equals(bytes)) return { ok: false, error: 'check-failed' };
      if (prior !== null) {
        const created = await fs.stat(candidate);
        if (created.uid !== prior.uid || created.gid !== prior.gid) await fs.chown(candidate, prior.uid, prior.gid);
      }
      await fs.chmod(candidate, mode);
    }

    if (!await managedFileMatches(target, prior)) return { ok: false, error: 'changed' };
    if (admin) {
      managedAdmin('mv', ['-f', candidate, parent + path.sep]);
      const installed = await readFileBytes(target, MAX_DENY_SETTINGS_BYTES);
      if (!Buffer.isBuffer(installed) || !installed.equals(bytes)) return { ok: false, error: 'read-back-failed' };
    } else await fs.rename(candidate, target);
    return { ok: true, value: undefined };
  } catch (error) {
    return { ok: false, error: isCode(error, 'EACCES') || isCode(error, 'EPERM') ? 'access-denied' : 'write-failed' };
  } finally {
    if (stage !== undefined) {
      try {
        if (admin) managedAdmin('rm', ['-r', stage]);
        else await fs.rm(stage, { recursive: true, force: true });
      } catch {
        // Keep the result of the file update.
      }
    }
  }
}

async function changeManagedSettings(
  file: ManagedSettingsFile,
  content: string | null,
  allowAdmin: () => boolean | Promise<boolean>,
): Promise<ManagedWriteResult> {
  const prior = file.kind === 'absent' ? null : file.stat;
  const bytes = content === null ? null : Buffer.from(content);
  if (bytes !== null && bytes.length > MAX_DENY_SETTINGS_BYTES) return { ok: false, error: 'write-failed' };
  const apply = async (admin: boolean): Promise<ManagedWriteResult> => {
    if (bytes !== null) return stageManagedSettings(file.path, prior, bytes, admin);
    try {
      if (!await managedFileMatches(file.path, prior)) return { ok: false, error: 'changed' };
      if (admin) managedAdmin('rm', [file.path]);
      else unlinkSync(file.path);
      return { ok: true, value: undefined };
    } catch (error) {
      return { ok: false, error: isCode(error, 'EACCES') || isCode(error, 'EPERM') ? 'access-denied' : 'write-failed' };
    }
  };
  const direct = await apply(false);
  if (direct.ok || direct.error !== 'access-denied' || process.platform === 'win32' || !process.stdin.isTTY) return direct;
  return await allowAdmin() ? apply(true) : direct;
}

function reportManagedUpdate(result: ManagedWriteResult, target: string, verbose: boolean, successMessage: string): boolean {
  if (result.ok) {
    if (verbose) p.log.success(successMessage);
  } else if (result.error === 'read-back-failed') {
    p.log.warn(`Could not check managed settings after the update: ${target}.`);
  } else {
    p.log.warn(`Could not update managed settings. File not replaced: ${target}.`);
  }
  return result.ok;
}

/** Add the list to managed settings. Check the new file before it replaces the old one. */
export async function installManagedSettings(rootDir: string, verbose: boolean): Promise<boolean> {
  const read = await readManagedSettings();
  if (!read.ok) return reportManagedReadFailure(read.error);

  const added = await loadTemplateDenyEntries(rootDir);
  if (added.length === 0) {
    if (verbose) p.log.warn('Could not read managed settings template');
    return false;
  }
  const file = read.value;
  const settings = file.kind === 'present' ? file.settings : {};
  let result: ManagedWriteResult;
  try {
    const content = withDenyList(settings, settings.permissions, settings.permissions?.deny ?? [], added, retiredDenyEntries(added));
    result = await changeManagedSettings(file, content, () => true);
  } catch {
    result = { ok: false, error: 'write-failed' };
  }
  return reportManagedUpdate(result, file.path, verbose, `Managed settings written to ${file.path}`);
}

export type ManagedRemovalApproval = boolean | 'approved';

/** Remove Devflow entries from managed settings. Keep all other settings. */
export async function removeManagedSettings(
  _rootDir: string,
  verbose: boolean,
  managedPathOverride?: string,
  approval: ManagedRemovalApproval = true,
): Promise<boolean> {
  const read = await readManagedSettings(managedPathOverride);
  if (!read.ok) return reportManagedReadFailure(read.error);
  const file = read.value;
  if (file.kind === 'absent') return false;
  const { permissions, ...otherSettings } = file.settings;
  const { deny = [], ...otherPermissions } = permissions ?? {};
  if (!hasDevflowDenyEntries(deny)) return false;
  const remaining = deny.filter(entry => !DEVFLOW_HISTORICAL_DENY.has(entry));
  const keepPermissions = remaining.length > 0 || Object.keys(otherPermissions).length > 0;
  const keepFile = keepPermissions || Object.keys(otherSettings).length > 0;
  let result: ManagedWriteResult;
  try {
    const updatedPermissions = remaining.length > 0 ? { ...otherPermissions, deny: remaining } : otherPermissions;
    const updated = keepPermissions ? { ...file.settings, permissions: updatedPermissions } : otherSettings;
    const content = keepFile ? JSON.stringify(updated, null, 2) + '\n' : null;
    result = await changeManagedSettings(file, content, async () => {
      if (approval === 'approved') return true;
      if (!approval) return false;
      const confirmed = await p.confirm({
        message: `Managed settings cleanup requires admin access (${path.dirname(file.path)}). Use sudo?`,
        initialValue: true,
      });
      return confirmed === true;
    });
  } catch {
    result = { ok: false, error: 'write-failed' };
  }
  const success = keepFile ? 'Devflow deny entries removed from managed settings' : 'Managed settings file removed';
  // Init reports the outcome when it cannot ask for admin access.
  if (!result.ok && approval === false) return false;
  return reportManagedUpdate(result, file.path, verbose, success);
}

// Re-export canonical SecurityMode for callers that import from post-install.ts
// (canonical definition lives in manifest.ts — avoids re-declaration in 7 places).
export type { SecurityMode } from '../../core/manifest.js';

/**
 * Apply the Devflow deny list atomically to the user settings file (~/.claude/settings.json).
 * Called by init's dedicated security step when target mode is 'user' (or as a fallback when
 * the managed write fails).
 *
 * Merges currentTemplateDeny into the existing settings file. Idempotent.
 * Returns the merged JSON and the number of missing entries it adds.
 */
export async function applyUserSecurityDenyList(
  settingsPath: string,
  currentTemplateDeny: string[],
): Promise<{ json: string; added: number }> {
  const read = await readUserDenySettings(settingsPath);
  if (!read.ok) throw userDenyReadFailure(read.error);
  const existing = read.value?.json ?? '{}';
  const entries = new Set(read.value?.entries);
  const json = mergeDenyList(existing, currentTemplateDeny, retiredDenyEntries(currentTemplateDeny));
  if (json !== existing) await writeSettingsFileAtomic(settingsPath, json);
  return { json, added: currentTemplateDeny.filter(entry => !entries.has(entry)).length };
}

/**
 * Strip Devflow deny entries from the user settings file (~/.claude/settings.json).
 * Colocated with applyUserSecurityDenyList — the remove-side counterpart.
 *
 * Sequence: read → stripUserDenyList → guard (stripped !== existing) →
 *   writeSettingsFileAtomic → return { removed }.
 * Atomic write (temp+rename) upholds the never-truncate-on-crash invariant.
 * ENOENT is swallowed (file absent = nothing to strip). Other errors propagate.
 *
 * @returns { removed: string[] } listing the stripped entries,
 *   or null when the file is absent (ENOENT) or nothing changed.
 *
 * Callers: init.ts (managed-write success and 'none' branches) and security.ts
 * (--enable --managed self-heal) use this instead of open-coding the sequence.
 */
export async function stripUserSecurityDenyList(
  settingsPath: string,
): Promise<{ removed: string[] } | null> {
  const read = await readUserDenySettings(settingsPath);
  if (!read.ok) throw userDenyReadFailure(read.error);
  if (read.value === null) return null;
  const existing = read.value.json;
  const { json: stripped, removed } = stripUserDenyList(existing, DEVFLOW_HISTORICAL_DENY);
  if (stripped === existing) {
    return null;
  }
  await writeSettingsFileAtomic(settingsPath, stripped);
  return { removed };
}

/** True for a non-null, non-array object literal. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface WindowsTmpdirIO {
  readonly platform: NodeJS.Platform;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly temp: () => string;
  readonly realpath: (file: string) => string | undefined;
}

interface WindowsTmpdirEdit {
  readonly settings: Record<string, unknown>;
  readonly installed?: string;
  readonly message?: string;
}

const WINDOWS_DRIVE_PATH = /^(?:\\\\\?\\)?([A-Z]):[\\/]/i;

function windowsTempPathKey(file: string): string | undefined {
  const native = file.replace(/^\/([A-Z])(?=\/)/i, '$1:');
  if (!WINDOWS_DRIVE_PATH.test(native)) return undefined;
  const drivePath = native.replace(WINDOWS_DRIVE_PATH, '$1:\\');
  return path.win32.normalize(drivePath).replace(/\\$/, '').toLowerCase();
}

function isGitBashTempDefault(io: WindowsTmpdirIO, value: string): boolean {
  if (!io.env.MSYSTEM) return false;
  const { TMP, TEMP } = io.env;
  if (!TMP || !TEMP) return false;
  const real = (file: string) => WINDOWS_DRIVE_PATH.test(file) ? io.realpath(file)?.toLowerCase() : undefined;
  const tmp = real(TMP);
  const temp = real(TEMP);
  // Git Bash exports /tmp or its Windows path with the other temp variables.
  return (TMP === '/tmp' && TEMP === '/tmp' && value === '/tmp') ||
    (tmp !== undefined && tmp === temp && (value === '/tmp' || real(value) === temp));
}

export function configureWindowsTmpdir(settings: Record<string, unknown>, saved: string | undefined, io: WindowsTmpdirIO = {
  platform: process.platform,
  env: process.env,
  temp: tmpdir,
  realpath: file => {
    try { return realpathSync.native(file); } catch { return undefined; }
  },
}): WindowsTmpdirEdit {
  if (io.platform !== 'win32') return { settings };
  if (Object.hasOwn(settings, 'env') && !isPlainObject(settings.env)) {
    return { settings, message: 'Init did not set TMPDIR. The env block in settings.json is not an object.' };
  }
  const env = isPlainObject(settings.env) ? settings.env : {};
  const temp = io.temp();
  const long = WINDOWS_DRIVE_PATH.test(temp) ? io.realpath(temp) : temp;
  const installed = long !== undefined && WINDOWS_DRIVE_PATH.test(long)
    ? long.replace(WINDOWS_DRIVE_PATH, (_, drive: string) => `/${drive.toLowerCase()}/`).replaceAll('\\', '/')
    : undefined;
  // A prior run can leave the exact default before it saves the record.
  const owned = saved ?? (env.TMPDIR === installed ? installed : undefined);
  const value = io.env.TMPDIR;
  const inherited = value && owned !== undefined && windowsTempPathKey(value) === windowsTempPathKey(owned);
  const keepEnvironment = value && !inherited && !isGitBashTempDefault(io, value);
  const recorded = keepEnvironment ? saved : owned;
  const hasOwnValue = Object.keys(env).some(key => key.toUpperCase() === 'TMPDIR' && (key !== 'TMPDIR' || env[key] !== recorded));
  const withoutOwned = () => removeWindowsTmpdir(settings, saved);
  if (hasOwnValue) return { settings: withoutOwned(), message: 'Init kept TMPDIR from settings.json.' };
  if (keepEnvironment) return { settings: withoutOwned(), message: 'Init kept TMPDIR from the environment.' };
  if (installed === undefined) return {
    settings: withoutOwned(),
    message: long === undefined ? 'Init could not find the temporary folder. It did not set TMPDIR.'
      : 'The temporary folder has no drive letter. Init did not set TMPDIR.',
  };
  return { settings: env.TMPDIR === installed ? settings : { ...settings, env: { ...env, TMPDIR: installed } }, installed };
}

export function removeWindowsTmpdir(settings: Record<string, unknown>, saved: string | undefined): Record<string, unknown> {
  const env = settings.env;
  if (saved === undefined || !isPlainObject(env) || env.TMPDIR !== saved) return settings;
  const { TMPDIR: _tmpdir, ...kept } = env;
  if (Object.keys(kept).length > 0) return { ...settings, env: kept };
  const { env: _env, ...rest } = settings;
  return rest;
}

/**
 * Every `command` string carried by a hook matcher, tolerating foreign shapes.
 * Returns an empty array for anything that is not `{ hooks: [{ command: string }] }`.
 */
function hookCommandsOf(matcher: unknown): string[] {
  if (!isPlainObject(matcher) || !Array.isArray(matcher.hooks)) return [];
  return matcher.hooks
    .filter(isPlainObject)
    .map((h) => h.command)
    .filter((c): c is string => typeof c === 'string');
}

/**
 * Merge Devflow's template hook entries and top-level fields into an existing
 * parsed settings object. Idempotent by exact command string — a hook that is
 * already present is skipped. Sets `statusLine` only when the user has no existing
 * value. Attribution is NOT injected here — managed by the flags pipeline (D27).
 * Mutates `existing` in place.
 *
 * D-SETTINGS-1: merge strategy — never replace; only add devflow entries that are absent.
 * Returns { changed: true } when any field was added.
 *
 * `existing` comes from a hand-editable file, so every branch is shape-guarded:
 * a `hooks` value (or per-event value) that is not the expected object/array shape
 * is left untouched rather than overwritten or thrown on (validate
 * at the sink that mutates).
 *
 * Exported for testing.
 */
export function mergeDevflowSettingsTemplate(
  existing: Record<string, unknown>,
  template: Record<string, unknown>,
): { changed: boolean } {
  let changed = false;

  // Merge hook entries — idempotent by exact command string
  const tmplHooks = isPlainObject(template.hooks) ? template.hooks : {};
  const existingHooksRaw = existing.hooks;
  if (existingHooksRaw === undefined || isPlainObject(existingHooksRaw)) {
    const existingHooks: Record<string, unknown> = existingHooksRaw ?? {};
    let hooksChanged = false;
    for (const [event, matchers] of Object.entries(tmplHooks)) {
      if (!Array.isArray(matchers)) continue;
      for (const matcher of matchers) {
        const cmd = hookCommandsOf(matcher)[0];
        if (!cmd) continue;
        const current = existingHooks[event];
        if (current !== undefined && !Array.isArray(current)) break; // foreign shape — leave the event alone
        const eventArr: unknown[] = current ?? [];
        if (eventArr.some((m) => hookCommandsOf(m).includes(cmd))) continue;
        eventArr.push(matcher);
        existingHooks[event] = eventArr;
        hooksChanged = true;
      }
    }
    // Attach only when something was actually added — never introduce an empty
    // `hooks` key into a settings.json that had none.
    if (hooksChanged) {
      existing.hooks = existingHooks;
      changed = true;
    }
  }

  // Set statusLine only if the user has none
  if (existing.statusLine === undefined && template.statusLine !== undefined) {
    existing.statusLine = template.statusLine;
    changed = true;
  }

  // attribution: owned exclusively by the flags pipeline (applyFlags/stripFlags, D27) — a second writer here would race it.

  return { changed };
}

/** Check that the merged settings can store every template hook command. */
function hasTemplateHooks(settings: unknown, template: Record<string, unknown>): boolean {
  if (!isPlainObject(settings)) return false;
  if (!isPlainObject(template.hooks)) return true;
  const hooks = isPlainObject(settings.hooks) ? settings.hooks : {};
  return Object.entries(template.hooks).every(([event, matchers]) => {
    if (!Array.isArray(matchers)) return true;
    const current = hooks[event];
    const commands = new Set(Array.isArray(current) ? current.flatMap(hookCommandsOf) : []);
    return matchers.flatMap(hookCommandsOf).every((command) => !command || commands.has(command));
  });
}

export type InstallSettingsResult = Result<
  'written' | 'already-configured',
  | { readonly kind: 'unparseable' | 'missing-hooks' }
  | { readonly kind: 'failed'; readonly cause: unknown }
>;

/**
 * Install or update settings.json with Devflow configuration.
 *
 * Strategy (D-SETTINGS-1: merge, never overwrite wholesale):
 * - Fresh file: write the template directly.
 * - Existing file: MERGE devflow hook entries and fields into the parsed object.
 *   Idempotent by exact command string — existing hooks are never duplicated or removed.
 *   Preserves every user key (env, permissions, apiKeyHelper, model, etc.) untouched.
 * - Parse failure: warn and skip; file left byte-identical (never clobber a broken file).
 *
 * The merge is additive only, so it runs without a confirmation prompt: init is called
 * from inside an active spinner (a prompt would render on top of it), and declining
 * could not protect the file anyway — init's own settings pass rewrites the hook set
 * unconditionally right afterwards. A prompt whose answer changes nothing is worse
 * than no prompt.
 *
 * The deny list is handled by init's dedicated security step
 * (applyUserSecurityDenyList / installManagedSettings) after installSettings completes.
 */
export async function installSettings(
  claudeDir: string,
  rootDir: string,
  devflowDir: string,
  verbose: boolean,
): Promise<InstallSettingsResult> {
  const { settingsPath } = getInstallTarget(claudeDir);
  const sourceSettingsPath = path.join(rootDir, 'src', 'targets', 'claude-code', 'templates', 'settings.json');

  try {
    const settingsTemplate = await fs.readFile(sourceSettingsPath, 'utf-8');
    const settingsContent = substituteSettingsTemplate(settingsTemplate, devflowDir);

    const read = await readSettingsForUpdate(settingsPath);
    if (!read.ok && read.code !== undefined) throw Object.assign(new Error(read.error), { code: read.code });
    if (!read.ok || read.text === '') {
      if (verbose) {
        p.log.warn(
          'settings.json could not be parsed — Devflow hooks not added. ' +
          'Fix the JSON manually and re-run devflow init.',
        );
      }
      return { ok: false, error: { kind: 'unparseable' } };
    }
    if (read.text === null) {
      await writeTargetSettings(settingsPath, settingsContent);
      if (verbose) {
        p.log.success('Settings configured');
      }
      return { ok: true, value: 'written' };
    }

    // Settings exist — parse and merge (never overwrite wholesale)
    const existingParsed = JSON.parse(read.text) as Record<string, unknown>;
    const templateParsed = JSON.parse(settingsContent) as Record<string, unknown>;

    // Merge template into existing (mutates existingParsed in place).
    // If nothing needs to be added the write is skipped entirely.
    const { changed } = mergeDevflowSettingsTemplate(existingParsed, templateParsed);

    if (changed) {
      await writeTargetSettings(settingsPath, JSON.stringify(existingParsed, null, 2) + '\n');
      if (verbose) {
        p.log.success('Settings updated with Devflow hooks and HUD');
      }
    }
    if (!hasTemplateHooks(existingParsed, templateParsed)) {
      return { ok: false, error: { kind: 'missing-hooks' } };
    }
    return { ok: true, value: changed ? 'written' : 'already-configured' };
  } catch (cause: unknown) {
    if (verbose) {
      p.log.warn(`Could not configure settings: ${cause}`);
    }
    return { ok: false, error: { kind: 'failed', cause } };
  }
}

/**
 * Discover git repository roots from Claude's project history.
 * Parses `<claudeDir>/history.jsonl` for unique project paths that are valid git repos.
 * @param claudeDir - The Claude Code directory whose history is read — the caller
 *   passes getClaudeDirectory() (D-CLAUDE-CONFIG-DIR), tests a sandbox.
 */
export async function discoverProjectGitRoots(claudeDir: string): Promise<string[]> {
  const historyPath = path.join(claudeDir, 'history.jsonl');
  let content: string;
  try {
    content = await fs.readFile(historyPath, 'utf-8');
  } catch {
    return [];
  }

  const projects = new Set<string>();
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as Record<string, unknown>;
      if (typeof entry?.project === 'string') {
        projects.add(path.resolve(entry.project));
      }
    } catch {
      // Malformed line — skip
    }
  }

  const results = await Promise.allSettled(
    [...projects].map(async (project) => {
      await fs.access(path.join(project, '.git'));
      return project;
    }),
  );

  const gitRoots: string[] = results
    .filter((r): r is PromiseFulfilledResult<string> => r.status === 'fulfilled')
    .map((r) => r.value);

  return gitRoots.sort();
}

/**
 * Current carve-out marker version. Bump when the block format changes — together
 * with the shell twin's stamp (ensure-root-gitignore) and the ensure-devflow-init
 * fast path, in one commit.
 *
 * D-GITIGNORE-V6 (#392): v6 adds the `!.devflow/project.json` completion line. A
 * v5-stamped project misses the v6 fast path once, gains that line (and nothing else
 * — its comment and every other line stay byte-identical) and is re-stamped v6, so
 * a team can commit `.devflow/project.json` without `git add -f`. v2–v5 inputs all
 * converge on the same completion order: policy, project, `.claudeignore`.
 */
const GITIGNORE_MARKER_V6 = '.root-gitignore-configured-v6';
/**
 * Earlier markers, the unversioned (v1) one included — every run removes all of them
 * once v6 is stamped, a project already stamped included: an older devflow can
 * re-stamp one beside v6, and the shell twin drops the same five, on its fast path too.
 */
const LEGACY_GITIGNORE_MARKERS = [
  '.root-gitignore-configured-v5',
  '.root-gitignore-configured-v4',
  '.root-gitignore-configured-v3',
  '.root-gitignore-configured-v2',
  '.root-gitignore-configured',
] as const;

/** Remove every legacy marker; an absent one is a no-op. Call only once v6 is stamped. */
async function removeLegacyGitignoreMarkers(devflowDir: string): Promise<void> {
  for (const legacy of LEGACY_GITIGNORE_MARKERS) {
    try { await fs.rm(path.join(devflowDir, legacy), { force: true }); } catch { /* ok if absent */ }
  }
}

/** The most symbolic links followed from the root `.gitignore` to the file it names. */
const GITIGNORE_LINK_HOPS = 40;

/** A path part that is a `.git`, in any letter case; ASCII only, like the shell twin's `.[Gg][Ii][Tt]`. */
const DOT_GIT_PART = /^\.git$/i;

/** True when `file` is itself a symbolic link; false for anything else, or nothing, there. */
async function isSymbolicLink(file: string): Promise<boolean> {
  try {
    return (await fs.lstat(file)).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * The file a write to the root `.gitignore` goes to: `gitignorePath` itself when it is
 * not a symbolic link; the file the link resolves to when that lies inside `gitRoot`
 * and outside any `.git` in it; null otherwise, and when the link cannot be followed.
 *
 * D-GITIGNORE-LINK-INSIDE: a root .gitignore that is a symbolic link is written only
 * when the file it resolves to lies inside the project root and outside any .git
 * folder in the project, the project's own or a nested repository's: no part of its
 * path below the root may be named .git, in any letter case, as git itself refuses
 * such a path. Then that file is read and written directly, never through the link.
 * Reason: a repository can commit .gitignore as a link to any file on the machine, and
 * the carve-out would be appended to it; a file in a .git is no file of the
 * repository's either, but git's own hooks and config, and a line appended to a hook
 * runs as a command the next time git runs it. The name is matched in any case because a
 * case-insensitive file system (macOS) opens .git for .GIT, and the spelling the link
 * gave survives resolution: realpath gives only the folders their case on disk, never
 * the file's own name, and the shell twin's `cd -P` keeps the link's spelling
 * throughout ({@link DOT_GIT_PART}).
 * The shell twin, `_erg_resolve_inside` in src/assets/scripts/hooks/ensure-root-gitignore,
 * applies the same rule the same way: the link is followed one hop at a time, at most
 * {@link GITIGNORE_LINK_HOPS} hops, a relative target is joined to the folder the link
 * sits in without normalising it (so `..` is resolved by the file system, as the write
 * would resolve it), and only the last folder is resolved physically, so a missing
 * file inside the project is created there as before.
 */
async function resolveGitignoreTarget(gitRoot: string, gitignorePath: string): Promise<string | null> {
  if (!(await isSymbolicLink(gitignorePath))) return gitignorePath;
  let current = path.resolve(gitignorePath);
  for (let hops = 0; await isSymbolicLink(current); hops++) {
    if (hops === GITIGNORE_LINK_HOPS) return null;
    let target: string;
    try {
      target = await fs.readlink(current);
    } catch {
      return null;
    }
    if (target === '') return null;
    current = target.startsWith('/') ? target : `${current.slice(0, current.lastIndexOf('/'))}/${target}`;
  }
  const slash = current.lastIndexOf('/');
  const base = current.slice(slash + 1);
  if (base === '' || base === '.' || base === '..') return null;
  let rootReal: string;
  let dirReal: string;
  try {
    // fs.promises.realpath is realpath(3), so a `..` after a linked folder goes where
    // the write would go; the synchronous JS realpath normalises `..` away first.
    rootReal = await fs.realpath(gitRoot);
    dirReal = await fs.realpath(current.slice(0, slash) || '/');
  } catch {
    return null;
  }
  const rootPrefix = rootReal === '/' ? '/' : `${rootReal}/`;
  const resolved = `${dirReal === '/' ? '' : dirReal}/${base}`;
  if (!resolved.startsWith(rootPrefix)) return null;
  return resolved.slice(rootPrefix.length).split('/').some(part => DOT_GIT_PART.test(part)) ? null : resolved;
}

/**
 * True when git ignores the folder `.devflow` itself, by any way.
 *
 * D-GITIGNORE-IGNORED-ALREADY: then neither writer changes anything — no .gitignore,
 * no exclude file and no marker. The twin of the check in ensure-root-gitignore,
 * which says why the call has this exact form. The folder is made first, because a
 * `.devflow/` line matches no folder that is absent; nothing is made through a link.
 * Every answer but exit 0 (not ignored, no git, no repository) reads false.
 */
async function isDevflowFolderIgnored(gitRoot: string): Promise<boolean> {
  const devflowDir = path.join(gitRoot, '.devflow');
  if ((await firstSymbolicLink([devflowDir])) === null) {
    // A folder that cannot be made is reported by the marker step, which needs it.
    await fs.mkdir(devflowDir, { recursive: true }).catch(() => undefined);
  }
  try {
    execFileSync('git', ['-C', gitRoot, 'check-ignore', '-q', '--no-index', '.devflow'], {
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Deterministically ensure the project root .gitignore applies the `.devflow/`
 * carve-out (local by default; feature knowledge, conventions.md, the evidence
 * policy and the project settings shared via git).
 *
 * Manages ONLY `.devflow/` — never `.claude/` — because a project's `.claude/`
 * is its own to share or ignore. This is the init-time counterpart to the always-on
 * src/assets/scripts/hooks/ensure-root-gitignore shell helper; both resolve the same
 * shape for a given .gitignore — DEVFLOW_GITIGNORE_BLOCK, or
 * DEVFLOW_GITIGNORE_BLOCK_WITHOUT_CLAUDEIGNORE when the project owns that entry — and
 * emit identical bytes, so the two paths are byte-compatible and mutually idempotent.
 * Called unconditionally (independent of every feature toggle) whenever a git
 * root is known. Where git ignores `.devflow` already, nothing is written
 * (D-GITIGNORE-IGNORED-ALREADY, {@link isDevflowFolderIgnored}).
 *
 * Stamps a versioned project-local marker (`.devflow/.root-gitignore-configured-v6`),
 * the claim the hooks' fast path reads: the shell twin and ensure-devflow-init skip
 * the carve-out while it stands. The marker is a claim, not proof, so this function
 * never trusts it: every run re-reads .gitignore and re-runs computeDevflowGitignore.
 *
 * Idempotent: computeDevflowGitignore returns null for a converged file, so a
 * converged install performs one read and no write. Errors are swallowed
 * (verbose-logged) — a gitignore write must never abort init. A `.gitignore` that
 * is a symbolic link leading outside the project, into a `.git`, or nowhere is left
 * untouched (D-GITIGNORE-LINK-INSIDE, {@link resolveGitignoreTarget}), and nothing is
 * written or removed under a `.devflow`, or through a marker, that is a symbolic link
 * (D-CLI-NO-SYMLINK, firstSymbolicLink); either skip is always reported.
 */
export async function ensureDevflowGitignore(
  gitRoot: string,
  verbose: boolean,
): Promise<'changed' | 'unchanged' | 'failed'> {
  let changed = false;
  try {
    const devflowDir = path.join(gitRoot, '.devflow');
    const markerV6 = path.join(devflowDir, GITIGNORE_MARKER_V6);
    const rootGitignore = path.join(gitRoot, '.gitignore');
    const gitignorePath = await resolveGitignoreTarget(gitRoot, rootGitignore);
    if (gitignorePath === null) {
      p.log.warn(`.gitignore not updated: ${rootGitignore} is a symbolic link that leads outside the project, into a .git, or nowhere; devflow writes nothing through it`);
      return 'failed';
    }

    if (await isDevflowFolderIgnored(gitRoot)) {
      if (verbose) p.log.info('.gitignore not changed: git ignores .devflow/ already');
      return 'unchanged';
    }

    // A merge-conflict resolution may have dropped the block from a stamped project,
    // so the file is always read; it is written only when computeDevflowGitignore
    // returns non-null, which a converged file never does.
    let gitignoreContent = '';
    try {
      gitignoreContent = await fs.readFile(gitignorePath, 'utf-8');
    } catch { /* doesn't exist yet */ }

    const newContent = computeDevflowGitignore(gitignoreContent);
    if (newContent !== null) {
      await fs.writeFile(gitignorePath, newContent, 'utf-8');
      changed = true;
      if (verbose) {
        p.log.success('.gitignore configured (.devflow/ local; feature knowledge + conventions + retired policy.json + project settings shared)');
      }
    }

    // Everything below writes or removes under .devflow (D-CLI-NO-SYMLINK).
    const linked = await firstSymbolicLink([devflowDir, markerV6]);
    if (linked !== null) {
      p.log.warn(`Nothing written under ${devflowDir}: ${linked} is a symbolic link, and devflow writes nothing through one`);
      return 'failed';
    }

    // Stamp v6 where nothing stands — an exclusive create never follows a link that
    // appears at the marker's name, and a marker already there is all the hooks need —
    // then drop every legacy marker.
    await fs.mkdir(devflowDir, { recursive: true });
    try {
      await fs.writeFile(markerV6, '', { encoding: 'utf-8', flag: 'wx' });
    } catch (error) {
      if (!(isNodeSystemError(error) && error.code === 'EEXIST')) throw error;
    }
    await removeLegacyGitignoreMarkers(devflowDir);
    return changed ? 'changed' : 'unchanged';
  } catch (error) {
    p.log.warn(`Could not update .gitignore: ${error instanceof Error ? error.message : error}`);
    return 'failed';
  }
}
