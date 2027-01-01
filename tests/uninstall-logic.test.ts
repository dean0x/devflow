import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'fs';
import { execFileSync } from 'child_process';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { type ConfirmPrompt, formatProjectDataPlan, partitionProjectData, resolveProjectDataPlan, computeAssetsToRemove, formatDryRunPlan, resolveSecurityRemovalDecision, enumerateUserDevFlowContent, userContentPaths, resolveDevflowDirCleanup, resolveProjectDataCleanup, removeDevFlowInstallArtifacts, installArtifactPaths, resolveInstallArtifactPaths, enumerateDryRunExtras, removeAllDevFlow, removeSelectedPlugins, sweepDevflowNamespaces, isDevFlowInstalled, runDryRunPhase, runSelectivePhaseForScope, runFullPhaseForScope, runCleanupPhase, resolveInstalledPlugins, uninstallCommand } from '../src/cli/commands/uninstall.js';
import * as clack from '@clack/prompts';
import { isSameLocation } from '../src/core/same-location.js';
import { DEVFLOW_PLUGINS, getAllAgentNames, parsePluginSelection, skillsOf, type PluginDefinition } from '../src/core/plugins.js';
import { TRACKER_ATTEMPTS_NAMES, TRACKER_PROVIDER_IDS, TRACKER_STAGED_PREFIX } from '../src/core/tracker.js';
import { modelCacheDir, writeCache } from '../src/core/cache.js';
import { modelPayload, modelRow } from './fixtures/model-catalog.js';
import { CLAUDE_MD_AUDIT_STAMP_FILE, CLAUDE_MD_AUDIT_STAMP_TMP_PREFIX } from '../src/core/claude-md-audit.js';
import { createRequire } from 'module';
import { PROJECT_PATHS, initGitRepo, pathWithFailingGit, trackInGit } from './decisions/curation-fixtures.js';
import { LEGACY_SKILL_NAMES } from '../src/targets/claude-code/legacy.js';
import { DEVFLOW_GITIGNORE_BLOCK, DEVFLOW_TRACKED_PATHS, DEVFLOW_HISTORICAL_DENY } from '../src/targets/claude-code/post-install.js';
import { BACKUP_ROOT_NAME } from '../src/targets/claude-code/install-backup.js';
import { assertTempHome, TEMP_HOME_PREFIX } from './setup/home-isolation.js';
import { DOCTOR_MARKER_NAME, PINNED_RELAY_VERSION, runDoctorJson } from '../src/core/doctor-json.js';
import { PROVIDER_NOTICE_CLAIM_DIR, PROVIDER_STATE_FILE } from '../src/core/provider-state-file.js';
import { OVERRIDE_FILE } from '../src/core/proxy-providers-override.js';
import { ROUTING_OWNED_FILE } from '../src/core/routing-owned.js';
import { PROXY_UPDATE_LOCK_NAME, withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import { refreshProviderState } from '../src/core/provider-refresh.js';
import { buildProxyState, writeProxyState } from '../src/core/proxy-state.js';
import { addProxyHooks } from '../src/cli/commands/proxy.js';
import type { Settings } from '../src/targets/claude-code/hooks.js';
import { getManagedSettingsPath } from '../src/targets/claude-code/claude-paths.js';

vi.mock('../src/targets/claude-code/claude-paths.js', async importOriginal => {
  const paths = await importOriginal<typeof import('../src/targets/claude-code/claude-paths.js')>();
  return { ...paths, getManagedSettingsPath: vi.fn(() => path.join(os.homedir(), 'managed-settings.json')) };
});

vi.mock('@clack/prompts', async importOriginal => ({
  ...await importOriginal<typeof clack>(),
  confirm: vi.fn<typeof clack.confirm>(),
}));

/** Plant `<skillsDir>/python/SKILL.md` with the bytes a release of devflow installed: a bare legacy folder that devflow made. */
async function plantReleasedPython(skillsDir: string): Promise<void> {
  await fs.mkdir(path.join(skillsDir, 'python'), { recursive: true });
  await fs.copyFile(
    fileURLToPath(new URL('./fixtures/released-legacy-skills/python.SKILL.md', import.meta.url)),
    path.join(skillsDir, 'python', 'SKILL.md'),
  );
}

/** The machine-side path helpers the hooks and the move share (the move lock and journal names). */
const projectPaths = (): { curationMoveLockKey(root: string): string; curationMoveJournalPath(machineDir: string, realRoot: string): string } =>
  createRequire(import.meta.url)(PROJECT_PATHS);

describe('computeAssetsToRemove: the retained set comes from what is INSTALLED', () => {
  const byName = (name: string) => DEVFLOW_PLUGINS.find(p => p.name === name)!;

  it('retains a skill only when a still-INSTALLED plugin needs it, not any registry plugin', () => {
    // 'patterns' is owned by devflow-plan and also declared by devflow-implement.
    // Under a manifest that records only plan + core, uninstalling plan must
    // remove it — retaining it on behalf of a plugin the user never installed
    // leaves them with exactly the files they asked to delete.
    const installed = [byName('devflow-core-skills'), byName('devflow-plan')];
    const { skills } = computeAssetsToRemove([byName('devflow-plan')], installed);
    expect(skills).toContain('patterns');

    // The same removal against the whole registry retains it, which is the
    // pre-change behaviour and the defect: devflow-implement is not installed.
    const againstRegistry = computeAssetsToRemove([byName('devflow-plan')], DEVFLOW_PLUGINS);
    expect(againstRegistry.skills).not.toContain('patterns');
  });

  it('retains across the CLOSURE — a skill another installed plugin REQUIRES survives', () => {
    // devflow-explore requires apply-decisions without owning it. Uninstalling
    // its owner while explore is still installed must not take it away.
    const installed = [byName('devflow-core-skills'), byName('devflow-explore')];
    const { skills } = computeAssetsToRemove([byName('devflow-core-skills')], installed);
    expect(
      skills,
      'a skill an installed plugin merely requires is still a skill it needs',
    ).not.toContain('apply-decisions');
  });

  it('removes the closure of the selected plugins, not only what they own', () => {
    const solo = byName('devflow-explore');
    const { skills } = computeAssetsToRemove([solo], [byName('devflow-core-skills'), solo]);
    // core-skills is still installed and its own closure covers most of explore's
    // requires, so what leaves is what only explore reached.
    for (const name of skills) {
      expect(skillsOf([byName('devflow-core-skills')]).has(name)).toBe(false);
    }
  });

  it('falls back to the registry when the manifest names nothing this registry has', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-uninstall-manifest-'));
    try {
      // No manifest at all.
      expect(await resolveInstalledPlugins(tmp)).toEqual(DEVFLOW_PLUGINS);

      // A manifest naming only plugins this registry has dropped.
      const seedManifest = async (dir: string, plugins: string[]): Promise<void> => {
      await fs.writeFile(
        path.join(dir, 'manifest.json'),
        JSON.stringify({
          version: '2.0.0',
          plugins,
          scope: 'user',
          knownPlugins: plugins,
          features: {
            ambient: false, memory: false, hud: false, knowledge: false, learning: false,
            rules: false, flags: {}, security: 'user', proxy: false,
            compliance: { enabled: false, frameworks: [] },
            tracker: { provider: 'github' },
          },
          installedAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }),
        'utf-8',
      );
    };
      await seedManifest(tmp, ['devflow-long-gone']);
      expect(
        await resolveInstalledPlugins(tmp),
        'retaining too much is the safe direction for a removal',
      ).toEqual(DEVFLOW_PLUGINS);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('resolves the recorded plugins to their definitions', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-uninstall-manifest-'));
    try {
      const seedManifest = async (dir: string, plugins: string[]): Promise<void> => {
      await fs.writeFile(
        path.join(dir, 'manifest.json'),
        JSON.stringify({
          version: '2.0.0',
          plugins,
          scope: 'user',
          knownPlugins: plugins,
          features: {
            ambient: false, memory: false, hud: false, knowledge: false, learning: false,
            rules: false, flags: {}, security: 'user', proxy: false,
            compliance: { enabled: false, frameworks: [] },
            tracker: { provider: 'github' },
          },
          installedAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }),
        'utf-8',
      );
    };
      await seedManifest(tmp, ['devflow-core-skills', 'devflow-explore', 'devflow-long-gone']);
      expect((await resolveInstalledPlugins(tmp)).map(pl => pl.name))
        .toEqual(['devflow-core-skills', 'devflow-explore']);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('removes skills unique to selected plugins', () => {
    // devflow-debug has no unique skills (all are shared), pick a plugin with unique assets
    const debugPlugin = DEVFLOW_PLUGINS.find(p => p.name === 'devflow-debug')!;
    const { skills } = computeAssetsToRemove([debugPlugin], DEVFLOW_PLUGINS);

    // 'git' is also in core-skills, should NOT be in removal list
    expect(skills).not.toContain('git');
  });

  it('removes agents unique to selected plugins', () => {
    // devflow-bug-analysis has agent 'debug' which is unique to it
    const bugAnalysisPlugin = DEVFLOW_PLUGINS.find(p => p.name === 'devflow-bug-analysis')!;
    // Non-empty assertion: guard against vacuous pass if the plugin is accidentally deleted
    expect(bugAnalysisPlugin).toBeDefined();
    expect(bugAnalysisPlugin.agents.length).toBeGreaterThan(0);
    const { agents } = computeAssetsToRemove([bugAnalysisPlugin], DEVFLOW_PLUGINS);
    expect(agents).toContain('debug');
  });

  it('retains agents shared with remaining plugins', () => {
    // 'git' agent is in implement, code-review, resolve, debug
    // Removing just debug should NOT remove 'git'
    const debugPlugin = DEVFLOW_PLUGINS.find(p => p.name === 'devflow-debug')!;
    const { agents } = computeAssetsToRemove([debugPlugin], DEVFLOW_PLUGINS);
    expect(agents).not.toContain('git');
  });

  it('collects all commands from selected plugins', () => {
    const reviewPlugin = DEVFLOW_PLUGINS.find(p => p.name === 'devflow-code-review')!;
    const { commands } = computeAssetsToRemove([reviewPlugin], DEVFLOW_PLUGINS);
    expect(commands).toContain('/code-review');
  });

  it('returns empty arrays when no plugins selected', () => {
    const { skills, agents, commands } = computeAssetsToRemove([], DEVFLOW_PLUGINS);
    expect(skills).toEqual([]);
    expect(agents).toEqual([]);
    expect(commands).toEqual([]);
  });

  it('removes everything when all plugins selected', () => {
    const { skills, agents, commands } = computeAssetsToRemove(DEVFLOW_PLUGINS, DEVFLOW_PLUGINS);
    // When all plugins are removed, nothing is retained
    expect(skills.length).toBeGreaterThan(0);
    expect(agents.length).toBeGreaterThan(0);
    // Core-skills has no commands, but other plugins do
    expect(commands.length).toBeGreaterThan(0);
  });

  it('retains review-methodology when code-review uninstalled (ambient declares it)', () => {
    const reviewPlugin = DEVFLOW_PLUGINS.find(p => p.name === 'devflow-code-review')!;
    const { skills } = computeAssetsToRemove([reviewPlugin], DEVFLOW_PLUGINS);
    // review-methodology is also declared by devflow-ambient, so it must NOT be removed
    expect(skills).not.toContain('review-methodology');
    // security is also declared by devflow-ambient
    expect(skills).not.toContain('security');
  });

  it('handles custom plugin lists', () => {
    const plugins: PluginDefinition[] = [
      { name: 'a', description: '', commands: ['/a'], agents: ['shared', 'only-a'], skills: ['shared-skill', 'only-a-skill'], requires: [], rules: [] },
      { name: 'b', description: '', commands: ['/b'], agents: ['shared', 'only-b'], skills: ['shared-skill', 'only-b-skill'], requires: [], rules: [] },
    ];

    // Remove 'a', keep 'b'
    const { skills, agents, commands } = computeAssetsToRemove([plugins[0]], plugins);
    expect(commands).toEqual(['/a']);
    expect(agents).toEqual(['only-a']); // 'shared' is retained by 'b'
    expect(skills).toEqual(['only-a-skill']); // 'shared-skill' is retained by 'b'
  });

  it('returns rules unique to the removed plugin', () => {
    const plugins: PluginDefinition[] = [
      { name: 'plugin-a', description: '', commands: [], agents: [], skills: [], requires: [], rules: ['rule-a', 'shared-rule'] },
      { name: 'plugin-b', description: '', commands: [], agents: [], skills: [], requires: [], rules: ['rule-b', 'shared-rule'] },
    ];
    const { rules } = computeAssetsToRemove([plugins[0]], plugins);
    expect(rules).toContain('rule-a');
    expect(rules).not.toContain('shared-rule'); // retained by plugin-b
  });

  it('retains rules shared across remaining plugins', () => {
    // security, engineering, quality are in devflow-core-skills
    // Removing devflow-typescript should not remove them
    const typescriptPlugin = DEVFLOW_PLUGINS.find(p => p.name === 'devflow-typescript')!;
    const { rules } = computeAssetsToRemove([typescriptPlugin], DEVFLOW_PLUGINS);
    expect(rules).not.toContain('security');
    expect(rules).not.toContain('engineering');
    expect(rules).not.toContain('quality');
    // typescript rule is unique to this plugin
    expect(rules).toContain('typescript');
  });

  it('returns empty rules array when plugin has no rules', () => {
    const debugPlugin = DEVFLOW_PLUGINS.find(p => p.name === 'devflow-debug')!;
    const { rules } = computeAssetsToRemove([debugPlugin], DEVFLOW_PLUGINS);
    expect(rules).toEqual([]);
  });
});

describe('formatDryRunPlan', () => {
  it('lists skills, agents, and commands', () => {
    const plan = formatDryRunPlan({
      skills: ['security', 'test-driven-development'],
      requires: [],
      agents: ['code'],
      commands: ['/implement'],
    });
    expect(plan).toContain('security');
    expect(plan).toContain('test-driven-development');
    expect(plan).toContain('code');
    expect(plan).toContain('/implement');
  });

  it('returns nothing-to-remove message for empty plan', () => {
    const plan = formatDryRunPlan({ skills: [], agents: [], commands: [] });
    expect(plan).toContain('Nothing to remove');
  });

  it('omits empty sections', () => {
    const plan = formatDryRunPlan({
      skills: ['software-design'],
      requires: [],
      agents: [],
      commands: [],
    });
    expect(plan).toContain('software-design');
    expect(plan).not.toContain('Agents');
    expect(plan).not.toContain('Commands');
  });

  it('deduplicates skills, agents, and commands', () => {
    const plan = formatDryRunPlan({
      skills: ['software-design', 'software-design', 'testing'],
      requires: [],
      agents: ['code', 'code'],
      commands: ['/implement', '/implement'],
    });
    // Should show count based on unique items, not duplicates
    expect(plan).toContain('Skills (2)');
    expect(plan).toContain('Agents (1)');
    expect(plan).toContain('Commands (1)');
  });

  it('includes rules section when rules are provided', () => {
    const plan = formatDryRunPlan({
      skills: [],
      requires: [],
      agents: [],
      commands: [],
      rules: ['security', 'engineering'],
    });
    expect(plan).toContain('Rules (2)');
    expect(plan).toContain('security');
    expect(plan).toContain('engineering');
  });

  it('omits rules section when rules array is empty', () => {
    const plan = formatDryRunPlan({
      skills: ['software-design'],
      requires: [],
      agents: [],
      commands: [],
      rules: [],
    });
    expect(plan).not.toContain('Rules');
  });

  it('omits rules section when rules field is absent', () => {
    const plan = formatDryRunPlan({
      skills: ['software-design'],
      requires: [],
      agents: [],
      commands: [],
    });
    expect(plan).not.toContain('Rules');
  });

  it('deduplicates rules', () => {
    const plan = formatDryRunPlan({
      skills: [],
      requires: [],
      agents: [],
      commands: [],
      rules: ['security', 'security', 'engineering'],
    });
    expect(plan).toContain('Rules (2)');
  });
});

describe('resolveSecurityRemovalDecision', () => {
  // === Non-interactive preserve invariant (SAFETY PROPERTY) ===
  // When isTTY is false the deny list must NEVER be removed — avoids the
  // half-applied-state hazard during scripted/CI uninstalls.

  it('returns preserve when security is present and isTTY is false (non-interactive invariant)', () => {
    expect(resolveSecurityRemovalDecision({
      anySecurityPresent: true,
      keepDocs: false,
      isTTY: false,
    })).toBe('preserve');
  });

  it('returns preserve regardless of keepDocs when isTTY is false and security is present', () => {
    // keepDocs wins over isTTY only when keepDocs is true — tested separately below
    // This asserts the priority order: skip (keepDocs) > preserve (non-TTY) > prompt
    expect(resolveSecurityRemovalDecision({
      anySecurityPresent: true,
      keepDocs: false,
      isTTY: false,
    })).toBe('preserve');
  });

  // === keepDocs gate ===

  it('returns skip when keepDocs is true even if isTTY is true', () => {
    expect(resolveSecurityRemovalDecision({
      anySecurityPresent: true,
      keepDocs: true,
      isTTY: true,
    })).toBe('skip');
  });

  it('returns skip when keepDocs is true and isTTY is false', () => {
    expect(resolveSecurityRemovalDecision({
      anySecurityPresent: true,
      keepDocs: true,
      isTTY: false,
    })).toBe('skip');
  });

  // === nothing-present gate ===

  it('returns skip when no security is present regardless of TTY or keepDocs', () => {
    expect(resolveSecurityRemovalDecision({
      anySecurityPresent: false,
      keepDocs: false,
      isTTY: true,
    })).toBe('skip');

    expect(resolveSecurityRemovalDecision({
      anySecurityPresent: false,
      keepDocs: false,
      isTTY: false,
    })).toBe('skip');
  });

  // === interactive prompt path ===

  it('returns prompt when security is present, keepDocs is false, and isTTY is true', () => {
    expect(resolveSecurityRemovalDecision({
      anySecurityPresent: true,
      keepDocs: false,
      isTTY: true,
    })).toBe('prompt');
  });

  // === exhaustiveness — all three outcomes are reachable ===

  it('covers all three return values', () => {
    const skip = resolveSecurityRemovalDecision({ anySecurityPresent: false, keepDocs: false, isTTY: true });
    const preserve = resolveSecurityRemovalDecision({ anySecurityPresent: true, keepDocs: false, isTTY: false });
    const prompt = resolveSecurityRemovalDecision({ anySecurityPresent: true, keepDocs: false, isTTY: true });
    expect(skip).toBe('skip');
    expect(preserve).toBe('preserve');
    expect(prompt).toBe('prompt');
  });
});

// ---------------------------------------------------------------------------
// Legacy plugin name resolution via shared parsePluginSelection
//
// Before this fix uninstall's --plugin flag had its own inline parser that
// did NOT apply LEGACY_PLUGIN_NAMES, so `--plugin frontend-design` reported
// "Unknown plugin" instead of resolving to devflow-ui-design.
// ---------------------------------------------------------------------------

describe('legacy plugin name resolution in uninstall (parsePluginSelection shared from plugins.ts)', () => {
  it('legacy name frontend-design resolves to devflow-ui-design and flows into computeAssetsToRemove', () => {
    const { selected, invalid } = parsePluginSelection('frontend-design', DEVFLOW_PLUGINS); // legacy → devflow-ui-design
    expect(selected).toEqual(['devflow-ui-design']);
    expect(invalid).toEqual([]);
    // Verify the resolved name maps to a real plugin and flows into computeAssetsToRemove
    const uiDesignPlugin = DEVFLOW_PLUGINS.find(pl => pl.name === 'devflow-ui-design');
    expect(uiDesignPlugin).toBeDefined();
    const { commands } = computeAssetsToRemove([uiDesignPlugin!], DEVFLOW_PLUGINS);
    expect(commands).toEqual([]); // devflow-ui-design has no commands (skills-only plugin)
  });

  it('legacy name devflow-specify resolves to devflow-plan in the registry', () => {
    const { selected, invalid } = parsePluginSelection('devflow-specify', DEVFLOW_PLUGINS);
    expect(selected).toEqual(['devflow-plan']);
    expect(invalid).toEqual([]);
    const planPlugin = DEVFLOW_PLUGINS.find(pl => pl.name === 'devflow-plan');
    expect(planPlugin).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// WS5: enumerateUserDevFlowContent — pre-deletion gate for full devflow dir cleanup
// ---------------------------------------------------------------------------
//
// Pure async enumeration helper that inspects a devflowDir for user-authored
// content worth backing up before a full cleanup. Used by the uninstall
// confirm gate to inform the user before wiping ~/.devflow/.

describe('enumerateUserDevFlowContent (WS5)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-uninstall-ws5-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  // === empty devflow dir ===

  it('returns empty array when devflowDir has no user-authored content', async () => {
    const result = await enumerateUserDevFlowContent(tmpDir);
    expect(result).toEqual([]);
  });

  it('returns empty array when skills/ dir exists but is empty', async () => {
    await fs.mkdir(path.join(tmpDir, 'skills'), { recursive: true });
    const result = await enumerateUserDevFlowContent(tmpDir);
    expect(result).toEqual([]);
  });

  it('returns empty array when rules/ dir exists but is empty', async () => {
    await fs.mkdir(path.join(tmpDir, 'rules'), { recursive: true });
    const result = await enumerateUserDevFlowContent(tmpDir);
    expect(result).toEqual([]);
  });

  // === skill shadows ===

  it('includes skill shadow entry when skills/ has at least one entry', async () => {
    await fs.mkdir(path.join(tmpDir, 'skills', 'my-skill'), { recursive: true });
    const result = await enumerateUserDevFlowContent(tmpDir);
    expect(result.some(s => s.includes('skill shadow'))).toBe(true);
  });

  it('skill shadow entry includes the skills/ directory path', async () => {
    await fs.mkdir(path.join(tmpDir, 'skills', 'foo'), { recursive: true });
    const result = await enumerateUserDevFlowContent(tmpDir);
    const skillsPath = path.join(tmpDir, 'skills');
    expect(result.some(s => s.includes(skillsPath))).toBe(true);
  });

  // === rule shadows ===

  it('includes rule shadow entry when rules/ has at least one entry', async () => {
    await fs.mkdir(path.join(tmpDir, 'rules'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'rules', 'my-rule.md'), '# Rule', 'utf-8');
    const result = await enumerateUserDevFlowContent(tmpDir);
    expect(result.some(s => s.includes('rule shadow'))).toBe(true);
  });

  // === preference-profile.md ===

  it('includes preference-profile.md when it exists', async () => {
    await fs.writeFile(path.join(tmpDir, 'preference-profile.md'), '# Profile', 'utf-8');
    const result = await enumerateUserDevFlowContent(tmpDir);
    expect(result.some(s => s.includes('preference-profile.md'))).toBe(true);
  });

  it('does not include preference-profile.md when it is absent', async () => {
    const result = await enumerateUserDevFlowContent(tmpDir);
    expect(result.some(s => s.includes('preference-profile.md'))).toBe(false);
  });

  // === learning.json ===

  it('includes learning.json when it exists', async () => {
    await fs.writeFile(path.join(tmpDir, 'learning.json'), '{"model":"opus"}', 'utf-8');
    const result = await enumerateUserDevFlowContent(tmpDir);
    expect(result.some(s => s.includes('learning.json'))).toBe(true);
  });

  it('does not include learning.json when it is absent', async () => {
    const result = await enumerateUserDevFlowContent(tmpDir);
    expect(result.some(s => s.includes('learning.json'))).toBe(false);
  });

  // === curation.json: the new global tuning name, listed beside the old one ===
  //
  // A downgraded machine can still hold the old name, and an upgraded one holds the
  // new name, so the list names both until a later release retires the old one.

  it('includes curation.json when it exists', async () => {
    await fs.writeFile(path.join(tmpDir, 'curation.json'), '{"model":"opus"}', 'utf-8');
    const result = await enumerateUserDevFlowContent(tmpDir);
    expect(result.some(s => s.includes('curation.json'))).toBe(true);
    expect(result.some(s => s.includes('learning.json'))).toBe(false);
  });

  it('does not include curation.json when it is absent', async () => {
    const result = await enumerateUserDevFlowContent(tmpDir);
    expect(result.some(s => s.includes('curation.json'))).toBe(false);
  });

  it('lists the old and the new tuning file separately when both exist', async () => {
    await fs.writeFile(path.join(tmpDir, 'learning.json'), '{}', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'curation.json'), '{}', 'utf-8');
    const result = await enumerateUserDevFlowContent(tmpDir);
    expect(result).toHaveLength(2);
    expect(result.some(s => s.includes('learning.json'))).toBe(true);
    expect(result.some(s => s.includes('curation.json'))).toBe(true);
  });

  it('keeps curation.json through an artifacts-only removal, as it keeps learning.json', async () => {
    await fs.writeFile(path.join(tmpDir, 'curation.json'), '{}', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'learning.json'), '{}', 'utf-8');
    const before = await enumerateUserDevFlowContent(tmpDir);
    await removeDevFlowInstallArtifacts(tmpDir, false);
    expect(await enumerateUserDevFlowContent(tmpDir)).toEqual(before);
    expect(await fs.readdir(tmpDir)).toEqual(expect.arrayContaining(['curation.json', 'learning.json']));
  });

  // === combined ===

  it('returns all four entries when all user-authored items exist', async () => {
    await fs.mkdir(path.join(tmpDir, 'skills', 'my-skill'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'rules'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'rules', 'my-rule.md'), '# Rule', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'preference-profile.md'), '# Profile', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'learning.json'), '{"model":"opus"}', 'utf-8');

    const result = await enumerateUserDevFlowContent(tmpDir);
    expect(result).toHaveLength(4);
    expect(result.some(s => s.includes('skill shadow'))).toBe(true);
    expect(result.some(s => s.includes('rule shadow'))).toBe(true);
    expect(result.some(s => s.includes('preference-profile.md'))).toBe(true);
    expect(result.some(s => s.includes('learning.json'))).toBe(true);
  });

  it('returns only the items that actually exist (partial set)', async () => {
    // Only preference-profile.md and learning.json — no shadow dirs
    await fs.writeFile(path.join(tmpDir, 'preference-profile.md'), '# Profile', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'learning.json'), '{}', 'utf-8');

    const result = await enumerateUserDevFlowContent(tmpDir);
    expect(result).toHaveLength(2);
    expect(result.some(s => s.includes('skill shadow'))).toBe(false);
    expect(result.some(s => s.includes('rule shadow'))).toBe(false);
    expect(result.some(s => s.includes('preference-profile.md'))).toBe(true);
    expect(result.some(s => s.includes('learning.json'))).toBe(true);
  });

  // === tracker classification (OD-15) ===

  it('lists the per-provider conventions directory — USER CONTENT, hand-editable and inferred once', async () => {
    await fs.mkdir(path.join(tmpDir, 'tracker'));
    await fs.writeFile(path.join(tmpDir, 'tracker', 'jira.md'), '---\nprovider: jira\n---\n', 'utf-8');

    const result = await enumerateUserDevFlowContent(tmpDir);

    expect(result).toHaveLength(1);
    expect(result[0]).toContain(path.join(tmpDir, 'tracker'));
  });

  it('does not list an EMPTY conventions directory — nothing in it to lose', async () => {
    await fs.mkdir(path.join(tmpDir, 'tracker'));
    expect(await enumerateUserDevFlowContent(tmpDir)).toEqual([]);
  });

  it('lists a legacy tracker.md the migration left in place — USER CONTENT', async () => {
    await fs.writeFile(path.join(tmpDir, 'tracker.md'), '## Project\nkey: ACME\n', 'utf-8');

    const result = await enumerateUserDevFlowContent(tmpDir);

    expect(result).toHaveLength(1);
    expect(result.some(s => s.includes('tracker.md'))).toBe(true);
  });

  it('does NOT list the tracker install artifacts (claim file, counters, sentinel)', async () => {
    // @D8 disjointness: these are removed by every artifacts-only pass, so
    // naming them in the confirm prompt would make the prompt a lie.
    await fs.writeFile(path.join(tmpDir, '.tracker.processing'), '', 'utf-8');
    await fs.writeFile(path.join(tmpDir, '.tracker.attempts'), '2', 'utf-8');
    for (const name of TRACKER_ATTEMPTS_NAMES) await fs.writeFile(path.join(tmpDir, name), '2', 'utf-8');
    await fs.writeFile(path.join(tmpDir, '.tracker.enabled'), 'jira\n', 'utf-8');

    const result = await enumerateUserDevFlowContent(tmpDir);

    expect(result).toEqual([]);
  });

  it('lists a stale tracker.md.{provider}.bak an earlier release left — USER CONTENT too', async () => {
    // Earlier releases moved the conventions aside on every provider change, and
    // a backup holds what tracker.md held: the user's site and project key.
    // Nothing moves or deletes one now, so the confirm prompt still names it.
    await fs.writeFile(path.join(tmpDir, 'tracker.md.jira.bak'), '---\nprovider: jira\n---\n', 'utf-8');

    const result = await enumerateUserDevFlowContent(tmpDir);

    expect(result).toHaveLength(1);
    expect(result[0]).toContain('tracker.md.jira.bak');
  });

  it('lists a backup for every provider in the registry', async () => {
    // Registry-derived, not spelled out: every provider an earlier release could
    // have backed up is classified.
    const names = TRACKER_PROVIDER_IDS.map(id => `tracker.md.${id}.bak`);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      await fs.writeFile(path.join(tmpDir, name), 'stale', 'utf-8');
    }

    const result = await enumerateUserDevFlowContent(tmpDir);

    expect(result).toHaveLength(names.length);
    for (const name of names) {
      expect(result.some(s => s.includes(name)), `${name} must be enumerated as user content`).toBe(true);
    }
  });

  // === install backups: the files init moved aside belong to the user ===

  it('includes the install backups when the backup root holds a run folder', async () => {
    await fs.mkdir(path.join(tmpDir, BACKUP_ROOT_NAME, '20261030T000000Z-0a1b2c3d'), { recursive: true });
    const result = await enumerateUserDevFlowContent(tmpDir);
    expect(result).toEqual([`install backups (${path.join(tmpDir, BACKUP_ROOT_NAME)})`]);
  });

  it('does not include the install backups when the backup root is empty or absent', async () => {
    expect(await enumerateUserDevFlowContent(tmpDir)).toEqual([]);
    await fs.mkdir(path.join(tmpDir, BACKUP_ROOT_NAME), { recursive: true });
    expect(await enumerateUserDevFlowContent(tmpDir)).toEqual([]);
  });

  // === the enumeration IS the table (what makes the @D8 intersection meaningful) ===

  it('reports exactly one item per userContentPaths entry when all are present', async () => {
    // The mechanical @D8 intersection below compares userContentPaths against
    // installArtifactPaths. That only means anything while the table is what
    // enumerateUserDevFlowContent actually walks — this is that link, asserted.
    const table = userContentPaths(tmpDir);
    expect(table.length).toBeGreaterThan(0);
    for (const entry of table) {
      const full = path.join(tmpDir, entry.relPath);
      if (entry.isDir) {
        await fs.mkdir(full, { recursive: true });
        await fs.writeFile(path.join(full, 'seeded'), '', 'utf-8');
      } else {
        await fs.writeFile(full, '', 'utf-8');
      }
    }

    const result = await enumerateUserDevFlowContent(tmpDir);

    expect(result).toHaveLength(table.length);
    expect(result).toEqual(table.map(e => e.label));
  });
});

// ---------------------------------------------------------------------------
// @D8 disjointness, asserted mechanically over the production lists
// ---------------------------------------------------------------------------
//
// enumerateUserDevFlowContent names what the confirm prompt says it is about to
// delete; removeDevFlowInstallArtifacts runs on the decline, cancel,
// non-interactive AND --keep-docs paths. A name on both lists is deleted no
// matter what the user answers, which makes the prompt a lie.
//
// Test 9f proves the BEHAVIOUR (every enumerated item survives an artifact pass)
// from files seeded by hand. This pair proves the SETS, derived from the two
// production functions, so an entry added to either list is covered the day it
// lands without anyone remembering to seed a fixture.

describe('@D8: userContentPaths and installArtifactPaths are disjoint', () => {
  const intersect = (a: readonly string[], b: readonly string[]): string[] =>
    a.filter(name => b.includes(name));

  const underPrefix = (names: readonly string[], prefixes: readonly string[]): string[] =>
    names.filter(name => prefixes.some(prefix => name.startsWith(prefix)));

  it('shares no relative path between the two lists', () => {
    const dir = '/tmp/devflow-d8-disjoint';
    const userPaths = userContentPaths(dir).map(e => e.relPath);
    const artifactPaths = installArtifactPaths(dir).map(e => e.relPath);

    // Non-vacuity: two empty lists intersect to [] and would pass forever.
    expect(userPaths.length).toBeGreaterThan(0);
    expect(artifactPaths.length).toBeGreaterThan(0);

    expect(intersect(userPaths, artifactPaths)).toEqual([]);
  });

  it('no user-content path falls under a prefix artifact', () => {
    // A prefix entry sweeps every direct child that starts with it, so equality
    // of the two name sets is no longer the whole invariant: a user-content name
    // beginning with a prefix would be deleted by every artifacts-only pass
    // without appearing in the intersection above.
    const dir = '/tmp/devflow-d8-disjoint';
    const userPaths = userContentPaths(dir).map(e => e.relPath);
    const prefixes = installArtifactPaths(dir).filter(e => e.isPrefix === true).map(e => e.relPath);

    // Non-vacuity: a list with no prefix entries would make this pass forever.
    expect(prefixes.length).toBeGreaterThan(0);
    expect(userPaths.length).toBeGreaterThan(0);

    expect(underPrefix(userPaths, prefixes)).toEqual([]);
  });

  it('the backup root is user content and is no install artifact', () => {
    const dir = '/tmp/devflow-d8-disjoint';
    expect(userContentPaths(dir).map(e => e.relPath)).toContain(BACKUP_ROOT_NAME);
    expect(installArtifactPaths(dir).map(e => e.relPath)).not.toContain(BACKUP_ROOT_NAME);
  });

  it('known-bad probe: both collectors report a real overlap', () => {
    // The assertions above are only evidence while these helpers can fail.
    expect(intersect(['tracker.md', 'hud.json'], ['migrations.json', 'hud.json'])).toEqual(['hud.json']);
    expect(underPrefix(['tracker.md', 'tracker.md.jira.bak'], ['tracker.md.']))
      .toEqual(['tracker.md.jira.bak']);
  });
});

// ---------------------------------------------------------------------------
// The CLAUDE.md import audit's stamp (D-AUDIT-STAMP, AC-434)
// ---------------------------------------------------------------------------
//
// ~/.devflow/.claude-md-audit is machine state the SessionStart hook and `devflow init`
// write. Uninstall removes it through installArtifactPaths, as it removes the tracker's
// runtime files: on the artifacts-only passes too, since it holds no user-authored content.

describe('installArtifactPaths: the audit stamp (AC-434)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    // A mkdtemp root, never the developer's real ~/.devflow.
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-audit-stamp-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('lists the stamp as an exact entry and its temp file as a prefix family', () => {
    const entries = installArtifactPaths(tmpDir);
    const stamp = entries.find(e => e.relPath === CLAUDE_MD_AUDIT_STAMP_FILE);
    expect(stamp, 'the stamp must be an install artifact').toBeDefined();
    expect(stamp?.isPrefix).not.toBe(true);
    const tmp = entries.find(e => e.relPath === CLAUDE_MD_AUDIT_STAMP_TMP_PREFIX);
    expect(tmp?.isPrefix).toBe(true);
    expect(CLAUDE_MD_AUDIT_STAMP_TMP_PREFIX.startsWith(CLAUDE_MD_AUDIT_STAMP_FILE)).toBe(true);
  });

  it('an artifacts-only removal takes the stamp and an orphaned temp file, and leaves a neighbouring user file', async () => {
    const stamp = path.join(tmpDir, CLAUDE_MD_AUDIT_STAMP_FILE);
    const orphan = path.join(tmpDir, `${CLAUDE_MD_AUDIT_STAMP_TMP_PREFIX}4242`);
    const neighbour = path.join(tmpDir, `${CLAUDE_MD_AUDIT_STAMP_FILE}-notes`);
    await fs.writeFile(stamp, 'V 1\nR /x\n', 'utf-8');
    await fs.writeFile(orphan, 'V 1\n', 'utf-8');
    await fs.writeFile(neighbour, 'mine\n', 'utf-8');
    await expect(fs.access(stamp)).resolves.toBeUndefined();

    await removeDevFlowInstallArtifacts(tmpDir, false);

    await expect(fs.access(stamp)).rejects.toThrow();
    await expect(fs.access(orphan)).rejects.toThrow();
    await expect(fs.readFile(neighbour, 'utf-8')).resolves.toBe('mine\n');
  });

  it('a symlinked stamp is removed as a link: its target survives', async () => {
    const target = path.join(tmpDir, 'elsewhere.txt');
    await fs.writeFile(target, 'precious\n', 'utf-8');
    await fs.symlink(target, path.join(tmpDir, CLAUDE_MD_AUDIT_STAMP_FILE));

    await removeDevFlowInstallArtifacts(tmpDir, false);

    await expect(fs.lstat(path.join(tmpDir, CLAUDE_MD_AUDIT_STAMP_FILE))).rejects.toThrow();
    await expect(fs.readFile(target, 'utf-8')).resolves.toBe('precious\n');
  });

  it('the dry-run preview names the stamp it is about to remove', async () => {
    await fs.writeFile(path.join(tmpDir, CLAUDE_MD_AUDIT_STAMP_FILE), 'V 1\n', 'utf-8');
    const resolved = (await resolveInstallArtifactPaths(tmpDir)).map(e => e.relPath);
    expect(resolved).toContain(CLAUDE_MD_AUDIT_STAMP_FILE);
  });

  it('removal with no stamp on disk is not an error', async () => {
    await expect(removeDevFlowInstallArtifacts(tmpDir, false)).resolves.not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// resolveInstallArtifactPaths — the prefix family, resolved against real disk
// ---------------------------------------------------------------------------
//
// The Setup agent stages its scrubbed file as ~/.devflow/.tracker-staged.XXXXXX
// and removes it from a trap on EXIT INT TERM. A SIGKILL outruns the trap, so a
// stage can outlive its run; an artifacts-only sweep over exact paths walks past
// it while reporting the directory swept.

describe('resolveInstallArtifactPaths (the staged-file family)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    // A mkdtemp root, never the developer's real ~/.devflow.
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-staged-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('declares the staged prefix as a prefix entry, never as a literal filename', () => {
    const entry = installArtifactPaths(tmpDir).find(e => e.relPath === TRACKER_STAGED_PREFIX);
    expect(entry, 'the staged stage must be an install artifact').toBeDefined();
    expect(entry?.isPrefix).toBe(true);
    // A literal `.tracker-staged.` is a filename mktemp never produces; resolving
    // it as one would sweep nothing while the list claimed coverage.
    expect(entry?.isDir).toBeFalsy();
  });

  it('expands the prefix into every orphaned stage on disk, and nothing else', async () => {
    await fs.writeFile(path.join(tmpDir, `${TRACKER_STAGED_PREFIX}Ab12Cd`), 'scrubbed', 'utf-8');
    await fs.writeFile(path.join(tmpDir, `${TRACKER_STAGED_PREFIX}Zz99Yy`), 'scrubbed', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'tracker.md'), 'user content', 'utf-8');

    const resolved = (await resolveInstallArtifactPaths(tmpDir)).map(e => e.relPath);

    expect(resolved).toContain(`${TRACKER_STAGED_PREFIX}Ab12Cd`);
    expect(resolved).toContain(`${TRACKER_STAGED_PREFIX}Zz99Yy`);
    // The unexpanded prefix must not survive into the path list.
    expect(resolved).not.toContain(TRACKER_STAGED_PREFIX);
    // Neighbouring user content is not swept in by the prefix.
    expect(resolved).not.toContain('tracker.md');
  });

  it('passes the exact entries through unchanged when no stage is on disk', async () => {
    const exact = installArtifactPaths(tmpDir).filter(e => e.isPrefix !== true).map(e => e.relPath);
    expect(exact.length).toBeGreaterThan(0);

    const resolved = (await resolveInstallArtifactPaths(tmpDir)).map(e => e.relPath);

    expect(resolved).toEqual(exact);
  });

  it('yields the exact entries alone when the devflow dir does not exist', async () => {
    const missing = path.join(tmpDir, 'absent');
    const exact = installArtifactPaths(missing).filter(e => e.isPrefix !== true).map(e => e.relPath);

    const resolved = (await resolveInstallArtifactPaths(missing)).map(e => e.relPath);

    expect(resolved).toEqual(exact);
  });

  it('an artifacts-only removal takes an orphaned stage and leaves user content', async () => {
    const orphan = path.join(tmpDir, `${TRACKER_STAGED_PREFIX}Kj03Lm`);
    await fs.writeFile(orphan, 'scrubbed but never placed', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'tracker.md'), '---\nprovider: jira\n---\n', 'utf-8');
    // Both must be on disk before the pass, or their state afterwards is
    // the state the temp dir started in.
    await expect(fs.access(orphan)).resolves.toBeUndefined();

    await removeDevFlowInstallArtifacts(tmpDir, false);

    await expect(fs.access(orphan)).rejects.toThrow();
    await expect(fs.readFile(path.join(tmpDir, 'tracker.md'), 'utf-8'))
      .resolves.toBe('---\nprovider: jira\n---\n');
  });

  it('removes only regular routing candidates from the preserved folder', async () => {
    const prefix = 'proxy-routing.json.candidate-2147483647-';
    const orphan = `${prefix}${'0'.repeat(16)}`;
    const link = `${prefix}${'1'.repeat(16)}`;
    const directory = `${prefix}${'2'.repeat(16)}`;
    const lookalike = `${orphan}.bak`;
    await fs.writeFile(path.join(tmpDir, orphan), '{}', { mode: 0o600 });
    await fs.writeFile(path.join(tmpDir, lookalike), 'user content');
    await fs.symlink(lookalike, path.join(tmpDir, link));
    await fs.mkdir(path.join(tmpDir, directory));

    await removeDevFlowInstallArtifacts(tmpDir, false);

    expect((await fs.readdir(tmpDir)).sort()).toEqual([link, directory, lookalike].sort());
    await expect(fs.readFile(path.join(tmpDir, lookalike), 'utf8')).resolves.toBe('user content');
  });

  it('the dry-run preview names an orphaned stage it is about to remove', async () => {
    const orphan = path.join(tmpDir, `${TRACKER_STAGED_PREFIX}Pq77Rs`);
    await fs.writeFile(orphan, 'scrubbed', 'utf-8');
    const claudeDir = path.join(tmpDir, 'claude-home');
    await fs.mkdir(claudeDir, { recursive: true });

    const extras = await enumerateDryRunExtras(claudeDir, tmpDir);

    // The preview and the removal read one resolver, so a path removed without
    // being previewed is not reachable.
    expect(extras).toContain(orphan);
  });
});

// ---------------------------------------------------------------------------
// The curation move's machine state (#529, TP-11)
// ---------------------------------------------------------------------------
//
// The move takes one lock per ledger root, a directory `.curation-move-<16 hex>.lock`
// directly in ~/.devflow. Its name exists only on disk, so the artifact list names it
// by shape, and the resolver expands the shape against the real directory. Only a real
// directory of exactly that shape goes: a link, a file or a near miss stays.

describe('the move-lock family (installArtifactPaths and resolveInstallArtifactPaths)', () => {
  let tmpDir: string;
  const lockName = (hex: string): string => `.curation-move-${hex}.lock`;
  const HEX = '0123456789abcdef';

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-movelock-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('declares the lock family as a directory prefix entry, and it is not user content', () => {
    const entry = installArtifactPaths(tmpDir).find(e => e.relPath === '.curation-move-');
    expect(entry, 'the move lock must be an install artifact').toBeDefined();
    expect(entry?.isPrefix).toBe(true);
    expect(entry?.isDir).toBe(true);
    expect(userContentPaths(tmpDir).map(e => e.relPath).filter(r => r.startsWith('.curation-move-'))).toEqual([]);
  });

  it('the lock name the store builds has the shape the artifact list matches', () => {
    const key = projectPaths().curationMoveLockKey('/some/ledger/root');
    expect(key).toMatch(/^[0-9a-f]{16}$/);
    expect(path.basename(path.join(tmpDir, lockName(key)))).toBe(lockName(key));
  });

  it('expands to each real lock directory of exactly the shape, and to nothing else', async () => {
    await fs.mkdir(path.join(tmpDir, lockName(HEX)));
    await fs.mkdir(path.join(tmpDir, lockName('fedcba9876543210')));
    await fs.writeFile(path.join(tmpDir, lockName(HEX)) + '/pid', '42', 'utf-8');
    const nearMisses = [
      lockName('0123456789abcde'),        // fifteen characters
      lockName('0123456789abcdef0'),      // seventeen characters
      lockName('AAAAAAAAAAAAAAAA'),       // upper case
      lockName('0123456789abcdeg'),       // not hex
      `.curation-move-${HEX}.lock.bak`,   // a suffix after the lock suffix
      `curation-move-${HEX}.lock`,        // no leading dot
      `..curation-move-${HEX}.lock`,
      `.curation-move-${HEX}.lockx`,
      '.curation-move.journal',
      '.curation-move-',
    ];
    for (const name of nearMisses) await fs.mkdir(path.join(tmpDir, name));

    const resolved = (await resolveInstallArtifactPaths(tmpDir)).map(e => e.relPath);

    expect(resolved).toContain(lockName(HEX));
    expect(resolved).toContain(lockName('fedcba9876543210'));
    for (const name of nearMisses) expect(resolved, name).not.toContain(name);
    expect(resolved).not.toContain('.curation-move-');
  });

  it('leaves a link and a file that are named like a lock', async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-movelock-outside-'));
    try {
      await fs.writeFile(path.join(outside, 'precious'), 'keep', 'utf-8');
      await fs.symlink(outside, path.join(tmpDir, lockName(HEX)));
      await fs.writeFile(path.join(tmpDir, lockName('fedcba9876543210')), 'a file', 'utf-8');

      const resolved = (await resolveInstallArtifactPaths(tmpDir)).map(e => e.relPath);
      expect(resolved).not.toContain(lockName(HEX));
      expect(resolved).not.toContain(lockName('fedcba9876543210'));

      await removeDevFlowInstallArtifacts(tmpDir, false);
      expect(await fs.readFile(path.join(outside, 'precious'), 'utf-8')).toBe('keep');
      await expect(fs.lstat(path.join(tmpDir, lockName(HEX)))).resolves.toBeDefined();
      await expect(fs.lstat(path.join(tmpDir, lockName('fedcba9876543210')))).resolves.toBeDefined();
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it('an artifacts-only removal takes a lock directory with its contents, and leaves user content', async () => {
    const lock = path.join(tmpDir, lockName(HEX));
    await fs.mkdir(lock);
    await fs.writeFile(path.join(lock, 'pid'), '42', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'tracker.md'), 'user content', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'curation.json'), '{}', 'utf-8');

    await removeDevFlowInstallArtifacts(tmpDir, false);

    await expect(fs.lstat(lock)).rejects.toThrow();
    expect(await fs.readFile(path.join(tmpDir, 'tracker.md'), 'utf-8')).toBe('user content');
    expect(await fs.readFile(path.join(tmpDir, 'curation.json'), 'utf-8')).toBe('{}');
  });

  it('the dry-run preview names a lock it is about to remove', async () => {
    const lock = path.join(tmpDir, lockName(HEX));
    await fs.mkdir(lock);
    const claudeDir = path.join(tmpDir, 'claude-home');
    await fs.mkdir(claudeDir, { recursive: true });

    expect(await enumerateDryRunExtras(claudeDir, tmpDir)).toContain(lock);
  });
});

// The move's journal is a regular file `.curation-move-<16 hex>.journal` beside the lock,
// written only while a set move is unfinished. A crash leaves it behind, so the artifact
// list names it by exact shape too. A link, a directory or a near miss stays.

describe('the move-journal family (installArtifactPaths and resolveInstallArtifactPaths)', () => {
  let tmpDir: string;
  const journalName = (hex: string): string => `.curation-move-${hex}.journal`;
  const HEX = '0123456789abcdef';

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-movejournal-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('declares the journal family as a file prefix entry, and it is not user content', () => {
    const entry = installArtifactPaths(tmpDir).find(e => e.relPath === '.curation-move-' && e.isDir !== true);
    expect(entry, 'the move journal must be an install artifact').toBeDefined();
    expect(entry?.isPrefix).toBe(true);
    expect(userContentPaths(tmpDir).map(e => e.relPath).filter(r => r.startsWith('.curation-move-'))).toEqual([]);
  });

  it('the journal name the store builds has the shape the artifact list matches', async () => {
    const built = projectPaths().curationMoveJournalPath(tmpDir, '/some/ledger/root');
    expect(path.dirname(built)).toBe(tmpDir);
    await fs.writeFile(built, '{}', 'utf-8');
    expect((await resolveInstallArtifactPaths(tmpDir)).map(e => e.relPath)).toContain(path.basename(built));
  });

  it('expands to each regular journal file of exactly the shape, and to nothing else', async () => {
    await fs.writeFile(path.join(tmpDir, journalName(HEX)), '{}', 'utf-8');
    await fs.writeFile(path.join(tmpDir, journalName('fedcba9876543210')), '{}', 'utf-8');
    const nearMisses = [
      journalName('0123456789abcde'),       // fifteen characters
      journalName('0123456789abcdef0'),     // seventeen characters
      journalName('AAAAAAAAAAAAAAAA'),      // upper case
      journalName('0123456789abcdeg'),      // not hex
      `.curation-move-${HEX}.journal.bak`,  // a suffix after the journal suffix
      `curation-move-${HEX}.journal`,       // no leading dot
      `..curation-move-${HEX}.journal`,
      `.curation-move-${HEX}.journalx`,
      '.curation-move.journal',             // the name a repository can plant in an old folder
      '.curation-move-',
    ];
    for (const name of nearMisses) await fs.writeFile(path.join(tmpDir, name), '{}', 'utf-8');

    const resolved = (await resolveInstallArtifactPaths(tmpDir)).map(e => e.relPath);

    expect(resolved).toContain(journalName(HEX));
    expect(resolved).toContain(journalName('fedcba9876543210'));
    for (const name of nearMisses) expect(resolved, name).not.toContain(name);
  });

  it('leaves a link and a directory that are named like a journal', async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-movejournal-outside-'));
    try {
      await fs.writeFile(path.join(outside, 'precious'), 'keep', 'utf-8');
      await fs.symlink(path.join(outside, 'precious'), path.join(tmpDir, journalName(HEX)));
      await fs.mkdir(path.join(tmpDir, journalName('fedcba9876543210')));

      const resolved = (await resolveInstallArtifactPaths(tmpDir)).map(e => e.relPath);
      expect(resolved).not.toContain(journalName(HEX));
      expect(resolved).not.toContain(journalName('fedcba9876543210'));

      await removeDevFlowInstallArtifacts(tmpDir, false);
      expect(await fs.readFile(path.join(outside, 'precious'), 'utf-8')).toBe('keep');
      await expect(fs.lstat(path.join(tmpDir, journalName(HEX)))).resolves.toBeDefined();
      await expect(fs.lstat(path.join(tmpDir, journalName('fedcba9876543210')))).resolves.toBeDefined();
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it('an artifacts-only removal takes a journal and leaves user content', async () => {
    const journal = path.join(tmpDir, journalName(HEX));
    await fs.writeFile(journal, '{"version":1,"steps":[]}', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'tracker.md'), 'user content', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'curation.json'), '{}', 'utf-8');

    await removeDevFlowInstallArtifacts(tmpDir, false);

    await expect(fs.lstat(journal)).rejects.toThrow();
    expect(await fs.readFile(path.join(tmpDir, 'tracker.md'), 'utf-8')).toBe('user content');
    expect(await fs.readFile(path.join(tmpDir, 'curation.json'), 'utf-8')).toBe('{}');
  });

  it('the dry-run preview names a journal it is about to remove', async () => {
    const journal = path.join(tmpDir, journalName(HEX));
    await fs.writeFile(journal, '{}', 'utf-8');
    const claudeDir = path.join(tmpDir, 'claude-home');
    await fs.mkdir(claudeDir, { recursive: true });

    expect(await enumerateDryRunExtras(claudeDir, tmpDir)).toContain(journal);
  });
});

// The manifest lock (`manifest.json.lock`, a directory) is machine state the toggles and the
// heal take. A holder that dies inside its critical section leaves it behind, and a break
// whose cleanup failed leaves `manifest.json.lock.stale-<pid>-<12 hex>`. The artifact list
// names both by exact shape. A link, a file or a near miss stays.

describe('the manifest-lock family (installArtifactPaths and resolveInstallArtifactPaths)', () => {
  let tmpDir: string;
  const STALE = 'manifest.json.lock.stale-4242-0123456789ab';

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-manifestlock-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('declares the lock family as a real-directory entry, and it is not user content', () => {
    const entry = installArtifactPaths(tmpDir).find(e => e.relPath === 'manifest.json.lock');
    expect(entry, 'the manifest lock must be an install artifact').toBeDefined();
    expect(entry?.isPrefix).toBe(true);
    expect(entry?.isDir).toBe(true);
    expect(entry?.realDirOnly).toBe(true);
    expect(userContentPaths(tmpDir).map(e => e.relPath).filter(r => r.startsWith('manifest.json'))).toEqual([]);
  });

  it('expands to the lock directory and to each stale directory of exactly the shape, and to nothing else', async () => {
    await fs.mkdir(path.join(tmpDir, 'manifest.json.lock'));
    await fs.mkdir(path.join(tmpDir, STALE));
    await fs.mkdir(path.join(tmpDir, 'manifest.json.lock.stale-7-fedcba987654'));
    const nearMisses = [
      'manifest.json.lock.stale-',
      'manifest.json.lock.stale-abc-0123456789ab',   // a pid that is not digits
      'manifest.json.lock.stale-42-0123456789a',     // eleven characters
      'manifest.json.lock.stale-42-0123456789abc',   // thirteen characters
      'manifest.json.lock.stale-42-0123456789AB',    // upper case
      'manifest.json.lock.stale-42-0123456789ab.bak',
      'manifest.json.lockx',
      'manifest.json.lock.bak',
      'manifest.json.locks',
      'x.manifest.json.lock',
    ];
    for (const name of nearMisses) await fs.mkdir(path.join(tmpDir, name));

    const resolved = (await resolveInstallArtifactPaths(tmpDir)).map(e => e.relPath);

    expect(resolved).toContain('manifest.json.lock');
    expect(resolved).toContain(STALE);
    expect(resolved).toContain('manifest.json.lock.stale-7-fedcba987654');
    for (const name of nearMisses) expect(resolved, name).not.toContain(name);
  });

  it('a stale directory that the lock module leaves behind has the shape the list matches', async () => {
    const { acquireManifestLock, getManifestLockPath, MANIFEST_LOCK_STALE_MS } = await import('../src/core/manifest-lock.js');
    const lockDir = getManifestLockPath(tmpDir);
    await fs.mkdir(lockDir);
    const old = new Date(Date.now() - 10 * MANIFEST_LOCK_STALE_MS);
    await fs.utimes(lockDir, old, old);
    // The break moves the dead lock aside and removes it. Fail the remove, so the moved directory stays.
    vi.spyOn(fs, 'rm').mockRejectedValue(new Error('not permitted'));
    const lock = await acquireManifestLock(tmpDir, { timeoutMs: 0 });
    expect(lock.ok).toBe(true);
    vi.restoreAllMocks();
    if (lock.ok) await lock.value.release();

    const left = (await fs.readdir(tmpDir)).filter(name => name.startsWith('manifest.json.lock.stale-'));
    expect(left).toHaveLength(1);
    expect((await resolveInstallArtifactPaths(tmpDir)).map(e => e.relPath)).toContain(left[0]);
  });

  it('leaves a link and a file that are named like the lock, and the file the link names', async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-manifestlock-outside-'));
    try {
      await fs.writeFile(path.join(outside, 'precious'), 'keep', 'utf-8');
      await fs.symlink(outside, path.join(tmpDir, 'manifest.json.lock'));
      await fs.writeFile(path.join(tmpDir, STALE), 'a file', 'utf-8');

      const resolved = (await resolveInstallArtifactPaths(tmpDir)).map(e => e.relPath);
      expect(resolved).not.toContain('manifest.json.lock');
      expect(resolved).not.toContain(STALE);

      await removeDevFlowInstallArtifacts(tmpDir, false);
      expect(await fs.readFile(path.join(outside, 'precious'), 'utf-8')).toBe('keep');
      await expect(fs.lstat(path.join(tmpDir, 'manifest.json.lock'))).resolves.toBeDefined();
      await expect(fs.lstat(path.join(tmpDir, STALE))).resolves.toBeDefined();
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it('an artifacts-only removal takes the manifest, the lock directory and a stale one, and leaves user content', async () => {
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), '{}', 'utf-8');
    await fs.mkdir(path.join(tmpDir, 'manifest.json.lock'));
    await fs.mkdir(path.join(tmpDir, STALE));
    await fs.writeFile(path.join(tmpDir, STALE, 'owner'), 'dead', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'tracker.md'), 'user content', 'utf-8');

    await removeDevFlowInstallArtifacts(tmpDir, false);

    await expect(fs.lstat(path.join(tmpDir, 'manifest.json'))).rejects.toThrow();
    await expect(fs.lstat(path.join(tmpDir, 'manifest.json.lock'))).rejects.toThrow();
    await expect(fs.lstat(path.join(tmpDir, STALE))).rejects.toThrow();
    expect(await fs.readFile(path.join(tmpDir, 'tracker.md'), 'utf-8')).toBe('user content');
  });

  it('the dry-run preview names a lock it is about to remove', async () => {
    const lock = path.join(tmpDir, 'manifest.json.lock');
    await fs.mkdir(lock);
    const claudeDir = path.join(tmpDir, 'claude-home');
    await fs.mkdir(claudeDir, { recursive: true });

    expect(await enumerateDryRunExtras(claudeDir, tmpDir)).toContain(lock);
  });
});

describe('uninstall and the curation data (#529, TP-11)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-curation-uninstall-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('deletes manifest.json whole, with both machine keys in it', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'manifest.json'),
      JSON.stringify({ version: '3.8.0', features: { curation: false, learning: false } }),
      'utf-8',
    );

    await removeDevFlowInstallArtifacts(tmpDir, false);

    await expect(fs.lstat(path.join(tmpDir, 'manifest.json'))).rejects.toThrow();
  });

  it('removes the logs folder with the skip markers in it, and no step lists the markers', async () => {
    const logs = path.join(tmpDir, 'logs');
    await fs.mkdir(logs);
    await fs.writeFile(path.join(logs, 'curation-move.0123abcd_work_repo.skip'), '', 'utf-8');
    await fs.writeFile(path.join(logs, '.hook.log'), 'x', 'utf-8');

    await removeDevFlowInstallArtifacts(tmpDir, false);

    await expect(fs.lstat(logs)).rejects.toThrow();
    expect(installArtifactPaths(tmpDir).some(e => e.relPath.includes('curation-move.') && e.relPath.endsWith('.skip'))).toBe(false);
  });

  it('keeps the global tuning file under both names through an artifacts-only removal, and names both', async () => {
    await fs.writeFile(path.join(tmpDir, 'curation.json'), '{}', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'learning.json'), '{}', 'utf-8');

    await removeDevFlowInstallArtifacts(tmpDir, false);

    await expect(fs.lstat(path.join(tmpDir, 'curation.json'))).resolves.toBeDefined();
    await expect(fs.lstat(path.join(tmpDir, 'learning.json'))).resolves.toBeDefined();
    expect(await enumerateUserDevFlowContent(tmpDir)).toEqual(expect.arrayContaining(['curation.json', 'learning.json']));
  });

  it('the confirmed project-data removal takes the old folder, the new folder and every backup folder', () => {
    const entries = [
      { name: 'learning', isDir: true },
      { name: 'curation', isDir: true },
      { name: 'learning.backup-20261017T020304Z-ab12cd', isDir: true },
      { name: 'memory', isDir: true },
      { name: 'features', isDir: true },
    ];
    const { remove, keep } = partitionProjectData(entries);
    expect(remove.map(e => e.name)).toEqual(expect.arrayContaining(['learning', 'curation', 'learning.backup-20261017T020304Z-ab12cd']));
    expect(keep.map(e => e.name)).toEqual(['features']);
  });
});

