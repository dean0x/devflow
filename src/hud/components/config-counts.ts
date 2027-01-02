import { jsonFileText } from '../../core/fs-atomic.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { homedir } from 'node:os';
import type { ComponentResult, GatherContext, ConfigCountsData } from '../types.js';
import { dim } from '../colors.js';

/**
 * The Claude Code directory: an absolute `CLAUDE_CONFIG_DIR`, else `~/.claude` —
 * the rule `getClaudeDirectory()` applies (D-CLAUDE-CONFIG-DIR in
 * src/targets/claude-code/claude-paths.ts), restated here so the HUD's copied
 * import closure stays within src/hud and src/core. A relative value is ignored,
 * not resolved against the session cwd, so the HUD counts what devflow installed.
 */
function userClaudeDir(): string {
  const configured = process.env.CLAUDE_CONFIG_DIR;
  if (configured !== undefined && configured !== '' && path.isAbsolute(configured)) return configured;
  return path.join(process.env.HOME || homedir(), '.claude');
}

function countClaudeMdFiles(cwd: string): number {
  let count = 0;
  // Check project CLAUDE.md
  if (fs.existsSync(path.join(cwd, 'CLAUDE.md'))) count++;
  // Check user CLAUDE.md
  const claudeDir = userClaudeDir();
  if (fs.existsSync(path.join(claudeDir, 'CLAUDE.md'))) count++;
  return count;
}

function countFromSettings(settingsPath: string): {
  mcpServers: number;
  hooks: number;
} {
  try {
    const settings = JSON.parse(jsonFileText(fs.readFileSync(settingsPath, 'utf-8'))) as Record<string, unknown>;
    const mcpServers = settings.mcpServers
      ? Object.keys(settings.mcpServers as Record<string, unknown>).length
      : 0;
    let hooks = 0;
    if (settings.hooks) {
      const hooksObj = settings.hooks as Record<string, unknown>;
      for (const event of Object.values(hooksObj)) {
        if (Array.isArray(event)) hooks += event.length;
      }
    }
    return { mcpServers, hooks };
  } catch {
    return { mcpServers: 0, hooks: 0 };
  }
}

/**
 * Gather configuration counts for the configCounts component.
 * Exported for use by the main HUD entry point.
 */
export function gatherConfigCounts(cwd: string): ConfigCountsData {
  const claudeDir = userClaudeDir();
  const claudeMdFiles = countClaudeMdFiles(cwd);

  // Count rules (.md/.mdc files in .claude/rules)
  let rules = 0;
  for (const rulesDir of [
    path.join(cwd, '.claude', 'rules'),
    path.join(claudeDir, 'rules'),
  ]) {
    try {
      const entries = fs.readdirSync(rulesDir, { recursive: true, withFileTypes: true });
      rules += entries.filter(
        (d) => d.isFile() && (d.name.endsWith('.md') || d.name.endsWith('.mdc')),
      ).length;
    } catch {
      /* ignore */
    }
  }

  // Aggregate settings from user and project
  const userSettings = countFromSettings(
    path.join(claudeDir, 'settings.json'),
  );
  const projectSettings = countFromSettings(
    path.join(cwd, '.claude', 'settings.json'),
  );

  return {
    claudeMdFiles,
    rules,
    mcpServers: userSettings.mcpServers + projectSettings.mcpServers,
    hooks: userSettings.hooks + projectSettings.hooks,
  };
}

export default async function configCounts(
  ctx: GatherContext,
): Promise<ComponentResult | null> {
  if (!ctx.configCounts) return null;
  const { claudeMdFiles, rules: ruleCount, mcpServers, hooks: hookCount } =
    ctx.configCounts;
  const skillCount = ctx.transcript?.skills.length ?? 0;
  const parts: string[] = [];
  if (claudeMdFiles > 0) parts.push(`${claudeMdFiles} CLAUDE.md`);
  if (ruleCount > 0) parts.push(`${ruleCount} rules`);
  if (mcpServers > 0) parts.push(`${mcpServers} MCPs`);
  if (hookCount > 0) parts.push(`${hookCount} hooks`);
  if (skillCount > 0) parts.push(`${skillCount} skills`);
  if (parts.length === 0) return null;
  const raw = parts.join(' \u00B7 ');
  const text = parts.map((p) => dim(p)).join(dim(' \u00B7 '));
  return { text, raw };
}