// ---------------------------------------------------------------------------
// resolveDevflowDirCleanup — pure decision function for ~/.devflow/ cleanup
//
// Mirrors the resolveSecurityRemovalDecision pattern. No I/O inside the function;
// the .action() caller performs all I/O and prompt rendering. Tests express intended
// BEHAVIOR not implementation details.
// ---------------------------------------------------------------------------

describe('resolveDevflowDirCleanup', () => {
  const HOME = '/Users/testuser';
  const VALID_DIR = `${HOME}/.devflow`;
  const SOME_CONTENT = ['skill shadows (/Users/testuser/.devflow/skills)'];

  // === interactive + user content → prompt ===

  it('returns prompt when interactive and user content is present', () => {
    expect(resolveDevflowDirCleanup({
      isTTY: true,
      userContent: SOME_CONTENT,
      devflowDir: VALID_DIR,
      homeDir: HOME,
    })).toBe('prompt');
  });

  it('returns prompt when the install backups are the only user content', () => {
    expect(resolveDevflowDirCleanup({
      isTTY: true,
      userContent: [`install backups (${VALID_DIR}/${BACKUP_ROOT_NAME})`],
      devflowDir: VALID_DIR,
      homeDir: HOME,
    })).toBe('prompt');
  });

  it('returns prompt with multiple user content items', () => {
    expect(resolveDevflowDirCleanup({
      isTTY: true,
      userContent: ['skill shadows (...)', 'rule shadows (...)', 'learning.json'],
      devflowDir: VALID_DIR,
      homeDir: HOME,
    })).toBe('prompt');
  });

  // === non-interactive → artifacts-only ===
  // Non-interactive sessions must never prompt for or perform full-dir removal.

  it('returns artifacts-only when non-interactive (isTTY=false)', () => {
    expect(resolveDevflowDirCleanup({
      isTTY: false,
      userContent: SOME_CONTENT,
      devflowDir: VALID_DIR,
      homeDir: HOME,
    })).toBe('artifacts-only');
  });

  it('returns artifacts-only when non-interactive even with no user content', () => {
    expect(resolveDevflowDirCleanup({
      isTTY: false,
      userContent: [],
      devflowDir: VALID_DIR,
      homeDir: HOME,
    })).toBe('artifacts-only');
  });

  // === no user content → artifacts-only (no reason to prompt) ===

  it('returns artifacts-only when user content is empty even if interactive', () => {
    expect(resolveDevflowDirCleanup({
      isTTY: true,
      userContent: [],
      devflowDir: VALID_DIR,
      homeDir: HOME,
    })).toBe('artifacts-only');
  });

  // === precondition guards — anomalous devflowDir → artifacts-only ===
  // These guards protect the fs.rm(devflowDir, {recursive}) call from running
  // on unexpected paths (a path outside HOME, misconfiguration, etc.).

  it('returns artifacts-only when devflowDir is outside $HOME (precondition guard)', () => {
    expect(resolveDevflowDirCleanup({
      isTTY: true,
      userContent: SOME_CONTENT,
      devflowDir: '/tmp/.devflow',
      homeDir: HOME,
    })).toBe('artifacts-only');
  });

  it('returns artifacts-only when devflowDir basename is not .devflow (precondition guard)', () => {
    expect(resolveDevflowDirCleanup({
      isTTY: true,
      userContent: SOME_CONTENT,
      devflowDir: `${HOME}/custom-dir`,
      homeDir: HOME,
    })).toBe('artifacts-only');
  });

  it('returns artifacts-only when devflowDir is the home directory itself (precondition guard)', () => {
    expect(resolveDevflowDirCleanup({
      isTTY: true,
      userContent: SOME_CONTENT,
      devflowDir: HOME,
      homeDir: HOME,
    })).toBe('artifacts-only');
  });

  it('returns artifacts-only when devflowDir is the filesystem root (precondition guard)', () => {
    expect(resolveDevflowDirCleanup({
      isTTY: true,
      userContent: SOME_CONTENT,
      devflowDir: '/',
      homeDir: HOME,
    })).toBe('artifacts-only');
  });

  // === exhaustiveness — both outcomes are reachable ===

  it('covers both return values (artifacts-only and prompt)', () => {
    const artifactsOnly = resolveDevflowDirCleanup({
      isTTY: false,
      userContent: SOME_CONTENT,
      devflowDir: VALID_DIR,
      homeDir: HOME,
    });
    const prompt = resolveDevflowDirCleanup({
      isTTY: true,
      userContent: SOME_CONTENT,
      devflowDir: VALID_DIR,
      homeDir: HOME,
    });
    expect(artifactsOnly).toBe('artifacts-only');
    expect(prompt).toBe('prompt');
  });

  // === keepDocs gate: suppresses the full ~/.devflow cleanup prompt (TEST-9d) ===
  //
  // --keep-docs must prevent the wipe prompt even when the session is interactive
  // and user-authored content is present. Callers that pass keepDocs:true must
  // fall through to removeDevFlowInstallArtifacts without prompting.

  it('(9d) returns artifacts-only when keepDocs is true even with interactive TTY and user content', () => {
    expect(resolveDevflowDirCleanup({
      isTTY: true,
      userContent: SOME_CONTENT,
      devflowDir: VALID_DIR,
      homeDir: HOME,
      keepDocs: true,
    })).toBe('artifacts-only');
  });

  it('(9d) returns artifacts-only when keepDocs is true and no user content', () => {
    expect(resolveDevflowDirCleanup({
      isTTY: true,
      userContent: [],
      devflowDir: VALID_DIR,
      homeDir: HOME,
      keepDocs: true,
    })).toBe('artifacts-only');
  });

  it('(9d) keepDocs:false does not suppress the prompt (normal behavior preserved)', () => {
    // Explicit false is same as omitting the field — prompt path still reachable.
    expect(resolveDevflowDirCleanup({
      isTTY: true,
      userContent: SOME_CONTENT,
      devflowDir: VALID_DIR,
      homeDir: HOME,
      keepDocs: false,
    })).toBe('prompt');
  });
});

// ---------------------------------------------------------------------------
// A7: resolveProjectDataCleanup — pure function for .devflow/ prompt cancel
// ---------------------------------------------------------------------------

describe('resolveProjectDataCleanup (A7)', () => {
  it('returns true for boolean true (user confirmed removal)', () => {
    expect(resolveProjectDataCleanup(true)).toBe(true);
  });

  it('returns false for boolean false (user declined)', () => {
    expect(resolveProjectDataCleanup(false)).toBe(false);
  });

  it('returns false for a symbol (cancel sentinel — treated as decline, not abort)', () => {
    // The cancel symbol is what p.confirm() returns when the user presses Ctrl-C.
    // It must be treated as decline so the remaining cleanup steps still run
    // (process.exit here would skip claudeignore, hooks, safe-delete).
    expect(resolveProjectDataCleanup(Symbol('clack-cancel'))).toBe(false);
  });

  it('returns false for any non-true value — type-safe exhaustive check', () => {
    // Any value that is not boolean `true` must return false (no surprises).
    for (const val of [false, Symbol(), Symbol('other')]) {
      expect(resolveProjectDataCleanup(val)).toBe(false);
    }
  });
});

// ─── TEST-4: removeDevFlowInstallArtifacts proxy artifact coverage ────────────
//
// Ordering invariant (executable guard below, in "revert-before-remove ordering"):
//   revertExternalAgents MUST run before removeAllDevFlow so that agent files
//   are still present when we attempt to revert their frontmatter.  If
//   removeAllDevFlow runs first, revertExternalAgents silently skips the files
//   (skippedMissing path) and leaves the user's install in an inconsistent
//   state where ~/.claude/agents/devflow/code.md still has a GPT model line.

// ---------------------------------------------------------------------------
// revert-before-remove ordering — static guard
//
// The wrong order produces NO observable filesystem difference: the agent file is
// deleted either way, and revertExternalAgents fails silently down its
// skippedMissing path. A behavioural test cannot separate the two, so the source
// order is the guard (same shape as the render.ts aliasToId guard).
// ---------------------------------------------------------------------------

describe('revert-before-remove ordering (phase runners)', () => {
  async function phaseBody(fnName: string, nextDecl: string): Promise<string> {
    const src = await fs.readFile(
      new URL('../src/cli/commands/uninstall.ts', import.meta.url),
      'utf-8',
    );
    const start = src.indexOf(`export async function ${fnName}`);
    const end = src.indexOf(nextDecl, start);
    expect(start, `${fnName} not found in source`).toBeGreaterThan(-1);
    expect(end, `declaration after ${fnName} not found`).toBeGreaterThan(start);
    return src.slice(start, end);
  }

  it('runSelectivePhaseForScope reverts agent frontmatter before removeSelectedPlugins', async () => {
    const body = await phaseBody('runSelectivePhaseForScope', 'export async function runFullPhaseForScope');
    const revertAt = body.indexOf('revertExternalAgents(');
    const removeAt = body.indexOf('removeSelectedPlugins(');
    // Non-vacuity: both calls must actually be present in the slice.
    expect(revertAt).toBeGreaterThan(-1);
    expect(removeAt).toBeGreaterThan(-1);
    expect(revertAt).toBeLessThan(removeAt);
  });

  it('runFullPhaseForScope reverts agent frontmatter before removeAllDevFlow', async () => {
    const body = await phaseBody('runFullPhaseForScope', 'export async function runCleanupPhase');
    const revertAt = body.indexOf('revertExternalAgents(');
    const removeAt = body.indexOf('removeAllDevFlow(');
    expect(revertAt).toBeGreaterThan(-1);
    expect(removeAt).toBeGreaterThan(-1);
    expect(revertAt).toBeLessThan(removeAt);
  });
});

describe('removeDevFlowInstallArtifacts — proxy artifact removal (TEST-4)', () => {
  let devflowDir: string;

  beforeEach(async () => {
    devflowDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-uninstall-'));
    await fs.mkdir(devflowDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(devflowDir, { recursive: true, force: true });
  });

  it('removes proxy.json when present', async () => {
    await fs.writeFile(path.join(devflowDir, 'proxy.json'), '{"enabled":true}', 'utf-8');
    await removeDevFlowInstallArtifacts(devflowDir, false);
    await expect(fs.access(path.join(devflowDir, 'proxy.json'))).rejects.toThrow();
  });

  it('removes proxy-routing.json when present', async () => {
    await fs.writeFile(path.join(devflowDir, 'proxy-routing.json'), '{}', 'utf-8');
    await removeDevFlowInstallArtifacts(devflowDir, false);
    await expect(fs.access(path.join(devflowDir, 'proxy-routing.json'))).rejects.toThrow();
  });

  it('removes the held-agent record in the artifact sweep', async () => {
    const hold = path.join(devflowDir, 'proxy-relay-hold.json');
    await fs.writeFile(hold, '{}', { mode: 0o600 });

    await removeDevFlowInstallArtifacts(devflowDir, false);

    await expect(fs.access(hold)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('removes proxy.pid when present (stale/dead PID — no live process)', async () => {
    // Write a PID that is guaranteed not to exist (high number, well above system max).
    // process.kill(pid, 0) throws ESRCH for non-existent PIDs → caught by inner try/catch.
    const deadPid = 99999999;
    await fs.writeFile(path.join(devflowDir, 'proxy.pid'), String(deadPid), 'utf-8');
    // Must complete without throwing even though the PID doesn't exist.
    await expect(removeDevFlowInstallArtifacts(devflowDir, false)).resolves.not.toThrow();
    await expect(fs.access(path.join(devflowDir, 'proxy.pid'))).rejects.toThrow();
  });

  it('removes .proxy-spawn.lock directory when present', async () => {
    const lockDir = path.join(devflowDir, '.proxy-spawn.lock');
    await fs.mkdir(lockDir, { recursive: true });
    await fs.writeFile(path.join(lockDir, 'pid'), '42', 'utf-8'); // file inside the dir
    await removeDevFlowInstallArtifacts(devflowDir, false);
    await expect(fs.access(lockDir)).rejects.toThrow();
  });

  it('removes logs/proxy.log when present', async () => {
    const logsDir = path.join(devflowDir, 'logs');
    await fs.mkdir(logsDir, { recursive: true });
    await fs.writeFile(path.join(logsDir, 'proxy.log'), 'log output', 'utf-8');
    await removeDevFlowInstallArtifacts(devflowDir, false);
    await expect(fs.access(path.join(logsDir, 'proxy.log'))).rejects.toThrow();
  });

  it('each missing artifact is non-fatal — all absent, function completes cleanly', async () => {
    // Empty devflowDir — none of the proxy artifacts exist.
    // Must complete without throwing.
    await expect(removeDevFlowInstallArtifacts(devflowDir, false)).resolves.not.toThrow();
  });

  it('missing proxy.json does not prevent removal of other artifacts', async () => {
    // Only proxy-routing.json is present; proxy.json is absent.
    await fs.writeFile(path.join(devflowDir, 'proxy-routing.json'), '{}', 'utf-8');
    await removeDevFlowInstallArtifacts(devflowDir, false);
    // proxy-routing.json removed despite proxy.json being absent.
    await expect(fs.access(path.join(devflowDir, 'proxy-routing.json'))).rejects.toThrow();
  });

  it('missing logs/proxy.log does not prevent removal of other artifacts', async () => {
    // Only proxy.json present; logs/ dir absent entirely.
    await fs.writeFile(path.join(devflowDir, 'proxy.json'), '{"enabled":false}', 'utf-8');
    await removeDevFlowInstallArtifacts(devflowDir, false);
    await expect(fs.access(path.join(devflowDir, 'proxy.json'))).rejects.toThrow();
  });

  it('live PID: warns but does NOT kill the process (current process remains alive)', async () => {
    // Use our own process.pid — it definitely exists.
    await fs.writeFile(path.join(devflowDir, 'proxy.pid'), String(process.pid), 'utf-8');
    // Function must complete without throwing.
    await expect(removeDevFlowInstallArtifacts(devflowDir, false)).resolves.not.toThrow();
    // Our process is still alive (if it had been killed we wouldn't reach this line).
    expect(process.pid).toBeGreaterThan(0);
    // A live process can be the relay, so its record stays for a new install.
    await expect(fs.readFile(path.join(devflowDir, 'proxy.pid'), 'utf-8')).resolves.toBe(String(process.pid));
  });

  it('removes cache/models directory when present (model-discovery cache)', async () => {
    // Model-discovery cache written by discoverExternalModels during enable / agents TUI.
    const cacheDir = path.join(devflowDir, 'cache', 'models');
    await fs.mkdir(cacheDir, { recursive: true });
    await fs.writeFile(
      path.join(cacheDir, 'external-models-v1-0.2.0.json'),
      '{"models":[]}',
      'utf-8',
    );
    await removeDevFlowInstallArtifacts(devflowDir, false);
    await expect(fs.access(cacheDir)).rejects.toThrow();
  });

  it('missing cache/models does not prevent removal of other artifacts', async () => {
    // cache/models is absent; only proxy.json is present.
    await fs.writeFile(path.join(devflowDir, 'proxy.json'), '{}', 'utf-8');
    await removeDevFlowInstallArtifacts(devflowDir, false);
    // proxy.json is removed even though cache/models was never created.
    await expect(fs.access(path.join(devflowDir, 'proxy.json'))).rejects.toThrow();
  });

  it('removes all proxy artifacts in a single pass (including model-discovery cache)', async () => {
    // Set up every proxy artifact — including the model-discovery cache added in Phase E.
    await fs.writeFile(path.join(devflowDir, 'proxy.json'), '{}', 'utf-8');
    await fs.writeFile(path.join(devflowDir, 'proxy-routing.json'), '{}', 'utf-8');
    await fs.writeFile(path.join(devflowDir, 'proxy.pid'), '99999999', 'utf-8');
    await fs.mkdir(path.join(devflowDir, '.proxy-spawn.lock'), { recursive: true });
    await fs.mkdir(path.join(devflowDir, 'logs'), { recursive: true });
    await fs.writeFile(path.join(devflowDir, 'logs', 'proxy.log'), 'log', 'utf-8');
    const cacheDir = path.join(devflowDir, 'cache', 'models');
    await fs.mkdir(cacheDir, { recursive: true });
    await fs.writeFile(path.join(cacheDir, 'external-models-v1-0.2.0.json'), '{}', 'utf-8');

    await removeDevFlowInstallArtifacts(devflowDir, false);

    const checks = await Promise.allSettled([
      fs.access(path.join(devflowDir, 'proxy.json')),
      fs.access(path.join(devflowDir, 'proxy-routing.json')),
      fs.access(path.join(devflowDir, 'proxy.pid')),
      fs.access(path.join(devflowDir, '.proxy-spawn.lock')),
      fs.access(path.join(devflowDir, 'logs', 'proxy.log')),
      fs.access(cacheDir),
    ]);
    // Every artifact must be gone.
    for (const result of checks) {
      expect(result.status).toBe('rejected');
    }
  });

  // ─── Path linkage: removal target == write target via modelCacheDir accessor ─────
  //
  // This test pins the uninstall removal path to modelCacheDir — the single
  // authoritative path accessor from src/core/cache.ts. If uninstall.ts reverts
  // to an independent hardcoded literal that diverges from modelCacheDir, this
  // test fails: the directory written via the accessor survives uninstall.
  //
  // Avoids hardcoded path residue surviving a module relocation.
  it('removal target byte-matches modelCacheDir — write-site and removal-site cannot drift', async () => {
    // Write a sentinel into the path that model-discovery callers use.
    const writePath = modelCacheDir(devflowDir);
    await fs.mkdir(writePath, { recursive: true });
    await fs.writeFile(path.join(writePath, 'sentinel.json'), '{}', 'utf-8');

    await removeDevFlowInstallArtifacts(devflowDir, false);

    // If uninstall drifts to a different path, writePath still exists → this fails.
    await expect(fs.access(writePath)).rejects.toThrow();
  });

  // ─── TEST-9c: ~/.devflow residue EQUALS allow-list of user-authored files ────────
  //
  // Asserts EQUALITY (not subset) so any install artifact that escapes the removal
  // list causes a test failure. Proved non-vacuous: adding an unknown artifact
  // ('mystery-artifact.json') to the setup BEFORE the equality assertion caused
  // the test to go RED (mystery-artifact.json appeared in the remaining set),
  // removing it restored GREEN — confirming the assertion enforces completeness.

  it('(9c) residue after artifact-only removal exactly matches user-authored allow-list', async () => {
    // ── Install artifacts (must be removed) ──────────────────────────────────
    await fs.writeFile(path.join(devflowDir, 'manifest.json'), '{}', 'utf-8');
    await fs.writeFile(path.join(devflowDir, 'migrations.json'), '{}', 'utf-8');
    await fs.writeFile(path.join(devflowDir, 'proxy.json'), '{}', 'utf-8');
    await fs.writeFile(path.join(devflowDir, 'tokenmeter.json'), '{"version":1}', { mode: 0o600 });
    await fs.mkdir(path.join(devflowDir, 'logs', 'project-slug'), { recursive: true });
    await fs.writeFile(path.join(devflowDir, 'logs', 'project-slug', '.hook-debug.log'), 'debug', 'utf-8');
    await fs.mkdir(path.join(devflowDir, 'cache', 'models'), { recursive: true });
    await fs.mkdir(path.join(devflowDir, 'costs', 'sessions'), { recursive: true });
    await fs.writeFile(path.join(devflowDir, 'costs', 'archive.jsonl'), '{}\n', 'utf-8');
    // agent-models.json is an install artifact (stale keys silently re-apply to
    // renamed/deleted agents on reinstall — AC-P1-F4), NOT user-authored content.
    await fs.writeFile(path.join(devflowDir, 'agent-models.json'), '{}', 'utf-8');
    // The tracker artifacts: the Setup agent's claim file, the per-provider
    // attempt counters (and the single one earlier releases kept), and the
    // machine provider sentinel. All install artifacts.
    await fs.writeFile(path.join(devflowDir, '.tracker.processing'), '', 'utf-8');
    await fs.writeFile(path.join(devflowDir, '.tracker.attempts'), '2', 'utf-8');
    await fs.writeFile(path.join(devflowDir, '.tracker.jira.attempts'), '2', 'utf-8');
    await fs.writeFile(path.join(devflowDir, '.tracker.enabled'), 'jira\n', 'utf-8');

    // ── User-authored files (must survive) ───────────────────────────────────
    await fs.mkdir(path.join(devflowDir, 'skills', 'my-skill'), { recursive: true });
    await fs.writeFile(path.join(devflowDir, 'skills', 'my-skill', 'SKILL.md'), '# Skill', 'utf-8');
    await fs.mkdir(path.join(devflowDir, 'rules'), { recursive: true });
    await fs.writeFile(path.join(devflowDir, 'rules', 'security.md'), '# Rule', 'utf-8');
    await fs.writeFile(path.join(devflowDir, 'preference-profile.md'), '# Profile', 'utf-8');
    await fs.writeFile(path.join(devflowDir, 'learning.json'), '{}', 'utf-8');
    await fs.writeFile(path.join(devflowDir, 'hud.json'), '{}', 'utf-8');
    // The conventions are USER CONTENT (OD-15) — they must survive an
    // artifacts-only pass, and so must a legacy tracker.md and a backup an earlier
    // release left beside it: same inferred content, same classification.
    await fs.mkdir(path.join(devflowDir, 'tracker'));
    await fs.writeFile(path.join(devflowDir, 'tracker', 'jira.md'), '---\nprovider: jira\n---\n', 'utf-8');
    await fs.writeFile(path.join(devflowDir, 'tracker.md'), '---\nprovider: jira\n---\n', 'utf-8');
    await fs.writeFile(path.join(devflowDir, 'tracker.md.jira.bak'), '---\nprovider: jira\n---\n', 'utf-8');

    await removeDevFlowInstallArtifacts(devflowDir, false);

    // ── Equality assertion: only user-authored entries may remain ─────────────
    const remaining = new Set(await fs.readdir(devflowDir));
    // Install artifacts must be gone (including agent-models.json — reclassified as artifact)
    for (const artifact of [
      'manifest.json', 'migrations.json', 'proxy.json', 'logs', 'cache', 'costs', 'agent-models.json',
      '.tracker.processing', '.tracker.attempts', '.tracker.jira.attempts', '.tracker.enabled',
    ]) {
      expect(remaining.has(artifact), `install artifact "${artifact}" should be removed but was found in ${devflowDir}`).toBe(false);
    }
    // Exact equality: nothing but user-authored state remains, and every enumerated
    // user item survives an artifact-only pass. This is the executable form of the
    // rule that removeDevFlowInstallArtifacts and enumerateUserDevFlowContent must
    // never overlap — the artifact pass also runs on decline/cancel/--keep-docs.
    // agent-models.json is intentionally ABSENT: it is an install artifact (AC-P1-F4),
    // not user-authored content, so it does not appear in enumerateUserDevFlowContent.
    expect(remaining).toEqual(new Set([
      'skills',
      'rules',
      'preference-profile.md',
      'learning.json',
      'hud.json',
      'tracker',
      'tracker.md',
      'tracker.md.jira.bak',
    ]));
  });

  // ─── TEST-9f: the two lists must be disjoint ────────────────────────────────
  //
  // enumerateUserDevFlowContent names what the confirm prompt says it is about to
  // delete. removeDevFlowInstallArtifacts runs on the decline, cancel, non-interactive
  // AND --keep-docs paths. An item on both lists is therefore deleted no matter what
  // the user answers, which makes the prompt a lie and loses user config silently.

  it('keeps the install backups, byte for byte, through an artifact-only removal', async () => {
    const backup = path.join(devflowDir, BACKUP_ROOT_NAME, '20261030T000000Z-0a1b2c3d', 'rules', 'devflow', 'mine.md');
    await fs.mkdir(path.dirname(backup), { recursive: true });
    await fs.writeFile(backup, '# a rule the user wrote\n', 'utf-8');
    await fs.writeFile(path.join(devflowDir, 'manifest.json'), '{}', 'utf-8');

    await removeDevFlowInstallArtifacts(devflowDir, false);

    expect(await fs.readFile(backup, 'utf-8')).toBe('# a rule the user wrote\n');
    expect(await enumerateUserDevFlowContent(devflowDir)).toEqual([
      `install backups (${path.join(devflowDir, BACKUP_ROOT_NAME)})`,
    ]);
  });

  it('(9f) every item enumerated as user content survives an artifact-only removal', async () => {
    await fs.mkdir(path.join(devflowDir, 'skills', 'my-skill'), { recursive: true });
    await fs.mkdir(path.join(devflowDir, 'rules'), { recursive: true });
    await fs.writeFile(path.join(devflowDir, 'rules', 'security.md'), '# Rule', 'utf-8');
    await fs.writeFile(path.join(devflowDir, 'preference-profile.md'), '', 'utf-8');
    await fs.writeFile(path.join(devflowDir, 'learning.json'), '{}', 'utf-8');
    // agent-models.json is an INSTALL ARTIFACT (AC-P1-F4), not user content — it is
    // present on disk here to prove the artifact pass removes it (does not survive),
    // and it must NOT appear in the before/after enumeration.
    await fs.writeFile(path.join(devflowDir, 'agent-models.json'), '{}', 'utf-8');
    await fs.writeFile(path.join(devflowDir, 'hud.json'), '{}', 'utf-8');
    // The conventions directory, a legacy tracker.md and a backup an earlier
    // release left beside it are USER CONTENT (OD-15); the .tracker.* files are
    // install artifacts, present here to prove the artifact pass takes them and
    // leaves the other three — the @D8 disjointness invariant at its newest
    // boundary.
    await fs.mkdir(path.join(devflowDir, 'tracker'));
    await fs.writeFile(path.join(devflowDir, 'tracker', 'linear.md'), '---\nprovider: linear\n---\n', 'utf-8');
    await fs.writeFile(path.join(devflowDir, 'tracker.md'), '---\nprovider: jira\n---\n', 'utf-8');
    await fs.writeFile(path.join(devflowDir, 'tracker.md.jira.bak'), '---\nprovider: jira\n---\n', 'utf-8');
    await fs.writeFile(path.join(devflowDir, '.tracker.processing'), '', 'utf-8');
    await fs.writeFile(path.join(devflowDir, '.tracker.attempts'), '2', 'utf-8');
    await fs.writeFile(path.join(devflowDir, '.tracker.linear.attempts'), '2', 'utf-8');
    await fs.writeFile(path.join(devflowDir, '.tracker.enabled'), 'linear\n', 'utf-8');

    const before = await enumerateUserDevFlowContent(devflowDir);
    // Non-vacuity: the enumeration found every USER-AUTHORED category on disk.
    // Count is 8: skill shadows, rule shadows, preference-profile.md, learning.json,
    // hud.json, the tracker/ conventions, tracker.md, tracker.md.jira.bak.
    // agent-models.json and the .tracker.* files are absent from the count — they
    // are artifacts, not user content.
    expect(before.length).toBe(8);

    await removeDevFlowInstallArtifacts(devflowDir, false);

    const after = await enumerateUserDevFlowContent(devflowDir);
    expect(after).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
// A4: installArtifactPaths — extracted single source of truth
// ---------------------------------------------------------------------------

describe('installArtifactPaths (A4)', () => {
  it('is a pure function — called with the same dir returns a stable list', () => {
    const dir = '/tmp/devflow-a4-test';
    const result = installArtifactPaths(dir);
    expect(result.length).toBeGreaterThan(0);
    // Second call must return an equal structure (no mutation between calls).
    const result2 = installArtifactPaths(dir);
    expect(result2).toEqual(result);
  });

  it('includes migrations.json as a non-directory artifact', () => {
    const entries = installArtifactPaths('/tmp/x');
    const entry = entries.find(e => e.relPath === 'migrations.json');
    expect(entry).toBeDefined();
    expect(entry?.isDir).toBeFalsy();
  });

  it('includes agent-models.json as a non-directory artifact', () => {
    const entries = installArtifactPaths('/tmp/x');
    const entry = entries.find(e => e.relPath === 'agent-models.json');
    expect(entry).toBeDefined();
    expect(entry?.isDir).toBeFalsy();
  });

  it('lists the provider records and notice folder for artifact-only removal', () => {
    expect(installArtifactPaths('/tmp/x')).toEqual(expect.arrayContaining([
      { relPath: OVERRIDE_FILE }, { relPath: ROUTING_OWNED_FILE }, { relPath: PROVIDER_NOTICE_CLAIM_DIR, isDir: true },
    ]));
  });

  it('includes logs as a directory artifact', () => {
    const entries = installArtifactPaths('/tmp/x');
    const entry = entries.find(e => e.relPath === 'logs');
    expect(entry).toBeDefined();
    expect(entry?.isDir).toBe(true);
  });

  it('includes the three tracker artifacts, and NOT tracker.md itself', () => {
    const entries = installArtifactPaths('/tmp/x');
    for (const relPath of ['.tracker.processing', '.tracker.attempts', '.tracker.enabled']) {
      const entry = entries.find(e => e.relPath === relPath);
      expect(entry, `${relPath} must be an install artifact`).toBeDefined();
      expect(entry?.isDir).toBeFalsy();
    }
    // tracker.md is USER CONTENT (OD-15) — an entry here would delete the user's
    // inferred conventions on every decline/cancel/--keep-docs path.
    expect(entries.find(e => e.relPath === 'tracker.md')).toBeUndefined();
  });

  it('includes costs as a directory artifact', () => {
    const entries = installArtifactPaths('/tmp/x');
    const entry = entries.find(e => e.relPath === 'costs');
    expect(entry).toBeDefined();
    expect(entry?.isDir).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// TEST-9a: removeAllDevFlow — full uninstall empties agents/devflow including
//   retired and user-dropped files.
// ---------------------------------------------------------------------------
//
// These tests call the exported function directly — no CLI spawn, so
// no ~/.claude guard is needed.

describe('removeAllDevFlow — full uninstall (TEST-9a)', () => {
  let claudeDir: string;

  beforeEach(async () => {
    claudeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-test-claude-'));
  });

  afterEach(async () => {
    await fs.rm(claudeDir, { recursive: true, force: true });
  });

  it('(9a) agents/devflow is gone after full uninstall regardless of what files are inside', async () => {
    const agentsDir = path.join(claudeDir, 'agents', 'devflow');
    await fs.mkdir(agentsDir, { recursive: true });
    // Registry agent — a real agent name from the registry
    await fs.writeFile(path.join(agentsDir, 'code.md'), '---\nmodel: sonnet\n---\n', 'utf-8');
    // Retired agent — a name no longer in any plugin
    await fs.writeFile(path.join(agentsDir, 'old-retired-agent.md'), 'retired', 'utf-8');
    // User-dropped file — arbitrary extra content in the dir
    await fs.writeFile(path.join(agentsDir, 'user-notes.md'), 'notes', 'utf-8');

    const devflowScriptsDir = path.join(claudeDir, 'scripts');
    await removeAllDevFlow(claudeDir, devflowScriptsDir, false);

    // agents/devflow must be gone (rm -rf on the whole dir)
    await expect(fs.access(agentsDir)).rejects.toThrow();
  });

  it('(9a) a user\'s own Plan agent outside agents/devflow stays byte-identical, and devflow\'s copy is gone', async () => {
    const agentsRoot = path.join(claudeDir, 'agents');
    const agentsDir = path.join(agentsRoot, 'devflow');
    await fs.mkdir(agentsDir, { recursive: true });
    await fs.writeFile(path.join(agentsDir, 'plan.md'), '---\nname: Plan\nmodel: opus\n---\n\ndevflow copy\n', 'utf-8');
    const mine = path.join(agentsRoot, 'Plan.md');
    const mineBytes = '---\nname: Plan\ndescription: my own planner\nmodel: sonnet\n---\n\nMy own planner.\n';
    await fs.writeFile(mine, mineBytes, 'utf-8');

    await removeAllDevFlow(claudeDir, path.join(claudeDir, 'scripts'), false);

    await expect(fs.access(path.join(agentsDir, 'plan.md'))).rejects.toThrow();
    expect(await fs.readFile(mine, 'utf-8')).toBe(mineBytes);
  });

  it('(9a) commands/devflow is gone after full uninstall', async () => {
    const commandsDir = path.join(claudeDir, 'commands', 'devflow');
    await fs.mkdir(commandsDir, { recursive: true });
    await fs.writeFile(path.join(commandsDir, 'implement.md'), '# implement', 'utf-8');
    await fs.writeFile(path.join(commandsDir, 'old-legacy-cmd.md'), 'old', 'utf-8');

    await removeAllDevFlow(claudeDir, path.join(claudeDir, 'scripts'), false);

    await expect(fs.access(commandsDir)).rejects.toThrow();
  });

  it('(9a) completes without throwing even when all directories are absent', async () => {
    // All target directories (commands, agents, rules, scripts) are absent — must be a no-op
    await expect(
      removeAllDevFlow(claudeDir, path.join(claudeDir, 'nonexistent-scripts'), false),
    ).resolves.not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// TEST-9b: removeSelectedPlugins — selective uninstall leaves no unclaimed files.
// Registry-diff sweep removes orphaned agents/commands not in any plugin.
// ---------------------------------------------------------------------------

describe('removeSelectedPlugins — selective uninstall sweep (TEST-9b)', () => {
  let claudeDir: string;

  beforeEach(async () => {
    claudeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-test-selective-'));
  });

  afterEach(async () => {
    await fs.rm(claudeDir, { recursive: true, force: true });
  });

  it('(9b) sweeps orphaned (retired) agents that are not in any plugin registry', async () => {
    const agentsDir = path.join(claudeDir, 'agents', 'devflow');
    await fs.mkdir(agentsDir, { recursive: true });

    // A real registry agent — must survive (it belongs to some plugin still installed)
    const realAgent = getAllAgentNames()[0];
    expect(realAgent).toBeDefined(); // non-vacuous: registry is non-empty
    await fs.writeFile(path.join(agentsDir, `${realAgent}.md`), 'real agent', 'utf-8');

    // An orphaned agent name that is NOT in any plugin — must be swept
    const orphanName = '__orphaned_test_agent_not_in_any_plugin__';
    await fs.writeFile(path.join(agentsDir, `${orphanName}.md`), 'orphaned', 'utf-8');

    // Run selective uninstall with any plugin (the sweep covers ALL plugins' names)
    const anyPlugin = DEVFLOW_PLUGINS[0];
    await removeSelectedPlugins(claudeDir, [anyPlugin], false);

    // Orphaned agent must be swept away
    await expect(
      fs.access(path.join(agentsDir, `${orphanName}.md`)),
    ).rejects.toThrow();

    // Real registry agent must survive (it's in the knownNames set)
    await expect(
      fs.access(path.join(agentsDir, `${realAgent}.md`)),
    ).resolves.not.toThrow();
  });

  it('(9b) removing the plan plugin takes devflow\'s Plan agent and leaves a user\'s own Plan byte-identical', async () => {
    const agentsRoot = path.join(claudeDir, 'agents');
    const agentsDir = path.join(agentsRoot, 'devflow');
    await fs.mkdir(agentsDir, { recursive: true });
    await fs.writeFile(path.join(agentsDir, 'plan.md'), '---\nname: Plan\nmodel: opus\n---\n\ndevflow copy\n', 'utf-8');
    const mine = path.join(agentsRoot, 'Plan.md');
    const mineBytes = '---\nname: Plan\ndescription: my own planner\nmodel: sonnet\n---\n\nMy own planner.\n';
    await fs.writeFile(mine, mineBytes, 'utf-8');

    const planPlugin = DEVFLOW_PLUGINS.find(p => p.name === 'devflow-plan');
    expect(planPlugin?.agents, 'the plan plugin owns the plan agent').toContain('plan');
    await removeSelectedPlugins(claudeDir, [planPlugin as PluginDefinition], false);

    await expect(fs.access(path.join(agentsDir, 'plan.md'))).rejects.toThrow();
    expect(await fs.readFile(mine, 'utf-8')).toBe(mineBytes);
  });

  it('(9b) commands: orphaned command files are swept; registry commands survive', async () => {
    const commandsDir = path.join(claudeDir, 'commands', 'devflow');
    await fs.mkdir(commandsDir, { recursive: true });

    // A known (non-orphaned) command: 'implement' is in getAllCommandNames()
    await fs.writeFile(path.join(commandsDir, 'implement.md'), '# implement', 'utf-8');

    // An orphaned command not in any plugin
    const orphanCmd = '__orphaned_command_not_in_registry__';
    await fs.writeFile(path.join(commandsDir, `${orphanCmd}.md`), 'orphaned', 'utf-8');

    const anyPlugin = DEVFLOW_PLUGINS[0];
    await removeSelectedPlugins(claudeDir, [anyPlugin], false);

    // Orphaned command swept
    await expect(
      fs.access(path.join(commandsDir, `${orphanCmd}.md`)),
    ).rejects.toThrow();

    // 'implement' survives (it's in the registry even if not removed by this plugin selection)
    await expect(
      fs.access(path.join(commandsDir, 'implement.md')),
    ).resolves.not.toThrow();
  });

  it('(TP-17) a selective uninstall of another plugin sweeps the stale dynamic command files as orphans', async () => {
    const commandsDir = path.join(claudeDir, 'commands', 'devflow');
    await fs.mkdir(commandsDir, { recursive: true });
    const stale = ['dynamic-build', 'dynamic-plan', 'dynamic-profile', 'dynamic-tickets'];
    for (const name of stale) await fs.writeFile(path.join(commandsDir, `${name}.md`), `# stale ${name}\n`, 'utf-8');
    await fs.writeFile(path.join(commandsDir, 'implement.md'), '# implement', 'utf-8');

    const other = DEVFLOW_PLUGINS.find(candidate => candidate.name === 'devflow-bug-analysis') as PluginDefinition;
    expect(other, 'the registry holds the other plugin').toBeDefined();
    await removeSelectedPlugins(claudeDir, [other], false);

    for (const name of stale) {
      await expect(fs.access(path.join(commandsDir, `${name}.md`)), `${name} is swept`).rejects.toThrow();
    }
    await expect(fs.access(path.join(commandsDir, 'implement.md'))).resolves.not.toThrow();
  });

  it('(9b-A6) sweepDevflowNamespaces removes orphaned devflow:* skill dirs, spares registry skills', async () => {
    // A6: skills were missing from the selective sweep before this fix.
    const skillsDir = path.join(claudeDir, 'skills');
    // Construct the orphan dir name programmatically so the skill-references scanner
    // does not flag the literal string as a prefixed skill reference (mirrors
    // the pattern used in installer-new.test.ts for ORPHAN_DIR_NAME).
    const ORPHAN_SKILL_DIR = ['devflow', 'zzz-orphan-skill-not-in-registry'].join(':');
    const orphanSkillDir = path.join(skillsDir, ORPHAN_SKILL_DIR);
    await fs.mkdir(orphanSkillDir, { recursive: true });
    await fs.writeFile(path.join(orphanSkillDir, 'SKILL.md'), '# orphan', 'utf-8');

    await sweepDevflowNamespaces(claudeDir, false);

    // Orphan must be swept
    await expect(fs.access(orphanSkillDir)).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// TEST-9e: isDevFlowInstalled — detects via any owned namespace (not just commands)
// ---------------------------------------------------------------------------
//
// Commandless plugin installs (agents + skills, no commands) must still be
// detected. Checks all three namespaces: commands/devflow/, agents/devflow/,
// and any devflow:* skill directory.

describe('isDevFlowInstalled — multi-namespace detection (TEST-9e)', () => {
  let claudeDir: string;

  beforeEach(async () => {
    claudeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-test-detect-'));
  });

  afterEach(async () => {
    await fs.rm(claudeDir, { recursive: true, force: true });
  });

  it('(9e) returns true when agents/devflow exists but commands/devflow is absent', async () => {
    await fs.mkdir(path.join(claudeDir, 'agents', 'devflow'), { recursive: true });
    await fs.writeFile(
      path.join(claudeDir, 'agents', 'devflow', 'code.md'),
      '---\nmodel: sonnet\n---',
      'utf-8',
    );
    // commands/devflow intentionally absent

    const result = await isDevFlowInstalled(claudeDir);
    expect(result).toBe(true);
  });

  it('(9e) returns true when a devflow: skill dir exists but commands/devflow is absent', async () => {
    await fs.mkdir(path.join(claudeDir, 'skills', 'devflow:software-design'), { recursive: true });
    // commands/devflow and agents/devflow intentionally absent

    const result = await isDevFlowInstalled(claudeDir);
    expect(result).toBe(true);
  });

  it('(9e) returns true when commands/devflow exists (existing behavior preserved)', async () => {
    await fs.mkdir(path.join(claudeDir, 'commands', 'devflow'), { recursive: true });

    const result = await isDevFlowInstalled(claudeDir);
    expect(result).toBe(true);
  });

  it('(9e) returns false when none of the owned namespaces are present', async () => {
    // Empty claudeDir — no Devflow artifacts
    const result = await isDevFlowInstalled(claudeDir);
    expect(result).toBe(false);
  });

  it('(9e) returns false when skills dir has only non-devflow entries', async () => {
    // A skill dir without the devflow: prefix must not trigger detection
    await fs.mkdir(path.join(claudeDir, 'skills', 'other-plugin:some-skill'), { recursive: true });

    const result = await isDevFlowInstalled(claudeDir);
    expect(result).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// A8: phase runner extraction — runDryRunPhase, runSelectivePhaseForScope,
//   runFullPhaseForScope, runCleanupPhase
//
// TDD: these tests were written RED (import undefined = not-a-function) before
// the functions were exported.  Each covers a concrete behavioral invariant of
// the phase it represents.
// ---------------------------------------------------------------------------

describe('runDryRunPhase (A8)', () => {
  it('is an exported async function', () => {
    expect(typeof runDryRunPhase).toBe('function');
  });

  it('(A8) selective dry-run: completes without throwing for a real plugin', async () => {
    const reviewPlugin = DEVFLOW_PLUGINS.find(p => p.name === 'devflow-code-review')!;
    expect(reviewPlugin).toBeDefined();
    await expect(runDryRunPhase({
      scopesToUninstall: ['user'],
      isSelectiveUninstall: true,
      selectedPlugins: [reviewPlugin],
      installedPlugins: DEVFLOW_PLUGINS,
    })).resolves.not.toThrow();
  });

  it('(A8) full dry-run: completes without throwing with empty scopes', async () => {
    // Empty scope list — the inner for-loop is a no-op; should not crash.
    await expect(runDryRunPhase({
      scopesToUninstall: [],
      isSelectiveUninstall: false,
      selectedPlugins: [],
      installedPlugins: DEVFLOW_PLUGINS,
    })).resolves.not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// A5 regression: enumerateDryRunExtras — production dry-run enumeration path
//
// The A4 tests pinned the pure helpers (installArtifactPaths, etc.)
// but not the production enumeration path. This suite exercises
// enumerateDryRunExtras — the function that runDryRunPhase calls — with a
// seeded fake install to verify truthfulness.
//
// RED evidence (pre-fix): the old inline code used a hand-written string for
// install artifacts (missing agent-models.json) and only listed the devflow-namespace
// prefixed skill dirs (missing bare legacy dirs like codebase-navigation).
// GREEN: enumerateDryRunExtras derives from installArtifactPaths and enumerates
// both prefixed and bare skill candidates, so both appear in the output.
// ---------------------------------------------------------------------------

describe('enumerateDryRunExtras (A5 regression)', () => {
  let claudeDir: string;
  let devflowDir: string;

  beforeEach(async () => {
    claudeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-a5-claude-'));
    devflowDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-a5-devflow-'));
  });

  afterEach(async () => {
    await fs.rm(claudeDir, { recursive: true, force: true });
    await fs.rm(devflowDir, { recursive: true, force: true });
  });

  it('(A5) names agent-models.json in the enumerated paths when seeded, omits it when absent', async () => {
    // F7: step 4 must apply the same existence filter as steps 1-3 (fs.access guard).
    // de-vacuize A5: assert BOTH present-when-seeded AND absent-when-not-seeded.

    // Case 1: seeded — must appear
    await fs.writeFile(path.join(devflowDir, 'agent-models.json'), '{}', 'utf-8');
    const withSeed = await enumerateDryRunExtras(claudeDir, devflowDir);
    expect(
      withSeed.some(e => e.includes('agent-models.json')),
      'agent-models.json must appear when the file exists',
    ).toBe(true);

    // Case 2: absent — must NOT appear (discriminating assertion: prior bug listed
    // all installArtifactPaths unconditionally, so the absent file still appeared).
    await fs.rm(path.join(devflowDir, 'agent-models.json'));
    const withoutSeed = await enumerateDryRunExtras(claudeDir, devflowDir);
    expect(
      withoutSeed.some(e => e.includes('agent-models.json')),
      'agent-models.json must NOT appear when the file is absent (existence filter)',
    ).toBe(false);
  });

  it('lists the saved Codex usage tool path in the dry-run removal plan', async () => {
    const state = path.join(devflowDir, 'tokenmeter.json');
    await fs.writeFile(state, '{"version":1}', { mode: 0o600 });

    expect(await enumerateDryRunExtras(claudeDir, devflowDir)).toContain(state);
  });

  it('previews and removes report copies without removing user content', async () => {
    const copiesDir = path.join(devflowDir, 'report-copies');
    const sessionDir = path.join(copiesDir, 'session-1');
    const trackerDir = path.join(devflowDir, 'tracker');
    const conventions = path.join(trackerDir, 'github.md');
    await fs.mkdir(sessionDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(sessionDir, 'agent-1.md'), '# Report\n', { mode: 0o600 });
    await fs.mkdir(trackerDir);
    await fs.writeFile(conventions, '# My conventions\n');

    const preview = await enumerateDryRunExtras(claudeDir, devflowDir);
    await removeDevFlowInstallArtifacts(devflowDir, false);

    expect(preview).toContain(copiesDir);
    expect(preview).not.toContain(trackerDir);
    await expect(fs.lstat(copiesDir)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.readFile(conventions, 'utf8')).resolves.toBe('# My conventions\n');
  });

  it('(A5) names a bare legacy skill dir that devflow made and exists on disk', async () => {
    // Seed a bare legacy skill dir that a release installed — removeAllDevFlow removes it too.
    // 'python' is a LEGACY_SKILL_NAME (bare, pre-v2 era) with a released SKILL.md.
    const skillsDir = path.join(claudeDir, 'skills');
    await plantReleasedPython(skillsDir);

    const entries = await enumerateDryRunExtras(claudeDir, devflowDir);

    // The bare legacy skill path must appear — the old code only listed devflow-namespace prefixed dirs.
    const hasBareSkill = entries.some(e => e === path.join(skillsDir, 'python'));
    expect(hasBareSkill, 'bare legacy skill dir python must be listed in dry-run extras').toBe(true);
  });

  // -------------------------------------------------------------------------
  // enumerateDryRunExtras bare-skill safety
  //
  // Before fix: the bare pass iterated getAllSkillNames() ∪ LEGACY_SKILL_NAMES,
  // so bare security/ (a foreign dir colliding with a live-registry name) was
  // included in the preview list — implying it would be deleted.
  //
  // After fix: bare pass iterates LEGACY_SKILL_NAMES only.
  //   - bare python/ (devflow made it) IS listed (it is in LEGACY_SKILL_NAMES)
  //   - bare security/ is NOT listed (it is NOT in LEGACY_SKILL_NAMES)
  //
  // Discriminating: the "does NOT contain bare security" assertion fails RED
  // before the fix and passes GREEN after.
  // -------------------------------------------------------------------------
  it('dry-run list CONTAINS bare python but NOT bare security', async () => {
    const skillsDir = path.join(claudeDir, 'skills');

    // Seed both dirs so the existence guard (fs.access) includes them when present.
    await fs.mkdir(path.join(skillsDir, 'security'), { recursive: true });
    await plantReleasedPython(skillsDir);

    const entries = await enumerateDryRunExtras(claudeDir, devflowDir);

    // python IS in LEGACY_SKILL_NAMES and devflow made it — must appear in the preview.
    const bareLegacyPath = path.join(skillsDir, 'python');
    expect(
      entries.some(e => e === bareLegacyPath),
      `bare python path (${bareLegacyPath}) must appear in enumerateDryRunExtras`,
    ).toBe(true);

    // security is NOT in LEGACY_SKILL_NAMES — its bare path must NOT appear in the preview.
    const bareForeignPath = path.join(skillsDir, 'security');
    expect(
      entries.some(e => e === bareForeignPath),
      `bare security path (${bareForeignPath}) must NOT appear in enumerateDryRunExtras (foreign dir)`,
    ).toBe(false);
  });
});

describe('runSelectivePhaseForScope (A8)', () => {
  let claudeDir: string;
  let devflowDir: string;

  beforeEach(async () => {
    claudeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-a8-selective-'));
    devflowDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-a8-devflow-'));
  });

  afterEach(async () => {
    await fs.rm(claudeDir, { recursive: true, force: true });
    await fs.rm(devflowDir, { recursive: true, force: true });
  });

  it('is an exported async function', () => {
    expect(typeof runSelectivePhaseForScope).toBe('function');
  });

  it('(A8) removes agent files for the selected plugin', async () => {
    // devflow-bug-analysis owns the 'debug' agent — unique to that plugin
    const bugPlugin = DEVFLOW_PLUGINS.find(p => p.name === 'devflow-bug-analysis')!;
    expect(bugPlugin).toBeDefined();
    const agentName = 'debug'; // unique to devflow-bug-analysis
    expect(bugPlugin.agents).toContain(agentName);

    const agentsDir = path.join(claudeDir, 'agents', 'devflow');
    await fs.mkdir(agentsDir, { recursive: true });
    await fs.writeFile(path.join(agentsDir, `${agentName}.md`), '# debug', 'utf-8');

    await runSelectivePhaseForScope({
      claudeDir,
      devflowDir,
      selectedPlugins: [bugPlugin],
      verbose: false,
    });

    // debug.md must be removed (it is unique to devflow-bug-analysis)
    await expect(fs.access(path.join(agentsDir, `${agentName}.md`))).rejects.toThrow();
  });

  it.each(['cold', 'missing'])('selective uninstall restores a retained agent and keeps its bare pair with a %s catalog', async mode => {
    const plugin = DEVFLOW_PLUGINS.find(p => p.name === 'devflow-bug-analysis');
    expect(plugin?.agents).toContain('debug');
    if (plugin === undefined) return;
    const agent = path.join(claudeDir, 'agents', 'devflow', 'code.md');
    const removed = path.join(path.dirname(agent), 'debug.md');
    const mapping = path.join(devflowDir, 'agent-models.json');
    const saved = '{"version":1,"agents":{"code":{"model":"grok","provider":"cursor"}}}\n';
    await fs.mkdir(path.dirname(agent), { recursive: true });
    await fs.writeFile(agent, '---\nname: Code\nmodel: grok\nprovider: cursor\n---\n');
    await fs.writeFile(removed, '# Debug');
    await fs.writeFile(mapping, saved);
    if (mode === 'missing') await writeCache(modelCacheDir(devflowDir), `external-models-v2-${PINNED_RELAY_VERSION}`,
      JSON.stringify(modelPayload([modelRow('cursor', 'composer')])), 60_000);

    await runSelectivePhaseForScope({ claudeDir, devflowDir, selectedPlugins: [plugin], verbose: false });

    await expect(fs.access(removed)).rejects.toMatchObject({ code: 'ENOENT' });
    const content = await fs.readFile(agent, 'utf8');
    expect(content).toMatch(/^model: sonnet$/m);
    expect(content).not.toMatch(/^provider:/m);
    expect(await fs.readFile(mapping, 'utf8')).toBe(saved);
  });

  it('(A8) tolerates absent agents dir — no throw (non-fatal)', async () => {
    const anyPlugin = DEVFLOW_PLUGINS[0];
    // claudeDir has no agents/devflow — runSelectivePhaseForScope must not throw
    await expect(runSelectivePhaseForScope({
      claudeDir,
      devflowDir,
      selectedPlugins: [anyPlugin],
      verbose: false,
    })).resolves.not.toThrow();
  });

  describe('the manifest stops listing what was uninstalled (D-UNINSTALL-DROPS-PLUGIN)', () => {
    const byName = (name: string) => DEVFLOW_PLUGINS.find(p => p.name === name)!;
    const manifestPath = (): string => path.join(devflowDir, 'manifest.json');
    const seedBody = (plugins: string[]): string => JSON.stringify({
      version: '3.2.0',
      plugins,
      scope: 'user',
      knownPlugins: ['devflow-core-skills', 'devflow-explore', 'devflow-plan'],
      futureKey: 'kept',
      features: { ambient: false, memory: false },
      installedAt: 'then',
      updatedAt: 'then',
    });
    const readPlugins = async (): Promise<unknown> =>
      (JSON.parse(await fs.readFile(manifestPath(), 'utf-8')) as { plugins: unknown }).plugins;

    it('removes the selected plugin from manifest.plugins and keeps the rest of the manifest', async () => {
      await fs.writeFile(manifestPath(), seedBody(['devflow-core-skills', 'devflow-explore', 'devflow-plan']), 'utf-8');

      await runSelectivePhaseForScope({ claudeDir, devflowDir, selectedPlugins: [byName('devflow-explore')], verbose: false });

      const after = JSON.parse(await fs.readFile(manifestPath(), 'utf-8')) as Record<string, unknown>;
      expect(after.plugins).toEqual(['devflow-core-skills', 'devflow-plan']);
      expect(after.knownPlugins, 'the registry snapshot is not the selection').toEqual(['devflow-core-skills', 'devflow-explore', 'devflow-plan']);
      expect(after.futureKey).toBe('kept');
      expect(after.features).toEqual({ ambient: false, memory: false });
    });

    it('removes every selected plugin', async () => {
      await fs.writeFile(manifestPath(), seedBody(['devflow-core-skills', 'devflow-explore', 'devflow-plan']), 'utf-8');

      await runSelectivePhaseForScope({
        claudeDir, devflowDir, selectedPlugins: [byName('devflow-explore'), byName('devflow-plan')], verbose: false,
      });

      expect(await readPlugins()).toEqual(['devflow-core-skills']);
    });

    it('leaves the manifest byte-identical when the plugin was not listed', async () => {
      const body = seedBody(['devflow-core-skills', 'devflow-plan']);
      await fs.writeFile(manifestPath(), body, 'utf-8');

      await runSelectivePhaseForScope({ claudeDir, devflowDir, selectedPlugins: [byName('devflow-explore')], verbose: false });

      expect(await fs.readFile(manifestPath(), 'utf-8')).toBe(body);
    });

    it('creates no manifest where there was none', async () => {
      await runSelectivePhaseForScope({ claudeDir, devflowDir, selectedPlugins: [byName('devflow-explore')], verbose: false });

      await expect(fs.access(manifestPath())).rejects.toThrow();
    });

    it('a later selective uninstall retains from the updated list, not the removed plugin', async () => {
      await fs.writeFile(manifestPath(), seedBody(['devflow-core-skills', 'devflow-explore', 'devflow-plan']), 'utf-8');

      await runSelectivePhaseForScope({ claudeDir, devflowDir, selectedPlugins: [byName('devflow-explore')], verbose: false });

      expect((await resolveInstalledPlugins(devflowDir)).map(plugin => plugin.name)).toEqual(['devflow-core-skills', 'devflow-plan']);
    });
  });
});

// ---------------------------------------------------------------------------
// AC-26 — the preview and the outcome are computed from ONE resolution.
//
// `uninstall --plugin --dry-run` prints a plan; `uninstall --plugin` removes
// files. Both go through resolveInstalledPlugins(devflowDir) → the manifest, and
// the CLI hands each phase the result of that one call (D-RETAIN-FROM-MANIFEST).
// Nothing executed proved they AGREE — and a preview that disagrees with the
// outcome is worse than no preview, because it is the thing a user consented to.
//
// So: one seeded manifest, one seeded install, both paths run against it, and the
// plan's own list compared against what the removal actually left on disk.
// ---------------------------------------------------------------------------

describe('AC-26: dry-run and real selective uninstall agree on the retained set', () => {
  const byName = (name: string) => DEVFLOW_PLUGINS.find(p => p.name === name)!;

  /** What the manifest RECORDS as installed — deliberately a subset of the registry. */
  const INSTALLED_NAMES = ['devflow-core-skills', 'devflow-plan', 'devflow-explore'];
  /** What `--plugin` selects for removal. */
  const SELECTED_NAMES = ['devflow-plan'];

  let claudeDir: string;
  let devflowDir: string;

  const seedManifest = async (dir: string, plugins: string[]): Promise<void> => {
    await fs.writeFile(
      path.join(dir, 'manifest.json'),
      JSON.stringify({
        version: '2.0.0',
        plugins,
        scope: 'user',
        knownPlugins: plugins,
        features: {
          ambient: false, memory: false, hud: false, knowledge: false, learning: false,
          rules: false, flags: {}, security: 'user', proxy: false,
          compliance: { enabled: false, frameworks: [] },
          tracker: { provider: 'github' },
        },
        installedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }),
      'utf-8',
    );
  };

  /** Seed a skill directory per installed skill, the way the installer lays them out. */
  const seedSkills = async (names: Iterable<string>): Promise<void> => {
    for (const name of names) {
      const dir = path.join(claudeDir, 'skills', `devflow:${name}`);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'SKILL.md'), `# ${name}\n`, 'utf-8');
    }
  };

  const installedSkillNames = async (): Promise<string[]> => {
    const entries = await fs.readdir(path.join(claudeDir, 'skills'), { withFileTypes: true });
    return entries
      .filter(e => e.isDirectory() && e.name.startsWith('devflow:'))
      .map(e => e.name.slice('devflow:'.length))
      .sort();
  };

  beforeEach(async () => {
    claudeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-ac26-claude-'));
    devflowDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-ac26-devflow-'));
    await seedManifest(devflowDir, INSTALLED_NAMES);
    await seedSkills(skillsOf(INSTALLED_NAMES.map(byName)));
  });

  afterEach(async () => {
    await fs.rm(claudeDir, { recursive: true, force: true });
    await fs.rm(devflowDir, { recursive: true, force: true });
  });

  it('the plan the dry run prints is the removal the real path performs', async () => {
    const selected = SELECTED_NAMES.map(byName);
    const seeded = await installedSkillNames();

    // THE PREVIEW. Resolved the way the dry-run branch resolves it: from the
    // manifest in the scope's devflowDir, with no knowledge of what follows.
    const previewInstalled = await resolveInstalledPlugins(devflowDir);
    const planned = computeAssetsToRemove(selected, previewInstalled);
    expect(
      formatDryRunPlan(planned),
      'a plan of "Nothing to remove." over a seeded install would make every comparison below ' +
      'vacuously true',
    ).not.toBe('Nothing to remove.');

    // THE OUTCOME. A SECOND, independent resolution — exactly as the real branch
    // makes it, per scope, after the dry-run branch has returned. If the two ever
    // stop reading the same source this is where they part.
    await runSelectivePhaseForScope({
      claudeDir,
      devflowDir,
      selectedPlugins: selected,
      verbose: false,
      installedPlugins: await resolveInstalledPlugins(devflowDir),
    });

    const remaining = await installedSkillNames();
    const removed = seeded.filter(name => !remaining.includes(name));

    expect(
      removed,
      'what the removal took must be exactly what the plan named — a preview the outcome does ' +
      'not honour is the thing the user consented to, and it was wrong',
    ).toEqual([...new Set(planned.skills)].sort());
    expect(
      remaining,
      'and the retained set is the complement, so the comparison cannot pass by removing nothing',
    ).toEqual(seeded.filter(name => !planned.skills.includes(name)));
  });

  it('known-bad probe: the manifest is what decides, not the registry', async () => {
    const selected = SELECTED_NAMES.map(byName);

    const fromManifest = computeAssetsToRemove(selected, await resolveInstalledPlugins(devflowDir));
    const fromRegistry = computeAssetsToRemove(selected, DEVFLOW_PLUGINS);

    expect(
      fromManifest.skills,
      'the two lists must differ, or this manifest cannot show the preview reading it — ' +
      '`patterns` is owned by devflow-plan and also declared by devflow-implement, which this ' +
      'manifest does not record as installed',
    ).not.toEqual(fromRegistry.skills);
    expect(fromManifest.skills).toContain('patterns');
    expect(fromRegistry.skills).not.toContain('patterns');
  });
});

describe('full uninstall with a routing check', () => {
  const retry = 'A routing check is still running; run devflow uninstall again after it ends.';
  const recovery = 'The routing check state is unknown. Make sure no routing check process remains. Then delete ~/.devflow/.proxy-doctor.json. Run the command again.';
  const writerFiles = ['agent-models.json', 'proxy-routing.json', `proxy-routing.json.candidate-${process.pid}-${'0'.repeat(16)}`,
    PROVIDER_STATE_FILE, 'proxy-relay-hold.json', OVERRIDE_FILE, ROUTING_OWNED_FILE];
  const writerArtifacts = [...writerFiles, PROVIDER_NOTICE_CLAIM_DIR, DOCTOR_MARKER_NAME];
  const claimPath = (dir: string) => path.join(dir, PROVIDER_NOTICE_CLAIM_DIR, 'abc-0123456789abcdef');
  let home: string;
  let devflowDir: string;
  let claudeDir: string;
  let agent: string;

  beforeEach(async () => {
    home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), TEMP_HOME_PREFIX)));
    assertTempHome(home);
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    devflowDir = path.join(home, '.devflow');
    claudeDir = path.join(home, '.claude');
    agent = path.join(claudeDir, 'agents', 'devflow', 'code.md');
    await Promise.all([fs.mkdir(devflowDir), fs.mkdir(path.dirname(agent), { recursive: true })]);
    await Promise.all([
      ...writerFiles.map(name => fs.writeFile(path.join(devflowDir, name), '{}', { mode: 0o600 })),
      fs.mkdir(claimPath(devflowDir), { recursive: true, mode: 0o700 }),
      fs.writeFile(path.join(devflowDir, 'hud.json'), '{}'),
      fs.writeFile(path.join(devflowDir, 'tokenmeter.json'), '{}'),
      fs.writeFile(agent, '# Test agent\n'),
      writeProxyState(devflowDir, buildProxyState({ enabled: true, port: 4242, binPath: null, configPath: null, devflowVersion: 'test', nodePath: null, cliPath: null })),
    ]);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await fs.rm(home, { recursive: true, force: true });
  });

  const run = (isTTY: boolean, confirm?: ConfirmPrompt) => runFullPhaseForScope({
    scope: 'user', claudeDir, devflowDir, devflowScriptsDir: path.join(devflowDir, 'scripts'),
    verbose: false, keepDocs: false, isTTY, confirm,
  });

  const liveMarker = () => fs.writeFile(path.join(devflowDir, DOCTOR_MARKER_NAME), JSON.stringify({
    v: 1, token: 'a'.repeat(32), phase: 'running', ownerPid: process.pid, childPid: process.pid, at: Date.now(),
  }), { mode: 0o600 });

  it.each([false, true])('defers writer artifacts if the doctor is live (interactive: %s)', async isTTY => {
    const warn = vi.spyOn(clack.log, 'warn');
    const confirm = vi.fn(async () => true);
    await liveMarker();
    await run(isTTY, confirm);
    await Promise.all([...writerArtifacts.map(name => fs.access(path.join(devflowDir, name))), fs.access(agent)]);
    await expect(fs.access(claimPath(devflowDir))).resolves.toBeUndefined();
    await expect(fs.access(path.join(devflowDir, 'tokenmeter.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(warn.mock.calls.filter(([message]) => message === retry)).toHaveLength(1);
    expect(confirm).not.toHaveBeenCalled();
  });

  const orphanedMarker = () => fs.writeFile(path.join(devflowDir, DOCTOR_MARKER_NAME), JSON.stringify({
    v: 1, token: 'a'.repeat(32), phase: 'reserved', ownerPid: 987654321, childPid: null, at: 0,
  }), { mode: 0o600 });

  it.each([false, true])('defers an unknown check and gives manual recovery steps (after confirmation: %s)', async afterConfirm => {
    const warn = vi.spyOn(clack.log, 'warn');
    const settings = await seedProxySettings();
    if (!afterConfirm) await orphanedMarker();
    const confirm = vi.fn(async () => {
      await orphanedMarker();
      return true;
    });

    expect(await run(true, confirm)).toBe('deferred');
    expect(confirm).toHaveBeenCalledTimes(afterConfirm ? 1 : 0);
    expect(warn).toHaveBeenCalledWith(recovery);
    await Promise.all([...writerArtifacts.map(name => fs.access(path.join(devflowDir, name))), fs.access(agent)]);
    await expect(fs.access(claimPath(devflowDir))).resolves.toBeUndefined();
    await expect(fs.readFile(path.join(claudeDir, 'settings.json'), 'utf-8')).resolves.toBe(settings);
    await expect(fs.access(path.join(devflowDir, 'tokenmeter.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rechecks doctor admission after confirmation and prevents a second doctor after reinstall', async () => {
    expect(await run(true, async () => {
      const locked = await withProxyUpdateLock(devflowDir, { wait: 'none' }, liveMarker);
      expect(locked.ok).toBe(true);
      return true;
    })).toBe('deferred');
    await fs.access(path.join(devflowDir, 'hud.json'));
    const markerPath = path.join(devflowDir, DOCTOR_MARKER_NAME);
    const snapshotPath = path.join(devflowDir, PROVIDER_STATE_FILE);
    const marker = await fs.readFile(markerPath, 'utf8');
    const snapshot = await fs.readFile(snapshotPath, 'utf8');
    await writeProxyState(devflowDir, buildProxyState({ enabled: true, port: 4242, binPath: null, configPath: null, devflowVersion: 'test', nodePath: null, cliPath: null }));
    const spawn = vi.fn();
    const runDoctor = vi.fn<typeof runDoctorJson>((handle, input) => runDoctorJson(handle, input, { spawn }));
    expect(await refreshProviderState(devflowDir, {}, {
      resolveBin: async () => ({ ok: true, value: { binPath: process.execPath, npxWarning: false } }),
      runDoctor,
    })).toBe('busy');
    expect(runDoctor).toHaveBeenCalledOnce();
    expect(spawn).not.toHaveBeenCalled();
    await expect(fs.readFile(markerPath, 'utf8')).resolves.toBe(marker);
    await expect(fs.readFile(snapshotPath, 'utf8')).resolves.toBe(snapshot);
  });

  it('preserves a concurrent writer lock and removes its artifacts on retry', async () => {
    const locked = await withProxyUpdateLock(devflowDir, { wait: 'none' }, async handle => {
      await run(false);
      expect(handle.stillHeld()).toBe(true);
      await fs.access(agent);
      await fs.writeFile(path.join(devflowDir, PROVIDER_STATE_FILE), '{}');
    });
    expect(locked.ok).toBe(true);
    const stale = path.join(devflowDir, `${PROXY_UPDATE_LOCK_NAME}.stale-1-${'b'.repeat(16)}`);
    await fs.mkdir(stale);
    await fs.writeFile(path.join(stale, 'holder'), `2147483647 ${'b'.repeat(32)}`, { mode: 0o600 });
    await run(false);
    for (const target of [stale, agent, ...writerArtifacts.map(name => path.join(devflowDir, name))]) {
      await expect(fs.access(target)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  });

  async function seedProxySettings(): Promise<string> {
    const settings: Settings = {
      env: {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:4242',
        CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT: '1',
      },
    };
    addProxyHooks(settings, devflowDir);
    const contents = JSON.stringify(settings, null, 2) + '\n';
    await fs.writeFile(path.join(claudeDir, 'settings.json'), contents);
    return contents;
  }

  async function runCommand(wipe: boolean, args: string[] = ['--scope', 'user', '--yes']): Promise<number> {
    const exitCode = process.exitCode;
    const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { value: wipe, configurable: true });
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(home);
    const managedSettings = vi.mocked(getManagedSettingsPath).mockReturnValue(path.join(home, 'managed-settings.json'));
    try {
      (uninstallCommand as unknown as { _optionValues: Record<string, unknown> })._optionValues = {};
      process.exitCode = 0;
      await uninstallCommand.parseAsync(args, { from: 'user' });
      return Number(process.exitCode);
    } finally {
      process.exitCode = exitCode;
      managedSettings.mockReset();
      cwd.mockRestore();
      if (tty) Object.defineProperty(process.stdin, 'isTTY', tty);
      else Reflect.deleteProperty(process.stdin, 'isTTY');
    }
  }

  it.each([false, true])('defers routing settings and files for a live writer (full wipe: %s)', async wipe => {
    const settings = await seedProxySettings();
    const warn = vi.spyOn(clack.log, 'warn');
    const release = Promise.withResolvers<void>();
    const admitted = Promise.withResolvers<void>();
    const startWriter = () => withProxyUpdateLock(devflowDir, { wait: 'none' }, async handle => {
      admitted.resolve();
      await release.promise;
      return handle.stillHeld();
    });
    let writer = wipe ? undefined : startWriter();
    const confirm = vi.mocked(clack.confirm).mockReset().mockImplementation(async () => {
      writer = startWriter();
      await admitted.promise;
      return true;
    });
    try {
      if (!wipe) await admitted.promise;
      expect(await runCommand(wipe)).toBe(1);
    } finally {
      release.resolve();
      await expect(writer).resolves.toEqual({ ok: true, value: true });
    }

    expect(warn.mock.calls.filter(([message]) => message === retry)).toHaveLength(1);
    expect(confirm).toHaveBeenCalledTimes(wipe ? 1 : 0);
    await expect(fs.readFile(path.join(claudeDir, 'settings.json'), 'utf-8')).resolves.toBe(settings);
    await expect(fs.access(claimPath(devflowDir))).resolves.toBeUndefined();
    for (const name of [...writerFiles, 'proxy.json', 'hud.json']) {
      await expect(fs.access(path.join(devflowDir, name))).resolves.toBeUndefined();
    }
    await expect(fs.readFile(agent, 'utf-8')).resolves.toBe('# Test agent\n');
    await expect(fs.access(path.join(devflowDir, 'tokenmeter.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([false, true])('keeps the managed port and releases the lock after a settings write fails (full wipe: %s)', async wipe => {
    const settings = await seedProxySettings();
    vi.mocked(clack.confirm).mockReset().mockResolvedValue(true);
    const rename = fs.rename.bind(fs);
    const failure = vi.spyOn(fs, 'rename').mockImplementation(async (source, target) => {
      if (target === path.join(claudeDir, 'settings.json')) throw Object.assign(new Error(), { code: 'ENOENT' });
      return rename(source, target);
    });
    expect(await runCommand(wipe)).toBe(1);
    await expect(fs.readFile(path.join(claudeDir, 'settings.json'), 'utf-8')).resolves.toBe(settings);
    await fs.access(path.join(devflowDir, 'proxy.json'));
    await fs.access(agent);
    await expect(fs.access(path.join(devflowDir, PROXY_UPDATE_LOCK_NAME))).rejects.toMatchObject({ code: 'ENOENT' });

    failure.mockRestore();
    expect(await runCommand(wipe)).toBe(0);
    expect(JSON.parse(await fs.readFile(path.join(claudeDir, 'settings.json'), 'utf-8'))).toEqual({});
  });

  it('keeps all artifacts when the lock record cannot be verified', async () => {
    const lockDir = path.join(devflowDir, PROXY_UPDATE_LOCK_NAME);
    await fs.mkdir(lockDir, { mode: 0o700 });
    await fs.writeFile(path.join(lockDir, 'holder'), 'unverified', { mode: 0o600 });
    const error = vi.spyOn(clack.log, 'error');
    expect(await runCommand(false)).toBe(1);
    expect(error).toHaveBeenCalledWith('Devflow cannot verify the update lock. No change was made.');
    await fs.access(path.join(devflowDir, 'tokenmeter.json'));
    await fs.access(agent);
  });

  it('finds a deferred proxy on retry when no agent directory remains', async () => {
    await fs.rm(path.dirname(agent), { recursive: true });
    await seedProxySettings();
    expect(await runCommand(false, ['--yes'])).toBe(0);
    expect(JSON.parse(await fs.readFile(path.join(claudeDir, 'settings.json'), 'utf-8'))).toEqual({});
    await expect(fs.access(path.join(devflowDir, 'proxy.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([false, true])('rechecks user settings after the deny-list prompt (reinstall: %s)', async reinstall => {
    const settingsPath = path.join(claudeDir, 'settings.json');
    const original = { permissions: { deny: [...DEVFLOW_HISTORICAL_DENY] } };
    await fs.writeFile(settingsPath, JSON.stringify(original));
    const updated = { ...original, model: 'opus' };
    const confirm = vi.mocked(clack.confirm).mockReset().mockImplementation(async ({ message }) => {
      if (message.startsWith('Remove entire')) return false;
      if (message.startsWith('Remove Devflow security deny list') && reinstall) {
        const write = await withProxyUpdateLock(devflowDir, { wait: 'none' }, async () => {
          const settings: Settings = { ...updated };
          addProxyHooks(settings, devflowDir);
          await fs.writeFile(settingsPath, JSON.stringify(settings));
        });
        expect(write.ok).toBe(true);
      }
      return true;
    });
    expect(await runCommand(true)).toBe(0);
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('Remove Devflow security deny list') }));
    const settings = JSON.parse(await fs.readFile(settingsPath, 'utf-8'));
    if (reinstall) expect(settings).toMatchObject({ ...updated, hooks: expect.any(Object) });
    else expect(settings).toEqual({});
    await expect(fs.access(path.join(devflowDir, PROXY_UPDATE_LOCK_NAME))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([
    [false, 'Could not confirm the change. The user deny list stays in place.'],
    [true, `The user deny list stays in place. ${recovery}`],
  ] as const)('keeps the deny list if the check cannot be cleared during its removal prompt (unknown: %s)', async (unknown, warning) => {
    const settingsPath = path.join(claudeDir, 'settings.json');
    const settings = JSON.stringify({ permissions: { deny: [...DEVFLOW_HISTORICAL_DENY] } });
    await fs.writeFile(settingsPath, settings);
    const warn = vi.spyOn(clack.log, 'warn');
    let preview: string | undefined;
    const confirm = vi.mocked(clack.confirm).mockReset().mockImplementation(async ({ message }) => {
      if (!message.startsWith('Remove Devflow security deny list')) return false;
      preview = await fs.readFile(settingsPath, 'utf-8');
      await (unknown ? orphanedMarker() : liveMarker());
      return true;
    });

    expect(await runCommand(true)).toBe(0);

    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('Remove Devflow security deny list') }));
    expect(warn).toHaveBeenCalledWith(warning);
    await expect(fs.readFile(settingsPath, 'utf-8')).resolves.toBe(preview);
    await fs.access(path.join(devflowDir, DOCTOR_MARKER_NAME));
  });

  it('removes the deny list under the update lock and leaves no Devflow root after a full wipe', async () => {
    const settingsPath = path.join(claudeDir, 'settings.json');
    const holderPath = path.join(devflowDir, PROXY_UPDATE_LOCK_NAME, 'holder');
    await fs.writeFile(settingsPath, JSON.stringify({ model: 'opus', permissions: { deny: [...DEVFLOW_HISTORICAL_DENY] } }));
    const rename = fs.rename.bind(fs);
    const holders: Array<string | null> = [];
    const confirm = vi.mocked(clack.confirm).mockReset().mockImplementation(async ({ message }) => {
      if (message.startsWith('Remove entire')) return true;
      if (!message.startsWith('Remove Devflow security deny list')) return false;
      await expect(fs.access(devflowDir)).rejects.toMatchObject({ code: 'ENOENT' });
      vi.spyOn(fs, 'rename').mockImplementation(async (source, target) => {
        if (target === settingsPath) holders.push(await fs.readFile(holderPath, 'utf-8').catch(() => null));
        await rename(source, target);
      });
      return true;
    });

    expect(await runCommand(true)).toBe(0);

    expect(confirm).toHaveBeenNthCalledWith(1, expect.objectContaining({ message: expect.stringContaining(`Remove entire ${devflowDir}?`) }));
    expect(confirm).toHaveBeenNthCalledWith(2, expect.objectContaining({ message: expect.stringContaining('Remove Devflow security deny list') }));
    expect(holders).toEqual([expect.stringMatching(new RegExp(`^${process.pid} `))]);
    expect(JSON.parse(await fs.readFile(settingsPath, 'utf-8'))).toEqual({ model: 'opus' });
    await expect(fs.access(devflowDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([false, true])('removes routing settings under the update lock (full wipe: %s)', async wipe => {
    await seedProxySettings();
    const lockDir = path.join(devflowDir, PROXY_UPDATE_LOCK_NAME);
    const confirm = vi.mocked(clack.confirm).mockReset().mockImplementation(async () => {
      await expect(fs.access(lockDir)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(fs.access(path.join(devflowDir, PROVIDER_STATE_FILE))).resolves.toBeUndefined();
      return true;
    });
    const rename = fs.rename.bind(fs);
    const holders: Array<string | null> = [];
    vi.spyOn(fs, 'rename').mockImplementation(async (source, target) => {
      if (target === path.join(claudeDir, 'settings.json')) {
        holders.push(await fs.readFile(path.join(lockDir, 'holder'), 'utf-8').catch(() => null));
      }
      await rename(source, target);
    });

    const rm = fs.rm.bind(fs);
    const reinstall = vi.fn();
    vi.spyOn(fs, 'rm').mockImplementation(async (target, options) => {
      if (target === path.join(devflowDir, 'tokenmeter.json')) {
        reinstall(await withProxyUpdateLock(devflowDir, { wait: 'none' }, () => 'reinstall'));
      }
      return rm(target, options);
    });

    expect(await runCommand(wipe)).toBe(0);

    expect(reinstall).toHaveBeenCalledExactlyOnceWith({ ok: false, error: 'busy' });
    expect(confirm).toHaveBeenCalledTimes(wipe ? 1 : 0);
    expect(holders).toEqual([expect.stringMatching(new RegExp(`^${process.pid} `))]);
    const settings: unknown = JSON.parse(await fs.readFile(path.join(claudeDir, 'settings.json'), 'utf-8'));
    expect(settings).toEqual({});
    for (const target of [lockDir, agent, ...writerArtifacts.map(name => path.join(devflowDir, name))]) {
      await expect(fs.access(target)).rejects.toMatchObject({ code: 'ENOENT' });
    }
    if (wipe) await expect(fs.access(devflowDir)).rejects.toMatchObject({ code: 'ENOENT' });
    else await expect(fs.access(path.join(devflowDir, 'hud.json'))).resolves.toBeUndefined();
  });
});

describe('runFullPhaseForScope (A8)', () => {
  let claudeDir: string;
  let devflowDir: string;

  beforeEach(async () => {
    claudeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-a8-full-'));
    devflowDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-a8-devflowdir-'));
  });

  afterEach(async () => {
    await fs.rm(claudeDir, { recursive: true, force: true });
    await fs.rm(devflowDir, { recursive: true, force: true });
  });

  it('is an exported async function', () => {
    expect(typeof runFullPhaseForScope).toBe('function');
  });

  it('(A8) local scope: agents/devflow is removed, devflowDir install artifacts removed', async () => {
    // Plant an agent file and a manifest (install artifact)
    const agentsDir = path.join(claudeDir, 'agents', 'devflow');
    await fs.mkdir(agentsDir, { recursive: true });
    await fs.writeFile(path.join(agentsDir, 'code.md'), '# code', 'utf-8');
    await fs.writeFile(path.join(devflowDir, 'manifest.json'), '{}', 'utf-8');
    const scriptsDir = path.join(devflowDir, 'scripts');
    await fs.mkdir(scriptsDir, { recursive: true });

    await runFullPhaseForScope({
      scope: 'local',
      claudeDir,
      devflowDir,
      devflowScriptsDir: scriptsDir,
      verbose: false,
      keepDocs: false,
      isTTY: false,
    });

    // agents/devflow is gone (removeAllDevFlow)
    await expect(fs.access(agentsDir)).rejects.toThrow();
    // manifest.json removed by removeDevFlowInstallArtifacts (local scope)
    await expect(fs.access(path.join(devflowDir, 'manifest.json'))).rejects.toThrow();
  });

  it('(A8) user scope (non-TTY): assets removed, install artifacts removed (artifacts-only path)', async () => {
    // isTTY:false is passed explicitly — resolveDevflowDirCleanup → artifacts-only.
    const agentsDir = path.join(claudeDir, 'agents', 'devflow');
    await fs.mkdir(agentsDir, { recursive: true });
    await fs.writeFile(path.join(agentsDir, 'git.md'), '# git', 'utf-8');
    await fs.writeFile(path.join(devflowDir, 'manifest.json'), '{}', 'utf-8');
    const scriptsDir = path.join(devflowDir, 'scripts');
    await fs.mkdir(scriptsDir, { recursive: true });

    await runFullPhaseForScope({
      scope: 'user',
      claudeDir,
      devflowDir,
      devflowScriptsDir: scriptsDir,
      verbose: false,
      keepDocs: false,
      isTTY: false,
    });

    // agents/devflow is gone
    await expect(fs.access(agentsDir)).rejects.toThrow();
    // manifest.json removed (artifacts-only path)
    await expect(fs.access(path.join(devflowDir, 'manifest.json'))).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// The install backups under ~/.devflow (init moves the files it did not ship to
// ~/.devflow/install-backups/). They are user content: every keep-data pass keeps
// them, and the full-wipe prompt names them before anything is wiped.
// ---------------------------------------------------------------------------

describe('uninstall and the install backups', () => {
  const BACKUP_BYTES = '# a command the user wrote\n';
  const INSTALLED = [
    ['commands', 'devflow', 'implement.md'],
    ['agents', 'devflow', 'code.md'],
    ['rules', 'devflow', 'typescript.md'],
    ['skills', 'devflow:typescript', 'SKILL.md'],
  ];
  let home: string;
  let claudeDir: string;
  let devflowDir: string;
  let backupRoot: string;
  let backupFile: string;

  beforeEach(async () => {
    home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), TEMP_HOME_PREFIX)));
    assertTempHome(home);
    console.log(`uninstall backups test home: ${home}`);
    // The prompt gate needs a devflow dir named .devflow inside the home os.homedir() reports.
    vi.stubEnv('HOME', home);
    claudeDir = path.join(home, 'claude');
    devflowDir = path.join(home, '.devflow');
    backupRoot = path.join(devflowDir, BACKUP_ROOT_NAME);
    backupFile = path.join(backupRoot, '20261030T000000Z-0a1b2c3d', 'commands', 'devflow', 'mine.md');
    await seedInstall();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(home, { recursive: true, force: true });
  });

  /** The four install folders with one devflow file each, plus the manifest and the scripts folder. */
  async function seedInstall(): Promise<void> {
    for (const parts of INSTALLED) {
      const file = path.join(claudeDir, ...parts);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, '# devflow file\n', 'utf-8');
    }
    await fs.mkdir(path.join(devflowDir, 'scripts'), { recursive: true });
    await fs.writeFile(path.join(devflowDir, 'manifest.json'), '{}', 'utf-8');
  }

  async function seedBackups(): Promise<void> {
    await fs.mkdir(path.dirname(backupFile), { recursive: true });
    await fs.writeFile(backupFile, BACKUP_BYTES, 'utf-8');
  }

  const exists = (file: string): Promise<boolean> => fs.access(file).then(() => true, () => false);

  /** A confirm that records what was on screen and on disk when it was asked, then answers. */
  function observedConfirm(answer: boolean, printed: () => string): {
    asked: Array<{ message: string; printed: string; backupsOnDisk: boolean }>;
    confirm: ConfirmPrompt;
  } {
    const asked: Array<{ message: string; printed: string; backupsOnDisk: boolean }> = [];
    return {
      asked,
      confirm: async opts => {
        asked.push({ message: opts.message, printed: printed(), backupsOnDisk: await exists(backupFile) });
        return answer;
      },
    };
  }

  /** Run the full phase for the user scope with stdout captured; `confirm` sees the output so far. */
  async function run(opts: { isTTY: boolean; keepDocs?: boolean; answer?: boolean }): Promise<{
    out: string;
    asked: Array<{ message: string; printed: string; backupsOnDisk: boolean }>;
  }> {
    const written: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      written.push(String(chunk));
      return true;
    });
    const { asked, confirm } = observedConfirm(opts.answer ?? false, () => written.join(''));
    try {
      await runFullPhaseForScope({
        scope: 'user',
        claudeDir,
        devflowDir,
        devflowScriptsDir: path.join(devflowDir, 'scripts'),
        verbose: true,
        keepDocs: opts.keepDocs ?? false,
        isTTY: opts.isTTY,
        confirm,
      });
    } finally {
      spy.mockRestore();
    }
    return { out: written.join(''), asked };
  }

  const removalLines = (out: string): string[] => out.match(/Removed [^\n]*/g) ?? [];

  it('a non-interactive uninstall keeps the backup root and names the devflow folder as preserved', async () => {
    await seedBackups();

    const { out, asked } = await run({ isTTY: false });

    expect(asked, 'a non-interactive run asks nothing').toEqual([]);
    expect(await fs.readFile(backupFile, 'utf-8')).toBe(BACKUP_BYTES);
    expect(await exists(path.join(devflowDir, 'manifest.json'))).toBe(false);
    expect(out).toContain(`${devflowDir} preserved (non-interactive mode`);
  });

  it('the output for the four install folders is the same with and without backups', async () => {
    const without = await run({ isTTY: false });
    await seedInstall();
    await seedBackups();
    const withBackups = await run({ isTTY: false });

    for (const parts of INSTALLED) {
      expect(await exists(path.join(claudeDir, ...parts.slice(0, 2))), `${parts.slice(0, 2).join('/')} is removed`).toBe(false);
    }
    expect(removalLines(without.out)).toEqual(expect.arrayContaining([
      expect.stringContaining('Removed Devflow commands'),
      expect.stringContaining('Removed Devflow agents'),
      expect.stringContaining('Removed Devflow rules'),
      expect.stringContaining('Removed 1 Devflow skill directories'),
    ]));
    expect(removalLines(withBackups.out)).toEqual(removalLines(without.out));
    expect(withBackups.out).not.toContain(BACKUP_ROOT_NAME);
  });

  it('an interactive uninstall with --keep-docs asks nothing and keeps the backup root', async () => {
    await seedBackups();

    const { asked } = await run({ isTTY: true, keepDocs: true });

    expect(asked).toEqual([]);
    expect(await fs.readFile(backupFile, 'utf-8')).toBe(BACKUP_BYTES);
  });

  it('the full-wipe prompt lists the backup root before anything is wiped', async () => {
    await seedBackups();
    await fs.mkdir(path.join(devflowDir, 'skills', 'my-skill'), { recursive: true });
    await fs.writeFile(path.join(devflowDir, 'skills', 'my-skill', 'SKILL.md'), '# mine\n', 'utf-8');

    const { asked } = await run({ isTTY: true, answer: false });

    expect(asked).toHaveLength(1);
    const [first] = asked;
    expect(first.message).toContain(`Remove entire ${devflowDir}?`);
    expect(first.printed).toContain(`User-authored content in ${devflowDir}:`);
    expect(first.printed).toContain(`install backups (${backupRoot})`);
    expect(first.printed).toContain(`skill shadows (${path.join(devflowDir, 'skills')})`);
    expect(first.backupsOnDisk, 'the prompt comes before the wipe').toBe(true);
  });

  it('a decline keeps the backup root and its bytes and the shadows, and removes the manifest', async () => {
    await seedBackups();
    await fs.mkdir(path.join(devflowDir, 'skills', 'my-skill'), { recursive: true });
    await fs.writeFile(path.join(devflowDir, 'skills', 'my-skill', 'SKILL.md'), '# mine\n', 'utf-8');

    const { out } = await run({ isTTY: true, answer: false });

    expect(await fs.readFile(backupFile, 'utf-8')).toBe(BACKUP_BYTES);
    expect(await exists(path.join(devflowDir, 'skills', 'my-skill', 'SKILL.md'))).toBe(true);
    expect(await exists(path.join(devflowDir, 'manifest.json'))).toBe(false);
    expect(out).toContain(`${devflowDir} preserved (removing scripts and install artifacts only)`);
  });

  describe('the preference profile (TP-9)', () => {
    const PROFILE_BYTES = '# My preferences\n\nOnly the user wrote this.\n';
    const profileFile = (): string => path.join(devflowDir, 'preference-profile.md');

    beforeEach(async () => {
      await fs.writeFile(profileFile(), PROFILE_BYTES, 'utf-8');
    });

    it('a full uninstall offers to remove the profile: the prompt names it before anything is wiped', async () => {
      const { asked } = await run({ isTTY: true, answer: false });

      expect(asked).toHaveLength(1);
      expect(asked[0].message).toContain(`Remove entire ${devflowDir}?`);
      expect(asked[0].printed).toContain('preference-profile.md');
    });

    it('a declined offer keeps the profile byte-identical and still removes the manifest', async () => {
      await run({ isTTY: true, answer: false });

      expect(await fs.readFile(profileFile(), 'utf-8')).toBe(PROFILE_BYTES);
      expect(await exists(path.join(devflowDir, 'manifest.json'))).toBe(false);
    });

    it('an accepted offer removes the profile with the rest of the folder', async () => {
      await run({ isTTY: true, answer: true });

      expect(await exists(profileFile())).toBe(false);
    });

    it('a selective uninstall of one plugin leaves the profile byte-identical', async () => {
      const plugin = DEVFLOW_PLUGINS.find(candidate => candidate.name === 'devflow-bug-analysis') as PluginDefinition;
      expect(plugin, 'the registry holds the plugin').toBeDefined();

      await runSelectivePhaseForScope({ claudeDir, devflowDir, selectedPlugins: [plugin], verbose: false, scope: 'user' });

      expect(await fs.readFile(profileFile(), 'utf-8')).toBe(PROFILE_BYTES);
    });
  });

  it('a confirmed wipe removes the whole devflow folder, backup root included', async () => {
    await seedBackups();

    const { asked, out } = await run({ isTTY: true, answer: true });

    expect(asked).toHaveLength(1);
    expect(await exists(devflowDir)).toBe(false);
    expect(out).toContain(`${devflowDir} removed`);
  });

  it('shows the full-wipe prompt when the backups are the only user content, and a decline keeps them', async () => {
    await seedBackups();

    const { asked } = await run({ isTTY: true, answer: false });

    expect(asked).toHaveLength(1);
    expect(asked[0].printed).toContain(`install backups (${backupRoot})`);
    expect(await fs.readFile(backupFile, 'utf-8')).toBe(BACKUP_BYTES);
    expect(await exists(path.join(devflowDir, 'manifest.json'))).toBe(false);
  });

  it('shows no prompt when there are no backups and no other user content', async () => {
    const { asked } = await run({ isTTY: true, answer: true });

    expect(asked).toEqual([]);
    expect(await exists(path.join(devflowDir, 'manifest.json'))).toBe(false);
    expect(await exists(devflowDir)).toBe(true);
  });
});

describe('runCleanupPhase (A8)', () => {
  let tmpCwd: string;

  beforeEach(async () => {
    tmpCwd = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-a8-cleanup-'));
  });

  afterEach(async () => {
    await fs.rm(tmpCwd, { recursive: true, force: true });
  });

  it('is an exported async function', () => {
    expect(typeof runCleanupPhase).toBe('function');
  });

  it('(A8) completes without throwing when .devflow/ is absent and no scopes (non-TTY)', async () => {
    // Empty scopes: skips settings.json loop entirely.
    // tmpCwd has no .devflow/ — devflowDataExists is false.
    await expect(runCleanupPhase({
      scopesToUninstall: [],
      keepDocs: false,
      verbose: false,
      cwd: tmpCwd,
      isTTY: false,
    })).resolves.not.toThrow();
  });

  it('keeps the other managed settings when uninstall removes the Devflow list', async () => {
    const managedPath = path.join(tmpCwd, 'managed-settings.json');
    const locate = vi.mocked(getManagedSettingsPath).mockReturnValue(managedPath);
    const confirm = vi.mocked(clack.confirm).mockResolvedValueOnce(true);
    const kept = { model: 'sonnet', permissions: { deny: ['Bash(my-own-rule *)'] } };
    try {
      const deny = [...kept.permissions.deny, ...DEVFLOW_HISTORICAL_DENY];
      await fs.writeFile(managedPath, JSON.stringify({ ...kept, permissions: { deny } }));
      await runCleanupPhase({ scopesToUninstall: ['user'], keepDocs: false, verbose: false, cwd: tmpCwd,
        isTTY: true, settingsAlreadyRemoved: true });
      expect(JSON.parse(await fs.readFile(managedPath, 'utf-8'))).toEqual(kept);
    } finally {
      locate.mockRestore();
      confirm.mockReset();
    }
  });

  it('(A8) preserves .devflow/ in non-TTY mode (no prompt — keepDocs:false but not interactive)', async () => {
    // isTTY:false is an explicit input, not an ambient global — no prompt can fire.
    const devflowDir = path.join(tmpCwd, '.devflow');
    await fs.mkdir(devflowDir, { recursive: true });
    await fs.writeFile(path.join(devflowDir, 'config.json'), '{}', 'utf-8');

    await runCleanupPhase({
      scopesToUninstall: [],
      keepDocs: false,
      verbose: false,
      cwd: tmpCwd,
      isTTY: false,
    });

    // .devflow/ preserved (non-TTY, no prompt fired)
    await expect(fs.access(devflowDir)).resolves.not.toThrow();
  });

  /**
   * runCleanupPhase reaches machine-wide state (settings.json, the shell profile)
   * and it resolves the git root to decide where .claudeignore lives. Both of its
   * ambient inputs must come from `opts`, or the phase acts on the caller's real
   * environment while the test believes it is sandboxed in tmpCwd.
   *
   * Falsification: reverting the body to `getGitRoot()` makes the second assertion
   * fail here — the phase finds the devflow repo root and reports on ITS
   * .claudeignore instead of the fixture's.
   */
  it('(A8) resolves the git root from the injected cwd, not process.cwd()', async () => {
    // Fixture repo with NO .claudeignore. The devflow checkout running this suite
    // DOES have one, so the two roots give observably different output: resolving
    // from process.cwd() finds a .claudeignore and announces it; resolving from
    // `cwd` finds none and stays silent.
    execFileSync('git', ['init', '-q'], { cwd: tmpCwd });
    await expect(fs.access(path.join(tmpCwd, '.claudeignore'))).rejects.toThrow();
    // Non-vacuity: the discriminator only exists because the suite's own repo has one.
    await expect(fs.access(path.join(process.cwd(), '.claudeignore'))).resolves.toBeUndefined();

    const written: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      written.push(String(chunk));
      return true;
    });
    try {
      await runCleanupPhase({
        scopesToUninstall: [],
        keepDocs: false,
        verbose: false,
        cwd: tmpCwd,
        isTTY: false,
      });
    } finally {
      spy.mockRestore();
    }

    expect(written.join('')).not.toContain('.claudeignore');
  });

  /**
   * Static guard (same shape as the render.ts aliasToId guard): every destructive
   * prompt in this phase must be gated on opts.isTTY. A single surviving
   * process.stdin.isTTY read would fire a confirm against the developer's real
   * settings.json or shell profile under a TTY-attached test runner — a case no
   * behavioural test in a piped runner can reach.
   */
  it('(A8) runCleanupPhase reads no ambient process.stdin.isTTY', async () => {
    const src = await fs.readFile(
      new URL('../src/cli/commands/uninstall.ts', import.meta.url),
      'utf-8',
    );
    const start = src.indexOf('export async function runCleanupPhase');
    const end = src.indexOf('export const uninstallCommand');
    expect(start, 'runCleanupPhase not found in source').toBeGreaterThan(-1);
    expect(end, 'uninstallCommand not found in source').toBeGreaterThan(start);

    const body = src.slice(start, end);
    // Non-vacuity: the slice really is the phase body, and it really does gate on isTTY.
    expect(body).toContain('isTTY');
    expect(body).not.toContain('process.stdin.isTTY');
  });
});

// ---------------------------------------------------------------------------
// R5 / D27: attribution cleanup through the PRODUCTION uninstall path.
//
// Every other runCleanupPhase test passes `scopesToUninstall: []`, which
// makes the settings.json loop a no-op — so stripFlags was never reached by any
// behavioural test. These drive the real phase with a non-empty scope against a
// sandboxed HOME so the shape guard is exercised where it actually runs, not just
// as a pure applyFlags/stripFlags unit.
//
// Falsification: deleting `settingDeleteGuard` from the suppress-attribution
// registry entry makes the "custom attribution survives" case fail here.
// ---------------------------------------------------------------------------

describe('R5: uninstall settings cleanup — shape guards (D27 attribution, D-GUARD-SCALAR subagent cache; production path)', () => {
  let tmpHome: string;
  let tmpClaudeDir: string;
  let tmpCwd: string;
  let settingsPath: string;

  beforeEach(async () => {
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-r5-home-'));
    tmpClaudeDir = path.join(tmpHome, '.claude');
    await fs.mkdir(tmpClaudeDir, { recursive: true });
    tmpCwd = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-r5-cwd-'));
    settingsPath = path.join(tmpClaudeDir, 'settings.json');

    // Sandbox every ambient path root runCleanupPhase can reach: getClaudeDirectory()
    // and getDevFlowDirectory() resolve under HOME (CLAUDE_CONFIG_DIR is unset by the
    // setup file), and so does the shell-profile probe.
    vi.stubEnv('HOME', tmpHome);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(tmpHome, { recursive: true, force: true });
    await fs.rm(tmpCwd, { recursive: true, force: true });
  });

  /** Drive the real cleanup phase over the sandboxed user scope. */
  async function runCleanup(): Promise<void> {
    await runCleanupPhase({
      scopesToUninstall: ['user'],
      keepDocs: true,   // skips the .devflow/ + security prompt branches
      verbose: false,
      cwd: tmpCwd,
      isTTY: false,     // no confirm can fire
    });
  }

  it('removes the devflow-managed attribution block', async () => {
    await fs.writeFile(settingsPath, JSON.stringify({
      attribution: { commit: '', pr: '' },
      model: 'opus',
    }, null, 2), 'utf-8');

    await runCleanup();

    const after = JSON.parse(await fs.readFile(settingsPath, 'utf-8'));
    expect(after.attribution).toBeUndefined();
    // Non-vacuity: runCleanupPhase swallows all errors in the settings loop, so a
    // fixture that never got read would also show `attribution === undefined`.
    // An untouched unmanaged key proves the file was actually parsed and rewritten.
    expect(after.model, 'unmanaged keys must survive').toBe('opus');
  });

  it('preserves a user-customized attribution value (shape guard)', async () => {
    await fs.writeFile(settingsPath, JSON.stringify({
      attribution: { commit: 'Acme Corp', pr: 'Acme' },
      model: 'opus',
      env: { ENABLE_TOOL_SEARCH: '1' },
    }, null, 2), 'utf-8');

    await runCleanup();

    const after = JSON.parse(await fs.readFile(settingsPath, 'utf-8'));
    expect(after.attribution).toEqual({ commit: 'Acme Corp', pr: 'Acme' });
    expect(after.model).toBe('opus');
    // Non-vacuity anchor: ENABLE_TOOL_SEARCH is a FLAG_REGISTRY env-target that
    // stripFlags must remove. If the settings loop never ran, the key would survive and
    // this assertion would fail, catching the vacuous-pass case.
    expect(after.env?.ENABLE_TOOL_SEARCH, 'managed env flag stripped → settings loop ran').toBeUndefined();
  });

  it('preserves an attribution object carrying extra keys (not the managed shape)', async () => {
    await fs.writeFile(settingsPath, JSON.stringify({
      attribution: { commit: '', pr: '', coAuthor: 'nobody' },
      model: 'opus',
      env: { ENABLE_TOOL_SEARCH: '1' },
    }, null, 2), 'utf-8');

    await runCleanup();

    const after = JSON.parse(await fs.readFile(settingsPath, 'utf-8'));
    expect(after.attribution).toEqual({ commit: '', pr: '', coAuthor: 'nobody' });
    // Non-vacuity anchor: the managed env flag must be stripped, proving
    // the settings loop ran; an early-exit would leave ENABLE_TOOL_SEARCH intact.
    expect(after.env?.ENABLE_TOOL_SEARCH, 'managed env flag stripped → settings loop ran').toBeUndefined();
  });

  it('removes the devflow-managed subagent cache TTL "5m" (AC-202)', async () => {
    await fs.writeFile(settingsPath, JSON.stringify({
      subagentPromptCacheTtl: '5m',
      model: 'opus',
      env: { ENABLE_PROMPT_CACHING_1H: 'true' },
    }, null, 2), 'utf-8');

    await runCleanup();

    const after = JSON.parse(await fs.readFile(settingsPath, 'utf-8'));
    expect(after).not.toHaveProperty('subagentPromptCacheTtl');
    expect(after.model, 'unmanaged keys must survive').toBe('opus');
    // Non-vacuity anchor: the managed env flag is stripped by the same pass.
    expect(after.env?.ENABLE_PROMPT_CACHING_1H, 'managed env flag stripped → settings loop ran').toBeUndefined();
  });

  it('preserves a user-set subagent cache TTL "1h" (scalar shape guard, AC-202)', async () => {
    await fs.writeFile(settingsPath, JSON.stringify({
      subagentPromptCacheTtl: '1h',
      model: 'opus',
      env: { ENABLE_PROMPT_CACHING_1H: 'true' },
    }, null, 2), 'utf-8');

    await runCleanup();

    const after = JSON.parse(await fs.readFile(settingsPath, 'utf-8'));
    expect(after.subagentPromptCacheTtl).toBe('1h');
    expect(after.model).toBe('opus');
    // Non-vacuity anchor: the managed env flag was stripped, so the loop really ran.
    expect(after.env?.ENABLE_PROMPT_CACHING_1H, 'managed env flag stripped → settings loop ran').toBeUndefined();
  });

  it('leaves settings.json without an attribution key untouched', async () => {
    await fs.writeFile(settingsPath, JSON.stringify({
      model: 'opus',
      env: { ENABLE_TOOL_SEARCH: '1' },
    }, null, 2), 'utf-8');

    await runCleanup();

    const after = JSON.parse(await fs.readFile(settingsPath, 'utf-8'));
    expect(after).not.toHaveProperty('attribution');
    expect(after.model).toBe('opus');
    // Non-vacuity anchor: without this, asserting 'attribution' absent is
    // unconditionally vacuous — the fixture never had it. The managed env flag was
    // seeded and must be stripped; an early-exit would leave ENABLE_TOOL_SEARCH '1'.
    expect(after.env?.ENABLE_TOOL_SEARCH, 'managed env flag stripped → settings loop ran').toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// F5: settings-hooks cleanup block removal static guard
//
// The block at ~:816-833 (settings.hooks check + delete settings.hooks) is
// transition residue: all Devflow strippers above it delete settings.hooks
// when it empties, so the block only fires when third-party hooks remain —
// then incorrectly offers to delete ALL hooks (including foreign ones).
// The block must be removed; this static guard prevents it from creeping back.
// ---------------------------------------------------------------------------

describe('F5: foreign hook survives runCleanupPhase — static code guard', () => {
  it('F5: runCleanupPhase body contains no "delete settings.hooks" after the Devflow strippers', async () => {
    const src = await fs.readFile(
      new URL('../src/cli/commands/uninstall.ts', import.meta.url),
      'utf-8',
    );
    const start = src.indexOf('export async function runCleanupPhase');
    const end = src.indexOf('export const uninstallCommand');
    expect(start, 'runCleanupPhase not found in source').toBeGreaterThan(-1);
    expect(end, 'uninstallCommand not found in source').toBeGreaterThan(start);

    const body = src.slice(start, end);
    // The surgical Devflow strippers (removeAmbientHook, removeMemoryHooks, etc.) handle
    // Devflow hook removal. If all Devflow hooks are gone, settings.hooks is empty/absent
    // (strippers clean up). Any remaining settings.hooks entries are THIRD-PARTY — they
    // must never be deleted here.
    expect(body, 'runCleanupPhase must not bulk-delete settings.hooks after surgical strippers').not.toContain('delete settings.hooks');
  });
});

// ---------------------------------------------------------------------------
// The full phase uses the managed port before it removes proxy.json.
// The later cleanup phase has no authority to infer the port from a missing file.
// ---------------------------------------------------------------------------

describe('F6: proxy port captured before artifact removal — static code guard', () => {
  it('F6: the cleanup phase does not read the managed port after artifact removal', async () => {
    const src = await fs.readFile(
      new URL('../src/cli/commands/uninstall.ts', import.meta.url),
      'utf-8',
    );
    const start = src.indexOf('export async function runCleanupPhase');
    const end = src.indexOf('export const uninstallCommand');
    expect(start, 'runCleanupPhase not found in source').toBeGreaterThan(-1);
    expect(end, 'uninstallCommand not found in source').toBeGreaterThan(start);

    const body = src.slice(start, end);
    expect(body, 'runCleanupPhase must not re-read proxy.json (it is deleted before this phase runs)').not.toContain('readProxyState(');
  });
});

// ---------------------------------------------------------------------------
// F9: orphaned devflow:* skill dirs removed by full uninstall
//
// removeAllDevFlow walks the registry + legacy list, never the directory, so
// orphaned devflow:* skill dirs (retired skills) survive. sweepDevflowNamespaces
// is wired only into the selective path. Fix: add the directory-walking sweep
// to the full path too.
// ---------------------------------------------------------------------------

describe('F9: removeAllDevFlow removes orphaned devflow:* skill dirs', () => {
  let claudeDir: string;

  beforeEach(async () => {
    claudeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-f9-test-'));
  });

  afterEach(async () => {
    await fs.rm(claudeDir, { recursive: true, force: true });
  });

  it('F9: an orphaned devflow:* skill dir that is NOT in the registry is removed by removeAllDevFlow', async () => {
    const skillsDir = path.join(claudeDir, 'skills');
    // Construct the orphan dir name programmatically so the skill-references scanner
    // does not flag the literal string as a prefixed skill reference.
    const ORPHAN_SKILL_DIR = ['devflow', 'f9-retired-orphan-skill'].join(':');
    const orphanSkillDir = path.join(skillsDir, ORPHAN_SKILL_DIR);
    await fs.mkdir(orphanSkillDir, { recursive: true });
    await fs.writeFile(path.join(orphanSkillDir, 'SKILL.md'), '# orphan', 'utf-8');

    const devflowScriptsDir = path.join(claudeDir, 'scripts');
    await removeAllDevFlow(claudeDir, devflowScriptsDir, false);

    // Orphan must be gone after full uninstall
    await expect(fs.access(orphanSkillDir)).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// F11: sweepDevflowNamespaces skills-arm — registry skill survives
//
// The existing test (9b-A6) verifies orphan removal but never asserts that a
// REGISTRY devflow:* skill is spared (unlike agent and command siblings).
// ---------------------------------------------------------------------------

describe('F11: sweepDevflowNamespaces spares a registry devflow:* skill dir', () => {
  let claudeDir: string;

  beforeEach(async () => {
    claudeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-f11-test-'));
  });

  afterEach(async () => {
    await fs.rm(claudeDir, { recursive: true, force: true });
  });

  it('F11: a devflow:* skill dir whose base name is in the registry survives the sweep', async () => {
    const skillsDir = path.join(claudeDir, 'skills');
    // Pick any registry skill name and place a prefixed dir for it
    const { getAllSkillNames } = await import('../src/core/plugins.js');
    const registrySkill = [...getAllSkillNames()][0]!;
    const prefixedDir = path.join(skillsDir, `devflow:${registrySkill}`);
    await fs.mkdir(prefixedDir, { recursive: true });
    await fs.writeFile(path.join(prefixedDir, 'SKILL.md'), '# registry skill', 'utf-8');

    await sweepDevflowNamespaces(claudeDir, false);

    // Registry skill must survive the sweep (analogous to agent and command survival assertions)
    await expect(fs.access(prefixedDir)).resolves.not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// removeAllDevFlow bare-skill safety
//
// Before fix: removeAllDevFlow iterated getAllSkillNames() ∪ LEGACY_SKILL_NAMES
// for BOTH the prefixed AND the bare pass. A bare ~/.claude/skills/security/
// (foreign dir colliding with a live-registry name) would be deleted.
//
// After fix: bare pass iterates LEGACY_SKILL_NAMES only.
//   - bare security/ survives (not in LEGACY_SKILL_NAMES)
//   - bare python/ is removed (is in LEGACY_SKILL_NAMES and devflow made it)
//   - devflow:security/ is removed (prefixed pass covers live registry)
//
// Discriminating: the sentinel-content assertion on security/ fails RED before
// the fix (rmdir wipes it) and passes GREEN after. The folder a user made under
// a legacy name has its own tests in tests/uninstall-bare-legacy-skills.test.ts.
// ---------------------------------------------------------------------------
describe('removeAllDevFlow: bare skill dir safety', () => {
  let claudeDir: string;

  beforeEach(async () => {
    claudeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-baredir-test-'));
  });

  afterEach(async () => {
    await fs.rm(claudeDir, { recursive: true, force: true });
  });

  it('bare security/ survives, bare python/ (made by devflow) removed, devflow:security/ removed', async () => {
    const skillsDir = path.join(claudeDir, 'skills');

    // Seed three dirs: one foreign bare, one legacy bare, one prefixed.
    const bareForeignPath = path.join(skillsDir, 'security');
    const bareLegacyPath = path.join(skillsDir, 'python');
    const prefixedPath = path.join(skillsDir, 'devflow:security');

    await fs.mkdir(bareForeignPath, { recursive: true });
    await plantReleasedPython(skillsDir);
    await fs.mkdir(prefixedPath, { recursive: true });

    const sentinel = 'sentinel-content-foreign-security-bare-dir';
    await fs.writeFile(path.join(bareForeignPath, 'SKILL.md'), sentinel, 'utf-8');

    const devflowScriptsDir = path.join(claudeDir, 'scripts');
    await removeAllDevFlow(claudeDir, devflowScriptsDir, false);

    // Foreign bare security/ must survive byte-identical.
    const survived = await fs.readFile(path.join(bareForeignPath, 'SKILL.md'), 'utf-8');
    expect(
      survived,
      'bare security/SKILL.md (foreign dir) must not be deleted by removeAllDevFlow',
    ).toBe(sentinel);

    // Legacy bare python/ must be removed (it IS in LEGACY_SKILL_NAMES and devflow made it).
    await expect(
      fs.access(bareLegacyPath),
      'bare python/ must be removed by removeAllDevFlow',
    ).rejects.toThrow();

    // Prefixed devflow:security/ must be removed (live registry coverage).
    await expect(
      fs.access(prefixedPath),
      'devflow:security/ must be removed by removeAllDevFlow',
    ).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// removeSelectedPlugins bare-skill safety
//
// Before fix: for each skill in the removal set, removeSelectedPlugins tried to
// delete bare `skill` and legacy `devflow-${skill}` variants in addition to the
// prefixed variant. This destroyed a foreign ~/.claude/skills/security/ dir when
// security appeared in the removal list.
//
// After fix: only prefixSkillName(skill) is removed; bare dirs are untouched.
//
// Discriminating: the sentinel check on bare security/ fails RED before the fix
// (rmdir wipes it) and passes GREEN after.
// ---------------------------------------------------------------------------
describe('removeSelectedPlugins: bare skill dir safety', () => {
  let claudeDir: string;

  beforeEach(async () => {
    claudeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-baredir-selective-'));
  });

  afterEach(async () => {
    await fs.rm(claudeDir, { recursive: true, force: true });
  });

  it('bare security/ survives when security is in the skills removal set', async () => {
    const skillsDir = path.join(claudeDir, 'skills');

    // Seed: foreign bare security/ with sentinel content.
    const bareForeignPath = path.join(skillsDir, 'security');
    await fs.mkdir(bareForeignPath, { recursive: true });
    const sentinel = 'sentinel-content-security-bare-selective';
    await fs.writeFile(path.join(bareForeignPath, 'SKILL.md'), sentinel, 'utf-8');

    // Remove ALL plugins so 'security' is in the skills removal set
    // (no remaining plugin retains it).
    await removeSelectedPlugins(claudeDir, DEVFLOW_PLUGINS, false);

    // Bare security/ must survive byte-identical.
    const survived = await fs.readFile(path.join(bareForeignPath, 'SKILL.md'), 'utf-8');
    expect(
      survived,
      'bare security/SKILL.md must not be deleted by removeSelectedPlugins',
    ).toBe(sentinel);
  });
});

// ---------------------------------------------------------------------------
// FEATURE_OWNED_SKILLS guards (step 1.5 de-registration)
//
// devflow:compliance must be removed on full uninstall (prefixed pass) but:
//   - bare 'compliance/' dir must survive (bare pass is LEGACY_SKILL_NAMES-only)
//   - selective uninstall of another plugin must NOT sweep devflow:compliance
//     (sweepDevflowNamespaces knownNames now unions FEATURE_OWNED_SKILLS)
// ---------------------------------------------------------------------------

describe('FEATURE_OWNED_SKILLS: full uninstall removes devflow:compliance (step 1.5)', () => {
  let claudeDir: string;

  beforeEach(async () => {
    claudeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-fo-full-'));
  });

  afterEach(async () => {
    await fs.rm(claudeDir, { recursive: true, force: true });
  });

  it('full uninstall removes prefixed devflow:compliance dir', async () => {
    const skillsDir = path.join(claudeDir, 'skills');
    // Construct name dynamically so skill-references scanner doesn't flag it
    const COMPLIANCE_PREFIXED = ['devflow', 'compliance'].join(':');
    const compliancePrefixedDir = path.join(skillsDir, COMPLIANCE_PREFIXED);
    await fs.mkdir(compliancePrefixedDir, { recursive: true });
    await fs.writeFile(path.join(compliancePrefixedDir, 'SKILL.md'), '# compliance', 'utf-8');

    const devflowScriptsDir = path.join(claudeDir, 'scripts');
    await removeAllDevFlow(claudeDir, devflowScriptsDir, false);

    await expect(
      fs.access(compliancePrefixedDir),
      'devflow:compliance must be removed on full uninstall',
    ).rejects.toThrow();
  });

  it('bare compliance/ decoy dir survives full uninstall (bare pass is LEGACY-only)', async () => {
    const skillsDir = path.join(claudeDir, 'skills');
    const bareComplianceDir = path.join(skillsDir, 'compliance');
    await fs.mkdir(bareComplianceDir, { recursive: true });
    const sentinel = 'sentinel-bare-compliance-foreign-dir';
    await fs.writeFile(path.join(bareComplianceDir, 'SKILL.md'), sentinel, 'utf-8');

    const devflowScriptsDir = path.join(claudeDir, 'scripts');
    await removeAllDevFlow(claudeDir, devflowScriptsDir, false);

    const survived = await fs.readFile(path.join(bareComplianceDir, 'SKILL.md'), 'utf-8');
    expect(
      survived,
      'bare compliance/ dir must survive full uninstall (it is foreign to Devflow — not in LEGACY_SKILL_NAMES)',
    ).toBe(sentinel);
  });
});

describe('FEATURE_OWNED_SKILLS: sweepDevflowNamespaces spares devflow:compliance (step 1.5)', () => {
  let claudeDir: string;

  beforeEach(async () => {
    claudeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-fo-sweep-'));
  });

  afterEach(async () => {
    await fs.rm(claudeDir, { recursive: true, force: true });
  });

  it('sweepDevflowNamespaces does not sweep devflow:compliance (FEATURE_OWNED spares it)', async () => {
    const skillsDir = path.join(claudeDir, 'skills');
    const COMPLIANCE_PREFIXED = ['devflow', 'compliance'].join(':');
    const compliancePrefixedDir = path.join(skillsDir, COMPLIANCE_PREFIXED);
    await fs.mkdir(compliancePrefixedDir, { recursive: true });
    await fs.writeFile(path.join(compliancePrefixedDir, 'SKILL.md'), '# compliance', 'utf-8');

    // Run the selective sweep (this is what removeSelectedPlugins calls after removing a plugin)
    await sweepDevflowNamespaces(claudeDir, false);

    // devflow:compliance must survive because FEATURE_OWNED_SKILLS is unioned into knownNames
    await expect(
      fs.access(compliancePrefixedDir),
      'devflow:compliance must survive sweepDevflowNamespaces (FEATURE_OWNED_SKILLS in knownNames)',
    ).resolves.not.toThrow();
  });
});

describe('isSameLocation compares physical paths (TP-50, D-HOOKS-GIT-ONLY)', () => {
  let base: string;

  beforeEach(async () => {
    base = await fs.mkdtemp(path.join(os.tmpdir(), 'same-location-'));
  });

  afterEach(async () => {
    await fs.rm(base, { recursive: true, force: true });
  });

  it('a HOME reached through a symlink is the same location as its target', async () => {
    const realHome = path.join(base, 'real-home');
    await fs.mkdir(path.join(realHome, '.devflow'), { recursive: true });
    const linkHome = path.join(base, 'link-home');
    await fs.symlink(realHome, linkHome);

    expect(await isSameLocation(path.join(linkHome, '.devflow'), path.join(realHome, '.devflow'))).toBe(true);
  });

  it('a tmp path under /var or /tmp matches its physical path (macOS)', async () => {
    const dir = path.join(base, 'repo');
    await fs.mkdir(dir);
    const physical = await fs.realpath(dir);
    const linked = process.platform === 'darwin' ? physical.replace(/^\/private(?=\/(?:var|tmp)\/)/, '') : dir;
    if (process.platform === 'darwin') {
      expect(linked, 'the fixture must exercise the /var or /tmp link').not.toBe(physical);
    }
    expect(await isSameLocation(linked, physical)).toBe(true);
  });

  it('two different directories are not the same location', async () => {
    await fs.mkdir(path.join(base, 'a'));
    await fs.mkdir(path.join(base, 'b'));
    expect(await isSameLocation(path.join(base, 'a'), path.join(base, 'b'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// D-UNINSTALL-CARVE-OUT: the project-data step (runCleanupPhase step 1) acts on
// `<gitRoot>/.devflow`, never on HOME, and never deletes DEVFLOW_TRACKED_PATHS.
// ---------------------------------------------------------------------------

/** Every file under `root` with its bytes, sorted — the byte-identity oracle. */
async function projectTree(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, rel: string): Promise<void> => {
    for (const name of (await fs.readdir(dir)).sort()) {
      const abs = path.join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      const st = await fs.lstat(abs);
      if (st.isDirectory()) {
        out.push(`${r}/`);
        await walk(abs, r);
      } else {
        out.push(`${r} ${(await fs.readFile(abs)).toString('base64')}`);
      }
    }
  };
  await walk(root, '');
  return out;
}

/** Records every confirm message and answers with `answer`. */
function recordingConfirm(answer: boolean | symbol): {
  messages: string[];
  confirm: (opts: { message: string; initialValue?: boolean }) => Promise<boolean | symbol>;
} {
  const messages: string[] = [];
  return {
    messages,
    confirm: async (opts) => {
      messages.push(opts.message);
      return answer;
    },
  };
}

/** Run `fn` with stdout captured; returns what was written. */
async function captureStdout(fn: () => Promise<void>): Promise<string> {
  const written: string[] = [];
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    written.push(String(chunk));
    return true;
  });
  try {
    await fn();
  } finally {
    spy.mockRestore();
  }
  return written.join('');
}

describe('DEVFLOW_TRACKED_PATHS (D-UNINSTALL-CARVE-OUT)', () => {
  it('names the four tracked paths', () => {
    expect([...DEVFLOW_TRACKED_PATHS]).toEqual(['features/', 'conventions.md', 'policy.json', 'project.json']);
  });

  it('covers every path the gitignore carve-out re-includes under .devflow/', () => {
    const tracked = new Set(DEVFLOW_TRACKED_PATHS.map((p) => p.replace(/\/$/, '')));
    const reincluded = DEVFLOW_GITIGNORE_BLOCK.split('\n')
      .filter((line) => line.startsWith('!.devflow/'))
      .map((line) => line.slice('!.devflow/'.length).split('/')[0]);
    // Non-vacuity: the block re-includes features, conventions.md, policy.json and
    // (D-GITIGNORE-V6) project.json.
    expect(new Set(reincluded)).toEqual(new Set(['features', 'conventions.md', 'policy.json', 'project.json']));
    for (const name of reincluded) expect(tracked.has(name), `${name} must be kept by uninstall`).toBe(true);
  });
});

describe('partitionProjectData', () => {
  it('keeps the tracked entries and removes everything else, sorted', () => {
    const { remove, keep } = partitionProjectData([
      { name: 'memory', isDir: true },
      { name: 'policy.json', isDir: false },
      { name: 'features', isDir: true },
      { name: 'config.json', isDir: false },
      { name: 'project.json', isDir: false },
      { name: 'conventions.md', isDir: false },
      { name: '.root-gitignore-configured-v5', isDir: false },
    ]);
    expect(remove.map((e) => e.name)).toEqual(['.root-gitignore-configured-v5', 'config.json', 'memory']);
    expect(keep.map((e) => e.name)).toEqual(['conventions.md', 'features', 'policy.json', 'project.json']);
  });

  it('a FILE named features is not the tracked features/ directory', () => {
    const { remove, keep } = partitionProjectData([{ name: 'features', isDir: false }]);
    expect(remove.map((e) => e.name)).toEqual(['features']);
    expect(keep).toEqual([]);
  });
});

describe('formatProjectDataPlan', () => {
  it('lists what is removed and what is kept', () => {
    const lines = formatProjectDataPlan({
      dir: '/repo/.devflow',
      remove: [{ name: 'config.json', isDir: false }, { name: 'memory', isDir: true }],
      keep: [{ name: 'features', isDir: true }, { name: 'policy.json', isDir: false }],
      keepPaused: [],
    });
    expect(lines).toEqual([
      'Project data in /repo/.devflow/:',
      '  Remove: config.json, memory/',
      '  Keep (shared via git): features/, policy.json',
    ]);
  });

  it('says so when nothing tracked is present', () => {
    const lines = formatProjectDataPlan({ dir: '/repo/.devflow', remove: [{ name: 'memory', isDir: true }], keep: [], keepPaused: [] });
    expect(lines[2]).toBe('  Keep (shared via git): (none)');
  });

  it('adds a keep line for the entries of a data area that git tracks or did not answer for', () => {
    const lines = formatProjectDataPlan({
      dir: '/repo/.devflow',
      remove: [{ name: 'config.json', isDir: false }],
      keep: [{ name: 'features', isDir: true }],
      keepPaused: [{ name: 'curation', isDir: true }, { name: 'memory', isDir: true }],
    });
    expect(lines).toEqual([
      'Project data in /repo/.devflow/:',
      '  Remove: config.json',
      '  Keep (shared via git): features/',
      '  Keep (git tracks them, or git did not answer): curation/, memory/',
    ]);
  });

  it('adds no keep line when no data area is kept', () => {
    const lines = formatProjectDataPlan({ dir: '/repo/.devflow', remove: [{ name: 'memory', isDir: true }], keep: [], keepPaused: [] });
    expect(lines).toHaveLength(3);
  });
});

describe('partitionProjectData keeps the entries of a paused data area (TP-43)', () => {
  const ENTRIES = [
    { name: 'curation', isDir: true },
    { name: 'learning', isDir: true },
    { name: 'learning.backup-20261017T020304Z-ab12cd34', isDir: true },
    { name: 'memory', isDir: true },
    { name: 'config.json', isDir: false },
    { name: 'features', isDir: true },
  ];
  const names = (entries: ReadonlyArray<{ name: string }>): string[] => entries.map((e) => e.name);

  it('removes the curation and memory entries when no area is paused', () => {
    const { remove, keep, keepPaused } = partitionProjectData(ENTRIES);
    expect(names(remove)).toEqual(['config.json', 'curation', 'learning', 'learning.backup-20261017T020304Z-ab12cd34', 'memory']);
    expect(names(keep)).toEqual(['features']);
    expect(keepPaused).toEqual([]);
  });

  it('keeps the curation folder, the old ledger folder and the backup folders when the curation area is paused', () => {
    const { remove, keep, keepPaused } = partitionProjectData(ENTRIES, new Set(['curation'] as const));
    expect(names(keepPaused)).toEqual(['curation', 'learning', 'learning.backup-20261017T020304Z-ab12cd34']);
    expect(names(remove)).toEqual(['config.json', 'memory']);
    expect(names(keep)).toEqual(['features']);
  });

  it('keeps the memory folder when the memory area is paused', () => {
    const { remove, keepPaused } = partitionProjectData(ENTRIES, new Set(['memory'] as const));
    expect(names(keepPaused)).toEqual(['memory']);
    expect(names(remove)).toEqual(['config.json', 'curation', 'learning', 'learning.backup-20261017T020304Z-ab12cd34']);
  });

  it('matches the folder names without regard to ASCII letter case, and whatever the kind of entry', () => {
    const { remove, keepPaused } = partitionProjectData(
      [{ name: 'Memory', isDir: true }, { name: 'CURATION', isDir: false }, { name: 'config.json', isDir: false }],
      new Set(['curation', 'memory'] as const),
    );
    expect(names(keepPaused)).toEqual(['CURATION', 'Memory']);
    expect(names(remove)).toEqual(['config.json']);
  });

  it('does not take a lookalike name for a data folder', () => {
    const { remove, keepPaused } = partitionProjectData(
      [{ name: 'memory-notes', isDir: true }, { name: 'curation.json', isDir: false }, { name: 'learning.json', isDir: false }],
      new Set(['curation', 'memory'] as const),
    );
    expect(keepPaused).toEqual([]);
    expect(names(remove)).toEqual(['curation.json', 'learning.json', 'memory-notes']);
  });
});

describe('TP-26: confirmed uninstall from a repo subdir keeps the tracked paths (AC-22)', () => {
  let tmpHome: string;
  let repo: string;
  let subdir: string;
  let devflow: string;

  beforeEach(async () => {
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-tp26-home-'));
    vi.stubEnv('HOME', tmpHome);
    repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-tp26-repo-')));
    execFileSync('git', ['init', '-q'], { cwd: repo });
    subdir = path.join(repo, 'packages', 'app');
    await fs.mkdir(subdir, { recursive: true });
    devflow = path.join(repo, '.devflow');
    await fs.mkdir(path.join(devflow, 'features', 'auth'), { recursive: true });
    await fs.writeFile(path.join(devflow, 'features', 'index.md'), '# Features\n- auth\n');
    await fs.writeFile(path.join(devflow, 'features', 'auth', 'KNOWLEDGE.md'), '# Auth\nuncommitted edit\n');
    await fs.writeFile(path.join(devflow, 'conventions.md'), '# Conventions\n');
    await fs.writeFile(path.join(devflow, 'policy.json'), '{"evidence":"required"}\n');
    await fs.writeFile(path.join(devflow, 'project.json'), '{"features":{}}\n');
    await fs.mkdir(path.join(devflow, 'memory'), { recursive: true });
    await fs.writeFile(path.join(devflow, 'memory', 'WORKING-MEMORY.md'), '## Now\n');
    await fs.mkdir(path.join(devflow, 'docs'), { recursive: true });
    await fs.writeFile(path.join(devflow, 'docs', 'plan.md'), '# plan\n');
    await fs.writeFile(path.join(devflow, 'config.json'), '{}\n');
    await fs.writeFile(path.join(devflow, '.root-gitignore-configured-v5'), '');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(repo, { recursive: true, force: true });
    await fs.rm(tmpHome, { recursive: true, force: true });
  });

  async function trackedTrees(): Promise<string[][]> {
    return [
      await projectTree(path.join(devflow, 'features')),
      [await fs.readFile(path.join(devflow, 'conventions.md'), 'utf-8')],
      [await fs.readFile(path.join(devflow, 'policy.json'), 'utf-8')],
      [await fs.readFile(path.join(devflow, 'project.json'), 'utf-8')],
    ];
  }

  it('removes everything else, keeps the four tracked paths byte-identical, and lists both sets', async () => {
    const before = await trackedTrees();
    const { messages, confirm } = recordingConfirm(true);

    const out = await captureStdout(() => runCleanupPhase({
      scopesToUninstall: [], keepDocs: false, verbose: false, cwd: subdir, isTTY: true, confirm,
    }));

    expect(await trackedTrees()).toEqual(before);
    expect((await fs.readdir(devflow)).sort()).toEqual(['conventions.md', 'features', 'policy.json', 'project.json']);
    // The prompt: one confirm, naming the git root's .devflow, after both lists.
    expect(messages).toEqual([`Remove the project data listed above from ${devflow}/?`]);
    expect(out).toContain(`Project data in ${devflow}/:`);
    expect(out).toContain('Remove: .root-gitignore-configured-v5, config.json, docs/, memory/');
    expect(out).toContain('Keep (shared via git): conventions.md, features/, policy.json, project.json');
  });

  it('the dry run from the subdir previews exactly what a confirmed cleanup removes, never a tracked path', async () => {
    const before = await projectTree(devflow);
    vi.spyOn(process, 'cwd').mockReturnValue(subdir);
    try {
      const out = await captureStdout(() => runDryRunPhase({
        scopesToUninstall: [], isSelectiveUninstall: false, selectedPlugins: [], installedPlugins: [],
      }));

      const previewed = out.split('\n')
        .filter((line) => line.includes('(if confirmed)'))
        .map((line) => line.slice(line.indexOf(devflow)).replace(' (if confirmed)', '').trim());
      expect(previewed).toEqual(['.root-gitignore-configured-v5', 'config.json', 'docs/', 'memory/']
        .map((entry) => path.join(devflow, entry)));
      expect(await projectTree(devflow), 'a dry run writes nothing').toEqual(before);
    } finally {
      vi.mocked(process.cwd).mockRestore();
    }
  });

  it.each([
    ['declined', false],
    ['cancelled', Symbol('clack:cancel')],
  ])('when the prompt is %s, nothing under .devflow/ changes', async (_label, answer) => {
    const before = await projectTree(devflow);
    const { messages, confirm } = recordingConfirm(answer as boolean | symbol);

    await runCleanupPhase({ scopesToUninstall: [], keepDocs: false, verbose: false, cwd: subdir, isTTY: true, confirm });

    expect(messages).toHaveLength(1);
    expect(await projectTree(devflow)).toEqual(before);
  });

  it.each([
    ['--keep-docs', { keepDocs: true, isTTY: true }],
    ['non-interactive', { keepDocs: false, isTTY: false }],
  ])('%s never prompts and changes nothing', async (_label, gates) => {
    const before = await projectTree(devflow);
    const { messages, confirm } = recordingConfirm(true);

    await runCleanupPhase({ scopesToUninstall: [], verbose: false, cwd: subdir, confirm, ...gates });

    expect(messages).toEqual([]);
    expect(await projectTree(devflow)).toEqual(before);
  });

  it.skipIf(process.getuid?.() === 0)('an entry it cannot remove is reported and the rest of the cleanup still runs', async () => {
    // A read-only .devflow/: its entries cannot be unlinked.
    await fs.chmod(devflow, 0o555);
    // The legacy repo-local scope's settings.json: the settings step edits it, and
    // that scope stops before the steps that touch HOME or machine-level files.
    const settingsPath = path.join(repo, '.claude', 'settings.json');
    await fs.mkdir(path.dirname(settingsPath), { recursive: true });
    await fs.writeFile(settingsPath, JSON.stringify({
      statusLine: { type: 'command', command: path.join(tmpHome, '.devflow', 'scripts', 'hud.sh') },
    }, null, 2) + '\n', 'utf-8');
    const { messages, confirm } = recordingConfirm(true);
    try {
      const out = await captureStdout(() => runCleanupPhase({
        scopesToUninstall: ['local'], keepDocs: false, verbose: false, cwd: subdir, isTTY: true, confirm,
      }));

      expect(messages).toEqual([`Remove the project data listed above from ${devflow}/?`]);

      expect(out).toContain('Could not remove');
      const settings = JSON.parse(await fs.readFile(settingsPath, 'utf-8'));
      expect(settings.statusLine, 'the settings step after the project-data step still ran').toBeUndefined();
    } finally {
      await fs.chmod(devflow, 0o755);
    }
  });

  it('with only tracked paths present there is nothing to remove and no prompt', async () => {
    for (const name of ['memory', 'docs', 'config.json', '.root-gitignore-configured-v5']) {
      await fs.rm(path.join(devflow, name), { recursive: true });
    }
    const before = await projectTree(devflow);
    const { messages, confirm } = recordingConfirm(true);

    await runCleanupPhase({ scopesToUninstall: [], keepDocs: false, verbose: false, cwd: subdir, isTTY: true, confirm });

    expect(messages).toEqual([]);
    expect(await projectTree(devflow)).toEqual(before);
  });

  it('with no tracked path present a confirmed cleanup removes .devflow/ itself', async () => {
    for (const name of ['features', 'conventions.md', 'policy.json', 'project.json']) {
      await fs.rm(path.join(devflow, name), { recursive: true });
    }
    const { confirm } = recordingConfirm(true);

    await runCleanupPhase({ scopesToUninstall: [], keepDocs: false, verbose: false, cwd: subdir, isTTY: true, confirm });

    await expect(fs.access(devflow)).rejects.toThrow();
  });

  it('outside a git repository the step is skipped even when cwd holds a .devflow/', async () => {
    const nonGit = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-tp26-nongit-'));
    try {
      await fs.mkdir(path.join(nonGit, '.devflow', 'memory'), { recursive: true });
      const before = await projectTree(nonGit);
      const { messages, confirm } = recordingConfirm(true);

      await runCleanupPhase({ scopesToUninstall: [], keepDocs: false, verbose: false, cwd: nonGit, isTTY: true, confirm });

      expect(messages).toEqual([]);
      expect(await projectTree(nonGit)).toEqual(before);
    } finally {
      await fs.rm(nonGit, { recursive: true, force: true });
    }
  });
});

describe('TP-27: uninstall run from HOME never touches the machine devflow dir (AC-23)', () => {
  let realHome: string;

  beforeEach(async () => {
    realHome = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-tp27-home-')));
    // A dotfiles repo: HOME itself is the git root.
    execFileSync('git', ['init', '-q'], { cwd: realHome });
    const machine = path.join(realHome, '.devflow');
    await fs.mkdir(path.join(machine, 'scripts', 'hooks'), { recursive: true });
    await fs.writeFile(path.join(machine, 'scripts', 'hooks', 'run-hook'), '#!/bin/sh\n');
    await fs.writeFile(path.join(machine, 'manifest.json'), '{"version":"2.5.0"}\n');
    await fs.writeFile(path.join(machine, 'hud.json'), '{"enabled":true}\n');
    await fs.mkdir(path.join(machine, 'skills', 'my-shadow'), { recursive: true });
    await fs.writeFile(path.join(machine, 'skills', 'my-shadow', 'SKILL.md'), '# mine\n');
    await fs.mkdir(path.join(realHome, 'notes'), { recursive: true });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(realHome, { recursive: true, force: true });
  });

  async function runFromHome(homeEnv: string, cwd: string): Promise<string[]> {
    vi.stubEnv('HOME', homeEnv);
    const { messages, confirm } = recordingConfirm(true);
    await runCleanupPhase({ scopesToUninstall: [], keepDocs: false, verbose: false, cwd, isTTY: true, confirm });
    return messages;
  }

  it.each([
    ['HOME', (home: string) => home],
    ['a HOME subdirectory', (home: string) => path.join(home, 'notes')],
  ])('run from %s, interactive and answered yes, leaves ~/.devflow byte-identical', async (_label, cwdOf) => {
    const machine = path.join(realHome, '.devflow');
    const before = await projectTree(machine);

    const messages = await runFromHome(realHome, cwdOf(realHome));

    expect(messages).toEqual([]);
    expect(await projectTree(machine)).toEqual(before);
  });

  it('a symlinked HOME is compared by realpath and still skipped', async () => {
    const link = `${realHome}-link`;
    await fs.symlink(realHome, link);
    try {
      const machine = path.join(realHome, '.devflow');
      const before = await projectTree(machine);

      const messages = await runFromHome(link, link);

      expect(messages).toEqual([]);
      expect(await projectTree(machine)).toEqual(before);
    } finally {
      await fs.unlink(link);
    }
  });

  it('resolveProjectDataPlan skips a repo whose .devflow is the machine devflow dir', async () => {
    const repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-tp27-repo-')));
    try {
      await fs.symlink(path.join(realHome, '.devflow'), path.join(repo, '.devflow'));
      const resolution = await resolveProjectDataPlan({
        gitRoot: repo,
        homeDir: realHome,
        machineDevflowDir: path.join(realHome, '.devflow'),
      });
      expect(resolution).toEqual({ kind: 'skip', reason: 'machine-dir' });
    } finally {
      await fs.rm(repo, { recursive: true, force: true });
    }
  });

  it('non-vacuity: the same fixture in a repo that is not HOME does prompt', async () => {
    const repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-tp27-other-')));
    try {
      execFileSync('git', ['init', '-q'], { cwd: repo });
      await fs.mkdir(path.join(repo, '.devflow', 'memory'), { recursive: true });

      const messages = await runFromHome(realHome, repo);

      expect(messages).toHaveLength(1);
    } finally {
      await fs.rm(repo, { recursive: true, force: true });
    }
  });
});

/**
 * D-UNINSTALL-CARVE-OUT (remove only what devflow can prove it wrote): a
 * repository whose `.devflow` is a symbolic link — to anything but the machine
 * devflow dir, which is skipped as `machine-dir` — is not followed. The link's
 * target is somewhere devflow cannot prove it owns, so a confirmed cleanup skips
 * the project-data step and says why, and the dry run says the same.
 */
describe('a symlinked <gitRoot>/.devflow is never followed (#391)', () => {
  let tmpHome: string;
  let repo: string;
  let target: string;
  let link: string;

  beforeEach(async () => {
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-symlink-home-'));
    vi.stubEnv('HOME', tmpHome);
    repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-symlink-repo-')));
    execFileSync('git', ['init', '-q'], { cwd: repo });
    target = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-symlink-target-')));
    await fs.mkdir(path.join(target, 'memory'), { recursive: true });
    await fs.writeFile(path.join(target, 'memory', 'WORKING-MEMORY.md'), '## Now\n');
    await fs.writeFile(path.join(target, 'config.json'), '{}\n');
    await fs.writeFile(path.join(target, 'notes.txt'), 'not devflow\'s\n');
    link = path.join(repo, '.devflow');
    await fs.symlink(target, link);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    for (const dir of [repo, target, tmpHome]) await fs.rm(dir, { recursive: true, force: true });
  });

  it('resolveProjectDataPlan skips it as a symlink', async () => {
    const resolution = await resolveProjectDataPlan({
      gitRoot: repo,
      homeDir: tmpHome,
      machineDevflowDir: path.join(tmpHome, '.devflow'),
    });
    expect(resolution).toEqual({ kind: 'skip', reason: 'symlink' });
  });

  it('a confirmed cleanup never prompts, leaves the link and its target byte-identical, and says why', async () => {
    const before = await projectTree(target);
    const { messages, confirm } = recordingConfirm(true);

    const out = await captureStdout(() => runCleanupPhase({
      scopesToUninstall: [], keepDocs: false, verbose: false, cwd: repo, isTTY: true, confirm,
    }));

    expect(messages).toEqual([]);
    expect(await projectTree(target)).toEqual(before);
    expect((await fs.lstat(link)).isSymbolicLink(), 'the link itself stays').toBe(true);
    expect(out).toContain(`Project data step skipped: ${link} is a symbolic link`);
  });

  it('the dry run says the same and previews no project-data removal', async () => {
    const before = await projectTree(target);
    vi.spyOn(process, 'cwd').mockReturnValue(repo);
    try {
      const out = await captureStdout(() => runDryRunPhase({
        scopesToUninstall: [], isSelectiveUninstall: false, selectedPlugins: [], installedPlugins: [],
      }));

      expect(out).toContain(`Project data step skipped: ${link} is a symbolic link`);
      expect(out).not.toContain('(if confirmed)');
      expect(await projectTree(target)).toEqual(before);
    } finally {
      vi.mocked(process.cwd).mockRestore();
    }
  });

  it('non-vacuity: the same content as a real directory is planned for removal', async () => {
    await fs.unlink(link);
    await fs.cp(target, link, { recursive: true });

    const resolution = await resolveProjectDataPlan({
      gitRoot: repo,
      homeDir: tmpHome,
      machineDevflowDir: path.join(tmpHome, '.devflow'),
    });

    expect(resolution.kind).toBe('plan');
  });
});

// ---------------------------------------------------------------------------
// The project-data step keeps the data folders that git tracks, or cannot answer for (TP-43).
// ---------------------------------------------------------------------------

describe('the project-data step keeps a data area that git tracks files in, or did not answer for', { timeout: 30_000 }, () => {
  let tmpHome: string;
  let repo: string;
  let devflow: string;
  const BACKUP = 'learning.backup-20261017T020304Z-ab12cd34';

  /** Every data folder the step knows, plus a file and a folder that are no data area. */
  async function seedDevflow(): Promise<void> {
    for (const dir of ['curation', 'learning', BACKUP, 'memory', 'docs']) {
      await fs.mkdir(path.join(devflow, dir), { recursive: true });
      await fs.writeFile(path.join(devflow, dir, 'note.md'), `content of ${dir}\n`);
    }
    await fs.writeFile(path.join(devflow, 'config.json'), '{}\n');
  }

  beforeEach(async () => {
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-keep-home-'));
    vi.stubEnv('HOME', tmpHome);
    repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-keep-repo-')));
    devflow = path.join(repo, '.devflow');
    await fs.mkdir(devflow);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(repo, { recursive: true, force: true });
    await fs.rm(tmpHome, { recursive: true, force: true });
  });

  const resolve = (probe?: Parameters<typeof resolveProjectDataPlan>[0]['probe']) =>
    resolveProjectDataPlan({ gitRoot: repo, homeDir: tmpHome, machineDevflowDir: path.join(tmpHome, '.devflow'), probe });
  const planOf = async (probe?: Parameters<typeof resolveProjectDataPlan>[0]['probe']) => {
    const resolution = await resolve(probe);
    if (resolution.kind !== 'plan') throw new Error(`expected a plan, got ${resolution.reason}`);
    return resolution.plan;
  };
  const names = (entries: ReadonlyArray<{ name: string }>): string[] => entries.map((e) => e.name);

  describe('with the check injected', () => {
    beforeEach(seedDevflow);

    it('removes every data folder where the check answers untracked for both areas', async () => {
      const plan = await planOf(async () => 'untracked');
      expect(names(plan.remove)).toEqual(['config.json', 'curation', 'docs', 'learning', BACKUP, 'memory']);
      expect(plan.keepPaused).toEqual([]);
    });

    it.each(['tracked', 'unknown'] as const)('keeps the curation, old ledger and backup folders where the curation area answers %s', async (answer) => {
      const plan = await planOf(async (_root, area) => (area === 'curation' ? answer : 'untracked'));
      expect(names(plan.keepPaused)).toEqual(['curation', 'learning', BACKUP]);
      expect(names(plan.remove)).toEqual(['config.json', 'docs', 'memory']);
    });

    it.each(['tracked', 'unknown'] as const)('keeps the memory folder where the memory area answers %s', async (answer) => {
      const plan = await planOf(async (_root, area) => (area === 'memory' ? answer : 'untracked'));
      expect(names(plan.keepPaused)).toEqual(['memory']);
      expect(names(plan.remove)).toEqual(['config.json', 'curation', 'docs', 'learning', BACKUP]);
    });

    it('treats a check that fails to answer as unknown', async () => {
      const plan = await planOf(async () => { throw new Error('the check broke'); });
      expect(names(plan.keepPaused)).toEqual(['curation', 'learning', BACKUP, 'memory']);
      expect(names(plan.remove)).toEqual(['config.json', 'docs']);
    });

    it('asks the git root, once for each area that has an entry, and not for an area with none', async () => {
      await fs.rm(path.join(devflow, 'memory'), { recursive: true });
      const asked: string[] = [];

      await planOf(async (root, area) => { asked.push(`${area}@${root}`); return 'untracked'; });

      expect(asked).toEqual([`curation@${repo}`]);
    });
  });

  describe('with the real check', () => {
    beforeEach(async () => {
      initGitRepo(repo);
      await seedDevflow();
    });

    it('keeps the memory folder that git tracks, and removes the curation folders that it does not', async () => {
      trackInGit(repo, '.devflow/memory/note.md');

      const plan = await planOf();

      expect(names(plan.keepPaused)).toEqual(['memory']);
      expect(names(plan.remove)).toEqual(['config.json', 'curation', 'docs', 'learning', BACKUP]);
    });

    it('keeps the curation folders when git tracks a file of the old ledger folder, and removes the memory folder', async () => {
      trackInGit(repo, '.devflow/learning/note.md');

      const plan = await planOf();

      expect(names(plan.keepPaused)).toEqual(['curation', 'learning', BACKUP]);
      expect(names(plan.remove)).toEqual(['config.json', 'docs', 'memory']);
    });

    it('keeps both areas when git does not answer', async () => {
      vi.stubEnv('PATH', pathWithFailingGit(tmpHome));

      const plan = await planOf();

      expect(names(plan.keepPaused)).toEqual(['curation', 'learning', BACKUP, 'memory']);
      expect(names(plan.remove)).toEqual(['config.json', 'docs']);
    });

    it('removes both areas where git tracks nothing in them', async () => {
      const plan = await planOf();

      expect(plan.keepPaused).toEqual([]);
      expect(names(plan.remove)).toEqual(['config.json', 'curation', 'docs', 'learning', BACKUP, 'memory']);
    });
  });

  it('makes no git call for a project with no .git entry', async () => {
    await seedDevflow();
    await fs.rm(path.join(repo, '.git'), { recursive: true, force: true });
    vi.stubEnv('PATH', pathWithFailingGit(tmpHome));

    const plan = await planOf();

    expect(plan.keepPaused).toEqual([]);
    expect(names(plan.remove)).toEqual(['config.json', 'curation', 'docs', 'learning', BACKUP, 'memory']);
  });

  describe('the cleanup phase and the dry run, in a repository that tracks the memory folder', () => {
    const TRACKED = '.devflow/memory/WORKING-MEMORY.md';

    beforeEach(async () => {
      initGitRepo(repo);
      await seedDevflow();
      await fs.writeFile(path.join(devflow, 'memory', 'WORKING-MEMORY.md'), '## Now\ncommitted notes\n');
      trackInGit(repo, TRACKED, { commit: true });
    });

    it('removes what git does not track, keeps the tracked folder byte-identical, and says so', async () => {
      const before = await projectTree(path.join(devflow, 'memory'));
      const { messages, confirm } = recordingConfirm(true);

      const out = await captureStdout(() => runCleanupPhase({
        scopesToUninstall: [], keepDocs: false, verbose: false, cwd: repo, isTTY: true, confirm,
      }));

      expect(await projectTree(path.join(devflow, 'memory'))).toEqual(before);
      expect((await fs.readdir(devflow)).sort()).toEqual(['memory']);
      expect(messages).toEqual([`Remove the project data listed above from ${devflow}/?`]);
      expect(out).toContain('Keep (git tracks them, or git did not answer): memory/');
      expect(out).toContain('Kept: memory/ (git tracks them, or git did not answer)');
    });

    it('leaves everything and says so when the tracked folder is all that stands', async () => {
      for (const entry of await fs.readdir(devflow)) {
        if (entry !== 'memory') await fs.rm(path.join(devflow, entry), { recursive: true, force: true });
      }
      const before = await projectTree(devflow);
      const { messages, confirm } = recordingConfirm(true);

      const out = await captureStdout(() => runCleanupPhase({
        scopesToUninstall: [], keepDocs: false, verbose: false, cwd: repo, isTTY: true, confirm,
      }));

      expect(messages, 'there is nothing to remove, so nothing is asked').toEqual([]);
      expect(await projectTree(devflow)).toEqual(before);
      expect(out).toContain('holds only files shared via git, and memory/, which stay: git tracks them, or git did not answer');
    });

    it('the dry run lists the tracked folder as kept, never as removed', async () => {
      const before = await projectTree(devflow);
      vi.spyOn(process, 'cwd').mockReturnValue(repo);
      try {
        const out = await captureStdout(() => runDryRunPhase({
          scopesToUninstall: [], isSelectiveUninstall: false, selectedPlugins: [], installedPlugins: [],
        }));

        expect(out).toContain(`${path.join(devflow, 'memory')}/ (kept: git tracks it, or git did not answer)`);
        expect(out).not.toContain(`${path.join(devflow, 'memory')}/ (if confirmed)`);
        expect(out).toContain(`${path.join(devflow, 'docs')}/ (if confirmed)`);
        expect(await projectTree(devflow), 'a dry run writes nothing').toEqual(before);
      } finally {
        vi.mocked(process.cwd).mockRestore();
      }
    });
  });
});

// ---------------------------------------------------------------------------
// TP-15 and TP-16 (AC-5): the removed dynamic plugin is an unknown plugin name. A list that holds it,
// alone or beside a live plugin, exits 1 with the unknown-plugin error and no retire notice, and
// removes nothing.
// ---------------------------------------------------------------------------

describe('uninstall --plugin refuses the removed dynamic plugin (TP-15, TP-16)', () => {
  let home: string;
  let errors: string[];
  let infos: string[];
  let exits: Array<number | undefined>;

  /** Every file below `dir` as relative path -> bytes (base64), so a removed or changed file shows. */
  async function treeOf(dir: string, rel = '.'): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const entry of await fs.readdir(path.join(dir, rel), { withFileTypes: true })) {
      const child = path.join(rel, entry.name);
      if (entry.isDirectory()) Object.assign(out, { [`${child}/`]: 'dir' }, await treeOf(dir, child));
      else out[child] = (await fs.readFile(path.join(dir, child))).toString('base64');
    }
    return out;
  }

  beforeEach(async () => {
    home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), TEMP_HOME_PREFIX)));
    assertTempHome(home);
    errors = [];
    infos = [];
    exits = [];
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    const commandsDir = path.join(home, '.claude', 'commands', 'devflow');
    await fs.mkdir(commandsDir, { recursive: true });
    await fs.writeFile(path.join(commandsDir, 'implement.md'), '# the shipped implement command\n', 'utf-8');
    await fs.mkdir(path.join(home, '.devflow'), { recursive: true });
    await fs.writeFile(path.join(home, '.devflow', 'manifest.json'), '{"plugins":["devflow-implement"]}\n', 'utf-8');
    vi.spyOn(clack.log, 'error').mockImplementation((msg: string) => { errors.push(String(msg)); });
    vi.spyOn(clack.log, 'info').mockImplementation((msg: string) => { infos.push(String(msg)); });
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      exits.push(code);
      throw new Error('process.exit');
    }) as typeof process.exit);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await fs.rm(home, { recursive: true, force: true });
  });

  /** Run the real command, with its option state cleared first. */
  async function runUninstall(list: string): Promise<void> {
    (uninstallCommand as unknown as { _optionValues: Record<string, unknown> })._optionValues = {};
    await expect(
      uninstallCommand.parseAsync(['--plugin', list, '--scope', 'user'], { from: 'user' }),
    ).rejects.toThrow('process.exit');
  }

  it.each(['dynamic', 'devflow-dynamic'])('--plugin %s exits 1 with the unknown-plugin error and no retire notice', async (list) => {
    await runUninstall(list);

    expect(exits).toEqual([1]);
    expect(errors).toEqual(['Unknown plugin(s): devflow-dynamic']);
    expect(infos, 'the valid-plugins line alone: no retire notice').toEqual([expect.stringMatching(/^Valid plugins: (?![\s\S]*devflow-dynamic)/)]);
  });

  it.each(['devflow-implement,dynamic', 'dynamic,devflow-implement', 'devflow-implement,devflow-dynamic'])(
    'the mixed list %s exits 1 and leaves the install tree and the manifest unchanged',
    async (list) => {
      const before = await treeOf(home);
      expect(Object.keys(before)).toContain(path.join('.', '.devflow', 'manifest.json'));

      await runUninstall(list);

      expect(exits).toEqual([1]);
      expect(errors).toEqual(['Unknown plugin(s): devflow-dynamic']);
      expect(await treeOf(home)).toEqual(before);
    },
  );
});
